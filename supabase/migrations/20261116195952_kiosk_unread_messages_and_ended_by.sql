-- 2026-11-17 (kiosk app)
-- 1. "Call me" messages: the home screen shows only UNREAD ones; the Messages
--    screen still shows all of the last 7 days and marks them read when opened.
-- 2. After a call: the kiosk shows WHO hung up / declined, by name.

-- 1a. Each message now says whether it was read, plus an unread count.
create or replace function public.kiosk_student_view(p_student_id uuid)
returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'student', json_build_object('code', s.student_code, 'name', s.full_name, 'balance', s.balance),
    'contacts', coalesce((
      select json_agg(json_build_object('slot', c.slot, 'name', c.contact_name, 'phone', c.phone) order by c.slot)
        from public.student_contacts c where c.student_id = s.id), '[]'::json),
    'notifications', coalesce((
      select json_agg(json_build_object('id', n.id, 'kind', n.kind, 'slot', n.contact_slot,
                                        'contact_name', c.contact_name, 'created_at', n.created_at,
                                        'read', n.read_at is not null)
                      order by n.created_at desc)
        from public.notifications n
        left join public.student_contacts c on c.student_id = n.student_id and c.slot = n.contact_slot
       where n.student_id = s.id and n.recipient = 'student' and n.expires_at > now()), '[]'::json),
    'unread', (select count(*) from public.notifications n
                where n.student_id = s.id and n.recipient = 'student'
                  and n.expires_at > now() and n.read_at is null)
  )
  from public.students s where s.id = p_student_id;
$$;

-- 1b. The student opened the Messages screen: mark their messages read.
-- Only this kiosk, only its open student session.
create function public.kiosk_mark_notices_read(p_session_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_student uuid;
begin
  select ks.student_id into v_student
    from public.kiosk_sessions ks
    join public.kiosks k on k.id = ks.kiosk_id
   where ks.id = p_session_id and k.auth_user_id = auth.uid() and ks.ended_at is null;
  if not found then
    raise exception 'Session ended. Please log in again.';
  end if;
  update public.notifications set read_at = now()
   where student_id = v_student and recipient = 'student' and read_at is null;
end;
$$;
revoke execute on function public.kiosk_mark_notices_read(uuid) from public, anon;
grant execute on function public.kiosk_mark_notices_read(uuid) to authenticated;

-- 2. Call status: add who ended the call ('ended_by': a contact name, or null).
--    parent_left = the person who left last; declined = the person who declined.
create or replace function public.kiosk_call_status(p_call_id uuid)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_call     public.calls;
  v_balance  numeric(10,1);
  v_ended_by text;
begin
  select c.* into v_call from public.calls c
    join public.kiosks k on k.id = c.kiosk_id
   where c.id = p_call_id and k.auth_user_id = auth.uid();
  if not found then
    raise exception 'Call not found';
  end if;
  select balance into v_balance from public.students where id = v_call.student_id;

  if v_call.end_reason in ('parent_left', 'declined') then
    select coalesce(sc.contact_name, 'Contact ' || cp.contact_slot) into v_ended_by
      from public.call_participants cp
      left join public.student_contacts sc
        on sc.student_id = v_call.student_id and sc.slot = cp.contact_slot
     where cp.call_id = v_call.id
       and (case when v_call.end_reason = 'declined' then cp.outcome = 'declined'
                 else cp.left_at is not null end)
     order by cp.left_at desc nulls last, cp.invited_at desc
     limit 1;
  end if;

  return json_build_object(
    'status', v_call.status,
    'end_reason', v_call.end_reason,
    'ended_by', v_ended_by,
    'server_now', now(),
    'connected_at', v_call.connected_at,
    'ended_at', v_call.ended_at,
    'minutes_charged', v_call.minutes_charged,
    'tokens_charged', v_call.tokens_charged,
    'rate', public.call_rate(v_call.call_type),
    'balance', v_balance,
    -- The call is paid up to this moment. If the balance can't pay the next
    -- minute, the kiosk hangs up here (and the server ends it anyway).
    'paid_until', v_call.connected_at + make_interval(secs => v_call.minutes_charged * 60),
    'can_pay_next_minute', v_balance >= public.call_rate(v_call.call_type),
    -- Everyone invited: 'ringing', 'in_call', 'left', 'missed' or 'declined'.
    'participants', coalesce((
      select json_agg(json_build_object(
               'slot', cp.contact_slot,
               'name', coalesce(sc.contact_name, 'Contact ' || cp.contact_slot),
               'state', case
                          when cp.outcome = 'ringing' then 'ringing'
                          when cp.joined_at is not null and cp.left_at is null then 'in_call'
                          when cp.joined_at is not null then 'left'
                          else cp.outcome
                        end,
               'invited_at', cp.invited_at) order by cp.contact_slot)
        from public.call_participants cp
        left join public.student_contacts sc
          on sc.student_id = v_call.student_id and sc.slot = cp.contact_slot
       where cp.call_id = v_call.id), '[]'::json)
  );
end;
$$;

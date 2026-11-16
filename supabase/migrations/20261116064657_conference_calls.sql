-- =====================================================================
-- Phase 7: conference calls (2026-11-16)
--  • Only the STUDENT (the kiosk running the call) can add people, and only
--    the student's own contacts (slots 1–5). Parents have no way to add anyone.
--  • An added contact rings like a normal call (same push), may answer,
--    decline, or miss it after 1 minute; a missed one gets a missed-call alert.
--  • Billing doesn't change: one call, one rate, from when the first parent
--    joined, however many people are in it.
--  • One participant row per contact per call. Re-inviting someone who
--    missed, declined or left rings them again on the same row.
-- =====================================================================

alter table public.call_participants
  add column is_added         boolean not null default false,  -- added to a running call (conference)
  add column end_push_sent_at timestamptz;                     -- "stop ringing" push sent (added people)
create unique index call_participants_one_per_slot on public.call_participants (call_id, contact_slot);


-- ---------------------------------------------------------------------
-- Kiosk: add one of the student's contacts to the running call
-- ---------------------------------------------------------------------
create function public.kiosk_add_to_call(p_call_id uuid, p_slot integer)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_call    public.calls;
  v_contact public.student_contacts;
  v_part    public.call_participants;
begin
  select c.* into v_call from public.calls c
    join public.kiosks k on k.id = c.kiosk_id
   where c.id = p_call_id and k.auth_user_id = auth.uid() and k.is_enabled
     for update of c;
  if not found then
    raise exception 'Call not found';
  end if;
  if v_call.status not in ('ringing', 'connected') then
    raise exception 'This call has already ended';
  end if;

  -- Only this student's own contacts.
  select * into v_contact from public.student_contacts
   where student_id = v_call.student_id and slot = p_slot;
  if not found then
    raise exception 'This contact is not set up. Ask the operator to add it.';
  end if;

  select * into v_part from public.call_participants where call_id = p_call_id and contact_slot = p_slot;
  if found then
    if v_part.outcome = 'ringing' then
      raise exception '% is already being called', v_contact.contact_name;
    end if;
    if v_part.joined_at is not null and v_part.left_at is null then
      raise exception '% is already in the call', v_contact.contact_name;
    end if;
    -- Missed, declined or left earlier: ring them again.
    update public.call_participants
       set outcome = 'ringing', invited_at = now(), push_sent_at = null, end_push_sent_at = null,
           phone = v_contact.phone, parent_id = (select id from public.parents where phone = v_contact.phone),
           is_added = true
     where id = v_part.id;
    perform public.request_push(jsonb_build_object('kind', 'incoming_call', 'id', v_part.id));
  else
    -- New participant: the insert trigger sends the ringing push.
    insert into public.call_participants (call_id, contact_slot, phone, parent_id, is_added)
    values (p_call_id, p_slot, v_contact.phone,
            (select id from public.parents where phone = v_contact.phone), true);
  end if;

  update public.calls set is_conference = true where id = p_call_id;

  return json_build_object('call_id', v_call.id, 'room', v_call.livekit_room,
                           'slot', p_slot, 'contact_name', v_contact.contact_name);
end;
$$;


-- ---------------------------------------------------------------------
-- Ringing pushes and the parent's "incoming call" list also work for a
-- call that is already connected (someone added to a conference).
-- ---------------------------------------------------------------------
create or replace function public.claim_incoming_call_push(p_participant_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.call_participants cp set push_sent_at = now()
     where cp.id = p_participant_id and cp.push_sent_at is null and cp.outcome = 'ringing'
    returning cp.call_id, cp.phone
  )
  select json_build_object('token', p.push_token, 'call_id', c.id, 'call_type', c.call_type,
                           'student_name', s.full_name)
    from claimed
    join public.calls c on c.id = claimed.call_id and c.status in ('ringing', 'connected')
    join public.students s on s.id = c.student_id
    join public.parents p on p.phone = claimed.phone and p.push_token is not null;
$$;

create or replace function public.parent_ringing_calls()
returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object(
           'call_id', c.id, 'call_type', c.call_type, 'student_name', s.full_name,
           'created_at', c.created_at) order by c.created_at desc), '[]'::json)
    from public.calls c
    join public.call_participants cp on cp.call_id = c.id and cp.outcome = 'ringing'
    join public.parents p on p.phone = cp.phone and p.id = auth.uid()
    join public.students s on s.id = c.student_id
   where c.status in ('ringing', 'connected');
$$;


-- ---------------------------------------------------------------------
-- An added person stops ringing (answered, declined, missed, call over):
-- send their phone a "stop ringing" push, and a missed-call alert if missed.
-- (The first person of a call is handled by the call-level triggers.)
-- ---------------------------------------------------------------------
create function public.claim_participant_end_push(p_participant_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.call_participants set end_push_sent_at = now()
     where id = p_participant_id and end_push_sent_at is null and outcome <> 'ringing'
    returning call_id, phone, outcome
  )
  select json_build_object('token', p.push_token, 'call_id', claimed.call_id,
                           'status', case when claimed.outcome = 'joined' then 'connected' else 'missed' end)
    from claimed
    join public.parents p on p.phone = claimed.phone and p.push_token is not null;
$$;

create function public.on_added_participant_done() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_added and old.outcome = 'ringing' and new.outcome <> 'ringing' then
    perform public.request_push(jsonb_build_object('kind', 'participant_update', 'id', new.id));
    if new.outcome = 'missed' then
      insert into public.notifications (recipient, kind, student_id, parent_id, contact_slot)
      select 'parent', 'missed_call', c.student_id, p.id, new.contact_slot
        from public.calls c
        join public.parents p on p.phone = new.phone
       where c.id = new.call_id
         and c.status <> 'missed';  -- a call nobody answered already alerts everyone (notify_missed_call)
    end if;
  end if;
  return new;
end;
$$;
create trigger call_participants_added_done after update of outcome on public.call_participants
  for each row execute function public.on_added_participant_done();


-- ---------------------------------------------------------------------
-- The 5-second job: also stop ringing an added person after 1 minute.
-- ---------------------------------------------------------------------
create or replace function public.bill_all_calls()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  -- Nobody answered within 1 minute: missed, nothing charged.
  for v_id in select id from public.calls
               where status = 'ringing' and created_at < now() - interval '60 seconds' loop
    perform public.end_call(v_id, 'no_answer');
  end loop;

  -- Someone added to a running call didn't answer within 1 minute.
  update public.call_participants cp set outcome = 'missed'
    from public.calls c
   where c.id = cp.call_id and c.status = 'connected'
     and cp.outcome = 'ringing' and cp.invited_at < now() - interval '60 seconds';

  for v_id in select c.id from public.calls c
                join public.kiosk_sessions s on s.id = c.session_id
               where c.status in ('ringing', 'connected') and s.ended_at is not null loop
    perform public.end_call(v_id, 'session_ended');
  end loop;

  for v_id in select id from public.calls where status = 'connected' loop
    perform public.bill_call(v_id);
  end loop;

  -- Rooms to shut? Ask close-rooms (at most every 15 s per call while it fails).
  if exists (select 1 from public.calls
              where status not in ('ringing', 'connected')
                and room_closed_at is null and livekit_room is not null
                and ended_at > now() - interval '1 day'
                and (room_close_requested_at is null or room_close_requested_at < now() - interval '15 seconds')) then
    update public.calls set room_close_requested_at = now()
     where status not in ('ringing', 'connected')
       and room_closed_at is null and livekit_room is not null
       and ended_at > now() - interval '1 day';
    perform net.http_post(
      url := 'https://vcxzqnjvvjvdoxdjjrtk.supabase.co/functions/v1/close-rooms',
      body := '{}'::jsonb,
      headers := '{"Content-Type": "application/json"}'::jsonb
    );
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- Kiosk call status: now also lists who is in the call / ringing.
-- ---------------------------------------------------------------------
create or replace function public.kiosk_call_status(p_call_id uuid)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_call    public.calls;
  v_balance numeric(10,1);
begin
  select c.* into v_call from public.calls c
    join public.kiosks k on k.id = c.kiosk_id
   where c.id = p_call_id and k.auth_user_id = auth.uid();
  if not found then
    raise exception 'Call not found';
  end if;
  select balance into v_balance from public.students where id = v_call.student_id;

  return json_build_object(
    'status', v_call.status,
    'end_reason', v_call.end_reason,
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


-- Who may call what
revoke execute on function public.kiosk_add_to_call(uuid, integer) from public, anon;
grant execute on function public.kiosk_add_to_call(uuid, integer) to authenticated;
revoke execute on function public.claim_participant_end_push(uuid) from public, anon, authenticated;
grant execute on function public.claim_participant_end_push(uuid) to service_role;
revoke execute on function public.on_added_participant_done() from public, anon, authenticated;

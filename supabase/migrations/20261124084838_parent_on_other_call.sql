-- Parent on another call (2026-11-24, owner chose "option B").
-- When a kiosk call reaches a parent whose phone is already on a normal phone
-- call or an internet call (WhatsApp, Meet…), the parent app still rings, but
-- quietly (call-waiting style), and tells the server here. The kiosk then shows
-- "<name> is on another call · still ringing…" until the ring ends as usual
-- (answered, declined or missed after 45 s). Nothing is charged; billing is untouched.

-- When this parent's phone said "on another call" for the current ring.
-- Compared with invited_at, so a re-invite starts clean.
alter table public.call_participants add column if not exists busy_elsewhere_at timestamptz;

-- Parent app: "my phone is on another call" for a call that is ringing for me.
-- Only the parent being rung can set it; anything else does nothing.
create or replace function public.parent_on_other_call(p_call_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.call_participants cp set busy_elsewhere_at = now()
    from public.parents p
   where cp.call_id = p_call_id and cp.outcome = 'ringing'
     and p.phone = cp.phone and p.id = auth.uid();
end;
$$;
revoke execute on function public.parent_on_other_call(uuid) from public, anon;
grant execute on function public.parent_on_other_call(uuid) to authenticated;

-- Kiosk call status: same as before, plus 'on_other_call' for each person.
create or replace function public.kiosk_call_status(p_call_id uuid)
 returns json
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_call     public.calls;
  v_balance  numeric(10,1);
  v_ended_by text;
  v_rate     numeric(10,1);
  v_next     timestamptz;
begin
  select c.* into v_call from public.calls c
    join public.kiosks k on k.id = c.kiosk_id
   where c.id = p_call_id and k.auth_user_id = auth.uid();
  if not found then
    raise exception 'Call not found';
  end if;
  select balance into v_balance from public.students where id = v_call.student_id;
  v_rate := public.call_current_rate(v_call.id);

  select min(cp.meter_started_at + make_interval(secs => cp.meter_minutes * 60)) into v_next
    from public.call_participants cp
   where cp.call_id = v_call.id and cp.meter_started_at is not null and cp.left_at is null;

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
    'rate', v_rate,
    'base_rate', public.call_rate(v_call.call_type),
    'balance', v_balance,
    -- Paid up to this moment (the next meter minute). If the balance can't
    -- pay it, the kiosk hangs up here (and the server ends it anyway).
    'paid_until', coalesce(v_next, v_call.connected_at),
    'can_pay_next_minute', v_balance >= public.call_rate(v_call.call_type),
    -- Everyone invited: 'ringing', 'in_call', 'left', 'missed' or 'declined'.
    'participants', coalesce((
      select json_agg(json_build_object(
               'slot', cp.contact_slot,
               'name', coalesce(sc.contact_name, 'Contact ' || cp.contact_slot),
               'state', case
                          when cp.outcome = 'ringing' then 'ringing'
                          when cp.joined_at is not null and cp.left_at is null then 'in_call'
                          -- re-invited after leaving, and that ring was missed or declined
                          when cp.outcome in ('missed', 'declined') and (cp.left_at is null or cp.invited_at > cp.left_at)
                            then cp.outcome
                          when cp.joined_at is not null then 'left'
                          else cp.outcome
                        end,
               -- Ringing, and their phone said it's on another call (this ring).
               'on_other_call', cp.outcome = 'ringing' and cp.busy_elsewhere_at is not null
                                and cp.busy_elsewhere_at >= cp.invited_at,
               'invited_at', cp.invited_at) order by cp.contact_slot)
        from public.call_participants cp
        left join public.student_contacts sc
          on sc.student_id = v_call.student_id and sc.slot = cp.contact_slot
       where cp.call_id = v_call.id), '[]'::json)
  );
end;
$function$;

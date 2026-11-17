-- Conference re-invite fixes (2026-11-17, found in testing).
-- 1. parent_decline_call: only acts if THIS parent's row is really ringing.
--    A stray Decline (e.g. from a phone that already hung up) does nothing,
--    so it can never end a call by mistake.
-- 2. kiosk_call_status: someone who joined, left, was invited again and then
--    missed or declined that ring is shown as 'missed' / 'declined', not 'left'.

create or replace function public.parent_decline_call(p_call_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.call_participants cp set outcome = 'declined'
    from public.parents p
   where cp.call_id = p_call_id and cp.outcome = 'ringing'
     and p.phone = cp.phone and p.id = auth.uid();
  if not found then
    return;  -- this parent wasn't being rung: nothing to decline
  end if;

  if not exists (select 1 from public.call_participants
                  where call_id = p_call_id
                    and (outcome = 'ringing' or (joined_at is not null and left_at is null))) then
    perform public.end_call(p_call_id, 'declined');
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.kiosk_call_status(p_call_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
                          -- re-invited after leaving, and that ring was missed or declined
                          when cp.outcome in ('missed', 'declined') and (cp.left_at is null or cp.invited_at > cp.left_at)
                            then cp.outcome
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
$function$;

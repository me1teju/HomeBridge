-- Conference price per family member (owner's decision, 2026-11-18).
-- A call now costs the normal rate PER PARENT IN THE CALL, counted at the start
-- of each minute (tokens still come off at the start of every minute):
--   video 2 tokens × parents in the call   (1-to-1 = 2, 3-way = 4, 4-way = 6)
--   audio 1.5 tokens × parents in the call  (1-to-1 = 1.5, 3-way = 3)
-- Someone who joins mid-minute is counted from the next minute; someone who
-- leaves stops being counted from the next minute. A 1-to-1 call costs the same
-- as before. If the balance can't pay the next minute at the current price, the
-- call ends ("no tokens"), as before.

-- Price per minute of this call right now.
create or replace function public.call_current_rate(p_call_id uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select (public.call_rate(c.call_type) * greatest(1, (
            select count(*) from public.call_participants cp
             where cp.call_id = c.id and cp.joined_at is not null and cp.left_at is null)))::numeric(10,1)
    from public.calls c
   where c.id = p_call_id;
$$;
revoke execute on function public.call_current_rate(uuid) from public, anon, authenticated;

-- Billing: same as before, but each minute is charged at the current price.
create or replace function public.charge_due_minutes(p_call_id uuid, p_until timestamptz)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_call    public.calls;
  v_rate    numeric(10,1);
  v_due     integer;
  v_balance numeric(10,1);
begin
  select * into v_call from public.calls where id = p_call_id for update;
  if v_call.connected_at is null then
    return true;  -- nobody joined: nothing to charge
  end if;

  -- Minutes started so far: 0–60 s = 1, 61–120 s = 2, ...
  v_due := greatest(1, ceil(extract(epoch from (p_until - v_call.connected_at)) / 60.0)::integer);

  while v_call.minutes_charged < v_due loop
    v_rate := public.call_current_rate(v_call.id);  -- rate × parents in the call now
    select balance into v_balance from public.students where id = v_call.student_id for update;
    if v_balance < v_rate then
      return false;
    end if;

    update public.students set balance = balance - v_rate
     where id = v_call.student_id
    returning balance into v_balance;

    insert into public.call_charges (call_id, minute_number, tokens, balance_after)
    values (v_call.id, v_call.minutes_charged + 1, v_rate, v_balance);

    update public.calls
       set minutes_charged = minutes_charged + 1,
           tokens_charged  = tokens_charged + v_rate
     where id = v_call.id
    returning * into v_call;
  end loop;
  return true;
end;
$$;
revoke execute on function public.charge_due_minutes(uuid, timestamptz) from public, anon, authenticated;

-- Kiosk call status: 'rate' is now the current price (rate × parents in the
-- call), plus 'base_rate' (one parent) so the kiosk can say what adding someone costs.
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
  v_rate     numeric(10,1);
begin
  select c.* into v_call from public.calls c
    join public.kiosks k on k.id = c.kiosk_id
   where c.id = p_call_id and k.auth_user_id = auth.uid();
  if not found then
    raise exception 'Call not found';
  end if;
  select balance into v_balance from public.students where id = v_call.student_id;
  v_rate := public.call_current_rate(v_call.id);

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
    -- The call is paid up to this moment. If the balance can't pay the next
    -- minute, the kiosk hangs up here (and the server ends it anyway).
    'paid_until', v_call.connected_at + make_interval(secs => v_call.minutes_charged * 60),
    'can_pay_next_minute', v_balance >= v_rate,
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
revoke execute on function public.kiosk_call_status(uuid) from public, anon;
grant execute on function public.kiosk_call_status(uuid) to authenticated;

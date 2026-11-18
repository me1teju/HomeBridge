-- Each family member has their own meter (owner's decision, 2026-11-18).
-- A conference is billed like separate 1-to-1 calls happening at the same time:
--   • a parent's meter starts when THEY join (not when the call started), and
--     charges the normal rate (video 2, audio 1.5) at the start of each of
--     THEIR minutes: on joining, 1:00 after joining, 2:00 after, ...
--   • when a parent leaves, only their meter stops; leaving and being added
--     again starts a NEW meter (its first minute is charged again)
--   • all meters take tokens from the same student balance; if any due minute
--     can't be paid, the WHOLE call ends ("no tokens"), as before
-- A 1-to-1 call costs exactly the same as before.
-- Replaces the "count the people at each minute mark" rule of 20261118071539.

-- ---------------------------------------------------------------------
-- The meter of each person in a call
-- ---------------------------------------------------------------------
alter table public.call_participants
  add column meter_started_at timestamptz,                -- when their current stretch in the call began
  add column meter_minutes    integer not null default 0; -- minutes charged for that stretch

-- Each charge row now says whose meter it was for. A minute of one meter can
-- only be charged once (old rows from before this change have no participant).
alter table public.call_charges
  add column participant_id   uuid references public.call_participants (id) on delete cascade,
  add column stint_started_at timestamptz;
alter table public.call_charges drop constraint call_charges_call_id_minute_number_key;
create unique index call_charges_one_per_meter_minute
  on public.call_charges (participant_id, stint_started_at, minute_number)
  where participant_id is not null;
create unique index call_charges_one_per_call_minute_old
  on public.call_charges (call_id, minute_number)
  where participant_id is null;

-- Anyone in a call right now (should be nobody): start their meter as if
-- the minutes they're in were already paid, so nothing is charged twice.
update public.call_participants cp
   set meter_started_at = cp.joined_at,
       meter_minutes = greatest(1, ceil(extract(epoch from (now() - cp.joined_at)) / 60.0)::integer)
  from public.calls c
 where c.id = cp.call_id and c.status = 'connected'
   and cp.joined_at is not null and cp.left_at is null;


-- ---------------------------------------------------------------------
-- Billing: charge every meter minute that has started up to p_until,
-- oldest first. Returns false if the balance couldn't pay one (the caller
-- then ends the call). calls.minutes_charged now counts charged minutes of
-- all meters together (= rows in call_charges).
-- ---------------------------------------------------------------------
create or replace function public.charge_due_minutes(p_call_id uuid, p_until timestamptz)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_call    public.calls;
  v_part    public.call_participants;
  v_rate    numeric(10,1);
  v_balance numeric(10,1);
begin
  select * into v_call from public.calls where id = p_call_id for update;
  if v_call.connected_at is null then
    return true;  -- nobody joined: nothing to charge
  end if;
  v_rate := public.call_rate(v_call.call_type);

  loop
    -- The meter whose next minute starts first. Minute 1 is due on joining;
    -- minute n+1 is due once MORE than n×60 s have passed (1:00 exactly = 1 minute).
    select cp.* into v_part from public.call_participants cp
     where cp.call_id = p_call_id
       and cp.meter_started_at is not null and cp.left_at is null
       and (cp.meter_minutes = 0
            or cp.meter_started_at + make_interval(secs => cp.meter_minutes * 60) < p_until)
     order by cp.meter_started_at + make_interval(secs => cp.meter_minutes * 60), cp.contact_slot
     limit 1
       for update of cp;
    exit when not found;

    select balance into v_balance from public.students where id = v_call.student_id for update;
    if v_balance < v_rate then
      return false;
    end if;

    update public.students set balance = balance - v_rate
     where id = v_call.student_id
    returning balance into v_balance;

    insert into public.call_charges
      (call_id, participant_id, stint_started_at, minute_number, tokens, balance_after)
    values (v_call.id, v_part.id, v_part.meter_started_at, v_part.meter_minutes + 1, v_rate, v_balance);

    update public.call_participants set meter_minutes = meter_minutes + 1 where id = v_part.id;

    update public.calls
       set minutes_charged = minutes_charged + 1,
           tokens_charged  = tokens_charged + v_rate
     where id = v_call.id;
  end loop;
  return true;
end;
$$;
revoke execute on function public.charge_due_minutes(uuid, timestamptz) from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- LiveKit says a parent joined: start their meter and charge their minute 1.
-- A repeated "joined" message for someone already in the call changes nothing.
-- ---------------------------------------------------------------------
create or replace function public.call_parent_joined(p_room text, p_slot integer)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
begin
  select * into v_call from public.calls where livekit_room = p_room for update;
  if not found or v_call.status not in ('ringing', 'connected') then
    return;
  end if;

  update public.call_participants
     set joined_at = coalesce(joined_at, now()), left_at = null, outcome = 'joined',
         meter_started_at = now(), meter_minutes = 0
   where call_id = v_call.id and contact_slot = p_slot
     and (joined_at is null or left_at is not null);  -- not already in the call

  if v_call.status = 'ringing' then
    update public.calls set status = 'connected', connected_at = now() where id = v_call.id;
  end if;
  perform public.bill_call(v_call.id);  -- this person's minute 1 is charged right away
end;
$$;
revoke execute on function public.call_parent_joined(text, integer) from public, anon, authenticated;
grant execute on function public.call_parent_joined(text, integer) to service_role;


-- ---------------------------------------------------------------------
-- LiveKit says someone left. A parent: charge any minute of theirs that has
-- already started (the 5-second job may not have run yet), then stop their
-- meter. The kiosk, or the last parent: the call ends.
-- ---------------------------------------------------------------------
create or replace function public.call_participant_left(p_room text, p_slot integer)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
begin
  select * into v_call from public.calls where livekit_room = p_room for update;
  if not found then
    return;
  end if;

  if p_slot is null then
    -- The kiosk left the room
    perform public.end_call(v_call.id, 'hung_up');
    return;
  end if;

  if v_call.status = 'connected' then
    perform public.charge_due_minutes(v_call.id, now());
  end if;

  update public.call_participants set left_at = now()
   where call_id = v_call.id and contact_slot = p_slot and left_at is null;

  -- No parent left in the call: end it.
  if not exists (select 1 from public.call_participants
                  where call_id = v_call.id and joined_at is not null and left_at is null) then
    perform public.end_call(v_call.id, 'parent_left');
  end if;
end;
$$;
revoke execute on function public.call_participant_left(text, integer) from public, anon, authenticated;
grant execute on function public.call_participant_left(text, integer) to service_role;


-- ---------------------------------------------------------------------
-- Kiosk call status. Same as 20261118071539, except:
--   'rate'       = tokens a minute right now, all meters together (unchanged)
--   'paid_until' = when the next meter minute starts (the next charge)
--   'can_pay_next_minute' = the balance can pay that next charge (one person)
-- ---------------------------------------------------------------------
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

-- 2026-11-19 (owner's requests after the phone test run)
--
-- 1. 15-SECOND GRACE when someone drops out of a call (bug B4).
--    A short internet hiccup makes LiveKit do a "full reconnect": the phone
--    leaves the room and joins again a few seconds later. Until now the server
--    ended the call (kiosk) or dropped the parent the moment LiveKit said "left".
--    Now "left" is only written down (calls.kiosk_left_at /
--    call_participants.left_pending_at). If the same person joins again within
--    15 seconds the note is wiped and the call goes on. Otherwise bill_all_calls
--    (every 5 s) finishes the leave AS OF THE MOMENT THEY LEFT: no minute that
--    starts during the grace is charged unless they come back.
--    Real hang-ups stay instant: the kiosk's End button calls kiosk_end_call,
--    and the parent app's End button now calls parent_leave_call (new).
--    Each LiveKit connection has its own id (sid). A late "left" from an old
--    connection is ignored once a newer connection of that person has joined.
--
-- 2. LOGGING IN AT ANOTHER KIOSK DURING A CALL is refused.
--    Until now a login at kiosk B ended the student's session at kiosk A, which
--    ended a running call there. Now, while the student has a call ringing or
--    running at another kiosk, kiosk B shows "This ID is in a call at another
--    kiosk right now…". Without a call, B logs in and A is logged out as before.

alter table public.calls add column if not exists kiosk_left_at timestamptz;
alter table public.calls add column if not exists kiosk_sid text;
alter table public.call_participants add column if not exists left_pending_at timestamptz;
alter table public.call_participants add column if not exists livekit_sid text;

-- How long a dropped person has to come back.
create or replace function public.call_leave_grace()
returns interval language sql immutable as $$ select interval '15 seconds' $$;


-- ---------------------------------------------------------------------
-- Charging: as before, but a meter whose owner has dropped out (grace) gets no
-- minute that starts after they dropped. If they come back, the minute is
-- charged then (the meter just carries on).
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
            or cp.meter_started_at + make_interval(secs => cp.meter_minutes * 60)
               < least(p_until, coalesce(cp.left_pending_at, p_until)))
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
-- Ending a call at a given moment (the moment someone dropped out, or now).
-- end_call(id, reason) = end_call_at(id, reason, now()), as before.
-- ---------------------------------------------------------------------
create or replace function public.end_call_at(p_call_id uuid, p_reason text, p_at timestamptz)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
  v_at   timestamptz;
begin
  select * into v_call from public.calls where id = p_call_id for update;
  if not found or v_call.status not in ('ringing', 'connected') then
    return;  -- already over
  end if;
  v_at := least(coalesce(p_at, now()), now());

  if v_call.status = 'connected' then
    perform public.charge_due_minutes(p_call_id, v_at);
  end if;

  update public.calls
     set status = case
                    when v_call.status = 'connected' then 'ended'
                    when p_reason = 'no_answer' then 'missed'
                    else 'ended'
                  end,
         ended_at = v_at,
         end_reason = p_reason
   where id = p_call_id;

  update public.call_participants
     set outcome = case when outcome = 'ringing' then 'missed' else outcome end,
         left_at = case when joined_at is not null and left_at is null
                        then least(v_at, coalesce(left_pending_at, v_at)) else left_at end,
         left_pending_at = null
   where call_id = p_call_id;
end;
$$;
revoke execute on function public.end_call_at(uuid, text, timestamptz) from public, anon, authenticated;

create or replace function public.end_call(p_call_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.end_call_at(p_call_id, p_reason, now());
end;
$$;
revoke execute on function public.end_call(uuid, text) from public, anon, authenticated;

-- While the kiosk has dropped out, charge only up to the moment it dropped.
create or replace function public.bill_call(p_call_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_until timestamptz;
begin
  select least(now(), coalesce(kiosk_left_at, now())) into v_until from public.calls where id = p_call_id;
  if not public.charge_due_minutes(p_call_id, coalesce(v_until, now())) then
    perform public.end_call(p_call_id, 'no_balance');
  end if;
end;
$$;
revoke execute on function public.bill_call(uuid) from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- LiveKit webhooks (now with the connection id, p_sid).
-- ---------------------------------------------------------------------

-- A parent joined (or came back within the grace).
create or replace function public.call_parent_joined(p_room text, p_slot integer, p_sid text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
begin
  select * into v_call from public.calls where livekit_room = p_room for update;
  if not found or v_call.status not in ('ringing', 'connected') then
    return;
  end if;

  -- Came back within the grace: same meter goes on.
  update public.call_participants
     set left_pending_at = null, livekit_sid = coalesce(p_sid, livekit_sid)
   where call_id = v_call.id and contact_slot = p_slot
     and joined_at is not null and left_at is null;

  -- New join (first time, or after really leaving): a new meter.
  update public.call_participants
     set joined_at = coalesce(joined_at, now()), left_at = null, left_pending_at = null,
         outcome = 'joined', meter_started_at = now(), meter_minutes = 0, livekit_sid = p_sid
   where call_id = v_call.id and contact_slot = p_slot
     and (joined_at is null or left_at is not null);

  if v_call.status = 'ringing' then
    update public.calls set status = 'connected', connected_at = now() where id = v_call.id;
  end if;
  perform public.bill_call(v_call.id);  -- minute 1 (or minutes missed during the grace)
end;
$$;
revoke execute on function public.call_parent_joined(text, integer, text) from public, anon, authenticated;
grant execute on function public.call_parent_joined(text, integer, text) to service_role;

-- The kiosk joined (or came back within the grace).
create or replace function public.call_kiosk_joined(p_room text, p_sid text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
begin
  select * into v_call from public.calls where livekit_room = p_room for update;
  if not found or v_call.status not in ('ringing', 'connected') then
    return;
  end if;
  update public.calls set kiosk_left_at = null, kiosk_sid = coalesce(p_sid, kiosk_sid) where id = v_call.id;
  if v_call.status = 'connected' then
    perform public.bill_call(v_call.id);  -- minutes held back during the grace
  end if;
end;
$$;
revoke execute on function public.call_kiosk_joined(text, text) from public, anon, authenticated;
grant execute on function public.call_kiosk_joined(text, text) to service_role;

-- Someone left: only noted. bill_all_calls finishes it after the grace.
create or replace function public.call_participant_left(p_room text, p_slot integer, p_sid text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
begin
  select * into v_call from public.calls where livekit_room = p_room for update;
  if not found or v_call.status not in ('ringing', 'connected') then
    return;
  end if;

  if p_slot is null then
    -- The kiosk. Ignore a late "left" of an older connection.
    update public.calls set kiosk_left_at = coalesce(kiosk_left_at, now())
     where id = v_call.id
       and (p_sid is null or kiosk_sid is null or kiosk_sid = p_sid);
    return;
  end if;

  if v_call.status = 'connected' then
    perform public.charge_due_minutes(v_call.id, now());  -- minutes that already started
  end if;
  update public.call_participants set left_pending_at = coalesce(left_pending_at, now())
   where call_id = v_call.id and contact_slot = p_slot
     and joined_at is not null and left_at is null
     and (p_sid is null or livekit_sid is null or livekit_sid = p_sid);
end;
$$;
revoke execute on function public.call_participant_left(text, integer, text) from public, anon, authenticated;
grant execute on function public.call_participant_left(text, integer, text) to service_role;

-- The old 2-argument versions (used by the webhook until it is redeployed) go through the new ones.
create or replace function public.call_parent_joined(p_room text, p_slot integer)
returns void language sql security definer set search_path = '' as $$
  select public.call_parent_joined(p_room, p_slot, null::text);
$$;
create or replace function public.call_participant_left(p_room text, p_slot integer)
returns void language sql security definer set search_path = '' as $$
  select public.call_participant_left(p_room, p_slot, null::text);
$$;
revoke execute on function public.call_parent_joined(text, integer) from public, anon, authenticated;
revoke execute on function public.call_participant_left(text, integer) from public, anon, authenticated;
grant execute on function public.call_parent_joined(text, integer) to service_role;
grant execute on function public.call_participant_left(text, integer) to service_role;


-- ---------------------------------------------------------------------
-- Parent pressed End in the app: leave at once (no grace).
-- ---------------------------------------------------------------------
create or replace function public.parent_leave_call(p_call_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
  v_phone text := public.my_parent_phone();
begin
  if v_phone is null then
    raise exception 'Not signed in';
  end if;
  select * into v_call from public.calls where id = p_call_id for update;
  if not found or v_call.status not in ('ringing', 'connected') then
    return;  -- already over
  end if;
  if not exists (select 1 from public.call_participants
                  where call_id = p_call_id and phone = v_phone
                    and joined_at is not null and left_at is null) then
    return;  -- not in this call
  end if;

  if v_call.status = 'connected' then
    perform public.charge_due_minutes(p_call_id, now());
  end if;
  update public.call_participants
     set left_at = least(now(), coalesce(left_pending_at, now())), left_pending_at = null
   where call_id = p_call_id and phone = v_phone
     and joined_at is not null and left_at is null;

  if not exists (select 1 from public.call_participants
                  where call_id = p_call_id and joined_at is not null and left_at is null) then
    perform public.end_call(p_call_id, 'parent_left');
  end if;
end;
$$;
revoke execute on function public.parent_leave_call(uuid) from public, anon;
grant execute on function public.parent_leave_call(uuid) to authenticated;


-- ---------------------------------------------------------------------
-- The 5-second job: as before, plus finishing leaves whose grace is over.
-- ---------------------------------------------------------------------
create or replace function public.bill_all_calls()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_at timestamptz;
begin
  -- Nobody answered within 45 seconds: missed, nothing charged.
  for v_id in select id from public.calls
               where status = 'ringing' and created_at < now() - interval '45 seconds' loop
    perform public.end_call(v_id, 'no_answer');
  end loop;

  -- Someone added to a running call didn't answer within 45 seconds.
  update public.call_participants cp set outcome = 'missed'
    from public.calls c
   where c.id = cp.call_id and c.status = 'connected'
     and cp.outcome = 'ringing' and cp.invited_at < now() - interval '45 seconds';

  for v_id in select c.id from public.calls c
                join public.kiosk_sessions s on s.id = c.session_id
               where c.status in ('ringing', 'connected') and s.ended_at is not null loop
    perform public.end_call(v_id, 'session_ended');
  end loop;

  -- New: the kiosk dropped out and didn't come back within the grace.
  for v_id, v_at in select id, kiosk_left_at from public.calls
                     where status in ('ringing', 'connected')
                       and kiosk_left_at < now() - public.call_leave_grace() loop
    perform public.end_call_at(v_id, 'hung_up', v_at);
  end loop;

  -- New: a parent dropped out and didn't come back within the grace.
  for v_id in select distinct cp.call_id from public.call_participants cp
                join public.calls c on c.id = cp.call_id
               where c.status = 'connected' and cp.left_at is null
                 and cp.left_pending_at < now() - public.call_leave_grace() loop
    select max(left_pending_at) into v_at from public.call_participants
     where call_id = v_id and left_at is null
       and left_pending_at < now() - public.call_leave_grace();
    -- First charge any minute that started before they dropped (it's still owed).
    perform public.bill_call(v_id);
    update public.call_participants
       set left_at = left_pending_at, left_pending_at = null
     where call_id = v_id and left_at is null
       and left_pending_at < now() - public.call_leave_grace();
    if not exists (select 1 from public.call_participants
                    where call_id = v_id and joined_at is not null and left_at is null) then
      perform public.end_call_at(v_id, 'parent_left', v_at);
    end if;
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
revoke execute on function public.bill_all_calls() from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- Kiosk login: refused while this ID is in a call at ANOTHER kiosk.
-- (Otherwise as before: one student per kiosk, one kiosk per student.)
-- ---------------------------------------------------------------------
create or replace function public.kiosk_student_login(p_student_code text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk   public.kiosks;
  v_student public.students;
  v_session uuid;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    raise exception 'This phone is not a registered kiosk';
  end if;
  if not v_kiosk.is_enabled then
    raise exception 'This kiosk is switched off. Please see the operator.';
  end if;

  select * into v_student from public.students
   where student_code = upper(regexp_replace(coalesce(p_student_code, ''), '\s', '', 'g'))
     and deleted_at is null
   for update;  -- two kiosks logging in the same ID at the same moment wait for each other
  if not found then
    raise exception 'ID not found. Check the number on your ID card.';
  end if;
  if v_student.is_blocked then
    raise exception 'This ID is blocked. Please see the operator.';
  end if;

  -- New: in a call at another kiosk → don't log in (and don't end that call).
  if exists (select 1 from public.calls
              where student_id = v_student.id and status in ('ringing', 'connected')
                and kiosk_id <> v_kiosk.id) then
    raise exception 'This ID is in a call at another kiosk right now. Please try again after the call ends.';
  end if;

  -- Only one student at a time on THIS kiosk.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'new_login'
   where kiosk_id = v_kiosk.id and ended_at is null;

  -- Only one kiosk at a time for THIS student: end the session elsewhere.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'other_kiosk'
   where student_id = v_student.id and ended_at is null;

  insert into public.kiosk_sessions (kiosk_id, student_id)
  values (v_kiosk.id, v_student.id)
  returning id into v_session;

  update public.kiosks set last_seen_at = now() where id = v_kiosk.id;

  return json_build_object('session_id', v_session) :: jsonb
         || public.kiosk_student_view(v_student.id) :: jsonb;
end;
$$;

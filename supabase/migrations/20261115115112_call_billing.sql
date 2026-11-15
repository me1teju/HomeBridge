-- =====================================================================
-- Phase 5: calls and live billing (spec section 5)
--
--  • Video = 2 tokens/min, audio = 1.5 tokens/min. Tokens come off at the
--    START of every connected minute, so any part of a minute costs a full
--    minute: 1:00 → 1 minute, 1:01 → 2 minutes, 5:30 → 6 minutes.
--  • The clock starts when the first parent joins (told to us by LiveKit).
--    Nothing is charged if nobody joins. Ringing > 45 s = missed.
--  • Only the server charges. A job runs every 5 seconds and charges each
--    new minute; the kiosk only displays what the server says.
--  • When the balance can't pay for the next minute, the call is ended.
--  • call_charges has one row per charged minute and a unique rule, so a
--    minute can never be charged twice.
-- =====================================================================

create extension if not exists pg_cron;

alter table public.calls
  add column session_id     uuid references public.kiosk_sessions (id),
  add column room_closed_at timestamptz;   -- when the LiveKit room was shut (step 2)

-- At most one open call per student and per kiosk.
create unique index calls_one_open_per_student on public.calls (student_id)
  where status in ('ringing', 'connected');
create unique index calls_one_open_per_kiosk on public.calls (kiosk_id)
  where status in ('ringing', 'connected');


-- Tokens per minute
create function public.call_rate(p_call_type text) returns numeric
language sql immutable set search_path = '' as $$
  select case p_call_type when 'video' then 2.0 when 'audio' then 1.5 end::numeric(10,1);
$$;


-- ---------------------------------------------------------------------
-- Charge every minute that has started up to p_until.
-- Returns false if the balance couldn't pay for a minute.
-- (Internal: only other server functions call this.)
-- ---------------------------------------------------------------------
create function public.charge_due_minutes(p_call_id uuid, p_until timestamptz)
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

  v_rate := public.call_rate(v_call.call_type);
  -- Minutes started so far: 0–60 s = 1, 61–120 s = 2, ...
  v_due := greatest(1, ceil(extract(epoch from (p_until - v_call.connected_at)) / 60.0)::integer);

  while v_call.minutes_charged < v_due loop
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


-- ---------------------------------------------------------------------
-- End a call (any reason). Charges any minute that has started, then closes it.
-- Reasons: hung_up, no_answer, no_balance, parent_left, session_ended, replaced, room_finished
-- ---------------------------------------------------------------------
create function public.end_call(p_call_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
begin
  select * into v_call from public.calls where id = p_call_id for update;
  if not found or v_call.status not in ('ringing', 'connected') then
    return;  -- already over
  end if;

  if v_call.status = 'connected' then
    perform public.charge_due_minutes(p_call_id, now());
  end if;

  update public.calls
     set status = case
                    when v_call.status = 'connected' then 'ended'
                    when p_reason = 'no_answer' then 'missed'
                    else 'ended'
                  end,
         ended_at = now(),
         end_reason = p_reason
   where id = p_call_id;

  update public.call_participants
     set outcome = case when outcome = 'ringing' then 'missed' else outcome end,
         left_at = case when joined_at is not null and left_at is null then now() else left_at end
   where call_id = p_call_id;
end;
$$;


-- Charge one connected call up to now; end it if the balance has run out.
create function public.bill_call(p_call_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.charge_due_minutes(p_call_id, now()) then
    perform public.end_call(p_call_id, 'no_balance');
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- The job that runs every 5 seconds.
-- ---------------------------------------------------------------------
create function public.bill_all_calls()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  -- Nobody answered within 45 seconds: missed, nothing charged.
  for v_id in select id from public.calls
               where status = 'ringing' and created_at < now() - interval '45 seconds' loop
    perform public.end_call(v_id, 'no_answer');
  end loop;

  -- The student logged out / timed out / was moved to another kiosk: end the call.
  for v_id in select c.id from public.calls c
                join public.kiosk_sessions s on s.id = c.session_id
               where c.status in ('ringing', 'connected') and s.ended_at is not null loop
    perform public.end_call(v_id, 'session_ended');
  end loop;

  -- Connected calls: charge each new minute as it starts.
  for v_id in select id from public.calls where status = 'connected' loop
    perform public.bill_call(v_id);
  end loop;
end;
$$;

select cron.schedule('bill-calls', '5 seconds', 'select public.bill_all_calls()');


-- ---------------------------------------------------------------------
-- Kiosk: start a call to one contact (conference calls come in Phase 7).
-- The Edge Function "start-call" calls this as the kiosk, then gives the
-- kiosk its LiveKit pass for the room.
-- ---------------------------------------------------------------------
create function public.kiosk_start_call(p_session_id uuid, p_slot integer, p_call_type text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_session public.kiosk_sessions;
  v_student public.students;
  v_contact public.student_contacts;
  v_call_id uuid := gen_random_uuid();
  v_old     uuid;
begin
  if p_call_type not in ('audio', 'video') then
    raise exception 'Unknown call type';
  end if;

  select ks.* into v_session from public.kiosk_sessions ks
    join public.kiosks k on k.id = ks.kiosk_id
   where ks.id = p_session_id and k.auth_user_id = auth.uid() and k.is_enabled and ks.ended_at is null;
  if not found then
    raise exception 'Session ended. Please log in again.';
  end if;

  select * into v_student from public.students where id = v_session.student_id for update;
  if v_student.is_blocked or v_student.deleted_at is not null then
    raise exception 'This ID is blocked. Please see the operator.';
  end if;

  select * into v_contact from public.student_contacts
   where student_id = v_student.id and slot = p_slot;
  if not found then
    raise exception 'This contact is not set up. Ask the operator to add it.';
  end if;

  if v_student.balance < public.call_rate(p_call_type) then
    raise exception 'Not enough tokens for a % call. Please recharge with the operator.', p_call_type;
  end if;

  -- Any call still open on this kiosk or for this student (e.g. after a crash) is ended first.
  for v_old in select id from public.calls
                where status in ('ringing', 'connected')
                  and (kiosk_id = v_session.kiosk_id or student_id = v_student.id) loop
    perform public.end_call(v_old, 'replaced');
  end loop;

  insert into public.calls (id, student_id, kiosk_id, session_id, call_type, livekit_room)
  values (v_call_id, v_student.id, v_session.kiosk_id, v_session.id, p_call_type, 'hb-' || v_call_id);

  insert into public.call_participants (call_id, contact_slot, phone, parent_id)
  values (v_call_id, p_slot, v_contact.phone,
          (select id from public.parents where phone = v_contact.phone));

  return json_build_object('call_id', v_call_id, 'room', 'hb-' || v_call_id,
                           'call_type', p_call_type, 'contact_name', v_contact.contact_name,
                           'slot', p_slot);
end;
$$;


-- Kiosk: what's happening in my call? (polled every few seconds by the call screen)
create function public.kiosk_call_status(p_call_id uuid)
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
    'minutes_charged', v_call.minutes_charged,
    'tokens_charged', v_call.tokens_charged,
    'rate', public.call_rate(v_call.call_type),
    'balance', v_balance,
    -- The call is paid up to this moment. If the balance can't pay the next
    -- minute, the kiosk hangs up here (and the server ends it anyway).
    'paid_until', v_call.connected_at + make_interval(secs => v_call.minutes_charged * 60),
    'can_pay_next_minute', v_balance >= public.call_rate(v_call.call_type)
  );
end;
$$;


-- Kiosk: hang up (button) or give up ringing.
create function public.kiosk_end_call(p_call_id uuid, p_reason text default 'hung_up')
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.calls c join public.kiosks k on k.id = c.kiosk_id
                  where c.id = p_call_id and k.auth_user_id = auth.uid()) then
    raise exception 'Call not found';
  end if;
  perform public.end_call(p_call_id,
    case when p_reason in ('no_answer', 'no_balance') then p_reason else 'hung_up' end);
end;
$$;


-- ---------------------------------------------------------------------
-- Called by our LiveKit webhook (Edge Function, step 2) – server only.
-- ---------------------------------------------------------------------
create function public.call_parent_joined(p_room text, p_slot integer)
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
     set joined_at = coalesce(joined_at, now()), left_at = null, outcome = 'joined'
   where call_id = v_call.id and contact_slot = p_slot;

  if v_call.status = 'ringing' then
    update public.calls set status = 'connected', connected_at = now() where id = v_call.id;
    perform public.bill_call(v_call.id);  -- minute 1 is charged right away
  end if;
end;
$$;

create function public.call_participant_left(p_room text, p_slot integer)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
begin
  select * into v_call from public.calls where livekit_room = p_room;
  if not found then
    return;
  end if;

  if p_slot is null then
    -- The kiosk left the room
    perform public.end_call(v_call.id, 'hung_up');
    return;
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


-- Who may call what
revoke execute on function public.call_rate(text) from public, anon;
revoke execute on function public.charge_due_minutes(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.end_call(uuid, text) from public, anon, authenticated;
revoke execute on function public.bill_call(uuid) from public, anon, authenticated;
revoke execute on function public.bill_all_calls() from public, anon, authenticated;
revoke execute on function public.call_parent_joined(text, integer) from public, anon, authenticated;
revoke execute on function public.call_participant_left(text, integer) from public, anon, authenticated;
revoke execute on function public.kiosk_start_call(uuid, integer, text) from public, anon;
revoke execute on function public.kiosk_call_status(uuid) from public, anon;
revoke execute on function public.kiosk_end_call(uuid, text) from public, anon;

grant execute on function public.call_parent_joined(text, integer) to service_role;
grant execute on function public.call_participant_left(text, integer) to service_role;
grant execute on function public.kiosk_start_call(uuid, integer, text) to authenticated;
grant execute on function public.kiosk_call_status(uuid) to authenticated;
grant execute on function public.kiosk_end_call(uuid, text) to authenticated;

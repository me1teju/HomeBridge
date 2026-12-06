-- Security audit run 1 (2026-12-06), finding "unbounded ring rate" (owner decision: 5 in 10 minutes).
-- A kiosk could call a contact and hang up again and again with no limit: every time the parent's
-- phone rang full-screen and got a "Missed call" alert, and unanswered calls cost nothing.
-- Now: at most 5 UNANSWERED rings from the same student to the same contact in 10 minutes. The 6th
-- start or "Add person" is refused with a plain message saying when to try again. Answered calls
-- don't count, and other contacts can still be called.
--
-- How rings are counted: a new call (or a new person added) is a new call_participants row; ringing
-- the same person again inside a running call reuses that row, so `rings` counts those re-rings.
-- A ring counts as unanswered while the row was never answered (meter_started_at is null).

alter table public.call_participants add column rings integer not null default 1;

-- Unanswered rings from this student to this phone in the last 10 minutes, and when the oldest of
-- them stops counting (= when the student may try again). Server-only helper.
create function public.unanswered_rings(p_student_id uuid, p_phone text)
returns table (rings bigint, retry_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(cp.rings), 0), min(cp.invited_at) + interval '10 minutes'
    from public.call_participants cp
    join public.calls c on c.id = cp.call_id
   where c.student_id = p_student_id
     and cp.phone = p_phone
     and cp.invited_at > now() - interval '10 minutes'
     and cp.meter_started_at is null;
$$;
revoke execute on function public.unanswered_rings(uuid, text) from public, anon, authenticated;

-- The refusal message, e.g. "Balaji isn't answering. Please try again after 4:35 pm."
create function public.ring_limit_check(p_student_id uuid, p_phone text, p_name text)
returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  c_max_unanswered constant integer := 5;
  v_rings bigint;
  v_retry timestamptz;
begin
  select u.rings, u.retry_at into v_rings, v_retry from public.unanswered_rings(p_student_id, p_phone) u;
  if v_rings >= c_max_unanswered then
    raise exception '% isn''t answering. Please try again after %.', p_name,
      lower(to_char(v_retry at time zone 'Asia/Kolkata', 'FMHH12:MI am'));
  end if;
end;
$$;
revoke execute on function public.ring_limit_check(uuid, text, text) from public, anon, authenticated;


-- Same as 20261119154437_parent_busy_check.sql, plus the ring limit.
create or replace function public.kiosk_start_call(p_session_id uuid, p_slot integer, p_call_type text)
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

  -- Don't ring a parent who is already in (or being rung for) another call.
  if public.parent_busy_elsewhere(v_contact.phone, null, v_student.id, v_session.kiosk_id) then
    raise exception '% is on another call right now. Please try again in a few minutes.', v_contact.contact_name;
  end if;

  -- New: at most 5 unanswered rings to this contact in 10 minutes.
  perform public.ring_limit_check(v_student.id, v_contact.phone, v_contact.contact_name);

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
revoke execute on function public.kiosk_start_call(uuid, integer, text) from public, anon;
grant execute on function public.kiosk_start_call(uuid, integer, text) to authenticated;


-- Same as 20261119154437_parent_busy_check.sql, plus the ring limit and the re-ring counter.
create or replace function public.kiosk_add_to_call(p_call_id uuid, p_slot integer)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  c_max_parents constant integer := 3;  -- = MAX_FAMILY_IN_CALL in kiosk app/call.tsx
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
  end if;

  -- At most 3 family members in the call or ringing.
  if (select count(*) from public.call_participants
       where call_id = p_call_id and contact_slot <> p_slot
         and (outcome = 'ringing' or (joined_at is not null and left_at is null))) >= c_max_parents then
    raise exception 'A call can have at most % family members. Wait until someone leaves to add another person.', c_max_parents;
  end if;

  -- Don't ring a parent who is already in (or being rung for) another call.
  if public.parent_busy_elsewhere(v_contact.phone, p_call_id, v_call.student_id, v_call.kiosk_id) then
    raise exception '% is on another call right now. Please try again in a few minutes.', v_contact.contact_name;
  end if;

  -- New: at most 5 unanswered rings to this contact in 10 minutes.
  perform public.ring_limit_check(v_call.student_id, v_contact.phone, v_contact.contact_name);

  if v_part.id is not null then
    -- Missed, declined or left earlier: ring them again (and count the extra ring).
    update public.call_participants
       set outcome = 'ringing', invited_at = now(), push_sent_at = null, end_push_sent_at = null,
           phone = v_contact.phone, parent_id = (select id from public.parents where phone = v_contact.phone),
           is_added = true,
           rings = case when meter_started_at is null then rings + 1 else 1 end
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
revoke execute on function public.kiosk_add_to_call(uuid, integer) from public, anon;
grant execute on function public.kiosk_add_to_call(uuid, integer) to authenticated;

-- 2026-11-19: a parent who is already in a call (or already being rung by
-- another kiosk) is not rung again.
--
-- Found in the phone test run (bug B5): Kiosk A was in a call with a parent,
-- Kiosk B (another student) called the same parent. The parent's phone showed
-- B's full-screen ringing on top of the running call; Answer got stuck on
-- "Connecting…", the parent could no longer see or end call A, and call A kept
-- charging. Now the second kiosk is refused before anything rings:
-- "<name> is on another call right now…" (no call made, no tokens used).
--
-- Busy = in an open call (ringing or connected) with this phone number either
-- joined and not left, or still ringing. Calls of the same student or the same
-- kiosk don't count: kiosk_start_call ends those first ('replaced').
-- An advisory lock per phone number stops two kiosks that call the same parent
-- at the same instant from both getting through.

create or replace function public.parent_busy_elsewhere(
  p_phone text, p_call_id uuid, p_student_id uuid, p_kiosk_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  -- Held until the calling transaction ends (the call row is then visible).
  perform pg_advisory_xact_lock(hashtext('parent-phone:' || p_phone));
  return exists (
    select 1
      from public.call_participants cp
      join public.calls c on c.id = cp.call_id
     where cp.phone = p_phone
       and c.status in ('ringing', 'connected')
       and c.id is distinct from p_call_id
       and c.student_id <> p_student_id
       and c.kiosk_id is distinct from p_kiosk_id
       and (cp.outcome = 'ringing' or (cp.joined_at is not null and cp.left_at is null)));
end;
$$;
revoke execute on function public.parent_busy_elsewhere(text, uuid, uuid, uuid) from public, anon, authenticated;


-- Same as before (20261115115112_call_billing.sql), plus the busy check.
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

  -- New: don't ring a parent who is already in (or being rung for) another call.
  if public.parent_busy_elsewhere(v_contact.phone, null, v_student.id, v_session.kiosk_id) then
    raise exception '% is on another call right now. Please try again in a few minutes.', v_contact.contact_name;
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
revoke execute on function public.kiosk_start_call(uuid, integer, text) from public, anon;
grant execute on function public.kiosk_start_call(uuid, integer, text) to authenticated;


-- Same as before (20261118155947_conference_max_three_parents.sql), plus the busy check.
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

  -- New: don't ring a parent who is already in (or being rung for) another call.
  if public.parent_busy_elsewhere(v_contact.phone, p_call_id, v_call.student_id, v_call.kiosk_id) then
    raise exception '% is on another call right now. Please try again in a few minutes.', v_contact.contact_name;
  end if;

  if v_part.id is not null then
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
revoke execute on function public.kiosk_add_to_call(uuid, integer) from public, anon;
grant execute on function public.kiosk_add_to_call(uuid, integer) to authenticated;

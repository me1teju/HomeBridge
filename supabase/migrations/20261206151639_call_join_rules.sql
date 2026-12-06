-- Security audit run 1 (2026-12-06), two findings about joining a call.
--
-- (#3, owner decision: block rejoining completely) A family member who DECLINED, was MISSED or HUNG
-- UP could get back into a running call by opening the call link (homebridge://call?id=...) or with
-- the 2-hour room pass they already had. Tested on phones 2026-12-06: a declined parent rejoined and
-- the student was charged a fresh first minute. Now only someone being rung RIGHT NOW (outcome
-- 'ringing': first ring or a re-invite from the kiosk's "Add person") can join, plus a person still in
-- the call who reconnects within the 15-second leave grace. Everyone else:
--   * answer-call refuses them ("You are no longer in this call."), and
--   * if they join with an old room pass, the webhook asks call_parent_allowed() and removes them.
--
-- (#4) A late or repeated LiveKit "joined" message from the SAME connection that had just left
-- cancelled that leave, so a departed person's meter kept charging. The "left" side already ignored
-- old connections; now the "joined" side ignores a join from the connection that is already leaving
-- (same LiveKit sid). A real reconnect always comes with a new sid, so it still cancels the leave.

-- ---------------------------------------------------------------------------------------------
-- #3: who may get a room pass
create or replace function public.parent_answer_call(p_call_id uuid)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_room    text;
  v_type    text;
  v_status  text;
  v_name    text;
  v_slot    smallint;
  v_outcome text;
  v_joined  timestamptz;
  v_left    timestamptz;
begin
  select c.livekit_room, c.call_type, c.status, s.full_name, cp.contact_slot, cp.outcome, cp.joined_at, cp.left_at
    into v_room, v_type, v_status, v_name, v_slot, v_outcome, v_joined, v_left
    from public.calls c
    join public.call_participants cp on cp.call_id = c.id
    join public.parents p on p.phone = cp.phone and p.id = auth.uid()
    join public.students s on s.id = c.student_id
   where c.id = p_call_id;
  if not found then
    raise exception 'Call not found';
  end if;
  if v_status not in ('ringing', 'connected') then
    raise exception 'This call has already ended';
  end if;
  -- New: only while being rung, or still in the call (reconnecting within the grace).
  if not (v_outcome = 'ringing' or (v_joined is not null and v_left is null)) then
    raise exception 'You are no longer in this call.';
  end if;
  return json_build_object('room', v_room, 'slot', v_slot, 'call_type', v_type, 'student_name', v_name);
end;
$$;
-- (grants unchanged: execute stays with authenticated)

-- ---------------------------------------------------------------------------------------------
-- #3 + #4: a family member joined the room (LiveKit webhook)
create or replace function public.call_parent_joined(p_room text, p_slot integer, p_sid text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call public.calls;
  v_n    integer := 0;
begin
  select * into v_call from public.calls where livekit_room = p_room for update;
  if not found or v_call.status not in ('ringing', 'connected') then
    return;
  end if;

  -- Came back within the grace: same meter goes on.
  -- New (#4): a late "joined" from the connection that is already leaving is ignored.
  update public.call_participants
     set left_pending_at = null, livekit_sid = coalesce(p_sid, livekit_sid)
   where call_id = v_call.id and contact_slot = p_slot
     and joined_at is not null and left_at is null
     and not (left_pending_at is not null and p_sid is not null and livekit_sid = p_sid);
  get diagnostics v_n = row_count;

  -- Answering a ring (first time, or after the kiosk re-invited them): a new meter.
  -- New (#3): only while being rung. Declined / missed / hung up = not let back in.
  if v_n = 0 then
    update public.call_participants
       set joined_at = coalesce(joined_at, now()), left_at = null, left_pending_at = null,
           outcome = 'joined', meter_started_at = now(), meter_minutes = 0, livekit_sid = p_sid
     where call_id = v_call.id and contact_slot = p_slot
       and outcome = 'ringing';
    get diagnostics v_n = row_count;
  end if;

  if v_n = 0 then
    return;  -- not let in: the webhook removes them (call_parent_allowed() is false)
  end if;

  if v_call.status = 'ringing' then
    update public.calls set status = 'connected', connected_at = now() where id = v_call.id;
  end if;
  perform public.bill_call(v_call.id);  -- minute 1 (or minutes missed during the grace)
end;
$$;
-- (grants unchanged: service_role only)

-- New (#3): may this family member stay in the room? Asked by the webhook after every join.
create function public.call_parent_allowed(p_room text, p_slot integer)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.calls c
      join public.call_participants cp on cp.call_id = c.id
     where c.livekit_room = p_room and c.status in ('ringing', 'connected')
       and cp.contact_slot = p_slot
       and cp.outcome = 'joined' and cp.joined_at is not null and cp.left_at is null
  );
$$;
revoke execute on function public.call_parent_allowed(text, integer) from public, anon, authenticated;
grant execute on function public.call_parent_allowed(text, integer) to service_role;

-- ---------------------------------------------------------------------------------------------
-- #4: the kiosk joined (or came back within the grace)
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
  -- New: a late "joined" from the kiosk connection that is already leaving is ignored.
  if v_call.kiosk_left_at is not null and p_sid is not null and v_call.kiosk_sid = p_sid then
    return;
  end if;
  update public.calls set kiosk_left_at = null, kiosk_sid = coalesce(p_sid, kiosk_sid) where id = v_call.id;
  if v_call.status = 'connected' then
    perform public.bill_call(v_call.id);  -- minutes held back during the grace
  end if;
end;
$$;
-- (grants unchanged: service_role only)

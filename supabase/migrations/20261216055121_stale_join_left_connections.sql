-- A late "joined" from a connection that already left is ignored (security audit run 2, lead 3,
-- 2026-12-16).
-- Before: call_parent_joined / call_kiosk_joined only ignored a late "joined" from the ONE
-- connection that was leaving right now. Example: Mum's connection A drops, she reconnects as B,
-- then B leaves too. If LiveKit then delivers A's "joined" late (e.g. a retry after an error), it
-- cancelled B's leave, and her meter kept charging the student with nobody there. A late "joined"
-- after the kiosk re-invited her even started a new meter (minute 1 charged).
-- Now: every call keeps the ids of the connections that LiveKit said have left (calls.left_sids).
-- LiveKit never reuses a connection id after "left" (a reconnect gets a new id), so a "joined"
-- from one of these ids is always late and changes nothing.
-- The three functions are the same as before (20261206151639_call_join_rules.sql and
-- 20261119160400_leave_grace_and_login_in_call.sql) apart from the lines marked "New (lead 3)".

alter table public.calls add column left_sids text[] not null default '{}';
comment on column public.calls.left_sids is
  'LiveKit connection ids (participant sid) of parents and the kiosk that have left this call; a later "joined" from one of them is ignored.';

-- ---------------------------------------------------------------------------------------------
-- Someone left the room (LiveKit webhook).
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

  -- New (lead 3): remember that this connection is gone for good.
  if p_sid is not null and not (p_sid = any(v_call.left_sids)) then
    update public.calls set left_sids = array_append(left_sids, p_sid) where id = v_call.id;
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
-- (grants unchanged: service_role only)

-- ---------------------------------------------------------------------------------------------
-- A family member joined the room (LiveKit webhook).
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

  -- New (lead 3): a "joined" from a connection that already left arrived late: ignore it.
  if p_sid is not null and p_sid = any(v_call.left_sids) then
    return;
  end if;

  -- Came back within the grace: same meter goes on.
  -- A late "joined" from the connection that is already leaving is ignored.
  update public.call_participants
     set left_pending_at = null, livekit_sid = coalesce(p_sid, livekit_sid)
   where call_id = v_call.id and contact_slot = p_slot
     and joined_at is not null and left_at is null
     and not (left_pending_at is not null and p_sid is not null and livekit_sid = p_sid);
  get diagnostics v_n = row_count;

  -- Answering a ring (first time, or after the kiosk re-invited them): a new meter.
  -- Only while being rung. Declined / missed / hung up = not let back in.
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

-- ---------------------------------------------------------------------------------------------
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
  -- New (lead 3): a "joined" from a kiosk connection that already left arrived late: ignore it.
  if p_sid is not null and p_sid = any(v_call.left_sids) then
    return;
  end if;
  -- A late "joined" from the kiosk connection that is already leaving is ignored.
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

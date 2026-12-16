-- A family member's room pass works only for the ring it was given for (security audit run 2,
-- lead 4, 2026-12-16).
-- Before: the pass was named after the contact slot only ("parent-2") and lasted 2 hours. A family
-- member who declined, was missed or hung up could rejoin with their old pass; if the kiosk rang
-- that slot again (also after staff changed the slot's phone number), the old pass was let in and
-- metered like the new answer.
-- Now: answer-call names the pass after the slot AND the ring ("parent-2-1234", the call_rings id
-- of the ring being answered) and makes it last 15 minutes (LiveKit hands connected phones fresh
-- passes by itself, so long calls go on). The webhook passes the ring number here; a pass from an
-- older ring is not let in and is removed. Passes named the old way ("parent-2", given out before
-- this change) are treated as before.

-- The newest ring of this slot in this call (null when there is none, e.g. calls from before
-- the ring log existed).
create function public.call_parent_ring(p_room text, p_slot integer)
returns bigint
language sql stable security definer set search_path = '' as $$
  select max(r.id)
    from public.call_rings r
    join public.call_participants cp on cp.id = r.participant_id
    join public.calls c on c.id = cp.call_id
   where c.livekit_room = p_room and cp.contact_slot = p_slot;
$$;

-- Joined with a pass for ring p_ring: only the newest ring counts.
create function public.call_parent_joined(p_room text, p_slot integer, p_sid text, p_ring bigint)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_ring is not null and p_ring is distinct from public.call_parent_ring(p_room, p_slot) then
    return;  -- a pass from an older ring: not let in (the webhook removes them)
  end if;
  perform public.call_parent_joined(p_room, p_slot, p_sid);
end;
$$;

-- May this family member stay? Also no for a pass from an older ring.
create function public.call_parent_allowed(p_room text, p_slot integer, p_ring bigint)
returns boolean
language sql stable security definer set search_path = '' as $$
  select (p_ring is null or p_ring = public.call_parent_ring(p_room, p_slot))
     and public.call_parent_allowed(p_room, p_slot);
$$;

revoke execute on function public.call_parent_ring(text, integer) from public, anon, authenticated;
revoke execute on function public.call_parent_joined(text, integer, text, bigint) from public, anon, authenticated;
revoke execute on function public.call_parent_allowed(text, integer, bigint) from public, anon, authenticated;
grant execute on function public.call_parent_ring(text, integer) to service_role;
grant execute on function public.call_parent_joined(text, integer, text, bigint) to service_role;
grant execute on function public.call_parent_allowed(text, integer, bigint) to service_role;

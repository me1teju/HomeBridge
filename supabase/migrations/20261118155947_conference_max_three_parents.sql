-- A call can have at most 4 people: the student + 3 family members
-- (owner's decision, 2026-11-18; was up to 5). Family members who are being
-- rung count too, so the student can't ring a 4th person while 3 are in the
-- call or ringing. Someone who left, missed or declined frees their place.
-- Same as kiosk_add_to_call in 20261116064657, plus the limit check.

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

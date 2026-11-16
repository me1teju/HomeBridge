-- Up to 5 contacts per student (was 3), owner's decision 2026-11-16.
-- Slot numbers 1–5 are now allowed everywhere a contact slot is stored.

alter table public.student_contacts drop constraint student_contacts_slot_check;
alter table public.student_contacts add constraint student_contacts_slot_check check (slot between 1 and 5);

alter table public.call_participants drop constraint call_participants_contact_slot_check;
alter table public.call_participants add constraint call_participants_contact_slot_check
  check (contact_slot between 1 and 5);

alter table public.notifications drop constraint notifications_contact_slot_check;
alter table public.notifications add constraint notifications_contact_slot_check
  check (contact_slot between 1 and 5);

create or replace function public.set_student_contact(
  p_student_id uuid, p_slot smallint, p_contact_name text, p_phone text)
returns public.student_contacts
language plpgsql security definer set search_path = '' as $$
declare
  v_phone text := public.normalize_phone(p_phone);
  v_row   public.student_contacts;
begin
  if not public.is_admin() then
    raise exception 'Only admins can change contacts';
  end if;
  if p_slot not between 1 and 5 then
    raise exception 'Contact slot must be between 1 and 5';
  end if;
  if v_phone !~ '^\+91[0-9]{10}$' then
    raise exception 'Phone number must be a 10-digit Indian mobile number';
  end if;
  if coalesce(trim(p_contact_name), '') = '' then
    raise exception 'Contact name is required';
  end if;
  if not exists (select 1 from public.students where id = p_student_id and deleted_at is null) then
    raise exception 'Student not found';
  end if;
  if exists (select 1 from public.student_contacts
             where student_id = p_student_id and phone = v_phone and slot <> p_slot) then
    raise exception 'This phone number is already a contact for this student';
  end if;

  insert into public.student_contacts (student_id, slot, contact_name, phone)
  values (p_student_id, p_slot, trim(p_contact_name), v_phone)
  on conflict (student_id, slot)
    do update set contact_name = excluded.contact_name, phone = excluded.phone
  returning * into v_row;
  return v_row;
end;
$$;

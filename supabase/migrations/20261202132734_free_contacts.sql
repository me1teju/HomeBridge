-- Parent contacts are free (owner, 2026-12-02, branch feature/nfc-cards; correction list item 1).
-- Adding or changing a contact never costs tokens any more, in the Campus app and the Super app.
-- (Before: 50 tokens for each new number, with a 5-minute undo / free number fix.)
--
-- 1. NEW table contact_changes: a log of every contact added or changed (who, when, old and new
--    number). History will show it instead of "contact fees" (correction list item 7).
--    contact_fees keeps the fees already charged; its rules are untouched.
-- 2. set_student_contact() (existing function, owner approved changing it): no balance check, no
--    token deduction, no contact_fees row; each new or changed number goes into contact_changes.
--    Same number with only a new name: free and not logged, as before.
-- 3. card_save_parents() (added by this feature): contacts saved with a card are logged too.
-- Fees already charged stay as they are (and still count in the balance check).
-- revert_contact_fee() is unchanged; the apps no longer offer the undo.

-- 1. The log ----------------------------------------------------------------------
create table public.contact_changes (
  id                     bigint generated always as identity primary key,
  student_id             uuid not null references public.students (id),
  student_code           text not null,
  zone_id                uuid references public.staff (id),
  slot                   smallint not null check (slot between 1 and 5),
  action                 text not null check (action in ('added', 'changed')),
  contact_name           text not null,
  phone                  text not null,
  previous_contact_name  text,      -- 'changed': the contact this one replaced
  previous_phone         text,
  staff_id               uuid references public.staff (id) on delete set null,
  staff_name             text not null,
  created_at             timestamptz not null default now()
);
create index contact_changes_student on public.contact_changes (student_id, created_at desc);
create index contact_changes_zone on public.contact_changes (zone_id, created_at desc);
create index contact_changes_created on public.contact_changes (created_at desc);

alter table public.contact_changes enable row level security;
revoke all on public.contact_changes from anon;
revoke insert, update, delete, truncate on public.contact_changes from authenticated;
create policy "contact changes read" on public.contact_changes for select to authenticated
  using (public.is_super_user() or zone_id = public.my_zone_id());

-- Log rows never change (same guard as the other logs).
create trigger contact_changes_frozen
  before update or delete on public.contact_changes
  for each row execute function public.balance_changes_frozen();


-- 2. set_student_contact: free ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_student_contact(p_student_id uuid, p_slot smallint, p_contact_name text, p_phone text)
 RETURNS student_contacts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_phone   text := public.normalize_phone(p_phone);
  v_staff   public.staff;
  v_student public.students;
  v_old     public.student_contacts;
  v_row     public.student_contacts;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active;
  if not found then
    raise exception 'Only admins can change contacts';
  end if;
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your campus';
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
  select * into v_student from public.students
   where id = p_student_id and deleted_at is null
     for update;
  if not found then
    raise exception 'Student not found';
  end if;
  if exists (select 1 from public.student_contacts
             where student_id = p_student_id and phone = v_phone and slot <> p_slot) then
    raise exception 'This phone number is already a contact for this student';
  end if;

  select * into v_old from public.student_contacts where student_id = p_student_id and slot = p_slot;

  if not (found and v_old.phone = v_phone) then
    -- A new number (empty slot or a different number): free, logged.
    insert into public.contact_changes (student_id, student_code, zone_id, slot, action, contact_name, phone,
                                        previous_contact_name, previous_phone, staff_id, staff_name)
    values (p_student_id, v_student.student_code, v_student.zone_id, p_slot,
            case when v_old.phone is null then 'added' else 'changed' end,
            trim(p_contact_name), v_phone, v_old.contact_name, v_old.phone, v_staff.id, v_staff.full_name);
  end if;

  insert into public.student_contacts (student_id, slot, contact_name, phone)
  values (p_student_id, p_slot, trim(p_contact_name), v_phone)
  on conflict (student_id, slot)
    do update set contact_name = excluded.contact_name, phone = excluded.phone
  returning * into v_row;
  return v_row;
end;
$function$;


-- 3. Contacts saved with a card are logged too (same as 20261202094442, plus the log) ----
create or replace function public.card_save_parents(p_student_id uuid, p_parents jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_staff public.staff;
begin
  select * into v_staff from public.staff where id = auth.uid();
  insert into public.student_contacts (student_id, slot, contact_name, phone)
  select p_student_id, e.n::smallint, trim(e.v->>'name'), public.normalize_phone(e.v->>'phone')
    from jsonb_array_elements(p_parents) with ordinality as e(v, n);
  insert into public.contact_changes (student_id, student_code, zone_id, slot, action, contact_name, phone,
                                      staff_id, staff_name)
  select s.id, s.student_code, s.zone_id, c.slot, 'added', c.contact_name, c.phone,
         v_staff.id, coalesce(v_staff.full_name, 'Card')
    from public.student_contacts c join public.students s on s.id = c.student_id
   where c.student_id = p_student_id;
end;
$$;
revoke execute on function public.card_save_parents(uuid, jsonb) from public, anon, authenticated;

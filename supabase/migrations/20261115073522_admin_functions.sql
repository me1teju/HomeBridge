-- =====================================================================
-- HomeBridge – Phase 2, step 2: server functions for admins/operators
--
-- These are the ONLY way to change students, contacts and balances.
-- Each function checks who is calling before doing anything.
-- Apps call them like: supabase.rpc('recharge_student', {...})
-- =====================================================================


-- Turns "98765 43210", "09876543210", "919876543210" into "+919876543210".
create function public.normalize_phone(p_phone text) returns text
language sql immutable set search_path = '' as $$
  select case
    when d ~ '^[0-9]{10}$'   then '+91' || d
    when d ~ '^0[0-9]{10}$'  then '+91' || substr(d, 2)
    when d ~ '^91[0-9]{10}$' then '+' || d
    else p_phone
  end
  from (select regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') as d) x;
$$;


-- ---------------------------------------------------------------------
-- Students (admins only)
-- ---------------------------------------------------------------------

-- Create a student. Student IDs: 3–20 letters, numbers or dashes.
create function public.create_student(p_student_code text, p_full_name text)
returns public.students
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := upper(trim(p_student_code));
  v_row  public.students;
begin
  if not public.is_admin() then
    raise exception 'Only admins can add students';
  end if;
  if v_code !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Student ID must be 3–20 letters, numbers or dashes';
  end if;
  if coalesce(trim(p_full_name), '') = '' then
    raise exception 'Student name is required';
  end if;
  if exists (select 1 from public.students
             where upper(student_code) = v_code and deleted_at is null) then
    raise exception 'Student ID % already exists', v_code;
  end if;

  insert into public.students (student_code, full_name)
  values (v_code, trim(p_full_name))
  returning * into v_row;
  return v_row;
end;
$$;

-- Change a student's ID or name.
create function public.update_student(p_student_id uuid, p_student_code text, p_full_name text)
returns public.students
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := upper(trim(p_student_code));
  v_row  public.students;
begin
  if not public.is_admin() then
    raise exception 'Only admins can edit students';
  end if;
  if v_code !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Student ID must be 3–20 letters, numbers or dashes';
  end if;
  if coalesce(trim(p_full_name), '') = '' then
    raise exception 'Student name is required';
  end if;
  if exists (select 1 from public.students
             where upper(student_code) = v_code and deleted_at is null
               and id <> p_student_id) then
    raise exception 'Student ID % already exists', v_code;
  end if;

  update public.students
     set student_code = v_code, full_name = trim(p_full_name)
   where id = p_student_id and deleted_at is null
  returning * into v_row;
  if not found then
    raise exception 'Student not found';
  end if;
  return v_row;
end;
$$;

-- "Delete" a student: hidden, balance set to 0 (unused tokens are lost),
-- contacts removed. Recharge and call history are kept.
create function public.delete_student(p_student_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Only admins can delete students';
  end if;

  update public.students
     set deleted_at = now(), balance = 0
   where id = p_student_id and deleted_at is null;
  if not found then
    raise exception 'Student not found';
  end if;

  delete from public.student_contacts where student_id = p_student_id;
end;
$$;

-- Block or unblock a student (e.g. lost ID card).
create function public.set_student_blocked(p_student_id uuid, p_blocked boolean, p_reason text default null)
returns public.students
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.students;
begin
  if not public.is_admin() then
    raise exception 'Only admins can block students';
  end if;

  update public.students
     set is_blocked = p_blocked,
         blocked_reason = case when p_blocked then nullif(trim(p_reason), '') else null end
   where id = p_student_id and deleted_at is null
  returning * into v_row;
  if not found then
    raise exception 'Student not found';
  end if;
  return v_row;
end;
$$;


-- ---------------------------------------------------------------------
-- Contacts (admins only): up to 3 per student, slots 1–3
-- ---------------------------------------------------------------------

-- Add or replace the contact in a slot.
create function public.set_student_contact(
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
  if p_slot not between 1 and 3 then
    raise exception 'Contact slot must be 1, 2 or 3';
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

create function public.remove_student_contact(p_student_id uuid, p_slot smallint)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Only admins can change contacts';
  end if;
  delete from public.student_contacts where student_id = p_student_id and slot = p_slot;
end;
$$;


-- ---------------------------------------------------------------------
-- Recharge (admins AND operators)
-- Only 50, 100 or 200. Saves one log entry per recharge.
-- "for update" locks the student row, so two recharges at the same
-- moment can't overwrite each other.
-- ---------------------------------------------------------------------
create function public.recharge_student(p_student_code text, p_amount integer)
returns public.recharges
language plpgsql security definer set search_path = '' as $$
declare
  v_staff   public.staff;
  v_student public.students;
  v_row     public.recharges;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active;
  if not found then
    raise exception 'Only admins and operators can recharge';
  end if;
  if p_amount is null or p_amount not in (50, 100, 200) then
    raise exception 'Recharge amount must be 50, 100 or 200';
  end if;

  select * into v_student from public.students
   where upper(student_code) = upper(trim(p_student_code)) and deleted_at is null
   for update;
  if not found then
    raise exception 'Student ID not found';
  end if;

  update public.students
     set balance = balance + p_amount,
         -- balance is back above the warning level, so the next drop can alert again
         low_balance_alert_sent = case when balance + p_amount >= 20 then false
                                       else low_balance_alert_sent end
   where id = v_student.id
  returning * into v_student;

  insert into public.recharges (student_id, student_code, staff_id, staff_name, amount, new_balance)
  values (v_student.id, v_student.student_code, v_staff.id, v_staff.full_name, p_amount, v_student.balance)
  returning * into v_row;
  return v_row;
end;
$$;


-- ---------------------------------------------------------------------
-- Who may run these functions: logged-in users only (each function
-- then checks the role itself). Logged-out visitors can't run them.
-- ---------------------------------------------------------------------
revoke execute on function
  public.create_student(text, text),
  public.update_student(uuid, text, text),
  public.delete_student(uuid),
  public.set_student_blocked(uuid, boolean, text),
  public.set_student_contact(uuid, smallint, text, text),
  public.remove_student_contact(uuid, smallint),
  public.recharge_student(text, integer)
from public, anon;

grant execute on function
  public.create_student(text, text),
  public.update_student(uuid, text, text),
  public.delete_student(uuid),
  public.set_student_blocked(uuid, boolean, text),
  public.set_student_contact(uuid, smallint, text, text),
  public.remove_student_contact(uuid, smallint),
  public.recharge_student(text, integer)
to authenticated;

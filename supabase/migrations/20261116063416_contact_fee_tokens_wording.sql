-- Contact fee messages say "tokens" (like the rest of the apps), owner's decision 2026-11-16.
-- Same function as in 20261116062730_contact_fee_five_minutes.sql, only the error text changed.

-- ---------------------------------------------------------------------
-- Add or edit a contact
-- ---------------------------------------------------------------------
create or replace function public.set_student_contact(
  p_student_id uuid, p_slot smallint, p_contact_name text, p_phone text)
returns public.student_contacts
language plpgsql security definer set search_path = '' as $$
declare
  c_fee     constant integer := 50;  -- must match CONTACT_FEE in the admin app
  v_phone   text := public.normalize_phone(p_phone);
  v_staff   public.staff;
  v_student public.students;
  v_old     public.student_contacts;
  v_open    public.contact_fees;     -- this slot's paid fee that can still be undone
  v_row     public.student_contacts;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active;
  if not found then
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

  if found and v_old.phone = v_phone then
    null;  -- same number: only the name changes, free, nothing logged

  else
    -- Is the current contact one added by a fee that can still be undone?
    -- Then this is a typo fix: free, logged as a correction.
    if v_old.phone is not null then
      select f.* into v_open from public.contact_fees f
       where f.student_id = p_student_id and f.slot = p_slot
         and f.corrects_fee_id is null
         and f.created_at > now() - interval '5 minutes'
         and not exists (select 1 from public.contact_fee_reversals r where r.fee_id = f.id)
         and (f.phone = v_old.phone
              or exists (select 1 from public.contact_fees c
                          where c.corrects_fee_id = f.id and c.phone = v_old.phone))
       order by f.created_at desc
       limit 1;
    end if;

    if v_open.id is not null then
      insert into public.contact_fees (student_id, student_code, slot, contact_name, phone,
                                       staff_id, staff_name, amount, new_balance,
                                       corrects_fee_id, previous_contact_name, previous_phone)
      values (p_student_id, v_student.student_code, p_slot, trim(p_contact_name), v_phone,
              v_staff.id, v_staff.full_name, 0, v_student.balance,
              v_open.id, v_old.contact_name, v_old.phone);
    else
      -- A new contact: costs the fee.
      if v_student.balance < c_fee then
        raise exception 'Not enough tokens. Please recharge before adding a contact (adding a contact costs % tokens; the balance is %).',
          c_fee, trim_scale(v_student.balance);
      end if;
      update public.students set balance = balance - c_fee
       where id = p_student_id
      returning * into v_student;
      insert into public.contact_fees (student_id, student_code, slot, contact_name, phone,
                                       staff_id, staff_name, amount, new_balance,
                                       previous_contact_name, previous_phone)
      values (p_student_id, v_student.student_code, p_slot, trim(p_contact_name), v_phone,
              v_staff.id, v_staff.full_name, c_fee, v_student.balance,
              v_old.contact_name, v_old.phone);
    end if;
  end if;

  insert into public.student_contacts (student_id, slot, contact_name, phone)
  values (p_student_id, p_slot, trim(p_contact_name), v_phone)
  on conflict (student_id, slot)
    do update set contact_name = excluded.contact_name, phone = excluded.phone
  returning * into v_row;
  return v_row;
end;
$$;



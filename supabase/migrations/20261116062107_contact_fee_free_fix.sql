-- =====================================================================
-- Contact fee: free number fixes and a cleaner undo (owner's decision 2026-11-16)
--  • Fixing the number of a contact within 15 minutes of its fee is FREE
--    (a typo). It's logged as a 0-credit "correction" row pointing at the fee.
--    The 15 minutes count from the original fee, so it can't be stretched.
--  • So a slot has at most one paid fee that can still be undone.
--  • Undo puts the slot back as it was before the fee: the contact it
--    replaced comes back (stored on the fee), or the slot becomes empty.
--  • Corrections can't be undone on their own; undo the original fee.
-- =====================================================================

alter table public.contact_fees
  add column corrects_fee_id       bigint references public.contact_fees (id),
  add column previous_contact_name text,   -- the contact this fee replaced (null = slot was empty)
  add column previous_phone        text;
alter table public.contact_fees
  add constraint contact_fees_paid_or_correction
  check ((corrects_fee_id is null and amount > 0) or (corrects_fee_id is not null and amount = 0));
create index contact_fees_corrects on public.contact_fees (corrects_fee_id);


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
         and f.created_at > now() - interval '15 minutes'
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
        raise exception 'Not enough credits. Please recharge before adding a contact (adding a contact costs % credits; the balance is %).',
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


-- ---------------------------------------------------------------------
-- Undo a contact fee: credits back, slot back to how it was before
-- ---------------------------------------------------------------------
create or replace function public.revert_contact_fee(p_fee_id bigint)
returns public.contact_fee_reversals
language plpgsql security definer set search_path = '' as $$
declare
  v_staff    public.staff;
  v_fee      public.contact_fees;
  v_student  public.students;
  v_current  public.student_contacts;
  v_restored boolean := false;
  v_row      public.contact_fee_reversals;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active;
  if not found then
    raise exception 'Only operators can undo contact fees';
  end if;

  select * into v_fee from public.contact_fees where id = p_fee_id for update;
  if not found then
    raise exception 'Contact fee not found';
  end if;
  if v_fee.corrects_fee_id is not null then
    raise exception 'This was a free number fix. Undo the original contact fee instead';
  end if;
  if exists (select 1 from public.contact_fee_reversals where fee_id = p_fee_id) then
    raise exception 'This contact fee has already been undone';
  end if;
  if v_staff.role <> 'super_user' and v_fee.staff_id is distinct from v_staff.id then
    raise exception 'You can only undo contact fees you charged yourself';
  end if;
  if now() - v_fee.created_at > interval '15 minutes' then
    raise exception 'Too late: a contact fee can only be undone within 15 minutes';
  end if;
  if exists (select 1 from public.contact_fees f
              where f.student_id = v_fee.student_id and f.slot = v_fee.slot
                and f.corrects_fee_id is null and f.created_at > v_fee.created_at
                and not exists (select 1 from public.contact_fee_reversals r where r.fee_id = f.id)) then
    raise exception 'Contact % was changed again after this. Undo the newer change first', v_fee.slot;
  end if;

  update public.students set balance = balance + v_fee.amount
   where id = v_fee.student_id
  returning * into v_student;

  -- Put the slot back, if it still holds the contact this fee added (or its fixed number).
  select * into v_current from public.student_contacts
   where student_id = v_fee.student_id and slot = v_fee.slot;
  if found and (v_current.phone = v_fee.phone
                or exists (select 1 from public.contact_fees c
                            where c.corrects_fee_id = v_fee.id and c.phone = v_current.phone)) then
    if v_fee.previous_phone is not null
       and not exists (select 1 from public.student_contacts
                        where student_id = v_fee.student_id and phone = v_fee.previous_phone
                          and slot <> v_fee.slot) then
      update public.student_contacts
         set contact_name = v_fee.previous_contact_name, phone = v_fee.previous_phone
       where id = v_current.id;
    else
      delete from public.student_contacts where id = v_current.id;
    end if;
    v_restored := true;
  end if;

  insert into public.contact_fee_reversals (fee_id, staff_id, staff_name, amount, new_balance, contact_removed)
  values (v_fee.id, v_staff.id, v_staff.full_name, v_fee.amount, v_student.balance, v_restored)
  returning * into v_row;
  return v_row;
end;
$$;

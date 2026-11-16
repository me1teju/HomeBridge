-- =====================================================================
-- Contact fee (owner's decisions, 2026-11-16)
--  • Adding a contact costs 50 credits, taken from the student's balance.
--  • Charged when a contact goes into an EMPTY slot, or when the phone
--    number in a slot changes (that's a new contact). Name-only edits are free.
--  • Not enough credits → refused: "please recharge before adding a contact".
--  • Removing a contact gives no refund.
--  • Undo: within 15 minutes, operators their own fees, super users anyone's.
--    The 50 credits go back and that contact is removed.
--  • Logs never change: a fee row is never updated or deleted; an undo is a
--    separate contact_fee_reversals row. Names and numbers are copied in.
-- =====================================================================

create table public.contact_fees (
  id            bigint generated always as identity primary key,
  student_id    uuid not null references public.students (id),
  student_code  text not null,
  slot          smallint not null check (slot between 1 and 5),
  contact_name  text not null,
  phone         text not null,
  staff_id      uuid references public.staff (id) on delete set null,
  staff_name    text not null,
  amount        integer not null,
  new_balance   numeric(10,1) not null,
  created_at    timestamptz not null default now()
);
create index contact_fees_student on public.contact_fees (student_id, created_at desc);
create index contact_fees_staff on public.contact_fees (staff_id, created_at desc);

create table public.contact_fee_reversals (
  id               bigint generated always as identity primary key,
  fee_id           bigint not null unique references public.contact_fees (id),  -- each fee can be undone once
  staff_id         uuid references public.staff (id) on delete set null,
  staff_name       text not null,
  amount           integer not null,
  new_balance      numeric(10,1) not null,
  contact_removed  boolean not null,  -- false if the slot had already been changed again
  created_at       timestamptz not null default now()
);

-- Lock down like every other table: read-only, rows filtered by rules.
revoke all on public.contact_fees from anon;
revoke insert, update, delete, truncate on public.contact_fees from authenticated;
alter table public.contact_fees enable row level security;
revoke all on public.contact_fee_reversals from anon;
revoke insert, update, delete, truncate on public.contact_fee_reversals from authenticated;
alter table public.contact_fee_reversals enable row level security;

-- Same as recharges: super users see all; operators see their own.
create policy "contact fees read" on public.contact_fees for select to authenticated
  using (public.is_super_user() or staff_id = auth.uid());
create policy "contact fee reversals read" on public.contact_fee_reversals for select to authenticated
  using (
    public.is_super_user()
    or staff_id = auth.uid()
    or exists (select 1 from public.contact_fees f
               where f.id = contact_fee_reversals.fee_id and f.staff_id = auth.uid())
  );


-- ---------------------------------------------------------------------
-- Add or edit a contact (now charges the fee for a new contact)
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

  -- A new contact (empty slot, or a different number in this slot) costs the fee.
  select * into v_old from public.student_contacts where student_id = p_student_id and slot = p_slot;
  if not found or v_old.phone <> v_phone then
    if v_student.balance < c_fee then
      raise exception 'Not enough credits. Please recharge before adding a contact (adding a contact costs % credits; the balance is %).',
        c_fee, v_student.balance;
    end if;
    update public.students set balance = balance - c_fee
     where id = p_student_id
    returning * into v_student;
    insert into public.contact_fees (student_id, student_code, slot, contact_name, phone,
                                     staff_id, staff_name, amount, new_balance)
    values (p_student_id, v_student.student_code, p_slot, trim(p_contact_name), v_phone,
            v_staff.id, v_staff.full_name, c_fee, v_student.balance);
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
-- Undo a contact fee: credits back, and that contact removed
-- ---------------------------------------------------------------------
create function public.revert_contact_fee(p_fee_id bigint)
returns public.contact_fee_reversals
language plpgsql security definer set search_path = '' as $$
declare
  v_staff   public.staff;
  v_fee     public.contact_fees;
  v_student public.students;
  v_removed boolean;
  v_row     public.contact_fee_reversals;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active;
  if not found then
    raise exception 'Only operators can undo contact fees';
  end if;

  select * into v_fee from public.contact_fees where id = p_fee_id for update;
  if not found then
    raise exception 'Contact fee not found';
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

  update public.students set balance = balance + v_fee.amount
   where id = v_fee.student_id
  returning * into v_student;

  -- Remove the contact, but only if that slot still holds this number.
  delete from public.student_contacts
   where student_id = v_fee.student_id and slot = v_fee.slot and phone = v_fee.phone;
  v_removed := found;

  insert into public.contact_fee_reversals (fee_id, staff_id, staff_name, amount, new_balance, contact_removed)
  values (v_fee.id, v_staff.id, v_staff.full_name, v_fee.amount, v_student.balance, v_removed)
  returning * into v_row;
  return v_row;
end;
$$;

revoke execute on function public.revert_contact_fee(bigint) from public, anon;
grant execute on function public.revert_contact_fee(bigint) to authenticated;

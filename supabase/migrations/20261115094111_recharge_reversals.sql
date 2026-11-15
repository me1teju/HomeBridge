-- =====================================================================
-- Undo a recharge (owner's decisions, 2026-11-15)
--  • Operators can undo only their OWN recharges; super users can undo anyone's.
--  • Only within 15 minutes of the recharge.
--  • Refused if the student has already spent those tokens.
--  • The original recharge row is never changed or deleted. A separate
--    reversal row records who undid it, when, why and the new balance.
-- Also: operators now see only their own recharges; super users see all.
-- =====================================================================

create table public.recharge_reversals (
  id           bigint generated always as identity primary key,
  recharge_id  bigint not null unique references public.recharges (id),  -- each recharge can be undone once
  staff_id     uuid references public.staff (id) on delete set null,
  staff_name   text not null,
  amount       integer not null,
  new_balance  numeric(10,1) not null,
  reason       text,
  created_at   timestamptz not null default now()
);

-- Lock down like every other table: read-only, rows filtered by rules.
revoke all on public.recharge_reversals from anon;
revoke insert, update, delete, truncate on public.recharge_reversals from authenticated;
alter table public.recharge_reversals enable row level security;


-- ---------------------------------------------------------------------
-- Who sees which recharges: super users see all; operators see their own.
-- ---------------------------------------------------------------------
drop policy "recharges read" on public.recharges;
create policy "recharges read" on public.recharges for select to authenticated
  using (public.is_super_user() or staff_id = auth.uid());

-- Reversals: super users see all; operators see reversals of their own
-- recharges, and reversals they did themselves.
create policy "reversals read" on public.recharge_reversals for select to authenticated
  using (
    public.is_super_user()
    or staff_id = auth.uid()
    or exists (select 1 from public.recharges r
               where r.id = recharge_reversals.recharge_id and r.staff_id = auth.uid())
  );


-- ---------------------------------------------------------------------
-- The undo function
-- ---------------------------------------------------------------------
create function public.revert_recharge(p_recharge_id bigint, p_reason text default null)
returns public.recharge_reversals
language plpgsql security definer set search_path = '' as $$
declare
  v_staff    public.staff;
  v_recharge public.recharges;
  v_student  public.students;
  v_row      public.recharge_reversals;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active;
  if not found then
    raise exception 'Only operators can undo recharges';
  end if;

  select * into v_recharge from public.recharges where id = p_recharge_id for update;
  if not found then
    raise exception 'Recharge not found';
  end if;

  if exists (select 1 from public.recharge_reversals where recharge_id = p_recharge_id) then
    raise exception 'This recharge has already been undone';
  end if;

  if v_staff.role <> 'super_user' and v_recharge.staff_id is distinct from v_staff.id then
    raise exception 'You can only undo recharges you made yourself';
  end if;

  if now() - v_recharge.created_at > interval '15 minutes' then
    raise exception 'Too late: a recharge can only be undone within 15 minutes';
  end if;

  select * into v_student from public.students where id = v_recharge.student_id for update;
  if v_student.balance < v_recharge.amount then
    raise exception 'Can''t undo: the student has already used some of these tokens (balance is %)',
      v_student.balance;
  end if;

  update public.students
     set balance = balance - v_recharge.amount
   where id = v_student.id
  returning * into v_student;

  insert into public.recharge_reversals (recharge_id, staff_id, staff_name, amount, new_balance, reason)
  values (v_recharge.id, v_staff.id, v_staff.full_name, v_recharge.amount, v_student.balance,
          nullif(trim(p_reason), ''))
  returning * into v_row;
  return v_row;
end;
$$;

revoke execute on function public.revert_recharge(bigint, text) from public, anon;
grant execute on function public.revert_recharge(bigint, text) to authenticated;

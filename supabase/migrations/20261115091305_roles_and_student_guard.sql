-- =====================================================================
-- 1. New roles (owner's decision, 2026-11-15)
--    operator   = full day-to-day access: students, contacts, blocking,
--                 recharge, history, kiosks
--    super_user = everything an operator can do, plus trends/analysis
--                 (to be built later)
--    Existing 'admin' accounts become 'super_user'.
-- =====================================================================
alter table public.staff drop constraint staff_role_check;
update public.staff set role = 'super_user' where role = 'admin';
alter table public.staff add constraint staff_role_check
  check (role in ('operator', 'super_user'));

-- is_admin() is used by the read rules and server functions from earlier
-- migrations. It now means "any active operator or super user", so
-- operators get full access without rewriting every rule.
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_staff();
$$;

-- For super-user-only features later (trends and analysis).
create function public.is_super_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.staff
    where id = auth.uid() and role = 'super_user' and is_active
  );
$$;


-- =====================================================================
-- 2. Student guard: runs on EVERY insert/update of a student, including
--    rows added in the Supabase dashboard or by CSV import.
-- =====================================================================
create function public.students_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.student_code := upper(trim(new.student_code));
  new.full_name    := trim(new.full_name);

  if new.student_code !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Student ID "%" must be 3–20 letters, numbers or dashes', new.student_code;
  end if;
  if new.full_name = '' then
    raise exception 'Student name is required';
  end if;

  -- New students always start at 0. Tokens only come from a logged recharge.
  if tg_op = 'INSERT' then
    new.balance := 0;
  end if;

  return new;
end;
$$;

create trigger students_guard
  before insert or update on public.students
  for each row execute function public.students_guard();

-- Roll number maker (owner, 2026-12-17; step 2 of "roll numbers").
--
-- Every new student gets an 11-character roll number made by the server, never by a phone:
--     campus code (5)  +  academic year (2)  +  counter (4)
--     MYP01            +  26                 +  0001        = MYP01260001
--
-- Rules:
--   * Academic year: 1 May to 30 April, India time. A card issued between 1 May 2026 and
--     30 April 2027 gets 26 (so January to April 2027 is still 26).
--   * The counter starts at 0001 for each campus in each academic year and goes up by one.
--     After 9999 that campus can't add students until the next academic year.
--   * A campus with an old-style Campus ID (ZONE-01) can't get roll numbers until a super
--     user gives it a code (step 1).
--   * A roll number is never given twice, also not one that belonged to a deleted student.
--   * Two phones adding students at the same moment never get the same number: the counter
--     row is locked while a number is taken. If the save of the student fails, the number
--     is given back (it is all one change), so there are no gaps from failed saves.
--
-- Used only inside the server (step 3 calls it from "Add student"). No app may call it.
-- ADDITIVE ONLY: new table, new functions. Nothing existing changes.

-- 1. One counter per campus code per academic year --------------------------------------
create table public.roll_counters (
  campus_code  text not null check (campus_code ~ '^[A-Z]{3}(0[1-9]|[1-9][0-9])$'),
  ac_year      text not null check (ac_year ~ '^[0-9]{2}$'),
  last_number  integer not null check (last_number between 0 and 9999),
  updated_at   timestamptz not null default now(),
  primary key (campus_code, ac_year)
);
alter table public.roll_counters enable row level security;
revoke all on public.roll_counters from anon, authenticated;
-- Super users may look (e.g. how many roll numbers a campus used this year). Nobody writes.
create policy "roll counters read" on public.roll_counters for select to authenticated
  using (public.is_super_user());
grant select on public.roll_counters to authenticated;

-- 2. The academic year's 2 digits for a moment in time ---------------------------------
--    1 May 2026 00:00 India time to 30 April 2027 23:59 India time → '26'.
create function public.academic_year_digits(p_at timestamptz default now()) returns text
language sql stable set search_path = '' as $$
  select to_char(
    case when extract(month from (p_at at time zone 'Asia/Kolkata')) >= 5
         then (p_at at time zone 'Asia/Kolkata')
         else (p_at at time zone 'Asia/Kolkata') - interval '1 year'
    end, 'YY');
$$;
revoke execute on function public.academic_year_digits(timestamptz) from public, anon, authenticated;

-- 3. The next roll number for a campus -------------------------------------------------
create function public.next_roll_number(p_zone_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_code text;
  v_year text := public.academic_year_digits(now());
  v_n    integer;
  v_roll text;
begin
  select login_id into v_code from public.staff
   where id = p_zone_id and role = 'operator' and deleted_at is null;
  if v_code is null then
    raise exception 'Campus not found';
  end if;
  if not public.is_campus_code(v_code) then
    raise exception 'Campus % still has an old-style Campus ID. A super user must give it a Campus ID like MYP01 before new students can be added.', v_code;
  end if;

  loop
    -- Take the next number; the row stays locked until the whole save is done.
    insert into public.roll_counters as c (campus_code, ac_year, last_number)
    values (v_code, v_year, 1)
    on conflict (campus_code, ac_year)
      do update set last_number = c.last_number + 1, updated_at = now()
       where c.last_number < 9999
    returning last_number into v_n;
    if v_n is null then
      raise exception 'Campus % has used all 9999 roll numbers for this academic year. New students can be added from 1 May.', v_code;
    end if;
    v_roll := v_code || v_year || lpad(v_n::text, 4, '0');
    -- Never give a number that was ever used (also by a deleted student).
    exit when not exists (select 1 from public.students where upper(student_code) = v_roll);
  end loop;
  return v_roll;
end;
$$;
revoke execute on function public.next_roll_number(uuid) from public, anon, authenticated;

-- Campus codes (owner, 2026-12-17; step 1 of "roll numbers").
--
-- Every new student will get a roll number made from the campus code, e.g. MYP01260001
-- (code MYP01 + academic year 26 + counter 0001; the roll number maker is step 2).
-- The campus code IS the Campus ID the campus team logs in with.
--
-- Rules:
--   * A code is 3 capital letters + 2 numbers, 01 to 99 (MYP01, MYP02 …). Never 00.
--     The same 3 letters may be used again with another number.
--   * New campuses must get a code. Old-style Campus IDs (ZONE-01, …) keep working
--     until a super user changes them to a code; that change can be made once.
--   * Once a campus has a code it can never change, and no other campus can ever get
--     it, not even after the campus is removed (roll numbers start with it).
--   * Every code ever given is kept in campus_codes. Those rows never change.
--
-- Changes: new table campus_codes, new helper is_campus_code(), a new trigger on staff,
-- and super_create_zone / super_update_zone get the code rules (everything else in them
-- stays the same). No existing rows change.

-- 1. Every code ever given -----------------------------------------------------------
create table public.campus_codes (
  code        text primary key check (code ~ '^[A-Z]{3}(0[1-9]|[1-9][0-9])$'),
  staff_id    uuid not null references public.staff (id),
  created_at  timestamptz not null default now()
);
alter table public.campus_codes enable row level security;
revoke all on public.campus_codes from anon;
revoke insert, update, delete, truncate on public.campus_codes from authenticated;
create policy "campus codes read" on public.campus_codes for select to authenticated
  using (public.is_super_user() or staff_id = public.my_zone_id());
grant select on public.campus_codes to authenticated;

-- Same "rows never change" guard as the other logs.
create trigger campus_codes_frozen
  before update or delete on public.campus_codes
  for each row execute function public.balance_changes_frozen();

-- 2. Is this text a campus code? -------------------------------------------------------
create function public.is_campus_code(p text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p, '') ~ '^[A-Z]{3}(0[1-9]|[1-9][0-9])$';
$$;
revoke execute on function public.is_campus_code(text) from public, anon, authenticated;

-- 3. The guard on staff: whatever way a Campus ID is set, a code is recorded,
--    can't be taken by a second campus, and can't be changed (removing the campus is fine).
create function public.staff_campus_code_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
begin
  if tg_op = 'UPDATE' and public.is_campus_code(old.login_id)
     and new.login_id is not null and new.login_id is distinct from old.login_id then
    raise exception 'Campus ID % can''t be changed: roll numbers start with it.', old.login_id;
  end if;
  if public.is_campus_code(new.login_id)
     and (tg_op = 'INSERT' or new.login_id is distinct from old.login_id) then
    select staff_id into v_owner from public.campus_codes where code = new.login_id;
    if v_owner is not null and v_owner <> new.id then
      raise exception 'Campus ID % was already used by another campus. Choose another one.', new.login_id;
    end if;
    if v_owner is null then
      insert into public.campus_codes (code, staff_id) values (new.login_id, new.id);
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.staff_campus_code_guard() from public, anon, authenticated;

create trigger staff_campus_code_guard
  before insert or update of login_id on public.staff
  for each row execute function public.staff_campus_code_guard();

-- 4. Adding a campus: same as 20261201142558_campus_wording.sql, but the ID must be a code.
CREATE OR REPLACE FUNCTION public.super_create_zone(p_user_id uuid, p_login_id text, p_name text, p_pin text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_id   text := public.clean_zone_id(p_login_id);
  v_name text := trim(coalesce(p_name, ''));
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage campuses';
  end if;
  if not public.is_campus_code(v_id) then
    raise exception 'Campus ID must be 3 letters and 2 numbers from 01 to 99, e.g. MYP01';
  end if;
  if v_name = '' then
    raise exception 'Please enter the campus name';
  end if;
  perform public.check_zone_pin_format(p_pin);
  if exists (select 1 from public.staff where login_id = v_id)
     or exists (select 1 from public.campus_codes where code = v_id) then
    raise exception 'Campus ID % is already used (or was used by a removed campus). Choose another one.', v_id;
  end if;
  -- Only a fresh hidden zone login, never somebody else's account.
  if not exists (select 1 from auth.users
                  where id = p_user_id and email like 'zone-%@zones.homebridge.invalid')
     or exists (select 1 from public.staff where id = p_user_id) then
    raise exception 'Could not create the campus login. Please try again.';
  end if;

  insert into public.staff (id, full_name, role, is_active, login_id)
  values (p_user_id, v_name, 'operator', true, v_id);
  insert into public.zone_secrets (staff_id, pin_encrypted, pin_set_at)
  values (p_user_id, extensions.pgp_sym_encrypt(p_pin, public.zone_pin_key()), now());
  return p_user_id;
end;
$function$;

-- 5. Editing a campus: same as 20261201142558_campus_wording.sql, plus the code rules.
--    The name can always change. An old-style ID can be changed once, to a code.
CREATE OR REPLACE FUNCTION public.super_update_zone(p_staff_id uuid, p_login_id text, p_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_id   text := public.clean_zone_id(p_login_id);
  v_name text := trim(coalesce(p_name, ''));
  v_old  text;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage campuses';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  select login_id into v_old from public.staff where id = p_staff_id;
  if v_name = '' then
    raise exception 'Please enter the campus name';
  end if;
  if v_id is distinct from v_old then
    if public.is_campus_code(v_old) then
      raise exception 'Campus ID % can''t be changed: roll numbers start with it.', v_old;
    end if;
    if not public.is_campus_code(v_id) then
      raise exception 'Campus ID must be 3 letters and 2 numbers from 01 to 99, e.g. MYP01';
    end if;
    if exists (select 1 from public.staff where login_id = v_id and id <> p_staff_id)
       or exists (select 1 from public.campus_codes where code = v_id and staff_id <> p_staff_id) then
      raise exception 'Campus ID % is already used (or was used by a removed campus). Choose another one.', v_id;
    end if;
  end if;
  update public.staff set login_id = v_id, full_name = v_name where id = p_staff_id;
end;
$function$;

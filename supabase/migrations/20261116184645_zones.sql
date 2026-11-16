-- Zones (2026-11-17)
-- The admin app is used by a TEAM working in a zone, with ONE shared login per
-- zone: a Zone ID (e.g. ZONE-01) + a 6-digit PIN. No email, no "forgot password".
-- A zone is a row in public.staff with role 'operator' (so kiosks, recharges and
-- history keep working unchanged). Super users (separate super app) keep their
-- email + password and are the ONLY ones who can create / edit / block / remove
-- zones and set or VIEW their PINs.
--
-- Under the hood each zone still has a Supabase login with a hidden email that
-- nobody types; the zone-login Edge Function checks the PIN here and then logs in.
-- PINs are encrypted (pgcrypto) with a random key kept in Supabase Vault, so the
-- key is never in the code or the repo.

-- 1. Zone ID + "removed" mark on staff --------------------------------------
alter table public.staff
  add column login_id   text,
  add column deleted_at timestamptz;

alter table public.staff
  add constraint staff_login_id_format check (login_id is null or login_id ~ '^[A-Z0-9-]{3,20}$');
create unique index staff_login_id_unique on public.staff (login_id) where login_id is not null;

-- Existing operators become zones ZONE-01, ZONE-02, ... (no PIN yet: a super
-- user must set one before the zone can log in).
with numbered as (
  select id, row_number() over (order by created_at) as n
    from public.staff where role = 'operator' and login_id is null
)
update public.staff s
   set login_id = 'ZONE-' || lpad(numbered.n::text, 2, '0')
  from numbered where s.id = numbered.id;

-- 2. Zone PINs and wrong-PIN counter (no app can read this table at all) ----
create table public.zone_secrets (
  staff_id      uuid primary key references public.staff(id) on delete cascade,
  pin_encrypted bytea,
  pin_set_at    timestamptz,
  failed_count  integer not null default 0,
  locked_until  timestamptz
);
alter table public.zone_secrets enable row level security;
revoke all on public.zone_secrets from anon, authenticated;
-- (no policies on purpose: only the functions below touch it)

insert into public.zone_secrets (staff_id)
select id from public.staff where role = 'operator'
on conflict do nothing;

-- 3. The encryption key (random, made once, stored in Vault) ----------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'zone_pin_key') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'base64'),
      'zone_pin_key',
      'Encrypts admin-app zone PINs');
  end if;
end $$;

create function public.zone_pin_key() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'zone_pin_key';
$$;
revoke execute on function public.zone_pin_key() from public, anon, authenticated;

-- 4. Small helpers ----------------------------------------------------------
create function public.clean_zone_id(p text) returns text
language sql immutable set search_path = '' as $$
  select upper(regexp_replace(trim(coalesce(p, '')), '\s+', '-', 'g'));
$$;

create function public.check_zone_pin_format(p_pin text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if coalesce(p_pin, '') !~ '^[0-9]{6}$' then
    raise exception 'The PIN must be exactly 6 numbers';
  end if;
end;
$$;

-- Log a zone out everywhere (its phones must log in again with the PIN).
create function public.end_zone_sessions(p_staff_id uuid) returns void
language sql security definer set search_path = '' as $$
  delete from auth.sessions where user_id = p_staff_id;
$$;
revoke execute on function public.end_zone_sessions(uuid) from public, anon, authenticated;

-- A zone that exists, is a zone (not a super user) and isn't removed.
create function public.get_zone_for_update(p_staff_id uuid) returns public.staff
language plpgsql security definer set search_path = '' as $$
declare v public.staff;
begin
  select * into v from public.staff
   where id = p_staff_id and role = 'operator' and deleted_at is null
   for update;
  if not found then
    raise exception 'Zone not found';
  end if;
  return v;
end;
$$;
revoke execute on function public.get_zone_for_update(uuid) from public, anon, authenticated;

-- 5. Super user: list zones (with PIN status, never the PIN itself) ---------
create function public.super_list_zones() returns json
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage zones';
  end if;
  return (
    select coalesce(json_agg(json_build_object(
             'id', s.id, 'login_id', s.login_id, 'name', s.full_name, 'is_active', s.is_active,
             'pin_set', z.pin_encrypted is not null, 'pin_set_at', z.pin_set_at,
             'locked_until', case when z.locked_until > now() then z.locked_until end,
             'kiosks', (select count(*) from public.kiosks k where k.operator_id = s.id),
             'created_at', s.created_at)
           order by s.login_id), '[]'::json)
      from public.staff s
      left join public.zone_secrets z on z.staff_id = s.id
     where s.role = 'operator' and s.deleted_at is null);
end;
$$;

-- 6. Super user: create a zone ----------------------------------------------
-- Called by the create-zone Edge Function (as the super user) right after it
-- made the hidden login p_user_id.
create function public.super_create_zone(p_user_id uuid, p_login_id text, p_name text, p_pin text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id   text := public.clean_zone_id(p_login_id);
  v_name text := trim(coalesce(p_name, ''));
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage zones';
  end if;
  if v_id !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Zone ID must be 3 to 20 letters, numbers or dashes (e.g. ZONE-01)';
  end if;
  if v_name = '' then
    raise exception 'Please enter the zone name';
  end if;
  perform public.check_zone_pin_format(p_pin);
  if exists (select 1 from public.staff where login_id = v_id) then
    raise exception 'Zone ID % is already used. Choose another one.', v_id;
  end if;
  -- Only a fresh hidden zone login, never somebody else's account.
  if not exists (select 1 from auth.users
                  where id = p_user_id and email like 'zone-%@zones.homebridge.invalid')
     or exists (select 1 from public.staff where id = p_user_id) then
    raise exception 'Could not create the zone login. Please try again.';
  end if;

  insert into public.staff (id, full_name, role, is_active, login_id)
  values (p_user_id, v_name, 'operator', true, v_id);
  insert into public.zone_secrets (staff_id, pin_encrypted, pin_set_at)
  values (p_user_id, extensions.pgp_sym_encrypt(p_pin, public.zone_pin_key()), now());
  return p_user_id;
end;
$$;

-- 7. Super user: change a zone's ID or name ---------------------------------
create function public.super_update_zone(p_staff_id uuid, p_login_id text, p_name text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id   text := public.clean_zone_id(p_login_id);
  v_name text := trim(coalesce(p_name, ''));
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage zones';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  if v_id !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Zone ID must be 3 to 20 letters, numbers or dashes (e.g. ZONE-01)';
  end if;
  if v_name = '' then
    raise exception 'Please enter the zone name';
  end if;
  if exists (select 1 from public.staff where login_id = v_id and id <> p_staff_id) then
    raise exception 'Zone ID % is already used. Choose another one.', v_id;
  end if;
  update public.staff set login_id = v_id, full_name = v_name where id = p_staff_id;
end;
$$;

-- 8. Super user: set / change a zone's PIN (logs that zone out everywhere) ---
create function public.super_set_zone_pin(p_staff_id uuid, p_pin text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change zone PINs';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  perform public.check_zone_pin_format(p_pin);
  insert into public.zone_secrets (staff_id) values (p_staff_id) on conflict do nothing;
  update public.zone_secrets
     set pin_encrypted = extensions.pgp_sym_encrypt(p_pin, public.zone_pin_key()),
         pin_set_at = now(), failed_count = 0, locked_until = null
   where staff_id = p_staff_id;
  perform public.end_zone_sessions(p_staff_id);
end;
$$;

-- 9. Super user: see a zone's PIN -------------------------------------------
create function public.super_view_zone_pin(p_staff_id uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare v bytea;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can see zone PINs';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  select pin_encrypted into v from public.zone_secrets where staff_id = p_staff_id;
  if v is null then
    raise exception 'No PIN has been set for this zone yet';
  end if;
  return extensions.pgp_sym_decrypt(v, public.zone_pin_key());
end;
$$;

-- 10. Super user: block / unblock a zone (blocking logs it out) --------------
create function public.super_set_zone_blocked(p_staff_id uuid, p_blocked boolean)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can block zones';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  update public.staff set is_active = not p_blocked where id = p_staff_id;
  if p_blocked then
    perform public.end_zone_sessions(p_staff_id);
  else
    update public.zone_secrets set failed_count = 0, locked_until = null where staff_id = p_staff_id;
  end if;
end;
$$;

-- 11. Super user: remove a zone ----------------------------------------------
-- Kept in the database (marked removed) so old recharges/history still show its
-- name. Its kiosks move to another zone, or are left without a zone.
-- The Zone ID becomes free to use again.
create function public.super_remove_zone(p_staff_id uuid, p_move_kiosks_to uuid default null)
returns integer   -- how many kiosks were moved
language plpgsql security definer set search_path = '' as $$
declare v_moved integer := 0;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can remove zones';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  if p_move_kiosks_to is not null then
    if p_move_kiosks_to = p_staff_id then
      raise exception 'Choose a different zone to take over the kiosks';
    end if;
    perform public.check_kiosk_operator(p_move_kiosks_to);
  end if;
  update public.kiosks set operator_id = p_move_kiosks_to where operator_id = p_staff_id;
  get diagnostics v_moved = row_count;
  update public.staff set is_active = false, deleted_at = now(), login_id = null where id = p_staff_id;
  update public.zone_secrets set pin_encrypted = null, pin_set_at = null where staff_id = p_staff_id;
  perform public.end_zone_sessions(p_staff_id);
  return v_moved;
end;
$$;

-- 12. Zone login check (server only: called by the zone-login Edge Function) --
-- Returns json, never raises, so the wrong-PIN counter is always saved.
-- 5 wrong PINs in a row → that zone is locked for 15 minutes.
create function public.zone_login_check(p_login_id text, p_pin text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_staff public.staff;
  v_sec   public.zone_secrets;
  v_left  integer;
begin
  select * into v_staff from public.staff
   where login_id = public.clean_zone_id(p_login_id) and role = 'operator' and deleted_at is null;
  if not found then
    return json_build_object('ok', false, 'error', 'No zone found with this ID.');
  end if;
  select * into v_sec from public.zone_secrets where staff_id = v_staff.id for update;
  if v_sec.locked_until > now() then
    return json_build_object('ok', false, 'error', format(
      'Too many wrong PINs. Try again in %s minute(s).',
      ceil(extract(epoch from (v_sec.locked_until - now())) / 60)::int));
  end if;
  if not v_staff.is_active then
    return json_build_object('ok', false, 'error', 'This zone ID is blocked. Please contact your super user.');
  end if;
  if v_sec.pin_encrypted is null then
    return json_build_object('ok', false, 'error', 'No PIN has been set for this zone yet. Please contact your super user.');
  end if;

  if coalesce(p_pin, '') = extensions.pgp_sym_decrypt(v_sec.pin_encrypted, public.zone_pin_key()) then
    update public.zone_secrets set failed_count = 0, locked_until = null where staff_id = v_staff.id;
    return json_build_object('ok', true, 'user_id', v_staff.id);
  end if;

  if v_sec.failed_count + 1 >= 5 then
    update public.zone_secrets set failed_count = 0, locked_until = now() + interval '15 minutes'
     where staff_id = v_staff.id;
    return json_build_object('ok', false, 'error', 'Wrong PIN. Too many wrong tries: this zone is locked for 15 minutes.');
  end if;
  update public.zone_secrets set failed_count = failed_count + 1 where staff_id = v_staff.id;
  v_left := 5 - (v_sec.failed_count + 1);
  return json_build_object('ok', false, 'error', format('Wrong PIN. %s tr%s left.', v_left, case when v_left = 1 then 'y' else 'ies' end));
end;
$$;

-- 13. Old staff on/off switch: zones now use super_set_zone_blocked /
-- super_remove_zone, so this one only handles super users from now on.
create or replace function public.set_staff_active(
  p_staff_id      uuid,
  p_active        boolean,
  p_move_kiosks_to uuid default null
)
returns integer
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.staff where id = p_staff_id and role = 'operator') then
    raise exception 'Use the Zones screen to block or remove a zone';
  end if;
  if not public.is_super_user() then
    raise exception 'Only super users can change staff';
  end if;
  if not exists (select 1 from public.staff where id = p_staff_id) then
    raise exception 'Staff member not found';
  end if;
  if p_active then
    update public.staff set is_active = true where id = p_staff_id;
    return 0;
  end if;
  if p_staff_id = auth.uid() then
    raise exception 'You can''t deactivate yourself';
  end if;
  if not exists (select 1 from public.staff
                  where role = 'super_user' and is_active and id <> p_staff_id) then
    raise exception 'This is the last active super user, so they can''t be deactivated';
  end if;
  update public.staff set is_active = false where id = p_staff_id;
  perform public.end_zone_sessions(p_staff_id);
  return 0;
end;
$$;

-- 14. Who may run what --------------------------------------------------------
revoke execute on function public.clean_zone_id(text) from public, anon;
revoke execute on function public.check_zone_pin_format(text) from public, anon, authenticated;
revoke execute on function public.super_list_zones() from public, anon;
revoke execute on function public.super_create_zone(uuid, text, text, text) from public, anon;
revoke execute on function public.super_update_zone(uuid, text, text) from public, anon;
revoke execute on function public.super_set_zone_pin(uuid, text) from public, anon;
revoke execute on function public.super_view_zone_pin(uuid) from public, anon;
revoke execute on function public.super_set_zone_blocked(uuid, boolean) from public, anon;
revoke execute on function public.super_remove_zone(uuid, uuid) from public, anon;
revoke execute on function public.zone_login_check(text, text) from public, anon, authenticated;

grant execute on function public.super_list_zones() to authenticated;
grant execute on function public.super_create_zone(uuid, text, text, text) to authenticated;
grant execute on function public.super_update_zone(uuid, text, text) to authenticated;
grant execute on function public.super_set_zone_pin(uuid, text) to authenticated;
grant execute on function public.super_view_zone_pin(uuid) to authenticated;
grant execute on function public.super_set_zone_blocked(uuid, boolean) to authenticated;
grant execute on function public.super_remove_zone(uuid, uuid) to authenticated;
grant execute on function public.zone_login_check(text, text) to service_role;

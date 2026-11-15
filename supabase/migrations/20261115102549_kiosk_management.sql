-- =====================================================================
-- Kiosk management from the admin app (operators and super users)
--  • Add a kiosk, change its name/location, switch it off or on.
--  • Set each kiosk's own unlock PIN (decision 2026-11-15). The PIN is
--    stored only as a bcrypt hash; nobody can read the hash.
--  • No delete: old calls point at their kiosk, so a kiosk that is no
--    longer used is switched off instead.
-- These functions never return the kiosk row, because that row contains
-- the PIN hash. They return just the kiosk's id.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- When the PIN was last set (null = no PIN yet). Readable, unlike the hash.
alter table public.kiosks add column pin_set_at timestamptz;
grant select (pin_set_at) on public.kiosks to authenticated;

-- Kiosk names must be unique (ignoring upper/lower case and spaces at the ends).
create unique index kiosks_name_unique on public.kiosks (lower(trim(name)));


-- Add a kiosk.
create function public.create_kiosk(p_name text, p_location text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if not public.is_admin() then
    raise exception 'Only operators can add kiosks';
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Please enter a kiosk name';
  end if;
  if exists (select 1 from public.kiosks where lower(trim(name)) = lower(trim(p_name))) then
    raise exception 'A kiosk named "%" already exists', trim(p_name);
  end if;

  insert into public.kiosks (name, location)
  values (trim(p_name), nullif(trim(p_location), ''))
  returning id into v_id;
  return v_id;
end;
$$;


-- Change a kiosk's name and location.
create function public.update_kiosk(p_kiosk_id uuid, p_name text, p_location text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Only operators can change kiosks';
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Please enter a kiosk name';
  end if;
  if exists (select 1 from public.kiosks
             where lower(trim(name)) = lower(trim(p_name)) and id <> p_kiosk_id) then
    raise exception 'A kiosk named "%" already exists', trim(p_name);
  end if;

  update public.kiosks
     set name = trim(p_name), location = nullif(trim(p_location), '')
   where id = p_kiosk_id;
  if not found then
    raise exception 'Kiosk not found';
  end if;
  return p_kiosk_id;
end;
$$;


-- Switch a kiosk off (students can't log in on it) or back on.
create function public.set_kiosk_enabled(p_kiosk_id uuid, p_enabled boolean)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Only operators can switch kiosks on or off';
  end if;
  update public.kiosks set is_enabled = p_enabled where id = p_kiosk_id;
  if not found then
    raise exception 'Kiosk not found';
  end if;
  return p_kiosk_id;
end;
$$;


-- Set or change a kiosk's unlock PIN: 4 to 8 digits, stored hashed.
create function public.set_kiosk_pin(p_kiosk_id uuid, p_pin text)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Only operators can set kiosk PINs';
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{4,8}$' then
    raise exception 'The PIN must be 4 to 8 digits (numbers only)';
  end if;

  update public.kiosks
     set unlock_pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf')),
         pin_set_at = now()
   where id = p_kiosk_id;
  if not found then
    raise exception 'Kiosk not found';
  end if;
  return p_kiosk_id;
end;
$$;


-- Only logged-in users may call these (each one checks the role itself).
revoke execute on function public.create_kiosk(text, text) from public, anon;
revoke execute on function public.update_kiosk(uuid, text, text) from public, anon;
revoke execute on function public.set_kiosk_enabled(uuid, boolean) from public, anon;
revoke execute on function public.set_kiosk_pin(uuid, text) from public, anon;
grant execute on function public.create_kiosk(text, text) to authenticated;
grant execute on function public.update_kiosk(uuid, text, text) to authenticated;
grant execute on function public.set_kiosk_enabled(uuid, boolean) to authenticated;
grant execute on function public.set_kiosk_pin(uuid, text) to authenticated;

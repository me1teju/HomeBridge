-- =====================================================================
-- Kiosks belong to operators (owner's decision, 2026-11-15)
--  • Each kiosk is assigned to at most one operator; an operator can
--    have many kiosks.
--  • Operators see ONLY their own kiosks. Super users see all.
--  • Only super users can add, rename, assign, set PINs, and switch
--    kiosks off/on (one at a time, or all of one operator's at once).
-- =====================================================================

alter table public.kiosks
  add column operator_id uuid references public.staff (id) on delete set null;
create index kiosks_operator on public.kiosks (operator_id);
grant select (operator_id) on public.kiosks to authenticated;

-- Who can read which kiosks
drop policy "kiosks read" on public.kiosks;
create policy "kiosks read" on public.kiosks for select to authenticated
  using (
    public.is_super_user()
    or (operator_id = auth.uid() and public.is_staff())
  );


-- Check that someone can be given kiosks: an active staff member with the operator role.
create function public.check_kiosk_operator(p_operator_id uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_operator_id is null then
    return;  -- "no operator" is allowed
  end if;
  if not exists (select 1 from public.staff
                 where id = p_operator_id and role = 'operator' and is_active) then
    raise exception 'Kiosks can only be given to an active operator';
  end if;
end;
$$;
revoke execute on function public.check_kiosk_operator(uuid) from public, anon, authenticated;


-- Add a kiosk (now with an optional operator). Replaces the old version.
drop function public.create_kiosk(text, text);
create function public.create_kiosk(p_name text, p_location text default null, p_operator_id uuid default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can add kiosks';
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Please enter a kiosk name';
  end if;
  if exists (select 1 from public.kiosks where lower(trim(name)) = lower(trim(p_name))) then
    raise exception 'A kiosk named "%" already exists', trim(p_name);
  end if;
  perform public.check_kiosk_operator(p_operator_id);

  insert into public.kiosks (name, location, operator_id)
  values (trim(p_name), nullif(trim(p_location), ''), p_operator_id)
  returning id into v_id;
  return v_id;
end;
$$;


-- Rename / change location: super users only now.
create or replace function public.update_kiosk(p_kiosk_id uuid, p_name text, p_location text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change kiosks';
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


-- Switch one kiosk off/on: super users only now.
create or replace function public.set_kiosk_enabled(p_kiosk_id uuid, p_enabled boolean)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can switch kiosks on or off';
  end if;
  update public.kiosks set is_enabled = p_enabled where id = p_kiosk_id;
  if not found then
    raise exception 'Kiosk not found';
  end if;
  return p_kiosk_id;
end;
$$;


-- Set or reset the unlock PIN: super users only now.
create or replace function public.set_kiosk_pin(p_kiosk_id uuid, p_pin text)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can set kiosk PINs';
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


-- Give a kiosk to an operator (or to nobody, with null).
create function public.set_kiosk_operator(p_kiosk_id uuid, p_operator_id uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can assign kiosks';
  end if;
  perform public.check_kiosk_operator(p_operator_id);

  update public.kiosks set operator_id = p_operator_id where id = p_kiosk_id;
  if not found then
    raise exception 'Kiosk not found';
  end if;
  return p_kiosk_id;
end;
$$;


-- Switch ALL of one operator's kiosks off or on. Returns how many changed.
create function public.set_operator_kiosks_enabled(p_operator_id uuid, p_enabled boolean)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can switch kiosks on or off';
  end if;
  if p_operator_id is null then
    raise exception 'Please choose an operator';
  end if;

  update public.kiosks
     set is_enabled = p_enabled
   where operator_id = p_operator_id and is_enabled <> p_enabled;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


revoke execute on function public.create_kiosk(text, text, uuid) from public, anon;
revoke execute on function public.set_kiosk_operator(uuid, uuid) from public, anon;
revoke execute on function public.set_operator_kiosks_enabled(uuid, boolean) from public, anon;
grant execute on function public.create_kiosk(text, text, uuid) to authenticated;
grant execute on function public.set_kiosk_operator(uuid, uuid) to authenticated;
grant execute on function public.set_operator_kiosks_enabled(uuid, boolean) to authenticated;

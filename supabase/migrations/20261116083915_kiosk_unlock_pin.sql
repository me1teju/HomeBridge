-- =====================================================================
-- Phase 8: kiosk unlock PIN (owner's decisions, 2026-11-16)
--  • The kiosk checks its unlock PIN itself, so it works without internet.
--    kiosk_status (every 60 s) now also hands the kiosk the SCRAMBLED PIN
--    (the bcrypt hash set by a super user); the real PIN is never stored.
--  • Every unlock is logged in kiosk_unlocks when the kiosk is online
--    (unlocks made offline are reported when it comes back online).
-- =====================================================================

create table public.kiosk_unlocks (
  id           bigint generated always as identity primary key,
  kiosk_id     uuid not null references public.kiosks (id),
  kiosk_name   text not null,
  unlocked_at  timestamptz not null,   -- when it happened on the kiosk
  reported_at  timestamptz not null default now()
);
create index kiosk_unlocks_kiosk on public.kiosk_unlocks (kiosk_id, unlocked_at desc);

-- Lock down like every other table: read-only, rows filtered by rules.
revoke all on public.kiosk_unlocks from anon;
revoke insert, update, delete, truncate on public.kiosk_unlocks from authenticated;
alter table public.kiosk_unlocks enable row level security;

-- Super users see all unlocks; operators see unlocks of their own kiosks.
create policy "kiosk unlocks read" on public.kiosk_unlocks for select to authenticated
  using (
    public.is_super_user()
    or exists (select 1 from public.kiosks k
                where k.id = kiosk_unlocks.kiosk_id and k.operator_id = auth.uid() and public.is_admin())
  );


-- Kiosk phone, at start-up and every minute: "who am I, am I switched on?"
-- Also records that the kiosk is online, and now returns the scrambled PIN.
create or replace function public.kiosk_status(p_app_version text default null)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk public.kiosks;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    return json_build_object('paired', false);
  end if;
  update public.kiosks
     set last_seen_at = now(),
         app_version = coalesce(nullif(trim(p_app_version), ''), app_version)
   where id = v_kiosk.id;
  return json_build_object('paired', true, 'kiosk_id', v_kiosk.id,
                           'kiosk_name', v_kiosk.name, 'enabled', v_kiosk.is_enabled,
                           'unlock_pin_hash', v_kiosk.unlock_pin_hash);
end;
$$;


-- Kiosk: "an operator unlocked me with the PIN at this time".
create function public.kiosk_report_unlock(p_unlocked_at timestamptz)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk public.kiosks;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    raise exception 'Kiosk not found';
  end if;
  insert into public.kiosk_unlocks (kiosk_id, kiosk_name, unlocked_at)
  values (v_kiosk.id, v_kiosk.name,
          -- Phone clocks can be wrong: keep the time within the last 7 days.
          least(now(), greatest(coalesce(p_unlocked_at, now()), now() - interval '7 days')));
end;
$$;

revoke execute on function public.kiosk_report_unlock(timestamptz) from public, anon;
grant execute on function public.kiosk_report_unlock(timestamptz) to authenticated;

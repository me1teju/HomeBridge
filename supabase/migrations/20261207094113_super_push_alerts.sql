-- Push notifications to super users' phones for recharge-limit alerts (owner, 2026-12-07).
--
-- Until now the alerts (20261207085752_recharge_limits) showed only inside the Super app.
-- Now every new alert also goes to the phones of all active super users:
--   'notify'  → "Recharge alert: ZONE-01 reached 5,000 tokens today"
--   'stopped' → "Recharges paused: ZONE-01" (only the FIRST refused try of the day; more tries
--               on the same day update the same alert row and don't push again)
-- Same route as parents' pushes: a trigger asks the `push` Edge Function (request_push), which
-- "claims" the alert first (pushed_at), so it is never sent twice.
--
-- A super user can use several phones: one row per phone address. Saving an address for one
-- super user removes it from any other (one phone = one person). Logging out forgets it.
-- Campuses (operators) never get these and can't save an address here.

create table public.staff_push_tokens (
  token       text primary key,
  staff_id    uuid not null references public.staff (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index staff_push_tokens_staff on public.staff_push_tokens (staff_id);
alter table public.staff_push_tokens enable row level security;
revoke all on public.staff_push_tokens from anon, authenticated;
-- No read policy: the apps never read this table; only the functions below use it.

alter table public.recharge_limit_alerts add column pushed_at timestamptz;

-- Save this phone's push address for the logged-in super user.
create function public.super_set_push_token(p_token text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_token text := nullif(trim(coalesce(p_token, '')), '');
begin
  if not public.is_super_user() then
    raise exception 'Only super users can get these alerts';
  end if;
  if v_token is null or length(v_token) > 4096 then
    raise exception 'This phone''s notification address is missing';
  end if;
  insert into public.staff_push_tokens (token, staff_id) values (v_token, auth.uid())
  on conflict (token) do update set staff_id = auth.uid(), updated_at = now();
end;
$$;

-- Logout: forget this phone's address (only if it is still this user's).
create function public.super_clear_push_token(p_token text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.staff_push_tokens
   where token = trim(coalesce(p_token, '')) and staff_id = auth.uid();
end;
$$;

revoke execute on function public.super_set_push_token(text) from public, anon;
revoke execute on function public.super_clear_push_token(text) from public, anon;
grant execute on function public.super_set_push_token(text) to authenticated;
grant execute on function public.super_clear_push_token(text) to authenticated;

-- For the push function only: claim one alert and return the text plus every address of an
-- active super user. Nothing if it was already claimed.
create function public.claim_limit_alert_push(p_alert_id bigint)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.recharge_limit_alerts set pushed_at = now()
     where id = p_alert_id and pushed_at is null
    returning *
  )
  select json_build_object(
           'alert_id', c.id,
           'kind', c.kind,
           'zone', coalesce(c.zone_login_id, '?'),
           'zone_name', c.zone_name,
           'limit_value', c.limit_value,
           'total_today', c.total_today,
           'tokens', coalesce((select json_agg(t.token)
                                 from public.staff_push_tokens t
                                 join public.staff s on s.id = t.staff_id
                                where s.role = 'super_user' and s.is_active and s.deleted_at is null), '[]'::json))
    from claimed c;
$$;

-- For the push function only: forget an address Firebase says is dead (app uninstalled).
create function public.forget_staff_push_token(p_token text)
returns void
language sql security definer set search_path = '' as $$
  delete from public.staff_push_tokens where token = p_token;
$$;

revoke execute on function public.claim_limit_alert_push(bigint) from public, anon, authenticated;
revoke execute on function public.forget_staff_push_token(text) from public, anon, authenticated;
grant execute on function public.claim_limit_alert_push(bigint) to service_role;
grant execute on function public.forget_staff_push_token(text) to service_role;

-- New alert row → ask the push function to send it. (A repeated refused try updates the
-- existing 'stopped' row, which is not an insert, so it doesn't push again.)
create function public.push_on_limit_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.request_push(jsonb_build_object('kind', 'limit_alert', 'id', new.id));
  return null;
end;
$$;
revoke execute on function public.push_on_limit_alert() from public, anon, authenticated;

create trigger recharge_limit_alerts_push after insert on public.recharge_limit_alerts
  for each row execute function public.push_on_limit_alert();

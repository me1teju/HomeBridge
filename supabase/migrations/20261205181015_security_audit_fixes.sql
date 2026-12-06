-- =====================================================================
-- Security audit fixes (2026-12-05). See docs/decisions.md "Security audit".
--
--  A. Rate limits for logins and "does this exist?" checks (findings #2, #3, #4):
--     a login_attempts log + throttle_ok / throttle_note, used by the
--     parent-login and zone-login Edge Functions, and inside the three
--     checks that logged-out apps call (parent_signup_check,
--     parent_email_exists, staff_email_exists). Limits are per network
--     address (IP). The IP comes from Cloudflare's cf-connecting-ip header,
--     which callers can't fake (tested 2026-12-05).
--  B. Campus login: an unknown Campus ID and a wrong PIN get the same message (#3).
--  C. Kiosk unlock PINs: 6 to 8 digits from now on (#7). Existing PINs keep working.
--  D. A shared secret for the database → push / close-rooms calls, so nobody
--     else can make those functions do work (#12). The secret is made inside
--     the database (Vault) and never written in any file.
-- =====================================================================


-- ---------------------------------------------------------------------
-- A. Rate limits
-- ---------------------------------------------------------------------
create table public.login_attempts (
  id   bigint generated always as identity primary key,
  key  text not null,                 -- e.g. 'parent-ip:1.2.3.4', 'parent-phone:9876543210'
  ok   boolean not null,              -- false = failed try
  at   timestamptz not null default now()
);
create index login_attempts_key_at on public.login_attempts (key, at desc);
alter table public.login_attempts enable row level security;
revoke all on public.login_attempts from anon, authenticated;
-- No policies: nobody reads this table except the functions below.

-- The caller's network address, from the request headers PostgREST / the
-- Edge Functions pass on. null when there is no web request (cron jobs).
create function public.request_ip() returns text
language sql stable set search_path = '' as $$
  select nullif(coalesce(
    (current_setting('request.headers', true)::json) ->> 'cf-connecting-ip',
    split_part((current_setting('request.headers', true)::json) ->> 'x-forwarded-for', ',', 1)
  ), '');
$$;

-- Under the limit? Counts tries of this key in the window
-- (only failed ones when p_failures_only).
create function public.throttle_ok(p_key text, p_max integer, p_window interval,
                                   p_failures_only boolean default false)
returns boolean
language sql stable security definer set search_path = '' as $$
  select count(*) < p_max
    from public.login_attempts
   where key = p_key and at > now() - p_window
     and (not p_failures_only or not ok);
$$;

-- Note one try.
create function public.throttle_note(p_key text, p_ok boolean) returns void
language sql security definer set search_path = '' as $$
  insert into public.login_attempts (key, ok) values (p_key, p_ok);
$$;

revoke execute on function public.request_ip() from public, anon, authenticated;
revoke execute on function public.throttle_ok(text, integer, interval, boolean) from public, anon, authenticated;
revoke execute on function public.throttle_note(text, boolean) from public, anon, authenticated;
grant execute on function public.throttle_ok(text, integer, interval, boolean) to service_role;
grant execute on function public.throttle_note(text, boolean) to service_role;

-- Old rows are deleted every night (only the last hour is ever counted).
select cron.schedule('clean-login-attempts', '41 3 * * *',
  $$delete from public.login_attempts where at < now() - interval '1 day'$$);


-- The three checks logged-out apps may call: at most 60 per hour per network.
-- (60, not less: many phones on Indian mobile data share one address.)
-- Raises a plain-English message when over the limit.
create function public.check_lookup_limit(p_kind text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_key text := p_kind || '-ip:' || coalesce(public.request_ip(), 'unknown');
begin
  if not public.throttle_ok(v_key, 60, interval '1 hour') then
    raise exception 'Too many tries from this network. Please wait an hour and try again.';
  end if;
  perform public.throttle_note(v_key, true);
end;
$$;
revoke execute on function public.check_lookup_limit(text) from public, anon, authenticated;

create or replace function public.staff_email_exists(p_email text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.check_lookup_limit('staff-email');
  return exists (
    select 1
    from auth.users u
    join public.staff s on s.id = u.id
    where lower(u.email) = lower(trim(p_email)) and s.is_active
  );
end;
$$;

create or replace function public.parent_email_exists(p_email text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.check_lookup_limit('parent-email');
  return exists (
    select 1
    from auth.users u
    join public.parents p on p.id = u.id
    where lower(u.email) = lower(trim(p_email))
  );
end;
$$;

create or replace function public.parent_signup_check(p_phone text)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_phone text := public.normalize_phone(p_phone);
begin
  perform public.check_lookup_limit('signup-check');
  if v_phone !~ '^\+91[0-9]{10}$' then
    raise exception 'Please enter a 10-digit mobile number';
  end if;
  if exists (select 1 from public.parents where phone = v_phone) then
    raise exception 'This phone number already has an account. Use "Forgot password" to get in.';
  end if;
  if not exists (
    select 1
    from public.student_contacts c
    join public.students s on s.id = c.student_id
    where c.phone = v_phone and s.deleted_at is null
  ) then
    raise exception 'This number isn''t added to any student yet. Ask your child''s college office to add it, then try again.';
  end if;
  return true;
end;
$$;

-- Grants stay as before (callable before logging in), restated so this file is complete.
revoke execute on function public.staff_email_exists(text) from public;
revoke execute on function public.parent_email_exists(text) from public;
revoke execute on function public.parent_signup_check(text) from public;
grant execute on function public.staff_email_exists(text) to anon, authenticated;
grant execute on function public.parent_email_exists(text) to anon, authenticated;
grant execute on function public.parent_signup_check(text) to anon, authenticated;


-- ---------------------------------------------------------------------
-- B. Campus login: same message for an unknown ID and a wrong PIN
--    (same as 20261201142558_campus_wording.sql otherwise)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.zone_login_check(p_login_id text, p_pin text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_staff public.staff;
  v_sec   public.zone_secrets;
  v_left  integer;
begin
  select * into v_staff from public.staff
   where login_id = public.clean_zone_id(p_login_id) and role = 'operator' and deleted_at is null;
  if not found then
    return json_build_object('ok', false, 'error', 'Wrong Campus ID or PIN.');
  end if;
  select * into v_sec from public.zone_secrets where staff_id = v_staff.id for update;
  if v_sec.locked_until > now() then
    return json_build_object('ok', false, 'error', format(
      'Too many wrong PINs. Try again in %s minute(s).',
      ceil(extract(epoch from (v_sec.locked_until - now())) / 60)::int));
  end if;
  if not v_staff.is_active then
    return json_build_object('ok', false, 'error', 'This campus ID is blocked. Please contact your super user.');
  end if;
  if v_sec.pin_encrypted is null then
    return json_build_object('ok', false, 'error', 'No PIN has been set for this campus yet. Please contact your super user.');
  end if;

  if coalesce(p_pin, '') = extensions.pgp_sym_decrypt(v_sec.pin_encrypted, public.zone_pin_key()) then
    update public.zone_secrets set failed_count = 0, locked_until = null where staff_id = v_staff.id;
    return json_build_object('ok', true, 'user_id', v_staff.id);
  end if;

  if v_sec.failed_count + 1 >= 5 then
    update public.zone_secrets set failed_count = 0, locked_until = now() + interval '15 minutes'
     where staff_id = v_staff.id;
    return json_build_object('ok', false, 'error', 'Wrong PIN. Too many wrong tries: this campus is locked for 15 minutes.');
  end if;
  update public.zone_secrets set failed_count = failed_count + 1 where staff_id = v_staff.id;
  return json_build_object('ok', false, 'error', 'Wrong Campus ID or PIN.');
end;
$function$;


-- ---------------------------------------------------------------------
-- C. Kiosk unlock PIN: 6 to 8 digits (was 4 to 8)
--    (same as 20261115103937_kiosk_operators.sql otherwise)
-- ---------------------------------------------------------------------
create or replace function public.set_kiosk_pin(p_kiosk_id uuid, p_pin text)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can set kiosk PINs';
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{6,8}$' then
    raise exception 'The PIN must be 6 to 8 digits (numbers only)';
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


-- ---------------------------------------------------------------------
-- D. Shared secret for database → Edge Function calls
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'internal_fn_secret') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'internal_fn_secret',
      'Sent by the database to the push and close-rooms Edge Functions'
    );
  end if;
end;
$$;

-- The secret, for the push / close-rooms Edge Functions (server only).
create function public.internal_fn_secret() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'internal_fn_secret';
$$;
revoke execute on function public.internal_fn_secret() from public, anon, authenticated;
grant execute on function public.internal_fn_secret() to service_role;

-- Headers for every database → Edge Function call.
create function public.internal_fn_headers() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('Content-Type', 'application/json',
                            'x-internal-secret', public.internal_fn_secret());
$$;
revoke execute on function public.internal_fn_headers() from public, anon, authenticated;

-- request_push and bill_all_calls: unchanged except that they send the secret.
create or replace function public.request_push(p_body jsonb) returns void
language sql security definer set search_path = '' as $$
  select null::void from (select net.http_post(
    url := 'https://vcxzqnjvvjvdoxdjjrtk.supabase.co/functions/v1/push',
    body := p_body,
    headers := public.internal_fn_headers()
  )) x;
$$;

create or replace function public.bill_all_calls()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_at timestamptz;
begin
  -- Nobody answered within 45 seconds: missed, nothing charged.
  for v_id in select id from public.calls
               where status = 'ringing' and created_at < now() - interval '45 seconds' loop
    perform public.end_call(v_id, 'no_answer');
  end loop;

  -- Someone added to a running call didn't answer within 45 seconds.
  update public.call_participants cp set outcome = 'missed'
    from public.calls c
   where c.id = cp.call_id and c.status = 'connected'
     and cp.outcome = 'ringing' and cp.invited_at < now() - interval '45 seconds';

  for v_id in select c.id from public.calls c
                join public.kiosk_sessions s on s.id = c.session_id
               where c.status in ('ringing', 'connected') and s.ended_at is not null loop
    perform public.end_call(v_id, 'session_ended');
  end loop;

  -- New: the kiosk dropped out and didn't come back within the grace.
  for v_id, v_at in select id, kiosk_left_at from public.calls
                     where status in ('ringing', 'connected')
                       and kiosk_left_at < now() - public.call_leave_grace() loop
    perform public.end_call_at(v_id, 'hung_up', v_at);
  end loop;

  -- New: a parent dropped out and didn't come back within the grace.
  for v_id in select distinct cp.call_id from public.call_participants cp
                join public.calls c on c.id = cp.call_id
               where c.status = 'connected' and cp.left_at is null
                 and cp.left_pending_at < now() - public.call_leave_grace() loop
    select max(left_pending_at) into v_at from public.call_participants
     where call_id = v_id and left_at is null
       and left_pending_at < now() - public.call_leave_grace();
    -- First charge any minute that started before they dropped (it's still owed).
    perform public.bill_call(v_id);
    update public.call_participants
       set left_at = left_pending_at, left_pending_at = null
     where call_id = v_id and left_at is null
       and left_pending_at < now() - public.call_leave_grace();
    if not exists (select 1 from public.call_participants
                    where call_id = v_id and joined_at is not null and left_at is null) then
      perform public.end_call_at(v_id, 'parent_left', v_at);
    end if;
  end loop;

  for v_id in select id from public.calls where status = 'connected' loop
    perform public.bill_call(v_id);
  end loop;

  -- Rooms to shut? Ask close-rooms (at most every 15 s per call while it fails).
  if exists (select 1 from public.calls
              where status not in ('ringing', 'connected')
                and room_closed_at is null and livekit_room is not null
                and ended_at > now() - interval '1 day'
                and (room_close_requested_at is null or room_close_requested_at < now() - interval '15 seconds')) then
    update public.calls set room_close_requested_at = now()
     where status not in ('ringing', 'connected')
       and room_closed_at is null and livekit_room is not null
       and ended_at > now() - interval '1 day';
    perform net.http_post(
      url := 'https://vcxzqnjvvjvdoxdjjrtk.supabase.co/functions/v1/close-rooms',
      body := '{}'::jsonb,
      headers := public.internal_fn_headers()
    );
  end if;
end;
$$;

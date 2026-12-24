-- What Supabase provided around the database: roles, encryption functions,
-- auth.uid(), and accounts. The copied functions and access rules in 0002 use
-- them exactly as before.

-- The access rules are written for these three. Nobody logs in as them: the
-- server switches to one for each request. Roles are shared by every database
-- on a server, so another database may create them at the same moment.
do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    begin
      if not exists (select from pg_roles where rolname = v_role) then
        execute format('create role %I nologin', v_role);
      end if;
    exception when duplicate_object or unique_violation then
      null;
    end;
  end loop;
end $$;

create schema extensions;
create extension pgcrypto with schema extensions;

-- ---- accounts (new) ----

create table public.users (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('super', 'zone', 'parent', 'kiosk')),
  email text,
  password_hash text,
  email_confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index users_email_unique on public.users (lower(email));

create table public.refresh_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  device_id text,
  token_hash bytea not null unique,
  aal text not null default 'aal1' check (aal in ('aal1', 'aal2')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  -- One per sign-in: every token exchanged from it shares it.
  family_id uuid not null default gen_random_uuid(),
  -- The session this one was exchanged for, so that a retry is not taken for theft.
  replaced_by uuid references public.refresh_sessions (id) on delete set null
);
create index refresh_sessions_user on public.refresh_sessions (user_id);
-- The sign-in check on every request, and finding rows that point at one being
-- deleted.
create index refresh_sessions_family on public.refresh_sessions (family_id) where revoked_at is null;
create index refresh_sessions_replaced on public.refresh_sessions (replaced_by);

create table public.otp_codes (
  id bigint generated always as identity primary key,
  email text not null,
  purpose text not null check (purpose in ('signup', 'reset')),
  code_hash bytea not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  attempts integer not null default 0,
  consumed_at timestamptz
);
create index otp_codes_email on public.otp_codes (email, purpose);

create table public.mfa_factors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users (id) on delete cascade,
  secret_encrypted bytea not null,
  verified_at timestamptz,
  -- The time step of the last code accepted: each code works once.
  last_used_step bigint,
  created_at timestamptz not null default now()
);

-- Replaces the pg_net calls to the push Edge Function.
create table public.push_outbox (
  id bigint generated always as identity primary key,
  kind text not null,
  ref_id text not null,
  available_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now()
);
create index push_outbox_waiting on public.push_outbox (available_at) where sent_at is null;

-- ---- what the copied functions call `auth` ----

create schema auth;

-- The server sets request.jwt.claims on each transaction, as PostgREST did.
create function auth.jwt() returns jsonb
language sql stable set search_path = ''
as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;

create function auth.uid() returns uuid
language sql stable set search_path = ''
as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;

-- Views under the Supabase names, over the tables above. Only the functions
-- (which run as their owner) can read them.
create view auth.users as
  select id, email, password_hash as encrypted_password, email_confirmed_at, created_at,
         (kind = 'kiosk') as is_anonymous, updated_at
    from public.users;
create view auth.sessions as
  select id, user_id, created_at from public.refresh_sessions;
create view auth.mfa_factors as
  select id, user_id,
         case when verified_at is null then 'unverified' else 'verified' end as status,
         'totp'::text as factor_type, created_at
    from public.mfa_factors;

grant usage on schema auth, extensions to anon, authenticated, service_role;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated, service_role;

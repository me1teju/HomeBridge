-- What Supabase used to provide: accounts, sessions, email codes, MFA, and the
-- queue that replaces pg_net calls to the push function.

create table public.users (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('super', 'zone', 'parent', 'kiosk')),
  email text,
  password_hash text,
  email_confirmed_at timestamptz,
  created_at timestamptz not null default now()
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
  -- The session this one was exchanged for, so that a retry is not taken for theft.
  replaced_by uuid references public.refresh_sessions (id) on delete set null
);
create index refresh_sessions_user on public.refresh_sessions (user_id);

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
  created_at timestamptz not null default now()
);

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

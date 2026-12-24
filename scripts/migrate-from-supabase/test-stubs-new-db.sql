-- Lets the original tests in scripts/tests/ run against the new database. For
-- tests only: they write to Supabase's auth tables and read pg_net's queue,
-- which in the new database are views over its own tables.

-- Only adds columns the tests write. Whatever the functions read must be in the
-- real views; accounts.rs checks that without these stubs.
create or replace view auth.users as
  select id, email, password_hash as encrypted_password, email_confirmed_at, created_at,
         (kind = 'kiosk') as is_anonymous, updated_at,
         kind, 'authenticated'::text as aud, 'authenticated'::text as role
    from public.users;

create function auth.test_insert_user() returns trigger language plpgsql as $$
begin
  insert into public.users (id, kind, email, password_hash, email_confirmed_at)
  values (coalesce(new.id, gen_random_uuid()),
          case when new.is_anonymous then 'kiosk' else 'parent' end,
          new.email, new.encrypted_password, new.email_confirmed_at)
  returning id into new.id;
  return new;
end $$;
create trigger test_insert_user instead of insert on auth.users
  for each row execute function auth.test_insert_user();

create or replace view auth.sessions as
  select id, user_id, created_at, created_at as updated_at from public.refresh_sessions;
create function auth.test_insert_session() returns trigger language plpgsql as $$
begin
  insert into public.refresh_sessions (id, user_id, token_hash, expires_at)
  values (coalesce(new.id, gen_random_uuid()), new.user_id,
          convert_to(gen_random_uuid()::text, 'UTF8'), now() + interval '1 day');
  return new;
end $$;
create trigger test_insert_session instead of insert on auth.sessions
  for each row execute function auth.test_insert_session();

create or replace view auth.mfa_factors as
  select id, user_id,
         case when verified_at is null then 'unverified' else 'verified' end as status,
         'totp'::text as factor_type, created_at, ''::text as friendly_name,
         created_at as updated_at
    from public.mfa_factors;
create function auth.test_insert_factor() returns trigger language plpgsql as $$
begin
  insert into public.mfa_factors (id, user_id, secret_encrypted, verified_at)
  values (coalesce(new.id, gen_random_uuid()), new.user_id, '\x00',
          case when new.status = 'verified' then now() end);
  return new;
end $$;
create trigger test_insert_factor instead of insert on auth.mfa_factors
  for each row execute function auth.test_insert_factor();

create schema net;
create view net.http_request_queue as
  select id, ''::text as url,
         convert_to(jsonb_build_object('kind', kind, 'id', ref_id)::text, 'UTF8') as body
    from public.push_outbox;

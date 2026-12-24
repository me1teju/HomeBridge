#!/usr/bin/env bash
# Builds a database from backend/migrations and compares it with the reference
# copy of Supabase: columns, constraints, indexes, triggers, function bodies, row
# level security, policies and grants. Prints only the differences. Expected:
# the changes listed in backend/migrations/0003_own_postgres.sql, and the three
# foreign keys moved from auth.users.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
db=homebridge_new_schema
PGPASSWORD=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$root/infra/.env")
export PGPASSWORD
export PGHOST=127.0.0.1 PGPORT=${HB_PG_PORT:-5433} PGUSER=postgres
export PGOPTIONS='-c client_min_messages=warning'

dropdb --if-exists "$db"
createdb "$db"
for file in "$root"/backend/migrations/*.sql; do
  psql -d "$db" -q -v ON_ERROR_STOP=1 -1 -f "$file" >/dev/null
done

describe() {
  psql -d "$1" -At <<'SQL'
set search_path = public;
select 'column ' || table_name || '.' || column_name || ' ' || udt_name
       || coalesce('(' || numeric_precision || ',' || numeric_scale || ')', '')
       || ' null=' || is_nullable || ' default=' || coalesce(column_default, '-')
       || ' identity=' || coalesce(identity_generation, '-')
  from information_schema.columns where table_schema = 'public';
select 'constraint ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
  from pg_constraint where connamespace = 'public'::regnamespace and contype <> 'n';
select 'index ' || indexdef from pg_indexes where schemaname = 'public';
select 'trigger ' || pg_get_triggerdef(t.oid)
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
 where not t.tgisinternal and c.relnamespace = 'public'::regnamespace;
select 'function ' || p.oid::regprocedure || ' body=' || md5(pg_get_functiondef(p.oid))
  from pg_proc p where p.pronamespace = 'public'::regnamespace;
select 'function-grants ' || p.oid::regprocedure || ' '
       || array_to_string(array(select a::text from unnest(coalesce(p.proacl, acldefault('f', p.proowner))) a order by 1), ' ')
  from pg_proc p where p.pronamespace = 'public'::regnamespace;
select 'table-grants ' || c.relname || ' rls=' || c.relrowsecurity || ' '
       || array_to_string(array(select a::text from unnest(coalesce(c.relacl, acldefault('r', c.relowner))) a order by 1), ' ')
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r';
select 'column-grants ' || c.relname || '.' || a.attname || ' ' || a.attacl::text
  from pg_attribute a join pg_class c on c.oid = a.attrelid
 where c.relnamespace = 'public'::regnamespace and a.attacl is not null;
select 'policy ' || tablename || ' "' || policyname || '" ' || cmd || ' ' || roles::text
       || ' using=' || coalesce(qual, '-') || ' check=' || coalesce(with_check, '-')
  from pg_policies where schemaname = 'public' and policyname <> 'server';
SQL
}

new_only='users|refresh_sessions|otp_codes|mfa_factors|push_outbox'
diff <(describe homebridge_reference | sort) \
  <(describe "$db" | grep -vE "^(column|constraint|table-grants) ($new_only)[. ]|^index .* ON public\.($new_only) " | sort) || true

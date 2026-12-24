#!/usr/bin/env bash
# Builds a database from backend/migrations and compares its tables with the
# reference copy of Supabase. Prints only the differences. Expected: none beyond
# the new account tables and the three references moved from auth.users.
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
SQL
}

new_only='users|refresh_sessions|otp_codes|mfa_factors|push_outbox'
diff <(describe homebridge_reference | sort) \
  <(describe "$db" | grep -vE "^(column|constraint) ($new_only)[. ]|^index .* ON public\.($new_only) " | sort) || true

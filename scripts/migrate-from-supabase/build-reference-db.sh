#!/usr/bin/env bash
# Replays every Supabase migration into the database "homebridge_reference":
# the exact schema and functions the new backend has to match.
# Start the database first (infra/dev-postgres.sh or docker compose).
# HB_PG_PORT picks another port.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
db=homebridge_reference
PGPASSWORD=${PGPASSWORD:-$(sed -n 's/^POSTGRES_PASSWORD=//p' "$root/infra/.env")}
export PGPASSWORD
export PGHOST=127.0.0.1 PGPORT=${HB_PG_PORT:-5433} PGUSER=postgres
export PGOPTIONS='-c client_min_messages=warning'

dropdb --if-exists "$db"
createdb "$db"
psql -d "$db" -q -v ON_ERROR_STOP=1 -c "alter database $db set search_path = \"\$user\", public, extensions"
psql -d "$db" -q -v ON_ERROR_STOP=1 -1 -f "$root/scripts/migrate-from-supabase/supabase-stubs.sql" >/dev/null

count=0
for file in "$root"/supabase/migrations/*.sql; do
  # pg_cron and pg_net are Supabase extensions; the stubs stand in for them.
  if ! sed -E '/^create extension if not exists (pg_cron|pg_net)/Id' "$file" |
    psql -d "$db" -q -v ON_ERROR_STOP=1 -1 -f - >/dev/null; then
    echo "FAILED: ${file##*/}" >&2
    exit 1
  fi
  count=$((count + 1))
done
psql -d "$db" -q -v ON_ERROR_STOP=1 -1 -f "$root/scripts/migrate-from-supabase/reference-seed.sql" >/dev/null
echo "Replayed $count migrations into $db and added the seed rows"

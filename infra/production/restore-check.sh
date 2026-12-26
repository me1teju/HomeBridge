#!/usr/bin/env bash
# Proves a backup can be restored: loads it into a throwaway database, runs the
# balance check there, and drops it. The real database is not touched.
#   infra/production/restore-check.sh /var/backups/hello-bheta/homebridge-….dump
set -euo pipefail
dump=${1:?usage: restore-check.sh <backup file>}
here=$(cd "$(dirname "$0")" && pwd)
db=homebridge_restore_check

pg() {
  if [ -n "${PGHOST:-}" ]; then "$@"; else
    docker compose -f "$here/docker-compose.yml" exec -T -e PGUSER=postgres postgres "$@"
  fi
}
drop() { pg dropdb --if-exists --force "$db" >/dev/null 2>&1 || true; }
trap drop EXIT

drop
pg createdb "$db"
pg pg_restore --exit-on-error -d "$db" <"$dump"
q() { pg psql -d "$db" -v ON_ERROR_STOP=1 -Atc "$1"; }
differences=$(q "select count(*) from public.balance_mismatches()")
students=$(q "select count(*) from public.students")
accounts=$(q "select count(*) from public.users")
[ "$differences" = 0 ] || { echo "Restored, but $differences student balance(s) don't match their history." >&2; exit 1; }
echo "Restore works: 0 balance differences, $students students, $accounts accounts."

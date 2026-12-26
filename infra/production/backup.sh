#!/usr/bin/env bash
# One backup of the database. Run it every night (docs/PRODUCTION.md).
#
#   BACKUP_DIR   where to keep them (default /var/backups/hello-bheta)
#   KEEP_DAYS    how long (default 30)
#   BACKUP_COPY  a program given the new file, to send a copy off this server
#   PGHOST…      set these to back up a Postgres directly instead of the
#                compose one
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
dir=${BACKUP_DIR:-/var/backups/hello-bheta}
db=${PGDATABASE:-homebridge}
file="$dir/homebridge-$(date -u +%Y%m%d-%H%M%S).dump"

pg() { # program, arguments…
  if [ -n "${PGHOST:-}" ]; then "$@"; else
    docker compose -f "$here/docker-compose.yml" exec -T -e PGUSER=postgres postgres "$@"
  fi
}

mkdir -p "$dir"
trap 'rm -f "$file.partial"' EXIT
pg pg_dump -Fc -d "$db" >"$file.partial"
# Read it all back: a cut-off file can still be listed.
pg pg_restore -f /dev/null <"$file.partial"
mv "$file.partial" "$file"
find "$dir" -name 'homebridge-*.dump' -mtime "+${KEEP_DAYS:-30}" -delete
if [ -n "${BACKUP_COPY:-}" ]; then "$BACKUP_COPY" "$file"; fi
echo "Backed up $db to $file"

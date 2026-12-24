#!/usr/bin/env bash
# A private development database run from the installed Postgres programs:
# no sudo, no Docker. Same password and default port as docker-compose.yml.
# If the container already has port 5433, run with HB_PG_PORT=5434.
# Usage: infra/dev-postgres.sh [start|stop|status]
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
bin=${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}
data="$here/.pgdata"
port=${HB_PG_PORT:-5433}

if [ ! -f "$here/.env" ]; then
  echo "Create infra/.env first (see infra/.env.example)." >&2
  exit 1
fi
PGPASSWORD=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$here/.env")
export PGPASSWORD

case "${1:-start}" in
  start)
    if [ ! -d "$data" ]; then
      pwfile=$(mktemp)
      trap 'rm -f "$pwfile"' EXIT
      printf '%s\n' "$PGPASSWORD" > "$pwfile"
      "$bin/initdb" -D "$data" -U postgres --auth=scram-sha-256 --pwfile="$pwfile" >/dev/null
    fi
    if ! "$bin/pg_ctl" -D "$data" status >/dev/null 2>&1; then
      # No Unix socket: the repository path can be too long for one.
      "$bin/pg_ctl" -D "$data" -l "$data/server.log" -w \
        -o "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories=" start >/dev/null
    fi
    psql -h 127.0.0.1 -p "$port" -U postgres -d postgres -Atc \
      "select 1 from pg_database where datname = 'homebridge'" | grep -q 1 ||
      createdb -h 127.0.0.1 -p "$port" -U postgres homebridge
    echo "Postgres is running on 127.0.0.1:$port"
    ;;
  stop) "$bin/pg_ctl" -D "$data" -m fast stop ;;
  status) "$bin/pg_ctl" -D "$data" status ;;
  *)
    echo "Usage: $0 [start|stop|status]" >&2
    exit 2
    ;;
esac

#!/usr/bin/env bash
# Runs scripts/tests/*.sql against the reference database. Each test ends by
# raising "TEST RESULT: ..." so that it always rolls back. Build the database
# first with build-reference-db.sh.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
out=${1:-$(mktemp -d)}
mkdir -p "$out"
PGPASSWORD=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$root/infra/.env")
export PGPASSWORD
export PGHOST=127.0.0.1 PGPORT=${HB_PG_PORT:-5433} PGUSER=postgres

clean=0 failing=0 stopped=0
for file in "$root"/scripts/tests/*.sql; do
  name=$(basename "$file" .sql)
  psql -d homebridge_reference -v ON_ERROR_STOP=1 -f "$file" >"$out/$name.out" 2>&1 || true
  # A test that skips itself for lack of data has proved nothing.
  if ! grep -q 'TEST RESULT' "$out/$name.out" || grep -q 'TEST RESULT: SKIPPED' "$out/$name.out"; then
    printf 'STOPPED %-26s %s\n' "$name" "$(grep -m1 -o 'ERROR:.*' "$out/$name.out" | cut -c1-90)"
    stopped=$((stopped + 1))
    continue
  fi
  # Count the FAIL lines of the result, once (psql repeats the text in CONTEXT).
  fails=$(sed -n '/TEST RESULT/,/^CONTEXT/p' "$out/$name.out" | grep -cE '^(psql:.*TEST RESULT: )?FAIL\b' || true)
  if [ "$fails" -gt 0 ]; then
    printf 'FAIL    %-26s %s failing line(s)\n' "$name" "$fails"
    failing=$((failing + 1))
  else
    clean=$((clean + 1))
  fi
done
echo "clean=$clean failing=$failing stopped=$stopped (output in $out)"

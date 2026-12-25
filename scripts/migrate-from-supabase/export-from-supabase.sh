#!/usr/bin/env bash
# Copies everything the new server needs out of Supabase into a new private
# folder. Changes nothing in Supabase.
#
#   SUPABASE_DB_URL='postgresql://…' scripts/migrate-from-supabase/export-from-supabase.sh ~/hb-export
#
# For the real move Supabase must be frozen first (freeze-supabase.sql). For a
# practice run add --practice before the folder; such an export is refused by the
# real import.
#
# Put the database password in PGPASSWORD rather than in the address.
#
# The address is in the Supabase dashboard under "Connect" (session pooler).
# THE FOLDER HOLDS EVERY PERSON'S DETAILS, THE PASSWORD HASHES AND THE KEY TO THE
# CAMPUS PINS: keep it off shared places and delete it when the move is done.
# Needs psql 15 or newer.
set -euo pipefail
umask 077

mode=real
if [ "${1:-}" = --practice ]; then mode=practice; shift; fi
out=${1:?usage: export-from-supabase.sh [--practice] <new folder>}
: "${SUPABASE_DB_URL:?set SUPABASE_DB_URL first}"
[ ! -e "$out" ] || { echo "$out already exists: give a new folder" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
. "$here/manifest.sh"
export PGSSLMODE=${PGSSLMODE:-require}
mkdir -p "$out"
# A half-made export must not be left to be imported, or to block the retry.
done=false
trap '$done || rm -rf -- "$out"' EXIT

# Left behind: short-lived rows the new server starts without.
tables=$(psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -Atc "
  select tablename from pg_tables
   where schemaname = 'public' and tablename not in ('login_attempts', 'kiosk_pair_failures', 'test_calls')
   order by 1")

# One transaction, so every file shows the same moment.
{
  echo '\set ON_ERROR_STOP on'
  echo 'begin isolation level repeatable read read only;'
  # Fail rather than quietly leave out rows that access rules would hide.
  echo 'set local row_security = off;'
  if [ "$mode" = real ]; then
    cat <<'SQL'
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'hb_frozen' and tgrelid = 'public.students'::regclass) then
    raise exception 'Supabase is not frozen. Run freeze-supabase.sql first (or use --practice).';
  end if;
end $$;
SQL
  fi
  cat <<'SQL'
do $$ begin
  if exists (select from public.calls where status in ('ringing', 'connected')) then
    raise exception 'A call is running. Wait for it to end, then export again.';
  end if;
end $$;
SQL
  for t in $tables; do
    echo "\\copy (select * from public.$t) to '$out/public.$t.csv' with (format csv, header)"
  done
  echo "\\copy (select id, email, encrypted_password, email_confirmed_at, is_anonymous, created_at from auth.users) to '$out/auth.users.csv' with (format csv, header)"
  echo "\\copy (select version from supabase_migrations.schema_migrations order by 1) to '$out/migrations.txt'"
  echo "\\copy (select decrypted_secret from vault.decrypted_secrets where name = 'zone_pin_key') to '$out/zone_pin_key'"
  echo "\\copy ($(manifest_sql $tables)) to '$out/manifest.csv' with (format csv)"
  echo 'commit;'
} | psql "$SUPABASE_DB_URL" -q -f -

[ -s "$out/zone_pin_key" ] || { echo "The campus PIN key is missing: nothing can be moved without it" >&2; exit 1; }
printf 'mode=%s\nexported_at=%s\n' "$mode" "$(date +%s)" >"$out/export-info"
done=true
echo "Exported $(echo "$tables" | wc -l) tables and $(($(wc -l <"$out/auth.users.csv") - 1)) accounts to $out"

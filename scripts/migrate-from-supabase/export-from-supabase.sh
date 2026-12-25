#!/usr/bin/env bash
# Copies everything the new server needs out of Supabase into a new private
# folder. Changes nothing in Supabase.
#
#   SUPABASE_DB_URL='postgresql://…' scripts/migrate-from-supabase/export-from-supabase.sh ~/hb-export
#
# The address is in the Supabase dashboard under "Connect" (session pooler).
# THE FOLDER HOLDS EVERY PERSON'S DETAILS, THE PASSWORD HASHES AND THE KEY TO THE
# CAMPUS PINS: keep it off shared places and delete it when the move is done.
# Needs psql 15 or newer.
set -euo pipefail
umask 077

out=${1:?usage: export-from-supabase.sh <new folder>}
: "${SUPABASE_DB_URL:?set SUPABASE_DB_URL first}"
[ ! -e "$out" ] || { echo "$out already exists: give a new folder" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
. "$here/manifest.sh"
mkdir -p "$out"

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
echo "Exported $(echo "$tables" | wc -l) tables and $(($(wc -l <"$out/auth.users.csv") - 1)) accounts to $out"

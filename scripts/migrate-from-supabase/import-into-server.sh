#!/usr/bin/env bash
# Loads an export into the new server's EMPTY database, all or nothing: if a
# single count or rupee differs from Supabase, nothing is kept.
#
#   TARGET_DB_URL='postgres://postgres@…' ZONE_PIN_MASTER_KEY='…' \
#     scripts/migrate-from-supabase/import-into-server.sh ~/hb-export
#
# It refuses a practice export, and one older than 6 hours (money recorded since
# would be lost). For a practice run, into a spare database, add --practice.
# Put the database password in PGPASSWORD rather than in the address.
#
# TARGET_DB_URL is the database owner (a superuser: triggers are paused while
# history is copied in). The database must already have its tables
# (`hb-api migrate`). Needs psql 15 or newer.
set -euo pipefail

practice=false
if [ "${1:-}" = --practice ]; then practice=true; shift; fi
in=${1:?usage: import-into-server.sh [--practice] <export folder>}
: "${TARGET_DB_URL:?set TARGET_DB_URL first}"
: "${ZONE_PIN_MASTER_KEY:?set ZONE_PIN_MASTER_KEY, the one the server will use}"
[ ${#ZONE_PIN_MASTER_KEY} -ge 32 ] || { echo "ZONE_PIN_MASTER_KEY needs 32 or more characters" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
. "$here/manifest.sh"

for file in manifest.csv auth.users.csv zone_pin_key migrations.txt export-info; do
  [ -f "$in/$file" ] || { echo "$in/$file is missing: not a complete export" >&2; exit 1; }
done
if ! $practice; then
  [ "$(sed -n 's/^mode=//p' "$in/export-info")" = real ] ||
    { echo "This is a practice export: freeze Supabase and export again for the real move." >&2; exit 1; }
  hours=$((($(date +%s) - $(sed -n 's/^exported_at=//p' "$in/export-info")) / 3600))
  [ "$hours" -lt 6 ] ||
    { echo "This export is $hours hours old: anything recorded in Supabase since would be lost. Export again." >&2; exit 1; }
fi
# Supabase must not have changes this code has never seen.
while read -r version; do
  compgen -G "$root/supabase/migrations/${version}_*.sql" >/dev/null ||
    { echo "Supabase has a database change ($version) that this code does not know. Stop and update the code first." >&2; exit 1; }
done <"$in/migrations.txt"

tables=$(cd "$in" && ls public.*.csv | sed 's/^public\.//; s/\.csv$//')
export ZONE_PIN_MASTER_KEY
HB_OLD_PIN_KEY=$(cat "$in/zone_pin_key")
export HB_OLD_PIN_KEY

{
  cat <<'SQL'
\set ON_ERROR_STOP on
\getenv new_key ZONE_PIN_MASTER_KEY
\getenv old_key HB_OLD_PIN_KEY
begin;
do $$ begin
  if exists (select from public.users) or exists (select from public.students) then
    raise exception 'This database already has data. The move needs an empty one.';
  end if;
end $$;
-- No triggers while history arrives: nothing is logged again or sent as a push.
set local session_replication_role = replica;
delete from public.token_settings;
delete from public.recharge_limits;
SQL
  for t in $tables; do
    echo "\\copy public.$t ($(head -1 "$in/public.$t.csv")) from '$in/public.$t.csv' with (format csv, header match)"
  done
  echo 'create temp table old_users (id uuid, email text, encrypted_password text, email_confirmed_at timestamptz, is_anonymous boolean, created_at timestamptz);'
  echo "\\copy old_users from '$in/auth.users.csv' with (format csv, header match)"
  echo 'create temp table expected (name text, value text);'
  echo "\\copy expected from '$in/manifest.csv' with (format csv)"
  echo "create temp table actual as $(manifest_sql $tables);"
  cat <<'SQL'
do $$
declare
  v_differences text;
begin
  select string_agg(format('%s: Supabase %s, here %s', e.name, e.value, coalesce(a.value, 'nothing')), '; ')
    into v_differences
    from expected e left join actual a using (name)
   where a.value is distinct from e.value;
  if v_differences is not null then
    raise exception 'The copy does not match Supabase: %', v_differences;
  end if;
end $$;

do $$
declare
  v_both text;
begin
  select string_agg(p.full_name, ', ') into v_both from public.parents p join public.staff s on s.id = p.id;
  if v_both is not null then
    raise exception 'These accounts are both staff and parent, and only one could be kept: %. Give the parent a separate account in Supabase first.', v_both;
  end if;
end $$;

-- Accounts. Passwords keep their old form until each person next signs in.
-- Kiosks' anonymous accounts and never-confirmed sign-ups stay behind.
insert into public.users (id, kind, email, password_hash, email_confirmed_at, created_at)
select u.id,
       case s.role when 'super_user' then 'super' when 'operator' then 'zone' else 'parent' end,
       nullif(u.email, ''), nullif(u.encrypted_password, ''), u.email_confirmed_at, u.created_at
  from old_users u
  left join public.staff s on s.id = u.id
 where s.id is not null
    or exists (select 1 from public.parents p where p.id = u.id)
    or (not u.is_anonymous and u.email_confirmed_at is not null);

-- Every kiosk is set up again (the web app has its own sign-in).
update public.kiosks set auth_user_id = null, paired_at = null, pair_code_hash = null, pair_code_expires_at = null;
update public.kiosk_sessions set ended_at = now(), end_reason = 'logout' where ended_at is null;

-- Campus PINs, locked with the new server's key instead of Supabase's. If it
-- fails, the statement (which holds both keys) must not reach the server's log.
set local log_min_error_statement = panic;
update public.zone_secrets
   set pin_encrypted = extensions.pgp_sym_encrypt(extensions.pgp_sym_decrypt(pin_encrypted, :'old_key'), :'new_key');

set local session_replication_role = origin;

-- Links weren't checked while loading: adding each one again checks every row.
do $$
declare
  r record;
begin
  for r in select conrelid::regclass::text as tab, conname, pg_get_constraintdef(oid) as def
             from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace loop
    execute format('alter table %s drop constraint %I', r.tab, r.conname);
    execute format('alter table %s add constraint %I %s', r.tab, r.conname, r.def);
  end loop;
end $$;

-- New rows continue after the old numbers.
do $$
declare
  r record;
begin
  for r in
    select c.table_name, c.column_name, pg_get_serial_sequence(format('public.%I', c.table_name), c.column_name) as seq
      from information_schema.columns c
      join information_schema.tables t using (table_schema, table_name)
     where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
       and pg_get_serial_sequence(format('public.%I', c.table_name), c.column_name) is not null
  loop
    execute format('select setval(%L, coalesce((select max(%I) from public.%I), 0) + 1, false)',
                   r.seq, r.column_name, r.table_name);
  end loop;
end $$;

do $$
declare
  v_wrong integer;
begin
  select count(*) into v_wrong from public.balance_mismatches();
  if v_wrong > 0 then
    raise exception 'The money does not match its history for % student(s). Fix this in Supabase first (Super app, Balance check).', v_wrong;
  end if;
end $$;
select public.balance_check_run('move');
commit;
SQL
} | psql "$TARGET_DB_URL" -q -f - >/dev/null

echo "Moved: every row count and money total matches, and the balance check found no differences."

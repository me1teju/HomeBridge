#!/usr/bin/env bash
# Proves the data move on a Supabase-like copy: build it, fill it, freeze it,
# export, import into a fresh database, check it, and sign in on the new server
# with the old passwords and PIN. Drops and recreates two local test databases
# (homebridge_reference and homebridge_move); never point it at a real server.
#
# Postgres: PGHOST PGPORT PGUSER PGPASSWORD, else the local one in infra/.env.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
setting() { sed -n "s/^$1=//p" "$root/infra/.env" 2>/dev/null || true; }
export PGHOST=${PGHOST:-127.0.0.1} PGPORT=${PGPORT:-${HB_PG_PORT:-5433}} PGUSER=${PGUSER:-postgres}
export PGPASSWORD=${PGPASSWORD:-$(setting POSTGRES_PASSWORD)}
export HB_PG_PORT=$PGPORT
HB_APP_PASSWORD=${HB_APP_PASSWORD:-$(setting HB_APP_PASSWORD)}
export PGOPTIONS='-c client_min_messages=warning'
work=$(mktemp -d)
server_pid=
cleanup() {
  [ -n "$server_pid" ] && kill "$server_pid" 2>/dev/null
  rm -rf "$work"
}
trap cleanup EXIT

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"; else failed=$((failed + 1)); echo "FAIL  $1 (expected '$2', got '$3')"; fi
}
q() { psql -d "$1" -v ON_ERROR_STOP=1 -Atc "$2"; }
url() { echo "postgres://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$1"; }

"$here/build-reference-db.sh" >/dev/null
psql -d homebridge_reference -q -v ON_ERROR_STOP=1 -1 -f "$here/sample-data.sql" >/dev/null
# As on Supabase: a list of the database changes applied.
q homebridge_reference "create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)" >/dev/null
for file in "$root"/supabase/migrations/*.sql; do
  name=${file##*/}
  q homebridge_reference "insert into supabase_migrations.schema_migrations values ('${name%%_*}')" >/dev/null
done

fresh() {
  dropdb --if-exists --force homebridge_move
  createdb homebridge_move
  psql -d homebridge_move -q -v ON_ERROR_STOP=1 -f "$root/database/homebridge-postgres.sql" >/dev/null
}
old_key=$(q homebridge_reference "select decrypted_secret from vault.decrypted_secrets where name = 'zone_pin_key'")
new_key=new-campus-pin-key-for-the-move-test-0123456789

export PGSSLMODE=disable # the local test database has no TLS; Supabase is required to
imports() { TARGET_DB_URL=$(url homebridge_move) ZONE_PIN_MASTER_KEY=$new_key "$here/import-into-server.sh" "$@" 2>&1; }
says() { [[ $1 == *"$2"* ]] && echo yes || echo "$1"; }

echo "--- before the night"
refused=$(SUPABASE_DB_URL=$(url homebridge_reference) "$here/export-from-supabase.sh" "$work/early" 2>&1 || true)
check "a real export needs the freeze" yes "$(says "$refused" "not frozen")"
check "a failed export leaves no folder behind" no "$([ -e "$work/early" ] && echo yes || echo no)"
SUPABASE_DB_URL=$(url homebridge_reference) "$here/export-from-supabase.sh" --practice "$work/practice" >/dev/null
fresh
check "a practice export can't be used for the real move" yes "$(says "$(imports "$work/practice" || true)" "practice")"
check "but loads for practice" yes "$(says "$(imports --practice "$work/practice")" "Moved")"

echo "--- freeze"
q homebridge_reference "update calls set status = 'ringing' where id = (select id from calls limit 1)" >/dev/null
refused=$(psql -d homebridge_reference -q -v ON_ERROR_STOP=1 -1 -f "$here/freeze-supabase.sql" 2>&1 || true)
check "no freeze while a call is running" yes "$(says "$refused" "A call is running")"
check "and nothing was frozen" 0 "$(q homebridge_reference "select count(*) from pg_trigger where tgname = 'hb_frozen'")"
q homebridge_reference "update calls set status = 'ended' where status = 'ringing'" >/dev/null
psql -d homebridge_reference -q -v ON_ERROR_STOP=1 -1 -f "$here/freeze-supabase.sql" >/dev/null
refusal=$(q homebridge_reference "update students set full_name = 'x' where full_name = 'Move Student'" 2>&1 || true)
check "a change is refused while frozen" yes "$([[ $refusal == *"moving to a new system"* ]] && echo yes || echo "$refusal")"
check "reading still works while frozen" 1 "$(q homebridge_reference "select count(*) from students where full_name = 'Move Student'")"

echo "--- export and import"
SUPABASE_DB_URL=$(url homebridge_reference) "$here/export-from-supabase.sh" "$work/export" >/dev/null
check "the export folder is private" 700 "$(stat -c %a "$work/export")"
fresh
TARGET_DB_URL=$(url homebridge_move) ZONE_PIN_MASTER_KEY=$new_key "$here/import-into-server.sh" "$work/export" >"$work/import.log" 2>&1 ||
  { cat "$work/import.log"; exit 1; }

check "balances match" "$(q homebridge_reference "select sum(balance) from students")" "$(q homebridge_move "select sum(balance) from students")"
check "every recharge moved" "$(q homebridge_reference "select count(*) from recharges")" "$(q homebridge_move "select count(*) from recharges")"
check "no unexplained money" 0 "$(q homebridge_move "select count(*) from balance_mismatches()")"
check "the open kiosk session was closed" 0 "$(q homebridge_move "select count(*) from kiosk_sessions where ended_at is null")"
check "kiosks must pair again" 0 "$(q homebridge_move "select count(*) from kiosks where auth_user_id is not null")"
check "the unfinished sign-up stayed behind" 0 "$(q homebridge_move "select count(*) from users where email = 'abandoned@example.test'")"
check "the campus PIN opens with the new key" 482913 \
  "$(q homebridge_move "select extensions.pgp_sym_decrypt(z.pin_encrypted, '$new_key') from zone_secrets z join staff s on s.id = z.staff_id where s.login_id = 'MOV01'")"
check "nothing was queued to be pushed by the import" 0 "$(q homebridge_move "select count(*) from push_outbox")"
check "new rows get new numbers" t \
  "$(q homebridge_move "select nextval(pg_get_serial_sequence('public.recharges','id')) > (select max(id) from recharges)")"

echo "--- refusals"
again=$(TARGET_DB_URL=$(url homebridge_move) ZONE_PIN_MASTER_KEY=$new_key "$here/import-into-server.sh" "$work/export" 2>&1 || true)
check "a database with data is never overwritten" yes "$([[ $again == *"already has data"* ]] && echo yes || echo "$again")"

cp -r "$work/export" "$work/tampered"
column=$(head -1 "$work/tampered/public.students.csv" | tr , '\n' | grep -nx balance | cut -d: -f1)
awk -F, -v OFS=, -v c="$column" 'NR==2 {$c = $c + 1000} {print}' "$work/export/public.students.csv" >"$work/tampered/public.students.csv"
fresh
bad=$(TARGET_DB_URL=$(url homebridge_move) ZONE_PIN_MASTER_KEY=$new_key "$here/import-into-server.sh" "$work/tampered" 2>&1 || true)
check "money that doesn't add up stops the import" yes "$([[ $bad == *"does not match"* ]] && echo yes || echo "$bad")"
check "and leaves the database empty" 0 "$(q homebridge_move "select count(*) from students")"
cp -r "$work/export" "$work/old"
sed -i "s/^exported_at=.*/exported_at=$(($(date +%s) - 7 * 3600))/" "$work/old/export-info"
check "last week's export is not imported by mistake" yes "$(says "$(imports "$work/old" || true)" "hours old")"

echo "--- unfreeze"
psql -d homebridge_reference -q -v ON_ERROR_STOP=1 -1 -f "$here/unfreeze-supabase.sql" >/dev/null
q homebridge_reference "update students set full_name = full_name where full_name = 'Move Student'" >/dev/null
check "changes work again after unfreezing" 0 "$(q homebridge_reference "select count(*) from pg_trigger where tgname = 'hb_frozen'")"
# One account that is both staff and parent could only keep one of the two.
q homebridge_reference "insert into parents (id, phone, email, full_name) values ('aaaaaaaa-0000-4000-8000-000000000001', '+919876500099', 'move-super@example.test', 'Both')" >/dev/null
SUPABASE_DB_URL=$(url homebridge_reference) "$here/export-from-supabase.sh" --practice "$work/both" >/dev/null
fresh
check "an account that is staff and parent is pointed out" yes "$(says "$(imports --practice "$work/both" || true)" "both staff and parent")"
q homebridge_reference "delete from parents where full_name = 'Both'" >/dev/null

echo "--- backup of the new server, and a test restore"
backups="$work/backups"
BACKUP_DIR=$backups PGDATABASE=homebridge_move "$root/infra/production/backup.sh" >"$work/backup.log" 2>&1 || { cat "$work/backup.log"; exit 1; }
dump=$(ls "$backups"/homebridge-*.dump)
check "one private backup file" "1 600" "$(ls "$backups" | wc -l) $(stat -c %a "$dump")"
report=$("$root/infra/production/restore-check.sh" "$dump" 2>&1 || true)
check "it restores, and the money still adds up" yes "$([[ $report == *"Restore works: 0 balance differences"* ]] && echo yes || echo "$report")"
check "the test restore leaves nothing behind" 0 "$(q postgres "select count(*) from pg_database where datname = 'homebridge_restore_check'")"
head -c 2000 "$dump" >"$work/broken.dump"
report=$("$root/infra/production/restore-check.sh" "$work/broken.dump" 2>&1 && echo ACCEPTED || true)
check "a damaged backup is not accepted" no "$([[ $report == *ACCEPTED* || $report == *"Restore works"* ]] && echo yes || echo no)"

api=${HB_API:-$root/backend/target/debug/hb-api}
if [ -x "$api" ]; then
  echo "--- sign in on the new server with the old passwords"
  fresh
  imports "$work/export" >/dev/null
  q homebridge_move "alter role hb_app login password '$HB_APP_PASSWORD'" >/dev/null
  port=18099
  DATABASE_URL="postgres://hb_app:$HB_APP_PASSWORD@$PGHOST:$PGPORT/homebridge_move" BIND_ADDR=127.0.0.1:$port \
    JWT_SECRET=move-test-jwt-secret-0123456789abcdef OTP_PEPPER=move-test-otp-pepper-0123456789abcdef \
    ZONE_PIN_MASTER_KEY=$new_key SECRETBOX_KEY_B64=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8= \
    LIVEKIT_URL=ws://127.0.0.1:1 LIVEKIT_API_KEY=move LIVEKIT_API_SECRET=move-test-livekit-secret-0123456789 \
    "$api" >"$work/server.log" 2>&1 &
  server_pid=$!
  for _ in $(seq 50); do curl -fsS "http://127.0.0.1:$port/readyz" >/dev/null 2>&1 && break; sleep 0.2; done

  post() { # path, token, json -> "status body"
    local auth=()
    [ -n "$2" ] && auth=(-H "authorization: Bearer $2")
    curl -s -o "$work/body" -w '%{http_code}' -X POST "http://127.0.0.1:$port$1" \
      -H 'content-type: application/json' "${auth[@]}" --data "$3"
  }
  field() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))
for k in sys.argv[2].split("."): d=d[k]
print(d)' "$work/body" "$1"; }

  check "super user, old password" 200 "$(post /v1/auth/super/login '' '{"email":"move-super@example.test","password":"super old password 1"}')"
  boss=$(field access_token)
  kiosk_id=$(q homebridge_move "select id from kiosks where name = 'Move kiosk'")
  check "a password alone gives a super user no rights" 400 "$(post "/v1/super/kiosks/$kiosk_id/pairing-code" "$boss" '{}')"
  post /v1/auth/super/mfa/enroll "$boss" '{}' >/dev/null
  totp=$(python3 -c 'import base64,hmac,hashlib,struct,sys,time
k=base64.b32decode(sys.argv[1]+"="*(-len(sys.argv[1])%8))
h=hmac.new(k,struct.pack(">Q",int(time.time())//30),hashlib.sha1).digest()
o=h[-1]&15
print("%06d"%((struct.unpack(">I",h[o:o+4])[0]&0x7fffffff)%1000000))' "$(field secret)")
  check "setting up the authenticator again" 200 "$(post /v1/auth/super/mfa/verify "$boss" "{\"code\":\"$totp\"}")"
  boss=$(field access_token)
  check "campus, old PIN" 200 "$(post /v1/auth/zone/login '' '{"campus_id":"MOV01","pin":"482913"}')"
  check "campus, wrong PIN" 401 "$(post /v1/auth/zone/login '' '{"campus_id":"MOV01","pin":"000000"}')"
  check "parent, old password" 200 "$(post /v1/auth/parent/login '' '{"phone":"9876500001","password":"parent old password 1","device_id":"new-phone"}')"
  check "and the old password was upgraded" yes "$(q homebridge_move "select case when password_hash like '\$argon2%' then 'yes' else 'no' end from users where email = 'move-parent@example.test'")"
  post "/v1/super/kiosks/$kiosk_id/pairing-code" "$boss" '{}' >/dev/null
  code=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])))' "$work/body")
  post /v1/auth/kiosk/anonymous '' '{}' >/dev/null
  kiosk=$(field access_token)
  check "a kiosk pairs again" 200 "$(post /v1/kiosk/pair "$kiosk" "{\"code\":\"$code\"}")"
  roll=$(q homebridge_move "select student_code from students where full_name = 'Move Student'")
  check "the student logs in with the same roll number" 200 "$(post /v1/kiosk/sessions/login "$kiosk" "{\"student_code\":\"$roll\"}")"
  check "and has the same balance" 95.0 "$(field student.balance)"
  # The check in docs/PRODUCTION.md: the visitor's address, as Cloudflare
  # passes it on, is what the rate limits record.
  curl -s -o /dev/null -X POST "http://127.0.0.1:$port/v1/auth/parent/login" -H 'content-type: application/json' \
    -H 'cf-connecting-ip: 203.0.113.7' --data '{"phone":"0000000000","password":"not-a-password"}'
  check "rate limits record the visitor's address" 1 \
    "$(q homebridge_move "select count(*) from login_attempts where key = 'parent-ip:203.0.113.7'")"
fi

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]

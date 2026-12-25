#!/usr/bin/env bash
# Makes infra/production/.env with fresh random secrets. Never overwrites one.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/.env}
[ ! -e "$out" ] || { echo "$out already exists. Changing its keys would lock out accounts and PINs." >&2; exit 1; }
cp "$here/.env.example" "$out"
fill() { sed -i "s|^$1=\$|$1=$2|" "$out"; }
fill POSTGRES_PASSWORD "$(openssl rand -hex 32)"
fill HB_APP_PASSWORD "$(openssl rand -hex 32)"
fill JWT_SECRET "$(openssl rand -hex 32)"
fill OTP_PEPPER "$(openssl rand -hex 32)"
fill ZONE_PIN_MASTER_KEY "$(openssl rand -hex 32)"
fill SECRETBOX_KEY_B64 "$(openssl rand -base64 32)"
echo "Wrote $out. Now fill in the lines under 'you fill these', and keep a copy somewhere safe."

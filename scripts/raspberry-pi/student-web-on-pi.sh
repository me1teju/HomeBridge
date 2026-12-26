#!/bin/sh
# TESTING ONLY. The student page runs on this Raspberry Pi; the server, database
# and call server run on another computer (for example your laptop).
#
#   student-web-on-pi.sh http://SERVER-ADDRESS:8080
#
# Needs Node once:  sudo apt-get install -y nodejs npm
# Then open http://localhost:5175 in Chromium on the Pi. Because the page comes
# from "localhost", the browser allows the camera and microphone.
# Run it again after every restart of the Pi. For a real kiosk use setup-kiosk.sh.
set -eu

die() {
  echo "Error: $*" >&2
  exit 1
}

server="${1:-}"
case "$server" in
  http://* | https://*) server="${server%/}" ;;
  *) die "give the server's address, for example: $0 http://192.168.1.20:8080" ;;
esac

app="$(cd "$(dirname "$0")/../../apps/student-web" && pwd)"
log="$app/student-web.log"
command -v npm >/dev/null || die "Node is missing: sudo apt-get install -y nodejs npm"
curl -fsS -o /dev/null --max-time 10 "$server/readyz" ||
  die "the server at $server does not answer. Is it running, and is this Pi on the same network?"

cd "$app"
[ -d node_modules ] || npm ci --no-audit --no-fund

pkill -f "$app/node_modules/.bin/vite" 2>/dev/null && sleep 1
HB_SERVER="$server" setsid nohup npm run dev >"$log" 2>&1 </dev/null &

tries=0
until curl -s -o /dev/null --max-time 2 http://localhost:5175; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || die "the page did not start; see $log"
  sleep 1
done
echo "Student page: http://localhost:5175   (server: $server)"

#!/usr/bin/env bash
# Typecheck and bundle all four apps. No phone, no server, no keys needed.
#
#   scripts/sim/check-apps.sh              # all four apps
#   scripts/sim/check-apps.sh kiosk parent # only these
#
# Needs each app's packages first:  (cd apps/<app> && npm ci)
# The Supabase address and key below are fake on purpose: bundling only needs
# them to be present, and a fake address means nothing can reach a real server.
set -u

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

export CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1
export EXPO_PUBLIC_SUPABASE_URL="http://127.0.0.1:54321"
export EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY="sb_publishable_placeholder"
export EXPO_PUBLIC_API_URL="http://127.0.0.1:8080"

apps=("$@")
[ ${#apps[@]} -eq 0 ] && apps=(admin super kiosk parent)

failed=0
report() { # report <name> <exit code> <log>
  if [ "$2" -eq 0 ]; then
    echo "PASS  $1"
  else
    echo "FAIL  $1"
    tail -n 30 "$3" | sed 's/^/      /'
    failed=1
  fi
}

for app in "${apps[@]}"; do
  dir="$ROOT/apps/$app"
  if [ ! -d "$dir/node_modules" ]; then
    echo "FAIL  $app: no node_modules (run: cd apps/$app && npm ci)"
    failed=1
    continue
  fi

  (cd "$dir" && npx --no-install tsc --noEmit) >"$OUT/$app-tsc.log" 2>&1
  report "$app typecheck" $? "$OUT/$app-tsc.log"

  platforms="android web"
  # Only the parent app ships on iPhone.
  [ "$app" = parent ] && platforms="android ios web"
  for p in $platforms; do
    (cd "$dir" && npx --no-install expo export --platform "$p" --output-dir "$OUT/$app-$p") >"$OUT/$app-$p.log" 2>&1
    report "$app export $p" $? "$OUT/$app-$p.log"
  done
done

exit $failed

#!/usr/bin/env bash
# Builds the browser version of the Android kiosk app, pointed at the stand-in
# server on this computer. Needed by its journey tests (e2e/). The other apps
# use the new server, which is tested in backend/.
# Rebuild after changing app code.
set -eu
SIM="$(cd "$(dirname "$0")" && pwd)"
ROOT="$SIM/../.."

export CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1
export EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY="sb_publishable_placeholder"

build() { # build <app> <port> [extra expo options]
  echo "building $1 (server address http://127.0.0.1:$2)"
  (cd "$ROOT/apps/$1" &&
    EXPO_PUBLIC_SUPABASE_URL="http://127.0.0.1:$2" \
      npx --no-install expo export --platform web --clear ${3:-} --output-dir "$SIM/.build/$1" >/dev/null)
}

# The port must match e2e/ports.mjs.
build kiosk 47801
echo "done: scripts/sim/.build/"

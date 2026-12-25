#!/usr/bin/env bash
# Builds the browser version of the kiosk and parent apps, pointed at the
# stand-in server on this computer. Needed by the journey tests (e2e/).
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

# The ports must match e2e/ports.mjs.
build kiosk 47801
build parent 47802
build super 47804
# The Campus app is built as a test build (--dev): only then does it show the
# "Simulate card" button, which stands in for tapping a student card.
# (No splitting: a --dev build otherwise makes one file per screen, under names
# that overwrite each other.)
EXPO_NO_BUNDLE_SPLITTING=1 build admin 47803 --dev
echo "done: scripts/sim/.build/"

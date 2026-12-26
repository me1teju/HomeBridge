#!/usr/bin/env bash
# Everything that can be tested on this computer, in one go (about 6 minutes).
# No phone, no server, no keys. Run from anywhere:  scripts/sim/run-all.sh
set -u
SIM="$(cd "$(dirname "$0")" && pwd)"
ROOT="$SIM/../.."
failed=0

for app in admin super kiosk parent; do
  [ -d "$ROOT/apps/$app/node_modules" ] || (cd "$ROOT/apps/$app" && npm ci --no-audit --no-fund) || failed=1
done
[ -d "$SIM/node_modules" ] || (cd "$SIM" && npm ci --no-audit --no-fund) || failed=1

echo "== typecheck and bundle the four apps"
"$SIM/check-apps.sh" || failed=1
echo "== build the browser versions for the journey tests"
"$SIM/build-web.sh" || failed=1
echo "== server functions and app journeys"
(cd "$SIM" && npm test --silent) || failed=1

[ $failed -eq 0 ] && echo "ALL PASSED (known bugs are listed as TODO)" || echo "SOMETHING FAILED"
exit $failed

#!/usr/bin/env bash
# Builds the kiosk web page for the Raspberry Pi into apps/kiosk/dist-pi.
# The same build is used for the laptop test and copied to the Pi.
set -euo pipefail
cd "$(dirname "$0")/../../apps/kiosk"

build_id="$(date -u +%Y%m%d-%H%M%S)"
# --clear: these values are baked into the files, so an old cache must not be reused.
EXPO_PUBLIC_PI_KIOSK=1 EXPO_PUBLIC_BUILD_ID="$build_id" \
  npx expo export --platform web --output-dir dist-pi --clear
printf '{"build":"%s"}\n' "$build_id" >dist-pi/version.json
echo "Built $build_id in apps/kiosk/dist-pi"

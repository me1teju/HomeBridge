#!/usr/bin/env bash
# Builds the kiosk page on this laptop and copies it to a Pi, with the panel programs.
#
#   bash scripts/pi/deploy.sh hbkiosk@hb-kiosk-01.local              build, then copy
#   bash scripts/pi/deploy.sh hbkiosk@hb-kiosk-01.local --no-build   copy the last build
#
# On the Pi everything goes into ~/hello-bheta: app/ (the page) and bin/ (the programs).
set -euo pipefail

target="${1:-}"
if [ -z "$target" ]; then
  echo "Give the Pi, for example: bash scripts/pi/deploy.sh hbkiosk@hb-kiosk-01.local" >&2
  exit 1
fi
here="$(cd "$(dirname "$0")" && pwd)"
dist="$here/../../apps/kiosk/dist-pi"

if [ "${2:-}" != "--no-build" ]; then
  bash "$here/build-web.sh"
fi
if [ ! -f "$dist/index.html" ] || [ ! -f "$dist/version.json" ]; then
  echo "No build in apps/kiosk/dist-pi. Run without --no-build." >&2
  exit 1
fi

if ssh "$target" 'grep -q overlayroot=tmpfs /proc/cmdline'; then
  echo "This Pi is read-only: the copy would be lost at the next restart." >&2
  echo "First run on it: sudo bash ~/hello-bheta/bin/setup.sh --writable && sudo reboot" >&2
  exit 1
fi

echo "Copying to $target ..."
# The new files first. Old ones stay for now: a page that is still open may ask for them.
tar -C "$dist" --exclude=./index.html --exclude=./version.json -cf - . |
  ssh "$target" 'mkdir -p ~/hello-bheta/app ~/hello-bheta/bin && tar -C ~/hello-bheta/app -xf -'
tar -C "$here" -cf - panel_bridge.py serve.py setup.sh |
  ssh "$target" 'tar -C ~/hello-bheta/bin -xf -'
# Last, the two files that switch the kiosk to the new build.
tar -C "$dist" -cf - index.html version.json |
  ssh "$target" 'tar -C ~/hello-bheta/app -xf -'
# Nothing may grow forever: drop built files that no deploy has touched for 30 days.
ssh "$target" 'find ~/hello-bheta/app/_expo -type f -mtime +30 -delete'

echo "Done. The kiosk switches to it when nobody is logged in (it checks every 30 minutes)."

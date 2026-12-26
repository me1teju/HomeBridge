#!/usr/bin/env bash
# Runs setup-kiosk.sh against a throwaway folder with stand-in system commands,
# so it can be checked on any Linux computer. Changes nothing outside /tmp.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/stubs" "$T/etc/xdg/labwc" "$T/bin" "$T/home/pi/.config/labwc"
echo "swayidle -w timeout 600 'wlopm --off *' &" >"$T/home/pi/.config/labwc/autostart"
echo "echo mine &" >>"$T/home/pi/.config/labwc/autostart"
for cmd in apt-get raspi-config systemctl ufw chown; do
  printf '#!/usr/bin/env bash\necho "%s $*" >>"%s/commands"\n' "$cmd" "$T" >"$T/stubs/$cmd"
  chmod +x "$T/stubs/$cmd"
done

run() {
  PATH="$T/stubs:$PATH" HB_TEST=1 HB_ETC="$T/etc" HB_BIN="$T/bin" HB_HOME="$T/home/pi" \
    bash "$HERE/setup-kiosk.sh" --user pi "$@" >"$T/out" 2>&1
}
failed=0
check() { # check <what> <command...>
  local what="$1"
  shift
  if "$@" >/dev/null 2>&1; then echo "ok    $what"; else echo "FAIL  $what"; failed=1; fi
}
not() { ! "$@"; }

check "refuses an address without https" not run --url http://10.0.0.5:5175
check "refuses a bad pairing code" not run --url https://student.example.test --pair-code 12
check "refuses an address with spaces" not run --url "https://a.test/ x"
check "changes nothing when refused" test ! -e "$T/bin/hello-bheta-kiosk"

check "sets up" run --url https://student.example.test/ --pair-code 12345678
P="$T/etc/chromium/policies/managed/hello-bheta.json"
check "camera and microphone allowed for this site only" python3 -I -c '
import json,sys
p=json.load(open(sys.argv[1]))
site=["https://student.example.test"]
assert p["AudioCaptureAllowedUrls"]==site and p["VideoCaptureAllowedUrls"]==site and p["AutoplayAllowlist"]==site
assert p["DeveloperToolsAvailability"]==2 and p["PasswordManagerEnabled"] is False' "$P"
check "the launcher is valid shell" bash -n "$T/bin/hello-bheta-kiosk"
check "the launcher opens the site full screen" grep -q -- "--kiosk" "$T/bin/hello-bheta-kiosk"
A="$T/home/pi/.config/labwc/autostart"
check "starts at login" grep -q "hello-bheta-kiosk" "$A"
check "keeps the user's own autostart lines" grep -q "echo mine" "$A"
check "screen never blanks" not grep -q swayidle "$A"
check "the pairing code is kept for the first start only" grep -q 12345678 "$T/home/pi/.config/hello-bheta/pair-code"
check "logs the desktop in by itself" grep -q "raspi-config nonint do_boot_behaviour B4" "$T/commands"
check "restarts every night" test -e "$T/etc/systemd/system/hello-bheta-reboot.timer"
check "firewall keeps SSH open" grep -q "ufw allow OpenSSH" "$T/commands"

check "can run twice" run --url https://student.example.test
check "one autostart line after running twice" test "$(grep -c hello-bheta-kiosk "$A")" = 1

# What the launcher does, with a stand-in browser that records how it was started.
printf '#!/usr/bin/env bash\necho "$*" >>"%s/browser"\n' "$T" >"$T/stubs/chromium"
printf '#!/usr/bin/env bash\nexit 0\n' >"$T/stubs/curl"
chmod +x "$T/stubs/chromium" "$T/stubs/curl"
echo 12345678 >"$T/home/pi/.config/hello-bheta/pair-code"
PATH="$T/stubs:$PATH" HOME="$T/home/pi" HB_ONCE=1 bash "$T/bin/hello-bheta-kiosk"
PATH="$T/stubs:$PATH" HOME="$T/home/pi" HB_ONCE=1 bash "$T/bin/hello-bheta-kiosk"
check "first start passes the pairing code" grep -q "https://student.example.test/#pair=12345678" <(sed -n 1p "$T/browser")
check "later starts don't" not grep -q "pair=" <(sed -n 2p "$T/browser")

check "can be removed" run --uninstall
check "removed from autostart" not grep -q hello-bheta-kiosk "$A"
check "policy removed" test ! -e "$P"

[ $failed = 0 ] && echo "ALL PASSED" || { echo "--- last output"; tail -20 "$T/out"; }
exit $failed

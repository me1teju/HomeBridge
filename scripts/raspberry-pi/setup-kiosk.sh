#!/usr/bin/env bash
# Turns a Raspberry Pi 5 (Raspberry Pi OS 64-bit, desktop) into a Hello Bheta
# student kiosk: the student page full screen at start-up, nothing else.
#
#   sudo ./setup-kiosk.sh --url https://student.example.com --pair-code 12345678
#   sudo ./setup-kiosk.sh --check       # what is plugged in, and is it set up
#   sudo ./setup-kiosk.sh --uninstall   # back to a normal desktop
#
# Safe to run again (for example with a new --url). Full guide: docs/RASPBERRY-PI.md.
# It holds no passwords or keys: a kiosk is enrolled with a one-time code.
set -eu

ETC="${HB_ETC:-/etc}"
BIN="${HB_BIN:-/usr/local/bin}"

die() {
  echo "Error: $*" >&2
  exit 1
}
say() { echo "==> $*"; }

usage() {
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Options:
  --url ADDRESS     the student web page (must start with https://)
  --pair-code CODE  8-digit code from the Super app (lasts 10 minutes); without it
                    the kiosk shows the setup screen at first start
  --user NAME       the desktop user (default: the one running sudo)
  --no-reboot-timer don't restart every night at 03:30
  --no-firewall     leave the firewall as it is
  --allow-http      TESTING ONLY: accept an http:// address on your own network
EOF
}

URL=""
CODE=""
KIOSK_USER="${SUDO_USER:-}"
ACTION=install
REBOOT_TIMER=1
FIREWALL=1
ALLOW_HTTP=0
while [ $# -gt 0 ]; do
  case "$1" in
  --url) URL="${2:-}" && shift 2 ;;
  --pair-code) CODE="${2:-}" && shift 2 ;;
  --user) KIOSK_USER="${2:-}" && shift 2 ;;
  --no-reboot-timer) REBOOT_TIMER=0 && shift ;;
  --no-firewall) FIREWALL=0 && shift ;;
  --allow-http) ALLOW_HTTP=1 && shift ;;
  --check) ACTION=check && shift ;;
  --uninstall) ACTION=uninstall && shift ;;
  -h | --help) usage && exit 0 ;;
  *) die "unknown option $1 (see --help)" ;;
  esac
done

[ -n "${HB_TEST:-}" ] || [ "$(id -u)" = 0 ] || die "run it with sudo"
[ -n "$KIOSK_USER" ] && [ "$KIOSK_USER" != root ] || die "give the desktop user with --user NAME"
USER_HOME="${HB_HOME:-$(getent passwd "$KIOSK_USER" | cut -d: -f6)}"
[ -d "$USER_HOME" ] || die "no home folder for user $KIOSK_USER"

LAUNCHER="$BIN/hello-bheta-kiosk"
POLICY="$ETC/chromium/policies/managed/hello-bheta.json"
AUTOSTART="$USER_HOME/.config/labwc/autostart"
CODE_FILE="$USER_HOME/.config/hello-bheta/pair-code"
TIMER="$ETC/systemd/system/hello-bheta-reboot"

remove_autostart_line() {
  [ -f "$AUTOSTART" ] && sed -i '/hello-bheta-kiosk/d' "$AUTOSTART"
  return 0
}

if [ "$ACTION" = uninstall ]; then
  say "Removing the kiosk setup"
  remove_autostart_line
  [ -e "$TIMER.timer" ] && systemctl disable --now hello-bheta-reboot.timer
  rm -f "$LAUNCHER" "$POLICY" "$CODE_FILE" "$TIMER.timer" "$TIMER.service"
  systemctl daemon-reload
  say "Done. Restart the Pi. (Autologin, updates and the firewall were left as they are.)"
  exit 0
fi

if [ "$ACTION" = check ]; then
  found() { if eval "$2" >/dev/null 2>&1; then echo "OK      $1"; else echo "MISSING $1"; fi; }
  found "kiosk set up" "test -x '$LAUNCHER' && grep -q hello-bheta-kiosk '$AUTOSTART'"
  found "camera (/dev/video0)" "ls /dev/video0"
  found "microphone" "arecord -l | grep -q card"
  found "speaker" "aplay -l | grep -q card"
  [ -x "$LAUNCHER" ] && found "student page reachable" "curl -fsS -o /dev/null --max-time 8 \"$(sed -n 's/^URL="\(.*\)"$/\1/p' "$LAUNCHER")\""
  echo "Card reader: open any text box and tap a card; it should type the number and press Enter."
  exit 0
fi

# ---- check everything before changing anything ----
[ -n "$URL" ] || die "give the student page with --url"
URL="${URL%/}"
scheme=https
[ "$ALLOW_HTTP" = 1 ] && scheme='https?'
[[ "$URL" =~ ^($scheme://[A-Za-z0-9.-]+(:[0-9]{1,5})?)(/[A-Za-z0-9._~/-]*)?$ ]] ||
  die "--url must be a plain https:// address (a browser blocks the microphone otherwise)"
ORIGIN="${BASH_REMATCH[1]}"
CODE="${CODE// /}"
[ -z "$CODE" ] || [[ "$CODE" =~ ^[0-9]{8}$ ]] || die "--pair-code is 8 digits"

say "Installing the browser and update tools"
apt-get update
packages=(chromium curl unattended-upgrades)
[ "$FIREWALL" = 1 ] && packages+=(ufw)
apt-get install -y "${packages[@]}"

say "Allowing camera, microphone and sound for $ORIGIN only"
mkdir -p "$(dirname "$POLICY")"
cat >"$POLICY" <<EOF
{
  "AudioCaptureAllowedUrls": ["$ORIGIN"],
  "VideoCaptureAllowedUrls": ["$ORIGIN"],
  "AutoplayAllowlist": ["$ORIGIN"],
  "DeveloperToolsAvailability": 2,
  "PasswordManagerEnabled": false,
  "TranslateEnabled": false,
  "BrowserSignin": 0
}
EOF
chmod 644 "$POLICY"

say "Writing the start-up program"
insecure=""
[[ "$ORIGIN" == http://* ]] && insecure="--unsafely-treat-insecure-origin-as-secure=$ORIGIN"
mkdir -p "$BIN"
cat >"$LAUNCHER" <<EOF
#!/usr/bin/env bash
# Written by setup-kiosk.sh: the student page, full screen, reopened if it closes.
URL="$URL"
CODE_FILE="\$HOME/.config/hello-bheta/pair-code"
# Wait for the network, so the first screen isn't a browser error.
until curl -fsS -o /dev/null --max-time 5 "\$URL"; do sleep 3; done
while true; do
  open="\$URL"
  # The one-time setup code is used on the first start only.
  if [ -s "\$CODE_FILE" ]; then
    open="\$URL/#pair=\$(cat "\$CODE_FILE")"
    rm -f "\$CODE_FILE"
  fi
  chromium --kiosk --noerrdialogs --disable-infobars --no-first-run --disable-session-crashed-bubble \\
    --autoplay-policy=no-user-gesture-required --disable-pinch --overscroll-history-navigation=0 \\
    --password-store=basic --user-data-dir="\$HOME/.config/hello-bheta-chromium" $insecure "\$open"
  [ -n "\${HB_ONCE:-}" ] && break
  sleep 2
done
EOF
chmod 755 "$LAUNCHER"

say "Starting it at login"
mkdir -p "$(dirname "$AUTOSTART")" "$(dirname "$CODE_FILE")"
touch "$AUTOSTART"
remove_autostart_line
echo "$LAUNCHER &" >>"$AUTOSTART"
if [ -n "$CODE" ]; then
  (umask 077 && echo "$CODE" >"$CODE_FILE")
fi
chown -R "$KIOSK_USER:" "$USER_HOME/.config/labwc" "$USER_HOME/.config/hello-bheta"

say "Logging the desktop in by itself, and keeping the screen on"
SUDO_USER="$KIOSK_USER" USER="$KIOSK_USER" raspi-config nonint do_boot_behaviour B4
SUDO_USER="$KIOSK_USER" USER="$KIOSK_USER" raspi-config nonint do_blanking 1
# Over SSH raspi-config may not see the desktop, so take the blanking lines out too.
for file in "$AUTOSTART" "$ETC/xdg/labwc/autostart" "$ETC/xdg/labwc-greeter/autostart"; do
  [ -f "$file" ] && sed -i '/swayidle/d' "$file"
done

say "Turning on automatic security updates"
mkdir -p "$ETC/apt/apt.conf.d"
cat >"$ETC/apt/apt.conf.d/20auto-upgrades" <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF

if [ "$REBOOT_TIMER" = 1 ]; then
  say "Restarting every night at 03:30"
  mkdir -p "$(dirname "$TIMER")"
  cat >"$TIMER.service" <<'EOF'
[Unit]
Description=Nightly restart of the Hello Bheta kiosk

[Service]
Type=oneshot
ExecStart=/sbin/shutdown -r now
EOF
  cat >"$TIMER.timer" <<'EOF'
[Unit]
Description=Nightly restart of the Hello Bheta kiosk

[Timer]
OnCalendar=*-*-* 03:30:00

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now hello-bheta-reboot.timer
fi

if [ "$FIREWALL" = 1 ]; then
  say "Closing incoming connections except SSH (calls go out, so they still work)"
  ufw allow OpenSSH || ufw allow 22/tcp
  ufw --force enable
fi

say "Done. Restart the Pi:  sudo reboot"
[ -n "$CODE" ] && echo "    Restart within 10 minutes of making the pairing code, or type a new code on the screen."
exit 0

#!/usr/bin/env bash
# Makes a Pi start straight into the locked kiosk. Safe to run again.
# First copy the files with deploy.sh, then on the Pi:
#
#   sudo bash ~/hello-bheta/bin/setup.sh             set up, then restart the Pi
#   sudo bash ~/hello-bheta/bin/setup.sh --desktop   go back to the normal desktop
set -euo pipefail

[ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ] ||
  { echo "Run it as: sudo bash $0" >&2; exit 1; }
user="$SUDO_USER"
home="$(getent passwd "$user" | cut -d: -f6)"
lightdm=/etc/lightdm/lightdm.conf

use_session() {
  if ! grep -qx "autologin-user=$user" "$lightdm" || ! grep -q "^autologin-session=" "$lightdm"; then
    echo "Automatic login is not set for $user in $lightdm, so it was not changed." >&2
    exit 1
  fi
  [ -f "$lightdm.before-kiosk" ] || cp "$lightdm" "$lightdm.before-kiosk"
  sed -i "s/^autologin-session=.*/autologin-session=$1/" "$lightdm"
}

if [ "${1:-}" = "--desktop" ]; then
  use_session rpd-labwc
  echo "Done. Restart the Pi to get the normal desktop."
  exit 0
fi
[ -f "$home/hello-bheta/app/index.html" ] || { echo "No kiosk files. Run deploy.sh on the laptop first." >&2; exit 1; }

echo "1/6 Programs"
apt-get install -y chromium python3-serial python3-websockets curl

echo "2/6 Web page and front panel services"
service() { # name, description, command
  cat >"/etc/systemd/system/$1.service" <<EOF
[Unit]
Description=$2
StartLimitIntervalSec=0

[Service]
User=$user
ExecStart=$3
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF
}
service hello-bheta-web "Hello Bheta kiosk page" "/usr/bin/python3 $home/hello-bheta/bin/serve.py $home/hello-bheta/app"
service hello-bheta-panel "Hello Bheta front panel bridge" "/usr/bin/python3 -u $home/hello-bheta/bin/panel_bridge.py --allow-restart"
systemctl daemon-reload
systemctl enable hello-bheta-web.service hello-bheta-panel.service

# The service screen's "Restart" may restart the Pi, and nothing else, without a password.
rule="$(mktemp)"
echo "$user ALL=(root) NOPASSWD: /usr/bin/systemctl reboot" >"$rule"
visudo -cf "$rule" >/dev/null
install -m 0440 "$rule" /etc/sudoers.d/hello-bheta
rm -f "$rule"

# Logs may not fill the card.
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=50M\n' >/etc/systemd/journald.conf.d/hello-bheta.conf

echo "3/6 Browser rules"
mkdir -p /etc/chromium/policies/managed
cat >/etc/chromium/policies/managed/hello-bheta.json <<'EOF'
{
  "URLBlocklist": ["*"],
  "URLAllowlist": ["http://localhost:8080", "ws://127.0.0.1:8765"],
  "VideoCaptureAllowedUrls": ["http://localhost:8080"],
  "AudioCaptureAllowedUrls": ["http://localhost:8080"],
  "AutoplayAllowlist": ["http://localhost:8080"],
  "DeveloperToolsAvailability": 2,
  "DownloadRestrictions": 3,
  "IncognitoModeAvailability": 1,
  "BrowserSignin": 0,
  "TranslateEnabled": false,
  "PasswordManagerEnabled": false,
  "AutofillAddressEnabled": false,
  "AutofillCreditCardEnabled": false,
  "PrintingEnabled": false,
  "BookmarkBarEnabled": false,
  "DefaultNotificationsSetting": 2
}
EOF

echo "4/6 The browser, restarted if it ever closes"
cat >/usr/local/bin/hello-bheta-kiosk <<'EOF'
#!/bin/sh
profile="$HOME/hello-bheta/chromium-profile"
# The screen at 1920x1080 is enough for the kiosk and lighter for the Pi.
wlr-randr --output HDMI-A-1 --mode 1920x1080 >/dev/null 2>&1
until curl -fs -o /dev/null http://localhost:8080/; do sleep 1; done
while true; do
  # After a power cut: forget the old lock and do not offer to "restore pages".
  rm -f "$profile"/Singleton*
  sed -i 's/"exit_type":"[^"]*"/"exit_type":"Normal"/' "$profile/Default/Preferences" 2>/dev/null
  chromium --kiosk --user-data-dir="$profile" --ozone-platform=wayland \
    --password-store=basic --no-first-run --noerrdialogs --disable-infobars \
    --hide-crash-restore-bubble --autoplay-policy=no-user-gesture-required \
    http://localhost:8080/ >/dev/null 2>&1
  sleep 2
done
EOF
chmod 755 /usr/local/bin/hello-bheta-kiosk

echo "5/6 A bare screen: no desktop, no taskbar, no shortcuts, no screen blanking"
mkdir -p /etc/hello-bheta/labwc
# Browser and window shortcuts are taken here (they run "true", which does nothing), so the
# browser never sees them. Without <default/>, labwc's own shortcuts stay off too.
# "None" would not do: it removes a binding and lets the key through.
keys="A-F4 A-Tab A-S-Tab A-Left A-Right A-Home A-d A-e A-f
  C-n C-t C-w C-S-n C-S-t C-S-w C-S-q C-Tab C-S-Tab C-F4
  C-l C-k C-e C-o C-p C-s C-u C-h C-j C-d C-f C-g C-S-b C-S-o C-S-a C-S-m C-S-Delete
  C-S-i C-S-j C-S-c S-Escape S-F10 Menu F1 F3 F6 F7 F10 F11 F12
  XF86HomePage XF86Search XF86Back XF86Forward XF86Mail XF86Explorer"
{
  printf '<?xml version="1.0"?>\n<labwc_config>\n  <keyboard>\n'
  for key in $keys; do
    printf '    <keybind key="%s"><action name="Execute" command="true"/></keybind>\n' "$key"
  done
  printf '  </keyboard>\n'
  cat <<'EOF'
  <mouse>
    <context name="Root">
      <mousebind button="Right" action="Press"><action name="None"/></mousebind>
    </context>
  </mouse>
</labwc_config>
EOF
} >/etc/hello-bheta/labwc/rc.xml
echo '/usr/local/bin/hello-bheta-kiosk &' >/etc/hello-bheta/labwc/autostart

cat >/usr/local/bin/hello-bheta-session <<'EOF'
#!/bin/sh
# The same preparation as the Pi desktop's own start script, with our settings only.
. /usr/bin/setup_env
if raspi-config nonint is_pi; then
  export WLR_DRM_FORCE_LIBLIFTOFF=1
  raspi-config nonint gpu_has_mmu || export WLR_RENDERER=pixman
fi
exec /usr/bin/labwc -C /etc/hello-bheta/labwc
EOF
chmod 755 /usr/local/bin/hello-bheta-session

cat >/usr/share/wayland-sessions/hello-bheta.desktop <<'EOF'
[Desktop Entry]
Type=Application
Name=Hello Bheta kiosk
Exec=/usr/local/bin/hello-bheta-session
EOF

echo "6/6 Start the kiosk after switching on"
use_session hello-bheta

echo
echo "Done. Restart with: sudo reboot"

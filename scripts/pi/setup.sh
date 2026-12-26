#!/usr/bin/env bash
# Makes a Pi start straight into the locked kiosk. Safe to run again.
# First copy the files with deploy.sh, then on the Pi:
#
#   sudo bash ~/hello-bheta/bin/setup.sh             set up, then restart the Pi
#   sudo bash ~/hello-bheta/bin/setup.sh --desktop   go back to the normal desktop
#   sudo bash ~/hello-bheta/bin/setup.sh --readonly  survive power cuts: system changes are forgotten
#   sudo bash ~/hello-bheta/bin/setup.sh --writable  undo that, before updating. Restart after each.
#
# --readonly needs a third partition labelled "kioskdata" on the card: it keeps the pairing.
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

data=/var/lib/hello-bheta
boot=/boot/firmware
overlay="overlayroot=tmpfs:recurse=0" # recurse=0: the data partition stays writable
locked() { grep -q "overlayroot=tmpfs" /proc/cmdline; }

if [ "${1:-}" = "--writable" ]; then
  mount -o remount,rw "$boot"
  sed -i "s/$overlay //" "$boot/cmdline.txt"
  # Under the overlay the real system is here; without it, it is just /etc.
  real=""
  if locked; then real=/media/root-ro; mount -o remount,rw "$real"; fi
  sed -i "\#[[:space:]]${boot}[[:space:]]#s/defaults,ro/defaults/" "$real/etc/fstab"
  sync
  if [ -n "$real" ]; then mount -o remount,ro "$real" || true; fi
  echo "Done. Restart with: sudo reboot   (read-only is then off)"
  exit 0
fi
if locked; then
  echo "This Pi is read-only, so changes would be lost. First: sudo bash $0 --writable, then restart." >&2
  exit 1
fi

if [ "${1:-}" = "--readonly" ]; then
  mountpoint -q "$data" && [ -d "$data/chromium-profile" ] ||
    { echo "The pairing is not on the data partition yet. Run setup.sh and restart first." >&2; exit 1; }
  apt-get install -y overlayroot
  # Spare memory stays in RAM: a swap file cannot live on a read-only system.
  mkdir -p /etc/rpi/swap.conf.d
  printf '[Main]\nMechanism=zram\n' >/etc/rpi/swap.conf.d/hello-bheta.conf
  # Nightly updates would only fill the memory and then be forgotten.
  systemctl mask apt-daily.timer apt-daily-upgrade.timer man-db.timer
  sed -i "\#[[:space:]]${boot}[[:space:]]#s/defaults\([[:space:]]\)/defaults,ro\1/" /etc/fstab
  grep -q "overlayroot=" "$boot/cmdline.txt" || sed -i "1s/^/$overlay /" "$boot/cmdline.txt"
  sync
  echo "Done. Restart with: sudo reboot"
  exit 0
fi

if [ "${1:-}" = "--desktop" ]; then
  use_session rpd-labwc
  echo "Done. Restart the Pi to get the normal desktop."
  exit 0
fi
[ -f "$home/hello-bheta/app/index.html" ] || { echo "No kiosk files. Run deploy.sh on the laptop first." >&2; exit 1; }

echo "1/6 Programs"
apt-get install -y chromium python3-serial python3-websockets curl

# The pairing lives on its own partition, so it can stay writable when the rest is read-only.
if blkid -L kioskdata >/dev/null; then
  mkdir -p "$data"
  grep -q "^LABEL=kioskdata " /etc/fstab ||
    echo "LABEL=kioskdata $data ext4 defaults,noatime,data=journal,nofail 0 2" >>/etc/fstab
  mountpoint -q "$data" || mount "$data"
  chown "$user:" "$data"
  old="$home/hello-bheta/chromium-profile"
  if [ -d "$old" ] && [ ! -d "$data/chromium-profile" ]; then
    echo "Moving the pairing to the data partition"
    pkill -f /usr/local/bin/hello-bheta-kiosk || true
    pkill -u "$user" chromium || true
    sleep 5
    rm -rf "$data/moving"
    cp -a "$old" "$data/moving"
    sync
    mv "$data/moving" "$data/chromium-profile"
    sync
    mv "$old" "$old.old"
  fi
fi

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
# On a split card the pairing is on the data partition.
if mountpoint -q /var/lib/hello-bheta; then profile=/var/lib/hello-bheta/chromium-profile; fi
# 1920x1080 is enough for the kiosk and lighter than 4K. Not 1280x720: with that signal on the HDMI
# cable, the Pi's 5 GHz Wi-Fi stalled for seconds and calls lagged (measured on channel 40).
wlr-randr --output HDMI-A-1 --mode 1920x1080 >/dev/null 2>&1
until curl -fs -o /dev/null http://localhost:8080/; do sleep 1; done

# A crashed page (for example when the memory is full) leaves the browser open but dead. A living
# page is always linked to the front panel bridge: no link for 40 seconds = restart the browser.
(
  misses=0
  while sleep 10; do
    if [ -n "$(ss -Hltn 'sport = :8765')" ] && [ -z "$(ss -Htn state established 'sport = :8765')" ]; then
      misses=$((misses + 1))
    else
      misses=0
    fi
    if [ "$misses" -ge 4 ]; then
      pkill -o chromium
      misses=0
    fi
  done
) &

while true; do
  # After a power cut: forget the old lock and do not offer to "restore pages".
  rm -f "$profile"/Singleton*
  sed -i 's/"exit_type":"[^"]*"/"exit_type":"Normal"/' "$profile/Default/Preferences" 2>/dev/null
  chromium --kiosk --user-data-dir="$profile" --ozone-platform=wayland \
    --password-store=basic --disk-cache-dir=/tmp/hb-cache --no-first-run --noerrdialogs --disable-infobars \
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

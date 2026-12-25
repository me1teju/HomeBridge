# Student kiosk on a Raspberry Pi

**Nothing here has been tried on a Raspberry Pi.** Part 1 uses the student web app as it is. Part 2 (two screens) is a design: it is not built yet.

# Part 1: one screen

## What you need

| Item | Note |
|---|---|
| Raspberry Pi 5 (8 GB suggested), a fan or case with cooling, microSD 32 GB+ | A Pi 4 is likely too slow for video calls |
| Official 27 W power supply | With a weaker one the [USB ports get much less power](https://pip-assets.raspberrypi.com/categories/685-app-notes-guides-whitepapers/documents/RP-009856-WP-1-USB%20Power%20delivery%20on%20Raspberry%20Pi%205.pdf) |
| Touchscreen, USB webcam, USB handset or headset | |
| USB card reader that types like a keyboard | It must type the card number in **hex**, then Enter |
| Network cable if possible | Steadier than Wi-Fi |

## Set it up

1. With **Raspberry Pi Imager**, install **Raspberry Pi OS (64-bit) with desktop**. Set a user name, password and Wi-Fi there.
2. Start the Pi and check the model and updates:

```bash
cat /proc/device-tree/model
```

```bash
sudo apt update && sudo apt full-upgrade -y
```

3. Turn on desktop auto login: `sudo raspi-config` → System Options → Auto Login.
4. Test the card reader: open a text editor and tap a card. You should see 8 or 14 characters (0-9, A-F) and a new line. It must match the card number the Campus app shows for that card.

## Test it against your laptop first

On the laptop, start the test server ([TESTING.md](TESTING.md)). It prints an address like `http://192.168.29.239:5175`. On the Pi (use your address both times):

```bash
chromium --user-data-dir=$HOME/hb-test --unsafely-treat-insecure-origin-as-secure=http://192.168.29.239:5175 http://192.168.29.239:5175
```

The long option is for testing only: browsers normally block the camera on plain `http`. On older Raspberry Pi OS the command is `chromium-browser`.

- Pairing code: `node scripts/dev-test/run.mjs code` on the laptop.
- To test a real card, on the laptop: `node scripts/dev-test/run.mjs card <number the reader typed>`.
- Make a 10 minute video call. Watch for stutter, and check heat on the Pi with `vcgencmd measure_temp`.

## Run it for real

This needs the server and web app online ([PRODUCTION.md](PRODUCTION.md)), for example `https://kiosk.hellobheta.com`.

1. Allow the camera and microphone for that address:

```bash
sudo mkdir -p /etc/chromium/policies/managed
```

```bash
echo '{"VideoCaptureAllowedUrls":["https://kiosk.hellobheta.com"],"AudioCaptureAllowedUrls":["https://kiosk.hellobheta.com"]}' | sudo tee /etc/chromium/policies/managed/hellobheta.json
```

2. Start it with the desktop. Add this line to `~/.config/labwc/autostart` (see Raspberry Pi's [kiosk tutorial](https://www.raspberrypi.com/tutorials/how-to-use-a-raspberry-pi-in-kiosk-mode/)):

```bash
chromium --kiosk --autoplay-policy=no-user-gesture-required --noerrdialogs --disable-session-crashed-bubble https://kiosk.hellobheta.com &
```

3. Restart, pair the kiosk (Super app → Kiosks → Make pairing code).

Don't use `--incognito`: the kiosk would forget its pairing. A web page can't lock the Pi, so keep the keyboard away from students.

# Part 2: two screens on one Pi (design, not built)

## Goal

Two students at two booths, each with their own screen, camera, handset and card reader, calling at the same time from one Pi.

```mermaid
flowchart LR
    r1["Card reader A"] --> h["Booth helper<br/>(new program on the Pi)"]
    r2["Card reader B"] --> h
    h --> a["Screen A<br/>own browser, camera, handset"]
    h --> b["Screen B<br/>own browser, camera, handset"]
    a --> s["Hello Bheta server"]
    b --> s
```

Each screen is its own kiosk in the Super app, so the server does not change.

Not goals: more than two booths per Pi, and typing by students (login is **card only**).

## Ways considered

| Way | Verdict |
|---|---|
| **A: a helper program** reads both card readers and sends each to its own window | **Chosen.** Works with keyboard-type readers |
| B: serial-port card readers read by the browser | Needs other readers and new card code |
| Two separate logins on one Pi (Linux multiseat) | Likely not possible: both screen ports share one graphics chip |

## What gets built

1. **Booth helper** on the Pi: takes each card reader for itself (so it types nowhere else), starts one browser per screen with its own profile, sends each card number to its own window, and restarts a window that closes. It knows each reader by the USB socket it is plugged into. How it sends the number (Chrome's control connection) is the first thing to prove.
2. **Web app:** an operator choice of camera, microphone and handset for that screen, used for the ringing tone too; no "Speaker" button; a lighter video setting (480p, one copy).
3. **Set-up steps** for placing each window and touchscreen on its screen.

## Extra hardware

- Two touchscreens (a desktop has only one mouse pointer)
- Two **different** webcam models and two different handsets, so they can't swap after a restart
- Two card readers, a **powered** USB hub (8 USB devices, the Pi has 4 sockets)
- A divider between the booths: microphones hear the neighbour

## Test this before buying the second set

The biggest risk is that the Pi is too slow: it has [no hardware to compress video](https://github.com/arm/open-perception-kit/pull/204). With one webcam: open two browser windows at [meet.livekit.io](https://meet.livekit.io), start a meeting in each, join each from a phone with the phone muted, and run 10 minutes. Stutter or a temperature above 80 °C means one Pi per booth. (It is a public demo: no real students.)

## Open questions

- Which Pi you have, and whether you already own card readers.
- One Pi failing stops both booths. Is that acceptable?

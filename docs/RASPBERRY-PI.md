# Student kiosk on a Raspberry Pi

One script, [`scripts/raspberry-pi/setup-kiosk.sh`](../scripts/raspberry-pi/setup-kiosk.sh), sets up everything on the Pi.

**Tried so far** (2026-12-26, Raspberry Pi 5, Raspberry Pi OS 64-bit based on Debian 13): the script ran to the end, the Pi restarted into the student page and paired, and `--uninstall` gave the desktop back. **Not tried:** a call while in this full-screen mode, the card reader, a touch screen and the nightly restart.

For testing against your laptop without locking the Pi down, use [`student-web-on-pi.sh`](../scripts/raspberry-pi/student-web-on-pi.sh) instead ([TESTING.md](TESTING.md#raspberry-pi-as-the-student-screen)). A video call from a Pi set up that way to an Android phone connected.

```mermaid
flowchart LR
    subgraph pi["Raspberry Pi (at the booth, can be touched by students)"]
      card["RFID card reader<br/>(types like a keyboard)"] --> page["Chromium, full screen"]
      touch["Touch screen"] --> page
      av["Camera + handset"] --> page
    end
    page -->|"HTTPS: sign in, contacts, start call"| api["Hello Bheta server"]
    page <-->|"encrypted audio and video"| lk["LiveKit"]
    api -->|"ring"| parent["Parent's phone"]
    parent <-->|"audio and video"| lk
```

## 1. What you need

| Item | Note |
|---|---|
| Raspberry Pi 5 (8 GB suggested) with a fan or cooled case | A Pi 4 is likely too slow for video calls |
| Official 27 W power supply | With a weaker one the [USB ports get much less power](https://pip-assets.raspberrypi.com/categories/685-app-notes-guides-whitepapers/documents/RP-009856-WP-1-USB%20Power%20delivery%20on%20Raspberry%20Pi%205.pdf) |
| microSD card, 32 GB or more | |
| Touch screen, USB webcam, USB handset or headset | A name with "handset" or "headset" lets the call screen find it |
| RFID card reader, USB, "keyboard" type | It must type the card number in **hex**, then Enter. Many are sold set to decimal |
| Network cable if possible | Steadier than Wi-Fi |

The page must be online over `https` first ([PRODUCTION.md](PRODUCTION.md)). To try a Pi before that, see [Try it against a laptop](#try-the-full-screen-mode-against-a-laptop).

## 2. Put the system on the card

In **Raspberry Pi Imager**: choose **Raspberry Pi 5** → **Raspberry Pi OS (64-bit)** (with desktop) → your card. In the settings it offers, set:

- a user name (for example `pi`) and a **long password**,
- the Wi-Fi name and password, if there is no cable,
- **SSH: on**, preferably with your public key only.

Start the Pi, then update it:

```bash
sudo apt update && sudo apt full-upgrade -y
```

## 3. Get the script

On the Pi:

```bash
git clone --depth 1 https://github.com/me1teju/HomeBridge.git ~/hello-bheta
```

(Until the pull request is merged, add `--branch jinx`.)

## 4. Run it

In the Super app: **Kiosks → Add** (choose the campus), set an **unlock PIN**, set **Student login** to *ID or card*, then **Make pairing code**. The code lasts 10 minutes. Then on the Pi:

```bash
cd ~/hello-bheta/scripts/raspberry-pi && sudo ./setup-kiosk.sh --url https://kiosk.hellobheta.com --pair-code 12345678
```

```bash
sudo reboot
```

The Pi starts straight into the student page, already registered. Nobody types a code on the screen. Without `--pair-code`, or if the code expired, the page asks for one.

### What the script changes

| Change | Why |
|---|---|
| Installs Chromium | the only program students see |
| `/etc/chromium/policies/managed/hello-bheta.json` | camera, microphone and sound allowed **for your address only**; developer tools and password saving off |
| `/usr/local/bin/hello-bheta-kiosk` | waits for the network, opens the page full screen, reopens it if it closes |
| `~/.config/labwc/autostart` | starts that at login (your other lines are kept) |
| Desktop auto login, screen blanking off | the kiosk comes back by itself after a power cut |
| Automatic security updates | |
| Restart every night at 03:30 | clears a stuck camera or browser (`--no-reboot-timer` to skip) |
| Firewall: incoming closed except SSH | calls go out from the Pi, so they still work (`--no-firewall` to skip) |

Run it again at any time to change the address. `sudo ./setup-kiosk.sh --uninstall` gives back a normal desktop.

## 5. Check it

```bash
sudo ~/hello-bheta/scripts/raspberry-pi/setup-kiosk.sh --check
```

Then, on the Pi itself:

1. **Card reader:** in any text box, tap a card. It should type 8 or 14 characters (0-9, A-F) and press Enter, matching the number the Campus app shows for that card.
2. **Sound:** before students use it, pick the handset as the default output and input with the volume and microphone icons on the desktop (or `wpctl status`, then `wpctl set-default <number>`).
3. **Touch screen:** if touches land in the wrong place or the screen is sideways, set it in Control Centre → Screens.
4. **Camera permission:** make one call. The browser must not ask a question. If it does, open `chrome://policy` in Chromium: the three addresses should be listed.
5. **A 10 minute video call.** Watch for stutter and check heat with `vcgencmd measure_temp` (above 80 °C needs better cooling).

## Get the normal desktop back

The page fills the screen and reopens itself if closed. With a keyboard on the Pi press `Ctrl+Alt+T`, or log in from another computer with SSH, then:

```bash
sudo ~/hello-bheta/scripts/raspberry-pi/setup-kiosk.sh --uninstall
```

```bash
sudo reboot
```

This keeps automatic updates, auto login and the firewall.

## Wi-Fi on the Pi

On the first Pi, the link to a **phone hotspot** was unreliable: for minutes at a time most or all packets were lost, although the signal was strong and the power supply was fine. Turning Wi-Fi power saving off did not fix it on its own; switching the Pi's Wi-Fi off and on brought it back. The cause was not found.

- Prefer a normal router, or a network cable.
- Check from another computer: `ping <Pi address>` should lose nothing.
- To try without power saving (until the next restart): `sudo iw dev wlan0 set power_save off`
- Delete saved networks you don't use, so the Pi can't join the wrong one.
- If `<name>.local` stops resolving, use the Pi's address.

## Keep it safe

- Keep the keyboard and USB sockets away from students. A web page cannot lock the Pi: with a keyboard, `Alt+F4` closes the browser.
- Use SSH keys; turn password login off once your key works.
- A kiosk holds no passwords or server keys, only its own sign-in. **If a Pi is lost or stolen:** Super app → Kiosks → that kiosk → switch off. That logs its student out at once.
- Operator screen on the page: tap "Hello Bheta" five times, then the unlock PIN.

## Try the full-screen mode against a laptop

Start the test server on the laptop ([TESTING.md](TESTING.md)); it prints an address. Then on the Pi:

```bash
sudo ./setup-kiosk.sh --url http://192.168.1.20:5175 --allow-http --pair-code 12345678 --no-reboot-timer
```

`--allow-http` is for testing only: browsers block the camera on plain `http`, and it lifts that for your one address. Get a code with `node scripts/dev-test/run.mjs code`. Run `--uninstall` afterwards.

## If something is wrong

| Problem | Do |
|---|---|
| Stays on a blank desktop | `--check`; the page must be reachable: `curl -I <address>` |
| "Set up this kiosk" appears | The code expired. Make a new one and type it on the screen |
| "Could not use the microphone" | The address must be `https`; check `chrome://policy`; check the handset is plugged in |
| Card types nothing or wrong digits | Set the reader to hex output (its manual), test in a text box |
| Screen goes black after 10 minutes | Run the script again |

# Later: two screens on one Pi (design, not built)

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

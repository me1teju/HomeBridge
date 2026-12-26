# Raspberry Pi kiosk: progress

Branch: `feature/pi-kiosk` (from `main`).

## Done (2026-12-26)
- Cloned `HomeBridge` and `hello-bheta-hardware-box` to `%USERPROFILE%\hello-bheta\` (outside OneDrive).
- Set `core.autocrlf false` and `core.eol lf` (see `docs/pitfalls.md`).
- `apps/kiosk`: `npm ci`, typecheck and web export pass; local `.env` created.

## Decisions
- 2026-12-26: the Pi kiosk uses the current system (`apps/kiosk` + Supabase), not `jinx`.

## Next
- Step 0.2 DONE (2026-12-26): test kiosk in Chrome, student login, video call to the Parent app, sound and picture both ways.
- Step 0.3 DONE: 4 buttons + service button; hide "add a person" on the Pi; original handset for now (mic type to check with multimeter); service screen as suggested; DC UPS yes, buy later; network cable where possible; has Active Cooler and micro-HDMI cable; use spare parts.
- Step 0.4 DONE: `docs/pi-panel-protocol.md`.
- Step 0.5 DONE (2026-12-26): all Wokwi checks matched. Files in `hello-bheta-hardware-box/front-panel-pi/` (branch `feature/pi-kiosk`). Note: the free Wokwi licence is 30-day and says commercial use needs a paid one.
- Step 0.6 DONE (2026-12-26): all laptop checks passed with the fake panel, incl. blocked card on swap. Files: `scripts/pi/` (bridge, fake panel, test) and kiosk web "Pi mode".
- Step 0.7 DONE (2026-12-26): all laptop checks passed. To repeat: `scripts/pi/build-web.sh`, then `serve.py`, `panel_bridge.py --port socket://127.0.0.1:8766`, `fake_panel.py`, Chrome kiosk with its own profile on http://localhost:8080.
- Step 0.8 DONE (2026-12-26): Wi-Fi off mid-call, Chrome killed mid-call, and kiosk unpaired then re-paired by buttons all passed.
- Phase 0C (2026-12-26): typecheck, Android export, ESP32 build, shellcheck, bridge tests pass; independent review done and its findings fixed. Retest of the fixes (laptop + Wokwi) PASSED. READY FOR HARDWARE; wait for the owner to say "go" (Phase 1).
- Before merging or any phone update: test a phone kiosk (`docs/phone-test-checklist.md`), because shared screens changed.
- Not built yet: choosing camera/mic by name (5.3), `setup.sh`, `deploy.sh` (must keep old `_expo` files, web async routes).
- Still to do: choose the USB sound card and camera by name (step 5.3).
- Found: the existing app also idle-logs-out card logins; skipped only while a front panel is connected.

## A new laptop needs
- Git, Node, GitHub sign-in (`gh`).
- Both repos cloned, then the two `git config` settings above.
- `apps/kiosk/.env` (copy by pen drive), then `npm ci` in `apps/kiosk`.
- Run: `npx expo start --web` in `apps/kiosk`.
- Python 3 with `pip install pyserial websockets`; `shellcheck` (scoop); the Wokwi add-on and its licence.
- ESP32 (first laptop): `arduino-cli` with `esp32:esp32` 4.0.0 and MFRC522 1.4.12 is installed. Its settings use drive `X:`; after a restart run `subst X: "%USERPROFILE%"`.

## Phase 1 (started 2026-12-26)
- Imager 2.1.0 installed; SSH key `~/.ssh/id_ed25519` on the first laptop (no passphrase).
- OS: Raspberry Pi OS (64-bit) with desktop (Trixie), as in the official kiosk tutorial (labwc).
- Step 1.1 DONE: SD card written (hostname `hb-kiosk-01`, SSH by key). The user name on this card is NOT the planned `hbkiosk`: run `whoami` on the Pi and use that in SSH and `deploy.sh` commands.
- Step 1.2/1.3 DONE (2026-12-26): first boot OK; key login from the laptop works, password login refused; 4 GB RAM; 52.7°C; `throttled=0x0`; currently on Wi-Fi (cable preferred later).
- Phase 2 (2026-12-26): installed `python3-websockets` and `chromium` (not on the card by default); copied the build with `deploy.sh`; front panel plugged into the Pi (step 4.3, `/dev/ttyUSB0`); paired; video call with C270 webcam/mic passed, both sides saw and heard each other; buttons worked (during a call only BACK acts, by design).
- Phase 3.1 (2026-12-26): `sudo bash ~/hello-bheta/bin/setup.sh` on the Pi gives auto-start in a bare kiosk session; after reboot it came up by itself, still paired. `--desktop` undoes it.
- Phase 3.5 (2026-12-26): first try failed (Ctrl+N / Ctrl+T stayed open); shortcuts are now blocked in `setup.sh` and the retest passed. Pointer hidden. The 5-tap operator entrance is off in the Pi build (service button only).
- Phase 3.2 (2026-12-26): card split from a USB stick (system 40 GB, `kioskdata` the rest; pairing lives there). `setup.sh --readonly` makes the system forget changes at restart, `--writable` undoes it. To update a Pi: `--writable`, restart, `deploy.sh`, `--readonly`, restart. Nightly system updates are therefore OFF: decide on a way to do security updates before real use.
- Phase 3.3 power cuts: 15 of 20 done, paired every time, no card errors. Left: 2 mid-call, 3 together with the router, then one normal call. A call whose Pi loses power ends on the parent's phone after 20-30 s (LiveKit notices, then the server's 15 s grace).
- Known, not fixed: if the Pi dies while ringing and the parent answers, one minute is charged (needs a server change; ask the owner).
- Call screen on the Pi (2026-12-26, owner's request): sends a tall 3:4 picture (540x720, cut from the middle of the webcam's) and the bigger preview shows exactly that; buttons Swap view, Mute, End, Camera, Add person with UP/DOWN/OK; BACK still ends the call. "Add a person" is back (this replaces the earlier decision to hide it). Tested on the laptop with a local LiveKit and a pretend server, and the crop on the real C270. Real calls passed (owner) and it is saved on the Pi.
- Conference on the Pi (2026-12-26, owner's request): everyone in one grid, the student included, between the top bar and the buttons; small preview made smaller. Pi (browser) only: phone kiosk and Parent app unchanged, ask the owner.
- Measured on the Pi 5 (4 GB, open air) in real video calls: 1st check 895 MB / 14-19% CPU / 58 C; 2 parents 905 MB / 18-21% / 60 C; 3 parents 935 MB / 22-32% / 62-63 C, 2.6-4.6 Mbps down, 0.9 up. Never throttled.
- Two kiosks from one Pi (owner's goal, 2026-12-26), LOAD TEST only, nothing built: two invisible 1920x1080 screens, pretend cameras, 3 pretend parents each, test call server on the Pi (about 5% CPU), open air. One pretend kiosk used 29-36% CPU, close to the real call. 2 GB was imitated by holding about 2 GB of the 4 GB.
  - Today's picture sizes: FAIL at 4 GB and at 2 GB. CPU 93-98% (limit 80%), 72-74 C and rising after a minute. Not a RAM problem: 4 GB had about 2,400 MB free, 2 GB about 520. CPU stayed at 2.4 GHz, not throttled; probably shared memory speed (not proven).
  - Lighter (screen 1280x720, parents 360x640, kiosk sends 360x480 at 20 fps), 2 GB, 10 min: CPU 55-63% (one 72%), 63-69 C, no program killed, lowest free 375 MB, but swap was full from minute 2 (partly caused by the imitation).
  - NOT a clean pass: the picture sent by kiosk A fell to 180x240 at about 5 fps for some 40 s, and both kiosks dipped for about 15 s once. Cause not known (test Wi-Fi and laptop, or the Pi). Repeat with a network cable.
  - 2 parents + student per kiosk, two kiosks, 2 GB imitation, 90 s each: today's sizes 75-81% CPU / 71 C (borderline); screen 1280x720 only 65-75% / 68 C; lighter pictures too 47-53% / 64-67 C, picture steady, at least 624 MB free. Owner (2026-12-26): the softer picture is good enough. Owner chose at most 2 parents per call on the Pi, with the lighter pictures.
  - Built (Pi build only; the server still allows 3, phone kiosks unchanged): `MAX_FAMILY_IN_CALL` 2 in `call.tsx`; the kiosk sent 360x480 at 20 fps and asked for 360x640 (`setVideoDimensions` in `CallMedia.tsx`; taken out again, see DECIDED below); the TV stays at 1920x1080 (see the laggy call below), so the two-kiosk load test must be repeated with that. Laptop call tests pass at 1920x1080. On a 600x1024 screen LiveKit picks an even smaller picture (180x320) in a conference: look at this again if a small screen is chosen. Tried on the Pi's TV (home screen); real call and saving on the Pi still to do.
  - Still to do: 10 minutes with 2 parents each, one hour in the closed box, real cameras, sound boards and screens.
- Laggy call (2026-12-26), cause FOUND: setting the TV to 1280x720 disturbs the Pi's own Wi-Fi (5 GHz, channel 40), probably radio noise from the HDMI signal. Switching only the TV size back and forth, no call running: 1920x1080 always 5-20 ms to the router (4 of 4), 1280x720 always 1.5-3.9 s at worst (3 of 3). So the TV stays at 1920x1080. Wi-Fi power saving was not shown to matter (earlier calls were smooth with it on). Real kiosks: use a network cable.
- Second laggy call (2026-12-26, sound only; lighter pictures, TV at 1920x1080): cause NOT proven. For the 25 s measured in the call: no loss, replies under 25 ms, CPU 15%. The webcam mic loses no sound in either camera mode (tested without a call). But the internet line drops data in short bursts: Pi and laptop lose replies in the same seconds (about 2% over 75 s, 7.5% in one 20 s spell) while the router itself answers. The Pi is back on the normal version, build 20261226-143921. Compare the two versions again once the line is clean.
- DECIDED (owner, 2026-12-26): keep the original picture quality (kiosk sends 540x720 at 24 fps, TV 1920x1080). The lighter pictures are out of the code again; decide on them near the end, with the real displays, together with the two-kiosk load test. The limit of 2 parents per call on the Pi stays (built, not yet saved on the Pi).
- Watcher in `setup.sh` (kiosk script): a crashed page left the browser open but dead; now the browser restarts after about 40 s without a link to the panel bridge.
- Still open: Pi password is to be changed; screen resolution; phone kiosk test.
- `scripts/pi/deploy.sh` works on the real Pi (2026-12-26).
- Handset (measured earlier, orange box; see the audio box hardware checklist M2/M3): mic green+yellow 126-130 ohm, DYNAMIC (likely too quiet on the USB sound card: test in 5.2); earpiece red+black 130 ohm.

## Phase 4 (front panel, done on the laptop while the Pi is busy)
- Step 4.1 DONE (2026-12-26): tested firmware flashed to the spare ESP32-S3 (COM7, CH340, 8 MB PSRAM), nothing wired; state line every 3 s; the bridge found it by itself.
- Next: 4.2 wiring (buttons, then RC522).
- Board: Edgehax S3-PRO (EDX-S3P-V3), ESP32-S3-WROOM-1 N16R8, port "UART". All table pins are printed on the left side (USB down): 3V3,3V3,RST,4,5,6,7,15,16,17,18,8,3,46,9,10,11,12,13,14,5V,G.
- Buttons: metal momentary with 2 screw terminals.
- Step 4.2 buttons DONE (2026-12-26): UP 4, DOWN 5, OK 6, BACK 7, SERVICE 15, other leg of each to a breadboard ground rail joined to G. All five arrive through the real bridge.
- Watch: UP, then later BACK, stopped arriving for a while and came back after handling the wires. Probably a loose jumper or screw; re-check all joints before the panel goes in its case.
- Step 4.2 RC522 DONE (2026-12-26): wired with its ready-made 8-wire plug; card read through the real bridge and held steady for 39 s, one card_in and one card_out.
- RC522 cable colours are misleading: black = 3.3V, brown = RST (9), red = GND, orange = IRQ (unused), yellow = MISO (13), green = MOSI (11), blue = SCK (12), purple = SDA (10).
- Next: end-to-end test with the real panel, then 4.3 (ESP32 to Pi) after the Pi's first boot (1.2/1.3).

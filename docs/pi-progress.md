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

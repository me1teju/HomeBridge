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
- Step 1.1 DONE: SD card written (hostname `hb-kiosk-01`, user `hbkiosk`, SSH by key).
- Step 1.2 (in progress): cooler fitted, card, screen (HDMI 0) and keyboard connected. Next: power on.
- `scripts/pi/deploy.sh` written and tried against a stand-in (not yet on a Pi).

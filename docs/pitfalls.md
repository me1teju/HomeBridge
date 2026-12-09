# Pitfalls seen on this PC

Things that went wrong before and how to avoid them (moved out of CLAUDE.md on 2026-12-06; add new ones here). The three most important are also in CLAUDE.md.

- **Windows / shells**
  - PowerShell's `Set-Content -Encoding utf8` writes a BOM, which breaks Edge Function `deno.json` files (write them from Bash).
  - `adb` (Platform-Tools) is unzipped at `C:\platform-tools`. In Git Bash set `MSYS_NO_PATHCONV=1` for adb commands with phone paths (`/sdcard/...` gets rewritten otherwise).
- **Git**
  - Python on Windows writes Windows line endings (CRLF) when it saves a text file with `open(p, "w")`: pass `newline="
"` (or fix afterwards with `sed -i "s/$//" <file>`), and check with `git diff --stat` that only the intended lines changed (2026-12-09: four parent files came out fully rewritten).
  - This repo must keep `core.autocrlf false` + `core.eol lf` (set in `.git/config`, 2026-11-23). Git for Windows defaults to `autocrlf=true`, which checks files out with Windows line endings: that changes the EAS fingerprint (e.g. `modules/kiosk-lock`), so updates silently stop reaching installed phones. After a fresh clone, set both and re-checkout before any `eas update`.
  - No global git identity is set: **every** git command that creates a commit needs `git -c user.name=… -c user.email=…` (also `merge` and `stash`, not only `commit`).
  - The root `.gitignore` ignores the generated folders `/apps/*/android/` and `/apps/*/ios/`, plus the gradle output of our own modules (`/apps/*/modules/*/android/build/`, which once slipped into a commit after a local compile check), but never the module source itself. A plain `android/` rule once hid `modules/kiosk-lock/android` from git and EAS, so the build had no lockdown code ("Unknown admin").
- **Supabase**
  - The CLI needs `--yes` for anything that changes the hosted project.
  - Every `UPDATE` / `DELETE` inside a function the apps call needs a `WHERE`, even on a one-row table: calls from the apps (PostgREST) refuse it with "UPDATE requires a WHERE clause", but the SQL tests (`supabase db query`) don't, so a test can pass while the app fails (found 2026-12-07, `super_set_recharge_limits`).
  - `supabase migration new <name>` waits for input from the keyboard in agent shells (it copies stdin into the file); give it `</dev/null` or write the file yourself.
  - The root `.env` `SUPABASE_SECRET_KEY` is blank, so throwaway test accounts are made with SQL (`auth.users` with `extensions.crypt(pw, extensions.gen_salt('bf'))` and empty-string token columns, `auth.identities`, `parents` with a phone like `+9100000xxxxx`, which can't be a real mobile).
  - Node test scripts that import `@supabase/supabase-js` must sit inside an app folder (the root has no `node_modules`).
- **Expo (Metro, types, native code)**
  - A running Metro server doesn't see packages installed after it started: restart it with `--clear`.
  - A new Expo Router screen makes `tsc` fail ("not assignable to … RelativePathString") until the route types are regenerated: run `npx expo start` once (e.g. `CI=1 timeout 60 npx expo start --port 8097 --offline`).
  - `npx expo prebuild` (used only to inspect the generated manifest; delete `android/` afterwards) also rewrites the `android`/`ios` scripts in `package.json`: undo just those lines, **never** `git checkout package.json` (that throws away newly added packages too).
  - Expo autolinking only registers a module's `Package` class if the **file name** ends in `Package.kt`.
  - Expo's `ReactActivityLifecycleListener.onPause` runs **before** React Native's own pause, and while the activity is paused React Native stops drawing screen changes and pauses JS timers. Picture-in-picture counts as paused, so `call-ring` posts `reactHost.onHostResume(activity)` after the pause (`keepDrawingInPip`).
- **EAS builds and updates**
  - Builds cost money (Starter plan since 2026-12-04: $45 build credit a month, about $1 per Android build; was the free plan with 15 builds a month) and can wait in a queue, so batch native changes into one build.
  - `eas build:view <id> --json` refuses `--non-interactive`; `eas account:usage` needs the account name (`npx eas-cli account:usage teju_mamidi --non-interactive`); `eas build ... --no-wait` starts a build and returns at once.
  - Release-style builds can't load code from the laptop, so test JS fixes on a phone with the **development** build. But a development build rings ~45 s late when the app is closed (it downloads its code first), so test closed-app ringing on a `preview` build.
  - An EAS Update reaches a phone only after the app is opened, closed fully and opened again; if the phone's screen is off, it may not load.
- **Phone brands**
  - Xiaomi blocks USB installs and taps until "Install via USB" and "USB debugging (Security settings)" are on (needs Mi account + SIM; the screen must be on during install), and taps can stay blocked even then.
  - Xiaomi also refuses `dpm set-device-owner` ("Calling identity is not authorized") without that switch, while Device Owner needs **no** accounts on the phone: so kiosks are set up by **QR code** instead (built and tested on a Xiaomi 11i, 2026-12-01; steps in `docs/kiosk-setup.md`). `adb install -r` works on the test Xiaomi when someone taps Install on the phone (2026-12-05); otherwise install through the phone's browser (`adb shell am start -a android.intent.action.VIEW -d <apk url>`).
  - Switches changed with `adb shell appops set` on Xiaomi aren't shown on Xiaomi's settings page (green ticks while off), so change them by hand.
  - OnePlus refuses `pm revoke` / `appops set` from the laptop.
  - A **locked kiosk** blocks USB debugging (`DISALLOW_DEBUGGING_FEATURES` in `kiosk-lock`); after unlocking with the PIN, USB debugging must be switched on again by hand, and the Xiaomi's "Allow" pop-up is unreliable (`adb -s <serial> reconnect` sometimes brings it back). Lock the kiosk again afterwards.

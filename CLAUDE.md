# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# HomeBridge – Video Call Kiosk

Video calling kiosks for college students. Four apps share one server (Supabase): admin (zones), super (super users), kiosk, parent.
**Public name: "Hello Bheta"** (2026-11-23): screen text, store listing and app names (e.g. parent `app.json` `name`) say Hello Bheta (phone app names: "Hello Bheta" parent, "Hello Bheta Kiosk", "Hello Bheta Campus" = admin (renamed in `apps/admin/app.json` in the NFC cards work, merged to `main` 2026-12-02, version 1.1.0 / versionCode 2; installed phones keep the old name "Hello Bheta Zone" until they get a new build), "Hello Bheta Super"). Code, folders, the repo, server names and IDs stay "HomeBridge"; don't rename them.
**"Campus", not "zone", on screen** (owner, 2026-12-01): every screen and server message says Campus / Campus ID / Campuses. Code, tables, columns, function names, screen paths (`zones/`) and these notes keep "zone"; don't rename them. New screen text says "campus".
The owner is a **complete beginner** building this with Claude Code. We test on 5–10 kiosks first and aim for about 100 later.

---

## 1. Rules for Claude (read these first)

1. **Explain every change in simple words.** No jargon without a one-line explanation. Say what changed, why, and how to check it.
2. **Make small changes, one step at a time.** Finish and test one small thing before starting the next. Don't change many files at once without saying so first.
3. **Never put secret keys in code.** All keys go in `.env` files, which git ignores. Only `.env.example` (with empty placeholder values) is committed. LiveKit secrets, the Supabase service-role key and MSG91 keys are used **only on the server** (Supabase Edge Functions), never inside an app.
4. **Tokens are only ever deducted on the server.** Apps only *display* balances. No app code may change a balance directly. Database rules (Row Level Security) must block it.
5. **Ask before installing anything big.** This covers new frameworks, SDKs, global tools and paid services. Small, obviously needed packages can be proposed in the same message as the change, but say what they are.
5a. **Ask before starting any EAS build** (Expo Starter plan since 2026-12-04: $45 of build credit a month, about $1 per Android build; check with `npx eas-cli account:usage teju_mamidi --non-interactive`) and say which profile and why: `development` (test app, loads code from the laptop) or `preview` (release-style, what parents get). Closed-app ringing and anything parents will see must be checked on a `preview` build.
5b. **Database changes only through migration files** in `supabase/migrations/` (create with `supabase migration new <name>`). Every new table must: enable Row Level Security, revoke insert/update/delete from `anon` and `authenticated`, and get read policies only. **New tables and functions start with no rights for the apps** (since 2026-12-06): add `grant select on <table> to authenticated` for a table the apps read and `grant execute on function <fn>(<args>) to authenticated` for a function the apps call, or the apps get "permission denied". All writes go through `security definer` functions with `set search_path = ''` that check the caller's role first. Apply them with `supabase db push --remote` (CLI v3 defaults to a local Docker database, which we don't use). If `supabase` isn't found in a terminal, run `$env:Path += ";$env:USERPROFILE\scoop\shims"` first.
5c. **Installed Supabase skills** (`.claude/skills/supabase`, `.claude/skills/supabase-postgres-best-practices`, added 2026-11-20 with `npx skills add supabase/agent-skills`) are general advice. **The rules in this file override them:** no local/Docker database and no trying SQL directly on the real database (changes go only through migration files + `supabase db push --remote`), and all writes stay in `security definer` functions that check the caller's role (the skill says to avoid them). Never post skill feedback to GitHub without asking the owner. The `frontend-design` skill (`.claude/skills/frontend-design`, from `anthropics/skills`) is used for its advice on plain, clear wording and for new pages outside the apps; inside the apps, screens keep the existing look (`components/ui.tsx`, `lib/theme.ts`), with no new fonts, colours or bold redesigns unless the owner asks.
6. Don't write app code for a later phase until the current phase is done, unless the owner asks for it.
7. Tick off checklist items in this file (section 5) when they are done and tested. Write new decisions in `docs/decisions.md`.

---

## 2. Tech stack (fixed, don't change without asking)

| Part | Choice |
|---|---|
| All 4 apps | **Expo (React Native) + TypeScript** |
| Database, logins, server code | **Supabase**: Postgres, Auth, Edge Functions, Row Level Security |
| Audio, video and conference calls | **LiveKit Cloud** |
| Push notifications | **Expo push notifications** |
| SMS (OTP, join links) | **MSG91** (needs DLT registration in India) |
| Kiosk lockdown | **Android Device Owner + Lock Task mode** |

### Folder layout

```
HomeBridge/
├── CLAUDE.md          ← this file
├── README.md
├── .env.example       ← list of keys needed (no real values)
├── apps/
│   ├── admin/         ← App 1: Admin app (Android APK), zone teams: Zone ID + PIN
│   ├── super/         ← App 1b: Super app (super users: email + password, everything + zones)
│   ├── kiosk/         ← App 2: Kiosk app (Android APK, locked)
│   └── parent/        ← App 3: Parent app (Play Store + App Store)
├── supabase/          ← database tables, rules, Edge Functions
└── docs/              ← notes and decisions
```

`apps/hello` is the Phase 1 test app (kept for reference, not used). `apps/admin`, `apps/super`, `apps/kiosk` and `apps/parent` are separate Expo apps (each with its own `package.json`, `node_modules` and `.env`); there is no shared package between them.

### Commands

Run app commands from inside the app folder (e.g. `apps/admin`).

| What | Command |
|---|---|
| Start the admin app (scan QR with Expo Go, or press `w` for web) | `npx expo start` |
| Typecheck | `npx tsc --noEmit` |
| Lint | not set up. **Don't run `npx expo lint` or `npm run lint`** (the apps' `package.json` `lint` script is the same command): it installs ESLint and edits `package.json` without asking |
| Add a package (picks the version matching the Expo SDK) | `npx expo install <package>` |
| New database migration | `supabase migration new <name>` (from the repo root) |
| Apply migrations to the real server | `supabase db push --remote` |
| Server test (Phase 2) | `node --env-file=.env scripts/phase2-test.mjs` (from the repo root) |
| Deploy server code (Edge Function) | `supabase functions deploy <name> --use-api --no-verify-jwt --yes` (from the repo root; no Docker needed; without `--yes` it refuses in agent mode) |
| Server secrets (LiveKit keys etc.) | `supabase secrets list` / `supabase secrets set NAME=value` (never put them in an app) |
| Run SQL against the real database | `supabase db query --remote --read-only "<sql>"` (reads) or `supabase db query --remote --yes -f <file>` (writes) |
| Check an app builds for Android without a phone | `npx expo export --platform android --output-dir <temp dir>` (catches missing imports that `tsc` misses); same with `--platform ios` for the parent app |
| Check the parent app's iPhone native code compiles (no Mac or Apple account needed) | on branch `ios`, in `apps/parent`: `npx eas-cli build -p ios --profile ios-simulator --non-interactive` (cloud Mac; uses 1 of the 15 free iOS builds a month; the result only runs in a Mac simulator, not on a real iPhone) |
| Will an EAS Update still reach installed Android phones? | in the app folder: `npx expo-updates fingerprint:generate --platform android` before and after a change; compare the **top-level** `hash` (the output also lists per-file hashes; don't grep the first one) with the installed build's (`npx eas-cli build:list --platform android --json`, `fingerprint.hash`). Any `app.json` change (even in the `ios` section), plugin or `modules/` change alters it |
| Build a phone test app (kiosk, parent) | in the app folder: `npx eas-cli build -p android --profile development --non-interactive` (cloud build, ~15–30 min; Expo account `teju_mamidi`). Rebuild only after adding a package with **native code** or changing `app.json` permissions/plugins |
| Build a release-style app (code built in, no laptop needed; what parents will get) | in `apps/parent`: `npx eas-cli build -p android --profile preview --non-interactive`. Uses the EAS "preview" environment for the public `EXPO_PUBLIC_*` values (the app's `.env` isn't uploaded). Code shrinking (R8) is off on purpose (`expo-build-properties` in `app.json`) |
| Build a standalone kiosk app (same idea, for real kiosks) | in `apps/kiosk`: `npx eas-cli build -p android --profile preview --non-interactive`. Same signing key as the test build, so it installs over it and the phone stays Device Owner (unlock → install → Lock again, `docs/kiosk-setup.md`). A new kiosk build changes the APK link in the setup QR code (see `docs/kiosk-setup.md`; the signing checksum stays the same) |
| Build the Campus (admin) and Super apps (since 2026-12-01; they still also run in Expo Go for development) | in `apps/admin` or `apps/super`: `npx eas-cli build -p android --profile preview --non-interactive` (their `eas.json` has only `preview`; Android IDs `com.hellobheta.admin` / `com.hellobheta.superadmin`) |
| Send a fix to installed apps without a new build (EAS Update, added 2026-11-18) | in the app folder: `npx eas-cli update --channel preview --platform android --environment preview --message "<what changed>"`. Only for JS/screen changes: `runtimeVersion` is a **fingerprint** of the native code, so phones whose build doesn't match simply ignore the update (a native change needs a new build). Parent, Zone and Super phones use it the next time the app opens; kiosks check every 30 min and switch when nobody is logged in and not unlocked (`apps/kiosk/src/lib/updates.native.ts`). Test builds (`development` channel) never get these |
| Run one rollback SQL test | `supabase db query --remote --yes -f scripts/tests/<name>.sql` (balance-audit, billing, conference-billing, conference-limit, conference-reinvite, insights, insights-kind-split, ios-voip, kiosk-history, kiosk-recharges, leave-grace, parent-busy, parent-no-balance, parent-on-other-call, parent-signup-contact, security-audit, security-audit-2, test-call, no-direct-balance-writes, spend-per-student, student-cards, zone-students, zones); results come back in the `TEST RESULT` error text |
| Phone on mobile data / not on the PC's Wi-Fi | plug it in by USB, `adb reverse tcp:8092 tcp:8092`, then open the dev app at `http://localhost:8092` |
| Run the phone test apps | kiosk: `npx expo start --dev-client --port 8084` in `apps/kiosk`; parent: `npx expo start --dev-client --port 8092` in `apps/parent`; admin runs in Expo Go: `npx expo start --port 8090`; super runs in Expo Go: `npx expo start --port 8091` in `apps/super`. Phones connect with "Enter URL manually" → `http://<PC Wi-Fi IP>:<port>` if the QR doesn't work |
| Test the parent app on a plugged-in phone | `adb devices -l`; install a standalone APK with `adb -s <serial> install -r <apk>`; screenshot with `adb -s <serial> exec-out screencap -p > shot.png`; tap with `adb shell input tap x y`; lock with `adb shell input keyevent 223`; see what's on screen with `adb shell dumpsys window \| grep mCurrentFocus` (`IncomingCallActivity` = our full-screen ringing). Test phones are **personal phones**: check `mCurrentFocus` is our app right before every tap/text/key (blind taps once typed into WhatsApp). Read the screen with `uiautomator dump /sdcard/ui.xml` after `rm -f /sdcard/ui.xml` (otherwise an old dump is read). OnePlus and Xiaomi installs wait for an on-screen Install tap (screen unlocked) and fail with `INSTALL_FAILED_USER_RESTRICTED` if nobody taps. Brand results and the test steps are in `docs/phone-test-checklist.md` |
| Check native Kotlin (`modules/*/android`) compiles without an EAS build | in the app folder: `npx expo prebuild -p android --no-install`, then in `android/`: `./gradlew :<module>:compileReleaseKotlin` (e.g. `:call-ring`; Android SDK `C:\Android\Sdk`, Java 17). Afterwards `./gradlew --stop`, delete `android/`, and undo only the `android`/`ios` script lines prebuild changed in `package.json` |

**Branches (2026-11-20).** iPhone-only parent app config and native code (parent `app.json` `ios` settings, `modules/call-ring/ios/`, the JS that uses it) lives on branch **`ios`**, because any parent `app.json` change alters the Android fingerprint and would cut installed Android parent phones off from EAS Updates. Server, kiosk/admin/super and Android/JS work goes on **`main`**, then `git merge main` into `ios`. Send Android `eas update` from **`main`**. `ios` merges into `main` with the next Android parent build (which needs a new build anyway). Check `git branch --show-current` before starting.

**Testing.** There is no unit-test framework. Server rules are tested with SQL scripts that run as different users inside one transaction and **always roll back**: a `do $$ … $$` block that inserts throwaway `auth.users` rows, switches user with `set local role authenticated` + `set_config('request.jwt.claims', json_build_object('sub', <uuid>, 'role','authenticated')::text, true)`, calls the functions, collects results in a text variable, and ends with `raise exception 'TEST RESULT: %', r` (the exception rolls everything back and carries the results out). Billing (`charge_due_minutes`) is tested this way by moving `calls.connected_at` back in time. `scripts/phase2-test.mjs` is the older REST-based test. Run typecheck (and the Android export for phone apps) before calling a change done.

All apps are on **Expo SDK 58** with Expo Router. Expo APIs change between versions, so check the docs for that version instead of relying on memory (see each app's `AGENTS.md`).

**Pitfalls seen on this PC:**

- **Windows / shells**
  - PowerShell's `Set-Content -Encoding utf8` writes a BOM, which breaks Edge Function `deno.json` files (write them from Bash).
  - `adb` (Platform-Tools) is unzipped at `C:\platform-tools`. In Git Bash set `MSYS_NO_PATHCONV=1` for adb commands with phone paths (`/sdcard/...` gets rewritten otherwise).
- **Git**
  - This repo must keep `core.autocrlf false` + `core.eol lf` (set in `.git/config`, 2026-11-23). Git for Windows defaults to `autocrlf=true`, which checks files out with Windows line endings: that changes the EAS fingerprint (e.g. `modules/kiosk-lock`), so updates silently stop reaching installed phones. After a fresh clone, set both and re-checkout before any `eas update`.
  - No global git identity is set: **every** git command that creates a commit needs `git -c user.name=… -c user.email=…` (also `merge` and `stash`, not only `commit`).
  - The root `.gitignore` ignores the generated folders `/apps/*/android/` and `/apps/*/ios/`, plus the gradle output of our own modules (`/apps/*/modules/*/android/build/`, which once slipped into a commit after a local compile check), but never the module source itself. A plain `android/` rule once hid `modules/kiosk-lock/android` from git and EAS, so the build had no lockdown code ("Unknown admin").
- **Supabase**
  - The CLI needs `--yes` for anything that changes the hosted project.
  - The root `.env` `SUPABASE_SECRET_KEY` is blank, so throwaway test accounts are made with SQL (`auth.users` with `extensions.crypt(pw, extensions.gen_salt('bf'))` and empty-string token columns, `auth.identities`, `parents` with a phone like `+9100000xxxxx`, which can't be a real mobile).
  - Node test scripts that import `@supabase/supabase-js` must sit inside an app folder (the root has no `node_modules`).
- **Expo (Metro, types, native code)**
  - A running Metro server doesn't see packages installed after it started: restart it with `--clear`.
  - A new Expo Router screen makes `tsc` fail ("not assignable to … RelativePathString") until the route types are regenerated: run `npx expo start` once (e.g. `CI=1 timeout 60 npx expo start --port 8097 --offline`).
  - `npx expo prebuild` (used only to inspect the generated manifest; delete `android/` afterwards) also rewrites the `android`/`ios` scripts in `package.json`: undo just those lines, **never** `git checkout package.json` (that throws away newly added packages too).
  - Expo autolinking only registers a module's `Package` class if the **file name** ends in `Package.kt`.
  - Expo's `ReactActivityLifecycleListener.onPause` runs **before** React Native's own pause, and while the activity is paused React Native stops drawing screen changes and pauses JS timers. Picture-in-picture counts as paused, so `call-ring` posts `reactHost.onHostResume(activity)` after the pause (`keepDrawingInPip`).
- **EAS builds and updates**
  - Free Expo plan: 15 Android builds a month and a slow queue (builds can wait 30+ min), so batch native changes into one build.
  - Release-style builds can't load code from the laptop, so test JS fixes on a phone with the **development** build. But a development build rings ~45 s late when the app is closed (it downloads its code first), so test closed-app ringing on a `preview` build.
  - An EAS Update reaches a phone only after the app is opened, closed fully and opened again; if the phone's screen is off, it may not load.
- **Phone brands**
  - Xiaomi blocks USB installs and taps until "Install via USB" and "USB debugging (Security settings)" are on (needs Mi account + SIM; the screen must be on during install), and taps can stay blocked even then.
  - Xiaomi also refuses `dpm set-device-owner` ("Calling identity is not authorized") without that switch, while Device Owner needs **no** accounts on the phone: so kiosks are set up by **QR code** instead (built and tested on a Xiaomi 11i, 2026-12-01; steps in `docs/kiosk-setup.md`). `adb install -r` works on the test Xiaomi when someone taps Install on the phone (2026-12-05); otherwise install through the phone's browser (`adb shell am start -a android.intent.action.VIEW -d <apk url>`).
  - Switches changed with `adb shell appops set` on Xiaomi aren't shown on Xiaomi's settings page (green ticks while off), so change them by hand.
  - OnePlus refuses `pm revoke` / `appops set` from the laptop.
  - A **locked kiosk** blocks USB debugging (`DISALLOW_DEBUGGING_FEATURES` in `kiosk-lock`); after unlocking with the PIN, USB debugging must be switched on again by hand, and the Xiaomi's "Allow" pop-up is unreliable (`adb -s <serial> reconnect` sometimes brings it back). Lock the kiosk again afterwards.

### How the code fits together

- **Two `.env` files:** the root `.env` is for scripts and server keys. Each app has its own `.env` (e.g. `apps/admin/.env`) holding only `EXPO_PUBLIC_*` values. `src/lib/supabase.ts` throws an error at start-up if they're missing.
- **Reads vs writes:** app screens **read** tables directly (`supabase.from(...).select(...)`), and Row Level Security decides which rows come back (for example, operators see only their own recharges). Every **write** is a call to a server function (`supabase.rpc('recharge_student_by_card', …)` (the old `recharge_student` is server-only since 2026-12-02: every recharge needs the card), `create_student`, `set_student_contact`, `revert_recharge`, …). These functions are defined in `supabase/migrations/*.sql` and show their error text with `raise exception '…'`; the app shows `error.message` to the user as it is, so write those messages in plain English.
- **Rules live in two places:** some limits appear in both a migration and an app screen. The server version is the real rule. If you change one, change all of its places:

  | Rule | App constant (file) | Server (migration function) |
  |---|---|---|
  | Recharge undo window: 15 min | `UNDO_MINUTES` (admin + super `components/RechargeCard.tsx`) | `revert_recharge()` |
  | Parent contacts are free (no fee since 2026-12-02; was 50 tokens). New/changed numbers are logged in `contact_changes` | contact text on admin + super `app/students/[id].tsx` | `set_student_contact()` |
  | Ringing before "missed": 45 s | `RING_SECONDS` (kiosk `app/call.tsx`) | `bill_all_calls()` |
  | Family members per call: 3 | `MAX_FAMILY_IN_CALL` (kiosk `app/call.tsx`) | `c_max_parents` in `kiosk_add_to_call()` |
  | Test call ring wait: 8 s | `WAIT_FOR_RING_MS` (parent `app/setup.tsx`, 8 s + ringing time) | `push` Edge Function, kind `test_call` |
- **Logs never change:** `recharges` rows are never updated or deleted, and an undo is a separate `recharge_reversals` row. Log tables copy in names and IDs (`student_code`, `staff_name`), so history stays correct after edits or deletions. Students are soft-deleted (`deleted_at`), so filter with `.is('deleted_at', null)`.
- **Balance audit (2026-11-20):** a trigger logs every `students.balance` change in `balance_changes` and names the server function that made it (from `PG_CONTEXT`); only `recharge_student`, `revert_recharge`, `set_student_contact`, `revert_contact_fee`, `charge_due_minutes` and `delete_student` count as approved. **A new function that changes balances must be added to `log_balance_change()` (and its log table to `balance_mismatches()`)**, or every change it makes shows up as "unexplained" in the Super app's Balance check. Tests that set a balance by hand create "unexplained" rows too, but they roll back.
- **Three kinds of login, one Supabase project:**
  - **Staff:** zones (admin app) log in with **Zone ID + 6-digit PIN** through the `zone-login` Edge Function (a hidden Supabase login per zone); super users (Super app) use email + password. Either way they count as logged in only with an active, not removed `staff` row. `is_admin()` = any active operator (zone) or super user; `is_super_user()` for super-user-only rules.
  - **Kiosk** (kiosk app): an **anonymous** Supabase login saved on the phone, linked to a `kiosks` row by pairing (`kiosks.auth_user_id`). It reads no tables; it only calls `kiosk_*` functions. The logged-in student is a row in `kiosk_sessions`, not a Supabase user.
  - **Parent** (parent app): email + password under the hood, but they log in with **phone + password** through the `parent-login` Edge Function. RLS links a parent to students through `student_contacts.phone = my_parent_phone()`.
- **Edge Functions (`supabase/functions/`, Deno, shared helpers in `_shared/livekit.ts`):** `start-call` (kiosk → LiveKit token), `answer-call` (parent → LiveKit token), `livekit-webhook` (LiveKit join/leave events drive billing; a "left" only counts after a 15-second grace, see docs/decisions.md), `close-rooms` and `push` (called by the database through `pg_net`), `parent-login`, `add-to-call` (kiosk adds a contact to a running call), `zone-login` (Zone ID + PIN → session), `create-zone` (Super app makes a zone and its hidden login), `delete-account` (parent deletes their own account after typing their password; 2026-11-20). Functions that act for an app call database functions **as the caller** (`callerClient(req)`), so the database's own checks apply; server-only work uses `adminClient()`. All are deployed with `--no-verify-jwt` and do their own checks.
- **Database → server code:** triggers and the `bill-calls` `pg_cron` job (every 5 s) call Edge Functions with `net.http_post`. Those calls send a shared secret (`headers := public.internal_fn_headers()`), and `push` / `close-rooms` refuse calls without it. Anything a function does more than once is "claimed" in the database first (e.g. `push_sent_at`), so a repeated or forged request does nothing new.
- **Parent "Get ready for calls" setup:** the step list, the order and the per-brand rules are in `apps/parent/src/lib/setup.native.ts` (`STEP_ORDER`, `OPTIONAL_STEPS` (Bluetooth, can be skipped), `isStepDone`, `doStep`, `batteryHint`), with a browser stub in `setup.ts` that must export the same names. The screen text is in `app/setup.tsx` (`TEXT`, `CONFIRM_STEPS`). Brand checks use `expo-device` in JS, so a new brand rule ships with an EAS Update; the native `isStrictBatteryBrand` list in `modules/call-ring` needs a build. Steps Android can't check (Xiaomi lock-screen switches) count as done only after "I've done it"; the test call at the end is the real proof. Moving to the next step must name the step being left (`next(page)`), or a pop-up/settings return moves two steps. On iPhone `STEP_ORDER` is only `notifications`, `camera` (the Android-only steps return done; "Don't Allow" earlier → `Linking.openSettings()`).
- **Phone-only code:** files ending in `.native.ts(x)` load on phones and the plain file of the same name loads in the browser (e.g. `lib/livekit-setup`, `components/CallMedia`, parent `lib/incoming`). Both must export the same things. LiveKit's React Native packages and Firebase must only be imported from `.native` files, so the browser versions still run. The browser `components/CallMedia.tsx` (kiosk and parent, copies) really joins calls with the plain `livekit-client` browser library, so a laptop can be the kiosk or a parent while testing (2026-11-16).
- **Our own phone code (`apps/<app>/modules/<name>`, autolinked Expo modules; a change needs a new phone build):** admin + super `card-reader` (2026-12-02, identical copies: reads student cards' UID in NFC reader mode and reports when a card is taken off the phone; used only through `src/services/cardReader.ts`), kiosk `kiosk-lock` (Device Owner lockdown; also the two invisible QR-setup screens `ProvisioningModeActivity` / `PolicyComplianceActivity`, and `KioskSetup`, which allows camera + microphone itself and makes the app the home screen), parent + kiosk `video-decoder` (identical copies, kiosk since 2026-12-05; forces software VP8/VP9 decoding through LiveKit's decoder factory, by reflection), parent `call-ring` (incoming-call notification, full-screen ringing screen, Answer/Decline; Decline runs the headless JS task `HomeBridgeDecline` registered in `apps/parent/index.ts`; since 2026-12-02 also `OngoingCallService` (microphone/camera foreground service with an "Ongoing call" notification, so a call keeps going on Home; `onTaskRemoved` still ends the call on swipe-away) and picture-in-picture for video calls (`modules/call-ring/app.plugin.js` sets `supportsPictureInPicture`; events `onEndCall` / `onPipChange`, used in `app/call.tsx`)). **iPhone part of `call-ring`** (Swift, branch `ios`, `modules/call-ring/ios/`): a VoIP push (PushKit, started in `CallRingAppDelegate` before any JS) must show Apple's CallKit call screen at once (`CallRingManager`); same JS names as Android plus events `onDecline` / `onHangUp` / `onVoipToken` and `endCall()` (`cancelIncoming` doesn't end an answered call, or the call's sound stops); WebRTC's audio session is told when CallKit activates audio (found by class name); `CallAudio.swift` is our own Speaker / Phone / Bluetooth / Earphones chooser, and `src/lib/livekit-setup.native.ts` replaces LiveKit's automatic iPhone sound setting (the four sound rules are in docs/decisions.md); "on another call" uses `CXCallObserver` and reports through JS (`onBusy` / `takePendingBusy`). The iPhone saves its VoIP address with `parent_set_voip_token(voip, fcm)`; the `push` function rings it through APNs only when the `APNS_KEY_P8_B64` / `APNS_KEY_ID` / `APNS_TEAM_ID` secrets exist, otherwise Firebase as before. Each has an `index.ts` that uses `requireOptionalNativeModule`, so the browser, Expo Go and older builds just get no-ops.
- **Copied, not shared:** `components/ui.tsx` and `lib/theme.ts` exist in each app as copies (admin is the original). The **Super app** (`apps/super`, 2026-11-17) is a copy of the admin app from before zones (commit a662c33) and has every admin screen plus Zones (`app/zones/*`, `lib/zones.ts`) and a Super users screen (`app/staff.tsx`); "operator" is shown as "Zone" there (`components/OperatorSelect.tsx` shows `ZONE-01 · name`). Screens that exist in both (students, recharge, history, kiosks list) must be changed in both. `components/CallMedia.native.tsx` is in kiosk and parent; the parent copy also has a Flip button. A change meant for every app must be made in every copy.
- **Admin app layout (`apps/admin/src`):**
  - `app/` holds the screens (Expo Router, one file per screen). In `app/_layout.tsx`, `Stack.Protected` guards decide which screens show when logged in or out, and every new screen must be registered there.
  - `lib/auth.tsx` provides `useAuth()` → `{ staff, signIn(zoneId, pin), signOut, loggedOutMessage }`. Only an **active, not removed zone** (`staff` role `operator`) counts as logged in; super users are sent to the Super app. Super-user screens (staff, add kiosk, kiosk details, forgot password) were removed from the admin app on 2026-11-17; the Super app gets them (see commit a662c33 for the last full version).
  - `components/ui.tsx` holds the shared building blocks (`Page`, `Card`, `Button`, `Field`, `Badge`, `Message`, `Loading`). Use them, plus the colours in `lib/theme.ts`, so every screen looks the same.
  - `lib/confirm.ts` is a yes/no dialog that works on both phone and web.
  - `lib/types.ts` holds the row types and `prettyTokens` / `prettyPhone`.
  - The home menu is the `MENU` list in `app/index.tsx`. A tile without an `href` shows "Coming soon".
- **Kiosk app layout (`apps/kiosk/src`):** `app/_layout.tsx` has three `Stack.Protected` groups: not paired → `setup` (8-digit pairing code), paired but nobody logged in → `index` (student ID login), logged in → `home`, `call`, `history`, `notifications`. `lib/kiosk.tsx` (`useKiosk()`) checks every minute that this phone is a registered kiosk (that check is also the "still online" signal). `lib/session.tsx` (`useSession()`) holds the logged-in student and the 2-minute idle logout (`IDLE_LOGOUT_SECONDS`, `IDLE_WARNING_SECONDS`). `lib/lockdown.tsx` + `components/Lockdown.tsx` are the app side of lockdown: 5 taps on the title → PIN pad, checked on the phone so it works offline. `lib/updates.native.ts` applies EAS Updates.
- **Parent app layout (`apps/parent/src`):** `app/_layout.tsx` guards logged-out screens (`login`, `signup`, `forgot-password`), `profile` (email confirmed, phone number + name not saved yet) and logged-in screens (`index` home, `call`, `setup`, `notifications`, `delete-account`). `lib/auth.tsx` (`useAuth()`) does phone + password login, email-code sign-up and one-device-at-a-time. `lib/incoming.native.ts` connects push → `call-ring` ringing → the `call` screen. `lib/email.ts` checks an email (typos, mail servers) before a code is sent. `components/AlertBanner.tsx` shows missed-call alerts while the app is open. **Parents never see a student's tokens** (owner, 2026-12-01): no balance, no low-balance alerts, and they can't read the `students` table; names come from `parent_home()`. `index.ts` (outside `src`) registers the `HomeBridgeDecline` headless task.
- **Keyboard (all 4 apps, 2026-12-04):** each root `_layout.tsx` is wrapped in `KeyboardProvider` (react-native-keyboard-controller), and `Page` / `CardScreen` in `components/ui.tsx` scroll with `KeyboardAwareScrollView` (`bottomOffset` 60) so text boxes stay above the keyboard. New scrolling screens with text boxes use these, not a plain `ScrollView` (Android edge-to-edge ignores `adjustResize`).
- **Instant "Call me" on the kiosk (2026-12-05):** the trigger `notifications_ping_kiosk` (`ping_kiosk_on_student_notice()`) sends a Realtime broadcast (event `notice`) on channel `kiosk-session-<session id>` for each open kiosk session of the student. Kiosk `lib/session.tsx` listens, refreshes, and sets `alert` for new unread `call_me` notices; `components/NoticeBanner.tsx` (rendered in `_layout.tsx`, also over calls) shows "<name> asked you to call" for 10 s.
- **Parent ringing screen:** `IncomingCallActivity.kt` builds its layout in code (no XML layouts); the logo and icons are in `modules/call-ring/android/src/main/res/drawable*` (`hb_ring_logo.png` is a copy of the parent app icon). Its look is option C in docs/decisions.md.
- **Rate limits and errors (security audit 2026-12-05):** `parent-login`, `zone-login` and the logged-out checks (`parent_email_exists`, `staff_email_exists`, `parent_signup_status`) count tries per network in `login_attempts` (details in docs/decisions.md). A rate-limited check must return its answer, not raise it (a raise undoes the count). Edge Functions pass database errors through `dbErrorMessage()`, so only `raise exception` text reaches the apps.
- **Super users log in in two steps (2026-12-06):** password, then a 6-digit authenticator code (`apps/super/src/app/mfa.tsx`, `lib/auth.tsx` `nextMfaStep` / `verifyCode`). Server rights come from `staff_mfa_ok()` (inside `is_super_user()`, `is_admin()`, `card_caller()` and the functions that read the caller's `staff` row themselves); a **new function that loads the caller's staff row directly must add `and (role <> 'super_user' or public.staff_mfa_ok())`**, or it becomes a way around the code. `super_mfa_required()` is still `false` (details and the lost-authenticator SQL in docs/decisions.md). Admin and super keep their login in encrypted storage (`src/lib/secureStorage.ts`).
- **Search input** is cleaned to `[A-Za-z0-9 -]` before it goes into PostgREST `.or(... ilike ...)` filters, so the filter text can't be broken. Keep doing this.

---

## 3. Product

Four apps: **Admin** (zone teams, Android), **Super** (super users, Android), **Kiosk** (students, Android, locked) and **Parent** (parents, Android + iOS, store apps). Calls go out only: students call parents; parents can only send a "Call me" notification. 1 token = ₹1, recharged for cash by an operator. Students log in with their ID only and can call only their own linked contacts (up to 5).

The full description of every app (features and screens) is in [docs/product.md](docs/product.md).

---

## 4. Billing rules

Tokens come off **at the start of every connected minute**, so any part of a minute costs a full minute. Prices changed 2026-12-01 (were video 2, audio 1.5); they live only in the server function `call_rate()` plus the kiosk price line (`apps/kiosk/src/app/home.tsx`).

| Call type | Tokens per minute | 1 min 0 sec | 1 min 1 sec | 5 min 30 sec |
|---|---|---|---|---|
| Video | 2.5 | 2.5 | 5 | 15 |
| Audio | 2 | 2 | 4 | 12 |

- The clock starts when the parent joins. Nothing is charged if nobody joins.
- If a video call drops to audio mid-call, it is still charged at the video rate.
- A conference call is billed like **separate 1-to-1 calls at the same time** (changed 2026-11-18): each family member has their **own meter** that starts when *they* join and charges the normal rate at the start of each of *their* minutes. Leaving stops only their meter; being added again starts a new meter (its first minute is charged again). All meters use the same student balance; if any due minute can't be paid, the **whole call ends**. A 1-to-1 call is unchanged.
- The server does the deducting; the kiosk only displays it.
- **Technical note:** video costs 2.5 tokens a minute, so balances can be fractional. Store balances as a whole number of **half-tokens** (or as an exact decimal), never as a floating-point number.

---

## 5. Build checklist (tick these off as we go)

Each phase ends with something we can test. The server and database come first because all three apps depend on them.
Total: about 29–36 weeks (7–9 months part-time, rough estimate). Phases 5 and 6 are the hardest.

### Phase 1: Setup and accounts (1–2 weeks)
- [x] Workspace folder structure, CLAUDE.md, .gitignore, .env.example
- [x] Install tools: Claude Code, Git, GitHub account, Node.js
- [x] Framework chosen: Expo + TypeScript
- [x] Supabase project created (ref `vcxzqnjvvjvdoxdjjrtk`, Mumbai)
- [x] LiveKit Cloud project created (`p_3qfwzo7qs4a`)
- [x] GitHub account
- [x] Supabase CLI installed and project linked
- [ ] Accounts: Expo (EAS), Google Play ($25 once), Apple Developer ($99/year)
- [ ] Start DLT registration for SMS (MSG91) and college approval (these run alongside the build)
- [x] **Done when:** a test app runs on your own phone (apps/hello, tested 2026-11-15)

### Phase 2: Server and database (3–4 weeks)
- [x] Tables: staff (operators and super users), students, parents, student–parent links, recharges, calls, notifications, kiosk devices
- [x] Logins and roles: operator and super user (email + password, `staff` table). Kiosk login comes in Phase 4, parent OTP login in Phase 6
- [x] Apps can't change balances: only server functions can (tested). The per-minute call deduction function itself comes in Phase 5
- [x] **Done when:** you can create a student and a recharge through the server and see them in the database (`scripts/phase2-test.mjs`: 10/10 passed, 2026-11-15)

### Phase 3: Admin app (3 weeks)
- [x] Login, student IDs, contacts, blocking
- [x] Recharge with 50 / 100 / 200 buttons, and the recharge log (with 15-minute undo)
- [x] Recharge and call history (filters: student by ID/name, dates, operator for super users)
- [x] Device list: kiosks assigned to operators; super users add, assign, set PINs, switch off/on (also in bulk)
- [x] Staff screen (super users): make operators active or inactive
- [x] **Done when:** an operator can recharge and every entry shows up in the history (tested 2026-11-15)

### Phase 4: Kiosk app basics (2–3 weeks)
- [x] Kiosk pairing with an 8-digit code from the admin app (super users)
- [x] ID login, contacts, balance, logout, 2-minute auto-logout (with "Still there?" warning)
- [x] One kiosk at a time per student ID; login survives a refresh
- [x] Notifications screen with 7-day expiry
- [x] **Done when:** a student can log in, see contacts and balance, and log out (tested 2026-11-15)

### Phase 5: Calling and live billing (4–5 weeks, the hardest phase)
- [x] Audio and video calls through LiveKit (kiosk test build via EAS; mute, camera, speaker; movable/swappable self-view)
- [x] Per-minute deduction, live balance on screen, warning at 20 tokens, auto-end at zero
- [x] **Done when:** a call charges exactly as the billing table says (11/11 server billing tests + real call, 2026-11-15)
- [x] **Before release:** switch off test join links (removed completely 2026-11-19: code, kiosk buttons and the `CALL_TEST_LINKS` secret)

### Phase 6: Parent app (5–6 weeks)
- [x] Login by phone number + password, sign-up with email code, forgot password by email code; one device at a time
- [x] Email checked before sending a code (typos, domains that can't receive email); eye button on password boxes
- [x] Student tabs (when more than one student), "Call me" button, missed-call notifications in the app (balance and low-balance alerts removed, 2026-12-01)
- [x] Push notifications for missed calls (low-balance alerts removed 2026-12-01) (phone alert when the app is closed, in-app banner when open; tap opens Notifications; tested 2026-11-16)
- [x] Incoming calls ring on Android (Firebase push; HomeBridge's own ringing notification + full-screen ringing screen since 2026-11-17, was CallKeep); answer/decline; missed after 45 seconds (iPhone later). Setup and locked ringing tested on vivo, Motorola, OnePlus, Xiaomi, Samsung (2026-11-19, `docs/phone-test-checklist.md`); idle / swiped-away / restart tests done (owner, 2026-11-25)
- [ ] ~~SMS link after 30 seconds unanswered (waits for MSG91 + DLT); joining from the link without the app~~ **Postponed** (owner, 2026-11-19)
- [x] "Delete my account" in the parent app (`delete-account` Edge Function; tested with a throwaway account, 2026-11-20; sent to Android by EAS Update)
- [x] iPhone parent app (branch `ios`, iPhone app ID `com.hellobheta.parent`): CallKit + PushKit ringing, call sound, mute, speaker/earpiece/Bluetooth and "on another call" tested on the owner's iPhone 13 (2026-11-30 – 12-01). Still to do for the App Store: the rest of the iPhone tests, App Store Connect app record, TestFlight, privacy form, reviewer demo login
- [x] **Done when:** a parent's phone rings from the kiosk on both Android and iPhone (iPhone 2026-11-30)

### Phase 7: Conference calls (2 weeks)
- [x] A student adds any of their contacts (up to 5) to a call; billed as one call; only the kiosk can add (server tests 9/9, 2026-11-16)
- [x] **Done when:** a 3-way call works and bills correctly (tested in the browser and on the server, 2026-11-16; browser kiosk/parent now really join calls for testing)

### Phase 8: Kiosk lockdown and devices (2–3 weeks)
- [x] Lock the phone to the app, block system controls, admin PIN to unlock (Device Owner + lock task; tested on a Samsung test phone 2026-11-16; setup: `docs/kiosk-setup.md`)
- [x] Auto-restart after a crash or reboot (the app is the permanent home screen; reboot tested 2026-11-16); "still online" signal (done in Phase 4: `kiosk_status` every 60 s)
- [x] Set up a kiosk by scanning a QR code on a factory-reset phone, no laptop (tested on a Xiaomi 11i, 2026-12-01)
- [ ] Show battery, Wi-Fi and clock in the top bar while locked (`LOCK_TASK_FEATURE_SYSTEM_INFO`; owner: with the next kiosk build)
- [x] **Done when:** a student can't leave the app, and a rebooted kiosk comes back by itself (tested on a Samsung test phone, 2026-11-16)

### Phase 9: Languages, testing and release (3–4 weeks)
- [ ] ~~Telugu, Hindi and English in the kiosk and parent apps~~ **Postponed** (owner, 2026-11-19): English only for now
- [ ] Test on Jio, Airtel, Vi and BSNL, on weak signal, and with balances running out mid-call
- [ ] Have an experienced developer review security and billing
- [x] Automatic build numbers in all 4 apps' `eas.json` (`appVersionSource: "remote"` + `autoIncrement` on `preview`, 2026-12-05) and parent Android ID decided: **`com.hellobheta.parent`** (2026-12-05, docs/decisions.md). Each app shows its version at the bottom of its first screen (`src/lib/version.native.ts`: `v1.0.0 (1) · <first 8 letters of the EAS Update ID>`)
- [ ] **Just before launch:** add a `production` build profile (AAB for Play, own channel) to the parent and kiosk `eas.json` (owner, 2026-12-05)
- [ ] Publish the parent app on Play Store and App Store; share the admin and kiosk APKs
- [ ] **Done when:** the parent app is live in both stores

### Phase 10: Pilot (4 weeks)
- [ ] 5–10 kiosks. Track how many calls connect, call quality and complaints
- [ ] **Done when:** calls run reliably and students keep recharging

---

## 6. Decisions

Every decision, with dates and reasons, is in [docs/decisions.md](docs/decisions.md), along with the open questions. **Read the matching note there before changing an area** (billing, conferences, zones, ringing, lockdown, contact fees…), and add new decisions there. The ones most likely to be broken by accident:

- **Parent app languages brought back (owner, 2026-11-25):** 8 languages (Gujarati added 2026-11-29), text in `apps/parent/src/lib/strings.ts` (use `useT()`; new screen text goes there, English first). Other apps stay English.
- **Postponed (owner, 2026-11-19):** languages in the kiosk/admin/super apps, SMS join links, and SMS messages of any kind. Don't build them or treat them as blockers until the owner brings them back.
- **WhatsApp brought back (owner, 2026-11-25):** sign-up and forgot-password codes, app download links and missed-call messages go to parents on WhatsApp; email codes stay as the fallback (details in docs/decisions.md).
- **Call video, don't remove (2026-12-04/05, tested on phones):** LiveKit `singlePeerConnection: false` in both `CallMedia.native.tsx` (removing it brings back frozen conference video); restarting the camera track when the app comes back, when the small window closes, or after another app (e.g. Camera) took the camera (otherwise black self-view); software VP8/VP9 decoding (`video-decoder`). Android pauses JS timers in the background, so "Video paused" acts at once on `AppState` 'background' (skipped in picture-in-picture) instead of after a delay.
- **Don't re-add without asking:** keeping a call alive after the parent app is swiped away (dropped 2026-11-17), and CallKeep ringing (replaced by our own `call-ring` module).
- **Self-managed ringing is still being tested** (paused): what is and isn't tested is in docs/decisions.md.
- **Kiosk:** `bcryptjs` must stay at 2.4.3 (v3 breaks Metro). Lockdown is tested only on a **spare phone**; the owner's own phone is never made Device Owner.
- **Email sender done (2026-11-25):** parent codes go out from Hello Bheta <support@hellobheta.com> through Google Workspace (details in docs/decisions.md). (Test join links were removed on 2026-11-19.)

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# HomeBridge – Video Call Kiosk

Video calling kiosks for college students. Four apps share one server (Supabase): admin (zones), super (super users), kiosk, parent.
The owner is a **complete beginner** building this with Claude Code. We test on 5–10 kiosks first and aim for about 100 later.

---

## 1. Rules for Claude (read these first)

1. **Explain every change in simple words.** No jargon without a one-line explanation. Say what changed, why, and how to check it.
2. **Make small changes, one step at a time.** Finish and test one small thing before starting the next. Don't change many files at once without saying so first.
3. **Never put secret keys in code.** All keys go in `.env` files, which git ignores. Only `.env.example` (with empty placeholder values) is committed. LiveKit secrets, the Supabase service-role key and MSG91 keys are used **only on the server** (Supabase Edge Functions), never inside an app.
4. **Tokens are only ever deducted on the server.** Apps only *display* balances. No app code may change a balance directly. Database rules (Row Level Security) must block it.
5. **Ask before installing anything big.** This covers new frameworks, SDKs, global tools and paid services. Small, obviously needed packages can be proposed in the same message as the change, but say what they are.
5b. **Database changes only through migration files** in `supabase/migrations/` (create with `supabase migration new <name>`). Every new table must: enable Row Level Security, revoke insert/update/delete from `anon` and `authenticated`, and get read policies only. All writes go through `security definer` functions with `set search_path = ''` that check the caller's role first. Apply them with `supabase db push --remote` (CLI v3 defaults to a local Docker database, which we don't use). If `supabase` isn't found in a terminal, run `$env:Path += ";$env:USERPROFILE\scoop\shims"` first.
6. Don't write app code for a later phase until the current phase is done, unless the owner asks for it.
7. Tick off checklist items in this file (section 6) when they are done and tested.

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
| Lint | not set up. **Don't run `npx expo lint`**: it installs ESLint and edits `package.json` without asking |
| Add a package (picks the version matching the Expo SDK) | `npx expo install <package>` |
| New database migration | `supabase migration new <name>` (from the repo root) |
| Apply migrations to the real server | `supabase db push --remote` |
| Server test (Phase 2) | `node --env-file=.env scripts/phase2-test.mjs` (from the repo root) |
| Deploy server code (Edge Function) | `supabase functions deploy <name> --use-api --no-verify-jwt` (from the repo root; no Docker needed) |
| Server secrets (LiveKit keys etc.) | `supabase secrets list` / `supabase secrets set NAME=value` (never put them in an app) |
| Run SQL against the real database | `supabase db query --remote --read-only "<sql>"` (reads) or `supabase db query --remote --yes -f <file>` (writes) |
| Check an app builds for Android without a phone | `npx expo export --platform android --output-dir <temp dir>` (catches missing imports that `tsc` misses) |
| Build a phone test app (kiosk, parent) | in the app folder: `npx eas-cli build -p android --profile development --non-interactive` (cloud build, ~15–30 min; Expo account `teju_mamidi`). Rebuild only after adding a package with **native code** or changing `app.json` permissions/plugins |
| Build a release-style app (code built in, no laptop needed; what parents will get) | in `apps/parent`: `npx eas-cli build -p android --profile preview --non-interactive`. Uses the EAS "preview" environment for the public `EXPO_PUBLIC_*` values (the app's `.env` isn't uploaded). Code shrinking (R8) is off on purpose (`expo-build-properties` in `app.json`) |
| Build a standalone kiosk app (same idea, for real kiosks) | in `apps/kiosk`: `npx eas-cli build -p android --profile preview --non-interactive`. Same signing key as the test build, so it installs over it and the phone stays Device Owner (unlock → install → Lock again, `docs/kiosk-setup.md`) |
| Send a fix to installed apps without a new build (EAS Update, added 2026-11-18) | in the app folder: `npx eas-cli update --channel preview --platform android --environment preview --message "<what changed>"`. Only for JS/screen changes: `runtimeVersion` is a **fingerprint** of the native code, so phones whose build doesn't match simply ignore the update (a native change needs a new build). Parent phones use it the next time the app opens; kiosks check every 30 min and switch when nobody is logged in and not unlocked (`apps/kiosk/src/lib/updates.native.ts`). Test builds (`development` channel) never get these |
| Run one rollback SQL test | `supabase db query --remote --yes -f scripts/tests/<name>.sql` (billing, conference-billing, conference-limit, conference-reinvite, kiosk-history, test-call, no-direct-balance-writes, zones); results come back in the `TEST RESULT` error text |
| Phone on mobile data / not on the PC's Wi-Fi | plug it in by USB, `adb reverse tcp:8092 tcp:8092`, then open the dev app at `http://localhost:8092` |
| Run the phone test apps | kiosk: `npx expo start --dev-client --port 8084` in `apps/kiosk`; parent: `npx expo start --dev-client --port 8092` in `apps/parent`; admin runs in Expo Go: `npx expo start --port 8090`; super runs in Expo Go: `npx expo start --port 8091` in `apps/super`. Phones connect with "Enter URL manually" → `http://<PC Wi-Fi IP>:<port>` if the QR doesn't work |

**Testing.** There is no unit-test framework. Server rules are tested with SQL scripts that run as different users inside one transaction and **always roll back**: a `do $$ … $$` block that inserts throwaway `auth.users` rows, switches user with `set local role authenticated` + `set_config('request.jwt.claims', json_build_object('sub', <uuid>, 'role','authenticated')::text, true)`, calls the functions, collects results in a text variable, and ends with `raise exception 'TEST RESULT: %', r` (the exception rolls everything back and carries the results out). Billing (`charge_due_minutes`) is tested this way by moving `calls.connected_at` back in time. `scripts/phase2-test.mjs` is the older REST-based test. Run typecheck (and the Android export for phone apps) before calling a change done.

All apps are on **Expo SDK 58** with Expo Router. Expo APIs change between versions, so check the docs for that version instead of relying on memory (see each app's `AGENTS.md`).

**Pitfalls seen on this PC:** PowerShell's `Set-Content -Encoding utf8` writes a BOM, which breaks Edge Function `deno.json` files (write them from Bash). A running Metro server doesn't see packages installed after it started: restart it with `--clear`. The CLI needs `--yes` for anything that changes the hosted project. No global git identity is set: commit with `git -c user.name=… -c user.email=…`. The root `.gitignore` ignores only `/apps/*/android/` and `/apps/*/ios/` (the generated folders): a plain `android/` rule once hid `modules/kiosk-lock/android` from git and EAS, so the build had no lockdown code ("Unknown admin"). `adb` (Platform-Tools) is unzipped at `C:\platform-tools` on this PC; in Git Bash set `MSYS_NO_PATHCONV=1` for adb commands with phone paths (`/sdcard/...` gets rewritten otherwise). `npx expo prebuild` (used only to inspect the generated manifest; delete `android/` afterwards) also rewrites the `android`/`ios` scripts in `package.json`: undo just those lines, **never** `git checkout package.json` (that throws away newly added packages too). Expo autolinking only registers a module's `Package` class if the **file name** ends in `Package.kt`. Free Expo plan: 15 Android builds a month and a slow queue (builds can wait 30+ min), so batch native changes into one build. Release-style builds can't load code from the laptop, so test JS fixes on a phone with the **development** build.

### How the code fits together

- **Two `.env` files:** the root `.env` is for scripts and server keys. Each app has its own `.env` (e.g. `apps/admin/.env`) holding only `EXPO_PUBLIC_*` values. `src/lib/supabase.ts` throws an error at start-up if they're missing.
- **Reads vs writes:** app screens **read** tables directly (`supabase.from(...).select(...)`), and Row Level Security decides which rows come back (for example, operators see only their own recharges). Every **write** is a call to a server function (`supabase.rpc('recharge_student', …)`, `create_student`, `set_student_contact`, `revert_recharge`, …). These functions are defined in `supabase/migrations/*.sql` and show their error text with `raise exception '…'`; the app shows `error.message` to the user as it is, so write those messages in plain English.
- **Rules live in two places:** some limits appear in both a migration and an app screen (e.g. `UNDO_MINUTES = 15` in `recharge.tsx` must match `revert_recharge()`). The server version is the real rule. If you change one, change both.
- **Logs never change:** `recharges` rows are never updated or deleted, and an undo is a separate `recharge_reversals` row. Log tables copy in names and IDs (`student_code`, `staff_name`), so history stays correct after edits or deletions. Students are soft-deleted (`deleted_at`), so filter with `.is('deleted_at', null)`.
- **Three kinds of login, one Supabase project:**
  - **Staff:** zones (admin app) log in with **Zone ID + 6-digit PIN** through the `zone-login` Edge Function (a hidden Supabase login per zone); super users (Super app) use email + password. Either way they count as logged in only with an active, not removed `staff` row. `is_admin()` = any active operator (zone) or super user; `is_super_user()` for super-user-only rules.
  - **Kiosk** (kiosk app): an **anonymous** Supabase login saved on the phone, linked to a `kiosks` row by pairing (`kiosks.auth_user_id`). It reads no tables; it only calls `kiosk_*` functions. The logged-in student is a row in `kiosk_sessions`, not a Supabase user.
  - **Parent** (parent app): email + password under the hood, but they log in with **phone + password** through the `parent-login` Edge Function. RLS links a parent to students through `student_contacts.phone = my_parent_phone()`.
- **Edge Functions (`supabase/functions/`, Deno, shared helpers in `_shared/livekit.ts`):** `start-call` (kiosk → LiveKit token), `answer-call` (parent → LiveKit token), `livekit-webhook` (LiveKit join/leave events drive billing), `close-rooms` and `push` (called by the database through `pg_net`), `parent-login`, `add-to-call` (kiosk adds a contact to a running call), `zone-login` (Zone ID + PIN → session), `create-zone` (Super app makes a zone and its hidden login). Functions that act for an app call database functions **as the caller** (`callerClient(req)`), so the database's own checks apply; server-only work uses `adminClient()`. All are deployed with `--no-verify-jwt` and do their own checks.
- **Database → server code:** triggers and the `bill-calls` `pg_cron` job (every 5 s) call Edge Functions with `net.http_post`. Anything a function does more than once is "claimed" in the database first (e.g. `push_sent_at`), so a repeated or forged request does nothing new.
- **Phone-only code:** files ending in `.native.ts(x)` load on phones and the plain file of the same name loads in the browser (e.g. `lib/livekit-setup`, `components/CallMedia`, parent `lib/incoming`). Both must export the same things. LiveKit's React Native packages and Firebase must only be imported from `.native` files, so the browser versions still run. The browser `components/CallMedia.tsx` (kiosk and parent, copies) really joins calls with the plain `livekit-client` browser library, so a laptop can be the kiosk or a parent while testing (2026-11-16).
- **Our own Android code (`apps/<app>/modules/<name>`, autolinked Expo modules; a change needs a new phone build):** kiosk `kiosk-lock` (Device Owner lockdown), parent `video-decoder` (forces software VP8/VP9 decoding through LiveKit's decoder factory, by reflection), parent `call-ring` (incoming-call notification, full-screen ringing screen, Answer/Decline; Decline runs the headless JS task `HomeBridgeDecline` registered in `apps/parent/index.ts`). Each has an `index.ts` that uses `requireOptionalNativeModule`, so the browser, Expo Go and older builds just get no-ops.
- **Copied, not shared:** `components/ui.tsx` and `lib/theme.ts` exist in each app as copies (admin is the original). The **Super app** (`apps/super`, 2026-11-17) is a copy of the admin app from before zones (commit a662c33) and has every admin screen plus Zones (`app/zones/*`, `lib/zones.ts`) and a Super users screen (`app/staff.tsx`); "operator" is shown as "Zone" there (`components/OperatorSelect.tsx` shows `ZONE-01 · name`). Screens that exist in both (students, recharge, history, kiosks list) must be changed in both. `components/CallMedia.native.tsx` is in kiosk and parent; the parent copy also has a Flip button. A change meant for every app must be made in every copy.
- **Admin app layout (`apps/admin/src`):**
  - `app/` holds the screens (Expo Router, one file per screen). In `app/_layout.tsx`, `Stack.Protected` guards decide which screens show when logged in or out, and every new screen must be registered there.
  - `lib/auth.tsx` provides `useAuth()` → `{ staff, signIn(zoneId, pin), signOut, loggedOutMessage }`. Only an **active, not removed zone** (`staff` role `operator`) counts as logged in; super users are sent to the Super app. Super-user screens (staff, add kiosk, kiosk details, forgot password) were removed from the admin app on 2026-11-17; the Super app gets them (see commit a662c33 for the last full version).
  - `components/ui.tsx` holds the shared building blocks (`Page`, `Card`, `Button`, `Field`, `Badge`, `Message`, `Loading`). Use them, plus the colours in `lib/theme.ts`, so every screen looks the same.
  - `lib/confirm.ts` is a yes/no dialog that works on both phone and web.
  - `lib/types.ts` holds the row types and `prettyTokens` / `prettyPhone`.
  - The home menu is the `MENU` list in `app/index.tsx`. A tile without an `href` shows "Coming soon".
- **Search input** is cleaned to `[A-Za-z0-9 -]` before it goes into PostgREST `.or(... ilike ...)` filters, so the filter text can't be broken. Keep doing this.

---

## 3. Product overview

| App | Who uses it | Platform | How it's installed |
|---|---|---|---|
| Admin app | Zone teams (operators) | Android | APK via QR code or link |
| Super app | Super users | Android | APK via QR code or link |
| Kiosk app | Students | Android only | APK, phone locked to the app |
| Parent app | Parents (up to 3 per student) | Android and iOS | Play Store and App Store |

- **Calls go out only.** Students call parents. Parents can't call the kiosk, but they can send a "Call me" notification.
- **Video:** LiveKit Cloud handles audio, video and conference calls.
- **Tokens:** 1 token = ₹1. An operator recharges them at the kiosk for cash.
- **Student login:** ID only, no PIN, because each ID can only call its own linked contacts (up to 5).
- **Roles:** many **operators** who run everything day to day (students, contacts, blocking, recharge, history, kiosks), and a few **super users** who can do all of that plus trends and analysis (built later).

---

## 4. The four apps

### App 1: Admin app (admins + operators, Android)

**Features**
- Add, edit and delete student IDs. Unused tokens are lost when a student is deleted.
- Add, edit and delete up to 5 contacts (parent app IDs) per student (was 3; changed 2026-11-16). Only operators and super users can link parents to students. Adding a contact costs 50 tokens.
- Recharge tokens with **three buttons only: 50, 100, 200**. No keypad.
- Save every recharge as its own entry: operator or super user name, student ID, amount, new balance and time.
- Block a student ID temporarily, for example after a lost ID card.
- Call history for each student (operators and super users). Students see their own last 7 days on the kiosk, parents see calls that rang them (both added later).
- Device list that shows each kiosk as active or inactive, based on its regular "still online" signal.
- Two roles: **operators** see and manage everything above; **super users** also get trends and analysis (later).

**Screens**
1. Login with **Zone ID + 6-digit PIN** (one shared login per zone team; no email, no forgot password; changed 2026-11-17). Stays logged in until "Log out", or until a super user changes the PIN / blocks / removes the zone (the app re-checks every minute).
2. Student IDs: create, edit, delete, block, and each student's contacts (up to 5).
3. Token recharge: type a student ID to see the balance, then tap 50, 100 or 200.
4. Recharge and call history.
5. Kiosk devices: active and inactive.

### App 1b: Super app (super users, Android; added 2026-11-17)

**Features**
- Everything the admin app does (students, contacts, recharge, history, kiosks), across **all** zones.
- **Zones:** add a zone (Zone ID + name + 6-digit PIN), edit it, view or change its PIN, block or unblock it, and remove it (its kiosks are moved to another zone or left unassigned). Changing the PIN, blocking or removing logs that zone out everywhere.
- **Kiosks:** add, rename, assign to a zone, set unlock PINs, make pairing codes, switch off/on (one at a time or all of one zone's).
- **Super users:** make super users active or inactive.
- Trends and analysis (later; the menu tile shows "Coming soon").

**Screens**
1. Login with **email + password**, with forgot password by emailed code. Zone logins are refused here (they use the admin app).
2. Zones: list, add, details (PIN, block, remove).
3. Students, Recharge, History, Kiosks: same as the admin app, plus the super-user extras (zone filter in history, add kiosk, kiosk details).
4. Super users.

### App 2: Kiosk app (students, Android only)

**Features**
- **Lockdown:** the phone runs only this app. Students can't reach settings, Wi-Fi, Bluetooth, brightness or notifications. An admin PIN unlocks it into a normal phone.
- Restarts itself after a crash or a reboot.
- Sends a regular "still online" signal for the admin device list.
- Student login with ID only. Blocked IDs can't log in.
- Shows the token balance and the student's contact cards (up to 5).
- Audio and video calls through LiveKit Cloud, plus conference calls with any of the student's contacts. Only students can start a conference.
- **Live billing:**
  - charging starts when the parent joins, and the server deducts the tokens
  - the screen shows call time and the live balance
  - a warning at 20 tokens, and the call ends automatically at zero
- **"Call me" notifications** from parents (e.g. "Contact 2 wants to speak with you"):
  - shown only after login, with no limit on how many
  - each one is removed after 7 days
- **Call history** (added 2026-11-17): a History button at the top of the home screen opens the student's own calls of the last 7 days (who, video/audio, when, how long, tokens; missed/declined/cancelled), from any kiosk (`kiosk_recent_calls`).
- Logout button, plus automatic logout after 2 minutes of no activity.
- Languages: Telugu, Hindi and English.

**Screens**
1. Student login (ID only).
2. Contacts and token balance.
3. Call screen (video, audio, conference).
4. Notifications.
5. Call history (last 7 days).

### App 3: Parent app (parents, Android + iOS)

**Features**
- **Login:** sign up or sign in when the app first opens. The user ID is the phone number, with a password. Sign-up confirms the parent's email with a code; forgot password sends a code by email. No SMS OTP (changed 2026-11-15). The app stays logged in until logout.
- **One device at a time:** logging in on a new phone logs out the old one.
- Linked to up to 3 student IDs, by an operator or super user only.
- ~~See each linked student's token balance~~ (removed from the home screen, owner's decision 2026-11-16; low-balance alerts still come).
- Home screen shows **recent calls (last 7 days)**: student name, how long, date and time (`parent_recent_calls()`).
- **Incoming calls ring like a phone call**, for audio and video.
  - A call counts as missed after **45 seconds** of ringing (1 minute on 2026-11-16, back to 45 s on 2026-11-17). If the student cancels before that, the parent still gets a missed-call alert (not after Decline).
  - If the app doesn't answer within 30 seconds, an SMS with the join link is also sent.
- Parents without the app can join through the SMS link.
- "Call me" button that sends a notification to a student ID.
- Push notifications for missed calls and low balance (20 tokens).
- No conference option. Only students can start one.
- Logout. Languages: Telugu, Hindi and English.

**Screens**
1. Login.
2. Linked students (shown when there's more than one).
3. Token balance for the selected student.
4. Notifications.
5. Incoming call and call screen.

---

## 5. Billing rules

Tokens come off **at the start of every connected minute**, so any part of a minute costs a full minute.

| Call type | Tokens per minute | 1 min 0 sec | 1 min 1 sec | 5 min 30 sec |
|---|---|---|---|---|
| Video | 2 | 2 | 4 | 12 |
| Audio | 1.5 | 1.5 | 3 | 9 |

- The clock starts when the parent joins. Nothing is charged if nobody joins.
- If a video call drops to audio mid-call, it is still charged at the video rate.
- A conference call is billed like **separate 1-to-1 calls at the same time** (changed 2026-11-18): each family member has their **own meter** that starts when *they* join and charges the normal rate at the start of each of *their* minutes. Leaving stops only their meter; being added again starts a new meter (its first minute is charged again). All meters use the same student balance; if any due minute can't be paid, the **whole call ends**. A 1-to-1 call is unchanged.
- The server does the deducting; the kiosk only displays it.
- **Technical note:** audio costs 1.5 tokens a minute, so balances can be fractional. Store balances as a whole number of **half-tokens** (or as an exact decimal), never as a floating-point number.

---

## 6. Build checklist (tick these off as we go)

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
- [ ] **Before release:** switch off test join links (`supabase secrets set CALL_TEST_LINKS=off`)

### Phase 6: Parent app (5–6 weeks)
- [x] Login by phone number + password, sign-up with email code, forgot password by email code; one device at a time
- [x] Email checked before sending a code (typos, domains that can't receive email); eye button on password boxes
- [x] Balance (tabs when more than one student), "Call me" button, missed-call and low-balance notifications in the app
- [x] Push notifications for missed calls and low balance (phone alert when the app is closed, in-app banner when open; tap opens Notifications; tested 2026-11-16)
- [x] Incoming calls ring on Android (Firebase push; HomeBridge's own ringing notification + full-screen ringing screen since 2026-11-17, was CallKeep); answer/decline; missed after 45 seconds (iPhone later). Re-test of the new ringing in progress (checklist Ringing tab)
- [ ] SMS link after 30 seconds unanswered (waits for MSG91 + DLT); joining from the link without the app
- [ ] **Done when:** a parent's phone rings from the kiosk on both Android and iPhone

### Phase 7: Conference calls (2 weeks)
- [x] A student adds any of their contacts (up to 5) to a call; billed as one call; only the kiosk can add (server tests 9/9, 2026-11-16)
- [x] **Done when:** a 3-way call works and bills correctly (tested in the browser and on the server, 2026-11-16; browser kiosk/parent now really join calls for testing)

### Phase 8: Kiosk lockdown and devices (2–3 weeks)
- [x] Lock the phone to the app, block system controls, admin PIN to unlock (Device Owner + lock task; tested on a Samsung test phone 2026-11-16; setup: `docs/kiosk-setup.md`)
- [x] Auto-restart after a crash or reboot (the app is the permanent home screen; reboot tested 2026-11-16); "still online" signal (done in Phase 4: `kiosk_status` every 60 s)
- [x] **Done when:** a student can't leave the app, and a rebooted kiosk comes back by itself (tested on a Samsung test phone, 2026-11-16)

### Phase 9: Languages, testing and release (3–4 weeks)
- [ ] Telugu, Hindi and English in the kiosk and parent apps
- [ ] Test on Jio, Airtel, Vi and BSNL, on weak signal, and with balances running out mid-call
- [ ] Have an experienced developer review security and billing
- [ ] Publish the parent app on Play Store and App Store; share the admin and kiosk APKs
- [ ] **Done when:** the parent app is live in both stores

### Phase 10: Pilot (4 weeks)
- [ ] 5–10 kiosks. Track how many calls connect, call quality and complaints
- [ ] **Done when:** calls run reliably and students keep recharging

---

## 7. Decisions made (2026-11-15)

- **Kiosk unlock PIN:** each kiosk has its **own** PIN, set by an operator in the admin app. Store it hashed, never as plain text.
- **Parent low-balance alert:** same **20-token** threshold as the kiosk warning. Send one alert each time the balance drops below 20 (not every minute).
- **Student login:** stays **ID only** for the pilot, with safeguards:
  - students can only log in on a **registered kiosk device** (a random phone can't log in)
  - every call records **which kiosk** it was made from
  - operators can **block** an ID at any time
- **Roles (changed 2026-11-15):** `operator` = full day-to-day access; `super_user` = operator + trends/analysis (later). In the database, `is_admin()` now means "any active operator or super user"; use `is_super_user()` for super-user-only features.
- **Adding students in the Supabase dashboard is allowed** (single rows or CSV import with `student_code` and `full_name`). A database trigger tidies and checks the ID, and forces the starting balance to 0, so tokens only ever come from a logged recharge.
- **Undo a recharge (2026-11-15):** operators can undo their **own** recharges, super users can undo **anyone's**, only **within 15 minutes**, and only if the student hasn't spent those tokens. The original recharge row is never changed; a row in `recharge_reversals` records the undo.
- **Who sees recharges:** operators see only their **own**; super users see **everyone's**.
- **Kiosks belong to operators (2026-11-15):** each kiosk is assigned to at most one operator (`kiosks.operator_id`); an operator can have many. Operators **see only their own kiosks**, read-only. Only **super users** can add, rename, assign, set/reset PINs, and switch kiosks off/on (one at a time, or all of one operator's at once). Kiosks are never deleted, only switched off. A kiosk counts as **active** if it checked in within the last 5 minutes.
- **Kiosk pairing (2026-11-15):** the kiosk app signs in with a Supabase **anonymous** login (saved on the phone). A super user makes an 8-digit pairing code (10 minutes, single use, stored hashed) in the admin app; typing it on the phone runs `pair_kiosk`, which sets `kiosks.auth_user_id` to that login. Student login (`kiosk_student_login`) only works on a paired, switched-on kiosk and opens a row in `kiosk_sessions`. The kiosk never reads tables directly; it only calls `kiosk_*` functions. It receives the logged-in student's own contacts with names **and mobile numbers** (shown under each contact; owner's decision 2026-11-15). `kiosk_status` (every 60 s) doubles as the "still online" signal.
- **One device at a time (2026-11-15):** a student ID can be logged in at only **one kiosk**; a new login ends the session on the other kiosk ("newest login wins", enforced by a unique index on open `kiosk_sessions`). Parents: same rule for their phone (build in Phase 6). Operators and super users **may** be logged in on many devices at once. The kiosk saves the open student session on the phone, so a refresh/restart within the 2-minute timeout brings the student back.
- **Calls and billing (Phase 5, 2026-11-15):** the kiosk calls the `start-call` Edge Function, which runs `kiosk_start_call` as the kiosk and returns a LiveKit token (room `hb-<call id>`, kiosk identity `kiosk`, parent identity `parent-<slot>`). LiveKit Cloud sends webhooks to `livekit-webhook`: a parent joining starts the clock and charges minute 1; leaving ends the call. A `pg_cron` job (`bill-calls`, every 5 s) charges each minute as it starts (`call_charges` is unique per call+minute), marks calls still ringing after 45 seconds as missed (`RING_SECONDS` in kiosk `call.tsx` must match), ends calls whose kiosk session ended, ends calls the balance can't pay, and calls `close-rooms` (via `pg_net`) to shut those LiveKit rooms. The kiosk only polls `kiosk_call_status` and displays it. Billing logic lives in `charge_due_minutes()` / `end_call()`. While `CALL_TEST_LINKS=on`, start-call also returns a meet.livekit.io join link for testing without the parent app.
- **Parent login (2026-11-15):** no SMS. Parents sign up with email + password, confirm the email with a code (Supabase "Confirm signup" template must show `{{ .Token }}`, no link), then save name + phone number (`register_parent`). Login is phone + password through the `parent-login` Edge Function (it looks up the email server-side; apps never see emails). The phone number is **not** verified (owner accepted this). One phone at a time: `parent_claim_device` + sign out other sessions; the app logs itself out if `active_device_id` isn't its own. Emails are checked before sending (format, common-provider typos, DNS mail records). **Before launch:** set up a real email sender (custom SMTP); Supabase's built-in one only sends a few emails per hour. MSG91 is now only needed for the 30-second SMS join link.
- **Parent ringing (Phase 6, 2026-11-15; the CallKeep parts below are SUPERSEDED by "Self-managed ringing" further down, 2026-11-17: the push/claim flow is unchanged, the Android call screen, Calling accounts and Display over other apps are gone):** when a call is created, a database trigger asks the `push` Edge Function (via `pg_net`) to send a high-priority Firebase (FCM) data message; the parent app's background handler (`apps/parent/index.ts` → `src/lib/incoming.native.ts`) shows Android's call screen with `react-native-callkeep`. Answer → Android's call screen is closed at once (`reportEndCallWithUUID(id, 4)`, "answered elsewhere") and the app's own call screen runs the call; keeping the CallKeep call active let Android take over the screen, camera and sound and the call failed (2026-11-16). The call screen joins only once the app is on screen → `answer-call` Edge Function gives a LiveKit token (billing starts when the parent joins). Decline → `parent_decline_call`. When the call stops ringing, a second push stops the ringing. Each push is "claimed" once in the database, so it is never sent twice. Firebase project `homebridge2-cfc36`; its private key is the Supabase secret `FIREBASE_SERVICE_ACCOUNT_B64` (never in the repo; `*firebase-adminsdk*.json` is git-ignored). `apps/parent/google-services.json` is not secret and is committed. Android setup on each parent phone (one-time card on the home screen): switch on HomeBridge in **Calling accounts**, and **Display over other apps** (so Answer can open the app). Test installs from an APK need **App info → ⋮ → Allow restricted settings** first; Play Store installs don't.
- **Staff active/inactive (2026-11-15):** super users switch staff on/off in the Staff screen (`set_staff_active`). Inactive staff are locked out at once (all rules check `is_staff()` = active). When deactivating an operator, their kiosks can be moved to another active operator. You can't deactivate yourself or the last active super user. Adding new staff is still done in the Supabase dashboard (adding from the app needs an Edge Function, later).
- **Five contacts and the contact fee (2026-11-16):** up to **5** contacts per student (slots 1–5 everywhere: tables, `set_student_contact`, `start-call`, `livekit-webhook`); the kiosk shows only the contacts that are set. Adding a contact costs **50 tokens** (`c_fee` in `set_student_contact` = `CONTACT_FEE` in admin `lib/types.ts`): charged when a contact goes into an empty slot or the number in a slot changes; name-only edits are free; no refund on removal; refused with "Not enough tokens. Please recharge before adding a contact…". Each fee is a `contact_fees` row (never changed); undo = `revert_contact_fee` (5 minutes, was 15; operators their own, super users anyone's) → tokens back, that contact removed, a `contact_fee_reversals` row. **Fixing the number within 5 minutes of the fee is free** (a 0-token correction row with `corrects_fee_id`; the 5 minutes count from the original fee), so a slot has at most one paid fee open. Undo puts the slot back as it was before the fee (`previous_contact_name`/`previous_phone` come back, or the slot empties); corrections can't be undone on their own. Shown on the student page (undo) and in History → Contact fees.
- **Conference calls (Phase 7, 2026-11-16):** only the **kiosk** can add people (`add-to-call` Edge Function → `kiosk_add_to_call`, which checks it is this kiosk's call and one of the student's own contacts; parents have no such function). One `call_participants` row per contact per call (unique `call_id, contact_slot`); re-inviting someone who missed/declined/left rings the same row again. Added people (`is_added`) ring through the normal push, are marked missed after 45 seconds by `bill_all_calls`, get a "stop ringing" push (`participant_update`, claimed by `end_push_sent_at`) and a missed-call alert. Billing (since 2026-11-18, migration `conference_meter_per_parent`): one meter per family member (`call_participants.meter_started_at` / `meter_minutes`, reset by `call_parent_joined` on each new join, not on a repeated webhook); `charge_due_minutes` charges every due meter minute oldest first, one `call_charges` row each (`participant_id`, `stint_started_at`, unique per meter minute); `call_participant_left` charges that person's started minute before stopping their meter. `calls.minutes_charged` = charged minutes of all meters together. `kiosk_call_status`: `rate` = all meters together now (`call_current_rate`), `base_rate` = one person, `paid_until` = when the next meter minute starts. Test `scripts/tests/conference-billing.sql`. **Size limit (2026-11-18):** at most **3 family members** in a call or ringing at once (4 people with the student); `kiosk_add_to_call` refuses a 4th ("A call can have at most 3 family members…", `c_max_parents` = `MAX_FAMILY_IN_CALL` in kiosk `call.tsx`, which hides "+ Add person" and shows "Call is full"); someone who left, missed or declined frees the place (test `scripts/tests/conference-limit.sql`). The call ends when the kiosk leaves or the last joined parent leaves. `kiosk_call_status` returns `participants` (ringing / in_call / left / missed / declined). Kiosk and parent call screens show a video grid when 2+ other people have video. **Re-invite fixes (2026-11-17):** other people's video is always drawn by the same `Grid` (one person = one full-size cell), so the picture doesn't go black when someone leaves; the parent call screen restarts the camera and redraws when the app comes back to the front; the parent app forgets "answered" on hang-up (so Decline on a re-invite reaches the server) and opens the call screen unless one is open *right now* (`setCallScreenOpen`/`isCallScreenOpen`); `parent_decline_call` does nothing unless this parent is really ringing; `kiosk_call_status` shows a re-invite that was missed/declined as missed/declined, not "left" (test: `scripts/tests/conference-reinvite.sql`).
- **Kiosk lockdown (Phase 8, 2026-11-16):** own native module `apps/kiosk/modules/kiosk-lock` (Kotlin, autolinked from `modules/`; `app.plugin.js` adds the HOME intent filter). Works only when the app is **Device Owner** (factory-reset phone, no Google account, `adb shell dpm set-device-owner com.homebridge.kiosk/expo.modules.kiosklock.KioskAdminReceiver`; full steps in `docs/kiosk-setup.md`). `lock()`: lock task with no features, status bar and keyguard off, no safe boot, no USB debugging, screen on while charging, app = permanent home screen (so it starts after reboot/crash). `src/lib/lockdown.tsx` locks at start-up and when the app comes back to the front. Unlock: tap the "HomeBridge" title (or the No connection / switched off title) **5 times** → PIN pad; the PIN is checked **on the phone** with `bcryptjs` 2.4.3 (v3 breaks Metro: it imports Node's `crypto`) against the bcrypt hash that `kiosk_status` returns every minute, so it works **offline**; 5 wrong → wait 1 minute. Unlocked = "maintenance" (orange bar: Lock again, Wi-Fi, Settings, More → Remove kiosk setup), kept in memory only, so a restart always comes back locked. Each unlock → `kiosk_report_unlock` → `kiosk_unlocks` (offline unlocks queued on the phone). Testing needs a **spare phone** (owner's decision); the owner's own phone is never made Device Owner.

- **Parent app changes (2026-11-16):** "Ask to call me" is blue with a bell (like the kiosk). Call screen: tap the picture to hide/show the buttons; the sound button goes Speaker → Phone/Earphones → Bluetooth (Android, Bluetooth only when connected); audio calls show a circle + name for everyone in the call (green ring while talking). Names in calls are real names: the kiosk joins as the student's full name (`start-call`), a parent as their contact name (`answer-call`). A phone ignores a repeated "ringing" message or Answer for a call it is already in (`homebridge.in_call`, cleared on hang-up so a conference re-invite still rings). **Create account with an email already in the system** → "This email already has an account. Please sign in." + "Go to sign in" button, whatever the password (the password is never tried there).

- **Zones replace operator email logins (2026-11-17; server, admin app and Super app built):** the admin app is used by a **team per zone** with **one shared login per zone**: Zone ID (`staff.login_id`, e.g. `ZONE-01`, 3–20 of A–Z 0–9 -) + a **6-digit PIN**; no email, no forgot password. A zone is a `staff` row with role `operator` (kiosks, recharges and history unchanged; history shows the zone name, not the person). Each zone has a hidden Supabase login (`zone-<uuid>@zones.homebridge.invalid`, random password nobody knows). `zone-login` Edge Function: `zone_login_check` (service role only; 5 wrong PINs → locked 15 min) → one-time magic-link code made on the server → session for the app. PINs are **viewable by super users only**: encrypted with pgcrypto in `zone_secrets` (no app can read that table) with a random key in **Supabase Vault** (`zone_pin_key`). Super-user-only functions: `super_list_zones`, `create-zone` Edge Function → `super_create_zone`, `super_update_zone`, `super_set_zone_pin`, `super_view_zone_pin`, `super_set_zone_blocked`, `super_remove_zone` (kept as removed with `deleted_at`, Zone ID freed, kiosks moved or unassigned). Changing a PIN, blocking or removing a zone deletes its `auth.sessions` (logged out everywhere). `set_staff_active` now refuses zones. Existing operator became `ZONE-01` (no PIN yet). **Super users** keep email + password and get a **separate Super app** (`apps/super`, Step 3) containing everything the admin app has plus zone management; Step 2 changes the admin app to Zone ID + PIN. Tests: 33 SQL rule tests + 20 end-to-end tests (2026-11-17).

- **Kiosk app changes (2026-11-17):** home shows only **unread** "call me" messages (`unread` from `kiosk_student_view`); opening Messages marks them read (`kiosk_mark_notices_read`) and still lists all of the last 7 days. "ID: <code>" under the name; "Your contacts". Call screen: tap the picture to slide the buttons down/up; no earpiece option (always loudspeaker); audio calls show a circle + name per person (green ring while talking); after a call, back home in 0.5 s if the student ended it, otherwise the end message (names who hung up / declined, `ended_by` from `kiosk_call_status`; no answer, no tokens…) stays 4 s with an OK button (2026-11-17); End button in the middle on video calls (Mute · End · Camera); a **ringing tone** plays while ringing (`expo-audio`, `assets/sounds/ringback.wav`, Indian ringback cadence generated in code, 2026-11-17; needed a kiosk rebuild). The player must use `setAudioModeAsync({ interruptionMode: 'mixWithOthers' })`, otherwise LiveKit taking the audio focus pauses it at once (silent ringing).

- **Black pictures after coming back / weak internet (2026-11-18):** (1) when the parent app returns to the front during a call, `CallMedia.native.tsx` waits 0.8 s before rebuilding the video pictures and restarting the camera (rebuilding at the same instant as Android's own surface rebuild left one picture black for good; tested: 6 background/foreground trips in a OnePlus conference, all pictures came back). (2) On weak mobile data LiveKit reconnects by itself (10–30 s, videos drop meanwhile; the server keeps the parent in the call for LiveKit's ~20 s grace). A `ConnectionBanner` now shows "Reconnecting… your internet is slow" (parent) / "Reconnecting… the internet is slow" and "<name>'s connection is weak…" (kiosk, phone and browser).
- **Parent video decoding (2026-11-17):** other people's VP8/VP9 video is decoded in **software** on the parent phone (`apps/parent/modules/video-decoder`, a small Expo module that sets LiveKit's `CustomVideoDecoderFactory.setForceSWCodecList` by reflection when the app starts; `index.ts` logs `Video decoder: ok`). Why: on a MediaTek OnePlus/Oppo the hardware VP8 decoder kept decoding after a quality switch but no pictures reached the screen (black conference video). The kiosk app doesn't have this yet; copy the module if a kiosk phone shows black parent video.
- **Swipe-away during a call: dropped (owner's decision, 2026-11-17).** Keeping a call alive after the parent app is swiped away (notifee "ongoing call" foreground service + the call kept outside the screen) was built and removed again: it caused a crash without camera permission, lost Answers, and ColorOS (OnePlus/Oppo) kills the app on swipe anyway. Swiping the app away ends the call, as before. Don't re-add without asking.
- **Self-managed ringing (2026-11-17, IN PROGRESS, testing paused):** the parent phone no longer rings through CallKeep (Android's phone system, whose spam filter, e.g. the Google Phone app's, silently rejected our calls and made the kiosk say "busy"). It rings with HomeBridge's **own** call notification (ringtone, Answer/Decline, `CallStyle`) and a **full-screen ringing screen** on a locked phone: Android module `apps/parent/modules/call-ring` (`Ringer.kt` = notification, `IncomingCallActivity.kt` = ringing screen, `CallActionReceiver` + `DeclineTaskService` → headless JS task `HomeBridgeDecline` in `index.ts` → `parent_decline_call`, `CallRingActivityListener` catches Answer when the app opens, `CallRingPackage.kt` registers it; Expo finds a `Package` only if its FILE name ends in `Package.kt`). `src/lib/incoming.native.ts` keeps the same exported names, so the screens didn't change. Setup card: no more Calling accounts / Display over other apps; asks for "full screen notifications" (Android 14+, only if off) and Battery → Allow background activity on OnePlus/Oppo/Realme/Xiaomi/Vivo/Huawei/Honor. CallKeep packages and the phone permissions it needed are removed. Some sections above (Parent ringing, Android setup) still describe CallKeep. **Tested:** app open → rings, Answer joins (Keerthi's Motorola). **Not yet:** closed app (in TEST builds it rings ~45 s late because the app downloads its code from the laptop first; re-test with a release-style build, or ring natively the moment the FCM message arrives, before JS starts), locked phone, declines, missed, cancel, spam filter ON, re-invite, conference video, setup card on a OnePlus. Checklist: the Ringing tab of the test-run page.
- **"Get ready for calls" setup (parent app, 2026-11-19, owner's request: parents aren't tech-savvy, so setup must be seamless):** `app/setup.tsx`, one step per screen, opened once after the first login on a phone (`homebridge.setup_seen`), from the home card "Calls may not ring on this phone → Fix now" (shown while a needed setting is off, re-checked whenever home is shown), and "Make a test call" (`/setup?only=test`). Steps (only the ones this phone still needs, logic in `lib/setup.native.ts`): notifications (pop-up), camera + microphone (pop-ups, React Native's `PermissionsAndroid`), Bluetooth "Nearby devices" (optional), battery (only OnePlus/Oppo/Xiaomi/Vivo/Huawei…: opens the app's settings page with a per-brand hint + "I've done it"), full-screen ringing (Android 14+, only if off); then a **test call through the server**: `parent_start_test_call(token)` (saves this phone's push address, max one per 30 s) → `push` Edge Function kind `test_call` waits 8 s (time to lock the phone; sent in the background with `EdgeRuntime.waitUntil`, because `pg_net` only waits 5 s) → an `incoming_call` push with `call_id` `test-<id>` and name "HomeBridge test call" → the normal ringing. Answer → `_layout.tsx` sends a `test-` call to the setup screen ("All set!", `parent_answer_test_call`) instead of the call screen; Decline just stops ringing. Table `test_calls` (read: own rows only). Test `scripts/tests/test-call.sql`. **Planned for the next build:** a real battery pop-up for all phones (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, native code in `modules/call-ring`; check Google Play's rules first). Telugu/Hindi come with the language work.
- **Kiosk call history (2026-11-17, owner's request):** students may now see their **own** call history on the kiosk (the earlier rule was staff only). History button next to Log out → `app/history.tsx` → `kiosk_recent_calls(p_session_id)`: read-only, only for an open session on this kiosk, last 7 days, newest 100. Test: `scripts/tests/kiosk-history.sql`.
- **Test files (2026-11-17):** rollback SQL tests live in `scripts/tests/` (`billing.sql`, `no-direct-balance-writes.sql`, `zones.sql`, `kiosk-history.sql`); run each with `supabase db query --remote --yes -f <file>`. Long results get cut off by the CLI, so keep each result line short.

## 8. Open questions

- **Phone calls to parents without the app (idea, 2026-11-16):** a third call button that rings the parent's normal phone number (no app or internet needed). Two ways: **(A) a SIM in each kiosk**: the kiosk app becomes Android's default dialer (so lockdown can't be escaped and only the student's contacts are dialled), the kiosk reports answered/hung-up times for billing (less tamper-proof than LiveKit webhooks), incoming calls to the kiosk number must be auto-rejected, 1-to-1 only; ~1–2 weeks; almost free per minute but 100 SIMs to manage (KYC, expiring plans). **(B) a cloud phone line via LiveKit SIP** and a licensed Indian provider (Exotel / Plivo India / Knowlarity): billing stays on the server, works in conferences, no SIMs, kiosk unchanged; ~1 week + provider KYC; ~₹0.5–1.5/min (charge more tokens for these calls). Leaning to **B**. Do after Phase 9 / pilot start, alongside the SMS join link (both need an Indian telecom provider). India restricts internet calls reaching phone numbers: use a licensed provider. **Provider prices (checked 2026-11-16, confirm with a written quote before deciding):** **Plivo India** ₹0.38/min out and in (official page; an older page says ₹0.60), 30-second pulse, number ₹200/month, no plan fee, official LiveKit SIP guide, calls kept in India; **Exotel** no public rate (third-party estimates ₹0.80–1.50/min, 60-second pulse), prepaid plans from ₹9,999 for 5 months; **Knowlarity** per-agent call-centre seats ₹1,999–3,499/month with unclear per-minute rates, a poor fit for kiosks. Example: 1,000 min/month ≈ ₹580 on Plivo. **Preferred: Plivo**, Exotel as backup. **Blocker:** all of them need KYC with a certificate of incorporation + GST (an Indian business), the same as SMS/DLT and a Play Store organisation account; sort out the business entity (or partner with the college) early.
- ~~**Conference size**~~: decided 2026-11-18, at most 4 people per call (student + 3 family members), see section 7.

**Later, not now:** calling hours, maximum call length, UPI recharge.

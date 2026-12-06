# Build history (full checklist)

The detailed build checklist, moved out of CLAUDE.md on 2026-12-06 to keep that file short. CLAUDE.md section 5 has the short version with every open item; tick items there. Newer decisions and test results are in docs/decisions.md.

## Build checklist as of 2026-12-06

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

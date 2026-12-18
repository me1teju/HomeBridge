# HomeBridge: what the apps do

The product description: who uses each app, its features and screens. Moved out of CLAUDE.md on 2026-11-19 to keep that file short. Billing rules and the build checklist stay in CLAUDE.md.

## Product overview

| App | Who uses it | Platform | How it's installed |
|---|---|---|---|
| Admin app | Campus teams (operators) | Android | APK via QR code or link |
| Super app | Super users | Android | APK via QR code or link |
| Kiosk app | Students | Android only | APK, phone locked to the app |
| Parent app | Parents (up to 3 per student) | Android and iOS | Play Store and App Store |

- **Calls go out only.** Students call parents. Parents can't call the kiosk, but they can send a "Call me" notification.
- **Video:** LiveKit Cloud handles audio, video and conference calls.
- **Tokens:** 1 token = ₹1. An operator recharges them at the kiosk for cash.
- **Students and cards (2026-12-17):** every student is added with a card and gets a **roll number** made by the server (e.g. MYP01260001: campus code + academic year + counter). A lost or damaged card means adding the student again with a new card (new roll number, parents again); the old card keeps working unless the campus blocks it. Details in docs/decisions.md "Roll numbers".
- **Student login:** ID only (students type their roll number), no PIN, because each ID can only call its own linked contacts (up to 5). Since 2026-12-12 a super user can switch a kiosk to **card login** (the student's recharge card in a slot behind the phone; taking it out logs out and ends the call) or ID-or-card; ID only stays the default.
- **Roles:** many **operators** who run everything day to day (students, contacts, blocking, recharge, history, kiosks), and a few **super users** who can do all of that plus trends and analysis (built later).

---

## The four apps

### App 1: Admin app (admins + operators, Android)

**Features**
- Add students with their card (the roll number is made automatically), edit their name, delete them. Unused tokens are lost when a student is deleted.
- Add, edit and delete up to 5 contacts (parent app IDs) per student (was 3; changed 2026-11-16). Only operators and super users can link parents to students. Adding a contact costs 50 tokens.
- Recharge tokens with **three buttons only: 50, 100, 200**. No keypad.
- Save every recharge as its own entry: operator or super user name, student ID, amount, new balance and time.
- Block a student ID temporarily; block a lost or damaged card (only a super user can unblock it).
- Call history for each student (operators and super users). Parents see calls that rang them (both added later).
- Device list that shows each kiosk as active or inactive, based on its regular "still online" signal.
- Two roles: **operators** see and manage everything above; **super users** also get trends and analysis (later).

**Screens**
1. Login with **Campus ID (the campus code, e.g. MYP01) + 6-digit PIN** (one shared login per campus team; no email, no forgot password; changed 2026-11-17). Stays logged in until "Log out", or until a super user changes the PIN / blocks / removes the campus (the app re-checks every minute).
2. Students: add with a card, edit the name, delete, block, block the card, and each student's contacts (up to 5).
3. Token recharge: tap the student's card, then tap 50, 100 or 200.
4. Recharge and call history.
5. Kiosk devices: active and inactive.

### App 1b: Super app (super users, Android; added 2026-11-17)

**Features**
- Everything the admin app does (students, contacts, recharge, history, kiosks), across **all** campuses.
- **Campuses:** add a campus (Campus ID = campus code like MYP01, which never changes + name + 6-digit PIN), edit it, view or change its PIN, block or unblock it, and remove it (its kiosks are moved to another campus or left unassigned). Changing the PIN, blocking or removing logs that campus out everywhere.
- **Kiosks:** add, rename, assign to a campus, set unlock PINs, make pairing codes, switch off/on (one at a time or all of one campus's).
- **Super users:** make super users active or inactive.
- **Recharge limits (2026-12-07):** two daily limits for every campus (alert at / stop above), alerts on Home, "Allow more today" or "Keep paused" for a paused campus, and today's total on each campus page.
- Trends and analysis (later; the menu tile shows "Coming soon").

**Screens**
1. Login with **email + password**, with forgot password by emailed code. Campus logins are refused here (they use the admin app).
2. Campuses: list, add, details (PIN, block, remove).
3. Students, Recharge, History, Kiosks: same as the admin app, plus the super-user extras (campus filter in history, add kiosk, kiosk details).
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
- ~~**Call history** (added 2026-11-17): a History button at the top of the home screen opens the student's own calls of the last 7 days (who, video/audio, when, how long, tokens; missed/declined/cancelled), from any kiosk (`kiosk_recent_calls`).~~ Removed (owner, 2026-12-18): students don't want it. The server functions `kiosk_recent_calls` / `kiosk_recent_recharges` are still there, unused.
- Logout button, plus automatic logout after 2 minutes of no activity.
- ~~Languages: Telugu, Hindi and English.~~ Postponed (owner, 2026-11-19): English only for now.

**Screens**
1. Student login (ID only).
2. Contacts and token balance.
3. Call screen (video, audio, conference).
4. Notifications.

### App 3: Parent app (parents, Android + iOS)

**Features**
- **Login:** sign up or sign in when the app first opens. The user ID is the phone number, with a password. Sign-up confirms the parent's email with a code; forgot password sends a code by email. No SMS OTP (changed 2026-11-15). The app stays logged in until logout.
- **One device at a time:** logging in on a new phone logs out the old one.
- Linked to up to 3 student IDs, by an operator or super user only.
- ~~See each linked student's token balance~~ (removed from the home screen, owner's decision 2026-11-16). Since 2026-12-01 parents see nothing about tokens at all: no low-balance alerts either.
- Home screen shows **recent calls (last 7 days)**: student name, how long, date and time (`parent_recent_calls()`).
- **Incoming calls ring like a phone call**, for audio and video.
  - A call counts as missed after **45 seconds** of ringing (1 minute on 2026-11-16, back to 45 s on 2026-11-17). If the student cancels before that, the parent still gets a missed-call alert (not after Decline).
  - ~~If the app doesn't answer within 30 seconds, an SMS with the join link is also sent.~~
- ~~Parents without the app can join through the SMS link.~~ (SMS join links postponed, owner, 2026-11-19)
- "Call me" button that sends a notification to a student ID.
- Push notifications for missed calls.
- No conference option. Only students can start one.
- Logout. ~~Languages: Telugu, Hindi and English~~ (postponed, English only for now).

**Screens**
1. Login.
2. Linked students (shown when there's more than one).
3. Token balance for the selected student.
4. Notifications.
5. Incoming call and call screen.

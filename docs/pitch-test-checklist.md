# Pitch test checklist (parent app + kiosk app)

Goal: shareholders get the parent and kiosk apps for a trial. Nothing they touch should look broken or half-done.
Started 2026-12-07. Claude ticks items here as they are tested, with the phone and the date.

**Marks:** ⬜ not tested yet · ✅ works · ❌ broken (see "Problems found") · ⚠️ works but looks rough · ➖ doesn't apply to this phone
**Priority:** 🔴 a shareholder will almost surely hit it · 🟠 likely · 🟢 rare

## Test phones

| Short name | Phone | Android | Notes |
|---|---|---|---|
| OP | OnePlus CPH2491 | 16 | has NFC (Campus recharge with a card) |
| XI | Xiaomi 11i | 13 (HyperOS) | no NFC; laptop taps work (2026-12-09); app installs still need a tap on the phone |
| MO | Motorola edge 70 fusion | 17 | near-stock Android |
| SA | Samsung S21 FE (SM-G990E) | ? | One UI, "Sleeping apps" |

Test student: **QA-100** (contacts: Haranath, Keerthi, Ysrk, Balaji). Low-balance student: **LOW-1**.

---

## 0. Before the pitch (setup that decides the first impression)

| # | Check | Pri | Result |
|---|---|---|---|
| 0.1 | Every shareholder's phone number is added as a contact of a student (otherwise sign-up says the number "isn't added to any student yet") | 🔴 | ⬜ |
| 0.2 | The student(s) they'll call from have enough tokens for the whole trial (video 2.5/min) | 🔴 | ⬜ |
| 0.3 | Installing the APK from a link on a phone that has never seen it: Chrome "file might be harmful", "Install unknown apps" switch, **Google Play Protect "unsafe app" warning** (what exactly does it say, and how many taps to get through?) | 🔴 | ⚠️ SA (no app before): Chrome "File might be harmful" → Download anyway; 155 MB file named "application-6a3c4600-….apk"; Chrome doesn't offer install, parent must open Downloads and tap it; "Open with" chooser (work profile); NO Play Protect warning on this phone (Chrome already allowed to install apps here); installed in seconds |
| 0.4 | The APK links handed out are the newest builds (parent build 3, kiosk build 3); the kiosk QR in docs/kiosk-setup.md still points at an older APK | 🔴 | ⚠️ newest APKs are parent/kiosk build 3 (links in memory note); kiosk QR in docs/kiosk-setup.md still points at an older APK; see P7 (a fresh install starts on build 3's old code) |
| 0.5 | Sign-up code email arrives within a minute, and in the inbox, not spam (Gmail, Outlook, Yahoo) | 🔴 | ⬜ |
| 0.6 | Test data that looks fake is not visible to shareholders (students like "Hdvnmk", "Gsh", contacts "Hhhh", "TESTSINGH") | 🟠 | ➖ shareholders only see the student they log in as + their own contacts; odd names only show in Campus/Super apps |
| 0.7 | Call prices, "free calls" switch and contact fee are at the intended values | 🟠 | ✅ video 2.5, audio 2, free calls off, contact fee off (checked 20:43) |
| 0.8 | Ring limit (5 unanswered rings to one contact in 10 min) won't block a demo where people keep calling without answering | 🟠 | ⚠️ rule works (server test PASS); in a demo, 5 unanswered rings to one person in 10 min blocks the 6th with "isn't answering, try after…". Tell demo people to answer or decline, not ignore |
| 0.9 | Kiosk phone: paired, charged, on good Wi-Fi, screen-on, volume up, lockdown on/off as wanted | 🔴 | ⬜ |
| 0.10 | Version line at the bottom of the first screen shows the newest update on every phone | 🟢 | ❌ MO was 1 update behind; SA fresh install ran "v1.0.0" (built-in code: old 6-step setup + 8-page tour) until 2 restarts → 01a24fa4 (P7) |

---

## 1. Login, sign-up and forgot password

### 1a. Parent sign-up
| # | Check | Pri | OP | XI | MO | SA |
|---|---|---|---|---|---|---|
| 1.1 | Happy path: number + email + password → code email → code → logged in → "Get ready for calls" | 🔴 | ⬜ | ⬜ | ⬜ | ⬜ |
| 1.2 | Number that isn't any student's contact → clear message | 🔴 | ⬜ | | | |
| 1.3 | Number that already has an account → told to sign in | 🟠 | ⬜ | | | |
| 1.4 | Email already used → "Sign in" button | 🟠 | ⬜ | | | |
| 1.5 | Email typo (gmial.com, missing @, spaces before/after) → caught before sending | 🟠 | ⬜ | | | |
| 1.6 | Password under 8 / passwords don't match → message, nothing sent | 🟠 | ⬜ | | | |
| 1.7 | Wrong code, old code after "Send a new code", code with spaces pasted | 🟠 | ⬜ | | | |
| 1.8 | "Send a new code" pressed many times → rate-limit message is friendly | 🟢 | ⬜ | | | |
| 1.9 | Number typed as +91 98765 43210, 098765 43210, with spaces → 10 digits kept | 🟠 | ⬜ | | | |
| 1.10 | App closed between "code sent" and typing the code → what happens on reopen | 🟢 | ⬜ | | | |
| 1.11 | Keyboard never hides the field being typed in or the button (small phone, big font) | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |

### 1b. Parent login
| # | Check | Pri | OP | XI | MO | SA |
|---|---|---|---|---|---|---|
| 1.20 | Right number + password → home | 🔴 | ⬜ | ⬜ | ✅ (owner typed it) | ✅ Keerthi |
| 1.21 | Wrong password / unknown number → plain message (no "Edge Function returned…") | 🔴 | ✅ "Wrong password entered." / "No account found with this phone number." (MO) | | | |
| 1.22 | No internet → plain message, no endless spinner | 🟠 | ✅ "Could not log in. Please check your internet and try again." (MO) | | | |
| 1.23 | Many wrong tries → rate-limit message is friendly | 🟢 | ⬜ | | | |
| 1.24 | Log in on phone B → phone A is logged out with "You logged in on another phone" (within ~1 min / on reopen), and calls ring only on B | 🔴 | ⬜ | | | |
| 1.25 | Log out → confirm → login screen; a call to that number no longer rings this phone | 🟠 | ✅ SA: "Log out? You will not get calls on this phone…" → logged out; server cleared the phone address, a kiosk call did not ring (kiosk still rings 45 s, can't know) | | | |
| 1.26 | Stays logged in after the app is swiped away and after a phone restart | 🔴 | ⬜ | ⬜ | ⬜ | ⬜ |
| 1.27 | Language switch on the login screen (8 languages) changes the screen; the choice is kept | 🟠 | ✅ language choice kept across restarts (XI Telugu→English kept; SA picker on first launch) | | | |

### 1c. Forgot password
| # | Check | Pri | OP | XI | MO | SA |
|---|---|---|---|---|---|---|
| 1.30 | Email → code → new password → logged in; the old password no longer works | 🔴 | ⬜ | | | |
| 1.31 | Email with no account → "No account found" | 🟠 | ⬜ | | | |
| 1.32 | Wrong / expired code, mismatched new passwords | 🟠 | ⬜ | | | |
| 1.33 | "Use a different email" and "Back to sign in" | 🟢 | ⬜ | | | |
| 1.34 | Server messages are English even when the app is in Telugu (known; check it doesn't look broken) | 🟢 | ⬜ | | | |

### 1d. Delete account
| # | Check | Pri | Result |
|---|---|---|---|
| 1.40 | Wrong password → refused; right password → account gone, back to login | 🟢 | ⬜ |

### 1e. Kiosk
| # | Check | Pri | Result |
|---|---|---|---|
| 1.50 | Student ID login (QA-100), lower-case typed → still works | 🔴 | ✅ OP kiosk: "qa-100" → QA-100 |
| 1.51 | Unknown ID, blocked ID, empty → clear messages | 🔴 | ✅ unknown ID → "ID not found. Check the number on your ID card."; empty → Log in disabled (blocked ID not tested: no blocked student) |
| 1.52 | Same student logs in on a second kiosk → first kiosk goes back to login with a reason | 🟠 | ⬜ |
| 1.53 | 2 minutes without a touch → "Still there?" warning, then logout with a reason; touching keeps it alive | 🔴 | ✅ "Still there? … in 10 seconds" + "I'm still here", then logout with reason |
| 1.54 | No logout during a long call (> 2 min) | 🔴 | ✅ 7.5-min call, no logout, screen stayed on |
| 1.55 | App restarted while logged in → comes back logged in (if < 2 min) | 🟢 | ✅ reopened after the crash straight into QA Tester's home, right balance |
| 1.56 | Kiosk not paired → pairing screen makes sense; wrong pairing code message | 🟢 | ⬜ |

---

## 2. Permissions and ringing (the most important part)

### 2a. "Get ready for calls" setup (fresh install or cleared app data)
| # | Check | Pri | OP | XI | MO | SA |
|---|---|---|---|---|---|---|
| 2.1 | Setup opens once after first login; "Step 1 of N" count is right; no step skipped or repeated | 🔴 | ⬜ | ⬜ | ✅ "Step 1 of 2" (permissions + test), opened right after login | ⚠️ old code: "Step 1 of 6" (P7) |
| 2.2 | One "Allow" button shows notification, camera, microphone (and Bluetooth) pop-ups one after another | 🔴 | ⬜ | ⬜ | ✅ one Allow → 4 pop-ups in a row | ⬜ |
| 2.3 | "Don't allow" to one pop-up → second tap opens the right settings page; coming back moves on by itself | 🔴 | ⬜ | ⬜ | ✅ camera denied → "Something is still off…" → Allow → pop-up again | ⬜ |
| 2.4 | "Don't allow" twice (Android stops showing the pop-up) → settings page, not a dead button | 🟠 | ⬜ | ⬜ | ⚠️ 2nd deny → app opens App info; parent must find Permissions → Camera alone; then setup moved on by itself | ⬜ |
| 2.5 | Battery step: right page opens, the hint's words match what the phone shows | 🔴 | ⬜ | ⬜ | ⬜ | ⚠️ old setup gave no hint (P7); current Call settings hint "Tap Battery and choose Unrestricted" matches Samsung |
| 2.6 | Xiaomi lock-screen step: page opens, "I've done it" | 🔴 | ➖ | ⬜ | ➖ | ➖ |
| 2.7 | Android 14+ full-screen ringing permission step (if off) | 🟠 | ⬜ | ➖ | ⬜ | ✅ "Full screen alerts" page, moved on by itself |
| 2.8 | Test call rings and "All set!" shows after Answer | 🔴 | ⬜ | ⬜ | ✅ rang full screen 6 s after lock, "All set!" | ✅ rang full screen 8 s after lock, "All set!" |
| 2.9 | "Later" / "Skip" → home shows red "Calls may not ring" row | 🟠 | ⬜ | | | |
| 2.10 | Setup screens in Telugu/Hindi: no text cut off, buttons fit | 🟠 | ⬜ | | | |

### 2b. Call settings (home status row)
| # | Check | Pri | OP | XI | MO | SA |
|---|---|---|---|---|---|---|
| 2.20 | Green row when everything is on; red when something is off | 🔴 | ✅ | ✅ | ✅ | ✅ |
| 2.21 | Switch notifications off in Android settings → back in app → row turns red, Call settings shows "Off", "Turn on" works | 🔴 | ⬜ | ✅ red row → Off → Turn on → pop-up → green | ⬜ | ✅ red row → Off → Turn on → pop-up → "Everything is on" |
| 2.22 | Same for camera / microphone | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |

### 2c. Does it ring? (real call from the kiosk to this phone)
| # | Phone state | Pri | OP | XI | MO | SA |
|---|---|---|---|---|---|---|
| 2.30 | App open on home → in-app ringing + notification | 🔴 | ⬜ | ✅ notif + in-app card, 6 s | ✅ in-app card, ~9 s | ✅ in-app card |
| 2.31 | App in background (another app open, e.g. YouTube/WhatsApp) → heads-up ringing | 🔴 | ⬜ | ✅ Chrome open: banner in 2 s | ⬜ | ⬜ |
| 2.32 | Screen locked → full-screen ringing within ~10 s | 🔴 | ⬜ | ✅ 4 s full screen | ⬜ | ⬜ |
| 2.33 | App swiped away from recent apps | 🔴 | ⬜ | ✅ rang; VIDEO on banner started app and joined | ⬜ | ✅ swiped away 16:18, called 16:49 → full screen 5 s |
| 2.34 | Phone idle and locked 30+ min (deep sleep) | 🔴 | ⬜ | ⬜ | ⬜ | ✅ 30 min untouched + forced Doze (USB charging blocks real Doze) → rang 5 s, Answer connected |
| 2.35 | After a phone restart, app never opened | 🟠 | ⬜ | ✅ build 4: new Autostart step → restart + unlock → rang full screen in 4 s | ⬜ | ⬜ |
| 2.36 | Silent mode / vibrate / Do Not Disturb | 🟠 | ⬜ | ✅ phone on silent: full-screen + vibrate | ⬜ | ⬜ |
| 2.37 | Battery saver on | 🟠 | ➖ phones charge on USB → Android keeps battery saver off; test by hand unplugged | ⬜ | ⬜ | ⬜ |
| 2.38 | Parent is on a normal phone call / WhatsApp call → kiosk shows "on another call", still rings | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |
| 2.39 | Answer from the locked full-screen → call opens and connects (no stuck "Connecting…") | 🔴 | ⬜ | ✅ | ⬜ | ✅ from deep sleep |
| 2.40 | Decline from locked screen / notification → kiosk says "<name> is busy right now" | 🔴 | ⬜ | ✅ in-app decline → kiosk "busy", 0 tokens | ⬜ | ⬜ |
| 2.41 | Nobody answers 45 s → ringing stops on the phone, missed-call notification, kiosk "No answer" | 🔴 | ⬜ | ✅ full screen at 3 s, stopped at 47 s, "Missed call" notification | ⬜ | ⬜ |
| 2.42 | Student cancels while ringing → ringing stops at once on the phone; missed-call alert | 🔴 | ⬜ | ❌ banner case ✅ (12-07, app opened before); full-screen ringing on a locked phone kept ringing 57 s after cancel (12-09, P17) | ⬜ | ⬜ |
| 2.43 | After answering on a locked phone and hanging up, the phone is locked again (app not usable without PIN) | 🟠 | ⬜ | ⬜ | ✅ after Done the lock screen is back | ✅ locked again after Done |
| 2.44 | Ringtone volume follows the phone's ring volume; vibration | 🟢 | ⬜ | ⬜ | ⬜ | ⬜ |

---

## 3. Screens and text (kiosk + parent)

### 3a. Long names and big numbers
| # | Check | Pri | Result |
|---|---|---|---|
| 3.1 | Kiosk home: long student name ("Venkata Satya Sai Lakshmi Narasimha") with History + Log out on the same row | 🟠 | ⬜ |
| 3.2 | Kiosk contact card: long contact name and the two call buttons | 🟠 | ✅ 28-letter name wraps to 3 lines, buttons fine |
| 3.3 | Kiosk balance 0, 0.5, 2, 99999.5 tokens (big font 48) | 🟠 | ⬜ |
| 3.4 | Kiosk call top bar: long contact name, "+ Add person", conference chips with 3 long names | 🟠 | ✅ name cut with "…", Add person fits |
| 3.5 | Kiosk "Add person" list with 4 contacts + long price sentence on a small screen (does it fit without scrolling?) | 🟠 | ✅ 4 contacts + price sentence fit on OnePlus |
| 3.6 | Kiosk call history: long names, many rows, 0-second calls, an hour-long call | 🟢 | ✅ long names wrap, missed/declined in red, conference row "Nikhil, Keerthi Moto · 7.5 tokens"; Calls/Recharges tabs |
| 3.7 | Kiosk messages: many "Call me" messages; "9+" badge | 🟢 | ✅ "Keerthi Moto (Contact 2) wants to speak with you", New tag, 7-day note; idea: add a Call button on the message (P13) |
| 3.8 | Parent home: long parent name in "Hello, …", long student name in tabs (3 students), "Ask <name> to call" button | 🟠 | ✅ 4 student tabs fit (Telugu) |
| 3.9 | Parent recent calls: long names, "Today/Yesterday", missed/declined colours | 🟢 | ⬜ |
| 3.10 | Parent ringing screen (full screen + notification): long student name | 🟠 | ⬜ |
| 3.11 | Parent call screen: long name, timer over 1 hour ("60:00") | 🟢 | ⬜ |

### 3b. Phone settings that change the layout
| # | Check | Pri | OP | XI | MO | SA |
|---|---|---|---|---|---|---|
| 3.20 | Largest font size + largest display size: parent login, home, setup, call settings, call screen | 🔴 | ⬜ | ⚠️ font 1.3 + display 500: all fits; 4 student tabs cramped ("QA Tester" wraps) | ⬜ | ❌ font 1.3 + display 540 with 5 students: tab names break mid-word ("Bala/nce", "QA Te/ster", "Stu/dent") (P9); rest fits |
| 3.21 | Same for the kiosk home and call screen | 🟠 | ⬜ | | | |
| 3.22 | Dark mode on the phone: nothing becomes white-on-white / unreadable | 🟠 | ⬜ | ✅ app stays light, readable | ⬜ | ✅ SA phone in dark mode, app stays light and readable |
| 3.23 | Screen rotated to landscape (parent app; kiosk tablet-style) | 🟢 | ⬜ | | | |
| 3.24 | Gesture navigation vs 3-button bar: nothing hidden behind the bars (edge-to-edge) | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |
| 3.25 | Every parent screen in Telugu, Hindi, Tamil: no English left by mistake, no cut words | 🟠 | ✅ Hindi + Telugu home/Call settings fine (except P1 call screen) | | | |

### 3c. General polish
| # | Check | Pri | Result |
|---|---|---|---|
| 3.30 | No "Edge Function returned a non-2xx status code" or other raw error anywhere | 🔴 | ⬜ |
| 3.31 | Buttons give feedback when tapped; nothing can be double-tapped into two calls | 🟠 | ⬜ |
| 3.32 | Back button on every screen does something sensible (never exits mid-call) | 🟠 | ⬜ |
| 3.33 | App icon and name on the home screen look right ("Hello Bheta", "Hello Bheta Kiosk") | 🟢 | ✅ "Hello Bheta", "Hello Bheta Kiosk", "Hello Bheta Campus", "Hello Bheta Super" icons on XI home screen |
| 3.34 | Pull-to-refresh on parent home | 🟢 | ⬜ |

---

## 4. Calling and tokens

Expected token use at the default prices (video 2.5, audio 2 a minute; any part of a minute = a full minute, counted from when the parent joins):

| # | Call | Pri | Expected | Result |
|---|---|---|---|---|
| 4.1 | Video, answered, 0:20 | 🔴 | ✅ 0:19 → 2.5 | ⬜ |
| 4.2 | Video, answered, 1:00 exactly → 1:05 | 🔴 | −2.5 at 0:00, −5 total after 1:00 | ⬜ |
| 4.3 | Audio, answered, 2:30 | 🔴 | −6 | ⬜ |
| 4.4 | Missed (45 s), declined, cancelled while ringing | 🔴 | ✅ declined 0, cancelled 0, missed 0 | ⬜ |
| 4.5 | Parent answers at second 44 | 🟠 | billed from answer, not from ring start | ⬜ |
| 4.6 | Kiosk screen balance after the call = server balance; kiosk "tokens used" matches | 🔴 | ✅ 3:55→10, 0:19→2.5, 76 s→5, 147 s→7.5 (all exact) | ⬜ |
| 4.7 | Kiosk History shows the same tokens and length; parent "Recent calls" shows the same length | 🟠 | | ⬜ |
| 4.8 | Conference: parent A at 0:00, add parent B at 0:30, both stay to 1:10 | 🔴 | ✅ Nikhil 2 min + Keerthi 1 min = 7.5 (115.5 → 108), 5/min shown | ⬜ |
| 4.9 | Conference: B leaves and is added again | 🟠 | B's first minute charged again | ⬜ |
| 4.10 | Conference: added person declines / doesn't answer | 🟠 | ✅ 2 added people never answered → "no answer" after 45 s, 0 tokens each, call went on | ⬜ |
| 4.11 | Conference full at 3 family members → "Call is full", Add button gone | 🟠 | ✅ 1 in call + 2 ringing → "Call is full (3 family members)", + Add person hidden; back after they timed out. Title still says "Conference call" with 1 person left (cosmetic) | ⬜ |
| 4.12 | Add the same person twice quickly / add while they're ringing | 🟢 | refused, no double ring | ✅ double tap on "Call" in Add person → one invite, one ring, call fine (list buttons lock while adding) |
| 4.13 | Balance runs out mid-call (LOW-1 or a student with ~6 tokens) → warning, call ends at paid time, balance never below 0 | 🔴 | ⬜ skipped for now (owner, 2026-12-07); LOW-1 now has 30 tokens = 12 min of video | ⬜ |
| 4.14 | Balance just under one minute's price → that call button greyed (video greyed, audio still on) | 🟠 | | ⬜ |
| 4.15 | Parent's internet drops < 15 s → call continues, no extra charge | 🟠 | ✅ XI Wi-Fi off 8 s: call kept, no extra charge | ⬜ |
| 4.16 | Parent's internet drops > 15 s → parent removed, meter stops | 🟠 | ⚠️ ends ~22 s after cut, but kiosk shows nothing for ~40 s, then "<name> ended the call" (P6) | ⬜ |
| 4.17 | Parent app swiped away mid-call → call ends within seconds, meter stops | 🔴 | ⚠️ SA audio call swiped away 16:58:11 → server ended it as "parent_left" at that time, 1 min charged (no extra), but still "connected" 10 s later; settled within 30 s (kiosk silence meanwhile, like P6). During a VIDEO call the app can't be swiped away on Samsung (recents turns it into the floating window; its ✕ = P15) | ⬜ |
| 4.18 | Kiosk app killed / phone off mid-call → server ends call, parent screen ends, no endless billing | 🔴 | ✅ kiosk force-stopped 0:08 into a call → server ended it ~22 s later ("hung_up"), parent screen closed by itself, 1 min charged; parent Recent calls shows 30 sec (includes the dead ~22 s, display only) | ⬜ |
| 4.19 | Parent hangs up → kiosk shows "<name> ended the call"; kiosk hangs up → parent screen ends | 🔴 | ✅ both ways; parent screen closes within 1 s | ⬜ |
| 4.20 | Two quick taps on a call button → only one call | 🟠 | ✅ build 4: double tap → one call, normal screen, End works | ⬜ |
| 4.21 | Price changed mid-call → this call keeps its starting price | 🟢 | | ⬜ |
| 4.22 | Student logs out / times out at the end of the call → balance right | 🟢 | | ⬜ |
| 4.23 | "Call me" from parent → kiosk banner within seconds, message list, badge on home | 🔴 | ✅ SA → OP kiosk banner "Keerthi Moto asked you to call" in ~3 s; badge "1 new message"; 2nd tap → "Already sent. You can send another in 2 minutes." ⚠️ wording P11 | ⬜ |
| 4.24 | "Call me" to a student who isn't logged in → shows after login | 🟠 | ✅ sent to logged-out LOW-1 ("will see it the next time they log in"), shown at the top of Messages after login; 7-day-old ones drop off | ⬜ |
| 4.25 | Ring limit reached → kiosk message is clear | 🟢 | ✅ 6th ring in 10 min → "Can't call right now · Haranath OnePlus isn't answering. Please try again after 5:13 pm." + Back | ⬜ |
| 4.26 | Same parent rung by two kiosks at once / parent already in a call gets a second call | 🟢 | | ⬜ |

---

## 5. Call quality, black screens, stutters, other apps

| # | Check | Pri | OP | XI | MO | SA |
|---|---|---|---|---|---|---|
| 5.1 | Video both ways within 2–3 s of answering (no black remote video at start) | 🔴 | ⬜ | ✅ | ✅ | ✅ |
| 5.2 | Sound both ways, no echo, right speaker (video = loudspeaker, audio = earpiece) | 🔴 | ⬜ | ✅ audio call on earpiece ("Phone" button) | ⬜ | ✅ video on loudspeaker ("Speaker" button) |
| 5.3 | Flip camera (parent) a few times → self-view never stays black | 🟠 | ⬜ | ✅ no crash; back camera black because phone lies face-up | ⬜ | ⬜ |
| 5.4 | Camera off / mute on both sides → placeholder and mute sign show on the other side | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |
| 5.5 | Home button during a video call → small floating window; tap back → full video, buttons back | 🔴 | ⬜ | ✅ 2026-12-09 (P3 updates): floating window with live video, kiosk keeps the parent's live camera; app icon → full call, picture back in 0.3 s. A faint dark circle in the middle of the window is MIUI's own "full screen" button background (system layer, every app), not ours | ⬜ | ✅ Home → floating window with live video; tap + expand → full call, buttons + self-view OK. ❌ ✕ on the window: call continues invisibly (P15) |
| 5.6 | During a call open WhatsApp / YouTube / Camera app / Chrome, then come back → video and self-view work | 🔴 | ⬜ | ✅ 2026-12-09: Clock app over the call → floating window, kiosk keeps live video; back via the app icon → both pictures + buttons at once (0.33 s) | ⬜ | ⚠️ Camera app could not be opened (work-profile chooser); retest by hand |
| 5.7 | Lock the screen during a video call → kiosk shows "Video paused"; unlock → video comes back | 🔴 | ⬜ | ✅ kiosk shows "Video paused"; 2026-12-09 (P3 updates): PIN unlock → buttons + live video at once (picture 0.31 s after the call screen shows), kiosk gets the parent's video back in 0.63 s | ⬜ | ✅ kiosk "Video paused" while SA locked; ⚠️ after unlock buttons hidden + kiosk video dark ~10 s until a tap (P14, P3) |
| 5.8 | App icon tapped while the call is in the small window (vivo black-screen case) | 🟠 | ⬜ | ⚠️ remote video black ~5–15 s after icon tap, then recovers. ✅ 2026-12-09 after the P3 updates: picture back in 0.3 s | ⬜ | ⬜ |
| 5.9 | Incoming normal phone call during our call → what happens to sound; after it ends, our call continues | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |
| 5.10 | Bluetooth / wired earphones connected mid-call → sound moves to them | 🟢 | ⬜ | ⬜ | ⬜ | ⬜ |
| 5.11 | 10-minute video call: no freeze, no drift, phone not too hot, battery use | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |
| 5.12 | Conference with 3 parents: all videos move, no frozen tiles when the 2nd/3rd joins | 🔴 | ✅ (kiosk) | ✅ 3 phones, all videos live | ✅ | ⬜ |
| 5.13 | Wi-Fi → mobile data switch mid-call (walk out of Wi-Fi) | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |
| 5.14 | Weak network (2G/3G-like) → picture gets worse but sound continues | 🟠 | ⬜ | ⬜ | ⬜ | ⬜ |
| 5.15 | Notification shade / quick settings pulled down mid-call | 🟢 | ⬜ | ⬜ | ⬜ | ⬜ |
| 5.16 | Split screen / another app's floating window over the call | 🟢 | ⬜ | ⬜ | ⬜ | ⬜ |
| 5.17 | Second call right after the first one ends (camera released properly) | 🔴 | ✅ many calls back-to-back today; camera always came back | ⬜ | ⬜ | ⬜ |
| 5.18 | Kiosk: screen stays on for the whole call; kiosk's own video never freezes | 🔴 | ✅ screen on for 7.5 min | | | |

---

## Problems found

| # | Found | Where | What happens | Fix status |
|---|---|---|---|---|
| P10 🔴 | 2026-12-07 | Kiosk home → call button | **Double tap on Video/Audio starts 2 calls** (22 ms apart; the server ends the first as "replaced"). The kiosk is left on a **frozen call screen**: "Ringing… 0:45 left" never counts down, mic shows muted + camera off, the red End button and Back do nothing, and the idle logout never runs (a "call" is open). Only an app restart gets out. The parent's phone rang for the second call. Students WILL double-tap. | FIXED in code 2026-12-08 (kiosk home.tsx: 2nd tap within 2 s ignored; call.tsx: a 2nd call screen starts nothing and goes back; End/Back always leave once the call is ending). Retest on new kiosk build **✅ VERIFIED on kiosk build 4 (2026-12-09): double tap → 1 call, normal screen, End works.** |
| P12 🔴 | 2026-12-08 | Parent app on Xiaomi after a phone restart | **Proven cause: Xiaomi "Autostart" (Security → Autostart / "Background autostart").** Tests on XI (kiosk OP calling, app never opened by hand): restart, not yet unlocked → no ring (normal Android, same for all apps). Restart + unlocked once, **Autostart off (default) → NO ring, no notification, no missed-call alert**. Restart + unlocked once, **Autostart on → rang full screen in 3 s** (the app even started by itself after unlock). Server pushed at once every time. Left Autostart OFF as found | FIXED in code 2026-12-08 (parent: new Xiaomi step "Let calls ring after a restart" in setup + Call settings, opens Security → Background autostart, "I've done it"; 8 languages). Existing Xiaomi parents will see the red "Calls may not ring" row until they confirm. Retest on new parent build (restart → call) **✅ VERIFIED on parent build 4 (XI, 2026-12-09): red row → Turn on opens "Background autostart" → switch on → I've done it → green; restart + unlock → rang full screen in 4 s.** |
| P15 🔴 | 2026-12-08 | Parent video call in the small floating window → ✕ (close) | Window disappears but **the call keeps running invisibly**: the kiosk keeps getting the parent's live camera + microphone, minutes keep being charged (3rd minute charged after ✕). Only a collapsed "Video call · tap to go back" notification remains; on Samsung its "End call" button is hidden until the notification is pulled down. Parents will tap ✕ thinking it hides the window → privacy + money problem | open: when the floating window is dismissed (activity stopped/finishing while in picture-in-picture), end the call (same as the red End button), or at least stop camera + mic and bring the call screen back — **owner: not now (2026-12-08)** |
| P1 | 2026-12-07 | Parent app, call screen + ongoing-call notification + Delete account + "Almost done" | Always English even when the app is in Telugu/Hindi: "Connecting…", "Call ended", "Couldn't join", "Video call · 1:31", Mute / Camera / Flip / Speaker, "Video call · tap to go back to the call" | open. 3 parts: (a) app screens `app/call.tsx`, `components/CallMedia.native.tsx` labels, `app/delete-account.tsx`, `app/profile.tsx` → EAS update; (b) "Missed call from…" text in `supabase/functions/push/index.ts` (line ~256) → server only, use `parents.preferred_language`; (c) ringing screen "is calling you"/"VIDEO CALL" (`IncomingCallActivity.kt`), "Video call · Hello Bheta" (`Ringer.kt`), ongoing-call notification (`OngoingCallService.kt`) → needs a new build ("Answer"/"Decline" stay English by decision) — **owner: not now (2026-12-08)** |
| P2 | 2026-12-07 | Kiosk login screen (OP) | Kiosk name at the bottom says "Xiaomi11A" on a OnePlus; the "You were logged out because nobody touched the screen…" message stays on the first screen until someone types | open (rename kiosk in Super app before the pitch) — **owner: not now (2026-12-08)** |
| P3 | 2026-12-07 | Parent (XI), video call answered on a locked phone → Home → unlock → app icon | Back in the call, the kiosk's video is black for ~5–15 s, then comes back (low quality first). Frames were arriving (11 fps), so it's the video waking up slowly | Plan written 2026-12-09. **Fix 2026-12-09:** (1) parent: LiveKit adaptiveStream off, so the kiosk's video keeps arriving while the app is hidden/redrawn; (2) parent: no second camera restart after a screen-off pause; (3) parent + kiosk: "Connecting video…" over a video until its first picture (shown only after 0.7 s), time logged as HB-video. JS only (fingerprints match builds 4). **Sent as parent update 01a259a9 (group 435f44c1) + kiosk update 01a259aa (group f0f8e814), owner approved. ✅ VERIFIED (XI parent + OP kiosk, 2026-12-09):** Home → app icon, lock → PIN unlock, Clock app → app icon: the kiosk's picture is back 0.31–0.34 s after the call screen shows (screenshots 0.4 s after returning already show live video both ways; was 5–15 s black). "Connecting video…" never needed to show. The kiosk gets the parent's video back 0.63 s after unlock. Still to do: 3-way conference retest (needs 2 parent phones; SA + MO not available today) |
| P4 | 2026-12-07 | Parent (XI) self-view | Black self-view: the Xiaomi was in a dark room (owner) | closed, not a bug |
| P6 | 2026-12-07 | Kiosk call screen when the parent's internet drops | Parent sees "Reconnecting… your internet is slow"; the student sees nothing: silence + "V" for ~40 s, then "Venkata… ended the call" (wrong: the parent didn't hang up). Server ended it after 22 s (good), but the kiosk showed the call for 17 s more. One minute was charged during the grace | FIXED in code 2026-12-08 (kiosk CallMedia: no sound packets from a not-muted family member for 6 s → "<name>'s connection was lost. Waiting for them…", banner moved below the top bar; end screen "<name>'s connection was lost" instead of "ended the call"). The extra grace minute is server design, unchanged. Retest on new kiosk build **✅ VERIFIED (OP kiosk build 4 + XI, 2026-12-09): banner "…connection was lost. Waiting for them…" 8–12 s after the cut; end screen "Venkata Satyanarayana Nikhil's connection was lost"; 1 min = 2 tokens.** (Banner sits over the letter circle on audio calls; readable.) |
| P7 | 2026-12-07 | Parent app, any phone that installs the APK fresh (shareholders!) | An app update only takes effect on the SECOND start. MO was still on 01a24f81 (old setup with tick circles, no Call settings) until restarted twice. A fresh APK install shows the code built into build 3 (2026-12-06 13:00), older than all of today's changes | Builds started after all fixes (owner, 2026-12-08): new parent + kiosk preview builds with everything built in **Done: parent build 4 https://expo.dev/artifacts/eas/qxzIVCELumxxXLrhbEHn9cBo9V6VoPZY-exTByNFW9c.apk · kiosk build 4 https://expo.dev/artifacts/eas/GSQuxT60D0S7gO4TNcs5eeTOalFW-pyeX6I3-7nrQMs.apk (give these to shareholders). Note: P17 came after build 4, so a fresh install shows P17 only from its 2nd start — a parent build 5 would put it in from the first start.** |
| P8 | 2026-12-07 | Parent Call settings, "Show calls on the lock screen" row | When the row is already On, it still says "Your phone hides calls behind the lock screen. Tap the button…" (no button is shown). Minor wording | FIXED in code 2026-12-08 (Call settings shows the "Tap the button…" instructions only while a row is Off). Retest on new parent build **✅ VERIFIED (XI build 4): On rows show no instructions.** |
| P9 | 2026-12-07 | Parent home student tabs | With 4 students + large text the tabs get cramped. **2026-12-08, SA at normal text with 5 students (Keerthi): tabs wrap to 3 lines ("Low Balance Test", "Test Student One"), looks crowded.** Parents can have up to 5 linked students **SA large text + 5 students: names break in the middle of words ("Bala / nce", "QA Te / ster", "Stu / dent") — looks broken.** | open: a scrolling row or a dropdown instead of squeezed tabs — **owner: not now (2026-12-08)** |
| P11 | 2026-12-08 | Parent "Call me" confirmation | Says "Sent. QA Tester will see it the next time they log in at a kiosk." even when the student is logged in and sees it at once (banner in ~3 s). Minor wording | FIXED in code 2026-12-08 ("Sent. {name} will see it on the kiosk.", 8 languages). Retest on new parent build **✅ VERIFIED (XI build 4): "Sent. QA Tester will see it on the kiosk."** |
| P13 | 2026-12-08 | Kiosk Messages screen (idea, not a bug) | A "wants to speak with you" message has no Call button; the student must go back and find the contact | idea: add Video/Audio buttons on each message — **owner: not now (2026-12-08)** |
| P14 | 2026-12-08 | Parent call screen after locking + unlocking mid-call (SA, answered on the lock screen) | Back on the call after unlocking: **no buttons, no name/timer** (only the video, like the small-window look) and the kiosk's video dark for ~10 s. One tap on the screen brings everything back. A parent may think it froze and can't find End | FIXED in code 2026-12-08 (parent call.tsx: buttons shown again whenever the app comes back to the front; "small window" look only when the window is really small). Retest on new parent build **✅ VERIFIED on XI (build 4 + update): video call, lock mid-call, unlock → all buttons and live video at once, no tap needed. Samsung answered-on-lock-screen case still to retest.** |
| P16 | 2026-12-08 | Parent Call settings, "Ring on the lock screen" row on Samsung | Text says switch on "Allow full screen notifications", but Samsung's page is called "Full screen alerts" with an "Allow permission" switch. Parents look for the exact words | FIXED in code 2026-12-08 (Samsung: switch on "Allow permission" on the "Full screen alerts" page, 8 languages, setup + Call settings). Retest on new parent build |
| P17 🔴 | 2026-12-09 | Parent full-screen ringing screen when the student cancels (found while retesting build 4 on XI) | Student hangs up while the parent's LOCKED phone shows the full-screen ringing screen → the parent's phone **keeps ringing up to 60 s** (57 s measured, twice), then a missed-call alert. Server sent "stop ringing" at once (end_push_sent_at = ended_at); Android received it. Cause: with our ringing screen on top, Firebase treats the app as "open" and gives the message to `onMessage`, which is only registered once the app's screens have started; after a restart / swipe-away / Android closing the app, nobody listens and the message is lost. 2026-12-07's test passed only because the app had been opened before | FIXED in code 2026-12-09 (parent `index.ts`: `onMessage` for "call_update" registered at app start too). JS only, fingerprint unchanged (6b8340a5) → can go out as an EAS update to builds 3/4 (owner to approve) **Sent as parent EAS update 01a25997 (group af99ab74, 2026-12-09, owner approved). ✅ VERIFIED on XI: app closed in the background + locked phone + full-screen ringing → student hung up → ringing screen closed after 1 s (was 57 s).** |
| P18 | 2026-12-09 | Billing when a parent's phone dies mid-call (app killed / battery dead) | LiveKit only reports a vanished phone after its own ~20 s wait, so a minute that starts in those ~20 s is charged. Seen once (XI app killed by Android at 1:54 into a call; LiveKit reported it at 2:16; minute 3 began at 2:00 → 7.5 tokens instead of 5). Correct by the current rules (the server still counted the parent in the call). The kiosk itself noticed in ~6 s ("connection was lost") | idea for the owner, not a bug: let the kiosk's "connection lost" signal tell the server, so billing stops at that earlier moment (server + kiosk change). Expected cost today: about a 1-in-3 chance of 1 extra minute each time a parent's phone dies mid-call |
| P5 | 2026-12-07 | Super app home | Kiosks tile says "assign to zones" (should say campuses). Not in the pitch | FIXED in code 2026-12-08 ("Add, assign to campuses, …"). Reaches Super phones only with a Super EAS update (owner to approve) **Sent as Super EAS update 01a25998 (group 3d6f0611, owner approved). ✅ VERIFIED on OP: "Add, assign to campuses, …".** |

## Plan for P3 (video black for 5–15 s after coming back to a call)

What we saw: XI (answered on the lock screen → Home → unlock → app icon): the kiosk's video stayed black ~5–15 s, then came back, low quality first (180×320). Frames were arriving. On SA (lock → unlock) the kiosk's picture of the parent was dark ~10 s too.

Two separate delays, both caused on the parent's side:
1. **The kiosk's video on the parent's phone.** LiveKit's "adaptive stream" stops receiving a video while it isn't visible (app in the background) and only asks for it again when the picture is back on screen. It then waits for the kiosk to send a full new picture ("key frame") and starts at the lowest quality.
2. **The parent's own camera.** When the screen locks, the app pauses the camera (the kiosk shows "Video paused") and restarts it on return. Restarting a camera takes 1–3 s, and the kiosk again waits for a key frame.

Plan (small steps, test each on OP/XI/SA):
- Step 1, measure: add `HB-video` log lines (app back on screen → first kiosk frame drawn → first own frame sent); repeat the 3 cases (Home → icon, lock → unlock, other app → back) 3 times per phone and write down the seconds.
- Step 2, keep receiving for short trips away: `adaptiveStream: { pixelDensity: 'screen', pauseVideoInBackground: false }` in the parent `CallMedia.native.tsx`, so the kiosk video keeps flowing while the parent is briefly away (a little extra data during a call).
- Step 3, ask for a fresh picture at once on return: on `AppState` 'active' during a call, re-request the kiosk's video at high quality, so the key frame comes immediately instead of on the next scheduled one.
- Step 4, never plain black: while waiting for the first frame after a return, show the person's letter with "Connecting video…" (both apps), so it looks intentional, not broken.
- Step 5, retest the 3 cases; goal: picture back within 2 s, and never a black square without a message.
Risk: steps 2–3 touch the call video code fixed for frozen conference video in December ("Call video, don't remove" in CLAUDE.md): keep `singlePeerConnection: false` and the camera restart, and retest a 3-way conference after the change.

## Test log

| Date | What was tested | Phones | Result |
|---|---|---|---|
| 2026-12-07 | Server billing tests (billing, conference-billing/limit/reinvite, leave-grace, parent-no-balance, call-prices, ring-limit, call-join-rules, no-direct-balance-writes) | server | all PASS |
| 2026-12-07 | Real calls of the last 7 days (145): unanswered-but-charged 0, wrong minute counts 0, stuck calls 0; every balance change has a known cause | server | ✅ |
| 2026-12-07 | Video call OP kiosk (QA-100) → XI parent Nikhil, locked → answer → flip → Home (lock screen) → unlock → icon → End | OP, XI | ✅ billing exact; ⚠️ black video after return (P3) |
| 2026-12-07 | OP kiosk → XI parent: in-app ring + decline, ring over Chrome + student cancel, swiped-away app + answer from banner, 45 s no answer on locked phone, audio call (earpiece), Wi-Fi cut 8 s and 29 s | OP, XI | ✅ ringing all cases; billing exact; ⚠️ P6 |
| 2026-12-07 | MO login errors + fresh setup (deny camera twice), test call; conference OP kiosk → XI + MO | OP, XI, MO | ✅ conference video + billing exact; ⚠️ P7 (old update until 2 restarts) |
| 2026-12-07 | Large text, dark mode, Hindi (XI); notifications off → red row → Turn on (XI); LOW-1 7.5-min call (charged 8 min = 20, exact); double tap on kiosk call button | OP, XI, MO | ❌ P10 kiosk stuck after double tap |
| 2026-12-07 | **Stopped here (owner).** Still to do: 4.13 out-of-tokens (LOW-1 has 30), "Call me" 4.23/4.24, idle logout 1.53, battery saver 2.37, 30-min deep sleep 2.34, after restart 2.35, OnePlus + Motorola ringing cases (2.31–2.42), phone call during our call 5.9, PiP / other apps 5.5–5.6 on MO+OP, APK install from link 0.3 (Samsung), email-code tests (1.1, 1.7, 1.30, 1.32, 0.5) | | |
| 2026-12-08 | Fresh install from the parent APK link on SA (no app before) → old setup 6 steps → test call → version check | SA | ⚠️ install OK, no Play Protect warning; P7 proven |
| 2026-12-08 | Call me (SA → OP kiosk) + repeat limit, kiosk idle logout, Samsung swiped away + locked (deep-sleep test running), Xiaomi restart test | OP, XI, SA | ✅ Call me + idle; ❌ P12 Xiaomi silent after restart |
| 2026-12-08 | Samsung: swiped away + 30 min + forced deep sleep → rang 5 s, answered, connected; lock/unlock mid-call; billing 76 s = 5 tokens (108 → 103) | OP, SA | ✅ deep sleep; ⚠️ P14 |
| 2026-12-08 | Samsung multitasking: floating window (Home), expand back, ✕ on the window, End call from the notification; billing 147 s = 7.5 (103 → 95.5) | OP, SA | ✅ floating window + return; ❌ P15 ✕ keeps call running |
| 2026-12-08 | Swipe-away mid audio call (SA), kiosk force-stopped mid-call, kiosk restart after crash, Call me to a logged-out student, call-full rules with 2 unanswered adds | OP, SA | ✅ (swipe-away settles in ≤30 s, P6-like silence) |
| 2026-12-08 17:06 | **Paused (OnePlus in use).** Still to do: 4.25 ring-limit message on the kiosk; 2.38 + 5.9 parent on a normal/WhatsApp call (needs a real phone call); 5.10 Bluetooth earphones (by hand); 2.37 battery saver (by hand, unplugged); 4.13 out of tokens (owner skipped); 4.21 price change mid-call (needs owner OK, it changes every campus); email-code tests (1.1, 1.7, 1.30, 1.32, 0.5); Motorola + Xiaomi reconnect; restore OnePlus "stay awake" setting (svc power stayon false) | | |
| 2026-12-08 17:18 | Ring-limit message, wrong student ID, Samsung Call settings + notification Turn on, Samsung large text, logout stops ringing, double tap in Add person, billing 33 s = 2.5 (78.5 → 76). OnePlus "stay awake" restored. **End of this session.** Still open: 2.38/5.9 normal or WhatsApp call during ours (needs a real phone call), 5.10 Bluetooth + 2.37 battery saver (by hand, unplugged), 4.13 out of tokens (owner skipped), 4.21 price change mid-call (changes every campus, needs owner OK), email-code tests 1.1/1.7/1.30/1.32/0.5, Motorola + Xiaomi retests (both disconnected), 1.24 check the Motorola was logged out when Keerthi logged in on SA | | |
| 2026-12-09 | Builds 4 installed (kiosk on OP, parent on OP + XI, logins kept). Retests: P12 ✅ (Autostart step opens Xiaomi's page; restart → rang in 4 s), P8 ✅ (no instructions on On rows), P10 ✅ (double tap = 1 call). New: P17 (ringing screen ignores cancel) | OP, XI | fix in code, needs EAS update |
| 2026-12-09 12:25 | Retests on builds 4: P6 ✅, P11 ✅ (plus P10, P12, P8 earlier). Paused: OnePlus in use (Truecaller after a phone call). Still to retest: P14 (lock/unlock mid-call), P16 (needs Samsung), P17 (needs the EAS update), P5 (Super update) | OP, XI | |
| 2026-12-09 12:35 | EAS updates sent (owner approved): parent 01a25997 (P17), Super 01a25998 (P5). Verified: P17 ✅ (1 s), P14 ✅ (XI), P5 ✅. Still open: P16 + P14 Samsung case (need the Samsung connected) | OP, XI | |
| 2026-12-09 13:11 | P3 updates loaded (XI parent "v1.0.0 · 01a259a9", OP kiosk "v1.0.0 · 01a259aa"). Video calls OP kiosk (QA-100) → XI Nikhil (answered in the app): Home → icon, lock → PIN unlock, Clock app → icon, MIUI floating-window menu. Billing: 265.8 s → 5 min = 12.5 (64 → 51.5); dropped call 136 s → 3 min = 7.5 | OP, XI | ✅ P3 verified (picture back ≤ 0.35 s, was 5–15 s); ✅ P14 again on XI. ⚠️ One call dropped because of my own test step: a key press sent while the Xiaomi's screen was off made Android declare the parent app "not responding" and MIUI closed it. Not an app bug (no person can press a key on a dark screen); the kiosk handled it right ("connection was lost", then ended and billed as of LiveKit's report). New: P18 (idea). Floating-window circle = MIUI's own button, not ours |

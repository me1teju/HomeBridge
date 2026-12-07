# Parent phone test checklist

Goal: calls from the kiosk must ring on every parent's phone, and the "Get ready for calls" setup must be easy on every brand.
Each brand changes Android's settings screens, so we test each brand once and write down **what the screens actually say**.
When a screen's wording differs from our hint, fix the hint in `batteryHint()` (`apps/parent/src/lib/setup.native.ts`) and send an EAS Update.

## How to test one phone (about 15 minutes)

Use a phone with the latest parent app (release-style build). Write the results in the table below.

**A. Phone details**
- Brand, model, Android version (Settings → About phone), and the skin's name (One UI, HyperOS, Funtouch/OriginOS, ColorOS, OxygenOS, Realme UI, HiOS…)

**B. Setup (fresh install, or "Fix now" on the home screen)**
1. How many steps does it show? (Step 1 of N)
2. Notifications: Android pop-up, or a settings page? Did it move on by itself when you came back?
3. Camera + microphone: two pop-ups, both allowed?
4. Bluetooth (optional): pop-up?
5. Battery (only on OnePlus/Oppo/Realme/Xiaomi/vivo/Huawei/Honor): **write the exact words** on the battery page (e.g. "Unrestricted / Optimized / Restricted"). Does our hint match?
6. Ring on lock screen (Android 14+ only, if switched off): what does the settings page say?
7. No step skipped, no step repeated?

**C. Ringing (use "Make a test call", then lock the phone)**
| Situation | How |
|---|---|
| Phone locked, app recently used | Ring my phone → lock → wait |
| App swiped away from recent apps | Swipe HomeBridge away, then start a real call from the kiosk |
| Phone idle 30+ minutes (deep sleep) | Leave it locked 30 min, then call from the kiosk |
| After a restart | Restart the phone, don't open the app, call from the kiosk |
| Silent / Do Not Disturb on | Does it still ring or at least show? |

For each one: did it ring? How many seconds? Full-screen ringing or just a banner? Did Answer open the call?

**D. In a real call**: video both ways, sound both ways, flip camera, Bluetooth earphones if available.

## Phones to cover (most common in India first)

| Brand | Skin | Battery step asked? | Status |
|---|---|---|---|
| Samsung (Galaxy A/M/F) | One UI | No (check "Sleeping apps"!) | **tested** Galaxy M11 (rings fine right after use; idle test still to do) |
| Xiaomi / Redmi / POCO | HyperOS / MIUI | Yes | **tested** Redmi Note 11 Pro+ (needs lock-screen switches, see results) |
| vivo / iQOO | Funtouch / OriginOS | Yes | **tested** I2018 |
| Oppo / Realme | ColorOS / Realme UI | Yes | to test |
| OnePlus | OxygenOS | Yes | **partly tested** CPH2491 |
| Motorola | near-stock Android | No | **tested** edge 70 fusion |
| Google Pixel | stock Android | No | to test |
| Nothing / CMF | Nothing OS | No | to test |
| Tecno / Infinix / itel | HiOS / XOS | No (probably should be) | to test |
| Lava, Nokia/HMD | near-stock | No | to test |
| Honor / Huawei | MagicOS / EMUI | Yes | rare in India, low priority |
| iPhone | iOS | — | later (iPhone ringing not built yet) |

Old, cheap phones on Android 9–11 are worth one test too (some parents will have them).

## Results

| Date | Phone (Android) | Setup steps | Battery page wording | Locked ring | Swiped away | 30 min idle | After restart | Notes |
|---|---|---|---|---|---|---|---|---|
| 2026-11-19 | vivo I2018 (13) | 4 of 4, no skips (after fix) | Unrestricted / Optimized / Restricted | ✅ ~7 s, full screen | ? | ? | ? | Notification pop-up not shown, settings page opened instead (works). Hint said "Allow high background power usage": fixed to mention "Unrestricted". |
| 2026-11-19 | Motorola edge 70 fusion (17) | 4 of 4, no skips | (no battery step) | ✅ ~9 s, full screen | ? | ? | ? | Not on the strict-battery list: check if 30-min idle still rings. |
| 2026-11-19 | Xiaomi Redmi Note 11 Pro+ 5G 21091116I (13, HyperOS 1.0) | done by hand (laptop can't tap on Xiaomi) | App info → "Battery saver" → "No restrictions" (hint matches). No "Autostart" switch on this version. | ❌ by default: only a small lock-screen notification, Answer/Decline hidden behind ⌄. ✅ full screen after switching on 2 hidden switches (see notes) | ? | ? | ? | **Xiaomi "Other permissions" page: "Show on Lock screen" and "Open new windows while running in the background" are OFF by default and our setup doesn't ask for them.** Also "Pause app activity if unused" is ON by default (could stop notifications after months unused). Unlocked phone: banner at top, tap → full screen (same as others). Laptop setup: needs "Install via USB" + "USB debugging (Security settings)", Mi account + SIM, screen on during install. |
| 2026-11-19 | Samsung Galaxy M11 SM-M115F (12, One UI 4.1) | 3 of 3 (camera, Bluetooth, test), no skips; no notification step (Android 12 has no notification pop-up, on by default) | (no battery step) App info → Battery: Unrestricted / **Optimised** (default) / Restricted | ✅ ~8 s, full screen | ? | ? | ? | Laptop can tap on Samsung (easy to test). "Remove permissions if app is unused" is ON by default. Samsung puts apps nobody opens for a few days into "Sleeping apps", so Samsung now gets the battery step (same day): setup showed "Let calls ring on time", "Unrestricted" was detected by Android itself and the step moved on by itself; locked test call rang full screen in ~7 s; home screen has no warning. **30-min idle / several-days test still matters most here**. |
| 2026-11-19 | OnePlus CPH2491 (16) | (already set up; phone blocks resetting permissions from the laptop) | ? (check by hand) | ✅ ~8 s, full screen | ? | ? | ? | Battery is not "unrestricted" by Android's own check, but the app counts the step as done once the page was opened. |

## Bugs found by this checklist
- 2026-11-19: setup skipped the step after any pop-up or settings page (camera and battery were never asked). Fixed in `app/setup.tsx`, sent by EAS Update the same day.
- 2026-11-19: Xiaomi shows calls on a locked phone only as a small notification unless "Show on Lock screen" and "Open new windows while running in the background" are on (App info → Other permissions). Setup doesn't ask for them yet. The page opens directly with `adb shell am start -a miui.intent.action.APP_PERM_EDITOR -e extra_pkgname com.homebridge.parent` (tested), so the app can open it too. **Added the same day** as the Xiaomi setup step "Show calls on the lock screen": it sometimes lands one page above ("Other permissions >"), so the text says to tap that; it counts as done only after "I've done it". Retested by hand: switches on → locked phone rang full screen in 6 s. Warning for testers: switches changed from the laptop (`adb shell appops set`) are not shown by Xiaomi's settings page (it showed green ticks while they were off), so change them only by hand on the phone.

## Ringing while the parent app is open (checked 2026-12-07, Xiaomi 11i, parent build 3, Telugu)
- App open on home: rings as the top notification ("<name> · Audio call · DECLINE / ANSWER") **and** a green in-app ringing banner with red/green buttons; the in-app red button declines (call ends "declined").
- App open on Call settings → Test call screen: rings as the top notification; DECLINE there declines.
- Phone locked: full-screen ringing screen (IncomingCallActivity) within ~4 s.
- Earlier "didn't ring" report was a test mistake (checked only for the full-screen screen / English text), not a bug. Also seen: parent Nikhil has an old iPhone VoIP address saved, but it is not used (it no longer matches his Android address).


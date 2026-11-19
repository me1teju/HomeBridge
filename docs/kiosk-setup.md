# Setting up a kiosk phone (lockdown)

This turns an Android phone into a locked HomeBridge kiosk: it runs only the kiosk app, students can't reach
settings, notifications, Wi-Fi or the power menu, and it starts HomeBridge by itself after a reboot or crash.

You do this **once per phone**. It takes about 15 minutes.

## What you need

- An Android phone (Android 9 or newer) that you are allowed to **wipe completely**.
- A USB cable and the PC.
- **adb** on the PC (Google's "Android SDK Platform-Tools", a small free download):
  <https://dl.google.com/android/repository/platform-tools-latest-windows.zip>. Unzip it to `C:\`, so that
  `C:\platform-tools\adb.exe` exists. (If Windows' "Extract All" made `C:\platform-tools\platform-tools\adb.exe`,
  use that folder in step 7 instead.) Don't type the ```` ``` ```` lines below: they only mark the commands.
- The kiosk app (APK) from the latest EAS build (Expo website → project `kiosk` → Builds → Install).
- An unlock PIN for this kiosk, set by a super user in the admin app (Kiosks → the kiosk → "Unlock PIN" → Set PIN).

## Steps

1. **Factory reset** the phone (Settings → System → Reset → Erase all data).
2. During the first-start setup, **connect to Wi-Fi but skip adding a Google account**.
   (Android refuses to make an app "Device Owner" if any account is on the phone.)
3. Turn on **Developer options**: Settings → About phone → tap **Build number** 7 times.
4. Turn on **USB debugging**: Settings → System → Developer options → USB debugging.
5. Install the kiosk APK on the phone (open the EAS install link in the phone's browser).
   **Don't open the app yet.**
6. Connect the phone to the PC with the cable. On the phone, allow "USB debugging" for this PC.
7. On the PC, in PowerShell:

   ```
   cd C:\platform-tools
   .\adb devices
   .\adb shell dpm set-device-owner com.homebridge.kiosk/expo.modules.kiosklock.KioskAdminReceiver
   .\adb shell pm grant com.homebridge.kiosk android.permission.CAMERA
   .\adb shell pm grant com.homebridge.kiosk android.permission.RECORD_AUDIO
   ```

   It should say `Success: Device owner set to package com.homebridge.kiosk`.
   If it says there are accounts on the device, go back to step 1.
   The two `pm grant` lines give the app the camera and microphone **before the first call**. Without them
   Android asks in the middle of the first call, and that call can go wrong (phone test run, 2026-11-19).
   Check: Settings → Apps → HomeBridge Kiosk → Permissions shows Camera and Microphone as allowed.
8. Open the HomeBridge Kiosk app. It locks the phone straight away.
9. Pair it: a super user makes a pairing code in the admin app (Kiosks → the kiosk → "Kiosk phone" → Make pairing code), and you type it on the phone.
10. Wait about a minute (the kiosk fetches its unlock PIN), then test the unlock below.

## Unlocking a kiosk (operators)

- On the student login screen, **tap the word "HomeBridge" 5 times quickly** (on the "No connection" or "This kiosk
  is switched off" screen, tap that title 5 times). A PIN pad opens. Type the kiosk's unlock PIN.
- The PIN only works once the kiosk is paired and has been online at least once after a super user set the PIN.
- The PIN works **without internet** too (the kiosk keeps a scrambled copy, refreshed every minute).
- 5 wrong PINs → wait 1 minute.
- An orange **"Unlocked for maintenance"** bar appears with **Wi-Fi**, **Settings** and **Lock again**.
  USB debugging (adb) also works again while unlocked.
- Press **Lock again** when done. A restart or reboot always comes back locked.
- Every unlock is logged on the server (`kiosk_unlocks`).

## Giving a phone back (no longer a kiosk)

Unlock it, press **More → Remove kiosk setup**. The lockdown ends and the app is no longer Device Owner (you may
still want to factory reset it). The phone **stays paired** to its kiosk on the server, so students can still log in;
switch the kiosk off in the admin app if it shouldn't be used.

Android may keep HomeBridge as the **default home app**: change it in Settings → Apps → Choose default apps →
Home app (e.g. "One UI Home" on Samsung).

**To make it a kiosk again** (tested on a Samsung, 2026-11-16): no factory reset needed, as long as there are still
no accounts on the phone. Plug it in and run the step 7 command once:

```
C:\platform-tools\adb.exe shell dpm set-device-owner com.homebridge.kiosk/expo.modules.kiosklock.KioskAdminReceiver
```

It should say `Success`. (Running it a second time gives "device owner is already set": that's harmless.) Then
close and reopen the app, or reboot. If it refuses because of accounts, remove them; if it still refuses, factory
reset and start from step 1.

## Updating the kiosk app

**Real kiosks use the standalone app** (EAS build profile `preview`; it needs no laptop). Use the test app
(`development`) only on a test kiosk.

**Small fixes arrive by themselves** (EAS Update, since 2026-11-18): a standalone kiosk checks every 30 minutes,
downloads a new update in the background, and restarts into it (a couple of seconds) once nobody has been logged in
for a minute and it isn't unlocked. Nothing to do on the phone.

**A new APK is needed only when the app's phone code changes** (a new package with native code, `app.json`
permissions/plugins, our `modules/`). Unlock it, then install the new APK (open the EAS install link from the phone's browser via Settings or the
maintenance Wi-Fi screen, or `adb install -r <file>.apk` from the PC while unlocked). Press **Lock again** after.

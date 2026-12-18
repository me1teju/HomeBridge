# Setting up a kiosk phone (lockdown)

This turns an Android phone into a locked HomeBridge kiosk: it runs only the kiosk app, students can't reach
settings, notifications, Wi-Fi or the power menu, and it starts HomeBridge by itself after a reboot or crash.

You do this **once per phone**. It takes about 15 minutes.

**Which way?** Try the QR code first. **Moto G Play 2026 (our planned kiosk phone) can't use the QR code**: use the
phone-to-phone way (no laptop) or the laptop way.

**Before opening the kiosk app for the first time, check the phone is on Wi-Fi** (Wi-Fi icon at the top). The app
locks the phone as soon as it opens; an unpaired kiosk without internet has no way out except a factory reset from
the recovery screen (Power + Volume down → Recovery mode → hold Power, tap Volume up → Wipe data). From the next kiosk
build, a never-paired kiosk shows a **Connect to Wi-Fi** button on its pairing and "No connection" screens (2026-12-18).

## Easiest way: QR code (from kiosk build 0373d8bc, 2026-12-01; APK link updated to build 5c49be74 (12-Dec, card login), 2026-12-18)

**The printed/shown QR picture must be made again from the text below** whenever the APK link changes. An old
picture installs the older kiosk app. The 2026-12-18 picture is `kiosk-setup-qr.png` in the project folder (outside
the repo).

No laptop or cable needed, and it works on Xiaomi phones, which refuse the laptop method. Android 9 or newer.

**Doesn't work on phones without Android's setup helper app (ManagedProvisioning)**, e.g. the AT&T Moto G Play 2026
(Android 16, build W1WNS36.18-114-1, checked 2026-12-18): it scans the code, then shows a white screen or "Couldn't set
up your device". Before buying a new model in bulk, try the QR on one phone. With adb you can check directly:
`adb shell cmd package resolve-activity --brief -a android.app.action.PROVISION_MANAGED_DEVICE_FROM_TRUSTED_SOURCE`
answers "No activity found" on such phones.

1. **Factory reset** the phone. Don't add any account.
2. On the very first welcome screen ("Hi there" / "Welcome"), **tap the same empty spot 6 times**. A QR scanner
   opens (some phones first download a scanner: connect to Wi-Fi when asked).
3. **Scan the setup QR code** (the page `kiosk-setup-qr.html`; the code inside is shown below). Connect to Wi-Fi if
   asked. The phone downloads Hello Bheta Kiosk, makes it the phone's boss (Device Owner), allows its camera and
   microphone, and opens it when setup finishes. It locks straight away.
4. Pair it (step 9 below) and test the unlock (step 10).

If the phone says the download failed or "can't set up device", the APK link in the code may have expired (Expo
keeps build files for a limited time) or the app was rebuilt with a different signing key: make a new code.

The QR code holds this text (component, APK link, the SHA-256 of the app's signing certificate in base64url, and
"keep the phone's own apps"):

```
{"android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME":"com.homebridge.kiosk/expo.modules.kiosklock.KioskAdminReceiver",
 "android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION":"https://api.expo.dev/v2/artifacts/eas/ix5AVaiPsKovrNRK3jyagcTNb0tF9dVs6z4hM9iNtkE",
 "android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM":"FUpgpkL5DrovUvvCPH81aKk8u8KYIeJrCu8kPs1SJeY",
 "android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED":true}
```

The signing checksum stays the same for every kiosk build (same EAS key); only the APK link changes. Before the
pilot, host the APK on our own website so the link doesn't expire.

## Super app way, no laptop (Super app build 5 or newer; tested 2026-12-18: Xiaomi 11i as the Super phone, Moto G Play 2026 as the kiosk)

The Super app does the phone-to-phone way below by itself: no Bugjaeger, no APK to download by hand, no command
to type.

1. Prepare the kiosk phone as in steps 1–2 below (factory reset, Wi-Fi, **no accounts**, USB debugging on).
2. Connect the super user's phone and the kiosk phone with a USB-C cable.
3. Super app → **Kiosks** → **Set up a kiosk phone (USB cable)** → **Start**. The first time, the Super app downloads the
   kiosk app (about 160 MB, use Wi-Fi) and keeps it for the next phones. It refuses any file not signed with our key.
4. Tap **OK** when the Super app asks to use the USB device, and on the kiosk phone tick **Always allow** and tap
   **Allow**.
5. It checks the phone (no accounts, no other managing app), installs the app, makes it Device Owner and checks the
   internet. Every step shows a tick, or a plain-English problem with **Try again**.
6. Unplug, check Wi-Fi, open Hello Bheta Kiosk, pair it and set its unlock PIN.

**After every new kiosk build**, put the new APK link in `KIOSK_APP` (`apps/super/src/lib/kioskSetup.ts`) and send a
Super app EAS Update, or new kiosks get the older app. The code: `apps/super/modules/kiosk-setup` (a small adb client
over USB) and `apps/super/src/app/kiosks/setup-phone.tsx`.

## Phone-to-phone way, no laptop (Bugjaeger; tested on Moto G Play 2026, 2026-12-18)

Does the same as the laptop way below, from a second Android phone (the "setup phone"). About 10 minutes per kiosk.

**Once, on the setup phone:**
- Install **Bugjaeger** from the Play Store (the free version is enough).
- Download the kiosk APK in its browser (**download, don't install**):
  `https://expo.dev/artifacts/eas/ix5AVaiPsKovrNRK3jyagcTNb0tF9dVs6z4hM9iNtkE.apk` (build 5c49be74, 156 MB; after a
  new kiosk build, download the new APK, or the old app gets installed).
- A **USB-C to USB-C cable** (or an OTG adapter on the setup phone's end).

**Per kiosk phone:**
1. **Factory reset**. During setup, **connect to Wi-Fi** and **skip the Google account** (and any other account).
2. Settings → About phone → tap **Build number** 7 times → Settings → System → Developer options → **USB debugging** on.
3. Connect the two phones with the cable. Open Bugjaeger and allow it to use the USB device. On the kiosk phone, tick
   **Always allow** and tap **Allow** for USB debugging. (Nothing happens? Turn the cable round.)
4. Bugjaeger → **Packages** tab → **+** → choose the downloaded APK. **Wait until it has finished** and "Hello Bheta
   Kiosk" appears in the Packages list.
5. Bugjaeger → **Commands** tab → the round blue **< >** button (bottom right) opens a command line. Run:

   ```
   dpm set-device-owner com.homebridge.kiosk/expo.modules.kiosklock.KioskAdminReceiver
   ```

   The reply **must** say `Success: Device owner set to package com.homebridge.kiosk…`.
   - `Unknown admin` → the install hadn't finished: wait, then run it again.
   - Anything about accounts → an account is on the phone: remove it, or factory reset.
   - Anything else → screenshot it and ask.

   This one command is enough: the app gives itself camera and microphone when it locks (no `pm grant` needed).
6. Unplug. **Check the Wi-Fi icon**, then open Hello Bheta Kiosk: it locks straight away.
7. Pair it and set its unlock PIN (steps 9–10 below).

## The laptop way (adb)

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
   The two `pm grant` lines give the app the camera and microphone **before the first call** (from build 0373d8bc
   the app also does this itself when it locks, so they are only a safety net). Without them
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


## Card login (optional, per kiosk, 2026-12-12)

Students can log in with their student card (the recharge card) instead of typing their ID.

1. Use a kiosk phone **with NFC**, running a kiosk app build from 2026-12-12 or later.
2. Fit a card slot so the card sits against the back of the phone, right over its NFC spot (it differs per phone model: test with a card in the Campus app first).
3. NFC must be on in the phone's settings. If it is off, the login screen says so and shows a "Switch on NFC" button.
4. In the Super app: Kiosks → the kiosk → **How students log in** → "ID or card" (both work) or "Card only".
   The kiosk switches within a minute.
5. With a card login, taking the card out logs the student out and ends a running call.

**To go back to the old way:** choose "ID only" on the same page. Nothing else is needed.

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

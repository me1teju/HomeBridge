# Building the apps

| App | Folder | Android ID | Platforms |
|---|---|---|---|
| Hello Bheta (parents) | `apps/parent` | `com.hellobheta.parent` | Android, iOS |
| Hello Bheta Campus | `apps/admin` | `com.hellobheta.admin` | Android |
| Hello Bheta Super | `apps/super` | `com.hellobheta.superadmin` | Android |
| Student web app (kiosks) | `apps/student-web` | | Browser ([how](../apps/student-web/README.md)) |
| Kiosk (old, still Supabase) | `apps/kiosk` | | Android |

The Android and iOS apps use Expo SDK 58. Each app is installed and built on its own (there is no root `package.json`).

## Before building

1. **The server address.** Each app needs `EXPO_PUBLIC_API_URL` (public, built into the app):
   - local development: `apps/<app>/.env`, copied from `.env.example`;
   - EAS builds: the EAS **preview** and **production** environments (`eas env:create`); `.env` files are not uploaded;
   - it must be `https://` in release builds (Android blocks plain `http`).
2. **The server must be running** (`docs/SERVER.md`). Apps built from this branch do not work against Supabase, and everyone signs in again.
3. These builds are **version 2.0.0** with a new update fingerprint, so `eas update` from this branch cannot reach phones that still run the Supabase build. The next install on a phone needs a full build.

## Android on your own computer

Needs Node 22 or newer, JDK 17 and the Android SDK.

Ubuntu:

```bash
sudo apt install openjdk-17-jdk
```

Then install the SDK with [Android Studio](https://developer.android.com/studio), or the [command-line tools](https://developer.android.com/studio#command-line-tools-only), set `ANDROID_HOME` to it, and accept Google's licences:

```bash
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses
```

The project asks for compile SDK 37, build tools 37.0.0 and NDK 27.1.12297006; Gradle (9.4.1, included) downloads what is missing once the licences are accepted.

Build one app:

```bash
cd apps/admin && npm ci && npx expo prebuild --platform android --no-install
```

```bash
cd apps/admin/android && ./gradlew assembleRelease
```

The APK is in `android/app/build/outputs/apk/release/`. It is signed with the debug key: fine for testing, not for the Play Store. `android/` is generated and git-ignored; delete it any time. `prebuild` also rewrites the `android`/`ios` scripts in `package.json`: undo those lines.

`adb install -r <file>.apk` installs it on a phone with USB debugging on.

## Android in the cloud (EAS)

The builds used until now. Each costs build credit; check with `npx eas-cli account:usage teju_mamidi --non-interactive`.

```bash
cd apps/admin && npx eas-cli build -p android --profile preview --non-interactive
```

Use `preview` for an installable APK. `apps/parent` also has `production` (an app bundle for the Play Store).

## Test builds that talk to your laptop

`apps/parent`, `apps/admin` and `apps/super` have a `laptop-test` profile: an installable APK with the code built in, pointing at a test server on your network.

1. Set `EXPO_PUBLIC_API_URL` in that profile (in the app's `eas.json`) to your laptop's address.
2. In the app's folder: `npx eas-cli build -p android --profile laptop-test --non-interactive`

Android refuses plain `http` in release builds. The profile sets `HB_ALLOW_HTTP=1`, and `app.config.js` then allows it for that build only; every other profile is unchanged. The address is built into the app, so a new address needs a new build.

These builds replace the installed app of the same name, and must never go to real users.

## iOS (parent app only)

iOS can't be built on Linux or Windows. Either:

- **EAS:** `npx eas-cli build -p ios --profile ios-simulator` builds for the Mac simulator without an Apple account; `--profile production` needs an Apple Developer account ($99 a year).
- **A Mac with Xcode:** `npx expo prebuild --platform ios && cd ios && pod install`, then open `HelloBheta.xcworkspace`.

## Let GitHub build them

`.github/workflows/ci.yml` runs on every push: server tests, client tests, and each app's typecheck and JavaScript bundle. **Actions → CI → Run workflow** also builds the three Android APKs (downloadable from the run) and the parent app for the iOS simulator. It needs the branch on a GitHub repository you can write to; it has not been run yet.

## Checks without a phone

```bash
cd apps/admin && npx tsc --noEmit && npm test
```

```bash
cd apps/admin && EXPO_PUBLIC_API_URL=https://example.invalid npx expo export --platform android --output-dir /tmp/admin-export
```

Never run `npx expo lint` or `npm run lint` (they install ESLint and edit `package.json`).

Native parts (NFC card reader, ringing, kiosk lockdown, USB kiosk setup, iOS CallKit) can only be checked on real devices; see `docs/phone-test-checklist.md`.

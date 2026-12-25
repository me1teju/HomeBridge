# Try the new system with a real phone

Your laptop is the server and the kiosk; an Android phone is the parent. Everything is test data: nothing touches the live system.

```mermaid
flowchart LR
    subgraph laptop["Your laptop"]
      web["Student web app<br/>(browser)"] --> server["HomeBridge server<br/>+ database"]
      lk["Call server<br/>(LiveKit)"] --> server
    end
    phone["Android phone<br/>(parent app)"] -->|home Wi-Fi| server
    web <-->|video and sound| lk
    phone <-->|video and sound| lk
```

The phone and the laptop must be on the same Wi-Fi. Run all commands from the project's top folder.

## Start again (after the first time)

Once the app is on the phone and the firewall rules are added, this is all it takes, from the project's top folder:

1. Terminal 1: `node scripts/dev-test/run.mjs` (leave it open).
2. Terminal 2: `cd apps/parent && npx expo start --dev-client --port 8092` (leave it open).
3. Laptop: http://localhost:5175. If it asks for a pairing code, type the one from terminal 1, then the student ID.
4. Phone: open Hello Bheta, enter the address from terminal 1, log in.

To stop: Ctrl+C in both terminals. The test data is kept.

## 1. Start the test server

```bash
node scripts/dev-test/run.mjs
```

Leave that window open. It prints a **pairing code** and writes the test logins to `infra/.devtest/LOGINS.md`.

It needs `infra/.env` (see [SERVER.md](SERVER.md)), Postgres, Rust, Node 22+, `npm ci` done in `apps/student-web` and `apps/parent`, and `livekit-server` in `infra/.tools/` (download the Linux file from [LiveKit releases](https://github.com/livekit/livekit/releases)). The last one is already there on this laptop.

## 2. Student side, on the laptop

1. Open http://localhost:5175 in Chrome.
2. Type the pairing code. It lasts 10 minutes; `node scripts/dev-test/run.mjs code` gives a new one.
3. Allow the camera and microphone.
4. Type the student ID (roll number) from `LOGINS.md`.

## 3. Parent app, on the phone

### Build the app (once)

This uses Expo's cloud and build credit. The account must be a member of the Expo project `teju_mamidi/parent`; if the build says you have no permission, ask its owner to invite you.

```bash
cd apps/parent && npx eas-cli login
```

```bash
cd apps/parent && npx eas-cli build -p android --profile development --non-interactive
```

When it finishes, open the link it prints **on the phone**, download the APK and install it (allow "install unknown apps" when asked). It is called "Hello Bheta".

The **development** build loads the app's code from your laptop, so changes to the code or the server address need no new build.

### Let the phone reach the laptop (once)

The test server prints two `sudo ufw allow …` commands. Run both. They open the test ports to your own Wi-Fi only.

### Run it

In a second window:

```bash
cd apps/parent && npx expo start --dev-client --port 8092
```

On the phone, open Hello Bheta, choose **Enter URL manually** and type the address the test server printed (like `http://192.168.29.239:8092`). Then log in with the parent phone number and password from `LOGINS.md`. Go through the "Get ready for calls" screens.

## 4. What to try

Keep the parent app **open on the phone** for these.

| Do this | You should see |
|---|---|
| Laptop: tap a video call to Amma | The phone shows the call within about 5 seconds |
| Phone: answer | Picture and sound on both |
| Watch the laptop | The token balance drops 2.5 at the start of each video minute |
| End the call | Both sides close |
| Audio call | 2 tokens a minute |
| Call and don't answer | "Missed" after 45 seconds, nothing charged |
| Phone: "Call me" | A message on the laptop |
| Turn the phone's Wi-Fi off during a call | The call ends after about 15 seconds |

Use headphones on one side, or the two devices howl.

## 5. Ringing when the app is closed

This needs Google's push service (Firebase).

1. Open the [Firebase console](https://console.firebase.google.com), project **homebridge2-cfc36**.
2. Project settings → Service accounts → **Generate new private key**.
3. Save the file as `infra/.devtest/firebase-service-account.json`. It is a secret: don't share or commit it.
4. Stop the test server (Ctrl+C) and start it again.

With a development build, ringing while the app is closed may not work, because the app has to reach your laptop to start. Trust only a **preview** (release) build for that, and a preview build needs the server online with `https` ([PRODUCTION.md](PRODUCTION.md)).

## If something fails

| Problem | Fix |
|---|---|
| Phone can't open the address | Same Wi-Fi? Firewall commands run? Guest Wi-Fi often blocks devices from seeing each other |
| It worked yesterday, not today | The laptop's address changed. Restart both windows and use the new address |
| "Port … is already in use" | It is already running in another window |
| Call connects but no picture or sound | Run the second firewall command (the `udp` one) |
| Start again from nothing | Ctrl+C, then `node scripts/dev-test/run.mjs reset` |

Logs are in `infra/.devtest/` (`server.log`, `livekit.log`, `student-web.log`).

## What this does not test

The production server, release builds, iPhone, the Raspberry Pi hardware and weak networks. See [CUTOVER.md](CUTOVER.md) for the checks before going live.

# Test the new system on your own network

Your laptop is the server. The student page runs on the laptop or on a Raspberry Pi, and an Android phone is the parent. Everything is test data: nothing touches the live system.

```mermaid
flowchart LR
    subgraph wifi["One ordinary Wi-Fi network"]
      subgraph laptop["Your laptop"]
        server["HomeBridge server<br/>+ database"]
        lk["Call server (LiveKit)"]
      end
      student["Student page<br/>(laptop browser or Raspberry Pi)"]
      phone["Parent app<br/>(Android phone)"]
    end
    student -->|"sign in, start call"| server
    phone -->|"sign in, answer"| server
    student <-->|video and sound| lk
    phone <-->|video and sound| lk
```

## The network rule, first

**The laptop, the Pi and the parent phone must all join the same Wi-Fi as ordinary devices.**

Do not use the parent phone's own hotspot for this. The phone that shares a hotspot can sign in, but **calls connect with no sound or picture**: its audio and video leave through its other connection and never reach the laptop. A second phone joined to that hotspot works.

Guest Wi-Fi often stops devices from seeing each other, so avoid it.

Run all commands from the project's top folder.

## Start again (after the first time)

1. Laptop: `node scripts/dev-test/run.mjs` (leave it open). Note the address it prints.
2. Student page: on the laptop open http://localhost:5175. On a Pi see [Raspberry Pi](#raspberry-pi-as-the-student-screen).
3. Parent phone: open Hello Bheta and sign in.

To stop: Ctrl+C. The test data is kept.

## 1. Start the test server

```bash
node scripts/dev-test/run.mjs
```

Leave that window open. It prints a **pairing code** and writes the test logins to `infra/.devtest/LOGINS.md`. The parent password contains a space: type it exactly.

It needs:

- `infra/.env` (see [SERVER.md](SERVER.md))
- Postgres, Rust, Node 22+
- `npm ci` done in `apps/student-web` and `apps/parent`
- `livekit-server` in `infra/.tools/` (the Linux file from [LiveKit releases](https://github.com/livekit/livekit/releases))

If your laptop's firewall is on, run the two `sudo ufw allow …` lines the script prints. They open the test ports to your own Wi-Fi only.

## 2. Student side

### On the laptop

1. Open http://localhost:5175 in Chrome.
2. Type the pairing code. It lasts 10 minutes; `node scripts/dev-test/run.mjs code` gives a new one.
3. Type the student ID (roll number) from `LOGINS.md`.
4. Allow the camera and microphone when asked.

Use `localhost`, not the laptop's address: a browser blocks the microphone on a plain `http` address.

### Raspberry Pi as the student screen

The page runs on the Pi and talks to the server on your laptop. Once, on the Pi:

```bash
sudo apt-get update && sudo apt-get install -y nodejs npm git
```

```bash
git clone --depth 1 https://github.com/me1teju/HomeBridge.git ~/hello-bheta
```

Then, and again after every restart of the Pi (use your laptop's address):

```bash
~/hello-bheta/scripts/raspberry-pi/student-web-on-pi.sh http://192.168.1.20:8080
```

Open http://localhost:5175 in Chromium on the Pi and sign in as above.

- Plug in a USB webcam with a microphone.
- Without a headset or speaker, sound plays only through an HDMI screen that has speakers.
- To make the Pi start straight into the page instead, see [RASPBERRY-PI.md](RASPBERRY-PI.md).

## 3. Parent app

Pick one of two builds. Both use Expo's cloud and build credit, and the account must be a member of the Expo project `teju_mamidi/parent`.

| Build | What it needs when running | Use it for |
|---|---|---|
| **Test build** (`laptop-test`) | only the server | trying calls like a real app |
| **Development build** | a second terminal serving the app's code | changing the app's code |

### Test build

1. In `apps/parent/eas.json`, under `laptop-test`, set `EXPO_PUBLIC_API_URL` to your laptop's address, for example `http://192.168.1.20:8080`.
2. Build:

```bash
cd apps/parent && npx eas-cli build -p android --profile laptop-test --non-interactive
```

3. Open the link it prints **on the phone**, install the APK and sign in.

This build allows plain `http` (see [BUILD.md](BUILD.md)). Never give it to real users.

### Development build

```bash
cd apps/parent && npx eas-cli build -p android --profile development --non-interactive
```

Install it, then in a second terminal:

```bash
cd apps/parent && npx expo start --dev-client --port 8092
```

On the phone choose **Enter URL manually** and type `http://<laptop address>:8092`.

## 4. Make a call

1. Phone: stay on the app's **home screen**, screen on.
2. Student page: tap a video call to the parent.
3. Phone: a card saying the student is calling appears. Answer within 45 seconds.

| Do this | You should see |
|---|---|
| Answer | Picture and sound on both |
| Watch the student page | The balance drops 2.5 at the start of each video minute, 2 for audio |
| End the call | Both sides close |
| Call and don't answer | "Missed" after 45 seconds, nothing charged |
| Phone: "Call me" | A message on the student page |

Use headphones on one side, or the two devices howl.

## 5. Ringing with sound

Without Google's push service the phone **does not ring aloud**: the call is only a card on the home screen.

1. Open the [Firebase console](https://console.firebase.google.com) and your project.
2. Project settings → Service accounts → **Generate new private key**.
3. Save it as `infra/.devtest/firebase-service-account.json`. It is a secret: don't share or commit it.
4. Stop the test server and start it again.

This step has not been tried yet with the test build.

## If something fails

| Problem | Cause and fix |
|---|---|
| "Check your internet" when signing in | The phone can't reach the server. In the phone's browser open `http://<laptop address>:8080/readyz`; it should show `{"ok":true}` |
| Sign-in works, but a call has no sound or picture | The phone is the one sharing the hotspot (see the network rule), or a firewall blocks the `udp` ports |
| It worked earlier, not now | The laptop's address changed. Restart the server, rerun the Pi script with the new address, and use a new test build |
| "Port … is already in use" | The server is already running in another window |
| The Pi stops answering | On the laptop: `ping <Pi address>`. Turn the Pi's Wi-Fi off and on. See [Wi-Fi on the Pi](RASPBERRY-PI.md#wi-fi-on-the-pi) |
| Start again from nothing | Ctrl+C, then `node scripts/dev-test/run.mjs reset` |

The server's logs are in `infra/.devtest/` (`server.log`, `livekit.log`, `student-web.log`). In `livekit.log`, `participant active` means that side's audio and video connected.

## What this does not test

A public server, phones outside your network, store builds, iPhone, card readers and touch screens. See [PRODUCTION.md](PRODUCTION.md) and [CUTOVER.md](CUTOVER.md).

**A phone on another network can't use a server on your laptop.** For that the server has to run on a public machine with an `https` address ([PRODUCTION.md](PRODUCTION.md)).

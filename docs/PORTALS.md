# Student portal and parent portal

The two things families touch. Both talk to the Hello Bheta server ([SERVER.md](SERVER.md)).

| | Student portal | Parent portal |
|---|---|---|
| What | a web page on the kiosk (`apps/student-web`) | a phone app, Android and iPhone (`apps/parent`) |
| Who signs in | a student, with their **RFID card** or **student ID** | a parent, with **phone number + password** |
| Can | call their contacts (up to 5), read "Call me" messages, see balance | answer calls, send "Call me", see recent calls |
| Never | receive calls | see tokens, balance or roll numbers |

```mermaid
sequenceDiagram
    participant S as Student portal
    participant A as Server
    participant P as Parent app
    Note over S,A: Device enrolled once by the campus (not a student login)
    S->>A: card number or student ID
    A-->>S: name, balance, contacts
    S->>A: start call (video or audio)
    A-->>P: ring
    P->>A: answer
    Note over S,P: audio and video go through LiveKit
    A->>A: take tokens at the start of each connected minute
    S->>A: end
```

## Student portal

### Signing in

There is **no password and no passkey** for students. Two ways, chosen per kiosk in the Super app (Kiosks → the kiosk → **Student login**):

| Setting | Card tap | Typed ID |
|---|---|---|
| ID only | no | yes |
| Card only | yes | no |
| ID or card | yes | yes |

- **Card:** tap it on the reader. No button to press.
- **ID:** type the roll number, for example `MYP01260001`. On a touch screen the keys are on the page; elsewhere press "Show on-screen keys".
- Students are logged out after 2 idle minutes.

**Card only is the safer choice for real use.** Roll numbers count up, so someone can guess another student's ID. The server allows 30 logins per kiosk in 10 minutes, which slows that down but does not stop it.

### Enrolling a kiosk (once, by the campus)

The server must know which campus a screen belongs to, or anyone on the internet could try student IDs. So each computer is registered one time with an 8-digit code:

- with the [Raspberry Pi script](RASPBERRY-PI.md), give `--pair-code` and nothing is typed on the screen;
- anywhere else, open the page and type the code, or open `https://<address>/#pair=<code>`.

Students never see this again. Operator screen: tap "Hello Bheta" five times, then the kiosk's unlock PIN.

### Run and publish

```bash
cd apps/student-web && npm ci && npm run dev
```

```bash
cd apps/student-web && npm test && VITE_API_URL=https://api.example.com npm run build
```

`dist/` is plain files for any static host. `https` is required. `public/_headers` sets the security headers on Cloudflare Pages; other hosts need the same ones. Add the page's address to the server's `CORS_ORIGINS`.

| Setting | Where | Meaning |
|---|---|---|
| `VITE_API_URL` | build time | the server's address. Empty when page and server share one |
| `HB_SERVER` | development | where `npm run dev` forwards `/v1` |

Everything starting `VITE_` is readable by anyone: put no secrets there.

## Parent portal

### Signing up and in

1. The campus adds the parent's phone number to a student (Campus app).
2. The parent installs the app, chooses a language, and signs up with **that number**, an email and a password. A 6-digit code arrives by email.
3. Later: phone number + password. "Forgot password" sends an email code.

One phone at a time: signing in on a new phone signs out the old one. The phone number itself is not verified by SMS (an accepted choice, see [decisions.md](decisions.md)), so campuses should ask parents to sign up soon after their number is added.

### Ringing

After signing in, the app walks through the permissions calls need. The top of the home screen says **Calls are ready** or **Calls may not ring**; tap it to fix and to make a test call. Some Android brands need the battery setting it names. Ringing while the app is closed needs Firebase on the server, and must be checked on a `preview` or `production` build.

### Run and build

| Setting | Where | Meaning |
|---|---|---|
| `EXPO_PUBLIC_API_URL` | `apps/parent/.env` locally; EAS environment for builds | the server's address (`https` in release builds) |

Building: [BUILD.md](BUILD.md). Trying it with a laptop and a phone: [TESTING.md](TESTING.md). `google-services.json` in the app folder is Firebase's public app file; the Firebase **service account** is a secret and lives only on the server.

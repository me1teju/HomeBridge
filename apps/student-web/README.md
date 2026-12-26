# Student web app

The kiosk in a browser: students log in and call their family. Vite + SolidJS + TypeScript + Tailwind + LiveKit, talking to the new server (`docs/SERVER.md`). It replaces `apps/kiosk`, which stays as the fallback and still uses Supabase.

## Run it

Start the server first, then:

```bash
cd apps/student-web && npm ci && npm run dev
```

Open http://localhost:5175. `npm run dev` forwards `/v1` to the server at `HB_SERVER` (default `http://127.0.0.1:8080`). A new kiosk asks for a pairing code: Super app → Kiosks → the kiosk → "Make pairing code".

```bash
cd apps/student-web && npm test && npm run build
```

## Put it online

`npm run build` makes a folder of plain files, `dist/`; any static host serves it.

- **HTTPS is required** (browsers block the camera and microphone without it).
- Set `VITE_API_URL` at build time to the server's address, and add the page's address to the server's `CORS_ORIGINS`. Leave `VITE_API_URL` empty if page and server share one address.

## Set up a kiosk computer

On a Raspberry Pi one script does it all: [docs/RASPBERRY-PI.md](../../docs/RASPBERRY-PI.md). Otherwise:

- Open the page in Chrome's kiosk mode: `google-chrome --kiosk --autoplay-policy=no-user-gesture-required https://<address>`
- **Don't use `--incognito`:** the kiosk would forget its pairing at every restart.
- Allow camera and microphone for the address ahead of time (Chrome policies `VideoCaptureAllowedUrls` and `AudioCaptureAllowedUrls`), or answer the browser's question during pairing.
- A web page can't lock the computer. Locking is the job of the operating system or a kiosk browser.
- Operator screen: tap "Hello Bheta" five times, then the kiosk's unlock PIN.

## Student cards

- **USB card reader (recommended):** it must type the card's number in **hex**, in the same order the Campus app records it, followed by Enter. Many readers are set to decimal when bought, so test one before buying more.
- **Phone or tablet NFC (Chrome on Android):** Chrome only reads [NDEF-formatted cards](https://developer.chrome.com/docs/capabilities/nfc), so ordinary student cards will probably not work.

## What differs from the Android kiosk

- Taking a card away **does not** log the student out: readers can't report it. Log out, or the 2-minute timer, does.
- Student history was already removed; there is no "Switch on Wi-Fi" or lockdown screen.
- If the kiosk can't join a call or has no microphone, the call ends at once and says why.

## Not tried yet

Real kiosk hardware: a touch screen, a card reader, a handset, a phone as the other side, and a weak network.

# The HomeBridge server

The new backend (`backend/`, Rust) on a plain PostgreSQL 17 database. It replaces Supabase for the parent, Campus, Super and student web apps.

```mermaid
flowchart LR
    apps["Parent, Campus, Super apps"] -->|HTTPS /v1| cf["Cloudflare"]
    web["Student web app (kiosks)"] -->|HTTPS + WebSocket| cf
    cf -->|adds cf-connecting-ip| api["hb-api"]
    lk["LiveKit Cloud"] -->|webhook| cf
    api -->|logs in as hb_app| db[("PostgreSQL 17")]
    api -->|rooms, passes| lk
    api -->|FCM, APNs| push["Phones"]
    api -->|SMTP| mail["Email codes"]
    subgraph trusted["Your server"]
      api
      db
    end
```

## How permissions work

The business rules are the database functions that ran on Supabase, unchanged (billing, cards, roll numbers, campus isolation, rate limits). The server logs in as `hb_app`, which has no rights on that data itself. For each request it switches to `anon`, `authenticated` or `service_role`, sets the caller's id in `request.jwt.claims`, and calls the function or runs the query. Row level security and function grants decide the rest.

## Run it on your computer

1. Database and settings:

```bash
cp infra/.env.example infra/.env
```

Fill the values in `infra/.env` (the comments say how to generate each).

2. Either with Docker:

```bash
docker compose -f infra/docker-compose.yml --profile server up -d --build --wait
```

or without (needs Rust 1.94+ and a Postgres on port 5433, e.g. `infra/dev-postgres.sh`):

```bash
cd backend && set -a && . ../infra/.env && set +a
MIGRATION_DATABASE_URL="$DATABASE_URL" cargo run -p hb-api -- migrate
```

```bash
cd backend && set -a && . ../infra/.env && set +a
DATABASE_URL="postgres://hb_app:$HB_APP_PASSWORD@127.0.0.1:5433/homebridge" cargo run -p hb-api
```

3. The first super user (the password is read from the environment, never typed on the command line):

```bash
cd backend && set -a && . ../infra/.env && set +a && read -rs SUPER_USER_PASSWORD && export SUPER_USER_PASSWORD
DATABASE_URL="postgres://hb_app:$HB_APP_PASSWORD@127.0.0.1:5433/homebridge" cargo run -p hb-api -- create-super-user you@example.com "Your Name"
```

4. Check: `curl http://127.0.0.1:8080/readyz` answers `{"ok":true}`.

The database can also be set up by hand from one file, `database/homebridge-postgres.sql` (see its first lines); `hb-api migrate` afterwards then has nothing to do.

## Settings

| Variable | Needed | What it is |
|---|---|---|
| `DATABASE_URL` | yes | the server's login: `hb_app` |
| `MIGRATION_DATABASE_URL`, `HB_APP_PASSWORD` | `migrate` only | the database owner's login; the password to give `hb_app` |
| `JWT_SECRET` | yes | signs access tokens (32+ random characters) |
| `OTP_PEPPER` | yes | keys the hashes of emailed codes (32+) |
| `ZONE_PIN_MASTER_KEY` | yes | encrypts campus PINs in the database (32+). Losing it means resetting every PIN |
| `SECRETBOX_KEY_B64` | yes | encrypts authenticator secrets: `openssl rand -base64 32` |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | yes | from LiveKit Cloud (Mumbai) |
| `CORS_ORIGINS` | web | e.g. `https://hellobheta.com` (the account deletion page) and the student web app |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | for sign-up | Google Workspace: `smtp.gmail.com` with an app password |
| `FIREBASE_SERVICE_ACCOUNT_B64` | for push | base64 of the Firebase service account JSON. Without it pushes wait in the queue |
| `APNS_KEY_P8_B64`, `APNS_KEY_ID`, `APNS_TEAM_ID` | iPhone ringing | without them iPhones get Firebase pushes |
| `BIND_ADDR` | no | default `0.0.0.0:8080` |

## Going to production

- **Cloudflare in front, and only Cloudflare.** Rate limits trust the `cf-connecting-ip` header. If the server is reachable directly, anyone can forge it.
- **TLS** terminates at Cloudflare or a reverse proxy (a `Caddyfile` is not written yet).
- **LiveKit webhook:** `https://api.hellobheta.com/v1/webhooks/livekit`, events `participant_joined`, `participant_left`, `participant_connection_aborted`, `room_finished`.
- **Google Play:** declare the full-screen intent permission (calling app).
- **Backups:** nightly `pg_dump` or your provider's point-in-time recovery. Keep the four keys above with them: without `ZONE_PIN_MASTER_KEY` and `SECRETBOX_KEY_B64` a restored database can't read PINs or authenticators.
- **Not written yet:** moving the live data from Supabase (accounts, campus PIN re-encryption, sequences). Until then the current apps on Supabase stay in use.

## What runs in the background

Every 5 s: missed rings, per-minute charging, then closing finished rooms. As they are queued (and every second): pushes. 02:30 India time: balance check and clearing old rows. If one of these jobs stops, the server exits so that it is restarted.

## Tests

```bash
set -a && . infra/.env && set +a && cd backend && cargo test --workspace
```

The tests create their own databases. They include every rule test of the Supabase system (`scripts/tests/*.sql`). Load test: `cargo test --release -p hb-api --test load -- --ignored --nocapture`.

`scripts/migrate-from-supabase/` compares this database with the Supabase one (`build-reference-db.sh`, `run-sql-tests.sh`, `compare-schema.sh`).

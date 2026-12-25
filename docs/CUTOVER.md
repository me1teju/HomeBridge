# Switching from Supabase to the new server

One quiet night, with nobody calling. Plan for about an hour. Every command runs on the new server, in `/opt/hello-bheta`.

```mermaid
flowchart TD
    a["Kiosks off, no calls"] --> b["Freeze Supabase"]
    b --> c["Export"]
    c --> d["Import (all or nothing)"]
    d -->|"mismatch: nothing kept"| u["Unfreeze, turn kiosks on,<br/>try another night"]
    d --> e["Point LiveKit at the new server"]
    e --> f["Test with your own phones"]
    f -->|"fails"| r["Roll back: unfreeze,<br/>LiveKit back, kiosks on"]
    f -->|"all pass"| g{{"GO: hand out apps and kiosks<br/>No easy way back after this"}}
```

## Before the night

**Do not start until every line is ticked.**

- [ ] The server is set up and its checks pass ([PRODUCTION.md](PRODUCTION.md)), including the visitor-address check and one backup with a restore check.
- [ ] **Phone test done** on the new server with test accounts: parent app rings when closed and locked (Android, and iPhone if used), billing, Campus card recharge, Super sign-in. None of this has been done yet.
- [ ] A kiosk computer or tablet with the web page, tried with its card reader and handset.
- [ ] Apps built at version 2.0.0 (parent, Campus, Super). Cloud builds cost build credit. Parents need the new app: old ones stop working at the switch.
- [ ] Every super user has an authenticator app ready: their second step is **not** moved and must be set up again.
- [ ] The privacy page (`website/privacy.html`) still names Supabase: update it if required.
- [ ] Campuses and parents know the night.
- [ ] **Practice run** (below) passed within the last week.

### Practice run

It copies the real data into a spare database on the new server. Supabase is only read.

You need the Supabase database address: dashboard → **Connect** → session pooler, with your database password. Run these in one terminal:

```bash
cd /opt/hello-bheta && set -a && . infra/production/.env && set +a
read -rsp 'Supabase database address: ' SUPABASE_DB_URL && export SUPABASE_DB_URL
```

```bash
scripts/migrate-from-supabase/export-from-supabase.sh ~/hb-practice
```

```bash
docker compose -f infra/production/docker-compose.yml exec postgres createdb -U postgres practice
psql "postgres://postgres:$POSTGRES_PASSWORD@127.0.0.1:5432/practice" -v ON_ERROR_STOP=1 -q -f database/homebridge-postgres.sql
TARGET_DB_URL="postgres://postgres:$POSTGRES_PASSWORD@127.0.0.1:5432/practice" scripts/migrate-from-supabase/import-into-server.sh ~/hb-practice
```

It must end with `Moved: every row count and money total matches`. Anything else: fix it before the night (the message names what differs). Then remove the copy, which holds real personal data:

```bash
docker compose -f infra/production/docker-compose.yml exec postgres dropdb -U postgres --force practice && rm -rf ~/hb-practice
```

## The night

Prepare the terminal as in the practice run (the two `cd`/`read` lines).

**1. Stop new calls.** In the old Super app, switch off every kiosk. Wait five minutes for running calls to end.

**2. Freeze Supabase.** From now on it takes no changes; the old apps say the system is moving.

```bash
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -1 -f scripts/migrate-from-supabase/freeze-supabase.sql
```

**3. Export.** It refuses if a call is still running.

```bash
scripts/migrate-from-supabase/export-from-supabase.sh ~/hb-export
```

**4. Import** into the real database, which must be empty. After the phone test it isn't, so empty it first. **These commands delete the whole database: only ever before the switch.**

```bash
docker compose -f infra/production/docker-compose.yml stop api tunnel
docker compose -f infra/production/docker-compose.yml exec postgres dropdb -U postgres --force homebridge
docker compose -f infra/production/docker-compose.yml exec postgres createdb -U postgres homebridge
docker compose -f infra/production/docker-compose.yml run --rm migrate
```

```bash
TARGET_DB_URL="postgres://postgres:$POSTGRES_PASSWORD@127.0.0.1:5432/homebridge" scripts/migrate-from-supabase/import-into-server.sh ~/hb-export
```

```bash
docker compose -f infra/production/docker-compose.yml up -d --wait
```

**5. LiveKit.** In LiveKit Cloud → Settings → Webhooks: **remove** the Supabase address and add `https://api.hellobheta.com/v1/webhooks/livekit`, signed with the same API key as in `.env`.

**6. Publish the account-deletion page** (`website/`), which now talks to the new server.

**7. Test, with your own phones**, before anyone else gets anything:

- [ ] Super app: sign in with the old password, **set up the authenticator straight away**.
- [ ] Campus app: sign in with the old Campus ID and PIN.
- [ ] A test student: recharge 50 with their card, then Undo.
- [ ] Kiosk: pair it (Super app → Kiosks → make a pairing code), log in, call your own phone as a test parent: it rings, you answer, tokens come off, hang up.
- [ ] "Call me" from the parent app pops up on the kiosk.
- [ ] Super app → Balance check: no differences.

Any failure you can't fix quickly: **roll back** (below).

**8. Go.** Hand out the apps, pair the kiosks. Delete the export, which holds password hashes and the PIN key:

```bash
rm -rf ~/hb-export
```

## Rolling back

**Before anyone has used the new system** (no real recharge, call or new student), nothing is lost:

```bash
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -1 -f scripts/migrate-from-supabase/unfreeze-supabase.sql
```

Then put the Supabase webhook back in LiveKit, and switch the kiosks on in the old Super app.

**After real use** the new records exist only on the new server: going back loses them, including money taken at campuses. Prefer fixing forward. If you must go back, first list what happened since the switch (Super app → History) and enter it again by hand in the old system.

## The two weeks after

- **Leave Supabase frozen.** An unfrozen old database lets old apps write to it, and the two systems drift apart.
- Don't delete the Supabase project, `supabase/` or `apps/kiosk/` until 14 days have passed without trouble.
- Daily for a week: the uptime checker, server messages, Balance check, and that last night's backup exists.
- The old Android kiosk app only works with Supabase: keep those phones off, or replace them.

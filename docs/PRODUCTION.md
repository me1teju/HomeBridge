# Setting up the production server

One small Linux server runs the database and the Rust server. Cloudflare is the only way in; LiveKit Cloud carries the calls; Cloudflare Pages serves the kiosk web page.

```mermaid
flowchart LR
    phones["Parent, Campus,<br/>Super apps"] -->|HTTPS| cf["Cloudflare<br/>api.hellobheta.com"]
    kiosk["Kiosk browser"] -->|loads page| pages["Cloudflare Pages<br/>kiosk.hellobheta.com"]
    kiosk -->|HTTPS + WebSocket| cf
    lk["LiveKit Cloud"] -->|webhook| cf
    subgraph server["Your server (no open ports)"]
      tunnel["cloudflared"] --> api["hb-api"] --> db[("PostgreSQL 17")]
      cron["nightly backup.sh"] --> db
    end
    cf <-->|tunnel, opened from inside| tunnel
    cron -->|BACKUP_COPY| away["Copy kept elsewhere"]
    kiosk <-->|audio, video| lk
    phones <-->|audio, video| lk
```

Moving the live data and switching over is a separate step: [CUTOVER.md](CUTOVER.md).

## The whole path, in order

```mermaid
flowchart TD
    a["1. Server online (sections 1-4)"] --> b["2. Test campus, student, kiosk<br/>with a test LiveKit project"]
    b --> c["3. Kiosk web page online (section 5)"]
    c --> d["4. One Raspberry Pi set up and called from"]
    d --> e["5. Parent, Campus, Super apps built (preview)<br/>and tried on real phones"]
    e -->|"anything fails"| x["Fix first. Do not switch over"]
    e --> f["6. Backups and a restore check (section 6)"]
    f --> g["7. Switch over (CUTOVER.md)"]
    g --> h["8. Store builds and pilot with 5-10 kiosks"]
```

**Not yet proven, so test before real families rely on it:** ringing on a closed phone, a Raspberry Pi, the data move on live data, weak mobile networks, and iPhone.

### Before going live: safety list

- [ ] Secrets exist only in `infra/production/.env` on the server (and your safe copy). Nothing secret is committed: the repository is **public**.
- [ ] No server port is open to the internet; only Cloudflare reaches it.
- [ ] Every super user has set up an authenticator; campus PINs are not `123456` or similar.
- [ ] Kiosks set to **Card only** (typed roll numbers can be guessed).
- [ ] LiveKit: separate keys for testing and for live.
- [ ] Firebase and Google Cloud: the app keys in `google-services.json` restricted to your app IDs.
- [ ] Backups are copied to a second place, and one restore has been checked.
- [ ] Cloudflare: a rate-limiting rule on `/v1/auth/*` as a second line of defence.


## You need

| | |
|---|---|
| A Linux server in India (Mumbai) | Assumed enough for the pilot: 2 CPUs, 4 GB memory, 40 GB disk. Load has not been measured on such a machine |
| `hellobheta.com` in Cloudflare | DNS must be managed there for the tunnel and Pages |
| LiveKit Cloud | the existing project **for the switch-over**, and a second project **for testing before it** ([why](CUTOVER.md#before-the-night)). Start with the test project's URL, key and secret |
| Firebase service account file | for ringing and messages |
| Google Workspace app password | for email codes |
| Apple APNs key | only for iPhone ringing |

## 1. The server

Install Docker with the compose plugin, `git` and the Postgres client (`postgresql-client`, version 15 or newer). Turn on automatic security updates. Allow SSH only; nothing else needs to be reachable.

Put the code in `/opt/hello-bheta` (clone the repository; the branch must be on GitHub, or arrive as a `git bundle` file).

## 2. Secrets

```bash
cd /opt/hello-bheta && ./infra/production/make-secrets.sh
```

Then fill the lines under "you fill these" in `infra/production/.env`. Put quotes around any value with spaces (Google app passwords have them). **Keep a copy of that file somewhere safe, away from the backups.** Without its keys a restored database can't read campus PINs or authenticator codes.

## 3. The Cloudflare tunnel

In Cloudflare: Zero Trust → Networks → Tunnels → create a tunnel (type "Cloudflared").

1. Copy the token (the long `eyJ…` text) into `CLOUDFLARE_TUNNEL_TOKEN`. Anyone with it can run your tunnel.
2. Add a public hostname: `api.hellobheta.com` → service `http://api:8080`.

## 4. Start

```bash
cd /opt/hello-bheta && docker compose -f infra/production/docker-compose.yml up -d --build --wait
```

Check from your own computer:

```bash
curl https://api.hellobheta.com/readyz
```

It answers `{"ok":true}`.

**Check that the server sees real visitor addresses** (the rate limits depend on it). Run the first command from your computer, the second on the server:

```bash
curl -X POST https://api.hellobheta.com/v1/auth/parent/login -H 'content-type: application/json' -d '{"phone":"0000000000","password":"not-a-password"}'
```

```bash
docker compose -f infra/production/docker-compose.yml exec postgres psql -U postgres -d homebridge -c "select key from login_attempts order by id desc limit 2"
```

The keys must contain **your** internet address. If they say `unknown`, stop: every visitor would share one limit.

### A super user for testing

On a server with no data yet, make one, then create a test campus, student and kiosk with the Super and Campus apps. All of it is deleted on the night.

```bash
read -rsp 'Password for the test super user: ' SUPER_USER_PASSWORD && export SUPER_USER_PASSWORD
docker compose -f infra/production/docker-compose.yml run --rm -e SUPER_USER_PASSWORD api hb-api create-super-user you@example.com "Your Name"
```

Every super user has to set up an authenticator app at first sign-in. If someone loses theirs:

```bash
docker compose -f infra/production/docker-compose.yml exec postgres psql -U postgres -d homebridge -c "delete from mfa_factors where user_id = (select id from users where email = 'them@example.com')"
```

## 5. The kiosk web page

```bash
cd apps/student-web && npm ci && VITE_API_URL=https://api.hellobheta.com npm run build
```

Cloudflare → Workers & Pages → Create → Pages → **Upload assets**: upload the `apps/student-web/dist` folder, then give the project the custom domain `kiosk.hellobheta.com`. Then set up each booth: [RASPBERRY-PI.md](RASPBERRY-PI.md) (any other computer: [apps/student-web/README.md](../apps/student-web/README.md)). What students and parents do: [PORTALS.md](PORTALS.md).

## 6. Backups

Every night at 01:30 India time (`crontab -e` as root, server clock in UTC):

```bash
0 20 * * * BACKUP_COPY=/usr/local/bin/copy-backup-away /opt/hello-bheta/infra/production/backup.sh >> /var/log/hello-bheta-backup.log 2>&1
```

`copy-backup-away` is a small program you write: it gets the new file's name and copies it to another machine or storage. Without it, a lost server loses the backups too; leave `BACKUP_COPY=…` out only while testing. A backup holds everyone's details: store copies privately.

Once a week, prove the latest one restores (your real database is not touched):

```bash
/opt/hello-bheta/infra/production/restore-check.sh "$(ls -t /var/backups/hello-bheta/*.dump | head -1)"
```

### Restoring after a disaster

On a working server set up as above, with the **same `.env`**. **First prove the file is good** with `restore-check.sh` (above): the next commands replace the whole database.

```bash
cd /opt/hello-bheta/infra/production && docker compose stop api tunnel
```

```bash
docker compose exec postgres dropdb -U postgres --force homebridge && docker compose exec postgres createdb -U postgres homebridge
```

```bash
docker compose exec -T postgres pg_restore -U postgres --exit-on-error -d homebridge < /var/backups/hello-bheta/THE-FILE.dump
```

```bash
docker compose up -d --wait
```

## 7. Updating the server

```bash
cd /opt/hello-bheta && git pull && docker compose -f infra/production/docker-compose.yml up -d --build --wait
```

Database changes apply by themselves at start. Take a backup first.

## 8. Watching it

- An uptime checker (any) on `https://api.hellobheta.com/readyz`.
- Server messages: `docker compose -f infra/production/docker-compose.yml logs --since 1h api`
- Money: Super app → Balance check (also runs every night at 02:30).
- Backups: the log file above.

# HomeBridge (public name: Hello Bheta)

Video calls from college students to their parents. Students call from a kiosk; parents answer on their phones; calls are paid with prepaid tokens that campus teams recharge onto student cards.

```mermaid
flowchart LR
    subgraph apps["Apps"]
      p["Parent app (Android, iOS)"]
      c["Campus app (Android)"]
      s["Super app (Android)"]
      w["Student web app (kiosks)"]
      k["Kiosk app (Android, old)"]
    end
    p & c & s & w -->|"/v1 (packages/api-client)"| api["backend/ (Rust)"]
    api --> db[("PostgreSQL 17")]
    api <--> lk["LiveKit (video)"]
    api --> fcm["Firebase / Apple push"]
    k --> sb[("Supabase (current system)")]
```

## Two systems

| | Where | State |
|---|---|---|
| **New server** (Rust + plain Postgres) and the parent, Campus, Super and student web apps that use it | `main` | **not deployed**. Tried on one local network: a video call from a Raspberry Pi to an Android parent phone connected |
| **Current system** (Supabase) | `supabase/`, `apps/kiosk` | in use |

**Updating the apps that are in use:** the installed parent, Campus and Super apps were built before the new system was merged. Send their updates from commit `83d72cd`, the last one before the merge; updates sent from `main` will not reach them.

Still to do before the new system can replace the current one: tests on real phones and kiosk hardware, then setting up the server and the switch-over ([PRODUCTION.md](docs/PRODUCTION.md), [CUTOVER.md](docs/CUTOVER.md)). The data move is written and tested on sample data, not yet on the live data.

## What is where

| Folder | |
|---|---|
| `backend/` | the server: `hb-api` (HTTP, WebSocket, background jobs) and its libraries |
| `database/` | the whole database as one SQL file, for plain Postgres and for Supabase |
| `packages/api-client/` | the typed client the apps use |
| `apps/parent`, `apps/admin`, `apps/super` | the parent app, "Hello Bheta Campus" and "Hello Bheta Super" |
| `apps/kiosk` | the Android kiosk app (current system) |
| `apps/student-web` | the web kiosk for students |
| `infra/` | Docker Compose, local database |
| `website/` | the public website and account deletion page |
| `supabase/`, `scripts/` | the current system, its tests and the comparison tools |
| `docs/` | product, decisions, server, build and test notes |

## Start here

- [Run the server](docs/SERVER.md), [set up production](docs/PRODUCTION.md), [switch over from Supabase](docs/CUTOVER.md)
- [Build the apps](docs/BUILD.md)
- [Student and parent portals](docs/PORTALS.md), [Raspberry Pi kiosk](docs/RASPBERRY-PI.md), [Supabase (current system)](docs/SUPABASE.md)
- **[Test everything on your own network](docs/TESTING.md)** (laptop, Raspberry Pi, phone, with troubleshooting)
- [The system in pictures](docs/OVERVIEW.md)
- [Set up a web kiosk](apps/student-web/README.md)
- [Database](database/README.md)
- [What the apps do](docs/product.md) and [why things are as they are](docs/decisions.md)
- `CLAUDE.md`: working rules for the project

## Tests

```bash
set -a && . infra/.env && set +a && cd backend && cargo test --workspace
```

```bash
cd packages/api-client && npm ci && npm test
```

```bash
cd apps/admin && npm ci && npx tsc --noEmit && npm test
```

```bash
cd apps/student-web && npm ci && npm test && npm run build
```

```bash
scripts/raspberry-pi/test-setup.sh
```

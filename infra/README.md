# Infrastructure

`docker-compose.yml` runs the local Postgres 17 database:

1. Copy `.env.example` to `.env` and fill both values.
2. `docker compose -f infra/docker-compose.yml up -d --wait`

No Docker? `infra/dev-postgres.sh` runs a private database from the installed Postgres programs, on the same port (`HB_PG_PORT=5434 infra/dev-postgres.sh` if 5433 is taken).

Database tests need `DATABASE_URL` from `.env`:

```bash
set -a; . infra/.env; set +a; cd backend && cargo test --workspace
```

The database tests include every rule test from the Supabase system. `scripts/migrate-from-supabase/compare-schema.sh` (after `build-reference-db.sh`) shows how the new schema differs from the old one.

## The server

`docker compose -f infra/docker-compose.yml --profile server up -d --build --wait` builds it, creates the tables and listens on `127.0.0.1:8080` (`/readyz` answers when it is up). The values it needs are listed in `.env.example`.

The first super user:

```bash
docker compose -f infra/docker-compose.yml --profile server run --rm -e SUPER_USER_PASSWORD -e DATABASE_URL=postgres://hb_app:<HB_APP_PASSWORD>@postgres:5432/homebridge api hb-api create-super-user you@example.com "Your Name"
```

In production the server must be reachable only through Cloudflare: its rate limits trust `cf-connecting-ip`.

Still to come: `Caddyfile` (TLS) and optional `livekit.yaml` (Phase 7).

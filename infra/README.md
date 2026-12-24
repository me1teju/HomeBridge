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

Still to come: the backend service and `Caddyfile` (Phase 3), optional `livekit.yaml` (Phase 7).

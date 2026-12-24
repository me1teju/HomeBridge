# Infrastructure

`docker-compose.yml` runs the local Postgres 17 database:

1. Copy `.env.example` to `.env` and fill both values.
2. `docker compose -f infra/docker-compose.yml up -d --wait`

Still to come: the backend service and `Caddyfile` (Phase 3), optional `livekit.yaml` (Phase 7).

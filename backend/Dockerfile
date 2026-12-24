# The HomeBridge server. Built by infra/docker-compose.yml.
FROM rust:1-slim AS build
WORKDIR /src
COPY . .
RUN cargo build --release --locked -p hb-api

FROM debian:trixie-slim
# The system's root certificates, for LiveKit, Firebase, Apple and email.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/hb-api /usr/local/bin/hb-api
USER nobody
EXPOSE 8080
CMD ["hb-api"]

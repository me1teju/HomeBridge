//! `hb-api` serves; `hb-api migrate` and `hb-api create-super-user <email>
//! <name>` set a new installation up. Settings come from the environment (or
//! `.env`); passwords are never taken from the command line.

use anyhow::Context as _;
use hb_api::{AppState, Settings, required};
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

/// Picks aws-lc-rs as the TLS crypto provider for the whole process.
///
/// `livekit-api` always switches on rustls's `ring` provider as well, and with
/// two providers compiled in, rustls panics unless one is chosen. Call this
/// before anything opens a connection.
fn install_crypto_provider() {
    // An error only means a provider is already installed.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

async fn pool(variable: &str, connections: u32) -> anyhow::Result<sqlx::PgPool> {
    PgPoolOptions::new()
        .max_connections(connections)
        .connect(&required(variable)?)
        .await
        .with_context(|| format!("connecting with {variable}"))
}

async fn stop_signal() {
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("signal handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = terminate.recv() => {}
    }
}

async fn serve() -> anyhow::Result<()> {
    let settings = Settings::from_env()?;
    let connections = match std::env::var("DB_MAX_CONNECTIONS") {
        Ok(n) if !n.is_empty() => n.parse().context("DB_MAX_CONNECTIONS must be a number")?,
        _ => 20,
    };
    let state = AppState::new(settings, pool("DATABASE_URL", connections).await?)
        .await
        .map_err(|e| anyhow::anyhow!("start-up failed: {e:?}"))?;
    let address = std::env::var("BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".to_owned());
    let listener = tokio::net::TcpListener::bind(&address).await?;
    let (stop, mut workers) = hb_api::start_workers(state.clone());
    tracing::info!(%address, "listening");
    let server = axum::serve(listener, hb_api::app(state)).with_graceful_shutdown(stop_signal());
    // Billing must never stop quietly: if a job dies, the server exits and is
    // restarted.
    tokio::select! {
        served = server => served?,
        ended = workers.join_next() => anyhow::bail!("a background job ended: {ended:?}"),
    }
    stop.send(true)?;
    workers.join_all().await;
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    install_crypto_provider();
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let arguments: Vec<&str> = arguments.iter().map(String::as_str).collect();
    match arguments.as_slice() {
        [] | ["serve"] => serve().await,
        ["migrate"] => {
            let owner = pool("MIGRATION_DATABASE_URL", 2).await?;
            hb_api::prepare_database(&owner, &required("HB_APP_PASSWORD")?)
                .await
                .map_err(|e| anyhow::anyhow!("migration failed: {e:?}"))
        }
        ["create-super-user", email, name] => {
            let server = pool("DATABASE_URL", 1).await?;
            hb_api::create_super_user(&server, email, name, &required("SUPER_USER_PASSWORD")?)
                .await
                .map_err(|e| anyhow::anyhow!("{e}"))
        }
        _ => anyhow::bail!("usage: hb-api [serve | migrate | create-super-user <email> <name>]"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Deprecated on purpose: this is the implicit call a dependency could still
    // make, and the one that panics when no provider was installed.
    #[allow(deprecated)]
    #[test]
    fn tls_config_can_be_built_without_naming_a_provider() {
        install_crypto_provider();
        let _ = rustls::ClientConfig::builder();
    }
}

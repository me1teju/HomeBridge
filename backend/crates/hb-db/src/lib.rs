//! Postgres pool, repositories, advisory locks and balance audit.

pub mod balance;

/// Every migration in `backend/migrations`, built into the server.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("../../migrations");

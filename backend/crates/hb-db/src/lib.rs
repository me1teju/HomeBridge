//! Postgres pool, repositories, advisory locks and balance audit.

/// Every migration in `backend/migrations`, built into the server.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("../../migrations");

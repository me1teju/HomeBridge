//! Migrations, and calling the database as a particular user.

mod context;

pub use context::{Caller, Context, apply, begin, db_error};

/// Every migration in `backend/migrations`, built into the server.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("../../migrations");

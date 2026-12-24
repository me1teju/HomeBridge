//! The `push_outbox` queue. The database triggers add rows; a worker claims
//! them, so several servers never send the same push.

use hb_core::AppError;
use sqlx::PgPool;

const MAX_ATTEMPTS: i32 = 3;
/// After this, a claimed but unsent row is taken to be from a crashed worker.
const CLAIM_SECONDS: f64 = 30.0;
const RETRY_SECONDS: f64 = 2.0;

#[derive(Debug, sqlx::FromRow)]
pub struct Job {
    pub id: i64,
    pub kind: String,
    pub ref_id: String,
}

pub async fn claim(pool: &PgPool, limit: i64) -> Result<Vec<Job>, AppError> {
    sqlx::query_as(
        "update push_outbox set claimed_at = now(), attempts = attempts + 1
          where id in (
            select id from push_outbox
             where sent_at is null and attempts < $1 and available_at <= now()
               and (claimed_at is null or claimed_at < now() - make_interval(secs => $2))
             order by available_at, id
             limit $3
               for update skip locked)
          returning id, kind, ref_id",
    )
    .bind(MAX_ATTEMPTS)
    .bind(CLAIM_SECONDS)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(AppError::internal)
}

pub async fn sent(pool: &PgPool, id: i64) -> Result<(), AppError> {
    sqlx::query("update push_outbox set sent_at = now() where id = $1")
        .bind(id)
        .execute(pool)
        .await
        .map_err(AppError::internal)?;
    Ok(())
}

/// Records a push that was claimed from the database and then not delivered.
/// It can't be claimed again, so it is not retried.
pub async fn give_up(pool: &PgPool, id: i64, error: &str) -> Result<(), AppError> {
    sqlx::query(
        "update push_outbox set claimed_at = null, last_error = $2, attempts = $3 where id = $1",
    )
    .bind(id)
    .bind(error)
    .bind(MAX_ATTEMPTS)
    .execute(pool)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Puts a job back to be tried again shortly, up to three attempts in all.
pub async fn failed(pool: &PgPool, id: i64, error: &str) -> Result<(), AppError> {
    sqlx::query(
        "update push_outbox
            set claimed_at = null, last_error = $2,
                available_at = now() + make_interval(secs => $3)
          where id = $1",
    )
    .bind(id)
    .bind(error)
    .bind(RETRY_SECONDS)
    .execute(pool)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

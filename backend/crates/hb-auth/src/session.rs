//! Long-lived sessions. A refresh token is random, works once and is exchanged
//! for the next one. Only its SHA-256 is stored.

use std::time::Duration;

use hb_core::AppError;
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::Aal;

/// How long an exchanged token may be tried again, for a reply lost on the way
/// (Supabase's `refresh_token_reuse_interval`).
const RETRY_SECONDS: f64 = 10.0;

pub struct Session {
    pub id: Uuid,
    pub user_id: Uuid,
    pub device_id: Option<String>,
    pub aal: Aal,
    /// Give this to the app. It can't be read back later.
    pub token: String,
}

fn sign_in_again() -> AppError {
    AppError::Unauthorized("Please sign in again.".to_owned())
}

fn hash_of(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn aal_text(aal: Aal) -> &'static str {
    match aal {
        Aal::Aal1 => "aal1",
        Aal::Aal2 => "aal2",
    }
}

async fn insert(
    db: &mut PgConnection,
    user: Uuid,
    device: Option<&str>,
    aal: Aal,
    lifetime: Duration,
) -> Result<Session, AppError> {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    let token = hex::encode(bytes);
    let id = sqlx::query_scalar(
        "insert into refresh_sessions (user_id, device_id, aal, token_hash, expires_at)
         values ($1, $2, $3, $4, now() + make_interval(secs => $5))
         returning id",
    )
    .bind(user)
    .bind(device)
    .bind(aal_text(aal))
    .bind(hash_of(&token))
    .bind(lifetime.as_secs_f64())
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    Ok(Session {
        id,
        user_id: user,
        device_id: device.map(str::to_owned),
        aal,
        token,
    })
}

pub async fn create(
    pool: &PgPool,
    user: Uuid,
    device: Option<&str>,
    aal: Aal,
    lifetime: Duration,
) -> Result<Session, AppError> {
    let mut db = pool.acquire().await.map_err(AppError::internal)?;
    insert(&mut db, user, device, aal, lifetime).await
}

#[derive(sqlx::FromRow)]
struct Stored {
    id: Uuid,
    user_id: Uuid,
    device_id: Option<String>,
    aal: String,
    expired: bool,
    revoked: bool,
    /// Exchanged moments ago and the replacement is still unused: a retry.
    retry_of: Option<Uuid>,
}

/// Exchanges a refresh token for a new one. A token presented a second time
/// (after the retry window) has probably been stolen, so every session of that
/// user ends.
pub async fn rotate(pool: &PgPool, token: &str, lifetime: Duration) -> Result<Session, AppError> {
    let mut tx = pool.begin().await.map_err(AppError::internal)?;
    let stored: Stored = sqlx::query_as(
        "select s.id, s.user_id, s.device_id, s.aal,
                s.expires_at <= now() as expired,
                s.revoked_at is not null as revoked,
                (select r.id from refresh_sessions r
                  where r.id = s.replaced_by and r.revoked_at is null
                    and s.revoked_at > now() - make_interval(secs => $2)) as retry_of
           from refresh_sessions s
          where s.token_hash = $1
            for update of s",
    )
    .bind(hash_of(token))
    .bind(RETRY_SECONDS)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .ok_or_else(sign_in_again)?;

    if stored.expired {
        return Err(sign_in_again());
    }
    if let Some(unused) = stored.retry_of {
        end(&mut tx, unused).await?;
    } else if stored.revoked {
        sqlx::query(
            "update refresh_sessions set revoked_at = now()
              where user_id = $1 and revoked_at is null",
        )
        .bind(stored.user_id)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
        tx.commit().await.map_err(AppError::internal)?;
        return Err(sign_in_again());
    }

    let aal = if stored.aal == "aal2" {
        Aal::Aal2
    } else {
        Aal::Aal1
    };
    let next = insert(
        &mut tx,
        stored.user_id,
        stored.device_id.as_deref(),
        aal,
        lifetime,
    )
    .await?;
    sqlx::query(
        "update refresh_sessions
            set revoked_at = coalesce(revoked_at, now()), replaced_by = $2
          where id = $1",
    )
    .bind(stored.id)
    .bind(next.id)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(next)
}

async fn end(db: &mut PgConnection, session: Uuid) -> Result<(), AppError> {
    sqlx::query(
        "update refresh_sessions set revoked_at = now() where id = $1 and revoked_at is null",
    )
    .bind(session)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Log out.
pub async fn revoke(pool: &PgPool, session: Uuid) -> Result<(), AppError> {
    let mut db = pool.acquire().await.map_err(AppError::internal)?;
    end(&mut db, session).await
}

/// One device at a time: ends the user's other sessions.
pub async fn revoke_others(pool: &PgPool, user: Uuid, keep: Uuid) -> Result<(), AppError> {
    sqlx::query(
        "update refresh_sessions set revoked_at = now()
          where user_id = $1 and id <> $2 and revoked_at is null",
    )
    .bind(user)
    .bind(keep)
    .execute(pool)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

pub async fn is_live(pool: &PgPool, session: Uuid) -> Result<bool, AppError> {
    sqlx::query_scalar(
        "select exists (select 1 from refresh_sessions
                         where id = $1 and revoked_at is null and expires_at > now())",
    )
    .bind(session)
    .fetch_one(pool)
    .await
    .map_err(AppError::internal)
}

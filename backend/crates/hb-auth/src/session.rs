//! Long-lived sessions. A refresh token is random, works once and is exchanged
//! for the next one. Only its SHA-256 is stored. Each sign-in is a "family" of
//! tokens, so trouble with one phone doesn't sign out another.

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

/// `family`: the sign-in this continues, or `None` for a new one.
async fn insert(
    db: &mut PgConnection,
    family: Option<Uuid>,
    user: Uuid,
    device: Option<&str>,
    aal: Aal,
    lifetime: Duration,
) -> Result<Session, AppError> {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    let token = hex::encode(bytes);
    let id = sqlx::query_scalar(
        "insert into refresh_sessions (family_id, user_id, device_id, aal, token_hash, expires_at)
         values (coalesce($6, gen_random_uuid()), $1, $2, $3, $4,
                 now() + make_interval(secs => $5))
         returning id",
    )
    .bind(user)
    .bind(device)
    .bind(aal_text(aal))
    .bind(hash_of(&token))
    .bind(lifetime.as_secs_f64())
    .bind(family)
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
    insert(&mut db, None, user, device, aal, lifetime).await
}

#[derive(sqlx::FromRow)]
struct Stored {
    id: Uuid,
    family_id: Uuid,
    user_id: Uuid,
    device_id: Option<String>,
    aal: String,
    expired: bool,
    revoked: bool,
    /// Already exchanged for another token.
    exchanged: bool,
}

/// Exchanges a refresh token for a new one. A token that was already exchanged,
/// presented again after the retry window, has probably been stolen, so that
/// sign-in ends. A token that was only logged out is just refused.
pub async fn rotate(pool: &PgPool, token: &str, lifetime: Duration) -> Result<Session, AppError> {
    let mut tx = pool.begin().await.map_err(AppError::internal)?;
    let stored: Stored = sqlx::query_as(
        "select id, family_id, user_id, device_id, aal,
                expires_at <= now() as expired,
                revoked_at is not null as revoked,
                replaced_by is not null as exchanged
           from refresh_sessions
          where token_hash = $1
            for update",
    )
    .bind(hash_of(token))
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .ok_or_else(sign_in_again)?;

    if stored.expired {
        return Err(sign_in_again());
    }
    if stored.revoked {
        if !stored.exchanged {
            return Err(sign_in_again());
        }
        // A second statement, so that it sees what a request we waited for on
        // the lock has just written.
        let unused: Option<Uuid> = sqlx::query_scalar(
            "select r.id from refresh_sessions s
               join refresh_sessions r on r.id = s.replaced_by
              where s.id = $1 and r.revoked_at is null
                and s.revoked_at > clock_timestamp() - make_interval(secs => $2)",
        )
        .bind(stored.id)
        .bind(RETRY_SECONDS)
        .fetch_optional(&mut *tx)
        .await
        .map_err(AppError::internal)?;
        let Some(unused) = unused else {
            end_family(&mut tx, stored.id).await?;
            tx.commit().await.map_err(AppError::internal)?;
            return Err(sign_in_again());
        };
        end(&mut tx, unused).await?;
    }

    let aal = if stored.aal == "aal2" {
        Aal::Aal2
    } else {
        Aal::Aal1
    };
    let next = insert(
        &mut tx,
        Some(stored.family_id),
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

/// Ends every token of the sign-in that `session` belongs to.
async fn end_family(db: &mut PgConnection, session: Uuid) -> Result<(), AppError> {
    sqlx::query(
        "update refresh_sessions set revoked_at = now()
          where family_id = (select family_id from refresh_sessions where id = $1)
            and revoked_at is null",
    )
    .bind(session)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Log out. Any session id of the sign-in will do, also an older one.
pub async fn revoke(pool: &PgPool, session: Uuid) -> Result<(), AppError> {
    let mut db = pool.acquire().await.map_err(AppError::internal)?;
    end_family(&mut db, session).await
}

/// One device at a time: ends the user's other sign-ins.
pub async fn revoke_others(pool: &PgPool, user: Uuid, keep: Uuid) -> Result<(), AppError> {
    sqlx::query(
        "update refresh_sessions set revoked_at = now()
          where user_id = $1 and revoked_at is null
            and family_id is distinct from
                (select family_id from refresh_sessions where id = $2)",
    )
    .bind(user)
    .bind(keep)
    .execute(pool)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Whether the sign-in that `session` belongs to is still going, even if its
/// refresh token has since been exchanged. Checked on every request, so that
/// logging out or changing a campus PIN bites at once.
pub async fn is_signed_in(pool: &PgPool, session: Uuid) -> Result<bool, AppError> {
    sqlx::query_scalar(
        "select exists (
           select 1 from refresh_sessions s
             join refresh_sessions f on f.family_id = s.family_id
            where s.id = $1 and f.revoked_at is null and f.expires_at > now())",
    )
    .bind(session)
    .fetch_one(pool)
    .await
    .map_err(AppError::internal)
}

/// Signs the user out everywhere, as after a password reset.
pub async fn revoke_all(pool: &PgPool, user: Uuid) -> Result<(), AppError> {
    sqlx::query(
        "update refresh_sessions set revoked_at = now() where user_id = $1 and revoked_at is null",
    )
    .bind(user)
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

//! Six-digit authenticator codes for super users (SHA-1, 30 s, one step of
//! clock drift either way: what Google and Microsoft Authenticator expect).

use hb_core::AppError;
use sqlx::PgPool;
use totp_rs::{Builder, Totp};
use uuid::Uuid;

const ISSUER: &str = "Hello Bheta";

pub fn new_secret() -> Vec<u8> {
    let mut secret = vec![0u8; 20];
    rand::fill(secret.as_mut_slice());
    secret
}

fn totp(secret: &[u8], account: &str) -> Result<Totp, AppError> {
    Builder::new()
        .with_secret(secret.to_vec())
        .with_issuer(Some(ISSUER))
        .with_account_name(account)
        .build()
        .map_err(AppError::internal)
}

/// The secret as people type it into an authenticator app.
pub fn base32(secret: &[u8]) -> String {
    totp_rs::Secret::from(secret.to_vec()).to_base32()
}

/// The link an authenticator app reads from a QR code.
pub fn otpauth_url(secret: &[u8], account: &str) -> Result<String, AppError> {
    totp(secret, account)?.to_url().map_err(AppError::internal)
}

/// The time step a code belongs to, if it is right for the time `at` (Unix
/// seconds).
pub fn check(secret: &[u8], code: &str, at: u64) -> Option<u64> {
    totp(secret, "").ok()?.check(code, at)
}

/// Accepts a code once: the same or an earlier one is refused afterwards, so a
/// code seen over a shoulder is useless.
pub async fn use_code(
    pool: &PgPool,
    user: Uuid,
    secret: &[u8],
    code: &str,
    at: u64,
) -> Result<bool, AppError> {
    let Some(step) = check(secret, code, at) else {
        return Ok(false);
    };
    let step = i64::try_from(step).map_err(AppError::internal)?;
    let used = sqlx::query(
        "update mfa_factors set last_used_step = $2
          where user_id = $1 and (last_used_step is null or last_used_step < $2)",
    )
    .bind(user)
    .bind(step)
    .execute(pool)
    .await
    .map_err(AppError::internal)?;
    Ok(used.rows_affected() == 1)
}

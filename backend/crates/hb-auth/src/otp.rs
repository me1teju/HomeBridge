//! Six-digit codes sent by email for sign-up and password reset. Stored as an
//! HMAC, usable once, for one hour, with five tries.

use hb_core::AppError;
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use sqlx::PgPool;

const LIFETIME_SECONDS: f64 = 3600.0;
const MAX_TRIES: i32 = 5;

#[derive(Debug, Clone, Copy)]
pub enum Purpose {
    Signup,
    Reset,
}

impl Purpose {
    fn as_str(self) -> &'static str {
        match self {
            Self::Signup => "signup",
            Self::Reset => "reset",
        }
    }
}

pub struct Codes {
    pepper: Vec<u8>,
}

impl Codes {
    /// `pepper` is a server secret, so the table alone can't be brute-forced.
    pub fn new(pepper: &[u8]) -> Self {
        Self {
            pepper: pepper.to_vec(),
        }
    }

    fn mac(&self, email: &str, purpose: Purpose, code: &str) -> Hmac<Sha256> {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.pepper).expect("HMAC takes any key");
        mac.update(format!("{}:{email}:{code}", purpose.as_str()).as_bytes());
        mac
    }

    /// Makes a new code (ending any earlier one) and returns it for the email.
    pub async fn issue(
        &self,
        pool: &PgPool,
        email: &str,
        purpose: Purpose,
    ) -> Result<String, AppError> {
        let email = email.trim().to_lowercase();
        let code = format!("{:06}", rand::random_range(0..1_000_000u32));
        let hash = self.mac(&email, purpose, &code).finalize().into_bytes();
        let mut tx = pool.begin().await.map_err(AppError::internal)?;
        sqlx::query(
            "update otp_codes set consumed_at = now()
              where email = $1 and purpose = $2 and consumed_at is null",
        )
        .bind(&email)
        .bind(purpose.as_str())
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
        sqlx::query(
            "insert into otp_codes (email, purpose, code_hash, expires_at)
             values ($1, $2, $3, now() + make_interval(secs => $4))",
        )
        .bind(&email)
        .bind(purpose.as_str())
        .bind(hash.to_vec())
        .bind(LIFETIME_SECONDS)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
        tx.commit().await.map_err(AppError::internal)?;
        Ok(code)
    }

    /// Returns `false` rather than an error for a wrong code, so that the try is
    /// still counted when the caller's request fails.
    pub async fn verify(
        &self,
        pool: &PgPool,
        email: &str,
        purpose: Purpose,
        code: &str,
    ) -> Result<bool, AppError> {
        let email = email.trim().to_lowercase();
        let mut tx = pool.begin().await.map_err(AppError::internal)?;
        let found: Option<(i64, Vec<u8>)> = sqlx::query_as(
            "select id, code_hash from otp_codes
              where email = $1 and purpose = $2 and consumed_at is null
                and expires_at > now() and attempts < $3
              order by id desc limit 1
                for update",
        )
        .bind(&email)
        .bind(purpose.as_str())
        .bind(MAX_TRIES)
        .fetch_optional(&mut *tx)
        .await
        .map_err(AppError::internal)?;
        let Some((id, stored)) = found else {
            return Ok(false);
        };
        let right = self
            .mac(&email, purpose, code)
            .verify_slice(&stored)
            .is_ok();
        let change = if right {
            "update otp_codes set consumed_at = now() where id = $1"
        } else {
            "update otp_codes set attempts = attempts + 1 where id = $1"
        };
        sqlx::query(change)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
        tx.commit().await.map_err(AppError::internal)?;
        Ok(right)
    }
}

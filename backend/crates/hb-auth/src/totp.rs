//! Six-digit authenticator codes for super users (SHA-1, 30 s, one step of
//! clock drift either way: what Google and Microsoft Authenticator expect).

use hb_core::AppError;
use totp_rs::{Builder, Totp};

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

/// The link an authenticator app reads from a QR code.
pub fn otpauth_url(secret: &[u8], account: &str) -> Result<String, AppError> {
    totp(secret, account)?.to_url().map_err(AppError::internal)
}

/// `at` is Unix time in seconds.
pub fn check(secret: &[u8], code: &str, at: u64) -> bool {
    totp(secret, "").is_ok_and(|totp| totp.check(code, at).is_some())
}

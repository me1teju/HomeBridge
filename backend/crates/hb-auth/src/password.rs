//! Argon2id for new passwords; old Supabase bcrypt hashes still work once and
//! are then replaced.

use argon2::{Argon2, PasswordHasher, PasswordVerifier};
use hb_core::AppError;

#[derive(Debug, PartialEq, Eq)]
pub enum Verified {
    No,
    Yes,
    /// Correct, but stored the old way: save `hash(password)` now.
    YesRehash,
}

pub fn hash(password: &str) -> Result<String, AppError> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|hash| hash.to_string())
        .map_err(AppError::internal)
}

/// An unreadable stored hash is a "no", never a "yes".
pub fn verify(password: &str, stored: &str) -> Verified {
    let bcrypt_hash = ["$2a$", "$2b$", "$2y$"]
        .iter()
        .any(|prefix| stored.starts_with(prefix));
    if bcrypt_hash {
        match bcrypt::verify(password, stored) {
            Ok(true) => Verified::YesRehash,
            _ => Verified::No,
        }
    } else if Argon2::default()
        .verify_password(password.as_bytes(), stored)
        .is_ok()
    {
        Verified::Yes
    } else {
        Verified::No
    }
}

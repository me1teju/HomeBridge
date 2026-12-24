//! AES-256-GCM for the secrets that must be readable again: campus PINs (which
//! a super user may view) and authenticator secrets.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use hb_core::AppError;

const NONCE_BYTES: usize = 12;

pub struct Sealer(Aes256Gcm);

#[derive(Debug)]
struct CannotOpen;

impl std::fmt::Display for CannotOpen {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("a stored secret could not be decrypted")
    }
}

impl std::error::Error for CannotOpen {}

impl Sealer {
    /// `key` must be exactly 32 bytes (`ZONE_PIN_MASTER_KEY`).
    pub fn new(key: &[u8]) -> Result<Self, AppError> {
        Aes256Gcm::new_from_slice(key)
            .map(Self)
            .map_err(|_| AppError::Invalid("The encryption key must be 32 bytes".to_owned()))
    }

    /// Returns a fresh random nonce followed by the ciphertext.
    pub fn seal(&self, secret: &[u8]) -> Result<Vec<u8>, AppError> {
        let mut nonce = [0u8; NONCE_BYTES];
        rand::fill(&mut nonce);
        let ciphertext = self
            .0
            .encrypt(&Nonce::from(nonce), secret)
            .map_err(|_| AppError::internal(CannotOpen))?;
        Ok([nonce.as_slice(), &ciphertext].concat())
    }

    pub fn open(&self, sealed: &[u8]) -> Result<Vec<u8>, AppError> {
        let (nonce, ciphertext) = sealed
            .split_first_chunk::<NONCE_BYTES>()
            .ok_or_else(|| AppError::internal(CannotOpen))?;
        self.0
            .decrypt(&Nonce::from(*nonce), ciphertext)
            .map_err(|_| AppError::internal(CannotOpen))
    }
}

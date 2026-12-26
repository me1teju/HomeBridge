//! Passwords, access tokens, sessions, authenticator codes, PIN encryption,
//! email codes and the mail that carries them. Replaces Supabase Auth and Vault.

mod access;
pub mod mail;
pub mod otp;
pub mod password;
mod sealer;
pub mod session;
pub mod totp;

pub use access::{Aal, AuthKeys, Claims, Role};
pub use password::Verified;
pub use sealer::Sealer;

//! Domain types, errors, IST time, roll numbers and exact token math.
//!
//! No database or network code: these are the pure rules, ported from the
//! Supabase SQL.

pub mod campus;
mod error;
pub mod input;
pub mod time;
pub mod tokens;

pub use error::{AppError, GENERIC_ERROR};

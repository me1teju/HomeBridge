//! The error every layer returns. `public_message` is the only text an app sees.

/// What apps show for anything that isn't the user's doing.
pub const GENERIC_ERROR: &str = "Something went wrong. Please try again.";

/// The text in every variant except `Internal` is shown to the user as it is,
/// so write it in plain English.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Unauthorized(String),
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    TooManyRequests(String),
    /// Database, network and other faults. Log the source; never send it.
    #[error("Something went wrong. Please try again.")]
    Internal(#[source] Box<dyn std::error::Error + Send + Sync>),
}

impl AppError {
    pub fn internal(source: impl std::error::Error + Send + Sync + 'static) -> Self {
        Self::Internal(Box::new(source))
    }

    pub fn public_message(&self) -> &str {
        match self {
            Self::Invalid(message)
            | Self::Unauthorized(message)
            | Self::Forbidden(message)
            | Self::NotFound(message)
            | Self::Conflict(message)
            | Self::TooManyRequests(message) => message,
            Self::Internal(_) => GENERIC_ERROR,
        }
    }
}

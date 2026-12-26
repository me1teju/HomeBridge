//! The emails that carry the codes, and sending them.

use hb_core::AppError;
use lettre::message::header::ContentType;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::otp::Purpose;

pub fn code_email(from: &str, to: &str, purpose: Purpose, code: &str) -> Result<Message, AppError> {
    let (subject, ask) = match purpose {
        Purpose::Signup => ("Your Hello Bheta sign-up code", "finish signing up"),
        Purpose::Reset => ("Your Hello Bheta password code", "set a new password"),
    };
    Message::builder()
        .from(from.parse().map_err(AppError::internal)?)
        .to(to
            .parse()
            .map_err(|_| AppError::Invalid("Please enter a valid email address".to_owned()))?)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN)
        .body(format!(
            "Your code is {code}. Type it in the Hello Bheta app to {ask}.\n\
             It works for 1 hour. If you didn't ask for it, ignore this email.\n"
        ))
        .map_err(AppError::internal)
}

/// Sends through an SMTP server (Google Workspace in production).
pub struct Mailer {
    transport: AsyncSmtpTransport<Tokio1Executor>,
}

impl Mailer {
    /// TLS from the first byte, on port 465, signing in as `user`.
    pub fn relay(host: &str, user: &str, password: &str) -> Result<Self, AppError> {
        let transport = AsyncSmtpTransport::<Tokio1Executor>::relay(host)
            .map_err(AppError::internal)?
            .credentials(Credentials::new(user.to_owned(), password.to_owned()))
            .build();
        Ok(Self { transport })
    }

    /// No TLS and no sign-in: only for a mail server on this machine.
    pub fn unencrypted(host: &str, port: u16) -> Self {
        Self {
            transport: AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
                .port(port)
                .build(),
        }
    }

    pub async fn send(&self, message: Message) -> Result<(), AppError> {
        self.transport
            .send(message)
            .await
            .map_err(AppError::internal)?;
        Ok(())
    }
}

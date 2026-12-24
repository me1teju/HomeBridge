//! The emails that carry the codes. Sending is wired up with the server.

use hb_core::AppError;
use lettre::Message;
use lettre::message::header::ContentType;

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

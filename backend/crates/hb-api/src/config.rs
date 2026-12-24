//! Settings, read from the environment. Secrets come from `.env` or the host's
//! secret store and are never written to logs.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

pub enum SmtpSettings {
    /// No TLS or password: only a mail server on this machine.
    Plain { host: String, port: u16 },
    Tls {
        host: String,
        user: String,
        password: String,
    },
}

pub struct ApnsSettings {
    pub key_b64: String,
    pub key_id: String,
    pub team_id: String,
    pub host: String,
}

pub struct Settings {
    /// Signs access tokens (32 bytes or more).
    pub jwt_secret: Vec<u8>,
    /// Keys the hashes of emailed codes.
    pub otp_pepper: Vec<u8>,
    /// Encrypts authenticator secrets (exactly 32 bytes).
    pub secretbox_key: Vec<u8>,
    /// Encrypts campus PINs inside the database.
    pub zone_pin_key: String,
    pub livekit_url: String,
    pub livekit_api_key: String,
    pub livekit_api_secret: String,
    pub mail_from: String,
    pub smtp: Option<SmtpSettings>,
    pub firebase_service_account_b64: Option<String>,
    /// Only for tests: send Firebase traffic somewhere else.
    pub firebase_endpoint: Option<String>,
    pub apns: Option<ApnsSettings>,
    /// Web origins that may call the server from a browser.
    pub cors_origins: Vec<String>,
}

fn optional(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

pub fn required(name: &str) -> anyhow::Result<String> {
    optional(name).ok_or_else(|| anyhow::anyhow!("set {name}"))
}

fn long_enough(name: &str) -> anyhow::Result<String> {
    let value = required(name)?;
    anyhow::ensure!(value.len() >= 32, "{name} must be at least 32 characters");
    Ok(value)
}

impl Settings {
    pub fn from_env() -> anyhow::Result<Self> {
        let secretbox_key = STANDARD.decode(required("SECRETBOX_KEY_B64")?)?;
        anyhow::ensure!(
            secretbox_key.len() == 32,
            "SECRETBOX_KEY_B64 must be 32 bytes"
        );
        let smtp = match optional("SMTP_HOST") {
            None => None,
            Some(host) if optional("SMTP_PLAINTEXT").as_deref() == Some("true") => {
                Some(SmtpSettings::Plain {
                    host,
                    port: required("SMTP_PORT")?.parse()?,
                })
            }
            Some(host) => Some(SmtpSettings::Tls {
                host,
                user: required("SMTP_USER")?,
                password: required("SMTP_PASSWORD")?,
            }),
        };
        let apns = match optional("APNS_KEY_P8_B64") {
            None => None,
            Some(key_b64) => Some(ApnsSettings {
                key_b64,
                key_id: required("APNS_KEY_ID")?,
                team_id: required("APNS_TEAM_ID")?,
                host: optional("APNS_HOST")
                    .unwrap_or_else(|| "https://api.push.apple.com".to_owned()),
            }),
        };
        Ok(Self {
            jwt_secret: long_enough("JWT_SECRET")?.into_bytes(),
            otp_pepper: long_enough("OTP_PEPPER")?.into_bytes(),
            secretbox_key,
            zone_pin_key: long_enough("ZONE_PIN_MASTER_KEY")?,
            livekit_url: required("LIVEKIT_URL")?,
            livekit_api_key: required("LIVEKIT_API_KEY")?,
            livekit_api_secret: required("LIVEKIT_API_SECRET")?,
            mail_from: optional("MAIL_FROM")
                .unwrap_or_else(|| "Hello Bheta <support@hellobheta.com>".to_owned()),
            smtp,
            firebase_service_account_b64: optional("FIREBASE_SERVICE_ACCOUNT_B64"),
            firebase_endpoint: None,
            apns,
            cors_origins: optional("CORS_ORIGINS")
                .map(|list| list.split(',').map(|o| o.trim().to_owned()).collect())
                .unwrap_or_default(),
        })
    }
}

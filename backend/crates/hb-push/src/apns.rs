//! Apple VoIP push: rings an iPhone through CallKit.

use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hb_core::AppError;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode, get_current_timestamp};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::{Delivery, TIMEOUT};

/// The iPhone app's bundle ID plus `.voip`.
const TOPIC: &str = "com.hellobheta.parent.voip";
/// Apple wants a new sign-in token no more often than every 20 minutes and at
/// least hourly.
const REUSE: Duration = Duration::from_secs(40 * 60);

pub struct Apns {
    key: EncodingKey,
    key_id: String,
    team_id: String,
    base: String,
    http: reqwest::Client,
    signed: Mutex<Option<(String, Instant)>>,
}

impl Apns {
    /// `p8_b64` is the base64 of the `.p8` key file; `base` is normally
    /// `https://api.push.apple.com`.
    pub fn new(p8_b64: &str, key_id: &str, team_id: &str, base: &str) -> Result<Self, AppError> {
        let pem = STANDARD.decode(p8_b64.trim()).map_err(AppError::internal)?;
        Ok(Self {
            key: EncodingKey::from_ec_pem(&pem).map_err(AppError::internal)?,
            key_id: key_id.to_owned(),
            team_id: team_id.to_owned(),
            base: base.trim_end_matches('/').to_owned(),
            http: reqwest::Client::builder()
                .timeout(TIMEOUT)
                .build()
                .map_err(AppError::internal)?,
            signed: Mutex::new(None),
        })
    }

    async fn sign_in(&self) -> Result<String, AppError> {
        let mut signed = self.signed.lock().await;
        if let Some((token, made)) = signed.as_ref()
            && made.elapsed() < REUSE
        {
            return Ok(token.clone());
        }
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some(self.key_id.clone());
        let claims = json!({"iss": self.team_id, "iat": get_current_timestamp()});
        let token = encode(&header, &claims, &self.key).map_err(AppError::internal)?;
        *signed = Some((token.clone(), Instant::now()));
        Ok(token)
    }

    /// `data` comes from `messages::voip`.
    pub async fn send_voip(&self, device: &str, data: &Value) -> Result<Delivery, AppError> {
        let response = self
            .http
            .post(format!("{}/3/device/{device}", self.base))
            .header("authorization", format!("bearer {}", self.sign_in().await?))
            .header("apns-topic", TOPIC)
            .header("apns-push-type", "voip")
            .header("apns-priority", "10")
            // Now or never: a late ring is useless.
            .header("apns-expiration", "0")
            .json(data)
            .send()
            .await;
        let Ok(response) = response else {
            return Ok(Delivery::Failed);
        };
        let status = response.status();
        if status.is_success() {
            return Ok(Delivery::Sent);
        }
        let body = response.text().await.unwrap_or_default();
        if status.as_u16() == 410
            || body.contains("BadDeviceToken")
            || body.contains("Unregistered")
        {
            Ok(Delivery::DeadToken)
        } else {
            Ok(Delivery::Failed)
        }
    }
}

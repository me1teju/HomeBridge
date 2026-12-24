//! Firebase Cloud Messaging, HTTP v1.
//!
//! Messages are addressed with `token`, which accepts both the registration
//! tokens today's apps send and the Firebase installation IDs that replace them.

use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hb_core::AppError;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode, get_current_timestamp};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::{Delivery, TIMEOUT};

const SCOPE: &str = "https://www.googleapis.com/auth/firebase.messaging";

#[derive(Deserialize)]
struct ServiceAccount {
    project_id: String,
    client_email: String,
    private_key: String,
}

#[derive(Deserialize)]
struct Granted {
    access_token: String,
    expires_in: u64,
}

pub struct Fcm {
    project: String,
    email: String,
    key: EncodingKey,
    token_url: String,
    api: String,
    http: reqwest::Client,
    /// Google's access token and when to stop using it.
    access: Mutex<Option<(String, Instant)>>,
}

impl Fcm {
    /// `account_b64` is the base64 of the Firebase service account JSON
    /// (`FIREBASE_SERVICE_ACCOUNT_B64`).
    pub fn new(account_b64: &str) -> Result<Self, AppError> {
        let json = STANDARD
            .decode(account_b64.trim())
            .map_err(AppError::internal)?;
        let account: ServiceAccount = serde_json::from_slice(&json).map_err(AppError::internal)?;
        Ok(Self {
            key: EncodingKey::from_rsa_pem(account.private_key.as_bytes())
                .map_err(AppError::internal)?,
            project: account.project_id,
            email: account.client_email,
            token_url: "https://oauth2.googleapis.com/token".to_owned(),
            api: "https://fcm.googleapis.com".to_owned(),
            http: reqwest::Client::builder()
                .timeout(TIMEOUT)
                .build()
                .map_err(AppError::internal)?,
            access: Mutex::new(None),
        })
    }

    /// For tests: send somewhere else.
    pub fn with_endpoints(mut self, token_url: &str, api: &str) -> Self {
        self.token_url = token_url.to_owned();
        self.api = api.to_owned();
        self
    }

    async fn access_token(&self) -> Result<String, AppError> {
        let mut access = self.access.lock().await;
        if let Some((token, until)) = access.as_ref()
            && Instant::now() < *until
        {
            return Ok(token.clone());
        }
        let now = get_current_timestamp();
        let claims = json!({
            "iss": self.email,
            "scope": SCOPE,
            "aud": self.token_url,
            "iat": now,
            "exp": now + 3600,
        });
        let assertion = encode(&Header::new(Algorithm::RS256), &claims, &self.key)
            .map_err(AppError::internal)?;
        let granted: Granted = self
            .http
            .post(&self.token_url)
            .form(&[
                ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
                ("assertion", &assertion),
            ])
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(AppError::internal)?
            .json()
            .await
            .map_err(AppError::internal)?;
        // Renew a minute early.
        let until = Instant::now() + Duration::from_secs(granted.expires_in.saturating_sub(60));
        *access = Some((granted.access_token.clone(), until));
        Ok(granted.access_token)
    }

    /// `message` comes from `messages`.
    pub async fn send(&self, message: &Value) -> Result<Delivery, AppError> {
        let response = self
            .http
            .post(format!(
                "{}/v1/projects/{}/messages:send",
                self.api, self.project
            ))
            .bearer_auth(self.access_token().await?)
            .json(&json!({ "message": message }))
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
        if status.as_u16() == 404 || body.contains("UNREGISTERED") {
            Ok(Delivery::DeadToken)
        } else {
            Ok(Delivery::Failed)
        }
    }
}

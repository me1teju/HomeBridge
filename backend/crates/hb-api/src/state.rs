//! What every request handler shares.

use std::sync::Arc;
use std::time::Duration;

use hb_auth::mail::Mailer;
use hb_auth::{AuthKeys, Sealer, otp};
use hb_core::AppError;
use hb_livekit::LiveKit;
use hb_push::{Apns, Fcm, Senders};
use serde_json::Value;
use sqlx::PgPool;
use sqlx::postgres::PgListener;
use tokio::sync::broadcast;

use crate::config::{Settings, SmtpSettings};

pub struct Inner {
    pub pool: PgPool,
    pub keys: AuthKeys,
    pub codes: otp::Codes,
    pub sealer: Sealer,
    pub zone_pin_key: String,
    pub livekit: LiveKit,
    pub mailer: Option<Mailer>,
    pub mail_from: String,
    pub senders: Arc<Senders>,
    pub cors_origins: Vec<String>,
    /// Kiosk events from the database, fanned out to the WebSockets.
    pub events: broadcast::Sender<Value>,
}

#[derive(Clone)]
pub struct AppState(pub(crate) Arc<Inner>);

impl std::ops::Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

/// Listens before returning, so no event between start-up and the first
/// WebSocket is missed.
async fn kiosk_events(pool: &PgPool) -> Result<broadcast::Sender<Value>, AppError> {
    let mut listener = PgListener::connect_with(pool)
        .await
        .map_err(AppError::internal)?;
    listener
        .listen("kiosk_events")
        .await
        .map_err(AppError::internal)?;
    let (events, _) = broadcast::channel(1024);
    let sender = events.clone();
    tokio::spawn(async move {
        loop {
            match listener.recv().await {
                Ok(notification) => {
                    if let Ok(event) = serde_json::from_str(notification.payload()) {
                        // An error only means nobody is listening just now.
                        let _ = sender.send(event);
                    }
                }
                Err(sqlx::Error::PoolClosed) => break,
                Err(error) => {
                    tracing::warn!(?error, "lost the kiosk event listener");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        }
    });
    Ok(events)
}

impl AppState {
    pub async fn new(settings: Settings, pool: PgPool) -> Result<Self, AppError> {
        let mailer = match &settings.smtp {
            None => None,
            Some(SmtpSettings::Plain { host, port }) => Some(Mailer::unencrypted(host, *port)),
            Some(SmtpSettings::Tls {
                host,
                user,
                password,
            }) => Some(Mailer::relay(host, user, password)?),
        };
        let fcm = match &settings.firebase_service_account_b64 {
            None => None,
            Some(account) => {
                let fcm = Fcm::new(account)?;
                Some(match &settings.firebase_endpoint {
                    Some(base) => fcm.with_endpoints(&format!("{base}/token"), base),
                    None => fcm,
                })
            }
        };
        let apns = match &settings.apns {
            None => None,
            Some(a) => Some(Apns::new(&a.key_b64, &a.key_id, &a.team_id, &a.host)?),
        };
        Ok(Self(Arc::new(Inner {
            keys: AuthKeys::new(&settings.jwt_secret)?,
            codes: otp::Codes::new(&settings.otp_pepper),
            sealer: Sealer::new(&settings.secretbox_key)?,
            zone_pin_key: settings.zone_pin_key,
            livekit: LiveKit::new(
                &settings.livekit_url,
                &settings.livekit_api_key,
                &settings.livekit_api_secret,
            ),
            mailer,
            mail_from: settings.mail_from,
            senders: Arc::new(Senders { fcm, apns }),
            cors_origins: settings.cors_origins,
            events: kiosk_events(&pool).await?,
            pool,
        })))
    }

    pub fn pool(&self) -> &PgPool {
        &self.pool
    }
}

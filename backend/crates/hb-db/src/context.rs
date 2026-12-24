//! The database's own rules decide who may do what: each request runs under one
//! of the three roles, with the caller's id and network set for the
//! transaction, just as PostgREST set them.

use hb_core::AppError;
use serde_json::json;
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use uuid::Uuid;

#[derive(Debug, Clone, Copy)]
pub enum Caller {
    /// Not signed in: sign-up and login checks.
    Anonymous,
    /// A kiosk, parent, campus or super user. `two_step`: a super user who also
    /// typed their authenticator code.
    User { id: Uuid, two_step: bool },
    /// The server itself: webhooks, billing and pushes.
    Server,
}

#[derive(Debug, Clone, Copy)]
pub struct Context<'a> {
    caller: Caller,
    ip: Option<&'a str>,
    zone_pin_key: Option<&'a str>,
}

impl<'a> Context<'a> {
    pub fn new(caller: Caller) -> Self {
        Self {
            caller,
            ip: None,
            zone_pin_key: None,
        }
    }

    /// The `cf-connecting-ip` of the request, for rate limits.
    pub fn from_ip(self, ip: Option<&'a str>) -> Self {
        Self { ip, ..self }
    }

    /// Only for the functions that read or set campus PINs.
    pub fn with_zone_pin_key(self, key: &'a str) -> Self {
        Self {
            zone_pin_key: Some(key),
            ..self
        }
    }
}

/// Puts the caller on a transaction that has already begun.
pub async fn apply(tx: &mut PgConnection, context: &Context<'_>) -> Result<(), AppError> {
    let (switch, claims) = match context.caller {
        Caller::Anonymous => ("set local role anon", json!({"role": "anon"})),
        Caller::User { id, two_step } => (
            "set local role authenticated",
            json!({"role": "authenticated", "sub": id, "aal": if two_step { "aal2" } else { "aal1" }}),
        ),
        Caller::Server => (
            "set local role service_role",
            json!({"role": "service_role"}),
        ),
    };
    let headers = match context.ip {
        Some(ip) => json!({"cf-connecting-ip": ip}),
        None => json!({}),
    };
    sqlx::query(
        "select set_config('request.jwt.claims', $1, true),
                set_config('request.headers', $2, true),
                set_config('app.zone_pin_key', $3, true)",
    )
    .bind(claims.to_string())
    .bind(headers.to_string())
    .bind(context.zone_pin_key.unwrap_or_default())
    .execute(&mut *tx)
    .await
    .map_err(db_error)?;
    sqlx::query(switch)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    Ok(())
}

/// A transaction acting for the caller. Everything ends with it.
pub async fn begin(
    pool: &PgPool,
    context: &Context<'_>,
) -> Result<Transaction<'static, Postgres>, AppError> {
    let mut tx = pool.begin().await.map_err(db_error)?;
    apply(&mut tx, context).await?;
    Ok(tx)
}

/// Messages from `raise exception` are written for people and are passed on;
/// every other database fault stays private.
pub fn db_error(error: sqlx::Error) -> AppError {
    let Some(raised) = error.as_database_error() else {
        return AppError::internal(error);
    };
    match raised.code().as_deref() {
        Some("P0001") => AppError::Invalid(raised.message().to_owned()),
        // A role that may not call the function or read the table.
        Some("42501") => AppError::Forbidden("You don't have access to this.".to_owned()),
        // A badly written id, date or number in the request.
        Some("22P02" | "22007" | "22008" | "22003") => {
            AppError::Invalid("Invalid request".to_owned())
        }
        _ => AppError::internal(error),
    }
}

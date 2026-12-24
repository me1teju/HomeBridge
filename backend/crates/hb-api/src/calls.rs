//! The call endpoints that hand out LiveKit passes, and LiveKit's webhook.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::http::header::AUTHORIZATION;
use axum::routing::post;
use axum::{Json, Router};
use hb_billing::{Added, Answered, CallType, StartedCall};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::extract::{Body, Signed, Who};
use crate::state::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/v1/kiosk/calls", post(start))
        .route("/v1/kiosk/calls/{id}/participants", post(add))
        .route("/v1/parent/calls/{id}/answer", post(answer))
}

/// Apart from the rest: it takes larger bodies.
pub fn webhook_route() -> Router<AppState> {
    Router::new().route("/v1/webhooks/livekit", post(webhook))
}

fn id(text: &str) -> ApiResult<Uuid> {
    text.parse()
        .map_err(|_| ApiError::bad_request("Invalid request"))
}

fn contact(slot: i32) -> ApiResult<i32> {
    if (1..=5).contains(&slot) {
        Ok(slot)
    } else {
        Err(ApiError::bad_request("Unknown contact"))
    }
}

#[derive(Deserialize)]
struct Start {
    session_id: Uuid,
    slot: i32,
    call_type: CallType,
}

async fn start(
    State(state): State<AppState>,
    Signed(claims): Signed,
    Body(body): Body<Start>,
) -> ApiResult<Json<StartedCall>> {
    Who::Kiosk.check(claims.role)?;
    let call = hb_billing::start_call(
        &state.pool,
        &state.livekit,
        claims.sub,
        body.session_id,
        contact(body.slot)?,
        body.call_type,
    )
    .await?;
    Ok(Json(call))
}

#[derive(Deserialize)]
struct Add {
    slot: i32,
}

async fn add(
    State(state): State<AppState>,
    Signed(claims): Signed,
    Path(call): Path<String>,
    Body(body): Body<Add>,
) -> ApiResult<Json<Added>> {
    Who::Kiosk.check(claims.role)?;
    let added =
        hb_billing::add_to_call(&state.pool, claims.sub, id(&call)?, contact(body.slot)?).await?;
    Ok(Json(added))
}

async fn answer(
    State(state): State<AppState>,
    Signed(claims): Signed,
    Path(call): Path<String>,
) -> ApiResult<Json<Answered>> {
    Who::Parent.check(claims.role)?;
    let answered =
        hb_billing::answer_call(&state.pool, &state.livekit, claims.sub, id(&call)?).await?;
    Ok(Json(answered))
}

/// The signature covers the exact bytes, so they are read before anything else.
/// A database fault answers 500 and LiveKit tries again.
async fn webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    let signature = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let event = state.livekit.webhook(&body, signature)?;
    hb_billing::handle_room_event(&state.pool, &state.livekit, &event).await?;
    Ok(Json(json!({"ok": true})))
}

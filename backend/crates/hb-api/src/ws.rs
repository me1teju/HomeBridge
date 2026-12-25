//! The kiosk's live connection, in place of Supabase Realtime and polling.
//!
//! The kiosk sends `{"token": "<access token>"}` first (never in the address,
//! which gets logged), then receives `ready`, `notice`, `call_status` and
//! `resync`, `session_ended` and (every 10 s) `ping` events. They only say that something changed; the
//! kiosk reads the details from the usual endpoints.

use std::time::Duration;

use axum::Router;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use hb_auth::{Claims, Role};
use hb_db::{Caller, Context, begin};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::OwnedSemaphorePermit;
use tokio::sync::broadcast::error::RecvError;
use uuid::Uuid;

use crate::extract::verify;
use crate::state::AppState;

const FIRST_MESSAGE: Duration = Duration::from_secs(10);
/// How often to check that the student is still logged in.
const RECHECK: Duration = Duration::from_secs(10);

pub fn routes() -> Router<AppState> {
    Router::new().route("/v1/ws/kiosk/{id}", get(upgrade))
}

async fn upgrade(
    State(state): State<AppState>,
    Path(session): Path<Uuid>,
    socket: WebSocketUpgrade,
) -> Response {
    // A kiosk's own slot is taken only once it has shown its token, so that
    // strangers can't use them all up.
    let Ok(greeting) = state.greetings.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    socket
        .max_message_size(4096)
        .max_frame_size(4096)
        .on_upgrade(move |socket| async move {
            listen(state, session, socket, greeting).await;
        })
}

#[derive(Deserialize)]
struct Hello {
    token: String,
}

async fn hello(state: &AppState, socket: &mut WebSocket) -> Option<Claims> {
    let Ok(Some(Ok(Message::Text(text)))) =
        tokio::time::timeout(FIRST_MESSAGE, socket.recv()).await
    else {
        return None;
    };
    let hello: Hello = serde_json::from_str(&text).ok()?;
    let claims = verify(state, &hello.token).await.ok()?;
    (claims.role == Role::Kiosk).then_some(claims)
}

/// Whether this kiosk's student session is still open.
async fn open(state: &AppState, kiosk: Uuid, session: Uuid) -> bool {
    let query = async {
        let mut tx = begin(&state.pool, &Context::new(Caller::Server))
            .await
            .ok()?;
        sqlx::query_scalar::<_, bool>(
            "select exists (select 1 from public.kiosk_sessions s
               join public.kiosks k on k.id = s.kiosk_id
              where s.id = $1 and k.auth_user_id = $2 and s.ended_at is null and k.is_enabled)",
        )
        .bind(session)
        .bind(kiosk)
        .fetch_one(&mut *tx)
        .await
        .ok()
    };
    query.await.unwrap_or(false)
}

async fn send(socket: &mut WebSocket, event: &Value) -> bool {
    socket
        .send(Message::Text(event.to_string().into()))
        .await
        .is_ok()
}

async fn listen(
    state: AppState,
    session: Uuid,
    mut socket: WebSocket,
    greeting: OwnedSemaphorePermit,
) {
    let Some(claims) = hello(&state, &mut socket).await else {
        return;
    };
    drop(greeting);
    let Ok(_slot) = state.sockets.clone().try_acquire_owned() else {
        return;
    };
    // Subscribed before the check, so nothing falls between the two.
    let mut events = state.events.subscribe();
    if !open(&state, claims.sub, session).await
        || !send(&mut socket, &json!({"type": "ready"})).await
    {
        return;
    }
    let wanted = session.to_string();
    let mut recheck = tokio::time::interval(RECHECK);
    recheck.tick().await;
    loop {
        tokio::select! {
            event = events.recv() => match event {
                // "resync" is for everyone: events may have been missed.
                Ok(event) if event["session_id"] == wanted.as_str() || event["type"] == "resync" => {
                    if !send(&mut socket, &event).await {
                        break;
                    }
                }
                // After falling behind, the kiosk is told to look for itself.
                Err(RecvError::Lagged(_)) => {
                    if !send(&mut socket, &json!({"type": "notice"})).await {
                        break;
                    }
                }
                Ok(_) => {}
                Err(RecvError::Closed) => break,
            },
            _ = recheck.tick() => {
                let still = verify_session(&state, &claims).await
                    && open(&state, claims.sub, session).await;
                if !still {
                    send(&mut socket, &json!({"type": "session_ended"})).await;
                    break;
                }
                // A message the kiosk can see, so that it too notices a
                // connection that has silently gone.
                if !send(&mut socket, &json!({"type": "ping"})).await {
                    break;
                }
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
        }
    }
}

async fn verify_session(state: &AppState, claims: &Claims) -> bool {
    hb_auth::session::is_signed_in(&state.pool, claims.sid)
        .await
        .unwrap_or(false)
}

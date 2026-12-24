//! The HomeBridge server: the `/v1` API, the kiosk's WebSocket and the
//! background jobs.

mod auth;
mod calls;
mod config;
mod error;
mod extract;
mod ops;
mod setup;
mod state;
mod workers;
mod ws;

pub use config::{ApnsSettings, Settings, SmtpSettings, required};
pub use setup::{create_super_user, prepare_database};
pub use state::AppState;
pub use workers::start_workers;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::middleware::map_response;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde_json::{Value, json};
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer};
use tower_http::trace::TraceLayer;

use crate::error::{ApiError, ApiResult};

/// Nothing the apps send comes near this.
const MAX_BODY: usize = 64 * 1024;
/// LiveKit sends participants' own metadata along.
const MAX_WEBHOOK: usize = 1024 * 1024;

/// The size limit answers in plain text; say it like everything else.
async fn too_large_as_json(response: Response) -> Response {
    if response.status() == StatusCode::PAYLOAD_TOO_LARGE {
        ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "That is too large.").into_response()
    } else {
        response
    }
}

async fn healthz() -> axum::Json<Value> {
    axum::Json(json!({"ok": true}))
}

async fn readyz(State(state): State<AppState>) -> ApiResult<axum::Json<Value>> {
    sqlx::query("select 1")
        .execute(&state.pool)
        .await
        .map_err(|error| {
            tracing::error!(?error, "not ready");
            ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "Not ready")
        })?;
    Ok(axum::Json(json!({"ok": true})))
}

async fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "Not found")
}

pub fn app(state: AppState) -> Router {
    let origins: Vec<HeaderValue> = state
        .cors_origins
        .iter()
        .filter_map(|origin| origin.parse().ok())
        .collect();
    // Only the path is logged: never headers, query strings or bodies.
    let trace = TraceLayer::new_for_http().make_span_with(|request: &Request| {
        let id = request
            .headers()
            .get("x-request-id")
            .and_then(|v| v.to_str().ok());
        tracing::info_span!("request", method = %request.method(), path = request.uri().path(), id)
    });
    let apps = Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .merge(auth::routes())
        .merge(calls::routes())
        .merge(ops::routes())
        .merge(ws::routes())
        .fallback(not_found)
        .layer(RequestBodyLimitLayer::new(MAX_BODY));
    let livekit = calls::webhook_route().layer(RequestBodyLimitLayer::new(MAX_WEBHOOK));
    let router = apps
        .merge(livekit)
        .with_state(state)
        .layer(map_response(too_large_as_json))
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(trace)
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid));
    router.layer(
        CorsLayer::new()
            .allow_origin(AllowOrigin::list(origins))
            .allow_methods([
                Method::GET,
                Method::POST,
                Method::PUT,
                Method::PATCH,
                Method::DELETE,
            ])
            .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]),
    )
}

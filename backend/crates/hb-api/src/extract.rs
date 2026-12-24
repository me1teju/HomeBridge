//! Who is asking, and from which network.

use axum::body::Bytes;
use axum::extract::{FromRequest, FromRequestParts, Request};
use axum::http::StatusCode;
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use hb_auth::{Aal, Claims, Role, session};
use hb_db::{Caller, Context};

use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

/// Only Cloudflare's `cf-connecting-ip`: callers can write anything into
/// `x-forwarded-for`. Without it, everyone shares the "unknown" bucket.
pub struct ClientIp(pub String);

impl<S: Send + Sync> FromRequestParts<S> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        let ip = parts
            .headers
            .get("cf-connecting-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<std::net::IpAddr>().ok())
            .map_or_else(|| "unknown".to_owned(), |ip| ip.to_string());
        Ok(Self(ip))
    }
}

/// A JSON body. A bad one is refused in the same shape as everything else.
pub struct Body<T>(pub T);

impl<S: Send + Sync, T: serde::de::DeserializeOwned> FromRequest<S> for Body<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> ApiResult<Self> {
        let bytes = Bytes::from_request(request, state)
            .await
            .map_err(|refused| ApiError::new(refused.status(), "Invalid request"))?;
        serde_json::from_slice(&bytes)
            .map(Self)
            .map_err(|_| ApiError::bad_request("Invalid request"))
    }
}

/// A valid access token whose sign-in has not ended.
pub async fn verify(state: &AppState, token: &str) -> ApiResult<Claims> {
    let claims = state.keys.verify(token)?;
    if !session::is_signed_in(&state.pool, claims.sid).await? {
        return Err(ApiError::sign_in_again());
    }
    Ok(claims)
}

pub struct Signed(pub Claims);

impl FromRequestParts<AppState> for Signed {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        let token = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or_else(ApiError::sign_in_again)?;
        verify(state, token).await.map(Self)
    }
}

/// Which kind of account an endpoint is for. The database checks again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Who {
    Anyone,
    Kiosk,
    Parent,
    /// A campus team or a super user.
    Staff,
    Super,
}

impl Who {
    pub fn check(self, role: Role) -> ApiResult<()> {
        let fits = match self {
            Who::Anyone => true,
            Who::Kiosk => role == Role::Kiosk,
            Who::Parent => role == Role::Parent,
            Who::Staff => matches!(role, Role::Zone | Role::Super),
            Who::Super => role == Role::Super,
        };
        if fits {
            Ok(())
        } else {
            Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "You don't have access to this.",
            ))
        }
    }
}

/// The database context of a signed-in caller.
pub fn context<'a>(claims: &Claims, ip: &'a str) -> Context<'a> {
    Context::new(Caller::User {
        id: claims.sub,
        two_step: claims.aal == Aal::Aal2,
    })
    .from_ip(Some(ip))
}

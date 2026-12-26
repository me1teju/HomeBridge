//! Signing in: what Supabase Auth and the login Edge Functions did.

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{delete, post};
use axum::{Json, Router};
use hb_auth::otp::Purpose;
use hb_auth::{Aal, Claims, Role, Verified, mail, password, session, totp};
use hb_core::AppError;
use hb_db::{Caller, Context, begin};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::extract::{Body, ClientIp, Signed, Who, context};
use crate::state::AppState;

/// Sign-ins last until signed out; each refresh starts the year again.
const SESSION: Duration = Duration::from_secs(365 * 24 * 60 * 60);
const QUARTER_HOUR: f64 = 15.0 * 60.0;
const HOUR: f64 = 60.0 * 60.0;
const MIN_PASSWORD: usize = 8;
const WRONG_CODE: &str = "That code is wrong or has expired. Use the code from the newest email.";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/v1/auth/refresh", post(refresh))
        .route("/v1/auth/logout", post(logout))
        .route("/v1/auth/kiosk/anonymous", post(kiosk_anonymous))
        .route("/v1/auth/parent/signup/start", post(signup_start))
        .route("/v1/auth/parent/signup/verify", post(signup_verify))
        .route("/v1/auth/parent/login", post(parent_login))
        .route("/v1/auth/parent/reset/start", post(parent_reset_start))
        .route("/v1/auth/parent/reset/verify", post(parent_reset_verify))
        .route("/v1/auth/parent/account", delete(delete_account))
        .route("/v1/auth/zone/login", post(zone_login))
        .route("/v1/auth/super/login", post(super_login))
        .route("/v1/auth/super/mfa/enroll", post(mfa_enroll))
        .route("/v1/auth/super/mfa/verify", post(mfa_verify))
        .route("/v1/auth/super/reset/start", post(super_reset_start))
        .route("/v1/auth/super/reset/verify", post(super_reset_verify))
        .route("/v1/super/zones", post(create_campus))
}

fn kind(role: Role) -> &'static str {
    match role {
        Role::Super => "super",
        Role::Zone => "zone",
        Role::Parent => "parent",
        Role::Kiosk => "kiosk",
    }
}

fn role_of(kind: &str) -> ApiResult<Role> {
    match kind {
        "super" => Ok(Role::Super),
        "zone" => Ok(Role::Zone),
        "parent" => Ok(Role::Parent),
        "kiosk" => Ok(Role::Kiosk),
        _ => Err(ApiError::sign_in_again()),
    }
}

/// A new pair of tokens for `user`.
async fn signed_in(
    state: &AppState,
    user: Uuid,
    role: Role,
    aal: Aal,
    device: Option<&str>,
) -> ApiResult<(Value, Uuid)> {
    let session = session::create(&state.pool, user, device, aal, SESSION).await?;
    Ok((tokens(state, &session, role)?, session.id))
}

fn tokens(state: &AppState, session: &session::Session, role: Role) -> ApiResult<Value> {
    let access = state.keys.issue(
        session.user_id,
        role,
        session.aal,
        session.id,
        session.device_id.as_deref(),
    )?;
    Ok(json!({"access_token": access, "refresh_token": session.token, "expires_in": 900}))
}

// ---- rate limits, in the database so that every server shares them ----

/// Counts this try against each key; refuses if any is over. `failures_only`
/// keys count only the tries not later marked good.
pub(crate) async fn take(
    state: &AppState,
    limits: &[(String, i32, bool)],
    seconds: f64,
) -> ApiResult<Vec<i64>> {
    let keys: Vec<&str> = limits.iter().map(|l| l.0.as_str()).collect();
    let maxes: Vec<i32> = limits.iter().map(|l| l.1).collect();
    let failures: Vec<bool> = limits.iter().map(|l| l.2).collect();
    let mut tx = begin(&state.pool, &Context::new(Caller::Server)).await?;
    let tries: Option<Vec<i64>> =
        sqlx::query_scalar("select public.throttle_take($1, $2, $3, make_interval(secs => $4))")
            .bind(keys)
            .bind(maxes)
            .bind(failures)
            .bind(seconds)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    tries.ok_or_else(ApiError::too_many)
}

pub(crate) async fn mark_ok(state: &AppState, tries: &[i64]) -> ApiResult<()> {
    let mut tx = begin(&state.pool, &Context::new(Caller::Server)).await?;
    sqlx::query("select public.throttle_mark_ok($1)")
        .bind(tries)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

// ---- accounts ----

#[derive(sqlx::FromRow)]
struct Account {
    id: Uuid,
    password_hash: Option<String>,
    confirmed: bool,
}

fn clean_email(email: &str) -> ApiResult<String> {
    let email = email.trim().to_lowercase();
    let looks_right = email.len() <= 254
        && email
            .split_once('@')
            .is_some_and(|(name, domain)| !name.is_empty() && domain.contains('.'));
    if looks_right && !email.contains(char::is_whitespace) {
        Ok(email)
    } else {
        Err(ApiError::bad_request("Please enter a valid email address"))
    }
}

async fn account(state: &AppState, email: &str, role: Role) -> ApiResult<Option<Account>> {
    Ok(sqlx::query_as(
        "select id, password_hash, email_confirmed_at is not null as confirmed
           from users where lower(email) = $1 and kind = $2",
    )
    .bind(email.trim().to_lowercase())
    .bind(kind(role))
    .fetch_optional(&state.pool)
    .await?)
}

/// Argon2 is deliberately slow, so it runs off the request threads.
async fn check_password(
    state: &AppState,
    given: String,
    stored: Option<String>,
) -> ApiResult<Verified> {
    let _worker = state
        .passwords
        .acquire()
        .await
        .map_err(AppError::internal)?;
    tokio::task::spawn_blocking(move || password::verify(&given, stored.as_deref().unwrap_or("")))
        .await
        .map_err(|e| AppError::internal(e).into())
}

fn long_enough(password: &str) -> ApiResult<()> {
    if password.chars().count() < MIN_PASSWORD {
        return Err(ApiError::bad_request(
            "Password must be at least 8 characters",
        ));
    }
    Ok(())
}

async fn hash_password(state: &AppState, given: String) -> ApiResult<String> {
    long_enough(&given)?;
    let _worker = state
        .passwords
        .acquire()
        .await
        .map_err(AppError::internal)?;
    Ok(tokio::task::spawn_blocking(move || password::hash(&given))
        .await
        .map_err(AppError::internal)??)
}

async fn set_password(state: &AppState, user: Uuid, hash: &str) -> ApiResult<()> {
    sqlx::query(
        "update users set password_hash = $2, updated_at = now(),
                email_confirmed_at = coalesce(email_confirmed_at, now())
          where id = $1",
    )
    .bind(user)
    .bind(hash)
    .execute(&state.pool)
    .await?;
    Ok(())
}

// ---- email codes ----

async fn email_code(state: &AppState, ip: &str, email: &str, purpose: Purpose) -> ApiResult<()> {
    let Some(mailer) = &state.mailer else {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Email is not set up on the server yet.",
        ));
    };
    let limits = [
        (format!("code-ip:{ip}"), 20, false),
        (format!("code-email:{email}"), 5, false),
    ];
    take(state, &limits, HOUR).await.map_err(|_| {
        ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many codes sent. Please wait an hour and try again.",
        )
    })?;
    let code = state.codes.issue(&state.pool, email, purpose).await?;
    let message = mail::code_email(&state.mail_from, email, purpose, &code)?;
    mailer.send(message).await?;
    Ok(())
}

async fn check_code(
    state: &AppState,
    ip: &str,
    email: &str,
    purpose: Purpose,
    code: &str,
) -> ApiResult<()> {
    take(state, &[(format!("code-try-ip:{ip}"), 20, false)], HOUR).await?;
    if state
        .codes
        .verify(&state.pool, email, purpose, code.trim())
        .await?
    {
        Ok(())
    } else {
        Err(ApiError::bad_request(WRONG_CODE))
    }
}

// ---- everyone ----

#[derive(Deserialize)]
struct Refresh {
    refresh_token: String,
}

async fn refresh(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<Refresh>,
) -> ApiResult<Json<Value>> {
    take(&state, &[(format!("refresh-ip:{ip}"), 60, false)], 60.0).await?;
    let session = session::rotate(&state.pool, &body.refresh_token, SESSION).await?;
    let kind: String = sqlx::query_scalar("select kind from users where id = $1")
        .bind(session.user_id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(tokens(&state, &session, role_of(&kind)?)?))
}

async fn logout(State(state): State<AppState>, Signed(claims): Signed) -> ApiResult<Json<Value>> {
    session::revoke(&state.pool, claims.sid).await?;
    Ok(Json(Value::Null))
}

async fn kiosk_anonymous(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
) -> ApiResult<Json<Value>> {
    take(
        &state,
        &[(format!("kiosk-ip:{ip}"), 30, false)],
        QUARTER_HOUR,
    )
    .await?;
    let user: Uuid = sqlx::query_scalar("insert into users (kind) values ('kiosk') returning id")
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(
        signed_in(&state, user, Role::Kiosk, Aal::Aal1, None)
            .await?
            .0,
    ))
}

// ---- parents ----

/// One phone at a time: an app sends its device id, which is remembered and
/// the other sign-ins end. A login without one (the account deletion web page)
/// leaves the phone alone.
async fn parent_tokens(
    state: &AppState,
    ip: &str,
    user: Uuid,
    device: Option<&str>,
) -> ApiResult<Value> {
    let (tokens, session) = signed_in(state, user, Role::Parent, Aal::Aal1, device).await?;
    let registered: bool =
        sqlx::query_scalar("select exists (select 1 from public.parents where id = $1)")
            .bind(user)
            .fetch_one(&mut *begin(&state.pool, &Context::new(Caller::Server)).await?)
            .await?;
    if registered && let Some(device) = device {
        let claims = Claims {
            sub: user,
            role: Role::Parent,
            aal: Aal::Aal1,
            sid: session,
            dev: Some(device.to_owned()),
            iat: 0,
            exp: 0,
        };
        let mut tx = begin(&state.pool, &context(&claims, ip)).await?;
        sqlx::query("select public.parent_claim_device($1)")
            .bind(device)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    if device.is_some() {
        session::revoke_others(&state.pool, user, session).await?;
    }
    Ok(tokens)
}

#[derive(Deserialize)]
struct SignupStart {
    phone: String,
    email: String,
}

async fn signup_start(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<SignupStart>,
) -> ApiResult<Json<Value>> {
    let email = clean_email(&body.email)?;
    let anonymous = Context::new(Caller::Anonymous).from_ip(Some(&ip));
    let mut tx = begin(&state.pool, &anonymous).await?;
    let status: Value = sqlx::query_scalar("select public.parent_signup_status($1)::jsonb")
        .bind(&body.phone)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    if status["ok"] != true {
        return Err(ApiError::bad_request(
            status["error"].as_str().unwrap_or("Please try again."),
        ));
    }

    let taken: bool = sqlx::query_scalar(
        "select exists (select 1 from users where lower(email) = $1
                          and (email_confirmed_at is not null or kind <> 'parent'))",
    )
    .bind(&email)
    .fetch_one(&state.pool)
    .await?;
    if taken {
        return Ok(Json(json!({"exists": true})));
    }
    // No password yet: it is set with the code, so only whoever reads this
    // mailbox can choose it.
    sqlx::query("insert into users (kind, email) values ('parent', $1) on conflict do nothing")
        .bind(&email)
        .execute(&state.pool)
        .await?;
    email_code(&state, &ip, &email, Purpose::Signup).await?;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct SignupVerify {
    email: String,
    code: String,
    phone: String,
    password: String,
    device_id: Option<String>,
}

async fn signup_verify(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<SignupVerify>,
) -> ApiResult<Json<Value>> {
    let email = clean_email(&body.email)?;
    long_enough(&body.password)?;
    // The code first: it carries the rate limit, and hashing is costly.
    check_code(&state, &ip, &email, Purpose::Signup, &body.code).await?;
    let hash = hash_password(&state, body.password).await?;
    let user = account(&state, &email, Role::Parent)
        .await?
        .ok_or_else(|| ApiError::bad_request(WRONG_CODE))?;
    set_password(&state, user.id, &hash).await?;

    // Saving the phone number can fail (taken meanwhile). The account is made,
    // so they are signed in and told, and the profile screen tries again.
    let claims = Claims {
        sub: user.id,
        role: Role::Parent,
        aal: Aal::Aal1,
        sid: Uuid::nil(),
        dev: None,
        iat: 0,
        exp: 0,
    };
    let mut tx = begin(&state.pool, &context(&claims, &ip)).await?;
    let saved = sqlx::query("select public.register_parent($1, '')")
        .bind(&body.phone)
        .execute(&mut *tx)
        .await;
    let profile_error = match saved {
        Ok(_) => {
            tx.commit().await?;
            None
        }
        Err(error) => Some(ApiError::from(error)),
    };
    let mut reply = parent_tokens(&state, &ip, user.id, body.device_id.as_deref()).await?;
    if let Some(error) = profile_error {
        reply["profile_error"] = json!(error.message());
    }
    Ok(Json(reply))
}

#[derive(Deserialize)]
struct ParentLogin {
    phone: String,
    password: String,
    device_id: Option<String>,
}

async fn parent_login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<ParentLogin>,
) -> ApiResult<Json<Value>> {
    if body.phone.is_empty() || body.password.is_empty() {
        return Err(ApiError::bad_request(
            "Enter your phone number and password.",
        ));
    }
    let digits: String = body.phone.chars().filter(char::is_ascii_digit).collect();
    let digits = &digits[digits.len().saturating_sub(10)..];
    // As `parent-login`: all tries from a network, and wrong ones per phone.
    let limits = [
        (format!("parent-ip:{ip}"), 60, false),
        (format!("parent-phone-ip:{digits}:{ip}"), 10, true),
        (format!("parent-phone:{digits}"), 50, true),
    ];
    let tries = take(&state, &limits, QUARTER_HOUR).await?;

    let mut tx = begin(&state.pool, &Context::new(Caller::Server)).await?;
    let email: Option<String> = sqlx::query_scalar("select public.parent_login_email($1)")
        .bind(&body.phone)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let user = match email {
        Some(email) => account(&state, &email, Role::Parent).await?,
        None => None,
    };
    let Some(user) = user else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "No account found with this phone number.",
        )
        .with_code("no_account"));
    };

    let checked = check_password(&state, body.password.clone(), user.password_hash).await?;
    if checked == Verified::No {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Wrong password entered.",
        ));
    }
    if !user.confirmed {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Please confirm your email first (check your inbox for the code).",
        ));
    }
    mark_ok(&state, &tries).await?;
    if checked == Verified::YesRehash {
        set_password(
            &state,
            user.id,
            &hash_password(&state, body.password).await?,
        )
        .await?;
    }
    Ok(Json(
        parent_tokens(&state, &ip, user.id, body.device_id.as_deref()).await?,
    ))
}

#[derive(Deserialize)]
struct ResetStart {
    email: String,
}

#[derive(Deserialize)]
struct ResetVerify {
    email: String,
    code: String,
    password: String,
    device_id: Option<String>,
}

/// Is there such an account? Then email it a code. The database limits how
/// often one network may ask.
async fn reset_start(
    state: &AppState,
    ip: &str,
    email: &str,
    exists: &'static str,
) -> ApiResult<Json<Value>> {
    let email = clean_email(email)?;
    let anonymous = Context::new(Caller::Anonymous).from_ip(Some(ip));
    let mut tx = begin(&state.pool, &anonymous).await?;
    let found: bool = sqlx::query_scalar(exists)
        .bind(&email)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    if found {
        email_code(state, ip, &email, Purpose::Reset).await?;
    }
    Ok(Json(json!({"exists": found})))
}

/// The code proves the mailbox: set the password and sign every phone out.
async fn reset_password(
    state: &AppState,
    ip: &str,
    body: &ResetVerify,
    role: Role,
) -> ApiResult<Uuid> {
    let email = clean_email(&body.email)?;
    long_enough(&body.password)?;
    check_code(state, ip, &email, Purpose::Reset, &body.code).await?;
    let hash = hash_password(state, body.password.clone()).await?;
    let user = account(state, &email, role)
        .await?
        .ok_or_else(|| ApiError::bad_request(WRONG_CODE))?;
    set_password(state, user.id, &hash).await?;
    session::revoke_all(&state.pool, user.id).await?;
    Ok(user.id)
}

async fn parent_reset_start(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<ResetStart>,
) -> ApiResult<Json<Value>> {
    reset_start(
        &state,
        &ip,
        &body.email,
        "select public.parent_email_exists($1)",
    )
    .await
}

async fn parent_reset_verify(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<ResetVerify>,
) -> ApiResult<Json<Value>> {
    let user = reset_password(&state, &ip, &body, Role::Parent).await?;
    Ok(Json(
        parent_tokens(&state, &ip, user, body.device_id.as_deref()).await?,
    ))
}

#[derive(Deserialize)]
struct DeleteAccount {
    password: String,
}

/// As `delete-account`: the password again, and not during a call. The call
/// history stays with the student.
async fn delete_account(
    State(state): State<AppState>,
    Signed(claims): Signed,
    Body(body): Body<DeleteAccount>,
) -> ApiResult<Json<Value>> {
    Who::Parent.check(claims.role)?;
    take(
        &state,
        &[(format!("delete:{}", claims.sub), 10, false)],
        QUARTER_HOUR,
    )
    .await?;
    let stored: Option<String> =
        sqlx::query_scalar("select password_hash from users where id = $1")
            .bind(claims.sub)
            .fetch_one(&state.pool)
            .await?;
    // Not 401, which apps read as "your sign-in has ended".
    if check_password(&state, body.password, stored).await? == Verified::No {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Wrong password entered.",
        ));
    }
    let mut tx = begin(&state.pool, &Context::new(Caller::Server)).await?;
    let busy: bool = sqlx::query_scalar(
        "select exists (select 1 from public.call_participants p
           join public.calls c on c.id = p.call_id
          where p.parent_id = $1 and p.outcome in ('ringing', 'joined')
            and c.status in ('ringing', 'connected'))",
    )
    .bind(claims.sub)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    if busy {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "You are in a call right now. Please end the call first, then try again.",
        ));
    }
    sqlx::query("delete from users where id = $1 and kind = 'parent'")
        .bind(claims.sub)
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({"ok": true})))
}

// ---- campus teams ----

#[derive(Deserialize)]
struct ZoneLogin {
    campus_id: String,
    pin: String,
}

/// As `zone-login`: the database checks the PIN and locks a campus after five
/// wrong tries; these limits stop one network trying many campuses.
async fn zone_login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<ZoneLogin>,
) -> ApiResult<Json<Value>> {
    let ip_key = format!("zone-ip:{ip}");
    // Counted before the PIN is looked at, so guesses sent at once count too.
    // Each counts as wrong until it is marked right.
    let limits = [
        (ip_key.clone(), 20, false),
        ("zone-all".to_owned(), i32::MAX, false),
    ];
    let tries = take(&state, &limits, 900.0).await?;
    let server = Context::new(Caller::Server).with_zone_pin_key(&state.zone_pin_key);
    let mut tx = begin(&state.pool, &server).await?;
    // This try is already in the counts, hence one more than the limit itself.
    let (all_ok, ip_clean): (bool, bool) = sqlx::query_as(
        "select public.throttle_ok('zone-all', 61, interval '15 minutes', true),
                public.throttle_ok($1, 4, interval '15 minutes', true)",
    )
    .bind(&ip_key)
    .fetch_one(&mut *tx)
    .await?;
    // A flood of wrong logins stops unfamiliar networks, not clean ones.
    if !all_ok && !ip_clean {
        // Refused without a look, so it is not another wrong one.
        mark_ok(&state, &tries).await?;
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many wrong Campus logins right now. Please wait 15 minutes and try again.",
        ));
    }
    let check: Value = sqlx::query_scalar("select public.zone_login_check($1, $2)::jsonb")
        .bind(&body.campus_id)
        .bind(&body.pin)
        .fetch_one(&mut *tx)
        .await?;
    let ok = check["ok"] == true;
    tx.commit().await?;
    if !ok {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            check["error"].as_str().unwrap_or("Could not log in."),
        ));
    }
    mark_ok(&state, &tries).await?;
    let user: Uuid = check["user_id"]
        .as_str()
        .and_then(|id| id.parse().ok())
        .ok_or_else(ApiError::sign_in_again)?;
    Ok(Json(
        signed_in(&state, user, Role::Zone, Aal::Aal1, None)
            .await?
            .0,
    ))
}

#[derive(Deserialize)]
struct NewCampus {
    login_id: String,
    name: String,
    pin: String,
}

/// As `create-zone`: a hidden account with no password, then the campus.
async fn create_campus(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Signed(claims): Signed,
    Body(body): Body<NewCampus>,
) -> ApiResult<Json<Value>> {
    Who::Super.check(claims.role)?;
    if body.pin.len() != 6 || !body.pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ApiError::bad_request("The PIN must be exactly 6 numbers"));
    }
    let user: Uuid = sqlx::query_scalar(
        "insert into users (kind, email, email_confirmed_at)
         values ('zone', 'zone-' || gen_random_uuid() || '@zones.homebridge.invalid', now())
         returning id",
    )
    .fetch_one(&state.pool)
    .await?;
    let made: ApiResult<()> = async {
        let context = context(&claims, &ip).with_zone_pin_key(&state.zone_pin_key);
        let mut tx = begin(&state.pool, &context).await?;
        sqlx::query("select public.super_create_zone($1, $2, $3, $4)")
            .bind(user)
            .bind(&body.login_id)
            .bind(&body.name)
            .bind(&body.pin)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
    .await;
    if let Err(error) = made {
        sqlx::query("delete from users where id = $1")
            .bind(user)
            .execute(&state.pool)
            .await?;
        return Err(error);
    }
    Ok(Json(json!({"id": user})))
}

// ---- super users ----

#[derive(Deserialize)]
struct SuperLogin {
    email: String,
    password: String,
}

async fn super_login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<SuperLogin>,
) -> ApiResult<Json<Value>> {
    let wrong = || ApiError::new(StatusCode::UNAUTHORIZED, "Wrong email or password.");
    let email = clean_email(&body.email).map_err(|_| wrong())?;
    // Wrong tries count per address and network, so that one network can't lock
    // the real user out; the wider limit stops guessing from many.
    let limits = [
        (format!("super-ip:{ip}"), 20, false),
        (format!("super-email-ip:{email}:{ip}"), 10, true),
        (format!("super-email:{email}"), 50, true),
    ];
    let tries = take(&state, &limits, QUARTER_HOUR).await?;
    let user = account(&state, &email, Role::Super).await?;
    let stored = user.as_ref().and_then(|u| u.password_hash.clone());
    let checked = check_password(&state, body.password.clone(), stored).await?;
    let active: bool = match &user {
        None => false,
        Some(user) => {
            let mut tx = begin(&state.pool, &Context::new(Caller::Server)).await?;
            sqlx::query_scalar(
                "select exists (select 1 from public.staff where id = $1
                   and role = 'super_user' and is_active and deleted_at is null)",
            )
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?
        }
    };
    let (Some(user), true, false) = (user, active, checked == Verified::No) else {
        return Err(wrong());
    };
    mark_ok(&state, &tries).await?;
    if checked == Verified::YesRehash {
        set_password(
            &state,
            user.id,
            &hash_password(&state, body.password).await?,
        )
        .await?;
    }
    let enrolled: bool = sqlx::query_scalar(
        "select exists (select 1 from mfa_factors where user_id = $1 and verified_at is not null)",
    )
    .bind(user.id)
    .fetch_one(&state.pool)
    .await?;
    let mut reply = signed_in(&state, user.id, Role::Super, Aal::Aal1, None)
        .await?
        .0;
    reply["mfa_enrolled"] = json!(enrolled);
    Ok(Json(reply))
}

async fn mfa_enroll(
    State(state): State<AppState>,
    Signed(claims): Signed,
) -> ApiResult<Json<Value>> {
    Who::Super.check(claims.role)?;
    let secret = totp::new_secret();
    let email: String = sqlx::query_scalar("select email from users where id = $1")
        .bind(claims.sub)
        .fetch_one(&state.pool)
        .await?;
    // A verified authenticator is never replaced from here: a stolen password
    // would be enough to take over the second step.
    let saved = sqlx::query(
        "insert into mfa_factors (user_id, secret_encrypted) values ($1, $2)
         on conflict (user_id) do update set secret_encrypted = excluded.secret_encrypted
          where mfa_factors.verified_at is null",
    )
    .bind(claims.sub)
    .bind(state.sealer.seal(&secret)?)
    .execute(&state.pool)
    .await?;
    if saved.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "An authenticator is already set up for this account.",
        ));
    }
    Ok(Json(json!({
        "secret": totp::base32(&secret),
        "otpauth_url": totp::otpauth_url(&secret, &email)?,
    })))
}

#[derive(Deserialize)]
struct Code {
    code: String,
}

async fn mfa_verify(
    State(state): State<AppState>,
    Signed(claims): Signed,
    Body(body): Body<Code>,
) -> ApiResult<Json<Value>> {
    Who::Super.check(claims.role)?;
    take(
        &state,
        &[(format!("mfa:{}", claims.sub), 10, false)],
        QUARTER_HOUR,
    )
    .await?;
    let sealed: Option<Vec<u8>> =
        sqlx::query_scalar("select secret_encrypted from mfa_factors where user_id = $1")
            .bind(claims.sub)
            .fetch_optional(&state.pool)
            .await?;
    let Some(sealed) = sealed else {
        return Err(ApiError::bad_request("Set up your authenticator first."));
    };
    let secret = state.sealer.open(&sealed)?;
    let now = u64::try_from(chrono::Utc::now().timestamp()).map_err(AppError::internal)?;
    if !totp::use_code(&state.pool, claims.sub, &secret, body.code.trim(), now).await? {
        return Err(ApiError::bad_request(
            "That code is wrong. Check the newest code in your authenticator app.",
        ));
    }
    sqlx::query(
        "update mfa_factors set verified_at = now() where user_id = $1 and verified_at is null",
    )
    .bind(claims.sub)
    .execute(&state.pool)
    .await?;
    session::revoke(&state.pool, claims.sid).await?;
    Ok(Json(
        signed_in(&state, claims.sub, Role::Super, Aal::Aal2, None)
            .await?
            .0,
    ))
}

async fn super_reset_start(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<ResetStart>,
) -> ApiResult<Json<Value>> {
    reset_start(
        &state,
        &ip,
        &body.email,
        "select public.staff_email_exists($1)",
    )
    .await
}

/// The new password still needs the authenticator code afterwards.
async fn super_reset_verify(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(body): Body<ResetVerify>,
) -> ApiResult<Json<Value>> {
    reset_password(&state, &ip, &body, Role::Super).await?;
    Ok(Json(json!({"ok": true})))
}

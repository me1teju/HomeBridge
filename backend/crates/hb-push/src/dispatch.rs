//! Takes queued pushes and sends each to the right phones. What to send comes
//! from the database's `claim_*` functions, which hand every push out once: a
//! forged or repeated job finds nothing. A send that fails after the claim is
//! recorded but not repeated, as before.

use hb_core::AppError;
use hb_db::{Caller, Context, begin, db_error};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use sqlx::PgPool;
use sqlx::types::Json;
use uuid::Uuid;

use crate::{Apns, Delivery, Fcm, LimitAlert, messages, outbox};

const BATCH: i64 = 50;
const TEST_CALLER: &str = "Hello Bheta test call";

/// Either may be missing while it isn't set up; those pushes are skipped.
pub struct Senders {
    pub fcm: Option<Fcm>,
    pub apns: Option<Apns>,
}

#[derive(Deserialize)]
struct Ring {
    token: String,
    call_id: Value,
    call_type: String,
    student_name: String,
    voip: Option<String>,
}

#[derive(Deserialize)]
struct CallEnded {
    call_id: String,
    status: String,
    tokens: Vec<String>,
    ios_tokens: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct AddedEnded {
    token: String,
    call_id: String,
    status: String,
    voip: Option<String>,
}

#[derive(Deserialize)]
struct TestRing {
    token: String,
    test_id: Value,
    voip: Option<String>,
}

#[derive(Deserialize)]
struct Notice {
    token: Option<String>,
    kind: String,
    student_name: String,
}

#[derive(Deserialize)]
struct Alert {
    alert_id: i64,
    kind: String,
    zone: String,
    zone_name: String,
    limit_value: rust_decimal::Decimal,
    total_today: rust_decimal::Decimal,
    tokens: Vec<String>,
}

fn text(value: &Value) -> String {
    value
        .as_str()
        .map_or_else(|| value.to_string(), str::to_owned)
}

/// Sends everything that is due. Returns how many jobs were taken.
pub async fn run_once(pool: &PgPool, senders: &Senders) -> Result<usize, AppError> {
    let jobs = outbox::claim(pool, BATCH).await?;
    for job in &jobs {
        match deliver(pool, senders, &job.kind, &job.ref_id).await {
            Ok(true) => outbox::sent(pool, job.id).await?,
            Ok(false) => outbox::failed(pool, job.id, "not delivered").await?,
            Err(error) => {
                tracing::warn!(kind = %job.kind, ?error, "push failed");
                outbox::failed(pool, job.id, &format!("{error:?}")).await?;
            }
        }
    }
    Ok(jobs.len())
}

#[derive(Clone, Copy)]
enum Id {
    Uuid(Uuid),
    Number(i64),
}

/// Runs a claim function as the server. `None`: nothing to send.
async fn claim<T: DeserializeOwned + Send + Unpin + 'static>(
    pool: &PgPool,
    function: &'static str,
    id: Id,
) -> Result<Option<T>, AppError> {
    let mut tx = begin(pool, &Context::new(Caller::Server)).await?;
    let query = sqlx::query_scalar::<_, Option<Json<T>>>(function);
    let query = match id {
        Id::Uuid(id) => query.bind(id),
        Id::Number(id) => query.bind(id),
    };
    let found = query.fetch_one(&mut *tx).await.map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(found.map(|json| json.0))
}

async fn forget(pool: &PgPool, sql: &'static str, token: &str) -> Result<(), AppError> {
    let mut tx = begin(pool, &Context::new(Caller::Server)).await?;
    sqlx::query(sql)
        .bind(token)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)
}

const FORGET_ANDROID: &str = "update parents set push_token = null where push_token = $1";
const FORGET_IPHONE: &str =
    "update parents set voip_token = null, voip_push_token = null where voip_token = $1";
const FORGET_STAFF: &str = "select public.forget_staff_push_token($1)";

/// Sends one Firebase message; `false` means it may be worth knowing it failed.
async fn android(
    pool: &PgPool,
    senders: &Senders,
    message: &Value,
    forget_with: &'static str,
) -> Result<bool, AppError> {
    let Some(fcm) = &senders.fcm else {
        return Ok(true);
    };
    let delivery = fcm.send(message).await?;
    if delivery == Delivery::DeadToken {
        let token = message["token"].as_str().unwrap_or_default();
        forget(pool, forget_with, token).await?;
    }
    Ok(delivery != Delivery::Failed)
}

/// An iPhone with a VoIP address rings through Apple; everything else (and every
/// iPhone until Apple is set up) through Firebase.
async fn ring(
    pool: &PgPool,
    senders: &Senders,
    token: &str,
    voip: Option<&str>,
    call_id: &str,
    call_type: &str,
    student_name: &str,
) -> Result<bool, AppError> {
    if let (Some(apns), Some(device)) = (&senders.apns, voip) {
        let data = messages::voip(call_id, call_type, student_name);
        let delivery = apns.send_voip(device, &data).await?;
        if delivery == Delivery::DeadToken {
            forget(pool, FORGET_IPHONE, device).await?;
        }
        return Ok(delivery != Delivery::Failed);
    }
    let message = messages::incoming_call(token, call_id, call_type, student_name);
    android(pool, senders, &message, FORGET_ANDROID).await
}

async fn deliver(
    pool: &PgPool,
    senders: &Senders,
    kind: &str,
    reference: &str,
) -> Result<bool, AppError> {
    let uuid = || reference.parse().map(Id::Uuid).map_err(AppError::internal);
    let number = || {
        reference
            .parse()
            .map(Id::Number)
            .map_err(AppError::internal)
    };
    match kind {
        "incoming_call" => {
            let sql = "select public.claim_incoming_call_push($1)";
            let Some(found) = claim::<Ring>(pool, sql, uuid()?).await? else {
                return Ok(true);
            };
            let call = text(&found.call_id);
            ring(
                pool,
                senders,
                &found.token,
                found.voip.as_deref(),
                &call,
                &found.call_type,
                &found.student_name,
            )
            .await
        }
        "test_call" => {
            let sql = "select public.claim_test_call_push($1)";
            let Some(found) = claim::<TestRing>(pool, sql, uuid()?).await? else {
                return Ok(true);
            };
            // "test-" tells the phone this is the setup test.
            let call = format!("test-{}", text(&found.test_id));
            ring(
                pool,
                senders,
                &found.token,
                found.voip.as_deref(),
                &call,
                "audio",
                TEST_CALLER,
            )
            .await
        }
        "call_update" => {
            let sql = "select public.claim_call_end_push($1)";
            let Some(found) = claim::<CallEnded>(pool, sql, uuid()?).await? else {
                return Ok(true);
            };
            let iphones = found.ios_tokens.unwrap_or_default();
            let mut all = true;
            for token in &found.tokens {
                let message = messages::call_update(
                    token,
                    &found.call_id,
                    &found.status,
                    iphones.contains(token),
                );
                all &= android(pool, senders, &message, FORGET_ANDROID).await?;
            }
            Ok(all)
        }
        "participant_update" => {
            let sql = "select public.claim_participant_end_push($1)";
            let Some(found) = claim::<AddedEnded>(pool, sql, uuid()?).await? else {
                return Ok(true);
            };
            let message = messages::call_update(
                &found.token,
                &found.call_id,
                &found.status,
                found.voip.is_some(),
            );
            android(pool, senders, &message, FORGET_ANDROID).await
        }
        "notice" => {
            let sql = "select public.claim_notice_push($1)";
            let found = claim::<Notice>(pool, sql, number()?).await?;
            // Only missed calls: parents are never told about tokens.
            let Some(Notice {
                token: Some(token),
                kind,
                student_name,
            }) = found
            else {
                return Ok(true);
            };
            if kind != "missed_call" {
                return Ok(true);
            }
            let message = messages::missed_call(&token, &student_name);
            android(pool, senders, &message, FORGET_ANDROID).await
        }
        "limit_alert" => {
            let sql = "select public.claim_limit_alert_push($1)";
            let Some(found) = claim::<Alert>(pool, sql, number()?).await? else {
                return Ok(true);
            };
            let alert = LimitAlert {
                id: found.alert_id.to_string(),
                stopped: found.kind == "stopped",
                campus_code: found.zone,
                campus_name: found.zone_name,
                limit: found.limit_value,
                total_today: found.total_today,
            };
            let mut all = true;
            for token in &found.tokens {
                let message = messages::limit_alert(token, &alert);
                all &= android(pool, senders, &message, FORGET_STAFF).await?;
            }
            Ok(all)
        }
        other => {
            tracing::warn!(kind = other, "unknown push kind");
            Ok(false)
        }
    }
}

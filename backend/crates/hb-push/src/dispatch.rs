//! Takes queued pushes and sends each to the right phones. What to send comes
//! from the database's `claim_*` functions, which hand every push out once: a
//! forged or repeated job finds nothing. A send that fails after the claim is
//! recorded and not repeated, as before; only a failure before the claim is
//! tried again. Jobs go out side by side, rings first, so one slow phone
//! doesn't delay the rest.

use hb_core::AppError;
use hb_db::{Caller, Context, begin, db_error};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use sqlx::PgPool;
use sqlx::types::Json;
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use uuid::Uuid;

use crate::{Apns, Delivery, Fcm, LimitAlert, messages, outbox};

const BATCH: i64 = 50;
const AT_ONCE: usize = 16;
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

/// One message on its way to one phone.
enum Push {
    Firebase {
        message: Value,
        /// How to forget the address if it turns out to be dead.
        forget_with: &'static str,
    },
    Apple {
        device: String,
        data: Value,
    },
}

fn firebase(message: Value) -> Push {
    Push::Firebase {
        message,
        forget_with: FORGET_ANDROID,
    }
}

/// Rings go first: they are no use late.
fn urgency(kind: &str) -> u8 {
    match kind {
        "incoming_call" => 0,
        "call_update" | "participant_update" => 1,
        "test_call" => 2,
        _ => 3,
    }
}

/// Sends everything that is due. Returns how many jobs were taken. Without
/// Firebase set up, jobs are left waiting.
pub async fn run_once(pool: &PgPool, senders: &Arc<Senders>) -> Result<usize, AppError> {
    if senders.fcm.is_none() {
        return Ok(0);
    }
    let mut jobs = outbox::claim(pool, BATCH).await?;
    jobs.sort_by_key(|job| (urgency(&job.kind), job.id));
    let taken = jobs.len();

    let gate = Arc::new(Semaphore::new(AT_ONCE));
    let mut running = JoinSet::new();
    for job in jobs {
        let permit = gate
            .clone()
            .acquire_owned()
            .await
            .map_err(AppError::internal)?;
        let (pool, senders) = (pool.clone(), senders.clone());
        running.spawn(async move {
            let _permit = permit;
            handle(&pool, &senders, job).await
        });
    }
    while let Some(finished) = running.join_next().await {
        finished.map_err(AppError::internal)??;
    }
    Ok(taken)
}

async fn handle(pool: &PgPool, senders: &Senders, job: outbox::Job) -> Result<(), AppError> {
    let pushes = match prepare(pool, senders.apns.is_some(), &job.kind, &job.ref_id).await {
        Ok(pushes) => pushes,
        Err(error) => {
            tracing::warn!(kind = %job.kind, ?error, "push not prepared; trying again");
            return outbox::failed(pool, job.id, &format!("{error:?}")).await;
        }
    };
    // Every phone is tried, whatever happens to the one before.
    let mut all = true;
    for push in pushes {
        all &= send(pool, senders, push).await;
    }
    if all {
        outbox::sent(pool, job.id).await
    } else {
        outbox::give_up(pool, job.id, "not delivered").await
    }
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

/// `false` if the message did not get through and is worth recording.
async fn send(pool: &PgPool, senders: &Senders, push: Push) -> bool {
    let (result, address, forget_with) = match push {
        Push::Firebase {
            message,
            forget_with,
        } => {
            let Some(fcm) = &senders.fcm else {
                return false;
            };
            let address = message["token"].as_str().unwrap_or_default().to_owned();
            (fcm.send(&message).await, address, forget_with)
        }
        Push::Apple { device, data } => {
            let Some(apns) = &senders.apns else {
                return false;
            };
            (apns.send_voip(&device, &data).await, device, FORGET_IPHONE)
        }
    };
    match result {
        Ok(Delivery::Sent) => true,
        Ok(Delivery::DeadToken) => {
            if let Err(error) = forget(pool, forget_with, &address).await {
                tracing::warn!(?error, "could not forget a dead push address");
            }
            true
        }
        Ok(Delivery::Failed) => false,
        Err(error) => {
            tracing::warn!(?error, "push failed");
            false
        }
    }
}

/// An iPhone with a VoIP address rings through Apple; everything else (and every
/// iPhone until Apple is set up) through Firebase.
fn ring(
    apple: bool,
    token: &str,
    voip: Option<String>,
    call_id: &str,
    call_type: &str,
    student_name: &str,
) -> Vec<Push> {
    match voip {
        Some(device) if apple => vec![Push::Apple {
            device,
            data: messages::voip(call_id, call_type, student_name),
        }],
        _ => vec![firebase(messages::incoming_call(
            token,
            call_id,
            call_type,
            student_name,
        ))],
    }
}

/// Claims the push from the database and builds its messages. Nothing has been
/// sent if this fails, so the job can be tried again.
async fn prepare(
    pool: &PgPool,
    apple: bool,
    kind: &str,
    reference: &str,
) -> Result<Vec<Push>, AppError> {
    let uuid = || reference.parse().map(Id::Uuid).map_err(AppError::internal);
    let number = || {
        reference
            .parse()
            .map(Id::Number)
            .map_err(AppError::internal)
    };
    Ok(match kind {
        "incoming_call" => {
            let sql = "select public.claim_incoming_call_push($1)";
            match claim::<Ring>(pool, sql, uuid()?).await? {
                Some(found) => ring(
                    apple,
                    &found.token,
                    found.voip,
                    &text(&found.call_id),
                    &found.call_type,
                    &found.student_name,
                ),
                None => Vec::new(),
            }
        }
        "test_call" => {
            let sql = "select public.claim_test_call_push($1)";
            match claim::<TestRing>(pool, sql, uuid()?).await? {
                // "test-" tells the phone this is the setup test.
                Some(found) => ring(
                    apple,
                    &found.token,
                    found.voip,
                    &format!("test-{}", text(&found.test_id)),
                    "audio",
                    TEST_CALLER,
                ),
                None => Vec::new(),
            }
        }
        "call_update" => {
            let sql = "select public.claim_call_end_push($1)";
            match claim::<CallEnded>(pool, sql, uuid()?).await? {
                Some(found) => {
                    let iphones = found.ios_tokens.unwrap_or_default();
                    found
                        .tokens
                        .iter()
                        .map(|token| {
                            firebase(messages::call_update(
                                token,
                                &found.call_id,
                                &found.status,
                                iphones.contains(token),
                            ))
                        })
                        .collect()
                }
                None => Vec::new(),
            }
        }
        "participant_update" => {
            let sql = "select public.claim_participant_end_push($1)";
            claim::<AddedEnded>(pool, sql, uuid()?)
                .await?
                .map(|found| {
                    firebase(messages::call_update(
                        &found.token,
                        &found.call_id,
                        &found.status,
                        found.voip.is_some(),
                    ))
                })
                .into_iter()
                .collect()
        }
        "notice" => {
            let sql = "select public.claim_notice_push($1)";
            // Only missed calls: parents are never told about tokens.
            match claim::<Notice>(pool, sql, number()?).await? {
                Some(Notice {
                    token: Some(token),
                    kind,
                    student_name,
                }) if kind == "missed_call" => {
                    vec![firebase(messages::missed_call(&token, &student_name))]
                }
                _ => Vec::new(),
            }
        }
        "limit_alert" => {
            let sql = "select public.claim_limit_alert_push($1)";
            match claim::<Alert>(pool, sql, number()?).await? {
                Some(found) => {
                    let alert = LimitAlert {
                        id: found.alert_id.to_string(),
                        stopped: found.kind == "stopped",
                        campus_code: found.zone,
                        campus_name: found.zone_name,
                        limit: found.limit_value,
                        total_today: found.total_today,
                    };
                    found
                        .tokens
                        .iter()
                        .map(|token| Push::Firebase {
                            message: messages::limit_alert(token, &alert),
                            forget_with: FORGET_STAFF,
                        })
                        .collect()
                }
                None => Vec::new(),
            }
        }
        other => return Err(AppError::internal(UnknownKind(other.to_owned()))),
    })
}

#[derive(Debug)]
struct UnknownKind(String);

impl std::fmt::Display for UnknownKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "unknown push kind {}", self.0)
    }
}

impl std::error::Error for UnknownKind {}

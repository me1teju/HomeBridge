//! The call flow around the database's rules: what the Edge Functions and the
//! five-second cron job did. The rules themselves (who may call, ringing,
//! meters, charging) are the database functions.

use hb_core::AppError;
use hb_db::{Caller, Context, begin, db_error};
use hb_livekit::{LiveKit, RoomEvent, Who};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use sqlx::types::Json;
use uuid::Uuid;

/// Advisory locks, so that of several servers only one runs a job at a time.
const BILLING_LOCK: i64 = 1001;
const NIGHTLY_LOCK: i64 = 1002;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CallType {
    Audio,
    Video,
}

impl CallType {
    fn as_str(self) -> &'static str {
        match self {
            Self::Audio => "audio",
            Self::Video => "video",
        }
    }
}

#[derive(Debug, Serialize)]
pub struct StartedCall {
    pub call_id: Uuid,
    pub room: String,
    pub call_type: CallType,
    pub contact_name: String,
    pub slot: i32,
    /// Tokens a minute, fixed for the whole call. A JSON number, as before.
    #[serde(serialize_with = "rust_decimal::serde::float::serialize")]
    pub rate: Decimal,
    pub livekit_url: String,
    pub token: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Added {
    pub call_id: Uuid,
    pub room: String,
    pub slot: i32,
    pub contact_name: String,
}

#[derive(Debug, Serialize)]
pub struct Answered {
    pub call_id: Uuid,
    pub room: String,
    pub slot: i32,
    pub call_type: CallType,
    pub student_name: String,
    pub livekit_url: String,
    pub token: String,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct TickReport {
    pub rooms_closed: usize,
    pub rooms_failed: usize,
}

fn server() -> Context<'static> {
    Context::new(Caller::Server)
}

fn signed_in(id: Uuid) -> Context<'static> {
    Context::new(Caller::User {
        id,
        two_step: false,
    })
}

/// The kiosk starts a call. The parent is rung through the push queue.
pub async fn start_call(
    pool: &PgPool,
    livekit: &LiveKit,
    kiosk: Uuid,
    session: Uuid,
    slot: i32,
    call_type: CallType,
) -> Result<StartedCall, AppError> {
    #[derive(Deserialize)]
    struct Started {
        call_id: Uuid,
        room: String,
        contact_name: String,
        slot: i32,
        rate: Decimal,
    }
    let mut tx = begin(pool, &signed_in(kiosk)).await?;
    let Json(call): Json<Started> =
        sqlx::query_scalar("select public.kiosk_start_call($1, $2, $3)")
            .bind(session)
            .bind(slot)
            .bind(call_type.as_str())
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;

    // The call exists and the parent is ringing: a name that can't be read
    // must not fail it.
    let student = student_name(pool, call.call_id)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(?error, "could not read the student's name");
            "Student".to_owned()
        });

    Ok(StartedCall {
        token: livekit.kiosk_token(&call.room, &student)?,
        livekit_url: livekit.url().to_owned(),
        call_id: call.call_id,
        room: call.room,
        call_type,
        contact_name: call.contact_name,
        slot: call.slot,
        rate: call.rate,
    })
}

async fn student_name(pool: &PgPool, call: Uuid) -> Result<String, AppError> {
    let mut tx = begin(pool, &server()).await?;
    let name = sqlx::query_scalar(
        "select s.full_name from calls c join students s on s.id = c.student_id where c.id = $1",
    )
    .bind(call)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(name)
}

/// The kiosk rings one more family member into a running call.
pub async fn add_to_call(
    pool: &PgPool,
    kiosk: Uuid,
    call: Uuid,
    slot: i32,
) -> Result<Added, AppError> {
    let mut tx = begin(pool, &signed_in(kiosk)).await?;
    let Json(added): Json<Added> = sqlx::query_scalar("select public.kiosk_add_to_call($1, $2)")
        .bind(call)
        .bind(slot)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(added)
}

/// A parent answers. Billing starts only when they actually join the room.
pub async fn answer_call(
    pool: &PgPool,
    livekit: &LiveKit,
    parent: Uuid,
    call: Uuid,
) -> Result<Answered, AppError> {
    #[derive(Deserialize)]
    struct Allowed {
        room: String,
        slot: i32,
        call_type: CallType,
        student_name: String,
    }
    let mut tx = begin(pool, &signed_in(parent)).await?;
    let Json(allowed): Json<Allowed> = sqlx::query_scalar("select public.parent_answer_call($1)")
        .bind(call)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;

    let mut tx = begin(pool, &server()).await?;
    let contact: Option<String> = sqlx::query_scalar(
        "select sc.contact_name from calls c
           join student_contacts sc on sc.student_id = c.student_id and sc.slot = $2
          where c.id = $1",
    )
    .bind(call)
    .bind(allowed.slot)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?;
    let ring: Option<i64> = sqlx::query_scalar("select public.call_parent_ring($1, $2)")
        .bind(&allowed.room)
        .bind(allowed.slot)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;

    let slot = u8::try_from(allowed.slot).map_err(AppError::internal)?;
    let name = contact.as_deref().unwrap_or("Parent");
    Ok(Answered {
        token: livekit.parent_token(&allowed.room, slot, ring, name)?,
        livekit_url: livekit.url().to_owned(),
        call_id: call,
        room: allowed.room,
        slot: allowed.slot,
        call_type: allowed.call_type,
        student_name: allowed.student_name,
    })
}

/// A verified LiveKit webhook. These drive billing.
pub async fn handle_room_event(
    pool: &PgPool,
    livekit: &LiveKit,
    event: &RoomEvent,
) -> Result<(), AppError> {
    match event {
        RoomEvent::Joined {
            room,
            identity,
            who,
            sid,
        } => joined(pool, livekit, room, identity, *who, sid.as_deref()).await,
        RoomEvent::Left { room, who, sid } => {
            let slot = match who {
                Who::Parent { slot, .. } => Some(i32::from(*slot)),
                Who::Kiosk => None,
                Who::Other => return Ok(()),
            };
            let mut tx = begin(pool, &server()).await?;
            sqlx::query("select public.call_participant_left($1, $2, $3)")
                .bind(room)
                .bind(slot)
                .bind(sid.as_deref())
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
            tx.commit().await.map_err(db_error)
        }
        RoomEvent::Finished { room } => {
            let mut tx = begin(pool, &server()).await?;
            sqlx::query("select public.call_room_finished($1)")
                .bind(room)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
            tx.commit().await.map_err(db_error)
        }
        RoomEvent::Ignored => Ok(()),
    }
}

async fn joined(
    pool: &PgPool,
    livekit: &LiveKit,
    room: &str,
    identity: &str,
    who: Who,
    sid: Option<&str>,
) -> Result<(), AppError> {
    let mut put_out = false;
    let mut tx = begin(pool, &server()).await?;
    // A room we never made belongs to someone else sharing the LiveKit project
    // (while Supabase still runs, its live calls): leave it completely alone.
    let ours: bool =
        sqlx::query_scalar("select exists (select 1 from public.calls where livekit_room = $1)")
            .bind(room)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
    if !ours {
        return Ok(());
    }
    match who {
        Who::Parent { slot, ring } => {
            sqlx::query("select public.call_parent_joined($1, $2, $3, $4)")
                .bind(room)
                .bind(i32::from(slot))
                .bind(sid)
                .bind(ring)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
            let allowed: bool = sqlx::query_scalar("select public.call_parent_allowed($1, $2, $3)")
                .bind(room)
                .bind(i32::from(slot))
                .bind(ring)
                .fetch_one(&mut *tx)
                .await
                .map_err(db_error)?;
            put_out = !allowed;
        }
        Who::Kiosk => {
            sqlx::query("select public.call_kiosk_joined($1, $2)")
                .bind(room)
                .bind(sid)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
        }
        Who::Other => {}
    }
    let open: bool = sqlx::query_scalar("select public.call_is_open($1)")
        .bind(room)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;

    // LiveKit is asked only after the database has committed.
    if put_out {
        livekit.remove_participant(room, identity).await?;
    }
    if !open {
        livekit.delete_room(room).await?;
    }
    Ok(())
}

/// Every five seconds: missed rings, leave grace and per-minute charges. Only
/// the database is involved, so a slow LiveKit can't delay billing.
pub async fn tick(pool: &PgPool) -> Result<(), AppError> {
    let mut tx = begin(pool, &server()).await?;
    let ours: bool = sqlx::query_scalar("select pg_try_advisory_xact_lock($1)")
        .bind(BILLING_LOCK)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
    if ours {
        sqlx::query("select public.bill_all_calls()")
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
    }
    tx.commit().await.map_err(db_error)
}

/// Closes the rooms of calls that are over. Run it beside `tick`; a room that
/// can't be closed is tried again next time.
pub async fn close_rooms(pool: &PgPool, livekit: &LiveKit) -> Result<TickReport, AppError> {
    let mut report = TickReport::default();
    let mut tx = begin(pool, &server()).await?;
    let rooms: Vec<(Uuid, String)> =
        sqlx::query_as("select call_id, room from public.rooms_to_close()")
            .fetch_all(&mut *tx)
            .await
            .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;

    for (call, room) in rooms {
        if let Err(error) = livekit.delete_room(&room).await {
            tracing::warn!(%room, ?error, "could not close a room; trying again next time");
            report.rooms_failed += 1;
            continue;
        }
        let mut tx = begin(pool, &server()).await?;
        sqlx::query("select public.mark_room_closed($1)")
            .bind(call)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        report.rooms_closed += 1;
    }
    Ok(report)
}

/// Once a night (02:30 India time): check every balance against the ledger and
/// clear what has expired.
pub async fn nightly(pool: &PgPool) -> Result<(), AppError> {
    let mut tx = begin(pool, &server()).await?;
    let ours: bool = sqlx::query_scalar("select pg_try_advisory_xact_lock($1)")
        .bind(NIGHTLY_LOCK)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
    if !ours {
        return Ok(());
    }
    for job in [
        "select public.balance_check_run()",
        "delete from public.call_rings where rung_at < now() - interval '1 day'",
        "delete from public.login_attempts where at < now() - interval '1 day'",
    ] {
        sqlx::query(job).execute(&mut *tx).await.map_err(db_error)?;
    }
    tx.commit().await.map_err(db_error)?;

    // The account tables belong to the server's own login, not to a role.
    for job in [
        "delete from refresh_sessions
          where expires_at < now() - interval '1 day' or revoked_at < now() - interval '30 days'",
        "delete from otp_codes where expires_at < now() - interval '1 day'",
        "delete from push_outbox where created_at < now() - interval '7 days'",
    ] {
        sqlx::query(job).execute(pool).await.map_err(db_error)?;
    }
    Ok(())
}

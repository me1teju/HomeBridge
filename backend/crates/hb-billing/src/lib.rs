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

/// Whether a parent's clock may start. Until someone has been charged, the
/// kiosk must be in the room too: a parent who answers a call whose kiosk never
/// got there (its reply was lost) pays nothing and simply waits.
async fn kiosk_is_there(pool: &PgPool, livekit: &LiveKit, room: &str) -> Result<bool, AppError> {
    let mut tx = begin(pool, &server()).await?;
    let known: bool = sqlx::query_scalar(
        "select status <> 'ringing' or (kiosk_sid is not null and kiosk_left_at is null)
           from public.calls where livekit_room = $1",
    )
    .bind(room)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    // Its own message may still be on the way: LiveKit knows who is there.
    Ok(known
        || livekit
            .participants(room)
            .await?
            .iter()
            .any(|p| p.who == Who::Kiosk))
}

/// Starts anyone who is waiting in the room, if the kiosk is there now, and puts
/// out anyone who may no longer stay. Safe to run any number of times.
async fn start_waiting_parents(
    pool: &PgPool,
    livekit: &LiveKit,
    room: &str,
) -> Result<(), AppError> {
    let present = livekit.participants(room).await?;
    // Asked of LiveKit itself: a message saying the kiosk joined can be late.
    if !present.iter().any(|p| p.who == Who::Kiosk) {
        return Ok(());
    }
    for parent in present {
        let Who::Parent { slot, ring } = parent.who else {
            continue;
        };
        let mut tx = begin(pool, &server()).await?;
        let mut allowed: bool = sqlx::query_scalar("select public.call_parent_allowed($1, $2, $3)")
            .bind(room)
            .bind(i32::from(slot))
            .bind(ring)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
        if !allowed {
            sqlx::query("select public.call_parent_joined($1, $2, $3, $4)")
                .bind(room)
                .bind(i32::from(slot))
                .bind(parent.sid)
                .bind(ring)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
            allowed = sqlx::query_scalar("select public.call_parent_allowed($1, $2, $3)")
                .bind(room)
                .bind(i32::from(slot))
                .bind(ring)
                .fetch_one(&mut *tx)
                .await
                .map_err(db_error)?;
        }
        tx.commit().await.map_err(db_error)?;
        if !allowed {
            livekit.remove_participant(room, &parent.identity).await?;
        }
    }
    Ok(())
}

/// Every five seconds: in calls where someone is still being rung, starts anyone
/// already waiting. Makes up for a kiosk message that was lost or failed.
pub async fn start_waiting(pool: &PgPool, livekit: &LiveKit) -> Result<(), AppError> {
    let mut tx = begin(pool, &server()).await?;
    let rooms: Vec<String> = sqlx::query_scalar(
        "select distinct c.livekit_room
           from public.calls c
           join public.call_participants cp on cp.call_id = c.id
          where c.status in ('ringing', 'connected') and cp.outcome = 'ringing'
            and c.livekit_room is not null",
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    // One room that can't be asked about must not hold up the others.
    let mut result = Ok(());
    for room in rooms {
        if let Err(error) = start_waiting_parents(pool, livekit, &room).await {
            result = Err(error);
        }
    }
    result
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
    tx.commit().await.map_err(db_error)?;
    if !ours {
        return Ok(());
    }
    // LiveKit is never asked while a database transaction is open.
    let start_the_clock = match who {
        Who::Parent { .. } => kiosk_is_there(pool, livekit, room).await?,
        Who::Kiosk | Who::Other => false,
    };
    let mut tx = begin(pool, &server()).await?;
    match who {
        Who::Parent { slot, ring } => {
            // The kiosk may have arrived while LiveKit was being asked. The row
            // is locked, so nothing can change before the answer is used.
            let arrived: bool = sqlx::query_scalar(
                "select status <> 'ringing' or (kiosk_sid is not null and kiosk_left_at is null)
                   from public.calls where livekit_room = $1 for update",
            )
            .bind(room)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
            let may_stay = if start_the_clock || arrived {
                sqlx::query("select public.call_parent_joined($1, $2, $3, $4)")
                    .bind(room)
                    .bind(i32::from(slot))
                    .bind(sid)
                    .bind(ring)
                    .execute(&mut *tx)
                    .await
                    .map_err(db_error)?;
                "select public.call_parent_allowed($1, $2, $3)"
            } else {
                // Waiting for the kiosk: only someone being rung with this pass.
                "select ($3 is null or $3 = public.call_parent_ring($1, $2)) and exists (
                   select 1 from public.calls c
                     join public.call_participants cp on cp.call_id = c.id
                    where c.livekit_room = $1 and c.status = 'ringing'
                      and cp.contact_slot = $2 and cp.outcome = 'ringing')"
            };
            let allowed: bool = sqlx::query_scalar(may_stay)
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

    if who == Who::Kiosk && open {
        start_waiting_parents(pool, livekit, room).await?;
    }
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

//! The jobs that ran in `pg_cron` and Edge Functions. Every server runs them;
//! advisory locks and row claims keep them from doing anything twice.

use std::future::Future;
use std::time::Duration;

use chrono::{DateTime, Days, NaiveTime, TimeZone, Utc};
use chrono_tz::Asia::Kolkata;
use sqlx::postgres::PgListener;
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::{MissedTickBehavior, interval};

use crate::state::AppState;

const EVERY_FIVE_SECONDS: Duration = Duration::from_secs(5);
/// Delayed and retried pushes get no notification, so the queue is also polled.
const PUSH_POLL: Duration = Duration::from_secs(1);

/// Sends `true` on the returned channel to stop them.
pub fn start_workers(state: AppState) -> (watch::Sender<bool>, JoinSet<()>) {
    let (stop, stopped) = watch::channel(false);
    let mut workers = JoinSet::new();
    workers.spawn(billing(state.clone(), stopped.clone()));
    workers.spawn(rooms(state.clone(), stopped.clone()));
    workers.spawn(pushes(state.clone(), stopped.clone()));
    workers.spawn(nightly(state, stopped));
    (stop, workers)
}

/// Waits for `what`, unless told to stop first.
async fn until_stopped(stopped: &mut watch::Receiver<bool>, what: impl Future) -> bool {
    tokio::select! {
        _ = stopped.wait_for(|stop| *stop) => false,
        _ = what => true,
    }
}

async fn billing(state: AppState, mut stopped: watch::Receiver<bool>) {
    let mut every = interval(EVERY_FIVE_SECONDS);
    every.set_missed_tick_behavior(MissedTickBehavior::Delay);
    while until_stopped(&mut stopped, every.tick()).await {
        if let Err(error) = hb_billing::tick(&state.pool).await {
            tracing::error!(?error, "billing tick failed");
        }
    }
}

async fn rooms(state: AppState, mut stopped: watch::Receiver<bool>) {
    let mut every = interval(EVERY_FIVE_SECONDS);
    every.set_missed_tick_behavior(MissedTickBehavior::Delay);
    while until_stopped(&mut stopped, every.tick()).await {
        if let Err(error) = hb_billing::close_rooms(&state.pool, &state.livekit).await {
            tracing::error!(?error, "closing rooms failed");
        }
        // Here, not in the billing tick: a slow LiveKit must not delay charges.
        if let Err(error) = hb_billing::start_waiting(&state.pool, &state.livekit).await {
            tracing::error!(?error, "starting waiting parents failed");
        }
    }
}

async fn listen_for_pushes(state: &AppState) -> Option<PgListener> {
    let mut listener = PgListener::connect_with(&state.pool).await.ok()?;
    listener.listen("push_outbox").await.ok()?;
    Some(listener)
}

async fn pushes(state: AppState, mut stopped: watch::Receiver<bool>) {
    let mut listener = listen_for_pushes(&state).await;
    loop {
        loop {
            match hb_push::run_once(&state.pool, &state.senders).await {
                Ok(0) => break,
                Ok(_) => {}
                Err(error) => {
                    tracing::error!(?error, "sending pushes failed");
                    break;
                }
            }
        }
        let woken = async {
            match listener.as_mut() {
                Some(listener) => {
                    let _ = tokio::time::timeout(PUSH_POLL, listener.recv()).await;
                }
                None => tokio::time::sleep(PUSH_POLL).await,
            }
        };
        if !until_stopped(&mut stopped, woken).await {
            break;
        }
    }
}

/// The next 02:30 in India after `now`.
pub fn next_nightly(now: DateTime<Utc>) -> DateTime<Utc> {
    let half_past_two = NaiveTime::from_hms_opt(2, 30, 0).expect("a time of day");
    let today = now.with_timezone(&Kolkata).date_naive();
    [today, today + Days::new(1)]
        .into_iter()
        .filter_map(|day| {
            Kolkata
                .from_local_datetime(&day.and_time(half_past_two))
                .single()
        })
        .map(|at| at.with_timezone(&Utc))
        .find(|at| *at > now)
        .expect("tomorrow's 02:30 is after now")
}

async fn nightly(state: AppState, mut stopped: watch::Receiver<bool>) {
    loop {
        let now = Utc::now();
        let wait = (next_nightly(now) - now)
            .to_std()
            .unwrap_or(Duration::from_secs(60));
        if !until_stopped(&mut stopped, tokio::time::sleep(wait)).await {
            break;
        }
        if let Err(error) = hb_billing::nightly(&state.pool).await {
            tracing::error!(?error, "the nightly job failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(text: &str) -> DateTime<Utc> {
        text.parse().expect("time")
    }

    #[test]
    fn the_nightly_job_runs_at_half_past_two_in_india() {
        // 02:30 IST is 21:00 UTC the evening before.
        assert_eq!(
            next_nightly(utc("2026-12-25T10:00:00Z")),
            utc("2026-12-25T21:00:00Z")
        );
        assert_eq!(
            next_nightly(utc("2026-12-25T21:00:00Z")),
            utc("2026-12-26T21:00:00Z")
        );
        assert_eq!(
            next_nightly(utc("2026-12-25T20:59:59Z")),
            utc("2026-12-25T21:00:00Z")
        );
    }
}

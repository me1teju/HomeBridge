//! A small load test, run by hand:
//! `cargo test --release -p hb-api --test load -- --ignored --nocapture`

mod support;

use std::time::{Duration, Instant};

use serde_json::json;
use sqlx::PgPool;
use support::{LIVEKIT_SECRET, World};

const AT_ONCE: usize = 50;
const ROUNDS: usize = 20;

fn report(name: &str, mut times: Vec<Duration>, elapsed: Duration) {
    times.sort();
    let at = |percent: usize| times[(times.len() - 1) * percent / 100];
    let per_second = times.len() as u128 * 1000 / elapsed.as_millis().max(1);
    println!(
        "{name}: {} requests, {per_second}/s, p50 {:?}, p99 {:?}, slowest {:?}",
        times.len(),
        at(50),
        at(99),
        at(100)
    );
}

#[ignore = "a load test, not a check"]
#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn call_status_and_webhooks_under_load(pool: PgPool) {
    let world = std::sync::Arc::new(World::new(pool).await);
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;
    let (_, roll) = world.student(&campus, "A1B2C3D4", "9876543210").await;
    let session = world
        .post(
            "/v1/kiosk/sessions/login",
            &kiosk,
            json!({"student_code": roll}),
        )
        .await
        .ok();
    let call = world
        .post(
            "/v1/kiosk/calls",
            &kiosk,
            json!({"session_id": session["session_id"], "slot": 1, "call_type": "video"}),
        )
        .await
        .ok();
    let path = format!("/v1/kiosk/calls/{}", call["call_id"].as_str().unwrap());
    let event = json!({"event": "room_finished", "room": {"name": "hb-none"}}).to_string();

    for name in ["kiosk call status", "LiveKit webhook"] {
        let start = Instant::now();
        let mut tasks = tokio::task::JoinSet::new();
        for _ in 0..AT_ONCE {
            let (world, path, kiosk, event) =
                (world.clone(), path.clone(), kiosk.clone(), event.clone());
            tasks.spawn(async move {
                let mut times = Vec::new();
                for _ in 0..ROUNDS {
                    let one = Instant::now();
                    if name == "LiveKit webhook" {
                        assert_eq!(world.webhook(&event, LIVEKIT_SECRET).await, 200);
                    } else {
                        world.get(&path, &kiosk).await.ok();
                    }
                    times.push(one.elapsed());
                }
                times
            });
        }
        let times = tasks.join_all().await.concat();
        report(name, times, start.elapsed());
    }
}

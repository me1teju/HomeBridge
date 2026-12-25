//! A small load test, run by hand:
//! `cargo test --release -p hb-api --test load -- --ignored --nocapture`

mod support;

use std::time::{Duration, Instant};

use serde_json::json;
use sqlx::PgPool;
use support::{LIVEKIT_SECRET, World, token_of};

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

const KIOSKS: usize = 100;

/// The busy hour: every kiosk logs a student in and starts a call at the same
/// moment, then watches it, ends it and logs out, while parents' phones ask
/// whether anything is ringing.
#[ignore = "a load test, not a check"]
#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_hundred_kiosks_call_at_once(pool: PgPool) {
    // The server's production pool size.
    let world = std::sync::Arc::new(World::with_connections(pool, 20).await);
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    sqlx::query("update public.recharge_limits set notify_at = 999999, stop_at = 1000000")
        .execute(&world.db)
        .await
        .expect("limits");
    let mut seats = Vec::new();
    for i in 0..KIOSKS {
        // Setting up 100 kiosks from one address is not what the sign-in limit is for.
        sqlx::query("delete from public.login_attempts")
            .execute(&world.db)
            .await
            .expect("limits");
        let kiosk = world.kiosk(&boss, &campus_id).await;
        let (_, roll) = world
            .student(&campus, &format!("A1B2{i:04X}"), &format!("98{i:08}"))
            .await;
        seats.push((kiosk, roll));
    }
    let parent = token_of(&world.parent("9800000000", "p@example.test").await);

    let start = Instant::now();
    let mut kiosks = tokio::task::JoinSet::new();
    for (kiosk, roll) in seats {
        let world = world.clone();
        kiosks.spawn(async move {
            let mut times: Vec<(&str, Duration)> = Vec::new();
            macro_rules! timed {
                ($name:expr, $call:expr) => {{
                    let one = Instant::now();
                    let reply = $call.await.ok();
                    times.push(($name, one.elapsed()));
                    reply
                }};
            }
            let session = timed!(
                "student login",
                world.post(
                    "/v1/kiosk/sessions/login",
                    &kiosk,
                    json!({"student_code": roll})
                )
            );
            let call = timed!(
                "start call",
                world.post(
                    "/v1/kiosk/calls",
                    &kiosk,
                    json!({"session_id": session["session_id"], "slot": 1, "call_type": "video"})
                )
            );
            let path = format!(
                "/v1/kiosk/calls/{}",
                call["call_id"].as_str().expect("a call")
            );
            for _ in 0..10 {
                timed!("call status", world.get(&path, &kiosk));
            }
            timed!(
                "end call",
                world.post(&format!("{path}/end"), &kiosk, json!({}))
            );
            times
        });
    }
    let mut phones = tokio::task::JoinSet::new();
    for _ in 0..AT_ONCE {
        let (world, parent) = (world.clone(), parent.clone());
        phones.spawn(async move {
            let mut times: Vec<(&str, Duration)> = Vec::new();
            for _ in 0..ROUNDS {
                let one = Instant::now();
                world.get("/v1/parent/ringing", &parent).await.ok();
                times.push(("parent ringing", one.elapsed()));
            }
            times
        });
    }
    let mut all = kiosks.join_all().await.concat();
    all.extend(phones.join_all().await.concat());
    let elapsed = start.elapsed();
    println!(
        "{KIOSKS} kiosks and {AT_ONCE} phones at once: {} requests in {elapsed:?}",
        all.len()
    );
    for name in [
        "student login",
        "start call",
        "call status",
        "end call",
        "parent ringing",
    ] {
        let times = all.iter().filter(|t| t.0 == name).map(|t| t.1).collect();
        report(name, times, elapsed);
    }
}

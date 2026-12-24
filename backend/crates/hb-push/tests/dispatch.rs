//! From a change in the database to the right push on the right phone.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aws_lc_rs::encoding::{AsDer, Pkcs8V1Der};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::rsa::{KeyPair, KeySize};
use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair};
use axum::Router;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hb_push::{Apns, Fcm, Senders, run_once};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Clone, Default)]
struct Outside {
    /// (path, body) of every push sent.
    sent: Arc<Mutex<Vec<(String, Value)>>>,
    reply: Arc<Mutex<u16>>,
    /// When each push had been answered, by phone token.
    answered: Arc<Mutex<Vec<(String, Instant)>>>,
}

async fn stand_in(State(outside): State<Outside>, request: Request) -> (StatusCode, String) {
    let path = request.uri().path().to_owned();
    let body = axum::body::to_bytes(request.into_body(), 65536)
        .await
        .unwrap();
    if path == "/token" {
        return (
            StatusCode::OK,
            r#"{"access_token":"t","expires_in":3600}"#.into(),
        );
    }
    let body: Value = serde_json::from_slice(&body).unwrap();
    let token = body["message"]["token"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    outside.sent.lock().unwrap().push((path, body));
    if token == "tok-slow" {
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
    outside
        .answered
        .lock()
        .unwrap()
        .push((token, Instant::now()));
    let status = *outside.reply.lock().unwrap();
    (
        StatusCode::from_u16(if status == 0 { 200 } else { status }).unwrap(),
        "{}".into(),
    )
}

fn pem(der: &[u8]) -> String {
    let body = STANDARD.encode(der);
    let lines: Vec<&str> = body
        .as_bytes()
        .chunks(64)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect();
    format!(
        "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
        lines.join("\n")
    )
}

async fn senders() -> (Arc<Senders>, Outside) {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let outside = Outside::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(stand_in).with_state(outside.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let rsa = KeyPair::generate(KeySize::Rsa2048).unwrap();
    let rsa: Pkcs8V1Der = rsa.as_der().unwrap();
    let account =
        json!({"project_id": "p", "client_email": "a@p", "private_key": pem(rsa.as_ref())});
    let fcm = Fcm::new(&STANDARD.encode(account.to_string()))
        .unwrap()
        .with_endpoints(&format!("{url}/token"), &url);
    let ec = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new())
        .unwrap();
    let apns = Apns::new(&STANDARD.encode(pem(ec.as_ref())), "K", "T", &url).unwrap();
    let senders = Senders {
        fcm: Some(fcm),
        apns: Some(apns),
    };
    (Arc::new(senders), outside)
}

/// A student with one parent, ringing. Returns the call.
async fn ringing_call(pool: &PgPool) -> Uuid {
    let kiosk: Uuid = sqlx::query_scalar("insert into kiosks (name) values ('K') returning id")
        .fetch_one(pool)
        .await
        .unwrap();
    let student: Uuid = sqlx::query_scalar(
        "insert into students (student_code, full_name) values ('T-1', 'Ravi') returning id",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    let parent: Uuid =
        sqlx::query_scalar("insert into users (kind) values ('parent') returning id")
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query(
        "insert into parents (id, phone, push_token) values ($1, '+910000000001', 'tok-mum')",
    )
    .bind(parent)
    .execute(pool)
    .await
    .unwrap();
    let call: Uuid = sqlx::query_scalar(
        "insert into calls (student_id, kiosk_id, call_type, livekit_room)
         values ($1, $2, 'video', 'hb-x') returning id",
    )
    .bind(student)
    .bind(kiosk)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query("insert into call_participants (call_id, contact_slot, phone) values ($1, 1, '+910000000001')")
        .bind(call)
        .execute(pool)
        .await
        .unwrap();
    call
}

fn sent(outside: &Outside) -> Vec<(String, Value)> {
    std::mem::take(&mut *outside.sent.lock().unwrap())
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_ringing_call_rings_the_parents_android_once(pool: PgPool) {
    let (senders, outside) = senders().await;
    let call = ringing_call(&pool).await;

    assert_eq!(run_once(&pool, &senders).await.unwrap(), 1);
    assert_eq!(run_once(&pool, &senders).await.unwrap(), 0, "nothing left");

    let pushes = sent(&outside);
    assert_eq!(pushes.len(), 1);
    assert_eq!(pushes[0].1["message"]["token"], "tok-mum");
    assert_eq!(
        pushes[0].1["message"]["data"],
        json!({"type": "incoming_call", "call_id": call, "call_type": "video", "student_name": "Ravi"})
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn an_iphone_is_rung_through_apple(pool: PgPool) {
    let (senders, outside) = senders().await;
    ringing_call(&pool).await;
    sqlx::query("update parents set voip_token = 'voip-mum', voip_push_token = push_token")
        .execute(&pool)
        .await
        .unwrap();

    run_once(&pool, &senders).await.unwrap();

    let pushes = sent(&outside);
    assert_eq!(pushes.len(), 1);
    assert_eq!(pushes[0].0, "/3/device/voip-mum");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn an_unanswered_call_stops_the_ringing_and_reports_it_missed(pool: PgPool) {
    let (senders, outside) = senders().await;
    let call = ringing_call(&pool).await;
    run_once(&pool, &senders).await.unwrap();
    sent(&outside);

    sqlx::query("update calls set status = 'missed', ended_at = now() where id = $1")
        .bind(call)
        .execute(&pool)
        .await
        .unwrap();
    run_once(&pool, &senders).await.unwrap();

    let types: Vec<String> = sent(&outside)
        .iter()
        .map(|p| p.1["message"]["data"]["type"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(types.len(), 2, "{types:?}");
    assert!(types.contains(&"call_update".to_owned()) && types.contains(&"missed_call".to_owned()));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_dead_phone_address_is_forgotten(pool: PgPool) {
    let (senders, outside) = senders().await;
    ringing_call(&pool).await;
    *outside.reply.lock().unwrap() = 404;

    run_once(&pool, &senders).await.unwrap();

    let token: Option<String> = sqlx::query_scalar("select push_token from parents")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(token, None);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_failed_send_is_recorded(pool: PgPool) {
    let (senders, outside) = senders().await;
    ringing_call(&pool).await;
    *outside.reply.lock().unwrap() = 500;

    run_once(&pool, &senders).await.unwrap();

    let (sent_at_missing, error): (bool, Option<String>) =
        sqlx::query_as("select sent_at is null, last_error from push_outbox")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(sent_at_missing);
    assert_eq!(error.as_deref(), Some("not delivered"));

    // The database hands a push out once, so trying again would send nothing
    // and then call it sent.
    sqlx::query("update push_outbox set available_at = now()")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(run_once(&pool, &senders).await.unwrap(), 0);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn one_slow_phone_does_not_hold_up_the_others(pool: PgPool) {
    let (senders, outside) = senders().await;
    ringing_call(&pool).await;
    sqlx::query("update parents set push_token = 'tok-slow'")
        .execute(&pool)
        .await
        .unwrap();
    // A second parent, rung on the same call after the slow one.
    let other: Uuid = sqlx::query_scalar("insert into users (kind) values ('parent') returning id")
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query(
        "insert into parents (id, phone, push_token) values ($1, '+910000000002', 'tok-fast')",
    )
    .bind(other)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("insert into call_participants (call_id, contact_slot, phone) select id, 2, '+910000000002' from calls")
        .execute(&pool)
        .await
        .unwrap();

    let start = Instant::now();
    run_once(&pool, &senders).await.unwrap();

    let answered = outside.answered.lock().unwrap().clone();
    let fast = answered.iter().find(|a| a.0 == "tok-fast").expect("sent").1;
    assert!(
        fast - start < Duration::from_millis(1200),
        "waited behind the slow one: {:?}",
        fast - start
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn pushes_wait_while_firebase_is_not_set_up(pool: PgPool) {
    ringing_call(&pool).await;
    let none = Arc::new(Senders {
        fcm: None,
        apns: None,
    });

    assert_eq!(run_once(&pool, &none).await.unwrap(), 0);

    let untouched: i64 = sqlx::query_scalar(
        "select count(*) from push_outbox where attempts = 0 and sent_at is null",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(untouched, 1);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_recharge_alert_reaches_every_active_super_user(pool: PgPool) {
    let (senders, outside) = senders().await;
    let campus: Uuid = sqlx::query_scalar("insert into users (kind) values ('zone') returning id")
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query(
        "insert into staff (id, full_name, role, login_id) values ($1, 'C', 'operator', 'MYP01')",
    )
    .bind(campus)
    .execute(&pool)
    .await
    .unwrap();
    let boss: Uuid = sqlx::query_scalar("insert into users (kind) values ('super') returning id")
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query("insert into staff (id, full_name, role) values ($1, 'Boss', 'super_user')")
        .bind(boss)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("insert into staff_push_tokens (token, staff_id) values ('tok-boss', $1)")
        .bind(boss)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "insert into recharge_limit_alerts (zone_id, zone_login_id, zone_name, day, kind, limit_value, total_today)
         values ($1, 'MYP01', 'Mysuru', current_date, 'notify', 5000, 5100)",
    )
    .bind(campus)
    .execute(&pool)
    .await
    .unwrap();

    run_once(&pool, &senders).await.unwrap();

    let pushes = sent(&outside);
    assert_eq!(pushes.len(), 1);
    assert_eq!(pushes[0].1["message"]["token"], "tok-boss");
    assert_eq!(
        pushes[0].1["message"]["notification"]["title"],
        "Recharge alert: MYP01"
    );

    // Two dead phones, and forgetting an address fails: both are still tried.
    sqlx::query("insert into staff_push_tokens (token, staff_id) values ('tok-boss-2', $1)")
        .bind(boss)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::raw_sql(
        "create function refuse() returns trigger language plpgsql as $$ begin raise exception 'no'; end $$;
         create trigger refuse before delete on staff_push_tokens for each row execute function refuse();",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("update recharge_limit_alerts set pushed_at = null")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("insert into push_outbox (kind, ref_id) select 'limit_alert', id::text from recharge_limit_alerts")
        .execute(&pool)
        .await
        .unwrap();
    *outside.reply.lock().unwrap() = 404;

    run_once(&pool, &senders).await.unwrap();

    assert_eq!(sent(&outside).len(), 2);
}

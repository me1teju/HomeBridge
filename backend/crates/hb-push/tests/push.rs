//! What each push looks like, how it is sent, and the queue behind it.

use std::sync::{Arc, Mutex};

use aws_lc_rs::encoding::{AsDer, Pkcs8V1Der, PublicKeyX509Der};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::rsa::{KeyPair, KeySize};
use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair as _};
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hb_push::{Apns, Delivery, Fcm, LimitAlert, messages, outbox};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use serde_json::{Value, json};
use sqlx::PgPool;

// The messages: the same shapes the Supabase `push` function sent, because the
// installed apps read them.

#[test]
fn an_incoming_call_is_a_high_priority_data_message_that_dies_in_a_minute() {
    assert_eq!(
        messages::incoming_call("tok", "c1", "video", "Ravi"),
        json!({
            "token": "tok",
            "data": {"type": "incoming_call", "call_id": "c1", "call_type": "video", "student_name": "Ravi"},
            "android": {"priority": "HIGH", "ttl": "60s"},
        })
    );
}

#[test]
fn stopping_the_ringing_wakes_an_iphone_silently_and_leaves_android_alone() {
    let android = messages::call_update("tok", "c1", "missed", false);
    assert_eq!(
        android["data"],
        json!({"type": "call_update", "call_id": "c1", "status": "missed"})
    );
    assert!(android.get("apns").is_none());
    assert_eq!(
        messages::call_update("tok", "c1", "missed", true)["apns"],
        json!({
            "headers": {"apns-priority": "5", "apns-push-type": "background"},
            "payload": {"aps": {"content-available": 1}},
        })
    );
}

#[test]
fn a_missed_call_is_a_normal_notification() {
    let message = messages::missed_call("tok", "Ravi");
    assert_eq!(
        message["notification"],
        json!({"title": "Missed call from Ravi", "body": "Ravi tried to call you from the college kiosk."})
    );
    assert_eq!(message["data"], json!({"type": "missed_call"}));
}

#[test]
fn a_recharge_alert_uses_indian_number_grouping_and_says_campus() {
    let alert = LimitAlert {
        id: "7".into(),
        stopped: false,
        campus_code: "MYP01".into(),
        campus_name: "Mysuru".into(),
        limit: "100000".parse().unwrap(),
        total_today: "150000".parse().unwrap(),
    };
    assert_eq!(
        messages::limit_alert("tok", &alert)["notification"],
        json!({
            "title": "Recharge alert: MYP01",
            "body": "MYP01 · Mysuru has recharged 1,50,000 tokens today (alert at 1,00,000).",
        })
    );
    let stopped = messages::limit_alert(
        "tok",
        &LimitAlert {
            stopped: true,
            ..alert
        },
    );
    assert_eq!(stopped["notification"]["title"], "Recharges paused: MYP01");
    assert_eq!(
        stopped["notification"]["body"],
        "MYP01 · Mysuru tried to recharge above today's limit of 1,00,000 tokens. Open the app to allow more or keep it paused."
    );
    assert_eq!(
        stopped["data"],
        json!({"type": "limit_alert", "alert_id": "7"})
    );
}

#[test]
fn indian_grouping_is_thousands_then_hundreds() {
    for (n, text) in [
        ("0", "0"),
        ("950", "950"),
        ("5000", "5,000"),
        ("10000000", "1,00,00,000"),
        ("12500.5", "12,500.5"),
    ] {
        assert_eq!(messages::indian(n.parse().unwrap()), text);
    }
}

// A stand-in for Google and Apple.

#[derive(Clone, Default)]
struct Server {
    requests: Arc<Mutex<Vec<(String, HeaderMap, Bytes)>>>,
    reply: Arc<Mutex<(u16, String)>>,
}

async fn stand_in(State(server): State<Server>, request: Request) -> (StatusCode, String) {
    let (parts, body) = request.into_parts();
    let body = axum::body::to_bytes(body, 65536).await.unwrap();
    let path = parts.uri.path().to_owned();
    server
        .requests
        .lock()
        .unwrap()
        .push((path.clone(), parts.headers, body));
    if path == "/token" {
        return (
            StatusCode::OK,
            r#"{"access_token":"google-token","expires_in":3600}"#.into(),
        );
    }
    let (status, text) = server.reply.lock().unwrap().clone();
    (
        StatusCode::from_u16(if status == 0 { 200 } else { status }).unwrap(),
        text,
    )
}

async fn server() -> (String, Server) {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let state = Server::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(stand_in).with_state(state.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, state)
}

fn pem(label: &str, der: &[u8]) -> String {
    let body = STANDARD.encode(der);
    let lines: Vec<&str> = body
        .as_bytes()
        .chunks(64)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect();
    format!(
        "-----BEGIN {label}-----\n{}\n-----END {label}-----\n",
        lines.join("\n")
    )
}

/// A throwaway Firebase service account, as the base64 the server is given.
fn service_account() -> (String, String) {
    let key = KeyPair::generate(KeySize::Rsa2048).unwrap();
    let private: Pkcs8V1Der = key.as_der().unwrap();
    let public: PublicKeyX509Der = key.public_key().as_der().unwrap();
    let account = json!({
        "project_id": "hb-test",
        "client_email": "push@hb-test.example",
        "private_key": pem("PRIVATE KEY", private.as_ref()),
    });
    (
        STANDARD.encode(account.to_string()),
        pem("PUBLIC KEY", public.as_ref()),
    )
}

#[tokio::test]
async fn android_pushes_sign_in_to_google_once_and_send_with_that_token() {
    let (url, server) = server().await;
    let (account, public) = service_account();
    let fcm = Fcm::new(&account)
        .unwrap()
        .with_endpoints(&format!("{url}/token"), &url);

    for _ in 0..2 {
        assert_eq!(
            fcm.send(&messages::missed_call("tok", "Ravi"))
                .await
                .unwrap(),
            Delivery::Sent
        );
    }

    let requests = server.requests.lock().unwrap();
    let paths: Vec<&str> = requests.iter().map(|r| r.0.as_str()).collect();
    let send = "/v1/projects/hb-test/messages:send";
    assert_eq!(paths, ["/token", send, send], "one sign-in for both");

    let form = String::from_utf8(requests[0].2.to_vec()).unwrap();
    assert!(
        form.contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer"),
        "{form}"
    );
    let assertion = form
        .split("assertion=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap();
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_audience(&[format!("{url}/token")]);
    let claims = decode::<Value>(
        assertion,
        &DecodingKey::from_rsa_pem(public.as_bytes()).unwrap(),
        &validation,
    )
    .expect("signed with the account's key")
    .claims;
    assert_eq!(claims["iss"], "push@hb-test.example");
    assert_eq!(
        claims["scope"],
        "https://www.googleapis.com/auth/firebase.messaging"
    );

    assert_eq!(requests[1].1["authorization"], "Bearer google-token");
    let sent: Value = serde_json::from_slice(&requests[1].2).unwrap();
    assert_eq!(sent["message"]["token"], "tok");
}

#[tokio::test]
async fn an_uninstalled_android_phone_is_reported_so_its_address_can_be_forgotten() {
    let (url, server) = server().await;
    let fcm = Fcm::new(&service_account().0)
        .unwrap()
        .with_endpoints(&format!("{url}/token"), &url);
    let message = messages::missed_call("tok", "Ravi");
    for (status, body, expected) in [
        (404, "{}", Delivery::DeadToken),
        (
            400,
            r#"{"error":{"status":"UNREGISTERED"}}"#,
            Delivery::DeadToken,
        ),
        (500, "oops", Delivery::Failed),
    ] {
        *server.reply.lock().unwrap() = (status, body.into());
        assert_eq!(
            fcm.send(&message).await.unwrap(),
            expected,
            "{status} {body}"
        );
    }
}

#[tokio::test]
async fn an_iphone_ring_goes_to_apple_as_a_voip_push() {
    let (url, server) = server().await;
    let pair = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new())
        .unwrap();
    let public = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pair.as_ref()).unwrap();
    let p8 = STANDARD.encode(pem("PRIVATE KEY", pair.as_ref()));
    let apns = Apns::new(&p8, "KEY123", "TEAM456", &url).unwrap();

    let data = messages::voip("c1", "audio", "Ravi");
    assert_eq!(
        apns.send_voip("devicetoken", &data).await.unwrap(),
        Delivery::Sent
    );

    {
        let requests = server.requests.lock().unwrap();
        let (path, headers, body) = &requests[0];
        assert_eq!(path, "/3/device/devicetoken");
        assert_eq!(headers["apns-topic"], "com.hellobheta.parent.voip");
        assert_eq!(headers["apns-push-type"], "voip");
        assert_eq!(headers["apns-priority"], "10");
        assert_eq!(headers["apns-expiration"], "0");
        assert_eq!(
            serde_json::from_slice::<Value>(body).unwrap(),
            json!({"aps": {}, "type": "incoming_call", "call_id": "c1", "call_type": "audio", "student_name": "Ravi"})
        );
        let jwt = headers["authorization"]
            .to_str()
            .unwrap()
            .strip_prefix("bearer ")
            .unwrap();
        assert_eq!(decode_header(jwt).unwrap().kid.as_deref(), Some("KEY123"));
        let mut validation = Validation::new(Algorithm::ES256);
        validation.required_spec_claims.clear();
        validation.validate_exp = false;
        let key = DecodingKey::from_ec_der(public.public_key().as_ref());
        let claims = decode::<Value>(jwt, &key, &validation)
            .expect("signed with the .p8 key")
            .claims;
        assert_eq!(claims["iss"], "TEAM456");
    }

    for (status, body) in [(410, "{}"), (400, r#"{"reason":"BadDeviceToken"}"#)] {
        *server.reply.lock().unwrap() = (status, body.into());
        assert_eq!(
            apns.send_voip("devicetoken", &data).await.unwrap(),
            Delivery::DeadToken
        );
    }
}

// The queue the database triggers write to.

async fn queue(pool: &PgPool, kind: &'static str, delay_seconds: f64) {
    sqlx::query("insert into push_outbox (kind, ref_id, available_at) values ($1, 'x', now() + make_interval(secs => $2))")
        .bind(kind)
        .bind(delay_seconds)
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_queued_push_is_handed_to_one_worker_only(pool: PgPool) {
    for _ in 0..20 {
        queue(&pool, "incoming_call", 0.0).await;
    }
    let (a, b) = tokio::join!(outbox::claim(&pool, 20), outbox::claim(&pool, 20));
    let mut ids: Vec<i64> = a
        .unwrap()
        .iter()
        .chain(b.unwrap().iter())
        .map(|j| j.id)
        .collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), 20);
    assert!(outbox::claim(&pool, 20).await.unwrap().is_empty());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_push_waits_until_it_is_due(pool: PgPool) {
    queue(&pool, "test_call", 8.0).await;
    assert!(outbox::claim(&pool, 10).await.unwrap().is_empty());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_failed_push_is_tried_three_times_and_a_sent_one_never_again(pool: PgPool) {
    queue(&pool, "incoming_call", 0.0).await;
    let due = || sqlx::query("update push_outbox set available_at = now()").execute(&pool);
    for attempt in 1..=3 {
        due().await.unwrap();
        let jobs = outbox::claim(&pool, 10).await.unwrap();
        assert_eq!(jobs.len(), 1, "attempt {attempt}");
        outbox::failed(&pool, jobs[0].id, "no network")
            .await
            .unwrap();
        assert!(
            outbox::claim(&pool, 10).await.unwrap().is_empty(),
            "waits before retrying"
        );
    }
    due().await.unwrap();
    assert!(
        outbox::claim(&pool, 10).await.unwrap().is_empty(),
        "gives up"
    );

    queue(&pool, "notice", 0.0).await;
    let jobs = outbox::claim(&pool, 10).await.unwrap();
    outbox::sent(&pool, jobs[0].id).await.unwrap();
    sqlx::query("update push_outbox set claimed_at = now() - interval '1 hour'")
        .execute(&pool)
        .await
        .unwrap();
    assert!(outbox::claim(&pool, 10).await.unwrap().is_empty());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_push_left_behind_by_a_crashed_worker_is_picked_up_again(pool: PgPool) {
    queue(&pool, "call_update", 0.0).await;
    assert_eq!(outbox::claim(&pool, 10).await.unwrap().len(), 1);
    sqlx::query("update push_outbox set claimed_at = now() - interval '31 seconds'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(outbox::claim(&pool, 10).await.unwrap().len(), 1);
}

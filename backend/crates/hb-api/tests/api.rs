//! The server from the outside: the journeys the apps make, and what each
//! caller must not be able to do.

mod support;

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::Method;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{LIVEKIT_SECRET, WEB_ORIGIN, World, token_of};
use tokio_tungstenite::tungstenite::Message;

const PHONE: &str = "9876543210";

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn it_answers_health_checks(pool: PgPool) {
    let world = World::new(pool).await;
    for path in ["/healthz", "/readyz"] {
        world
            .send(Method::GET, path, None, "198.51.100.1", Value::Null)
            .await
            .ok();
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_campus_adds_a_student_who_calls_a_parent(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;
    let (student_id, roll) = world.student(&campus, "A1B2C3D4", PHONE).await;
    assert!(roll.starts_with("MYP01"), "{roll}");
    let parent = token_of(&world.parent(PHONE, "mum@example.test").await);

    // The campus sees the student and the balance.
    let found = world.get("/v1/staff/students?q=Ra", &campus).await.ok();
    assert_eq!(found[0]["balance"].as_f64(), Some(100.0));
    let detail = world
        .get(&format!("/v1/staff/students/{student_id}"), &campus)
        .await
        .ok();
    assert_eq!(detail["contacts"][0]["phone"], "+919876543210");
    assert_eq!(detail["card"]["card_uid"], "A1B2C3D4");

    // The parent sees the child's name, never tokens or the roll number.
    let home = world.get("/v1/parent/home", &parent).await.ok();
    assert_eq!(home["students"][0]["name"], "Ravi");
    let text = home.to_string();
    assert!(!text.contains("balance") && !text.contains(&roll), "{text}");
    world
        .send(
            Method::PUT,
            "/v1/parent/push-tokens",
            Some(&parent),
            "198.51.100.1",
            json!({"fcm_token": "tok-mum-1234567890"}),
        )
        .await
        .ok();

    // The student logs in and calls.
    let session = world
        .post(
            "/v1/kiosk/sessions/login",
            &kiosk,
            json!({"student_code": roll}),
        )
        .await
        .ok();
    let session = session["session_id"].as_str().unwrap();
    let view = world
        .get(&format!("/v1/kiosk/sessions/{session}"), &kiosk)
        .await
        .ok();
    assert_eq!(view["student"]["balance"].as_f64(), Some(100.0));
    let call = world
        .post(
            "/v1/kiosk/calls",
            &kiosk,
            json!({"session_id": session, "slot": 1, "call_type": "video"}),
        )
        .await
        .ok();
    let (call_id, room) = (
        call["call_id"].as_str().unwrap(),
        call["room"].as_str().unwrap(),
    );
    assert_eq!(call["rate"], json!(2.5));

    let answer = world
        .post(
            &format!("/v1/parent/calls/{call_id}/answer"),
            &parent,
            json!({}),
        )
        .await
        .ok();
    assert_eq!(answer["student_name"], "Ravi");

    // LiveKit reports the parent joined: billing starts.
    let ring: i64 = sqlx::query_scalar("select max(id) from call_rings")
        .fetch_one(&world.db)
        .await
        .unwrap();
    let joined = json!({"event": "participant_joined", "room": {"name": room},
                        "participant": {"identity": format!("parent-1-{ring}"), "sid": "PA_1"}});
    assert_eq!(
        world.webhook(&joined.to_string(), LIVEKIT_SECRET).await,
        200
    );
    let status = world
        .get(&format!("/v1/kiosk/calls/{call_id}"), &kiosk)
        .await
        .ok();
    assert_eq!(
        (status["status"].as_str(), &status["balance"]),
        (Some("connected"), &json!(97.5))
    );

    world
        .post(&format!("/v1/kiosk/calls/{call_id}/end"), &kiosk, json!({}))
        .await
        .ok();
    let history = world.get("/v1/staff/history/calls", &campus).await.ok();
    assert_eq!(history[0]["students"]["full_name"], "Ravi");
    assert_eq!(history[0]["tokens_charged"], json!(2.5));
    let today = world.get("/v1/staff/history/recharges", &campus).await.ok();
    assert_eq!(today[0]["amount"], json!(100));
    let recent = world.get("/v1/parent/calls/recent", &parent).await.ok();
    assert_eq!(recent.as_array().map(Vec::len), Some(1));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn each_caller_reaches_only_what_is_theirs(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let (_, other_campus) = world.campus(&boss, "BLR01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;
    let (student_id, _) = world.student(&campus, "A1B2C3D4", PHONE).await;
    let parent = token_of(&world.parent(PHONE, "mum@example.test").await);

    // Not signed in, or with a made-up token.
    for token in ["", "not-a-token"] {
        world.get("/v1/parent/home", token).await.refused(401);
    }
    // Wrong kind of account.
    for (path, token) in [
        ("/v1/staff/students", &parent),
        ("/v1/staff/students", &kiosk),
        ("/v1/super/zones", &campus),
        ("/v1/parent/home", &kiosk),
        ("/v1/kiosk/status", &parent),
    ] {
        world.get(path, token).await.refused(403);
    }
    // Another campus sees nothing of this one and can't act on it.
    let theirs = world.get("/v1/staff/students", &other_campus).await.ok();
    assert_eq!(theirs, json!([]));
    let detail = world
        .get(&format!("/v1/staff/students/{student_id}"), &other_campus)
        .await
        .ok();
    assert_eq!(detail["student"], Value::Null);
    assert_eq!(detail["contacts"], json!([]));
    let blocked = world
        .post(
            &format!("/v1/staff/students/{student_id}/block"),
            &other_campus,
            json!({"blocked": true}),
        )
        .await;
    assert!(
        blocked.status == 400 || blocked.status == 403,
        "{}",
        blocked.body
    );
    // Nonsense ids are a bad request, not a server fault.
    world
        .get("/v1/staff/students/not-an-id", &campus)
        .await
        .refused(400);
    // The PIN is for super users only.
    world
        .get(&format!("/v1/super/zones/{campus_id}/pin"), &campus)
        .await
        .refused(403);
    let pin = world
        .get(&format!("/v1/super/zones/{campus_id}/pin"), &boss)
        .await
        .ok();
    assert_eq!(pin, json!("482913"));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn signing_out_or_a_new_pin_ends_access_at_once(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, _) = world.campus(&boss, "MYP01").await;
    let tokens = world
        .public(
            "/v1/auth/zone/login",
            json!({"campus_id": "MYP01", "pin": "482913"}),
        )
        .await
        .ok();
    let access = token_of(&tokens);

    // Refreshing swaps both tokens.
    let next = world
        .public(
            "/v1/auth/refresh",
            json!({"refresh_token": tokens["refresh_token"]}),
        )
        .await
        .ok();
    let new_access = token_of(&next);
    world.get("/v1/staff/students", &new_access).await.ok();
    world
        .post("/v1/auth/logout", &new_access, json!({}))
        .await
        .ok();
    world
        .get("/v1/staff/students", &new_access)
        .await
        .refused(401);
    world.get("/v1/staff/students", &access).await.refused(401);
    world
        .public(
            "/v1/auth/refresh",
            json!({"refresh_token": next["refresh_token"]}),
        )
        .await
        .refused(401);

    // A super user changes the PIN: the campus is out straight away.
    let again = token_of(
        &world
            .public(
                "/v1/auth/zone/login",
                json!({"campus_id": "MYP01", "pin": "482913"}),
            )
            .await
            .ok(),
    );
    world
        .post(
            &format!("/v1/super/zones/{campus_id}/pin"),
            &boss,
            json!({"pin": "111222"}),
        )
        .await
        .ok();
    world.get("/v1/staff/students", &again).await.refused(401);
    world
        .public(
            "/v1/auth/zone/login",
            json!({"campus_id": "MYP01", "pin": "482913"}),
        )
        .await
        .refused(401);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn wrong_passwords_are_limited_by_the_cloudflare_address_only(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let _ = world.kiosk(&boss, &campus_id).await;
    world.student(&campus, "A1B2C3D4", PHONE).await;
    world.parent(PHONE, "mum@example.test").await;

    let wrong = json!({"phone": PHONE, "password": "wrong password", "device_id": "x"});
    for _ in 0..10 {
        let message = world
            .public("/v1/auth/parent/login", wrong.clone())
            .await
            .refused(401);
        assert_eq!(message, "Wrong password entered.");
    }
    // The eleventh is refused even with the right password, and a made-up
    // X-Forwarded-For doesn't help.
    let right = json!({"phone": PHONE, "password": "mum password 1", "device_id": "x"});
    let response = world
        .http
        .post(format!("{}/v1/auth/parent/login", world.url))
        .header("cf-connecting-ip", "198.51.100.1")
        .header("x-forwarded-for", "203.0.113.200")
        .json(&right)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), 429);
    // From the parent's own network it still works.
    world
        .send(
            Method::POST,
            "/v1/auth/parent/login",
            None,
            "203.0.113.5",
            right,
        )
        .await
        .ok();
    let unknown = json!({"phone": "9000000000", "password": "x", "device_id": "x"});
    let reply = world
        .send(
            Method::POST,
            "/v1/auth/parent/login",
            None,
            "203.0.113.6",
            unknown,
        )
        .await;
    assert_eq!(reply.body["code"], "no_account");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn emailed_codes_and_second_step_guesses_are_limited(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (_, campus) = world.campus(&boss, "MYP01").await;
    world.student(&campus, "A1B2C3D4", PHONE).await;

    let ask = json!({"phone": PHONE, "email": "mum@example.test"});
    for _ in 0..5 {
        world
            .public("/v1/auth/parent/signup/start", ask.clone())
            .await
            .ok();
    }
    let limited = world
        .public("/v1/auth/parent/signup/start", ask)
        .await
        .refused(429);
    assert_eq!(
        limited,
        "Too many codes sent. Please wait an hour and try again."
    );
    assert_eq!(
        world.outside.mail.lock().unwrap().len(),
        5,
        "no sixth email was sent"
    );
    assert_eq!(world.outside.mail.lock().unwrap().len(), 5);

    let login = world
        .public(
            "/v1/auth/super/login",
            json!({"email": "boss@example.test", "password": "boss password 1"}),
        )
        .await
        .ok();
    let first = token_of(&login);
    let mut last = 0;
    for _ in 0..11 {
        last = world
            .post(
                "/v1/auth/super/mfa/verify",
                &first,
                json!({"code": "000000"}),
            )
            .await
            .status;
    }
    assert_eq!(last, 429);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_super_user_needs_the_second_step(pool: PgPool) {
    let world = World::new(pool).await;
    world.super_user().await;
    let login = world
        .public(
            "/v1/auth/super/login",
            json!({"email": "boss@example.test", "password": "boss password 1"}),
        )
        .await
        .ok();
    assert_eq!(login["mfa_enrolled"], true);
    let password_only = token_of(&login);
    let refused = world.get("/v1/super/zones", &password_only).await;
    assert!(
        refused.status == 400 || refused.status == 403,
        "{}",
        refused.body
    );
    // Enrolling again can't replace the authenticator from the password alone.
    world
        .post("/v1/auth/super/mfa/enroll", &password_only, json!({}))
        .await
        .refused(409);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_forged_webhook_and_an_oversized_request_are_refused(pool: PgPool) {
    let world = World::new(pool).await;
    let body = r#"{"event":"room_finished","room":{"name":"hb-x"}}"#;
    assert_eq!(
        world
            .webhook(body, "some-other-secret-that-is-long-enough")
            .await,
        401
    );
    assert_eq!(world.webhook(body, LIVEKIT_SECRET).await, 200);

    let huge = json!({"refresh_token": "x".repeat(200_000)});
    let reply = world.public("/v1/auth/refresh", huge).await;
    assert_eq!(reply.status, 413);
    world
        .public("/v1/nothing-here", json!({}))
        .await
        .refused(404);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn only_our_web_app_is_allowed_from_a_browser(pool: PgPool) {
    let world = World::new(pool).await;
    for (origin, allowed) in [(WEB_ORIGIN, true), ("https://evil.example", false)] {
        let response = world
            .http
            .request(Method::OPTIONS, format!("{}/v1/kiosk/status", world.url))
            .header("origin", origin)
            .header("access-control-request-method", "GET")
            .header("access-control-request-headers", "authorization")
            .send()
            .await
            .unwrap();
        let header = response.headers().get("access-control-allow-origin");
        assert_eq!(
            header.and_then(|v| v.to_str().ok()) == Some(origin),
            allowed,
            "{origin}"
        );
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_parent_can_reset_the_password_and_delete_the_account(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (_, campus) = world.campus(&boss, "MYP01").await;
    world.student(&campus, "A1B2C3D4", PHONE).await;
    let old = world.parent(PHONE, "mum@example.test").await;

    let started = world
        .public(
            "/v1/auth/parent/reset/start",
            json!({"email": "mum@example.test"}),
        )
        .await
        .ok();
    assert_eq!(started, json!({"exists": true}));
    let code = world.outside.code();
    let fresh = world
        .public(
            "/v1/auth/parent/reset/verify",
            json!({"email": "mum@example.test", "code": code, "password": "new password 2", "device_id": "phone-2"}),
        )
        .await
        .ok();
    // The old phone is signed out; the new password works.
    world
        .get("/v1/parent/home", &token_of(&old))
        .await
        .refused(401);
    let parent = token_of(&fresh);

    let wrong = world
        .send(
            Method::DELETE,
            "/v1/auth/parent/account",
            Some(&parent),
            "198.51.100.1",
            json!({"password": "nope nope"}),
        )
        .await
        // Not 401: that would tell the app its sign-in has ended.
        .refused(403);
    assert_eq!(wrong, "Wrong password entered.");
    world
        .send(
            Method::DELETE,
            "/v1/auth/parent/account",
            Some(&parent),
            "198.51.100.1",
            json!({"password": "new password 2"}),
        )
        .await
        .ok();
    let left: i64 = sqlx::query_scalar("select count(*) from parents")
        .fetch_one(&world.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
    world.get("/v1/parent/home", &parent).await.refused(401);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_kiosk_hears_about_call_me_and_call_changes_at_once(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;
    let stranger = world.kiosk(&boss, &campus_id).await;
    let (student_id, roll) = world.student(&campus, "A1B2C3D4", PHONE).await;
    let parent = token_of(&world.parent(PHONE, "mum@example.test").await);
    let session = world
        .post(
            "/v1/kiosk/sessions/login",
            &kiosk,
            json!({"student_code": roll}),
        )
        .await
        .ok();
    let session = session["session_id"].as_str().unwrap().to_owned();
    let socket_url = format!(
        "{}/v1/ws/kiosk/{session}",
        world.url.replacen("http", "ws", 1)
    );

    // Another kiosk can't listen to this session.
    let (mut spy, _) = tokio_tungstenite::connect_async(&socket_url).await.unwrap();
    spy.send(Message::text(json!({"token": stranger}).to_string()))
        .await
        .unwrap();
    let closed = tokio::time::timeout(Duration::from_secs(5), spy.next())
        .await
        .expect("an answer");
    assert!(
        matches!(closed, None | Some(Ok(Message::Close(_))) | Some(Err(_))),
        "{closed:?}"
    );

    let (mut socket, _) = tokio_tungstenite::connect_async(&socket_url).await.unwrap();
    socket
        .send(Message::text(json!({"token": kiosk}).to_string()))
        .await
        .unwrap();
    let mut next = async |kind: &str| loop {
        let message = tokio::time::timeout(Duration::from_secs(11), socket.next())
            .await
            .unwrap_or_else(|_| panic!("no {kind} event"))
            .expect("open")
            .expect("message");
        if let Message::Text(text) = message {
            let event: Value = serde_json::from_str(&text).unwrap();
            if event["type"] == kind {
                break event;
            }
        }
    };
    next("ready").await;

    world
        .post(
            "/v1/parent/call-me",
            &parent,
            json!({"student_id": student_id}),
        )
        .await
        .ok();
    next("notice").await;

    let call = world
        .post(
            "/v1/kiosk/calls",
            &kiosk,
            json!({"session_id": session, "slot": 1, "call_type": "audio"}),
        )
        .await
        .ok();
    let event = next("call_status").await;
    assert_eq!(event["call_id"], call["call_id"]);

    // A quiet connection still says something, so the kiosk can tell it is alive.
    tokio::time::timeout(Duration::from_secs(12), next("ping"))
        .await
        .expect("a ping within 12 seconds");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_background_workers_push_bill_and_close_rooms(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;
    let (_, roll) = world.student(&campus, "A1B2C3D4", PHONE).await;
    let parent = token_of(&world.parent(PHONE, "mum@example.test").await);
    world
        .send(
            Method::PUT,
            "/v1/parent/push-tokens",
            Some(&parent),
            "198.51.100.1",
            json!({"fcm_token": "tok-mum-1234567890"}),
        )
        .await
        .ok();
    let (stop, workers) = hb_api::start_workers(world.state.clone());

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

    wait_until(|| {
        world
            .outside
            .pushes()
            .iter()
            .any(|p| p["data"]["type"] == "incoming_call")
    })
    .await;
    sqlx::query("update calls set created_at = now() - interval '46 seconds'")
        .execute(&world.db)
        .await
        .unwrap();
    // Within a tick the call is missed, the room closed and the parent told.
    wait_until(|| world.outside.count("DeleteRoom") == 1).await;
    wait_until(|| {
        world
            .outside
            .pushes()
            .iter()
            .any(|p| p["data"]["type"] == "missed_call")
    })
    .await;
    let status = world
        .get(
            &format!("/v1/kiosk/calls/{}", call["call_id"].as_str().unwrap()),
            &kiosk,
        )
        .await
        .ok();
    assert_eq!(status["status"], "missed");

    stop.send(true).unwrap();
    tokio::time::timeout(Duration::from_secs(10), workers.join_all())
        .await
        .expect("workers stop");
}

async fn wait_until(done: impl Fn() -> bool) {
    for _ in 0..200 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("it did not happen within 20 s");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn preparing_a_database_gives_the_server_its_login(pool: PgPool) {
    hb_api::prepare_database(&pool, "a-password-with-'quotes'-1")
        .await
        .expect("prepare");

    let options = (*pool.connect_options())
        .clone()
        .username("hb_app")
        .password("a-password-with-'quotes'-1");
    let server = sqlx::PgPool::connect_with(options)
        .await
        .expect("log in as hb_app");
    sqlx::query("select 1 from push_outbox")
        .execute(&server)
        .await
        .expect("its own tables");
    server.close().await;

    // Roles are shared by the whole test server: take the login away again.
    sqlx::query("alter role hb_app nologin password null")
        .execute(&pool)
        .await
        .unwrap();
}

// ---- found in review ----

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_request_with_a_field_missing_changes_nothing(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    hb_api::create_super_user(
        world.state.pool(),
        "two@example.test",
        "Two",
        "second password 1",
    )
    .await
    .unwrap();
    let two: uuid::Uuid = sqlx::query_scalar("select id from staff where full_name = 'Two'")
        .fetch_one(&world.db)
        .await
        .unwrap();
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;
    let (student_id, _) = world.student(&campus, "A1B2C3D4", PHONE).await;
    let parent = token_of(&world.parent(PHONE, "mum@example.test").await);
    let push = |body: Value| {
        world.send(
            Method::PUT,
            "/v1/parent/push-tokens",
            Some(&parent),
            "198.51.100.1",
            body,
        )
    };
    push(json!({"fcm_token": "tok-mum-1234567890"})).await.ok();

    // Without "active", the database would have read "no" as "deactivate".
    world
        .send(
            Method::PATCH,
            &format!("/v1/super/staff/{two}/active"),
            Some(&boss),
            "198.51.100.1",
            json!({}),
        )
        .await
        .refused(400);
    push(json!({})).await.refused(400);
    world
        .post(
            &format!("/v1/staff/students/{student_id}/block"),
            &campus,
            json!({}),
        )
        .await
        .refused(400);
    world
        .post("/v1/kiosk/pair", &kiosk, json!({"code": null}))
        .await
        .refused(400);

    let still: (bool, String, bool) = sqlx::query_as(
        "select (select is_active from staff where full_name = 'Two'),
                (select push_token from parents), (select is_blocked from students)",
    )
    .fetch_one(&world.db)
    .await
    .unwrap();
    assert_eq!(still, (true, "tok-mum-1234567890".to_owned(), false));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_wrong_code_is_refused_without_doing_the_slow_password_work(pool: PgPool) {
    let world = World::new(pool).await;
    // Every password worker is busy.
    let _busy = world.state.hold_password_workers().await;
    for path in [
        "/v1/auth/parent/signup/verify",
        "/v1/auth/parent/reset/verify",
        "/v1/auth/super/reset/verify",
    ] {
        let body = json!({"email": "x@example.test", "code": "000000", "phone": PHONE, "password": "long enough 1"});
        let reply = tokio::time::timeout(Duration::from_secs(5), world.public(path, body))
            .await
            .unwrap_or_else(|_| panic!("{path} waited for a password worker"));
        reply.refused(400);
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_stranger_cannot_lock_a_super_user_out(pool: PgPool) {
    let world = World::new(pool).await;
    world.super_user().await;
    let wrong = json!({"email": "boss@example.test", "password": "guess guess"});
    for _ in 0..10 {
        world
            .send(
                Method::POST,
                "/v1/auth/super/login",
                None,
                "203.0.113.66",
                wrong.clone(),
            )
            .await
            .refused(401);
    }
    let right = json!({"email": "boss@example.test", "password": "boss password 1"});
    world
        .send(
            Method::POST,
            "/v1/auth/super/login",
            None,
            "203.0.113.66",
            right.clone(),
        )
        .await
        .refused(429);
    world
        .send(
            Method::POST,
            "/v1/auth/super/login",
            None,
            "198.51.100.9",
            right,
        )
        .await
        .ok();
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn insights_resets_follow_the_campus_filter(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (one, _) = world.campus(&boss, "MYP01").await;
    let (two, _) = world.campus(&boss, "BLR01").await;
    for (campus, code) in [(&one, "A-1"), (&two, "B-1")] {
        sqlx::query(
            "with child as (
               insert into students (student_code, full_name, zone_id) values ($1, $1, $2::uuid) returning id)
             insert into card_token_resets (card_uid, student_id, student_code, student_name, reason, tokens_removed, zone_id, staff_name)
             select 'AABBCCDD', id, $1, $1, 'card_replaced', 5, $2::uuid, 'Boss' from child",
        )
        .bind(code)
        .bind(campus)
        .execute(&world.db)
        .await
        .unwrap();
    }
    let today = chrono::Utc::now()
        .with_timezone(&chrono_tz::Asia::Kolkata)
        .date_naive();
    let base = format!("/v1/super/card-token-resets?from={today}&to={today}");
    assert_eq!(
        world.get(&base, &boss).await.ok().as_array().map(Vec::len),
        Some(2)
    );
    let filtered = world.get(&format!("{base}&zones={one}"), &boss).await.ok();
    assert_eq!(filtered.as_array().map(Vec::len), Some(1));
    assert_eq!(filtered[0]["student_code"], "A-1");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn odd_requests_get_a_plain_refusal_not_a_fault(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;

    world.get("/v1/staff/students?limit=-1", &campus).await.ok();
    world
        .get("/v1/staff/history/calls?limit=-5&offset=-5", &campus)
        .await
        .ok();
    let long =
        json!({"email": format!("{}@example.test", "x".repeat(10_000)), "password": "whatever 1"});
    world
        .public("/v1/auth/super/login", long)
        .await
        .refused(401);
    // A bad body is answered in the same shape as every other refusal.
    let reply = world
        .post("/v1/kiosk/calls", &kiosk, json!({"slot": "one"}))
        .await;
    assert_eq!(reply.status, 400, "{}", reply.body);
    assert!(reply.body["error"].is_string(), "{}", reply.body);
    let huge = world
        .public(
            "/v1/auth/refresh",
            json!({"refresh_token": "x".repeat(200_000)}),
        )
        .await;
    assert_eq!(huge.status, 413);
    assert!(huge.body["error"].is_string(), "{}", huge.body);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_large_livekit_event_is_still_accepted(pool: PgPool) {
    let world = World::new(pool).await;
    // A participant can set their own metadata, which LiveKit sends along.
    let body = json!({"event": "participant_left", "room": {"name": "hb-x"},
                      "participant": {"identity": "parent-1", "sid": "PA_1", "metadata": "m".repeat(100_000)}});
    assert_eq!(world.webhook(&body.to_string(), LIVEKIT_SECRET).await, 200);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn old_sign_in_rows_are_cleared_and_can_be_deleted_quickly(pool: PgPool) {
    let user: uuid::Uuid =
        sqlx::query_scalar("insert into users (kind) values ('kiosk') returning id")
            .fetch_one(&pool)
            .await
            .unwrap();
    for (name, revoked) in [(1u8, Some(31)), (2, Some(1)), (3, None)] {
        sqlx::query(
            "insert into refresh_sessions (user_id, token_hash, expires_at, revoked_at)
             values ($1, $2, now() + interval '1 year', now() - make_interval(days => $3))",
        )
        .bind(user)
        .bind(vec![name])
        .bind(revoked)
        .execute(&pool)
        .await
        .unwrap();
    }

    hb_billing::nightly(&pool).await.unwrap();

    let left: Vec<Vec<u8>> =
        sqlx::query_scalar("select token_hash from refresh_sessions order by token_hash")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(left, [vec![2], vec![3]]);
    // Deleting a row looks for rows pointing at it, which needs an index.
    let indexed: bool = sqlx::query_scalar(
        "select exists (select 1 from pg_indexes where tablename = 'refresh_sessions'
                          and indexdef like '%(replaced_by)%')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(indexed);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_login_from_the_website_leaves_the_phone_signed_in(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (_, campus) = world.campus(&boss, "MYP01").await;
    world.student(&campus, "A1B2C3D4", PHONE).await;
    let phone = token_of(&world.parent(PHONE, "mum@example.test").await);

    // The "delete my account" page sends no device id.
    let web = world
        .public(
            "/v1/auth/parent/login",
            json!({"phone": PHONE, "password": "mum password 1"}),
        )
        .await
        .ok();

    world.get("/v1/parent/home", &phone).await.ok();
    world.get("/v1/parent/home", &token_of(&web)).await.ok();
    // Another phone's app still takes over, as before.
    world
        .public(
            "/v1/auth/parent/login",
            json!({"phone": PHONE, "password": "mum password 1", "device_id": "phone-2"}),
        )
        .await
        .ok();
    world.get("/v1/parent/home", &phone).await.refused(401);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_super_login_screen_can_say_whether_the_email_is_known(pool: PgPool) {
    let world = World::new(pool).await;
    world.super_user().await;
    for (email, known) in [("boss@example.test", true), ("nobody@example.test", false)] {
        let reply = world
            .public("/v1/auth/super/email-exists", json!({"email": email}))
            .await
            .ok();
        assert_eq!(reply, json!({"exists": known}), "{email}");
    }
    world
        .public("/v1/auth/super/email-exists", json!({}))
        .await
        .refused(400);
}

// ---- found in the cutover review ----

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_room_this_server_never_made_is_left_alone(pool: PgPool) {
    // While Supabase still runs, its calls can reach this server's webhook if
    // the two share a LiveKit project. They must not be cut off.
    let world = World::new(pool).await;
    for identity in ["parent-1-7", "kiosk-x"] {
        let joined = json!({"event": "participant_joined", "room": {"name": "hb-someone-elses"},
                            "participant": {"identity": identity, "sid": "PA_1"}});
        assert_eq!(
            world.webhook(&joined.to_string(), LIVEKIT_SECRET).await,
            200
        );
    }
    assert_eq!(world.outside.count("DeleteRoom"), 0);
    assert_eq!(world.outside.count("RemoveParticipant"), 0);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_super_user_without_an_authenticator_has_no_rights(pool: PgPool) {
    let world = World::new(pool).await;
    hb_api::create_super_user(
        world.state.pool(),
        "new@example.test",
        "New",
        "boss password 1",
    )
    .await
    .expect("super user");
    let login = world
        .public(
            "/v1/auth/super/login",
            json!({"email": "new@example.test", "password": "boss password 1"}),
        )
        .await
        .ok();
    let password_only = login["access_token"].as_str().unwrap();
    let reply = world
        .post(
            "/v1/super/zones",
            password_only,
            json!({"login_id": "MYP01", "name": "Mysuru", "pin": "482913"}),
        )
        .await;
    assert_eq!(reply.status, 400, "{:?}", reply.body);
    // The Super app first reads who signed in, to offer the setup.
    let me = world.get("/v1/me", password_only).await.ok();
    assert_eq!(me["role"], "super_user");
    // Setting the authenticator up is still allowed, and then everything is.
    let boss = world.super_user().await;
    world.campus(&boss, "MYP01").await;
}

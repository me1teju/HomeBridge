//! What an attacker might try: guessing, repeating and sending things at once.

mod support;

use std::sync::Arc;

use serde_json::{Value, json};
use sqlx::PgPool;
use support::{World, token_of};
use uuid::Uuid;

const PHONE: &str = "9876543210";

/// A burst from one network: the answers' status codes.
async fn at_once(
    world: &Arc<World>,
    times: usize,
    path: &str,
    token: Option<String>,
    body: Value,
) -> Vec<(u16, Value)> {
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..times {
        let (world, path, token, body) =
            (world.clone(), path.to_owned(), token.clone(), body.clone());
        tasks.spawn(async move {
            let reply = world
                .send(
                    reqwest::Method::POST,
                    &path,
                    token.as_deref(),
                    "203.0.113.9",
                    body,
                )
                .await;
            (reply.status, reply.body)
        });
    }
    tasks.join_all().await
}

/// Roll numbers count up, so one kiosk must not be able to walk through them.
#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn one_kiosk_cannot_try_student_ids_without_limit(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;
    let other = world.kiosk(&boss, &campus_id).await;
    let (_, roll) = world.student(&campus, "A1B2C3D4", PHONE).await;
    let login = |code: String| json!({"student_code": code});

    for i in 0..29 {
        let reply = world
            .post(
                "/v1/kiosk/sessions/login",
                &kiosk,
                login(format!("MYP0126{i:04}X")),
            )
            .await;
        assert_ne!(reply.status, 429, "try {i}");
    }
    // The 30th, a right one, still works.
    world
        .post("/v1/kiosk/sessions/login", &kiosk, login(roll.clone()))
        .await
        .ok();
    // After that, right or wrong, by ID or by card: wait.
    let message = world
        .post("/v1/kiosk/sessions/login", &kiosk, login(roll.clone()))
        .await
        .refused(429);
    assert!(message.contains("wait"), "{message}");
    world
        .post(
            "/v1/kiosk/sessions/login-card",
            &kiosk,
            json!({"uid": "A1B2C3D4"}),
        )
        .await
        .refused(429);
    // Another kiosk has its own count.
    world
        .post("/v1/kiosk/sessions/login", &other, login(roll))
        .await
        .ok();
}

/// A lost reply and a second tap must not add the money twice.
#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_recharge_sent_again_is_added_once(pool: PgPool) {
    let world = Arc::new(World::new(pool).await);
    let boss = world.super_user().await;
    let (_, campus) = world.campus(&boss, "MYP01").await;
    let (student_id, _) = world.student(&campus, "A1B2C3D4", PHONE).await;
    let balance = async || -> f64 {
        sqlx::query_scalar("select balance::float8 from public.students where id = $1::uuid")
            .bind(&student_id)
            .fetch_one(&world.db)
            .await
            .expect("balance")
    };
    let recharge = |request: Uuid| json!({"student_id": student_id, "card_uid": "A1B2C3D4", "amount": 100, "request_id": request});

    let request = Uuid::new_v4();
    let first = world
        .post("/v1/staff/recharges/by-card", &campus, recharge(request))
        .await
        .ok();
    let second = world
        .post("/v1/staff/recharges/by-card", &campus, recharge(request))
        .await
        .ok();
    assert_eq!(first, second);
    assert_eq!(balance().await, 200.0);

    let burst = at_once(
        &world,
        6,
        "/v1/staff/recharges/by-card",
        Some(campus.clone()),
        recharge(Uuid::new_v4()),
    )
    .await;
    assert!(
        burst.iter().all(|r| r.0 == 200 && r.1["ok"] == true),
        "{burst:?}"
    );
    assert_eq!(balance().await, 300.0);

    // The same request number can't be used for something else.
    world
        .post(
            "/v1/staff/recharges/by-card",
            &campus,
            json!({"student_id": student_id, "card_uid": "A1B2C3D4", "amount": 200, "request_id": request}),
        )
        .await
        .refused(400);
    // And it can't be left out.
    world
        .post(
            "/v1/staff/recharges/by-card",
            &campus,
            json!({"student_id": student_id, "card_uid": "A1B2C3D4", "amount": 100}),
        )
        .await
        .refused(400);
    assert_eq!(balance().await, 300.0);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn switching_a_kiosk_off_ends_the_open_session(pool: PgPool) {
    let world = World::new(pool).await;
    let boss = world.super_user().await;
    let (campus_id, campus) = world.campus(&boss, "MYP01").await;
    let kiosk = world.kiosk(&boss, &campus_id).await;
    let (_, roll) = world.student(&campus, "A1B2C3D4", PHONE).await;
    let session = world
        .post(
            "/v1/kiosk/sessions/login",
            &kiosk,
            json!({"student_code": roll}),
        )
        .await
        .ok();
    let path = format!(
        "/v1/kiosk/sessions/{}",
        session["session_id"].as_str().unwrap()
    );
    world.get(&path, &kiosk).await.ok();
    let id: Uuid = sqlx::query_scalar("select id from public.kiosks")
        .fetch_one(&world.db)
        .await
        .expect("kiosk");
    world
        .post(
            &format!("/v1/super/kiosks/{id}/enabled"),
            &boss,
            json!({"enabled": false}),
        )
        .await
        .ok();
    assert_ne!(world.get(&path, &kiosk).await.status, 200);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn pairing_codes_cannot_be_guessed_all_at_once(pool: PgPool) {
    let world = Arc::new(World::new(pool).await);
    let tokens = world
        .public("/v1/auth/kiosk/anonymous", json!({}))
        .await
        .ok();
    let replies = at_once(
        &world,
        40,
        "/v1/kiosk/pair",
        Some(token_of(&tokens)),
        json!({"code": "00000000"}),
    )
    .await;
    let checked = replies
        .iter()
        .filter(|r| {
            r.0 == 200
                && r.1["error"]
                    .as_str()
                    .is_some_and(|e| e.starts_with("Wrong or expired"))
        })
        .count();
    assert!(checked <= 10, "{checked} guesses were checked");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn campus_pins_cannot_be_guessed_all_at_once(pool: PgPool) {
    let world = Arc::new(World::new(pool).await);
    let replies = at_once(
        &world,
        80,
        "/v1/auth/zone/login",
        None,
        json!({"campus_id": "ZZZ99", "pin": "000000"}),
    )
    .await;
    let checked = replies.iter().filter(|r| r.0 == 401).count();
    assert!(checked <= 20, "{checked} guesses were checked");
}

//! A call from start to finish: what the Edge Functions and the cron job did
//! around the database's rules, against a stand-in LiveKit.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use hb_billing::{
    CallType, add_to_call, answer_call, close_rooms, handle_room_event, nightly, start_call, tick,
};
use hb_core::AppError;
use hb_livekit::{LiveKit, RoomEvent, Who};
use livekit_api::access_token::TokenVerifier;
use rust_decimal::Decimal;
use sqlx::PgPool;
use uuid::Uuid;

const KEY: &str = "test-key";
const SECRET: &str = "test-secret-that-is-long-enough-for-hs256";

#[derive(Clone, Default)]
struct Rooms {
    /// Paths asked for, such as `.../DeleteRoom`.
    calls: Arc<Mutex<Vec<String>>>,
    broken: Arc<Mutex<bool>>,
}

impl Rooms {
    fn count(&self, method: &str) -> usize {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|p| p.ends_with(method))
            .count()
    }
}

async fn stand_in(State(rooms): State<Rooms>, request: Request) -> impl IntoResponse {
    rooms
        .calls
        .lock()
        .unwrap()
        .push(request.uri().path().to_owned());
    if *rooms.broken.lock().unwrap() {
        let body = r#"{"code":"internal","msg":"down"}"#;
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            [(header::CONTENT_TYPE, "application/json")],
            body,
        );
    }
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/protobuf")],
        "",
    )
}

struct World {
    pool: PgPool,
    livekit: LiveKit,
    rooms: Rooms,
    kiosk: Uuid,
    parent: Uuid,
    student: Uuid,
    session: Uuid,
}

async fn new_user(pool: &PgPool, kind: &'static str) -> Uuid {
    sqlx::query_scalar("insert into users (kind) values ($1) returning id")
        .bind(kind)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn world(pool: PgPool) -> World {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let rooms = Rooms::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(stand_in).with_state(rooms.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let campus = new_user(&pool, "zone").await;
    sqlx::query(
        "insert into staff (id, full_name, role, login_id) values ($1, 'C', 'operator', 'MYP01')",
    )
    .bind(campus)
    .execute(&pool)
    .await
    .unwrap();
    let kiosk = new_user(&pool, "kiosk").await;
    let kiosk_row: Uuid = sqlx::query_scalar(
        "insert into kiosks (name, auth_user_id, is_enabled, paired_at, operator_id)
         values ('K1', $1, true, now(), $2) returning id",
    )
    .bind(kiosk)
    .bind(campus)
    .fetch_one(&pool)
    .await
    .unwrap();
    let student: Uuid = sqlx::query_scalar(
        "insert into students (student_code, full_name, zone_id) values ('T-1', 'Ravi', $1) returning id",
    )
    .bind(campus)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("update students set balance = 100 where id = $1")
        .bind(student)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "insert into student_contacts (student_id, slot, contact_name, phone)
         values ($1, 1, 'Mum', '+910000000001'), ($1, 2, 'Dad', '+910000000002')",
    )
    .bind(student)
    .execute(&pool)
    .await
    .unwrap();
    let parent = new_user(&pool, "parent").await;
    sqlx::query(
        "insert into parents (id, phone, push_token) values ($1, '+910000000001', 'tok-mum')",
    )
    .bind(parent)
    .execute(&pool)
    .await
    .unwrap();
    let session: Uuid = sqlx::query_scalar(
        "insert into kiosk_sessions (kiosk_id, student_id) values ($1, $2) returning id",
    )
    .bind(kiosk_row)
    .bind(student)
    .fetch_one(&pool)
    .await
    .unwrap();
    World {
        livekit: LiveKit::new(&url, KEY, SECRET),
        pool,
        rooms,
        kiosk,
        parent,
        student,
        session,
    }
}

impl World {
    async fn start(&self) -> hb_billing::StartedCall {
        start_call(
            &self.pool,
            &self.livekit,
            self.kiosk,
            self.session,
            1,
            CallType::Video,
        )
        .await
        .expect("start")
    }

    async fn join(&self, room: &str, who: Who, identity: &str) {
        let event = RoomEvent::Joined {
            room: room.to_owned(),
            identity: identity.to_owned(),
            who,
            sid: Some(format!("PA_{identity}")),
        };
        handle_room_event(&self.pool, &self.livekit, &event)
            .await
            .expect("join");
    }

    async fn status(&self, call: Uuid) -> String {
        sqlx::query_scalar("select status from calls where id = $1")
            .bind(call)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn balance(&self) -> Decimal {
        sqlx::query_scalar("select balance from students where id = $1")
            .bind(self.student)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn rang_long_ago(&self, call: Uuid) {
        sqlx::query("update calls set created_at = now() - interval '46 seconds' where id = $1")
            .bind(call)
            .execute(&self.pool)
            .await
            .unwrap();
    }
}

fn claims(token: &str) -> livekit_api::access_token::Claims {
    TokenVerifier::with_api_key(KEY, SECRET)
        .verify(token)
        .expect("our token")
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn starting_a_call_gives_the_kiosk_a_pass_for_its_room(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;

    assert_eq!(call.room, format!("hb-{}", call.call_id));
    assert_eq!(
        (call.contact_name.as_str(), call.slot, call.rate),
        ("Mum", 1, Decimal::new(25, 1))
    );
    assert_eq!(call.livekit_url, world.livekit.url());
    let claims = claims(&call.token);
    assert_eq!(
        (claims.sub.as_str(), claims.name.as_str()),
        ("kiosk", "Ravi")
    );
    assert_eq!(claims.video.room, call.room);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_refused_call_says_why_in_the_databases_words(pool: PgPool) {
    let world = world(pool).await;
    sqlx::query("update students set balance = 0")
        .execute(&world.pool)
        .await
        .unwrap();

    let refused = start_call(
        &world.pool,
        &world.livekit,
        world.kiosk,
        world.session,
        1,
        CallType::Video,
    )
    .await;

    assert_eq!(
        refused.unwrap_err().public_message(),
        "Not enough tokens for a video call. Please recharge with the operator."
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn another_kiosk_cannot_use_this_session(pool: PgPool) {
    let world = world(pool).await;
    let stranger = new_user(&world.pool, "kiosk").await;
    let refused = start_call(
        &world.pool,
        &world.livekit,
        stranger,
        world.session,
        1,
        CallType::Audio,
    )
    .await;
    assert!(matches!(refused, Err(AppError::Invalid(_))), "{refused:?}");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn answering_gives_the_parent_a_pass_for_that_ring_and_billing_starts_when_they_join(
    pool: PgPool,
) {
    let world = world(pool).await;
    let call = world.start().await;

    let answer = answer_call(&world.pool, &world.livekit, world.parent, call.call_id)
        .await
        .expect("answer");

    assert_eq!(
        (answer.slot, answer.student_name.as_str(), answer.call_type),
        (1, "Ravi", CallType::Video)
    );
    let claims = claims(&answer.token);
    let ring: i64 = sqlx::query_scalar("select max(id) from call_rings")
        .fetch_one(&world.pool)
        .await
        .unwrap();
    assert_eq!(
        (claims.sub.clone(), claims.name.as_str()),
        (format!("parent-1-{ring}"), "Mum")
    );
    assert_eq!(
        world.balance().await,
        Decimal::from(100),
        "nothing until they join"
    );

    world
        .join(
            &call.room,
            Who::Parent {
                slot: 1,
                ring: Some(ring),
            },
            &claims.sub,
        )
        .await;

    assert_eq!(world.status(call.call_id).await, "connected");
    assert_eq!(world.balance().await, Decimal::new(975, 1));
    assert_eq!(world.rooms.count("RemoveParticipant"), 0);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn someone_who_is_not_being_rung_is_put_out_of_the_room(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;

    world
        .join(
            &call.room,
            Who::Parent {
                slot: 2,
                ring: None,
            },
            "parent-2",
        )
        .await;

    assert_eq!(world.rooms.count("RemoveParticipant"), 1);
    assert_eq!(world.status(call.call_id).await, "ringing");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn joining_a_call_that_is_over_closes_its_room(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    world.rang_long_ago(call.call_id).await;
    tick(&world.pool).await.unwrap();
    world.join(&call.room, Who::Kiosk, "kiosk").await;
    assert_eq!(world.rooms.count("DeleteRoom"), 1);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_tick_ends_an_unanswered_call_and_its_room_is_closed_once(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    world.rang_long_ago(call.call_id).await;

    tick(&world.pool).await.unwrap();

    assert_eq!(world.status(call.call_id).await, "missed");
    assert_eq!(
        world.rooms.count("DeleteRoom"),
        0,
        "billing does not wait for LiveKit"
    );
    let report = close_rooms(&world.pool, &world.livekit).await.unwrap();
    assert_eq!((report.rooms_closed, report.rooms_failed), (1, 0));
    assert_eq!(
        close_rooms(&world.pool, &world.livekit)
            .await
            .unwrap()
            .rooms_closed,
        0
    );
    assert_eq!(world.rooms.count("DeleteRoom"), 1);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_room_that_could_not_be_closed_is_tried_again(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    world.rang_long_ago(call.call_id).await;
    tick(&world.pool).await.unwrap();

    *world.rooms.broken.lock().unwrap() = true;
    assert_eq!(
        close_rooms(&world.pool, &world.livekit)
            .await
            .unwrap()
            .rooms_failed,
        1
    );
    *world.rooms.broken.lock().unwrap() = false;
    assert_eq!(
        close_rooms(&world.pool, &world.livekit)
            .await
            .unwrap()
            .rooms_closed,
        1
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn only_one_server_bills_at_a_time(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    world.rang_long_ago(call.call_id).await;

    let mut other = world.pool.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(1001)")
        .execute(&mut *other)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), tick(&world.pool))
        .await
        .expect("does not wait")
        .unwrap();

    assert_eq!(
        world.status(call.call_id).await,
        "ringing",
        "left to the other server"
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_kiosk_still_gets_its_pass_if_the_name_cannot_be_read(pool: PgPool) {
    let world = world(pool).await;
    sqlx::query("revoke select on students from service_role")
        .execute(&world.pool)
        .await
        .unwrap();

    let call = world.start().await;

    assert_eq!(claims(&call.token).name, "Student");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_price_is_sent_to_the_app_as_a_number(pool: PgPool) {
    let world = world(pool).await;
    let json = serde_json::to_value(world.start().await).unwrap();
    assert_eq!(json["rate"], serde_json::json!(2.5));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_second_family_member_can_be_added(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    world
        .join(
            &call.room,
            Who::Parent {
                slot: 1,
                ring: None,
            },
            "parent-1",
        )
        .await;

    let added = add_to_call(&world.pool, world.kiosk, call.call_id, 2)
        .await
        .expect("add");

    assert_eq!(
        (added.contact_name.as_str(), added.slot, added.room.as_str()),
        ("Dad", 2, call.room.as_str())
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_nightly_job_checks_balances_and_clears_old_attempts(pool: PgPool) {
    sqlx::query("insert into login_attempts (key, ok, at) values ('old', false, now() - interval '2 days'), ('new', false, now())")
        .execute(&pool)
        .await
        .unwrap();

    sqlx::query(
        "insert into push_outbox (kind, ref_id, created_at)
         values ('notice', '1', now() - interval '8 days'), ('notice', '2', now())",
    )
    .execute(&pool)
    .await
    .unwrap();

    nightly(&pool).await.unwrap();

    let queued: Vec<String> = sqlx::query_scalar("select ref_id from push_outbox")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(queued, ["2"]);

    let keys: Vec<String> = sqlx::query_scalar("select key from login_attempts")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(keys, ["new"]);
    let checks: i64 = sqlx::query_scalar("select count(*) from balance_checks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(checks, 1);
}

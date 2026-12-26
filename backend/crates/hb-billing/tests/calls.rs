//! A call from start to finish: what the Edge Functions and the cron job did
//! around the database's rules, against a stand-in LiveKit.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use hb_billing::{
    CallType, add_to_call, answer_call, close_rooms, handle_room_event, nightly, start_call,
    start_waiting, tick,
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
    /// The kiosk is not connected to the room. (Normally it is, long before
    /// anyone answers.)
    kiosk_away: Arc<Mutex<bool>>,
    /// Parents connected to the room, as `(identity, sid)`.
    parents: Arc<Mutex<Vec<(String, String)>>>,
    /// The kiosk is connected but its sound and picture are not through yet.
    kiosk_half: Arc<Mutex<bool>>,
    /// Run once while the server is asking who is in the room: what another
    /// message, handled at the same moment, would have done.
    meanwhile: Arc<Mutex<Option<(PgPool, String)>>>,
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
            body.as_bytes().to_vec(),
        );
    }
    let mut body = Vec::new();
    if request.uri().path().ends_with("/ListParticipants") {
        let mut present: Vec<(String, String, u8)> = rooms
            .parents
            .lock()
            .unwrap()
            .iter()
            .map(|(identity, sid)| (identity.clone(), sid.clone(), ACTIVE))
            .collect();
        if !*rooms.kiosk_away.lock().unwrap() {
            let state = if *rooms.kiosk_half.lock().unwrap() {
                JOINED
            } else {
                ACTIVE
            };
            present.push(("kiosk".to_owned(), "PA_kiosk".to_owned(), state));
        }
        body = participants(&present);
        let other = rooms.meanwhile.lock().unwrap().take();
        if let Some((pool, sql)) = other {
            sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
                .execute(&pool)
                .await
                .unwrap();
        }
    }
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/protobuf")],
        body,
    )
}

/// LiveKit's connection states.
const JOINED: u8 = 1;
const ACTIVE: u8 = 2;

/// LiveKit's `ListParticipantsResponse`, written out by hand: field 1 is each
/// participant, whose field 1 is the sid, 2 the identity and 3 the state.
fn participants(present: &[(String, String, u8)]) -> Vec<u8> {
    let field = |number: u8, bytes: &[u8]| {
        let mut out = vec![number << 3 | 2, u8::try_from(bytes.len()).unwrap()];
        out.extend_from_slice(bytes);
        out
    };
    present
        .iter()
        .flat_map(|(identity, sid, state)| {
            let one = [
                field(1, sid.as_bytes()),
                field(2, identity.as_bytes()),
                vec![3 << 3, *state],
            ]
            .concat();
            field(1, &one)
        })
        .collect()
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

// ---- nobody at the kiosk ----

/// The first parent being rung, as LiveKit will name them.
async fn mum(world: &World) -> (String, Who) {
    let ring: i64 = sqlx::query_scalar("select max(id) from call_rings")
        .fetch_one(&world.pool)
        .await
        .unwrap();
    let who = Who::Parent {
        slot: 1,
        ring: Some(ring),
    };
    (format!("parent-1-{ring}"), who)
}

/// A parent answers while the kiosk never got the reply that started the call.
async fn answered_with_nobody_at_the_kiosk(world: &World) -> hb_billing::StartedCall {
    *world.rooms.kiosk_away.lock().unwrap() = true;
    let call = world.start().await;
    let (identity, who) = mum(world).await;
    let sid = format!("PA_{identity}");
    world
        .rooms
        .parents
        .lock()
        .unwrap()
        .push((identity.clone(), sid));
    world.join(&call.room, who, &identity).await;
    call
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn nothing_is_charged_while_nobody_is_at_the_kiosk(pool: PgPool) {
    let world = world(pool).await;
    let call = answered_with_nobody_at_the_kiosk(&world).await;

    assert_eq!(world.status(call.call_id).await, "ringing");
    assert_eq!(world.balance().await, Decimal::from(100));
    assert_eq!(
        world.rooms.count("RemoveParticipant"),
        0,
        "they may wait for the kiosk"
    );

    // And if it never arrives, the call is simply not answered.
    world.rang_long_ago(call.call_id).await;
    tick(&world.pool).await.unwrap();
    assert_eq!(world.status(call.call_id).await, "missed");
    assert_eq!(world.balance().await, Decimal::from(100));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_clock_starts_when_the_kiosk_joins_a_waiting_parent(pool: PgPool) {
    let world = world(pool).await;
    let call = answered_with_nobody_at_the_kiosk(&world).await;

    *world.rooms.kiosk_away.lock().unwrap() = false;
    world.join(&call.room, Who::Kiosk, "kiosk").await;

    assert_eq!(world.status(call.call_id).await, "connected");
    assert_eq!(world.balance().await, Decimal::new(975, 1));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_kiosk_already_in_the_room_counts_before_its_own_message_arrives(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    let (identity, who) = mum(&world).await;
    world.join(&call.room, who, &identity).await;
    assert_eq!(world.status(call.call_id).await, "connected");
    assert_eq!(world.balance().await, Decimal::new(975, 1));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_usual_order_needs_no_question_to_livekit(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    world.join(&call.room, Who::Kiosk, "kiosk").await;
    let asked = world.rooms.count("ListParticipants");
    let (identity, who) = mum(&world).await;
    world.join(&call.room, who, &identity).await;
    assert_eq!(world.status(call.call_id).await, "connected");
    assert_eq!(world.rooms.count("ListParticipants"), asked);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_kiosk_that_dropped_while_ringing_is_not_there(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    world.join(&call.room, Who::Kiosk, "kiosk").await;
    let dropped = RoomEvent::Left {
        room: call.room.clone(),
        who: Who::Kiosk,
        sid: Some("PA_kiosk".to_owned()),
    };
    handle_room_event(&world.pool, &world.livekit, &dropped)
        .await
        .unwrap();
    *world.rooms.kiosk_away.lock().unwrap() = true;

    let (identity, who) = mum(&world).await;
    world.join(&call.room, who, &identity).await;
    assert_eq!(world.status(call.call_id).await, "ringing");
    assert_eq!(world.balance().await, Decimal::from(100));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn if_livekit_cannot_be_asked_the_message_is_retried_and_nothing_charged(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    let (identity, who) = mum(&world).await;
    *world.rooms.broken.lock().unwrap() = true;

    let event = RoomEvent::Joined {
        room: call.room.clone(),
        identity,
        who,
        sid: Some("PA_1".to_owned()),
    };
    assert!(
        handle_room_event(&world.pool, &world.livekit, &event)
            .await
            .is_err()
    );
    assert_eq!(world.balance().await, Decimal::from(100));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn an_old_pass_is_still_put_out_while_nobody_is_at_the_kiosk(pool: PgPool) {
    let world = world(pool).await;
    *world.rooms.kiosk_away.lock().unwrap() = true;
    let call = world.start().await;
    let old = Who::Parent {
        slot: 1,
        ring: Some(999_999),
    };
    world.join(&call.room, old, "parent-1-999999").await;
    assert_eq!(world.rooms.count("RemoveParticipant"), 1);
}

// ---- found in the review of the rule above ----

/// The ring of the parent in `slot`, as LiveKit will name them.
async fn ring_of(world: &World, slot: u8) -> (String, Who, i64) {
    let ring: i64 = sqlx::query_scalar(
        "select max(r.id) from call_rings r
           join call_participants p on p.id = r.participant_id where p.contact_slot = $1",
    )
    .bind(i32::from(slot))
    .fetch_one(&world.pool)
    .await
    .unwrap();
    let who = Who::Parent {
        slot,
        ring: Some(ring),
    };
    (format!("parent-{slot}-{ring}"), who, ring)
}

fn connected(world: &World, identity: &str) {
    let sid = format!("PA_{identity}");
    world
        .rooms
        .parents
        .lock()
        .unwrap()
        .push((identity.to_owned(), sid));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_parent_the_kiosk_started_meanwhile_is_not_put_out(pool: PgPool) {
    let world = world(pool).await;
    *world.rooms.kiosk_away.lock().unwrap() = true;
    let call = world.start().await;
    let (identity, who, ring) = ring_of(&world, 1).await;
    // The kiosk's own message is handled while this one is asking LiveKit.
    *world.rooms.meanwhile.lock().unwrap() = Some((
        world.pool.clone(),
        format!(
            "select public.call_kiosk_joined('{room}', 'PA_kiosk');
             select public.call_parent_joined('{room}', 1, 'PA_{identity}', {ring})",
            room = call.room
        ),
    ));

    world.join(&call.room, who, &identity).await;

    assert_eq!(world.status(call.call_id).await, "connected");
    assert_eq!(world.balance().await, Decimal::new(975, 1));
    assert_eq!(world.rooms.count("RemoveParticipant"), 0);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_late_message_from_a_kiosk_that_left_charges_nothing(pool: PgPool) {
    let world = world(pool).await;
    let call = world.start().await;
    world.join(&call.room, Who::Kiosk, "kiosk").await;
    let dropped = RoomEvent::Left {
        room: call.room.clone(),
        who: Who::Kiosk,
        sid: Some("PA_kiosk".to_owned()),
    };
    handle_room_event(&world.pool, &world.livekit, &dropped)
        .await
        .unwrap();
    *world.rooms.kiosk_away.lock().unwrap() = true;
    let (identity, who, _) = ring_of(&world, 1).await;
    connected(&world, &identity);
    world.join(&call.room, who, &identity).await;

    world.join(&call.room, Who::Kiosk, "kiosk").await; // delivered again, late

    assert_eq!(world.status(call.call_id).await, "ringing");
    assert_eq!(world.balance().await, Decimal::from(100));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_waiting_parent_is_started_even_if_someone_else_connected_the_call(pool: PgPool) {
    let world = world(pool).await;
    *world.rooms.kiosk_away.lock().unwrap() = true;
    let call = world.start().await;
    let (mum_id, mum_who, _) = ring_of(&world, 1).await;
    connected(&world, &mum_id);
    world.join(&call.room, mum_who, &mum_id).await;

    add_to_call(&world.pool, world.kiosk, call.call_id, 2)
        .await
        .expect("add Dad");
    *world.rooms.kiosk_away.lock().unwrap() = false;
    let (dad_id, dad_who, _) = ring_of(&world, 2).await;
    connected(&world, &dad_id);
    world.join(&call.room, dad_who, &dad_id).await; // his arrives first
    world.join(&call.room, Who::Kiosk, "kiosk").await;

    let joined: i64 = sqlx::query_scalar(
        "select count(*) from call_participants where call_id = $1 and outcome = 'joined'",
    )
    .bind(call.call_id)
    .fetch_one(&world.pool)
    .await
    .unwrap();
    assert_eq!(joined, 2);
    assert_eq!(world.balance().await, Decimal::from(95));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_lost_kiosk_message_is_made_up_for(pool: PgPool) {
    let world = world(pool).await;
    *world.rooms.kiosk_away.lock().unwrap() = true;
    let call = world.start().await;
    let (identity, who, _) = ring_of(&world, 1).await;
    connected(&world, &identity);
    world.join(&call.room, who, &identity).await;

    // Still nobody: the regular check charges nothing.
    start_waiting(&world.pool, &world.livekit).await.unwrap();
    assert_eq!(world.balance().await, Decimal::from(100));
    // The kiosk is in the room, but its message never comes.
    *world.rooms.kiosk_away.lock().unwrap() = false;
    start_waiting(&world.pool, &world.livekit).await.unwrap();

    assert_eq!(world.status(call.call_id).await, "connected");
    assert_eq!(world.balance().await, Decimal::new(975, 1));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_half_connected_kiosk_does_not_count(pool: PgPool) {
    let world = world(pool).await;
    *world.rooms.kiosk_half.lock().unwrap() = true;
    let call = world.start().await;
    let (identity, who, _) = ring_of(&world, 1).await;
    connected(&world, &identity);
    world.join(&call.room, who, &identity).await;
    assert_eq!(world.balance().await, Decimal::from(100));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_waiting_parent_who_declined_meanwhile_is_put_out(pool: PgPool) {
    let world = world(pool).await;
    *world.rooms.kiosk_away.lock().unwrap() = true;
    let call = world.start().await;
    let (identity, who, _) = ring_of(&world, 1).await;
    connected(&world, &identity);
    world.join(&call.room, who, &identity).await;
    sqlx::query("update call_participants set outcome = 'declined' where call_id = $1")
        .bind(call.call_id)
        .execute(&world.pool)
        .await
        .unwrap();

    *world.rooms.kiosk_away.lock().unwrap() = false;
    world.join(&call.room, Who::Kiosk, "kiosk").await;

    assert_eq!(world.balance().await, Decimal::from(100));
    assert_eq!(world.rooms.count("RemoveParticipant"), 1);
}

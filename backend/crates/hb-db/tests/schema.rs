//! The data rules the database itself must keep, whatever the server does.
//! Each test gets a fresh database with every migration applied.

use rust_decimal::Decimal;
use sqlx::PgPool;
use sqlx::postgres::PgListener;
use uuid::Uuid;

async fn campus(pool: &PgPool, code: &'static str) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query("insert into users (id, kind) values ($1, 'zone')")
        .bind(id)
        .execute(pool)
        .await
        .expect("user");
    sqlx::query(
        "insert into staff (id, full_name, role, login_id) values ($1, $2, 'operator', $2)",
    )
    .bind(id)
    .bind(code)
    .execute(pool)
    .await
    .expect("campus");
    id
}

async fn student(pool: &PgPool, zone: Uuid) -> Uuid {
    sqlx::query_scalar(
        "insert into students (student_code, full_name, zone_id, balance)
         values ('TEST-STUDENT', 'Test Student', $1, 500) returning id",
    )
    .bind(zone)
    .fetch_one(pool)
    .await
    .expect("student")
}

// Recharges, fees and call charges are covered by original_rules.rs.

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_new_student_starts_with_no_tokens(pool: PgPool) {
    let id = student(&pool, campus(&pool, "MYP01").await).await;
    let balance: Decimal = sqlx::query_scalar("select balance from students where id = $1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(balance, Decimal::ZERO);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_balance_changed_by_hand_is_logged_as_unexplained_and_can_be_seen(pool: PgPool) {
    let id = student(&pool, campus(&pool, "MYP01").await).await;
    sqlx::query("update students set balance = 7 where id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    let reason: String =
        sqlx::query_scalar("select reason from balance_changes where student_id = $1")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(reason, "unexplained");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_balance_can_never_go_below_zero(pool: PgPool) {
    let id = student(&pool, campus(&pool, "MYP01").await).await;
    let result = sqlx::query("update students set balance = -1 where id = $1")
        .bind(id)
        .execute(&pool)
        .await;
    assert!(result.is_err());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_balance_log_cannot_be_changed_deleted_or_emptied(pool: PgPool) {
    let id = student(&pool, campus(&pool, "MYP01").await).await;
    sqlx::query("update students set balance = 7 where id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    for statement in [
        "update balance_changes set delta = 0",
        "delete from balance_changes",
        "truncate balance_changes",
    ] {
        let error = sqlx::query(statement)
            .execute(&pool)
            .await
            .expect_err(statement);
        assert!(
            error.to_string().contains("can't be changed or deleted"),
            "{statement}: {error}"
        );
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_server_login_has_no_rights_on_app_data_until_it_switches_role(pool: PgPool) {
    for statement in [
        "select 1 from students",
        "truncate balance_changes",
        "truncate balance_checks",
        "delete from card_events",
    ] {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("set local role hb_app")
            .execute(&mut *tx)
            .await
            .expect("hb_app role");
        let error = sqlx::query(statement)
            .execute(&mut *tx)
            .await
            .expect_err(statement);
        assert!(
            error.to_string().contains("permission denied"),
            "{statement}: {error}"
        );
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_apps_cannot_read_passwords_or_sessions(pool: PgPool) {
    for role in ["set local role anon", "set local role authenticated"] {
        for statement in [
            "select 1 from public.users",
            "select 1 from auth.users",
            "select 1 from refresh_sessions",
            "select 1 from push_outbox",
        ] {
            let mut tx = pool.begin().await.unwrap();
            sqlx::query(role).execute(&mut *tx).await.unwrap();
            let error = sqlx::query(statement)
                .execute(&mut *tx)
                .await
                .expect_err(statement);
            assert!(
                error.to_string().contains("permission denied"),
                "{role} {statement}: {error}"
            );
        }
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_campus_code_is_never_given_to_a_second_campus(pool: PgPool) {
    let first = campus(&pool, "MYP01").await;
    sqlx::query("update staff set deleted_at = now(), login_id = null where id = $1")
        .bind(first)
        .execute(&pool)
        .await
        .unwrap();

    let second = Uuid::new_v4();
    sqlx::query("insert into users (id, kind) values ($1, 'zone')")
        .bind(second)
        .execute(&pool)
        .await
        .unwrap();
    let error = sqlx::query(
        "insert into staff (id, full_name, role, login_id) values ($1, 'B', 'operator', 'MYP01')",
    )
    .bind(second)
    .execute(&pool)
    .await
    .expect_err("reused campus code");

    assert!(
        error
            .to_string()
            .contains("was already used by another campus"),
        "{error}"
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn ringing_a_parent_queues_a_push_and_a_call_me_pings_the_kiosk(pool: PgPool) {
    let zone = campus(&pool, "MYP01").await;
    let child = student(&pool, zone).await;
    let kiosk: Uuid = sqlx::query_scalar("insert into kiosks (name) values ('K1') returning id")
        .fetch_one(&pool)
        .await
        .unwrap();
    let session: Uuid = sqlx::query_scalar(
        "insert into kiosk_sessions (kiosk_id, student_id) values ($1, $2) returning id",
    )
    .bind(kiosk)
    .bind(child)
    .fetch_one(&pool)
    .await
    .unwrap();

    let call: Uuid = sqlx::query_scalar(
        "insert into calls (student_id, kiosk_id, call_type, livekit_room)
         values ($1, $2, 'video', 'hb-test') returning id",
    )
    .bind(child)
    .bind(kiosk)
    .fetch_one(&pool)
    .await
    .unwrap();
    let participant: Uuid = sqlx::query_scalar(
        "insert into call_participants (call_id, contact_slot, phone)
         values ($1, 1, '+910000000001') returning id",
    )
    .bind(call)
    .fetch_one(&pool)
    .await
    .unwrap();

    let queued: Vec<(String, String)> =
        sqlx::query_as("select kind, ref_id from push_outbox order by id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        queued,
        [("incoming_call".to_owned(), participant.to_string())]
    );

    let mut listener = PgListener::connect_with(&pool).await.unwrap();
    listener.listen("kiosk_events").await.unwrap();
    sqlx::query(
        "insert into notifications (recipient, kind, student_id) values ('student', 'call_me', $1)",
    )
    .bind(child)
    .execute(&pool)
    .await
    .unwrap();
    let event = tokio::time::timeout(std::time::Duration::from_secs(5), listener.recv())
        .await
        .expect("a kiosk event within 5 s")
        .unwrap();
    assert_eq!(
        event.payload(),
        format!(r#"{{"type" : "notice", "session_id" : "{session}"}}"#)
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_default_prices_and_recharge_limits_are_there(pool: PgPool) {
    let rates: (Decimal, Decimal, bool) =
        sqlx::query_as("select video_rate, audio_rate, calls_free from token_settings")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(rates, (Decimal::new(25, 1), Decimal::new(20, 1), false));

    let limits: (i32, i32) = sqlx::query_as("select notify_at, stop_at from recharge_limits")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(limits, (5000, 10000));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn every_table_with_row_security_lets_the_server_in(pool: PgPool) {
    // A new table without this policy would be empty to the server. (A local
    // service_role may bypass row security, which would hide that in tests.)
    const MISSING: &str = "select c.relname::text from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
          and not exists (select 1 from pg_policies p where p.schemaname = 'public'
                           and p.tablename = c.relname and p.policyname = 'server')";
    let missing: Vec<String> = sqlx::query_scalar(MISSING).fetch_all(&pool).await.unwrap();
    assert!(missing.is_empty(), "no server policy on {missing:?}");

    sqlx::raw_sql(
        "create table forgotten (id int); alter table forgotten enable row level security",
    )
    .execute(&pool)
    .await
    .unwrap();
    let missing: Vec<String> = sqlx::query_scalar(MISSING).fetch_all(&pool).await.unwrap();
    assert_eq!(missing, ["forgotten"], "the check does notice one");
}

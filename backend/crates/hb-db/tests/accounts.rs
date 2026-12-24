//! The functions that read the account tables through the `auth` views, run
//! against the schema as the server has it. `original_rules.rs` widens those
//! views for its test data, so it can't show what is missing from them.

use hb_db::{Caller, Context, begin};
use sqlx::PgPool;
use uuid::Uuid;

const KEY: &str = "test-only-zone-pin-key";

async fn account(pool: &PgPool, kind: &'static str, email: &str) -> Uuid {
    sqlx::query_scalar(
        "insert into users (kind, email, password_hash, email_confirmed_at)
         values ($1, $2, 'hash-before', now()) returning id",
    )
    .bind(kind)
    .bind(email)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn super_user(pool: &PgPool) -> Uuid {
    let id = account(pool, "super", "boss@example.test").await;
    sqlx::query("insert into staff (id, full_name, role) values ($1, 'Boss', 'super_user')")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    id
}

/// Runs one statement as a signed-in user and keeps what it did.
async fn run_as(pool: &PgPool, user: Uuid, sql: &'static str, argument: Uuid) {
    let context = Context::new(Caller::User {
        id: user,
        two_step: true,
    })
    .with_zone_pin_key(KEY);
    let mut tx = begin(pool, &context).await.unwrap();
    sqlx::query(sql)
        .bind(argument)
        .execute(&mut *tx)
        .await
        .expect(sql);
    tx.commit().await.unwrap();
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_parent_can_sign_up(pool: PgPool) {
    let student: Uuid = sqlx::query_scalar(
        "insert into students (student_code, full_name) values ('T-1', 'Ravi') returning id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "insert into student_contacts (student_id, slot, contact_name, phone)
         values ($1, 1, 'Mum', '+919876543210')",
    )
    .bind(student)
    .execute(&pool)
    .await
    .unwrap();
    let parent = account(&pool, "parent", "mum@example.test").await;

    run_as(
        &pool,
        parent,
        "select public.register_parent('9876543210', '') where $1 is not null",
        parent,
    )
    .await;

    let (phone, name): (String, String) =
        sqlx::query_as("select phone, full_name from parents where id = $1")
            .bind(parent)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((phone.as_str(), name.as_str()), ("+919876543210", "Mum"));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_super_user_can_add_a_campus_and_change_its_pin(pool: PgPool) {
    let boss = super_user(&pool).await;
    let campus = account(&pool, "zone", "zone-1@zones.homebridge.invalid").await;

    run_as(
        &pool,
        boss,
        "select public.super_create_zone($1, 'MYP01', 'Mysuru', '111111')",
        campus,
    )
    .await;
    sqlx::query(
        "insert into refresh_sessions (user_id, token_hash, expires_at)
         values ($1, '\\x01', now() + interval '1 day')",
    )
    .bind(campus)
    .execute(&pool)
    .await
    .unwrap();
    run_as(
        &pool,
        boss,
        "select public.super_set_zone_pin($1, '222222')",
        campus,
    )
    .await;

    let password: String = sqlx::query_scalar("select password_hash from users where id = $1")
        .bind(campus)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_ne!(
        password, "hash-before",
        "the old hidden password stops working"
    );
    let sessions: i64 =
        sqlx::query_scalar("select count(*) from refresh_sessions where user_id = $1")
            .bind(campus)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(sessions, 0, "the campus is signed out everywhere");
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn emails_are_found_for_login_and_password_reset(pool: PgPool) {
    super_user(&pool).await;
    let parent = account(&pool, "parent", "mum@example.test").await;
    sqlx::query(
        "insert into parents (id, phone, email) values ($1, '+919876543210', 'mum@example.test')",
    )
    .bind(parent)
    .execute(&pool)
    .await
    .unwrap();

    let mut tx = begin(
        &pool,
        &Context::new(Caller::Anonymous).from_ip(Some("203.0.113.9")),
    )
    .await
    .unwrap();
    let found: (bool, bool) = sqlx::query_as(
        "select public.parent_email_exists('MUM@example.test'), public.staff_email_exists('boss@example.test')",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(found, (true, true));

    let mut tx = begin(&pool, &Context::new(Caller::Server)).await.unwrap();
    let email: String = sqlx::query_scalar("select public.parent_login_email('+919876543210')")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(email, "mum@example.test");
}

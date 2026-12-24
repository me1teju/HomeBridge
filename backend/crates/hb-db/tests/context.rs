//! Calling the database as a particular user, as PostgREST did.

use hb_core::{AppError, GENERIC_ERROR};
use hb_db::{Caller, Context, db_error};
use sqlx::{PgPool, Row};
use uuid::Uuid;

async fn who(
    pool: &PgPool,
    context: &Context<'_>,
) -> (String, Option<Uuid>, Option<String>, Option<String>) {
    let mut tx = hb_db::begin(pool, context).await.expect("begin");
    let row = sqlx::query(
        "select current_user::text, auth.uid(), auth.jwt() ->> 'aal',\n                current_setting('request.headers', true)::json ->> 'cf-connecting-ip'",
    )
    .fetch_one(&mut *tx)
    .await
    .expect("select");
    (row.get(0), row.get(1), row.get(2), row.get(3))
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_request_runs_with_the_callers_role_id_and_network(pool: PgPool) {
    let id = Uuid::new_v4();
    let user = Context::new(Caller::User {
        id,
        two_step: false,
    })
    .from_ip(Some("203.0.113.7"));
    assert_eq!(
        who(&pool, &user).await,
        (
            "authenticated".into(),
            Some(id),
            Some("aal1".into()),
            Some("203.0.113.7".into())
        )
    );
    let super_user = Context::new(Caller::User { id, two_step: true });
    assert_eq!(who(&pool, &super_user).await.2, Some("aal2".into()));
    assert_eq!(
        who(&pool, &Context::new(Caller::Anonymous)).await,
        ("anon".into(), None, None, None)
    );
    assert_eq!(
        who(&pool, &Context::new(Caller::Server)).await.0,
        "service_role"
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn nothing_about_the_caller_stays_on_the_connection(pool: PgPool) {
    let mut connection = pool.acquire().await.unwrap();
    let mut tx = sqlx::Connection::begin(&mut *connection).await.unwrap();
    hb_db::apply(
        &mut tx,
        &Context::new(Caller::User {
            id: Uuid::new_v4(),
            two_step: true,
        }),
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let (role, uid): (String, Option<Uuid>) =
        sqlx::query_as("select current_user::text, auth.uid()")
            .fetch_one(&mut *connection)
            .await
            .unwrap();
    assert_eq!((role.as_str(), uid), ("postgres", None));
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_servers_own_login_can_switch_to_each_role(pool: PgPool) {
    let mut connection = pool.acquire().await.unwrap();
    // Behave like a session logged in as hb_app, not as the test's superuser.
    sqlx::query("set session authorization hb_app")
        .execute(&mut *connection)
        .await
        .unwrap();
    let denied = sqlx::query("select 1 from students")
        .execute(&mut *connection)
        .await;
    assert!(denied.is_err(), "no rights before switching");

    for context in [
        Context::new(Caller::Server),
        Context::new(Caller::User {
            id: Uuid::new_v4(),
            two_step: false,
        }),
        Context::new(Caller::Anonymous),
    ] {
        let mut tx = sqlx::Connection::begin(&mut *connection).await.unwrap();
        hb_db::apply(&mut tx, &context).await.expect("switch role");
        tx.rollback().await.unwrap();
    }
    sqlx::query("reset session authorization")
        .execute(&mut *connection)
        .await
        .unwrap();
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn only_messages_written_for_people_reach_them(pool: PgPool) {
    let written = sqlx::query("do $$ begin raise exception 'Campus not found'; end $$")
        .execute(&pool)
        .await
        .unwrap_err();
    assert!(matches!(db_error(written), AppError::Invalid(m) if m == "Campus not found"));

    let badly_written = sqlx::query("select 'x'::uuid")
        .execute(&pool)
        .await
        .unwrap_err();
    assert!(matches!(db_error(badly_written), AppError::Invalid(m) if m == "Invalid request"));

    for fault in ["select 1/0", "select * from no_such_table"] {
        let error = db_error(sqlx::query(fault).execute(&pool).await.unwrap_err());
        assert_eq!(error.public_message(), GENERIC_ERROR, "{fault}");
    }
}

// Races that must not happen.

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn tries_made_at_the_same_moment_are_all_counted(pool: PgPool) {
    let take = || async {
        let mut tx = hb_db::begin(&pool, &Context::new(Caller::Server))
            .await
            .unwrap();
        let taken: Option<Vec<i64>> = sqlx::query_scalar(
            "select public.throttle_take(array['k'], array[3], array[false], interval '15 minutes')",
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        taken.is_some()
    };
    let allowed = tokio::join!(
        take(),
        take(),
        take(),
        take(),
        take(),
        take(),
        take(),
        take()
    );
    let allowed = [
        allowed.0, allowed.1, allowed.2, allowed.3, allowed.4, allowed.5, allowed.6, allowed.7,
    ];
    assert_eq!(allowed.iter().filter(|a| **a).count(), 3);
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn students_added_at_the_same_moment_get_different_roll_numbers(pool: PgPool) {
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
    let mut adds = tokio::task::JoinSet::new();
    for _ in 0..20 {
        let pool = pool.clone();
        adds.spawn(async move {
            sqlx::query_scalar::<_, String>("select public.next_roll_number($1)")
                .bind(campus)
                .fetch_one(&pool)
                .await
                .unwrap()
        });
    }
    let mut numbers = adds.join_all().await;
    numbers.sort();
    numbers.dedup();
    assert_eq!(numbers.len(), 20);
}

//! The two things done once, from the command line.

use hb_auth::password;
use hb_core::AppError;
use hb_db::{Caller, Context, apply, db_error};
use sqlx::{AssertSqlSafe, PgPool};
use uuid::Uuid;

const MIN_SUPER_PASSWORD: usize = 8;
const MIN_APP_PASSWORD: usize = 12;

/// Applies the migrations and gives the server its database login. Run with a
/// pool that owns the database.
pub async fn prepare_database(owner: &PgPool, app_password: &str) -> Result<(), AppError> {
    if app_password.len() < MIN_APP_PASSWORD {
        return Err(AppError::Invalid(
            "The server's database password must be at least 12 characters".to_owned(),
        ));
    }
    hb_db::MIGRATOR
        .run(owner)
        .await
        .map_err(AppError::internal)?;
    // `alter role` takes no parameters; the database itself quotes the value.
    let statement: String =
        sqlx::query_scalar("select format('alter role hb_app login password %L', $1::text)")
            .bind(app_password)
            .fetch_one(owner)
            .await
            .map_err(db_error)?;
    sqlx::query(AssertSqlSafe(statement))
        .execute(owner)
        .await
        .map_err(db_error)?;
    Ok(())
}

/// The first super user (more are made the same way).
pub async fn create_super_user(
    pool: &PgPool,
    email: &str,
    name: &str,
    given: &str,
) -> Result<(), AppError> {
    if given.chars().count() < MIN_SUPER_PASSWORD {
        return Err(AppError::Invalid(
            "Password must be at least 8 characters".to_owned(),
        ));
    }
    let hash = password::hash(given)?;
    let mut tx = pool.begin().await.map_err(db_error)?;
    let user: Uuid = sqlx::query_scalar(
        "insert into users (kind, email, password_hash, email_confirmed_at)
         values ('super', lower($1), $2, now()) returning id",
    )
    .bind(email.trim())
    .bind(hash)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_error)?;
    apply(&mut tx, &Context::new(Caller::Server)).await?;
    sqlx::query("insert into public.staff (id, full_name, role) values ($1, $2, 'super_user')")
        .bind(user)
        .bind(name.trim())
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)
}

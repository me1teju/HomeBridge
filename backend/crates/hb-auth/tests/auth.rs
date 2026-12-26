//! Passwords, access tokens, sessions, authenticator codes, PIN encryption and
//! email codes. Database tests each get a fresh database.

use hb_auth::{Aal, AuthKeys, Role, Sealer, Verified};
use hb_auth::{mail, otp, password, session, totp};
use hb_core::AppError;
use sqlx::PgPool;
use std::time::Duration;
use uuid::Uuid;

fn keys() -> AuthKeys {
    AuthKeys::new(&[7u8; 32]).expect("32-byte secret")
}

// Passwords

#[test]
fn a_password_is_stored_as_argon2id_and_verifies() {
    let stored = password::hash("correct horse").expect("hash");
    assert!(stored.starts_with("$argon2id$"), "{stored}");
    assert_eq!(password::verify("correct horse", &stored), Verified::Yes);
    assert_eq!(password::verify("wrong horse", &stored), Verified::No);
}

#[test]
fn an_old_supabase_bcrypt_password_verifies_and_asks_to_be_rehashed() {
    // What Supabase Auth stored.
    let stored = bcrypt::hash("correct horse", 4).expect("bcrypt");
    assert_eq!(
        password::verify("correct horse", &stored),
        Verified::YesRehash
    );
    assert_eq!(password::verify("wrong horse", &stored), Verified::No);
}

#[test]
fn an_unreadable_password_hash_never_verifies() {
    for stored in ["", "plain", "$argon2id$broken"] {
        assert_eq!(password::verify("", stored), Verified::No, "{stored:?}");
    }
}

// Access tokens

#[test]
fn an_access_token_carries_who_is_asking() {
    let (user, sid) = (Uuid::new_v4(), Uuid::new_v4());
    let token = keys()
        .issue(user, Role::Parent, Aal::Aal1, sid, Some("phone-1"))
        .expect("issue");
    let claims = keys().verify(&token).expect("verify");
    assert_eq!(
        (claims.sub, claims.role, claims.aal, claims.sid),
        (user, Role::Parent, Aal::Aal1, sid)
    );
    assert_eq!(claims.dev.as_deref(), Some("phone-1"));
    assert_eq!(claims.exp - claims.iat, 15 * 60);
}

#[test]
fn a_token_signed_with_another_key_or_altered_is_refused() {
    let other = AuthKeys::new(&[9u8; 32]).unwrap();
    let token = other
        .issue(Uuid::new_v4(), Role::Super, Aal::Aal2, Uuid::new_v4(), None)
        .unwrap();
    assert!(matches!(
        keys().verify(&token),
        Err(AppError::Unauthorized(_))
    ));
    assert!(matches!(
        keys().verify("nonsense"),
        Err(AppError::Unauthorized(_))
    ));
}

#[test]
fn a_short_signing_secret_is_refused() {
    assert!(AuthKeys::new(&[1u8; 31]).is_err());
}

// Refresh sessions

async fn user(pool: &PgPool, kind: &'static str) -> Uuid {
    sqlx::query_scalar("insert into users (kind) values ($1) returning id")
        .bind(kind)
        .fetch_one(pool)
        .await
        .expect("user")
}

const MONTH: Duration = Duration::from_secs(30 * 24 * 3600);

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_refresh_token_works_once_and_is_replaced(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let first = session::create(&pool, id, Some("phone-1"), Aal::Aal1, MONTH)
        .await
        .unwrap();

    let second = session::rotate(&pool, &first.token, MONTH)
        .await
        .expect("rotate");

    assert_eq!(
        (second.user_id, second.device_id.as_deref()),
        (id, Some("phone-1"))
    );
    assert_ne!(second.token, first.token);
    assert!(!session::is_live(&pool, first.id).await.unwrap());
    assert!(session::is_live(&pool, second.id).await.unwrap());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn reusing_an_old_refresh_token_ends_that_sign_in(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let first = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    let second = session::rotate(&pool, &first.token, MONTH).await.unwrap();
    let third = session::rotate(&pool, &second.token, MONTH).await.unwrap();

    // Two exchanges old: only a copied token would turn up now.
    let reused = session::rotate(&pool, &first.token, MONTH).await;

    assert!(matches!(reused, Err(AppError::Unauthorized(_))));
    assert!(!session::is_live(&pool, third.id).await.unwrap());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_reply_lost_hours_ago_can_still_be_asked_for_again(pool: PgPool) {
    let id = user(&pool, "kiosk").await;
    let first = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    session::rotate(&pool, &first.token, MONTH).await.unwrap();
    sqlx::query(
        "update refresh_sessions set revoked_at = now() - interval '6 hours' where id = $1",
    )
    .bind(first.id)
    .execute(&pool)
    .await
    .unwrap();

    // The replacement was never used, so this is the same phone trying again.
    let again = session::rotate(&pool, &first.token, MONTH)
        .await
        .expect("retry");

    assert!(session::is_live(&pool, again.id).await.unwrap());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_retry_within_ten_seconds_is_not_taken_for_theft(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let first = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    let lost = session::rotate(&pool, &first.token, MONTH).await.unwrap();

    // The reply never arrived, so the phone tries its old token again.
    let again = session::rotate(&pool, &first.token, MONTH)
        .await
        .expect("retry");

    assert!(session::is_live(&pool, again.id).await.unwrap());
    assert!(
        !session::is_live(&pool, lost.id).await.unwrap(),
        "only one stays live"
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_logged_out_session_cannot_be_refreshed_even_at_once(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let first = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    let second = session::rotate(&pool, &first.token, MONTH).await.unwrap();

    session::revoke(&pool, second.id).await.unwrap();

    for token in [&second.token, &first.token] {
        let result = session::rotate(&pool, token, MONTH).await;
        assert!(matches!(result, Err(AppError::Unauthorized(_))));
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn two_refreshes_at_the_same_moment_do_not_sign_the_user_out(pool: PgPool) {
    for _ in 0..10 {
        let id = user(&pool, "parent").await;
        let first = session::create(&pool, id, None, Aal::Aal1, MONTH)
            .await
            .unwrap();

        let (a, b) = tokio::join!(
            session::rotate(&pool, &first.token, MONTH),
            session::rotate(&pool, &first.token, MONTH)
        );

        assert!(a.is_ok() && b.is_ok(), "both requests are answered");
        let live: i64 = sqlx::query_scalar(
            "select count(*) from refresh_sessions where user_id = $1 and revoked_at is null",
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(live, 1);
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn an_old_or_logged_out_phone_cannot_sign_out_the_others(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let old = session::create(&pool, id, Some("old"), Aal::Aal1, MONTH)
        .await
        .unwrap();
    let new = session::create(&pool, id, Some("new"), Aal::Aal1, MONTH)
        .await
        .unwrap();
    session::revoke_others(&pool, id, new.id).await.unwrap();

    // The old phone wakes up and tries to refresh.
    assert!(session::rotate(&pool, &old.token, MONTH).await.is_err());

    assert!(session::is_live(&pool, new.id).await.unwrap());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_stolen_old_token_ends_only_its_own_sign_in(pool: PgPool) {
    // A campus login shared by two phones.
    let id = user(&pool, "zone").await;
    let one = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    let two = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    let middle = session::rotate(&pool, &one.token, MONTH).await.unwrap();
    let next = session::rotate(&pool, &middle.token, MONTH).await.unwrap();

    assert!(session::rotate(&pool, &one.token, MONTH).await.is_err());

    assert!(!session::is_live(&pool, next.id).await.unwrap());
    assert!(session::is_live(&pool, two.id).await.unwrap());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn logging_out_with_an_older_session_id_still_ends_the_sign_in(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let first = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    let second = session::rotate(&pool, &first.token, MONTH).await.unwrap();

    // An access token issued before the refresh still names the first one.
    session::revoke(&pool, first.id).await.unwrap();

    assert!(!session::is_live(&pool, second.id).await.unwrap());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn an_expired_or_unknown_refresh_token_is_refused(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let expired = session::create(&pool, id, None, Aal::Aal1, Duration::ZERO)
        .await
        .unwrap();
    for token in [expired.token.as_str(), "never-issued"] {
        let result = session::rotate(&pool, token, MONTH).await;
        assert!(matches!(result, Err(AppError::Unauthorized(_))), "{token}");
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn the_database_never_holds_the_refresh_token_itself(pool: PgPool) {
    let id = user(&pool, "kiosk").await;
    let issued = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    let stored: Vec<u8> =
        sqlx::query_scalar("select token_hash from refresh_sessions where id = $1")
            .bind(issued.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stored.len(), 32);
    assert_ne!(stored, issued.token.as_bytes());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_sign_in_survives_a_refresh_and_ends_with_logout(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let first = session::create(&pool, id, None, Aal::Aal1, MONTH)
        .await
        .unwrap();
    let second = session::rotate(&pool, &first.token, MONTH).await.unwrap();
    // An access token from before the refresh still names the first session.
    assert!(session::is_signed_in(&pool, first.id).await.unwrap());

    session::revoke_all(&pool, id).await.unwrap();

    for id in [first.id, second.id] {
        assert!(!session::is_signed_in(&pool, id).await.unwrap());
    }
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn one_device_at_a_time_ends_the_other_sessions(pool: PgPool) {
    let id = user(&pool, "parent").await;
    let old = session::create(&pool, id, Some("old"), Aal::Aal1, MONTH)
        .await
        .unwrap();
    let new = session::create(&pool, id, Some("new"), Aal::Aal1, MONTH)
        .await
        .unwrap();

    session::revoke_others(&pool, id, new.id).await.unwrap();

    assert!(!session::is_live(&pool, old.id).await.unwrap());
    assert!(session::is_live(&pool, new.id).await.unwrap());
}

// Encrypting campus PINs and authenticator secrets

#[test]
fn a_sealed_secret_opens_again_and_looks_different_each_time() {
    let sealer = Sealer::new(&[3u8; 32]).unwrap();
    let (a, b) = (
        sealer.seal(b"123456").unwrap(),
        sealer.seal(b"123456").unwrap(),
    );
    assert_ne!(a, b);
    assert_eq!(sealer.open(&a).unwrap(), b"123456");
}

#[test]
fn a_tampered_secret_or_wrong_key_does_not_open() {
    let sealer = Sealer::new(&[3u8; 32]).unwrap();
    let mut sealed = sealer.seal(b"123456").unwrap();
    assert!(Sealer::new(&[4u8; 32]).unwrap().open(&sealed).is_err());
    *sealed.last_mut().unwrap() ^= 1;
    assert!(sealer.open(&sealed).is_err());
    assert!(sealer.open(b"short").is_err());
}

// Authenticator codes for super users (RFC 6238 test secret).

#[test]
fn an_authenticator_code_is_accepted_only_around_its_time() {
    let secret = b"12345678901234567890";
    // RFC 6238, SHA-1: at T=59 the 8-digit code is 94287082, so 6 digits are 287082.
    assert!(totp::check(secret, "287082", 59).is_some());
    assert!(totp::check(secret, "287083", 59).is_none());
    assert!(totp::check(secret, "287082", 59 + 120).is_none());
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn an_authenticator_code_works_only_once(pool: PgPool) {
    let secret = b"12345678901234567890";
    let id = user(&pool, "super").await;
    sqlx::query("insert into mfa_factors (user_id, secret_encrypted) values ($1, '\\x00')")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    let use_code = |code: &'static str, at| totp::use_code(&pool, id, secret, code, at);

    assert!(use_code("287082", 59).await.unwrap());
    // Seen over someone's shoulder and typed again, even a little later.
    assert!(!use_code("287082", 59).await.unwrap());
    assert!(!use_code("287082", 75).await.unwrap());
    // RFC 6238: at T=1111111109 the code ends 081804.
    assert!(use_code("081804", 1_111_111_109).await.unwrap());
}

#[test]
fn the_authenticator_link_names_hello_bheta_and_the_account() {
    let url = totp::otpauth_url(&totp::new_secret(), "super@example.test").expect("url");
    assert!(
        url.starts_with("otpauth://totp/Hello%20Bheta:super%40example.test?secret="),
        "{url}"
    );
}

// Email codes

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn an_email_code_works_once_for_its_own_purpose(pool: PgPool) {
    let codes = otp::Codes::new(&[5u8; 32]);
    let code = codes
        .issue(&pool, "Mum@Example.test", otp::Purpose::Signup)
        .await
        .unwrap();
    assert_eq!(code.len(), 6);
    assert!(code.bytes().all(|b| b.is_ascii_digit()));

    let check = |purpose| codes.verify(&pool, "mum@example.test", purpose, &code);
    assert!(!check(otp::Purpose::Reset).await.unwrap());
    assert!(check(otp::Purpose::Signup).await.unwrap());
    assert!(
        !check(otp::Purpose::Signup).await.unwrap(),
        "a code works once"
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn an_email_code_dies_after_five_wrong_tries(pool: PgPool) {
    let codes = otp::Codes::new(&[5u8; 32]);
    let code = codes
        .issue(&pool, "a@example.test", otp::Purpose::Reset)
        .await
        .unwrap();
    let wrong = if code == "000000" { "111111" } else { "000000" };
    for _ in 0..5 {
        assert!(
            !codes
                .verify(&pool, "a@example.test", otp::Purpose::Reset, wrong)
                .await
                .unwrap()
        );
    }
    assert!(
        !codes
            .verify(&pool, "a@example.test", otp::Purpose::Reset, &code)
            .await
            .unwrap()
    );
}

#[sqlx::test(migrator = "hb_db::MIGRATOR")]
async fn a_new_or_expired_email_code_replaces_the_old_one(pool: PgPool) {
    let codes = otp::Codes::new(&[5u8; 32]);
    let old = codes
        .issue(&pool, "a@example.test", otp::Purpose::Reset)
        .await
        .unwrap();
    let new = codes
        .issue(&pool, "a@example.test", otp::Purpose::Reset)
        .await
        .unwrap();
    if old != new {
        assert!(
            !codes
                .verify(&pool, "a@example.test", otp::Purpose::Reset, &old)
                .await
                .unwrap()
        );
    }
    sqlx::query("update otp_codes set expires_at = now() - interval '1 second'")
        .execute(&pool)
        .await
        .unwrap();
    assert!(
        !codes
            .verify(&pool, "a@example.test", otp::Purpose::Reset, &new)
            .await
            .unwrap()
    );
}

#[test]
fn the_code_email_comes_from_hello_bheta_and_carries_the_code() {
    let message = mail::code_email(
        "Hello Bheta <support@hellobheta.com>",
        "mum@example.test",
        otp::Purpose::Signup,
        "482913",
    )
    .expect("message");
    let text = String::from_utf8(message.formatted()).unwrap();
    assert!(text.contains("support@hellobheta.com"), "{text}");
    assert!(text.contains("482913"), "{text}");
    assert!(text.contains("Hello Bheta"), "{text}");
}

//! Every rule test of the Supabase system (`scripts/tests/*.sql`), run against
//! the new database, unchanged except as `without_removed_plumbing` and `AS_ON_SUPABASE` say. Each
//! file raises "TEST RESULT: ..." so that it rolls back.

use sqlx::{AssertSqlSafe, PgPool, raw_sql};

const STUBS: &str = include_str!("../../../../scripts/migrate-from-supabase/test-stubs-new-db.sql");
const SEED: &str = include_str!("../../../../scripts/migrate-from-supabase/reference-seed.sql");
/// These tests were written for Supabase, where a super user who had not set up
/// an authenticator yet still worked. The new server requires one (migration
/// 0004, tested in hb-api), so it is switched back here.
const AS_ON_SUPABASE: &str =
    "create or replace function public.super_mfa_required() returns boolean
    language sql immutable set search_path = '' as $$ select false $$";

/// Takes out the checks of the shared secret the database sent to Edge
/// Functions. The database calls nothing now, so the secret is gone.
fn without_removed_plumbing(name: &str, script: &str) -> String {
    if name != "security-audit" {
        return script.to_owned();
    }
    let callers =
        "    'select public.internal_fn_secret()',\n    'select public.internal_fn_headers()',\n";
    let start = script
        .find("  -- ---- 6. Shared secret")
        .expect("section 6");
    let end = script.find("  -- Short summary").expect("summary");
    assert!(script.contains(callers), "the two calls to remove");
    [&script[..start], &script[end..]]
        .concat()
        .replace(callers, "")
}

/// The number before `word`, as in "24 PASS" or "0 failed".
fn count_before(text: &str, word: &str) -> Option<u32> {
    let mut words = text.split_whitespace().peekable();
    while let Some(current) = words.next() {
        if words
            .peek()
            .is_some_and(|next| next.trim_end_matches([',', '.']) == word)
        {
            return current.parse().ok();
        }
    }
    None
}

async fn run(pool: PgPool, name: &str, script: &str) {
    raw_sql(STUBS).execute(&pool).await.expect("test stubs");
    raw_sql(SEED).execute(&pool).await.expect("seed rows");
    raw_sql(AS_ON_SUPABASE)
        .execute(&pool)
        .await
        .expect("setting");

    let mut connection = pool.acquire().await.expect("connection");
    // The server passes its PIN key on each transaction; the tests need one too.
    raw_sql("set app.zone_pin_key = 'test-only-zone-pin-key'")
        .execute(&mut *connection)
        .await
        .expect("pin key");
    // The script is a file from this repository, not anything a user typed.
    let error = raw_sql(AssertSqlSafe(without_removed_plumbing(name, script)))
        .execute(&mut *connection)
        .await
        .expect_err("a test script ends by raising its results");
    let message = error
        .as_database_error()
        .map_or_else(|| error.to_string(), |db| db.message().to_owned());
    let Some((_, results)) = message.split_once("TEST RESULT:") else {
        panic!("stopped before reporting: {message}");
    };
    let failed: Vec<&str> = results
        .lines()
        .filter(|line| line.trim_start().starts_with("FAIL"))
        .collect();
    assert!(failed.is_empty(), "{}", failed.join("\n"));
    // A list of PASS lines, or a count such as "24 PASS, 0 FAIL". A test that
    // skipped itself has neither, and fails here.
    let summary = results.lines().next().unwrap_or_default();
    let counted = count_before(summary, "PASS").or_else(|| count_before(summary, "passed"));
    let listed = results
        .lines()
        .any(|line| line.trim_start().starts_with("PASS"));
    assert!(
        listed || counted.is_some_and(|n| n > 0),
        "no checks ran: {results}"
    );
    for word in ["FAIL", "failed"] {
        assert_eq!(count_before(summary, word).unwrap_or(0), 0, "{summary}");
    }
}

macro_rules! rules {
    ($($name:ident => $file:literal),+ $(,)?) => {$(
        #[sqlx::test(migrator = "hb_db::MIGRATOR")]
        async fn $name(pool: PgPool) {
            let script = include_str!(concat!("../../../../scripts/tests/", $file, ".sql"));
            run(pool, $file, script).await;
        }
    )+};
}

rules! {
    balance_audit => "balance-audit",
    billing => "billing",
    call_join_rules => "call-join-rules",
    call_pass => "call-pass",
    call_prices => "call-prices",
    campus_codes => "campus-codes",
    conference_billing => "conference-billing",
    conference_limit => "conference-limit",
    conference_reinvite => "conference-reinvite",
    contact_fee => "contact-fee",
    global_lockout => "global-lockout",
    insights_kind_split => "insights-kind-split",
    insights => "insights",
    ios_voip => "ios-voip",
    kiosk_card_login => "kiosk-card-login",
    kiosk_history => "kiosk-history",
    kiosk_recharges => "kiosk-recharges",
    leave_grace => "leave-grace",
    no_direct_balance_writes => "no-direct-balance-writes",
    parent_busy => "parent-busy",
    parent_login_limit => "parent-login-limit",
    parent_no_balance => "parent-no-balance",
    parent_on_other_call => "parent-on-other-call",
    parent_signup_contact => "parent-signup-contact",
    push_token_one_parent => "push-token-one-parent",
    recharge_limits => "recharge-limits",
    ring_limit => "ring-limit",
    roll_number_cards => "roll-number-cards",
    roll_numbers => "roll-numbers",
    security_audit_2 => "security-audit-2",
    security_audit => "security-audit",
    spend_per_student => "spend-per-student",
    staff_read => "staff-read",
    stale_join => "stale-join",
    super_push => "super-push",
    test_call => "test-call",
    zone_pin_password => "zone-pin-password",
    zones => "zones",
    zone_students => "zone-students",
}

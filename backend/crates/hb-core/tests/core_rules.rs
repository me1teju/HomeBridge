//! The pure rules, ported from the Supabase SQL. Each section names its source.

use chrono::{DateTime, NaiveDate, Utc};
use hb_core::campus::{clean_campus_id, format_roll_number, is_campus_code};
use hb_core::input::{is_card_uid, normalize_card_uid, normalize_phone, sanitize_search};
use hb_core::time::{academic_year_digits, india_date, india_day_bounds};
use hb_core::tokens::{can_pay, check_call_price};
use hb_core::{AppError, GENERIC_ERROR};
use rust_decimal::Decimal;

fn utc(s: &str) -> DateTime<Utc> {
    s.parse().expect("test timestamp")
}

fn tenths(n: i64) -> Decimal {
    Decimal::new(n, 1)
}

// academic_year_digits(): the year runs 1 May to 30 April, India time.

#[test]
fn academic_year_changes_at_midnight_india_time_on_1_may() {
    // 30 April 2027, 23:59:59 in India.
    assert_eq!(academic_year_digits(utc("2027-04-30T18:29:59Z")), "26");
    // 1 May 2027, 00:00:00 in India, still 30 April in UTC.
    assert_eq!(academic_year_digits(utc("2027-04-30T18:30:00Z")), "27");
}

#[test]
fn january_belongs_to_the_year_that_began_last_may() {
    assert_eq!(academic_year_digits(utc("2027-01-15T06:00:00Z")), "26");
}

// india_today(): daily recharge limits follow the India calendar day.

#[test]
fn the_india_date_rolls_over_at_1830_utc() {
    let d = |day| NaiveDate::from_ymd_opt(2026, 12, day).unwrap();
    assert_eq!(india_date(utc("2026-12-25T18:29:59Z")), d(25));
    assert_eq!(india_date(utc("2026-12-25T18:30:00Z")), d(26));
}

#[test]
fn an_india_day_runs_from_one_india_midnight_to_the_next() {
    let day = NaiveDate::from_ymd_opt(2026, 12, 25).unwrap();
    let (start, end) = india_day_bounds(day);
    assert_eq!(start, utc("2026-12-24T18:30:00Z"));
    assert_eq!(end, utc("2026-12-25T18:30:00Z"));
}

// is_campus_code(): ^[A-Z]{3}(0[1-9]|[1-9][0-9])$

#[test]
fn campus_codes_are_three_capitals_and_01_to_99() {
    for good in ["MYP01", "ABC10", "ZZZ99"] {
        assert!(is_campus_code(good), "{good} should be accepted");
    }
    for bad in [
        "", "MYP00", "MYP1", "MYP100", "myp01", "MY001", "MYPA1", " MYP01", "MYP01\n", "MYP0१",
    ] {
        assert!(!is_campus_code(bad), "{bad:?} should be refused");
    }
}

// clean_zone_id(): what a typed Campus ID becomes before it is looked up.

#[test]
fn a_typed_campus_id_is_trimmed_capitalised_and_hyphenated() {
    assert_eq!(clean_campus_id("  myp01 "), "MYP01");
    assert_eq!(clean_campus_id("zone   01"), "ZONE-01");
}

// next_roll_number(): campus code + academic year + 4-digit counter.

#[test]
fn a_roll_number_is_campus_year_and_counter() {
    let issued = utc("2026-12-25T06:00:00Z");
    assert_eq!(
        format_roll_number("MYP01", issued, 1).as_deref(),
        Some("MYP01260001")
    );
    assert_eq!(
        format_roll_number("MYP01", issued, 9999).as_deref(),
        Some("MYP01269999")
    );
}

#[test]
fn no_roll_number_outside_the_counter_range_or_for_a_bad_campus() {
    let issued = utc("2026-12-25T06:00:00Z");
    assert_eq!(format_roll_number("MYP01", issued, 0), None);
    assert_eq!(format_roll_number("MYP01", issued, 10_000), None);
    assert_eq!(format_roll_number("ZONE-01", issued, 1), None);
}

// The apps clean search text to [A-Za-z0-9 -] before it reaches the database.

#[test]
fn search_text_keeps_only_letters_digits_spaces_and_hyphens() {
    assert_eq!(sanitize_search("  Ravi Kumar-2 "), "Ravi Kumar-2");
    assert_eq!(sanitize_search("a%b_c,d(e)f.g*h'i\\j"), "abcdefghij");
    assert_eq!(sanitize_search("! *"), "");
}

// normalize_phone()

#[test]
fn indian_phone_numbers_are_stored_with_plus_91() {
    for typed in [
        "9876543210",
        "09876543210",
        "919876543210",
        "+91 98765 43210",
    ] {
        assert_eq!(normalize_phone(typed), "+919876543210", "typed {typed:?}");
    }
    // Ten digits starting 91 are a number, not a country code.
    assert_eq!(normalize_phone("9112345678"), "+919112345678");
}

#[test]
fn an_unrecognised_phone_number_is_left_as_typed() {
    assert_eq!(normalize_phone("12345"), "12345");
    assert_eq!(normalize_phone(""), "");
}

// normalize_card_uid() and the student_cards.card_uid check.

#[test]
fn card_numbers_lose_spaces_and_colons_and_become_capitals() {
    assert_eq!(normalize_card_uid("f1:92:98 21"), "F1929821");
}

#[test]
fn a_card_number_is_8_or_14_hex_characters() {
    assert!(is_card_uid("F1929821"));
    assert!(is_card_uid("04A1B2C3D4E5F6"));
    for bad in ["F192982", "F19298210", "G1929821", "f1929821", ""] {
        assert!(!is_card_uid(bad), "{bad:?} should be refused");
    }
}

// Tokens are exact decimals: numeric(10,1).

#[test]
fn a_balance_pays_a_minute_only_if_it_covers_the_whole_price() {
    assert!(can_pay(tenths(25), tenths(25)));
    assert!(!can_pay(tenths(24), tenths(25)));
}

#[test]
fn a_free_call_needs_no_balance() {
    assert!(can_pay(tenths(0), tenths(0)));
}

// super_set_call_prices()

#[test]
fn call_prices_from_0_to_100_with_one_decimal_are_accepted() {
    for ok in [tenths(0), tenths(25), tenths(1000), Decimal::new(250, 2)] {
        assert!(check_call_price(ok).is_ok(), "{ok} should be accepted");
    }
}

#[test]
fn a_call_price_out_of_range_is_refused_in_plain_english() {
    for bad in [tenths(-1), tenths(1001)] {
        assert_eq!(
            check_call_price(bad).unwrap_err().public_message(),
            "A price must be between 0 and 100 tokens a minute"
        );
    }
}

#[test]
fn a_call_price_with_two_decimals_is_refused() {
    assert_eq!(
        check_call_price(Decimal::new(255, 2))
            .unwrap_err()
            .public_message(),
        "Prices can have at most one decimal (like 2.5)"
    );
}

// Error envelope: internal details never reach an app.

#[test]
fn an_internal_error_shows_only_the_generic_message() {
    let err = AppError::internal(std::io::Error::other("password=hunter2 at 10.0.0.5"));
    assert_eq!(err.public_message(), GENERIC_ERROR);
    assert_eq!(err.to_string(), GENERIC_ERROR);
    assert_eq!(GENERIC_ERROR, "Something went wrong. Please try again.");
}

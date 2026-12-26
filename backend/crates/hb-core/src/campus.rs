//! Campus IDs and roll numbers. (The database calls a campus a "zone".)

use chrono::{DateTime, Utc};

use crate::time::academic_year_digits;

/// The counter has four digits.
const MAX_ROLL_COUNTER: u32 = 9999;

/// Three capital letters then 01 to 99, like `MYP01` (SQL `is_campus_code`).
pub fn is_campus_code(code: &str) -> bool {
    matches!(
        code.as_bytes(),
        [a, b, c, tens, units]
            if a.is_ascii_uppercase()
                && b.is_ascii_uppercase()
                && c.is_ascii_uppercase()
                && tens.is_ascii_digit()
                && units.is_ascii_digit()
                && (*tens, *units) != (b'0', b'0')
    )
}

/// A typed Campus ID as it is stored: trimmed, capitals, spaces as hyphens
/// (SQL `clean_zone_id`).
pub fn clean_campus_id(typed: &str) -> String {
    typed
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .to_uppercase()
}

/// `MYP01260001`: campus code, academic year, counter. `None` if the campus
/// code is not valid or the counter is outside 1 to 9999.
pub fn format_roll_number(code: &str, issued: DateTime<Utc>, number: u32) -> Option<String> {
    if !is_campus_code(code) || !(1..=MAX_ROLL_COUNTER).contains(&number) {
        return None;
    }
    Some(format!("{code}{}{number:04}", academic_year_digits(issued)))
}

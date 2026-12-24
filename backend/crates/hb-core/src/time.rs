//! India time. Academic years and daily limits follow the India calendar.

use chrono::{DateTime, Datelike, Days, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Asia::Kolkata;

/// The date in India at this moment (SQL `india_today`).
pub fn india_date(at: DateTime<Utc>) -> NaiveDate {
    at.with_timezone(&Kolkata).date_naive()
}

/// The first moment of an India day and the first moment of the next one.
pub fn india_day_bounds(day: NaiveDate) -> (DateTime<Utc>, DateTime<Utc>) {
    let midnight = |date: NaiveDate| {
        Kolkata
            .from_local_datetime(&date.and_time(NaiveTime::MIN))
            .single()
            .expect("India has no daylight saving, so every midnight happens once")
            .with_timezone(&Utc)
    };
    let next = day
        .checked_add_days(Days::new(1))
        .expect("a calendar date has a next day");
    (midnight(day), midnight(next))
}

/// Two digits of the academic year, which runs 1 May to 30 April, India time
/// (SQL `academic_year_digits`).
pub fn academic_year_digits(at: DateTime<Utc>) -> String {
    let date = india_date(at);
    let start_year = if date.month() >= 5 {
        date.year()
    } else {
        date.year() - 1
    };
    format!("{:02}", start_year.rem_euclid(100))
}

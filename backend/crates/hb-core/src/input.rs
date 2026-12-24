//! Cleaning what people type and what card readers send.

/// Search text limited to letters, digits, spaces and hyphens, as the apps do.
pub fn sanitize_search(typed: &str) -> String {
    let kept: String = typed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-'))
        .collect();
    kept.trim().to_owned()
}

/// An Indian mobile number as `+91XXXXXXXXXX`; anything else is returned as
/// typed (SQL `normalize_phone`).
pub fn normalize_phone(typed: &str) -> String {
    let digits: String = typed.chars().filter(char::is_ascii_digit).collect();
    match digits.len() {
        10 => format!("+91{digits}"),
        11 if digits.starts_with('0') => format!("+91{}", &digits[1..]),
        12 if digits.starts_with("91") => format!("+{digits}"),
        _ => typed.to_owned(),
    }
}

/// Card number without spaces or colons, in capitals (SQL `normalize_card_uid`).
pub fn normalize_card_uid(typed: &str) -> String {
    typed
        .chars()
        .filter(|c| !c.is_whitespace() && *c != ':')
        .collect::<String>()
        .to_ascii_uppercase()
}

/// A 4-byte or 7-byte card number: 8 or 14 capital hex characters.
pub fn is_card_uid(uid: &str) -> bool {
    matches!(uid.len(), 8 | 14) && uid.bytes().all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F'))
}

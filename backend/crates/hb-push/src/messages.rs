//! What each push looks like. The installed apps read these exact fields, and
//! parents are never told anything about tokens.

use rust_decimal::Decimal;
use serde_json::{Value, json};

/// A campus at its daily recharge limit (sent to super users).
pub struct LimitAlert {
    pub id: String,
    /// `true`: recharges were refused; `false`: only past the alert level.
    pub stopped: bool,
    pub campus_code: String,
    pub campus_name: String,
    pub limit: Decimal,
    pub total_today: Decimal,
}

fn call_data(call_id: &str, call_type: &str, student_name: &str) -> Value {
    json!({
        "type": "incoming_call",
        "call_id": call_id,
        "call_type": call_type,
        "student_name": student_name,
    })
}

/// High priority so it wakes a closed app; dropped after 60 s.
pub fn incoming_call(token: &str, call_id: &str, call_type: &str, student_name: &str) -> Value {
    json!({
        "token": token,
        "data": call_data(call_id, call_type, student_name),
        "android": {"priority": "HIGH", "ttl": "60s"},
    })
}

/// The same ring for an iPhone, sent through Apple's VoIP push.
pub fn voip(call_id: &str, call_type: &str, student_name: &str) -> Value {
    let mut data = call_data(call_id, call_type, student_name);
    data["aps"] = json!({});
    data
}

/// Stop ringing. An iPhone also needs a silent wake-up to close its call screen.
pub fn call_update(token: &str, call_id: &str, status: &str, iphone: bool) -> Value {
    let mut message = json!({
        "token": token,
        "data": {"type": "call_update", "call_id": call_id, "status": status},
        "android": {"priority": "HIGH", "ttl": "60s"},
    });
    if iphone {
        message["apns"] = json!({
            "headers": {"apns-priority": "5", "apns-push-type": "background"},
            "payload": {"aps": {"content-available": 1}},
        });
    }
    message
}

pub fn missed_call(token: &str, student_name: &str) -> Value {
    json!({
        "token": token,
        "notification": {
            "title": format!("Missed call from {student_name}"),
            "body": format!("{student_name} tried to call you from the college kiosk."),
        },
        "data": {"type": "missed_call"},
        "android": {"priority": "HIGH"},
    })
}

pub fn limit_alert(token: &str, alert: &LimitAlert) -> Value {
    let LimitAlert {
        campus_code: code,
        campus_name: name,
        ..
    } = alert;
    let limit = indian(alert.limit);
    let (title, body) = if alert.stopped {
        (
            format!("Recharges paused: {code}"),
            format!(
                "{code} · {name} tried to recharge above today's limit of {limit} tokens. \
                 Open the app to allow more or keep it paused."
            ),
        )
    } else {
        (
            format!("Recharge alert: {code}"),
            format!(
                "{code} · {name} has recharged {} tokens today (alert at {limit}).",
                indian(alert.total_today)
            ),
        )
    };
    json!({
        "token": token,
        "notification": {"title": title, "body": body},
        "data": {"type": "limit_alert", "alert_id": alert.id},
        "android": {"priority": "HIGH"},
    })
}

/// Indian digit grouping: `1,50,000`.
pub fn indian(number: Decimal) -> String {
    let text = number.normalize().to_string();
    let (sign, text) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text.as_str()),
    };
    let (whole, fraction) = match text.split_once('.') {
        Some((whole, fraction)) => (whole, format!(".{fraction}")),
        None => (text, String::new()),
    };
    let mut grouped = whole.to_owned();
    if whole.len() > 3 {
        let (mut head, last_three) = whole.split_at(whole.len() - 3);
        grouped = last_three.to_owned();
        while !head.is_empty() {
            let (rest, pair) = head.split_at(head.len().saturating_sub(2));
            grouped = format!("{pair},{grouped}");
            head = rest;
        }
    }
    format!("{sign}{grouped}{fraction}")
}

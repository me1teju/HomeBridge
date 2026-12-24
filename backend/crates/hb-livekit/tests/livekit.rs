//! Join passes, webhook checks and room control, against a stand-in server.

use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hb_core::AppError;
use hb_livekit::{LiveKit, RoomEvent, Who};
use livekit_api::access_token::{AccessToken, TokenVerifier};
use sha2::{Digest, Sha256};

const KEY: &str = "test-key";
const SECRET: &str = "test-secret-that-is-long-enough-for-hs256";

fn livekit(url: &str) -> LiveKit {
    LiveKit::new(url, KEY, SECRET)
}

fn claims(token: &str) -> livekit_api::access_token::Claims {
    TokenVerifier::with_api_key(KEY, SECRET)
        .verify(token)
        .expect("our own token")
}

#[test]
fn the_kiosk_pass_is_for_one_room_and_lasts_two_hours() {
    let token = livekit("wss://example")
        .kiosk_token("hb-1", "Ravi")
        .unwrap();
    let claims = claims(&token);
    assert_eq!(
        (claims.sub.as_str(), claims.name.as_str()),
        ("kiosk", "Ravi")
    );
    assert_eq!(claims.exp - claims.nbf, 2 * 3600);
    assert!(claims.video.room_join && claims.video.room == "hb-1");
    assert_eq!(claims.video.can_publish, Some(true));
    assert_eq!(claims.video.can_publish_data, Some(false));
    assert_eq!(claims.video.can_update_own_metadata, Some(false));
    assert!(!claims.video.room_admin && !claims.video.room_create);
}

#[test]
fn a_parent_pass_is_tied_to_the_ring_and_lasts_15_minutes() {
    let lk = livekit("wss://example");
    let ringing = claims(&lk.parent_token("hb-1", 2, Some(77), "Mum").unwrap());
    assert_eq!(ringing.sub, "parent-2-77");
    assert_eq!(ringing.exp - ringing.nbf, 15 * 60);
    // Needed to publish "video_paused" when the app goes to the background.
    assert_eq!(ringing.video.can_update_own_metadata, Some(true));
    assert_eq!(
        claims(&lk.parent_token("hb-1", 2, None, "Mum").unwrap()).sub,
        "parent-2"
    );
}

// Webhooks

fn signed(body: &str) -> String {
    AccessToken::with_api_key(KEY, SECRET)
        .with_sha256(&STANDARD.encode(Sha256::digest(body)))
        .to_jwt()
        .unwrap()
}

fn event(name: &str, room: &str, identity: &str) -> String {
    format!(
        r#"{{"event":"{name}","room":{{"name":"{room}"}},"participant":{{"identity":"{identity}","sid":"PA_1"}}}}"#
    )
}

fn parse(body: &str) -> RoomEvent {
    livekit("wss://example")
        .webhook(body.as_bytes(), &signed(body))
        .expect("a genuine event")
}

#[test]
fn a_parent_joining_is_read_with_slot_ring_and_connection() {
    assert_eq!(
        parse(&event("participant_joined", "hb-1", "parent-3-41")),
        RoomEvent::Joined {
            room: "hb-1".into(),
            identity: "parent-3-41".into(),
            who: Who::Parent {
                slot: 3,
                ring: Some(41)
            },
            sid: Some("PA_1".into()),
        }
    );
}

#[test]
fn leaving_and_a_dropped_connection_are_the_same_thing() {
    for name in ["participant_left", "participant_connection_aborted"] {
        assert_eq!(
            parse(&event(name, "hb-1", "kiosk")),
            RoomEvent::Left {
                room: "hb-1".into(),
                who: Who::Kiosk,
                sid: Some("PA_1".into())
            }
        );
    }
}

#[test]
fn only_our_own_identities_are_taken_for_a_parent() {
    for identity in [
        "parent-0",
        "parent-6",
        "parent-1-x",
        "parent-1-2-3",
        "Parent-1",
        "admin",
    ] {
        let RoomEvent::Joined { who, .. } = parse(&event("participant_joined", "hb-1", identity))
        else {
            panic!("a join");
        };
        assert_eq!(who, Who::Other, "{identity}");
    }
    // A stranger leaving changes nothing.
    assert_eq!(
        parse(&event("participant_left", "hb-1", "admin")),
        RoomEvent::Ignored
    );
}

#[test]
fn rooms_that_are_not_ours_and_other_events_are_ignored() {
    assert_eq!(
        parse(&event("participant_joined", "other-room", "kiosk")),
        RoomEvent::Ignored
    );
    assert_eq!(
        parse(&event("track_published", "hb-1", "kiosk")),
        RoomEvent::Ignored
    );
    assert_eq!(
        parse(r#"{"event":"room_finished","room":{"name":"hb-1"}}"#),
        RoomEvent::Finished {
            room: "hb-1".into()
        }
    );
}

#[test]
fn a_forged_or_altered_webhook_is_refused() {
    let lk = livekit("wss://example");
    let body = event("participant_joined", "hb-1", "kiosk");
    let altered = event("participant_joined", "hb-2", "kiosk");
    let other_key = AccessToken::with_api_key(KEY, "another-secret-that-is-long-enough-too")
        .with_sha256(&STANDARD.encode(Sha256::digest(&body)))
        .to_jwt()
        .unwrap();
    for (sent, token) in [
        (&altered, signed(&body)),
        (&body, other_key),
        (&body, String::new()),
    ] {
        let result = lk.webhook(sent.as_bytes(), &token);
        assert!(matches!(result, Err(AppError::Unauthorized(_))));
    }
}

// Room control

#[derive(Clone)]
struct Seen {
    calls: Arc<Mutex<Vec<(String, bool)>>>,
    status: StatusCode,
}

async fn stand_in(State(seen): State<Seen>, request: Request) -> impl IntoResponse {
    let signed = request
        .headers()
        .get(header::AUTHORIZATION)
        .is_some_and(|v| v.to_str().is_ok_and(|v| v.starts_with("Bearer ")));
    seen.calls
        .lock()
        .unwrap()
        .push((request.uri().path().to_owned(), signed));
    let body = if seen.status == StatusCode::NOT_FOUND {
        r#"{"code":"not_found","msg":"room does not exist"}"#
    } else if seen.status.is_success() {
        ""
    } else {
        r#"{"code":"permission_denied","msg":"no"}"#
    };
    let kind = if seen.status.is_success() {
        "application/protobuf"
    } else {
        "application/json"
    };
    (seen.status, [(header::CONTENT_TYPE, kind)], body)
}

async fn server(status: StatusCode) -> (String, Seen) {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let seen = Seen {
        calls: Arc::default(),
        status,
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(stand_in).with_state(seen.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen)
}

#[tokio::test]
async fn removing_and_closing_call_the_room_service_with_our_key() {
    let (url, seen) = server(StatusCode::OK).await;
    let lk = livekit(&url);
    lk.remove_participant("hb-1", "parent-1").await.unwrap();
    lk.delete_room("hb-1").await.unwrap();
    assert_eq!(
        *seen.calls.lock().unwrap(),
        [
            (
                "/twirp/livekit.RoomService/RemoveParticipant".to_owned(),
                true
            ),
            ("/twirp/livekit.RoomService/DeleteRoom".to_owned(), true),
        ]
    );
}

#[tokio::test]
async fn something_already_gone_is_not_an_error() {
    let (url, _) = server(StatusCode::NOT_FOUND).await;
    let lk = livekit(&url);
    lk.remove_participant("hb-1", "parent-1").await.unwrap();
    lk.delete_room("hb-1").await.unwrap();
}

#[tokio::test]
async fn a_refusal_from_the_room_service_is_reported() {
    let (url, _) = server(StatusCode::FORBIDDEN).await;
    assert!(livekit(&url).delete_room("hb-1").await.is_err());
}

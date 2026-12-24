//! Proves the pinned LiveKit SDK works with this workspace's crypto features:
//! it can sign a token and verify a webhook at runtime, not only compile.

use std::time::Duration;

use livekit_api::access_token::{AccessToken, TokenVerifier, VideoGrants};
use livekit_api::webhooks::WebhookReceiver;

const KEY: &str = "test-key";
const SECRET: &str = "test-secret-that-is-long-enough-for-hs256";

#[test]
fn signs_and_verifies_a_room_token() {
    let jwt = AccessToken::with_api_key(KEY, SECRET)
        .with_identity("kiosk")
        .with_ttl(Duration::from_secs(900))
        .with_grants(VideoGrants {
            room_join: true,
            room: "hb-smoke".into(),
            ..Default::default()
        })
        .to_jwt()
        .expect("signing a token");

    let claims = TokenVerifier::with_api_key(KEY, SECRET)
        .verify(&jwt)
        .expect("verifying our own token");
    assert_eq!(claims.sub, "kiosk");
    assert_eq!(claims.video.room, "hb-smoke");
}

#[test]
fn webhook_is_rejected_when_the_body_was_changed() {
    let body = r#"{"event":"room_finished"}"#;
    // Base64 SHA-256 of `body`, which is what LiveKit puts in the token.
    let jwt = AccessToken::with_api_key(KEY, SECRET)
        .with_sha256("+IgaTFcZ8JkJU9BjAXUs1XP+bYNXkAlgrT7vV5zdDWI=")
        .to_jwt()
        .expect("signing");
    let receiver = WebhookReceiver::new(TokenVerifier::with_api_key(KEY, SECRET));

    let forged = receiver.receive(r#"{"event":"participant_joined"}"#, &jwt);
    assert!(forged.is_err(), "a changed body must be refused");
    let genuine = receiver
        .receive(body, &jwt)
        .expect("the real body is accepted");
    assert_eq!(genuine.event, "room_finished");
}

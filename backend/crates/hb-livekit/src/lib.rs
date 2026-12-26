//! LiveKit: join passes, webhook checks and room control.
//!
//! The SDK's passes live 6 hours unless told otherwise, so every pass made here
//! sets its own lifetime.

use std::time::Duration;

use hb_core::AppError;
use livekit_api::access_token::{AccessToken, TokenVerifier, VideoGrants};
use livekit_api::services::room::RoomClient;
use livekit_api::services::{ServerError, ServerErrorCode, ServiceError};
use livekit_api::webhooks::WebhookReceiver;

const KIOSK_PASS: Duration = Duration::from_secs(2 * 60 * 60);
/// Only limits how late a parent can first connect; a call in progress goes on.
const PARENT_PASS: Duration = Duration::from_secs(15 * 60);
/// Every call room is `hb-<call id>`.
const ROOM_PREFIX: &str = "hb-";

pub struct LiveKit {
    url: String,
    key: String,
    secret: String,
    rooms: RoomClient,
}

/// Whose connection a webhook is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Who {
    /// `parent-<slot>-<ring id>`; the ring id is missing on old passes.
    Parent {
        slot: u8,
        ring: Option<i64>,
    },
    Kiosk,
    Other,
}

/// A webhook, already checked and reduced to what the server acts on.
#[derive(Debug, PartialEq, Eq)]
pub enum RoomEvent {
    Joined {
        room: String,
        identity: String,
        who: Who,
        sid: Option<String>,
    },
    /// Left, or the connection dropped.
    Left {
        room: String,
        who: Who,
        sid: Option<String>,
    },
    Finished {
        room: String,
    },
    Ignored,
}

/// Someone connected to a room right now.
#[derive(Debug, PartialEq, Eq)]
pub struct Present {
    pub identity: String,
    pub who: Who,
    pub sid: Option<String>,
}

/// LiveKit's number for a participant whose sound and picture are through.
/// Joining, half-connected and gone ones don't count.
const ACTIVE: i32 = 2;

/// `parent-<1..5>` or `parent-<1..5>-<ring>`.
fn parent_identity(identity: &str) -> Option<Who> {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let rest = identity.strip_prefix("parent-")?;
    let (slot, ring) = match rest.split_once('-') {
        Some((slot, ring)) if digits(ring) => (slot, Some(ring.parse().ok()?)),
        Some(_) => return None,
        None => (rest, None),
    };
    match slot.as_bytes() {
        [digit @ b'1'..=b'5'] => Some(Who::Parent {
            slot: digit - b'0',
            ring,
        }),
        _ => None,
    }
}

fn who(identity: &str) -> Who {
    match identity {
        "kiosk" => Who::Kiosk,
        other => parent_identity(other).unwrap_or(Who::Other),
    }
}

/// A participant or room that is already gone needs nothing doing.
fn ignore_not_found(result: Result<(), ServiceError>) -> Result<(), AppError> {
    match result {
        Err(ServiceError::Twirp(ServerError::Twirp(error)))
            if error.code == ServerErrorCode::NOT_FOUND =>
        {
            Ok(())
        }
        other => other.map_err(AppError::internal),
    }
}

impl LiveKit {
    /// `url` is the `wss://` address apps connect to.
    pub fn new(url: &str, key: &str, secret: &str) -> Self {
        let api = url.replacen("ws", "http", 1);
        Self {
            url: url.to_owned(),
            key: key.to_owned(),
            secret: secret.to_owned(),
            rooms: RoomClient::with_api_key(&api, key, secret),
        }
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    fn pass(
        &self,
        room: &str,
        identity: &str,
        name: &str,
        lifetime: Duration,
        may_update_own_metadata: bool,
    ) -> Result<String, AppError> {
        AccessToken::with_api_key(&self.key, &self.secret)
            .with_identity(identity)
            .with_name(name)
            .with_ttl(lifetime)
            .with_grants(VideoGrants {
                room_join: true,
                room: room.to_owned(),
                can_publish: Some(true),
                can_subscribe: Some(true),
                can_publish_data: Some(false),
                can_update_own_metadata: Some(may_update_own_metadata),
                ..Default::default()
            })
            .to_jwt()
            .map_err(AppError::internal)
    }

    pub fn kiosk_token(&self, room: &str, student_name: &str) -> Result<String, AppError> {
        self.pass(room, "kiosk", student_name, KIOSK_PASS, false)
    }

    /// `ring` ties the pass to one ring, so an old pass can't answer a new one.
    pub fn parent_token(
        &self,
        room: &str,
        slot: u8,
        ring: Option<i64>,
        contact_name: &str,
    ) -> Result<String, AppError> {
        let identity = match ring {
            Some(ring) => format!("parent-{slot}-{ring}"),
            None => format!("parent-{slot}"),
        };
        self.pass(room, &identity, contact_name, PARENT_PASS, true)
    }

    /// Checks the signature over the exact bytes received, then reads the event.
    pub fn webhook(&self, body: &[u8], authorization: &str) -> Result<RoomEvent, AppError> {
        let refused = || AppError::Unauthorized("invalid signature".to_owned());
        let text = std::str::from_utf8(body).map_err(|_| refused())?;
        let receiver = WebhookReceiver::new(TokenVerifier::with_api_key(&self.key, &self.secret));
        let event = receiver
            .receive(text, authorization)
            .map_err(|_| refused())?;

        let room = event.room.map(|room| room.name).unwrap_or_default();
        if !room.starts_with(ROOM_PREFIX) {
            return Ok(RoomEvent::Ignored);
        }
        let participant = event.participant.unwrap_or_default();
        let identity = participant.identity;
        let who = who(&identity);
        let sid = Some(participant.sid).filter(|sid| !sid.is_empty());
        Ok(match event.event.as_str() {
            "participant_joined" => RoomEvent::Joined {
                room,
                identity,
                who,
                sid,
            },
            "participant_left" | "participant_connection_aborted" if who != Who::Other => {
                RoomEvent::Left { room, who, sid }
            }
            "room_finished" => RoomEvent::Finished { room },
            _ => RoomEvent::Ignored,
        })
    }

    /// Who is in the room. A room that doesn't exist has nobody in it.
    pub async fn participants(&self, room: &str) -> Result<Vec<Present>, AppError> {
        let list = match self.rooms.list_participants(room).await {
            Ok(list) => list,
            Err(ServiceError::Twirp(ServerError::Twirp(error)))
                if error.code == ServerErrorCode::NOT_FOUND =>
            {
                Vec::new()
            }
            Err(other) => return Err(AppError::internal(other)),
        };
        Ok(list
            .into_iter()
            .filter(|p| p.state == ACTIVE)
            .map(|p| Present {
                who: who(&p.identity),
                identity: p.identity,
                sid: Some(p.sid).filter(|sid| !sid.is_empty()),
            })
            .collect())
    }

    pub async fn remove_participant(&self, room: &str, identity: &str) -> Result<(), AppError> {
        ignore_not_found(self.rooms.remove_participant(room, identity).await)
    }

    pub async fn delete_room(&self, room: &str) -> Result<(), AppError> {
        ignore_not_found(self.rooms.delete_room(room).await)
    }
}

//! Push notifications: Firebase (Android, and silent iPhone wake-ups), Apple
//! VoIP (iPhone ringing) and the queue the database writes to.

mod apns;
mod dispatch;
mod fcm;
pub mod messages;
pub mod outbox;

pub use apns::Apns;
pub use dispatch::{Senders, run_once};
pub use fcm::Fcm;
pub use messages::LimitAlert;

use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    Sent,
    /// The app was removed or the address expired: forget the address.
    DeadToken,
    /// Not delivered; trying again may work.
    Failed,
}

/// A ring that takes longer than this to leave is no use to anyone.
const TIMEOUT: Duration = Duration::from_secs(10);

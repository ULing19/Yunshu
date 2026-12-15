//! Short-lived material from the authenticated /v1/me response. Only the
//! account service and a local, authenticated app process receive the keys.
//! A remote peer sees a MAC over one specific Noise initiation.

use std::sync::LazyLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use ring::hmac;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::secure::unhex32;

#[derive(Clone, Deserialize, Serialize)]
pub struct AccountLease {
    current: String,
    previous: String,
    expires_at: i64,
}

impl std::fmt::Debug for AccountLease {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AccountLease([redacted])")
    }
}

static ACTIVE: LazyLock<watch::Sender<Option<AccountLease>>> =
    LazyLock::new(|| watch::channel(None).0);
static REQUIRED: AtomicBool = AtomicBool::new(false);

/// Called before starting the controller or host, including the Windows agent.
/// A missing or expired lease must never switch an account build to open mode.
pub fn require_account() {
    REQUIRED.store(true, Ordering::Release);
}

pub fn required() -> bool {
    REQUIRED.load(Ordering::Acquire)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis() as i64)
}

impl AccountLease {
    pub fn limit_to(mut self, session_expiry: i64) -> Self {
        self.expires_at = self.expires_at.min(session_expiry);
        self
    }

    fn keys(&self, now: i64) -> Option<[[u8; 32]; 2]> {
        let remaining = self.expires_at.checked_sub(now)?;
        if !(1..=150_000).contains(&remaining) {
            return None;
        }
        Some([unhex32(&self.current)?, unhex32(&self.previous)?])
    }

    fn proof_at(&self, binding: &[u8], now: i64) -> Option<Vec<u8>> {
        let mut proof = Vec::with_capacity(64);
        for key in self.keys(now)? {
            proof.extend_from_slice(&sign(&key, binding));
        }
        Some(proof)
    }

    fn accepts_at(&self, binding: &[u8], proof: &[u8], now: i64) -> bool {
        let Some(keys) = self.keys(now) else {
            return false;
        };
        // Either device may have refreshed first at a slot boundary.
        proof.len() == 64
            && keys
                .iter()
                .any(|key| proof.chunks_exact(32).any(|tag| verify(key, binding, tag)))
    }

    pub(crate) fn proof(&self, binding: &[u8]) -> Option<Vec<u8>> {
        self.proof_at(binding, now_ms())
    }

    pub(crate) fn accepts(&self, binding: &[u8], proof: &[u8]) -> bool {
        self.accepts_at(binding, proof, now_ms())
    }
}

pub fn set_active(lease: Option<AccountLease>) {
    ACTIVE.send_replace(lease.filter(|value| value.keys(now_ms()).is_some()));
}

/// The Windows tray and its host agent run in different processes.
pub fn subscribe() -> watch::Receiver<Option<AccountLease>> {
    ACTIVE.subscribe()
}

pub(crate) fn active() -> Option<AccountLease> {
    ACTIVE.borrow().clone()
}

pub(crate) fn sign(key: &[u8; 32], binding: &[u8]) -> Vec<u8> {
    let mac = hmac::Key::new(hmac::HMAC_SHA256, key);
    hmac::sign(&mac, binding).as_ref().to_vec()
}

pub(crate) fn verify(key: &[u8; 32], binding: &[u8], proof: &[u8]) -> bool {
    let mac = hmac::Key::new(hmac::HMAC_SHA256, key);
    hmac::verify(&mac, binding, proof).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lease(current: &str, previous: &str) -> AccountLease {
        AccountLease {
            current: current.repeat(32),
            previous: previous.repeat(32),
            expires_at: 121_000,
        }
    }

    #[test]
    fn same_account_proofs_expire_and_are_bound_to_one_handshake() {
        let first = lease("ab", "aa");
        let next = lease("ac", "ab");
        let other = lease("de", "df");
        let proof = first.proof_at(b"hello", 1_000).unwrap();
        assert!(first.accepts_at(b"hello", &proof, 1_000));
        assert!(next.accepts_at(b"hello", &proof, 1_000));
        assert!(first.accepts_at(b"hello", &next.proof_at(b"hello", 1_000).unwrap(), 1_000));
        assert!(lease("ff", "aa").accepts_at(b"hello", &proof, 1_000));
        assert!(!other.accepts_at(b"hello", &proof, 1_000));
        assert!(!first.accepts_at(b"other", &proof, 1_000));
        assert!(!first.accepts_at(b"hello", &proof[..32], 1_000));
        assert!(!first.accepts_at(b"hello", &proof, 121_000));
        assert!(first.limit_to(2_000).proof_at(b"hello", 2_000).is_none());
        assert!(lease("--", "aa").proof_at(b"hello", 1_000).is_none());
        assert!(!format!("{next:?}").contains(&next.current));
    }
}

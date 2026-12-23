//! Keep the process-wide account requirement isolated from the standalone tests.
#![cfg(feature = "client")]

use std::time::{SystemTime, UNIX_EPOCH};

use airhand_link::secure::{
    self, Admission, Gate, Identity, InitiatorParams, PairingAttempt, ResponderParams,
};
use airhand_link::{Problem, account_pairing, wire};
use airhand_proto::handshake::{Confirm, PublicKey};
use airhand_proto::session::{QualitySettings, StreamView};

struct Host {
    identity: Identity,
    known: PublicKey,
    requires_account: bool,
}

struct Pin;

impl PairingAttempt for Pin {
    fn code(&self) -> &str {
        "462318"
    }
    fn complete(self: Box<Self>, _: PublicKey, _: &str) -> bool {
        true
    }
}

impl Gate for Host {
    fn identity(&self) -> Identity {
        self.identity.clone()
    }
    fn is_known(&self, key: &PublicKey) -> bool {
        self.known == *key
    }
    fn begin_pairing(&self) -> Option<Box<dyn PairingAttempt + '_>> {
        Some(Box::new(Pin))
    }
    fn account_binding_required(&self) -> bool {
        self.requires_account
    }
}

fn activate(account: Option<&str>) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    account_pairing::set_active(account.map(|key| {
        serde_json::from_value(serde_json::json!({
            "current": key.repeat(32),
            "previous": key.repeat(32),
            "expires_at": now + 60_000,
        }))
        .unwrap()
    }));
}

async fn connect(
    me: &Identity,
    host: &Host,
    account: Option<&str>,
    peer_account: Option<&str>,
    pairing: Option<&str>,
) -> Result<Admission, Problem> {
    let intro = secure::controller_intro(
        "controller",
        "test",
        QualitySettings::default(),
        false,
        vec![StreamView::display(1)],
        false,
    );
    activate(account);
    let (initiator, init) = secure::initiate(InitiatorParams {
        code: 123_456,
        me,
        host_key: Some(*host.identity.public()),
        pairing,
        intro: &intro,
    })
    .unwrap();
    let (client, server) = tokio::io::duplex(1 << 16);
    let (mut cr, mut cw) = tokio::io::split(client);
    let (mut hr, mut hw) = tokio::io::split(server);
    activate(peer_account);
    let responder = async move {
        let result = secure::respond(
            &init,
            &mut hw,
            async { Ok(&mut hr) },
            ResponderParams {
                code: 123_456,
                gate: host,
            },
        )
        .await;
        activate(account);
        let (mut session, _) = result?;
        let mut confirm = Vec::new();
        wire::read_frame(&mut hr, 1 << 16, &mut confirm).await?;
        session.opener.open(&mut confirm)?;
        let _: Confirm = airhand_proto::framing::decode_known(&confirm)?;
        Ok::<_, anyhow::Error>(session.admission)
    };
    let controller = async move { initiator.finish(&mut cr, &mut cw).await };
    let (client_result, host_result) = tokio::join!(controller, responder);
    client_result.map_err(|err| Problem::from_error(err, Problem::failed))?;
    Ok(host_result.unwrap())
}

#[tokio::test]
async fn only_confirmed_same_account_known_devices_skip_the_pin() {
    account_pairing::require_account();
    let me = Identity::generate();
    let mut host = Host {
        identity: Identity::generate(),
        known: *me.public(),
        requires_account: true,
    };
    let a = Some("ab");
    let b = Some("cd");
    assert_eq!(
        connect(&me, &host, a, a, None).await.unwrap(),
        Admission::Known
    );
    for (local, remote) in [(a, b), (a, None), (None, a), (None, None)] {
        assert!(matches!(
            connect(&me, &host, local, remote, None).await,
            Err(Problem::PairingRequired)
        ));
    }
    assert_eq!(
        connect(&me, &host, a, b, Some("462318")).await.unwrap(),
        Admission::Paired
    );
    assert!(matches!(
        connect(&me, &host, a, b, None).await,
        Err(Problem::PairingRequired)
    ));
    assert!(matches!(
        connect(&Identity::generate(), &host, a, a, None).await,
        Err(Problem::PairingRequired)
    ));
    // A legacy host accepts a known key without returning an account proof.
    host.requires_account = false;
    assert!(matches!(
        connect(&me, &host, a, None, None).await,
        Err(Problem::PairingRequired)
    ));

    // Host lease expired/stale during sleep or Doze: on-demand refresher restores the same-account
    // lease and completes Known admission without asking for a pairing code, while a different
    // account still fails with PairingRequired.
    host.requires_account = true;
    account_pairing::register_refresher(Some(std::sync::Arc::new(|| activate(Some("ab")))));
    assert_eq!(
        connect(&me, &host, a, None, None).await.unwrap(),
        Admission::Known
    );
    assert_eq!(
        connect(&me, &host, a, Some("99"), None).await.unwrap(),
        Admission::Known
    );
    assert!(matches!(
        connect(&me, &host, b, None, None).await,
        Err(Problem::PairingRequired)
    ));
    // Signal refresher (Windows --agent IPC / Android JNI): non-blocking signal updates lease on a
    // separate thread while refresh_now awaits watch::Receiver::changed() asynchronously.
    account_pairing::register_signal_refresher(Some(std::sync::Arc::new(|| {
        // The agent may reconnect and publish a temporary empty lease first.
        activate(None);
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(20));
            activate(Some("ab"));
        });
    })));
    assert_eq!(
        connect(&me, &host, a, None, None).await.unwrap(),
        Admission::Known
    );
    account_pairing::register_refresher(None);
}

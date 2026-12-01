//! 控制端的直连（见 [`super`] 的模块说明）：被控端发来一轮候选地址和它的证书指纹（`HostMsg::Direct`），回答本端的
//! 地址和本端证书的指纹，从连中转的 endpoint 往它的每个地址发起 QUIC 连接（先连上的胜出，TLS 只认被控端给的指纹）；
//! 通了之后接到会话的 [`Paths`] 上（控制通道、Ping / 确认也从直连发一份），直连上被控端发来的流、数据报交给会话。
//! 被控端的探测由会话的接收端从同一条路弹回去（[`crate::controller::HostReceiver`]）。
//!
//! 好几个地址可能通到同一个被控端（同一台电脑的不同地址、局域网的 IPv4 和 IPv6……），两边都会连上好几条：
//! 用哪一条由这边决定，选中之后马上在上面开控制通道、其余的关掉，被控端认的是先开了流的那一条（见 [`super::host`]）。

use std::net::SocketAddr;
use std::time::Duration;

use airhand_proto::SessionLane;
use airhand_proto::session::DirectOffer;
use anyhow::Result;
use quinn::{Connection, Endpoint};
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tracing::{debug, info, warn};

use super::tls::{Cert, SERVER_NAME, client_config};
use super::{Paths, Punch, candidates, usable};
use crate::lanes::{Feed, accept_direct, open_lane};

/// 最多花这么久连被控端的直连（被控端那边也在等这么久）
const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
/// 第二波 QUIC 握手延迟：等被控端经中转收到 answer 并撕开本端 NAT3 洞口后，再补发一轮全新 QUIC Initial
const WAVE2_DELAY: Duration = Duration::from_millis(400);
/// 控制端同步双向打洞间隔与轮数
const PUNCH_EVERY: Duration = Duration::from_millis(150);
const PUNCHES: usize = 20;

/// 控制端会话的直连任务要的东西
pub(crate) struct Session {
    pub endpoint: Endpoint,
    pub punch: Punch,
    pub session_id: u64,
    /// 服务器看到的本机地址（`SessionGrant::observed`）
    pub observed: SocketAddr,
    /// 会话的两条路：直连通了接上去、断了拿下来
    pub paths: Paths,
    /// 直连上来的流、数据报交给这个会话
    pub feed: Feed,
    /// 被控端发来的候选地址（会话的读任务转过来的）
    pub offers: mpsc::Receiver<DirectOffer>,
    /// 回答被控端（`ControllerMsg::Direct`，排进命令队列）
    pub answer: Box<dyn Fn(DirectOffer) + Send + Sync>,
}

/// 会话的直连任务（见模块说明）。被控端不再发候选地址（会话结束）时返回
pub(crate) async fn run(s: Session) {
    let Session {
        endpoint,
        punch,
        session_id,
        observed,
        paths,
        feed,
        mut offers,
        answer,
    } = s;
    let cert = match Cert::generate() {
        Ok(c) => c,
        Err(e) => {
            warn!(session_id, "direct paths are unavailable: {e:#}");
            return;
        }
    };
    let mut next: Option<DirectOffer> = None;
    loop {
        let offer = match next.take() {
            Some(o) => o,
            None => match offers.recv().await {
                Some(o) => o,
                None => return,
            },
        };
        let ours = candidates(&endpoint, &punch, paths.relay(), observed, offer.round).await;
        debug!(session_id, round = offer.round, ?ours, theirs = ?offer.addrs, "the host offers a direct path");
        answer(DirectOffer {
            round: offer.round,
            addrs: ours,
            cert: cert.fingerprint,
        });
        let addrs = usable(&offer.addrs, &endpoint);
        let conn = tokio::select! {
            c = connect(&endpoint, &punch, &cert, offer.cert, &addrs) => c,
            // 被控端已经开始下一轮了
            o = offers.recv() => {
                next = o;
                if next.is_none() { return; }
                continue;
            }
        };
        let conn = match conn {
            Ok(c) => c,
            Err(e) => {
                debug!(session_id, "no direct path this round: {e:#}");
                continue;
            }
        };
        // 被控端用的是这边开了控制通道的那一条：开不了就用不上
        let send = match open_lane(&conn, session_id, SessionLane::Control).await {
            Ok(s) => s,
            Err(e) => {
                debug!(session_id, "can't open the direct lanes: {e:#}");
                conn.close(0u32.into(), b"lanes");
                continue;
            }
        };
        info!(session_id, peer = %conn.remote_address(), "direct path established");
        let mut tasks = JoinSet::new();
        tasks.spawn(accept_direct(conn.clone(), session_id, feed.clone(), None));
        tasks.spawn(paths.attach(conn.clone(), send));
        tokio::select! {
            e = conn.closed() => info!(session_id, "direct path closed: {e}"),
            o = offers.recv() => next = o,
        }
        paths.detach();
        drop(tasks);
        conn.close(0u32.into(), b"closed");
        if next.is_none() && offers.is_closed() {
            return;
        }
    }
}

/// 往被控端的每个地址发起直连（先连上的胜出；其余随之取消）。
///
/// 第一性原理双向打洞 + 双波次错峰握手：
/// 1. 立即发 4 字节轻量打洞包打开本端 NAT 状态表，并发起 Wave-1 QUIC 握手（IPv6 / 局域网 / NAT1 毫秒级秒连）；
/// 2. 若 400ms 内尚未建连（例如对端 NAT3 在收到 answer 前丢弃或 ICMP 拒绝了 Wave-1），
///    自动触发 Wave-2 重新打洞并发起全新 QUIC Initial，精准命中对端刚撕开的 NAT 洞口。
async fn connect(
    endpoint: &Endpoint,
    punch: &Punch,
    cert: &Cert,
    host: [u8; 32],
    addrs: &[SocketAddr],
) -> Result<Connection> {
    if addrs.is_empty() {
        anyhow::bail!("the host has no usable address");
    }
    let config = client_config(cert, host)?;
    tokio::time::timeout(CONNECT_TIMEOUT, async {
        // 后台持续发轻量双向打洞包，确保控制端 NAT 映射保持活跃
        let punch_task = async {
            for i in 0..PUNCHES {
                for &addr in addrs {
                    punch.send(addr);
                }
                let delay = if i == 0 {
                    Duration::from_millis(40)
                } else {
                    PUNCH_EVERY
                };
                tokio::time::sleep(delay).await;
            }
            std::future::pending::<()>().await;
        };

        let race = async {
            let mut attempts = JoinSet::new();
            for &addr in addrs {
                punch.send(addr);
                if let Ok(connecting) = endpoint.connect_with(config.clone(), addr, SERVER_NAME) {
                    attempts.spawn(connecting);
                }
            }

            let wave2 = tokio::time::sleep(WAVE2_DELAY);
            tokio::pin!(wave2);
            let mut wave2_fired = false;
            let mut last = anyhow::anyhow!("the host has no usable address");

            loop {
                if attempts.is_empty() {
                    if wave2_fired {
                        return Err(last);
                    }
                    // Wave-1 过早因对端未打洞而全部报错时，等 Wave-2 在对端洞口打开后补发一次
                    wave2.as_mut().await;
                    wave2_fired = true;
                    for &addr in addrs {
                        punch.send(addr);
                        if let Ok(connecting) =
                            endpoint.connect_with(config.clone(), addr, SERVER_NAME)
                        {
                            attempts.spawn(connecting);
                        }
                    }
                    continue;
                }

                tokio::select! {
                    done = attempts.join_next() => {
                        match done {
                            Some(Ok(Ok(conn))) => return Ok(conn),
                            Some(Ok(Err(e))) => last = e.into(),
                            Some(Err(e)) => last = e.into(),
                            None => {}
                        }
                    }
                    _ = &mut wave2, if !wave2_fired => {
                        wave2_fired = true;
                        for &addr in addrs {
                            punch.send(addr);
                            if let Ok(connecting) =
                                endpoint.connect_with(config.clone(), addr, SERVER_NAME)
                            {
                                attempts.spawn(connecting);
                            }
                        }
                    }
                }
            }
        };

        tokio::select! {
            res = race => res,
            () = punch_task => unreachable!(),
        }
    })
    .await
    .map_err(|_| anyhow::anyhow!("timed out connecting the direct path"))?
}

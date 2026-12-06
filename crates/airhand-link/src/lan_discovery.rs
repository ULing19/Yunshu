//! 局域网 / Tailscale 零中转发现协议（UDP `DISCOVERY_PORT = 4435`，组播 `239.255.77.88` + 广播）。
//!
//! * 被控端启动直连监听后在后台常驻 [`LanResponder`]；
//! * 控制端扫描时通过 [`discover_lan`] 连发两次探测突发，收集响应并按 `hostKey` 去重。

use std::collections::{BTreeMap, BTreeSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant};

use airhand_proto::minicbor;
use serde::{Deserialize, Serialize};
use socket2::{Domain, Protocol, Socket, Type};
use tokio::net::UdpSocket;
use tracing::{debug, warn};

use crate::direct::{PathKind, canonical, classify_peer, is_lan_ip, is_tailscale_ip, local_direct_addrs};
use crate::tasks::OwnedTask;

/// 局域网发现 UDP 端口
pub const DISCOVERY_PORT: u16 = 4435;
/// 局域网发现 IPv4 组播地址（配合全局与子网定向广播，提升 AP 隔离关闭下的穿透率）
pub const MULTICAST_V4: Ipv4Addr = Ipv4Addr::new(239, 255, 77, 88);
/// 发现报文魔数（4 字节 ASCII `"AHLD"`）
const MAGIC: &[u8; 4] = b"AHLD";
const TAG_QUERY: u8 = 0;
const TAG_REPLY: u8 = 1;
const MAX_PACKET: usize = 4096;

/// 局域网 / Tailscale 扫描到的被控端节点
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredHost {
    pub host_name: String,
    pub os: String,
    pub host_key: String,
    pub direct_port: u16,
    pub addrs: Vec<String>,
    pub path_kind: PathKind,
}

/// 被控端常驻 LAN 发现应答器（drop 时自动停止监听）
pub struct LanResponder {
    _task: OwnedTask<()>,
}

impl LanResponder {
    /// 在默认发现端口 [`DISCOVERY_PORT`]（UDP 4435）上启动应答器。端口被占用等错误降级为日志警告并返回 `None`。
    pub fn start(
        host_name: String,
        os: String,
        host_key: String,
        direct_port: u16,
    ) -> Option<Self> {
        Self::start_on(DISCOVERY_PORT, host_name, os, host_key, direct_port).map(|(r, _)| r)
    }

    /// 在指定端口启动应答器（`bind_port == 0` 供单元测试使用），返回 `(Responder, 实际端口)`。
    pub(crate) fn start_on(
        bind_port: u16,
        host_name: String,
        os: String,
        host_key: String,
        direct_port: u16,
    ) -> Option<(Self, u16)> {
        let sock = match Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)) {
            Ok(s) => s,
            Err(e) => {
                warn!("couldn't create LAN discovery UDP socket: {e}");
                return None;
            }
        };
        #[cfg(target_os = "android")]
        crate::udp::bind_socket_to_android_physical(&sock);
        let _ = sock.set_reuse_address(true);
        let _ = sock.set_broadcast(true);
        if let Err(e) = sock.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, bind_port)).into()) {
            warn!(port = bind_port, "couldn't bind LAN discovery socket: {e}");
            return None;
        }
        if let Err(e) = sock.join_multicast_v4(&MULTICAST_V4, &Ipv4Addr::UNSPECIFIED) {
            debug!(%MULTICAST_V4, "couldn't join LAN multicast group: {e}");
        }
        let std_sock: std::net::UdpSocket = sock.into();
        if let Err(e) = std_sock.set_nonblocking(true) {
            warn!("couldn't configure LAN discovery socket nonblocking: {e}");
            return None;
        }
        let udp = match UdpSocket::from_std(std_sock) {
            Ok(u) => u,
            Err(e) => {
                warn!("couldn't wrap LAN discovery socket: {e}");
                return None;
            }
        };
        let port = udp.local_addr().map_or(bind_port, |a| a.port());
        let task = OwnedTask(tokio::spawn(async move {
            let mut buf = [0u8; MAX_PACKET];
            loop {
                let Ok((n, src)) = udp.recv_from(&mut buf).await else {
                    break;
                };
                let Some(nonce) = decode_query(&buf[..n]) else {
                    continue;
                };
                let mut addrs = local_direct_addrs(direct_port);
                let src_addr = canonical(SocketAddr::new(src.ip(), direct_port));
                if (src_addr.ip().is_loopback() || addrs.is_empty())
                    && !addrs.contains(&src_addr.to_string())
                {
                    addrs.push(src_addr.to_string());
                }
                let pkt = encode_reply(nonce, &host_name, &os, &host_key, direct_port, &addrs);
                let _ = udp.send_to(&pkt, src).await;
            }
        }));
        Some((Self { _task: task }, port))
    }
}

/// 主动扫描局域网（及同一账号/网格路由可达节点）内运行 Airhand 的被控端。
pub async fn discover_lan(timeout: Duration) -> Vec<DiscoveredHost> {
    discover_lan_on(DISCOVERY_PORT, Vec::new(), timeout).await
}

pub(crate) async fn discover_lan_on(
    port: u16,
    extra_targets: Vec<SocketAddr>,
    timeout: Duration,
) -> Vec<DiscoveredHost> {
    let sock = match Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)) {
        Ok(s) => s,
        Err(e) => {
            warn!("couldn't open LAN scan UDP socket: {e}");
            return Vec::new();
        }
    };
    #[cfg(target_os = "android")]
    crate::udp::bind_socket_to_android_physical(&sock);
    let _ = sock.set_broadcast(true);
    if let Err(e) = sock.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)).into()) {
        warn!("couldn't bind LAN scan UDP socket: {e}");
        return Vec::new();
    }
    let std_sock: std::net::UdpSocket = sock.into();
    if std_sock.set_nonblocking(true).is_err() {
        return Vec::new();
    }
    let Ok(udp) = UdpSocket::from_std(std_sock) else {
        return Vec::new();
    };

    let nonce: u32 = rand::random();
    let query = encode_query(nonce);
    let mut targets = BTreeSet::new();
    for a in extra_targets {
        targets.insert(a);
    }
    targets.insert(SocketAddr::from((Ipv4Addr::BROADCAST, port)));
    targets.insert(SocketAddr::from((MULTICAST_V4, port)));
    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces.into_iter().filter(|i| i.is_oper_up()) {
            if let if_addrs::IfAddr::V4(v4) = iface.addr
                && v4.ip.is_private()
                && !v4.ip.is_loopback()
            {
                let mask = u32::from(v4.netmask);
                if mask >= 0xFFFF_0000 && mask < 0xFFFF_FFFF {
                    let bcast = Ipv4Addr::from(u32::from(v4.ip) | !mask);
                    targets.insert(SocketAddr::from((bcast, port)));
                }
            }
        }
    }

    for &t in &targets {
        let _ = udp.send_to(&query, t).await;
    }

    let total = timeout.clamp(Duration::from_millis(80), Duration::from_secs(5));
    let deadline = Instant::now() + total;
    let second_burst = Instant::now() + total.min(Duration::from_millis(250));
    let mut second_sent = false;
    let mut found: BTreeMap<String, DiscoveredHost> = BTreeMap::new();
    let mut buf = [0u8; MAX_PACKET];

    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let step = if !second_sent {
            second_burst.saturating_duration_since(now)
        } else {
            deadline.saturating_duration_since(now)
        };
        match tokio::time::timeout(step, udp.recv_from(&mut buf)).await {
            Ok(Ok((n, src))) => {
                if let Some((reply_nonce, host_name, os, host_key, direct_port, addrs)) =
                    decode_reply(&buf[..n])
                {
                    if reply_nonce != nonce || direct_port == 0 {
                        continue;
                    }
                    let host = normalize_discovered(host_name, os, host_key, direct_port, addrs, src.ip());
                    found
                        .entry(host.host_key.clone())
                        .and_modify(|prev| merge_discovered(prev, &host))
                        .or_insert(host);
                }
            }
            Ok(Err(_)) => break,
            Err(_) => {
                if !second_sent {
                    second_sent = true;
                    for &t in &targets {
                        let _ = udp.send_to(&query, t).await;
                    }
                }
            }
        }
    }

    let mut out: Vec<DiscoveredHost> = found.into_values().collect();
    out.sort_by(|a, b| a.host_name.cmp(&b.host_name).then(a.host_key.cmp(&b.host_key)));
    out
}

fn normalize_discovered(
    host_name: String,
    os: String,
    host_key: String,
    direct_port: u16,
    raw_addrs: Vec<String>,
    src_ip: IpAddr,
) -> DiscoveredHost {
    let mut addrs: Vec<SocketAddr> = raw_addrs
        .into_iter()
        .filter_map(|s| s.parse::<SocketAddr>().ok())
        .map(canonical)
        .filter(|a| a.port() != 0)
        .collect();
    let src_sock = canonical(SocketAddr::new(src_ip, direct_port));
    if !addrs.contains(&src_sock) && (is_lan_ip(src_sock.ip()) || is_tailscale_ip(src_sock.ip()) || src_sock.ip().is_loopback()) {
        // Put verified UDP source address at front when no LAN IP came from inside payload
        if src_sock.ip().is_loopback() || addrs.is_empty() || !is_lan_ip(addrs[0].ip()) {
            addrs.insert(0, src_sock);
        } else {
            addrs.push(src_sock);
        }
    }
    addrs.sort_by_key(|a| path_rank(classify_peer(*a)));
    addrs.dedup();
    let path_kind = addrs
        .first()
        .copied()
        .map(classify_peer)
        .unwrap_or_else(|| classify_peer(src_sock));
    DiscoveredHost {
        host_name,
        os,
        host_key,
        direct_port,
        addrs: addrs.into_iter().map(|a| a.to_string()).collect(),
        path_kind,
    }
}

fn merge_discovered(prev: &mut DiscoveredHost, next: &DiscoveredHost) {
    for a in &next.addrs {
        if !prev.addrs.contains(a) {
            prev.addrs.push(a.clone());
        }
    }
    let mut parsed: Vec<SocketAddr> = prev
        .addrs
        .iter()
        .filter_map(|s| s.parse::<SocketAddr>().ok())
        .collect();
    parsed.sort_by_key(|a| path_rank(classify_peer(*a)));
    parsed.dedup();
    if let Some(first) = parsed.first() {
        prev.path_kind = classify_peer(*first);
    }
    prev.addrs = parsed.into_iter().map(|a| a.to_string()).collect();
}

fn path_rank(k: PathKind) -> u8 {
    match k {
        PathKind::Lan => 0,
        PathKind::Tailscale => 1,
        PathKind::P2p => 2,
        PathKind::Relay => 3,
    }
}

fn encode_query(nonce: u32) -> Vec<u8> {
    let mut out = Vec::from(MAGIC.as_slice());
    let mut enc = minicbor::Encoder::new(&mut out);
    let _ = enc.array(2).and_then(|e| e.u8(TAG_QUERY)?.u32(nonce));
    out
}

fn decode_query(buf: &[u8]) -> Option<u32> {
    let body = buf.strip_prefix(MAGIC)?;
    let mut dec = minicbor::Decoder::new(body);
    let len = dec.array().ok()??;
    if len < 2 {
        return None;
    }
    let tag = dec.u8().ok()?;
    if tag != TAG_QUERY {
        return None;
    }
    dec.u32().ok()
}

fn encode_reply(
    nonce: u32,
    host_name: &str,
    os: &str,
    host_key: &str,
    direct_port: u16,
    addrs: &[String],
) -> Vec<u8> {
    let mut out = Vec::from(MAGIC.as_slice());
    let mut enc = minicbor::Encoder::new(&mut out);
    let _ = enc.array(7).and_then(|e| {
        let e = e
            .u8(TAG_REPLY)?
            .u32(nonce)?
            .str(host_name)?
            .str(os)?
            .str(host_key)?
            .u16(direct_port)?
            .array(addrs.len() as u64)?;
        for a in addrs {
            e.str(a)?;
        }
        Ok(())
    });
    out
}

fn decode_reply(buf: &[u8]) -> Option<(u32, String, String, String, u16, Vec<String>)> {
    let body = buf.strip_prefix(MAGIC)?;
    let mut dec = minicbor::Decoder::new(body);
    let len = dec.array().ok()??;
    if len < 7 {
        return None;
    }
    if dec.u8().ok()? != TAG_REPLY {
        return None;
    }
    let nonce = dec.u32().ok()?;
    let host_name = dec.str().ok()?.chars().take(64).collect();
    let os = dec.str().ok()?.chars().take(32).collect();
    let host_key = dec.str().ok()?.chars().take(128).collect();
    let direct_port = dec.u16().ok()?;
    let count = dec.array().ok()??.min(16);
    let mut addrs = Vec::with_capacity(count as usize);
    for _ in 0..count {
        if let Ok(a) = dec.str() {
            addrs.push(a.to_string());
        }
    }
    Some((nonce, host_name, os, host_key, direct_port, addrs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn responder_and_scan_roundtrip_on_loopback() {
        let (_resp, scan_port) = LanResponder::start_on(
            0,
            "TestHost".into(),
            "linux".into(),
            "ab".repeat(32),
            4434,
        )
        .expect("loopback responder binds");

        let found = discover_lan_on(
            scan_port,
            vec![SocketAddr::from((Ipv4Addr::LOCALHOST, scan_port))],
            Duration::from_millis(300),
        )
        .await;

        assert_eq!(found.len(), 1);
        let host = &found[0];
        assert_eq!(host.host_name, "TestHost");
        assert_eq!(host.os, "linux");
        assert_eq!(host.host_key, "ab".repeat(32));
        assert_eq!(host.direct_port, 4434);
        assert!(!host.addrs.is_empty());
    }
}

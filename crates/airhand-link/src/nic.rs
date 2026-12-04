//! 物理网卡自动选择与全局代理 TUN 绕行（T3）。
//!
//! 根因：Clash / Mihomo / sing-box / v2rayN 等工具开启 TUN 模式后，会创建 Wintun / utun 虚拟网卡
//! 并写入高优先级默认路由（常配合 `198.18.0.0/15` Fake-IP）。若 UDP socket 仅绑定 `0.0.0.0:0` 而未通过
//! `IP_UNICAST_IF` 显式绑定真实物理网卡，QUIC 中转、STUN 探测与直连发包都会被劫持进代理 TUN，
//! 导致直连失败、高延迟或完全不可达。
//!
//! 方案：
//! 1. 自动识别活动 TUN/代理虚拟网卡与 `198.18.0.0/15` Fake-IP 网段；
//! 2. 枚举带默认网关的真实物理网卡（排除 TUN/TAP/Wintun/容器/虚拟机网卡与 `198.18.0.0/15`），
//!    按路由 metric 优先选择有线/Wi-Fi 物理网卡；
//! 3. 当系统 DNS 返回 Fake-IP（`198.18.0.0/15`）时，通过物理网卡直连公共 DNS 解析真实中转 IP，
//!    并按「物理网卡优先 + 默认路由兜底」组织候选地址，同时保留用户手动 `network_interface` 覆盖；
//! 4. 输出 [`TunProxyInfo`]（含检测到的 TUN 网卡名、是否命中 Fake-IP、绕行物理网卡与 DIRECT 规则建议）供界面与日志提示。

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use if_addrs::Interface;
use serde::{Deserialize, Serialize};
use tracing::debug;

use crate::udp::InterfaceRoute;

/// 检测到的代理 TUN 信息与用户配置建议
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunProxyInfo {
    /// 检测到的 TUN / 代理虚拟网卡名称（如 "Clash" / "Mihomo" / "utun3"）
    pub tun_nic: String,
    /// 是否检测到 Fake-IP 网段（198.18.0.0/15）
    pub fake_ip: bool,
    /// 自动选中用于绕行的物理网卡名称
    pub bypass_nic: Option<String>,
    /// 推荐添加到代理工具的 DIRECT 规则
    pub direct_rules: Vec<String>,
}

/// 自动物理网卡选路结果
#[derive(Debug, Clone)]
pub(crate) struct PhysicalSelection {
    pub name: String,
    pub v4: Option<InterfaceRoute>,
    pub v6: Option<InterfaceRoute>,
}

/// 全局代理/物理网卡探测快照
#[derive(Debug, Clone)]
pub(crate) struct NicDiscovery {
    pub physical: Option<PhysicalSelection>,
    pub tun: Option<TunProxyInfo>,
}

/// 判断 IPv4 是否位于 RFC 2544 基准网段 `198.18.0.0/15`（代理软件广泛用作 Fake-IP 池）
pub fn is_fake_ip(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            a == 198 && (b == 18 || b == 19)
        }
        IpAddr::V6(_) => false,
    }
}

/// 按网卡名称判断是否为代理 TUN/TAP/Wintun 网卡
pub fn is_tun_proxy_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    // 排除 Tailscale/WireGuard/ZeroTier 等主动 P2P 组网（除非其本身挂 198.18/15）
    if ["tailscale", "wireguard", "zerotier", "easytier", "headscale"]
        .iter()
        .any(|k| lower.contains(k))
    {
        return false;
    }
    const TUN_KEYWORDS: &[&str] = &[
        "clash",
        "mihomo",
        "flclash",
        "sing-box",
        "singbox",
        "sing-tun",
        "v2ray",
        "xray",
        "nekobox",
        "nekoray",
        "wintun",
        "hiddify",
        "shadowrocket",
        "surge",
        "loon",
        "quantumult",
        "tun0",
        "tun1",
        "tun2",
        "tun3",
        "utun",
        "tap-windows",
        "tap0",
        "meta",
    ];
    TUN_KEYWORDS.iter().any(|k| lower.contains(k)) || lower == "tun" || lower == "tap"
}

/// 容器、虚拟机桥接与非真实物理上网网卡
pub fn is_container_or_virtual_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    const VIRTUAL_KEYWORDS: &[&str] = &[
        "docker",
        "veth",
        "br-",
        "wsl",
        "vboxnet",
        "vmnet",
        "virbr",
        "podman",
        "hyper-v",
        "default switch",
        "cni0",
        "flannel",
        "calico",
        "loopback",
        "teredo",
        "isatap",
        "bluetooth",
        "virtualbox",
        "vmware",
        "npcap",
    ];
    VIRTUAL_KEYWORDS.iter().any(|k| lower.contains(k))
}

fn is_usable_unicast(ip: IpAddr) -> bool {
    let ip = ip.to_canonical();
    if is_fake_ip(ip) || ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    match ip {
        IpAddr::V4(v4) => !v4.is_link_local() && !v4.is_broadcast(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) != 0xfe80,
    }
}

/// 生成给用户的 DIRECT 规则提示
pub fn build_direct_rules(server: &str) -> Vec<String> {
    let host = server
        .rsplit_once(':')
        .map(|(h, _)| h)
        .unwrap_or(server)
        .trim_matches(['[', ']']);
    let mut rules = vec!["PROCESS-NAME,airhand.exe,DIRECT".to_string()];
    if !host.is_empty() {
        if host.parse::<IpAddr>().is_ok() {
            rules.push(format!("IP-CIDR,{host}/32,DIRECT"));
        } else {
            rules.push(format!("DOMAIN,{host},DIRECT"));
        }
    }
    rules.push("IP-CIDR,192.168.0.0/16,DIRECT".to_string());
    rules
}

/// 默认网关信息：接口索引 -> 最小路由 metric
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GatewayMetric {
    pub has_v4_gw: bool,
    pub has_v6_gw: bool,
    pub metric: u32,
}

/// 查询具有默认路由（0.0.0.0/0 或 ::/0）的接口索引及其路由 metric。
#[cfg(windows)]
fn default_gateway_interfaces() -> HashMap<u32, GatewayMetric> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        FreeMibTable, GetIpForwardTable2, MIB_IPFORWARD_TABLE2,
    };
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC};

    let mut out: HashMap<u32, GatewayMetric> = HashMap::new();
    let mut table: *mut MIB_IPFORWARD_TABLE2 = std::ptr::null_mut();
    let status = unsafe { GetIpForwardTable2(AF_UNSPEC, &mut table) };
    if status != 0 || table.is_null() {
        return out;
    }
    unsafe {
        let count = (*table).NumEntries as usize;
        let rows = std::slice::from_raw_parts((*table).Table.as_ptr(), count);
        for row in rows {
            if row.DestinationPrefix.PrefixLength != 0 {
                continue;
            }
            let family = row.DestinationPrefix.Prefix.si_family;
            let (is_v4, is_v6, has_nexthop) = if family == AF_INET {
                let nh = Ipv4Addr::from(u32::from_be(row.NextHop.Ipv4.sin_addr.S_un.S_addr));
                (true, false, !nh.is_unspecified())
            } else if family == AF_INET6 {
                let nh = std::net::Ipv6Addr::from(row.NextHop.Ipv6.sin6_addr.u.Byte);
                (false, true, !nh.is_unspecified())
            } else {
                continue;
            };
            // On-link 默认路由（如 TUN 的 NextHop 0.0.0.0）也记录，但无真实网关的不算物理默认网关
            if !has_nexthop {
                continue;
            }
            let entry = out.entry(row.InterfaceIndex).or_insert(GatewayMetric {
                has_v4_gw: false,
                has_v6_gw: false,
                metric: u32::MAX,
            });
            entry.has_v4_gw |= is_v4;
            entry.has_v6_gw |= is_v6;
            entry.metric = entry.metric.min(row.Metric);
        }
        FreeMibTable(table.cast());
    }
    out
}

#[cfg(not(windows))]
fn default_gateway_interfaces() -> HashMap<u32, GatewayMetric> {
    HashMap::new()
}

/// 纯逻辑物理网卡选择与 TUN 检测（可直接单元测试）
pub(crate) fn discover_from(
    interfaces: &[Interface],
    gateways: &HashMap<u32, GatewayMetric>,
    server: &str,
) -> NicDiscovery {
    let mut tun_nic: Option<String> = None;
    let mut fake_ip_seen = false;

    for iface in interfaces.iter().filter(|i| i.is_oper_up()) {
        let ip = iface.ip();
        if is_fake_ip(ip) {
            fake_ip_seen = true;
            if tun_nic.is_none() {
                tun_nic = Some(iface.name.clone());
            }
        } else if is_tun_proxy_name(&iface.name) {
            if tun_nic.is_none() {
                tun_nic = Some(iface.name.clone());
            }
        }
    }

    // 聚合候选物理网卡（排除 TUN、容器/虚拟机、P2P 隧道、Fake-IP、不可用地址）
    struct Candidate {
        name: String,
        has_gw: bool,
        metric: u32,
        wired_bonus: u8,
        v4: Option<InterfaceRoute>,
        v6: Option<InterfaceRoute>,
    }

    let mut by_name: HashMap<String, Candidate> = HashMap::new();
    for iface in interfaces.iter().filter(|i| i.is_oper_up()) {
        if iface.is_p2p()
            || is_tun_proxy_name(&iface.name)
            || is_container_or_virtual_name(&iface.name)
        {
            continue;
        }
        let ip = iface.ip().to_canonical();
        if !is_usable_unicast(ip) {
            continue;
        }
        let Some(index) = iface.index else {
            continue;
        };
        let gw = gateways.get(&index);
        let has_gw = gw.is_some();
        let metric = gw.map_or(u32::MAX, |g| g.metric);
        let lower = iface.name.to_ascii_lowercase();
        let wired_bonus = if lower.contains("ethernet")
            || lower.contains("以太网")
            || lower.starts_with("eth")
            || lower.starts_with("enp")
            || lower.starts_with("eno")
        {
            0
        } else {
            1
        };
        let entry = by_name.entry(iface.name.clone()).or_insert(Candidate {
            name: iface.name.clone(),
            has_gw,
            metric,
            wired_bonus,
            v4: None,
            v6: None,
        });
        let route = InterfaceRoute {
            ip,
            #[cfg(any(windows, target_os = "macos"))]
            index,
        };
        if ip.is_ipv4() {
            entry.v4.get_or_insert(route);
        } else {
            entry.v6.get_or_insert(route);
        }
        entry.has_gw |= has_gw;
        entry.metric = entry.metric.min(metric);
    }

    // 排序优先级：有默认网关 > 有 IPv4 > 路由 metric 更小 > 有线优先于无线 > 名称字典序
    let best = by_name
        .into_values()
        .filter(|c| c.v4.is_some() || c.v6.is_some())
        .min_by_key(|c| (!c.has_gw, c.v4.is_none(), c.metric, c.wired_bonus, c.name.clone()));

    let physical = best.map(|c| PhysicalSelection {
        name: c.name,
        v4: c.v4,
        v6: c.v6,
    });

    let tun = tun_nic.map(|tun_name| TunProxyInfo {
        tun_nic: tun_name,
        fake_ip: fake_ip_seen,
        bypass_nic: physical.as_ref().map(|p| p.name.clone()),
        direct_rules: build_direct_rules(server),
    });

    NicDiscovery { physical, tun }
}

/// 在阻塞线程池上探测当前系统的物理网卡与 TUN 代理状态
pub(crate) async fn discover(server: &str) -> NicDiscovery {
    let server = server.to_string();
    tokio::task::spawn_blocking(move || {
        let Ok(ifaces) = if_addrs::get_if_addrs() else {
            return NicDiscovery {
                physical: None,
                tun: None,
            };
        };
        let gws = default_gateway_interfaces();
        discover_from(&ifaces, &gws, &server)
    })
    .await
    .unwrap_or(NicDiscovery {
        physical: None,
        tun: None,
    })
}

/// 当系统 DNS 返回 Fake-IP（198.18.0.0/15）时，通过物理网卡直连公共 DNS 做最小 RFC 1035 A 记录解析，
/// 拿到中转服务器的真实公网 IP，彻底绕过代理 Fake-IP 劫持。
pub(crate) async fn resolve_a_over_interface(
    host: &str,
    port: u16,
    route: InterfaceRoute,
) -> Vec<SocketAddr> {
    if host.is_empty() || host.parse::<IpAddr>().is_ok() {
        return Vec::new();
    }
    let host = host.to_string();
    tokio::task::spawn_blocking(move || resolve_a_blocking(&host, port, route))
        .await
        .unwrap_or_default()
}

fn resolve_a_blocking(host: &str, port: u16, route: InterfaceRoute) -> Vec<SocketAddr> {
    let Ok(sock) = crate::udp::bind_interface(route) else {
        return Vec::new();
    };
    let _ = sock.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = sock.set_write_timeout(Some(Duration::from_millis(500)));
    let txid: u16 = rand::random();
    let Some(query) = build_dns_a_query(host, txid) else {
        return Vec::new();
    };
    const DNS_SERVERS: [SocketAddr; 3] = [
        SocketAddr::new(IpAddr::V4(Ipv4Addr::new(223, 5, 5, 5)), 53),
        SocketAddr::new(IpAddr::V4(Ipv4Addr::new(119, 29, 29, 29)), 53),
        SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)), 53),
    ];
    for dns in DNS_SERVERS {
        if sock.send_to(&query, dns).is_err() {
            continue;
        }
        let mut buf = [0u8; 512];
        if let Ok((n, _)) = sock.recv_from(&mut buf) {
            let ips = parse_dns_a_response(&buf[..n], txid);
            let real: Vec<SocketAddr> = ips
                .into_iter()
                .filter(|ip| !is_fake_ip(IpAddr::V4(*ip)) && !ip.is_unspecified())
                .map(|ip| SocketAddr::new(IpAddr::V4(ip), port))
                .collect();
            if !real.is_empty() {
                debug!(%host, %dns, addrs = ?real, "resolved real relay IP over physical NIC bypassing Fake-IP");
                return real;
            }
        }
    }
    Vec::new()
}

fn build_dns_a_query(host: &str, txid: u16) -> Option<Vec<u8>> {
    let mut pkt = Vec::with_capacity(64);
    pkt.extend_from_slice(&txid.to_be_bytes());
    pkt.extend_from_slice(&0x0100u16.to_be_bytes()); // standard recursive query
    pkt.extend_from_slice(&1u16.to_be_bytes()); // QDCOUNT = 1
    pkt.extend_from_slice(&[0; 6]); // AN/NS/AR = 0
    for label in host.trim_end_matches('.').split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        pkt.push(label.len() as u8);
        pkt.extend_from_slice(label.as_bytes());
    }
    pkt.push(0);
    pkt.extend_from_slice(&1u16.to_be_bytes()); // QTYPE = A
    pkt.extend_from_slice(&1u16.to_be_bytes()); // QCLASS = IN
    Some(pkt)
}

fn parse_dns_a_response(buf: &[u8], expected_txid: u16) -> Vec<Ipv4Addr> {
    if buf.len() < 12 {
        return Vec::new();
    }
    let txid = u16::from_be_bytes([buf[0], buf[1]]);
    if txid != expected_txid {
        return Vec::new();
    }
    let qdcount = u16::from_be_bytes([buf[4], buf[5]]) as usize;
    let ancount = u16::from_be_bytes([buf[6], buf[7]]) as usize;
    let mut pos = 12usize;
    for _ in 0..qdcount {
        pos = match skip_dns_name(buf, pos) {
            Some(p) if p + 4 <= buf.len() => p + 4,
            _ => return Vec::new(),
        };
    }
    let mut out = Vec::new();
    for _ in 0..ancount {
        pos = match skip_dns_name(buf, pos) {
            Some(p) if p + 10 <= buf.len() => p,
            _ => break,
        };
        let rtype = u16::from_be_bytes([buf[pos], buf[pos + 1]]);
        let rclass = u16::from_be_bytes([buf[pos + 2], buf[pos + 3]]);
        let rdlen = u16::from_be_bytes([buf[pos + 8], buf[pos + 9]]) as usize;
        pos += 10;
        if pos + rdlen > buf.len() {
            break;
        }
        if rtype == 1 && rclass == 1 && rdlen == 4 {
            out.push(Ipv4Addr::new(
                buf[pos],
                buf[pos + 1],
                buf[pos + 2],
                buf[pos + 3],
            ));
        }
        pos += rdlen;
    }
    out
}

fn skip_dns_name(buf: &[u8], mut pos: usize) -> Option<usize> {
    let mut steps = 0;
    while pos < buf.len() && steps < 128 {
        steps += 1;
        let len = buf[pos];
        if len == 0 {
            return Some(pos + 1);
        }
        if len & 0xC0 == 0xC0 {
            return (pos + 2 <= buf.len()).then_some(pos + 2);
        }
        pos += 1 + len as usize;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use if_addrs::{IfAddr, IfOperStatus, Ifv4Addr};

    fn v4_iface(name: &str, ip: &str, index: u32, p2p: bool) -> Interface {
        Interface {
            name: name.to_owned(),
            addr: IfAddr::V4(Ifv4Addr {
                ip: ip.parse().unwrap(),
                netmask: Ipv4Addr::new(255, 255, 255, 0),
                prefixlen: 24,
                broadcast: None,
            }),
            index: Some(index),
            oper_status: IfOperStatus::Up,
            is_p2p: p2p,
            #[cfg(windows)]
            adapter_name: name.to_owned(),
        }
    }

    #[test]
    fn excludes_tun_fake_ip_and_selects_physical_gateway_nic() {
        let ifaces = vec![
            v4_iface("Mihomo", "198.18.0.1", 99, false),
            v4_iface("vEthernet (WSL)", "172.25.0.1", 50, false),
            v4_iface("WLAN", "192.168.1.50", 12, false),
            v4_iface("Ethernet", "192.168.1.20", 7, false),
        ];
        let mut gws = HashMap::new();
        gws.insert(
            12,
            GatewayMetric {
                has_v4_gw: true,
                has_v6_gw: false,
                metric: 35,
            },
        );
        gws.insert(
            7,
            GatewayMetric {
                has_v4_gw: true,
                has_v6_gw: false,
                metric: 15,
            },
        );

        let d = discover_from(&ifaces, &gws, "relay.airhand.dev:4433");
        let phys = d.physical.expect("should select physical NIC");
        assert_eq!(phys.name, "Ethernet");
        assert_eq!(phys.v4.unwrap().ip, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20)));

        let tun = d.tun.expect("should detect Mihomo TUN");
        assert_eq!(tun.tun_nic, "Mihomo");
        assert!(tun.fake_ip);
        assert_eq!(tun.bypass_nic.as_deref(), Some("Ethernet"));
        assert!(tun.direct_rules.iter().any(|r| r.contains("airhand.exe")));
        assert!(tun.direct_rules.iter().any(|r| r.contains("relay.airhand.dev")));
    }

    #[test]
    fn detects_fake_ip_range_accurately() {
        assert!(is_fake_ip("198.18.0.1".parse().unwrap()));
        assert!(is_fake_ip("198.19.255.254".parse().unwrap()));
        assert!(!is_fake_ip("198.17.0.1".parse().unwrap()));
        assert!(!is_fake_ip("198.20.0.1".parse().unwrap()));
        assert!(!is_fake_ip("192.168.1.1".parse().unwrap()));
    }

    #[test]
    fn dns_a_query_and_response_roundtrip() {
        let q = build_dns_a_query("relay.example.com", 0x1234).unwrap();
        assert_eq!(&q[0..2], &[0x12, 0x34]);
        // 构造一个包含 1 条 A 记录 (203.0.113.42) 的应答包
        let mut resp = q.clone();
        resp[2] = 0x81;
        resp[3] = 0x80;
        resp[7] = 1; // ANCOUNT = 1
        // compressed pointer to offset 12 + TYPE A + CLASS IN + TTL 60 + RDLEN 4 + IP
        resp.extend_from_slice(&[
            0xC0, 0x0C, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3C, 0x00, 0x04, 203, 0, 113,
            42,
        ]);
        let ips = parse_dns_a_response(&resp, 0x1234);
        assert_eq!(ips, vec![Ipv4Addr::new(203, 0, 113, 42)]);
        assert!(parse_dns_a_response(&resp, 0x9999).is_empty());
    }
}

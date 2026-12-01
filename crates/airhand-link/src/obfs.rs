//! QUIC Long Header（握手包）无特征伪装与 ECN 兼容工具。
//!
//! 校园网 / 企业网网关上常见两类导致「直连服务器握手超时、先用流量建连再切 Wi-Fi 却正常」的问题：
//! 1. **ECN 黑洞**：`quinn` 握手阶段默认给所有 Initial 包打上 `ECT(0)` 且超时不降级，老旧网关/防火墙直接丢包；
//! 2. **QUIC Initial DPI**：深度包检测识别 Long Header（首字节最高位 1、版本 `0x00000001`、可解出明文 TLS ClientHello/SNI/ALPN）并丢弃，
//!    而对已经建连的 1-RTT Short Header（首字节 `0x40..0x7f`、高熵随机密文）放行。
//!
//! 本模块仅在启用伪装时对 QUIC Long Header 握手包加一层 10 字节无固定魔数的随机掩码
//! （`[4B 随机 nonce (首字节固定 0x40..0x7f)][6B 校验标签][XOR 掩码载荷]`），让握手包在线路上与 1-RTT 密文包完全不可区分；
//! 进入 1-RTT 后媒体与输入数据包零开销直通，完整保留 GSO 与连接迁移。服务端自动识别明文与伪装客户端，100% 向后兼容。

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// 掩码头部长度：4 字节随机 nonce + 6 字节校验标签（碰撞概率 2^-48）
pub const OVERHEAD: usize = 10;

const TAG_KEY: u64 = 0x51a7_29c3_8e4b_d0f1;
const STREAM_KEY: u64 = 0xa3c8_71e5_4902_6bd9;

#[inline]
fn mix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

#[inline]
fn tag_for(nonce: [u8; 4]) -> [u8; 6] {
    let h = mix64(TAG_KEY ^ u32::from_le_bytes(nonce) as u64).to_le_bytes();
    [h[0], h[1], h[2], h[3], h[4], h[5]]
}

#[inline]
fn xor_keystream(nonce: [u8; 4], data: &mut [u8]) {
    let base = STREAM_KEY ^ ((u32::from_le_bytes(nonce) as u64) << 32);
    for (idx, chunk) in data.chunks_mut(8).enumerate() {
        let ks = mix64(base ^ idx as u64).to_le_bytes();
        for (b, k) in chunk.iter_mut().zip(ks.iter()) {
            *b ^= *k;
        }
    }
}

fn next_nonce() -> [u8; 4] {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos() as u64);
    let mut h = RandomState::new().build_hasher();
    h.write_u64(seq);
    h.write_u64(nanos);
    let mut nonce = (mix64(h.finish()) as u32).to_le_bytes();
    // 强制首字节落在 0x40..0x7f：与 QUIC 1-RTT Short Header 相同，既规避 Long Header DPI，又与 STUN (0x00..0x3f) 零冲突
    nonce[0] = 0x40 | (nonce[0] & 0x3f);
    nonce
}

/// 判断是否是 QUIC Long Header 包（Initial / 0-RTT / Handshake / Retry，首字节 bit 7 为 1）
#[inline]
pub fn is_long_header(pkt: &[u8]) -> bool {
    !pkt.is_empty() && (pkt[0] & 0x80) != 0
}

/// 将 QUIC Long Header 握手包伪装成 `0x40..0x7f` 开头的高熵 UDP 载荷
pub fn mask_long_header(plain: &[u8]) -> Vec<u8> {
    let nonce = next_nonce();
    let tag = tag_for(nonce);
    let mut out = Vec::with_capacity(OVERHEAD + plain.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&tag);
    out.extend_from_slice(plain);
    xor_keystream(nonce, &mut out[OVERHEAD..]);
    out
}

/// 尝试原地解开掩码：命中 6 字节校验标签时将原始载荷移至 `buf[..plain_len]` 并返回 `Some(plain_len)`；
/// 普通 QUIC（明文 Long Header 或 1-RTT Short Header）与 STUN/打洞包在纳秒级返回 `None`。
#[inline]
pub fn unmask_in_place(buf: &mut [u8]) -> Option<usize> {
    if buf.len() <= OVERHEAD || (buf[0] & 0xc0) != 0x40 {
        return None;
    }
    let nonce = [buf[0], buf[1], buf[2], buf[3]];
    if buf[4..OVERHEAD] != tag_for(nonce) {
        return None;
    }
    let plain_len = buf.len() - OVERHEAD;
    buf.copy_within(OVERHEAD.., 0);
    xor_keystream(nonce, &mut buf[..plain_len]);
    Some(plain_len)
}

/// 规范化 IPv4-mapped IPv6 地址（`::ffff:a.b.c.d` → `a.b.c.d`），确保双栈 socket 与单栈地址一致匹配
#[inline]
pub fn canonical_addr(addr: SocketAddr) -> SocketAddr {
    match addr {
        SocketAddr::V6(v6) => match v6.ip().to_ipv4_mapped() {
            Some(v4) => SocketAddr::new(IpAddr::V4(v4), v6.port()),
            None => addr,
        },
        v4 => v4,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_hides_quic_long_header_signature() {
        // 构造典型 QUIC v1 Initial 包头：0xc3 + version 0x00000001 + 1200 字节负载
        let mut plain = vec![0u8; 1200];
        plain[0] = 0xc3;
        plain[1..5].copy_from_slice(&[0x00, 0x00, 0x00, 0x01]);
        plain[5..12].copy_from_slice(b"airhand");
        assert!(is_long_header(&plain));

        let mut wire = mask_long_header(&plain);
        assert_eq!(wire.len(), plain.len() + OVERHEAD);
        // 伪装后首字节落在 0x40..0x7f，看起来像普通 1-RTT Short Header，不含 QUIC v1 版本号和明文特征
        assert_eq!(wire[0] & 0xc0, 0x40);
        assert!(!is_long_header(&wire));
        assert_ne!(&wire[1..5], &[0x00, 0x00, 0x00, 0x01]);
        assert!(!wire.windows(7).any(|w| w == b"airhand"));

        let got = unmask_in_place(&mut wire).expect("must unmask valid masked packet");
        assert_eq!(got, plain.len());
        assert_eq!(&wire[..got], &plain[..]);
    }

    #[test]
    fn plain_packets_are_never_touched() {
        let mut long_hdr = vec![0xc3, 0x00, 0x00, 0x00, 0x01, 1, 2, 3, 4, 5, 6, 7];
        assert!(unmask_in_place(&mut long_hdr).is_none());

        let mut short_hdr = vec![0x42; 64];
        assert!(unmask_in_place(&mut short_hdr).is_none());

        let mut stun = vec![0x01, 0x01, 0x00, 0x0c, 0x21, 0x12, 0xa4, 0x42, 0, 0, 0, 0];
        assert!(unmask_in_place(&mut stun).is_none());

        let mut punch = vec![0, b'a', b'h', b'p'];
        assert!(unmask_in_place(&mut punch).is_none());
    }

    #[test]
    fn different_calls_produce_distinct_wire_bytes() {
        let plain = vec![0xc3; 64];
        let a = mask_long_header(&plain);
        let b = mask_long_header(&plain);
        assert_ne!(a, b);
    }
}

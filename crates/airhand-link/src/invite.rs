//! 服务器配置邀请码（`airhand://server?...`）的统一编解码与校验。
//!
//! 服务端、桌面客户端和移动端共用这一份实现，保证各端对地址、指纹和节点名称的解析规则完全一致：
//! * 标准 URI：`airhand://server?addr=relay.example.com:4433&fp=<64位小写十六进制>&name=<UTF-8百分号编码>`
//! * 宽容导入：也接受直接粘贴纯 `host:port`（降级为 `fp = ""`，由客户端按首次连接信任提示用户）
//! * 安全校验：严格检查 `host:port` 与 64 位 SHA-256 指纹；节点名称剥离控制字符并限制长度，防止配置文件注入或界面伪造。

use std::fmt;

use thiserror::Error;

/// 配置链接协议头
pub const SCHEME: &str = "airhand";
/// 节点名称最大长度（按 Unicode 标量值计）
pub const MAX_NAME_LEN: usize = 64;

/// 解析或构造服务器配置邀请码时的错误
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum InviteError {
    #[error("server address or invite code is empty")]
    Empty,
    #[error("unsupported URI scheme {0:?}: expected airhand://")]
    InvalidScheme(String),
    #[error("unsupported invite target {0:?}: expected airhand://server?...")]
    InvalidTarget(String),
    #[error("invite URI is missing the `addr` parameter")]
    MissingAddr,
    #[error("invalid server address {0:?}: expected host:port")]
    InvalidAddr(String),
    #[error("invalid server certificate fingerprint: {0}")]
    InvalidFingerprint(String),
    #[error("invalid percent-encoding in invite URI")]
    InvalidPercentEncoding,
}

/// 一条经过校验和规范化的中转服务器配置
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerInvite {
    /// 规范化后的 `host:port`（主机名小写，IPv6 带方括号，端口 1..=65535）
    pub addr: String,
    /// 规范化后的 64 位小写十六进制 SHA-256 指纹；空字符串表示未固定指纹（TOFU）
    pub fp: String,
    /// 可选节点显示名称（已去除控制字符与首尾空白，长度 ≤ [`MAX_NAME_LEN`]）
    pub name: Option<String>,
}

impl ServerInvite {
    /// 校验并构造一条规范化的服务器配置
    pub fn new(addr: &str, fp: &str, name: Option<&str>) -> Result<Self, InviteError> {
        let addr = normalize_addr(addr)?;
        let fp = normalize_fingerprint(fp)?;
        let name = name.and_then(sanitize_name);
        Ok(Self { addr, fp, name })
    }

    /// 宽容解析用户输入：支持 `airhand://server?...` 或纯 `host:port`
    pub fn parse(input: &str) -> Result<Self, InviteError> {
        let raw = input.trim();
        if raw.is_empty() {
            return Err(InviteError::Empty);
        }

        if let Some(sep) = raw.find("://") {
            let scheme = &raw[..sep];
            if !scheme.eq_ignore_ascii_case(SCHEME) {
                return Err(InviteError::InvalidScheme(scheme.to_string()));
            }
            return parse_uri_body(&raw[sep + 3..]);
        }

        // 兜底：允许用户直接粘贴纯 `host:port`
        let addr = normalize_addr(raw)?;
        Ok(Self {
            addr,
            fp: String::new(),
            name: None,
        })
    }

    /// 编码为标准 `airhand://server?...` URI
    pub fn to_uri(&self) -> String {
        let mut out = format!("{SCHEME}://server?addr={}", percent_encode(&self.addr));
        if !self.fp.is_empty() {
            out.push_str("&fp=");
            out.push_str(&self.fp);
        }
        if let Some(name) = &self.name {
            out.push_str("&name=");
            out.push_str(&percent_encode(name));
        }
        out
    }
}

impl fmt::Display for ServerInvite {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_uri())
    }
}

/// 校验并规范化中转服务器地址 `host:port`（主机名转小写，端口须为 1..=65535）
pub fn normalize_addr(raw: &str) -> Result<String, InviteError> {
    let s = raw.trim();
    if s.is_empty() {
        return Err(InviteError::Empty);
    }
    if s.chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '/' | '?' | '#' | '@'))
        || s.contains("://")
    {
        return Err(InviteError::InvalidAddr(s.to_string()));
    }

    let (host, port_str) = if let Some(rest) = s.strip_prefix('[') {
        let close = rest
            .find(']')
            .ok_or_else(|| InviteError::InvalidAddr(s.to_string()))?;
        let ipv6_str = &rest[..close];
        let after = &rest[close + 1..];
        let port_str = after
            .strip_prefix(':')
            .ok_or_else(|| InviteError::InvalidAddr(s.to_string()))?;
        if ipv6_str.parse::<std::net::Ipv6Addr>().is_err() {
            return Err(InviteError::InvalidAddr(s.to_string()));
        }
        (format!("[{}]", ipv6_str.to_ascii_lowercase()), port_str)
    } else {
        let colon = s
            .rfind(':')
            .ok_or_else(|| InviteError::InvalidAddr(s.to_string()))?;
        let host = &s[..colon];
        let port_str = &s[colon + 1..];
        // 未带方括号的主机部分不能再含冒号（例如裸 IPv6）
        if host.is_empty() || host.contains(':') {
            return Err(InviteError::InvalidAddr(s.to_string()));
        }
        if !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        {
            return Err(InviteError::InvalidAddr(s.to_string()));
        }
        (host.to_ascii_lowercase(), port_str)
    };

    if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err(InviteError::InvalidAddr(s.to_string()));
    }
    let port: u16 = port_str
        .parse()
        .ok()
        .filter(|&p| p > 0)
        .ok_or_else(|| InviteError::InvalidAddr(s.to_string()))?;

    Ok(format!("{host}:{port}"))
}

/// 校验并规范化证书 SHA-256 指纹：允许 `:` 或空白分隔，空字符串表示 TOFU，非空须为 64 位十六进制
pub fn normalize_fingerprint(raw: &str) -> Result<String, InviteError> {
    if let Some(c) = raw
        .chars()
        .find(|c| !c.is_ascii_hexdigit() && *c != ':' && !c.is_ascii_whitespace())
    {
        return Err(InviteError::InvalidFingerprint(format!(
            "unexpected character {c:?}, expected 64 hex digits"
        )));
    }
    let hex: String = raw
        .chars()
        .filter(char::is_ascii_hexdigit)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if hex.is_empty() {
        return Ok(String::new());
    }
    if hex.len() != 64 {
        return Err(InviteError::InvalidFingerprint(format!(
            "expected 64 hex digits, got {}",
            hex.len()
        )));
    }
    Ok(hex)
}

/// 清洗节点显示名称：移除控制字符与首尾空白，截断到 [`MAX_NAME_LEN`] 个字符
pub fn sanitize_name(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_NAME_LEN)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn parse_uri_body(body: &str) -> Result<ServerInvite, InviteError> {
    // 忽略可能附带的 `#fragment`
    let body = body.split('#').next().unwrap_or(body);
    let (target, query) = match body.split_once('?') {
        Some((t, q)) => (t, q),
        None => (body, ""),
    };
    let target_trimmed = target.trim_end_matches('/');
    if !target_trimmed.eq_ignore_ascii_case("server") {
        return Err(InviteError::InvalidTarget(target.to_string()));
    }

    let mut addr: Option<String> = None;
    let mut fp = String::new();
    let mut name: Option<String> = None;

    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        let key = percent_decode(k)?;
        let val = percent_decode(v)?;
        match key.as_str() {
            "addr" => addr = Some(val),
            "fp" => fp = val,
            "name" => name = Some(val),
            _ => {}
        }
    }

    let addr = addr.ok_or(InviteError::MissingAddr)?;
    ServerInvite::new(&addr, &fp, name.as_deref())
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b':') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(hex_upper(b >> 4));
            out.push(hex_upper(b & 0x0f));
        }
    }
    out
}

fn hex_upper(n: u8) -> char {
    match n {
        0..=9 => (b'0' + n) as char,
        10..=15 => (b'A' + (n - 10)) as char,
        _ => unreachable!(),
    }
}

fn percent_decode(s: &str) -> Result<String, InviteError> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                if i + 2 >= bytes.len() {
                    return Err(InviteError::InvalidPercentEncoding);
                }
                let hi = from_hex(bytes[i + 1]).ok_or(InviteError::InvalidPercentEncoding)?;
                let lo = from_hex(bytes[i + 2]).ok_or(InviteError::InvalidPercentEncoding)?;
                out.push((hi << 4) | lo);
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| InviteError::InvalidPercentEncoding)
}

fn from_hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_FP: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn round_trip_full_invite_with_unicode_name() {
        let inv = ServerInvite::new(
            "Relay.Example.COM:4433",
            "01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF",
            Some("  Kai 的主节点 & 测试=1  "),
        )
        .unwrap();

        assert_eq!(inv.addr, "relay.example.com:4433");
        assert_eq!(inv.fp, SAMPLE_FP);
        assert_eq!(inv.name.as_deref(), Some("Kai 的主节点 & 测试=1"));

        let uri = inv.to_uri();
        assert!(uri.starts_with("airhand://server?addr=relay.example.com:4433&fp="));
        let parsed = ServerInvite::parse(&uri).unwrap();
        assert_eq!(parsed, inv);
    }

    #[test]
    fn round_trip_ipv6_and_tofu() {
        let inv = ServerInvite::new("[2001:DB8::1]:4433", "", None).unwrap();
        assert_eq!(inv.addr, "[2001:db8::1]:4433");
        assert_eq!(inv.fp, "");
        assert_eq!(inv.name, None);

        let uri = inv.to_uri();
        assert_eq!(ServerInvite::parse(&uri).unwrap(), inv);
    }

    #[test]
    fn parses_plain_host_port_fallback() {
        let parsed = ServerInvite::parse("  203.0.113.10:4433  ").unwrap();
        assert_eq!(parsed.addr, "203.0.113.10:4433");
        assert_eq!(parsed.fp, "");
        assert_eq!(parsed.name, None);
    }

    #[test]
    fn sanitizes_control_chars_and_truncates_long_name() {
        let long = format!("line1\r\nline2\t{}", "测".repeat(80));
        let inv = ServerInvite::new("relay.example.com:4433", SAMPLE_FP, Some(&long)).unwrap();
        let name = inv.name.unwrap();
        assert!(!name.chars().any(char::is_control));
        assert_eq!(name.chars().count(), MAX_NAME_LEN);
    }

    #[test]
    fn rejects_invalid_inputs() {
        assert_eq!(ServerInvite::parse("   "), Err(InviteError::Empty));
        assert!(matches!(
            ServerInvite::parse("https://relay.example.com:4433"),
            Err(InviteError::InvalidScheme(_))
        ));
        assert!(matches!(
            ServerInvite::parse("airhand://other?addr=relay.example.com:4433"),
            Err(InviteError::InvalidTarget(_))
        ));
        assert_eq!(
            ServerInvite::parse("airhand://server?fp="),
            Err(InviteError::MissingAddr)
        );
        assert!(matches!(
            ServerInvite::parse("airhand://server?addr=relay.example.com:0"),
            Err(InviteError::InvalidAddr(_))
        ));
        assert!(matches!(
            ServerInvite::parse("airhand://server?addr=relay.example.com:99999"),
            Err(InviteError::InvalidAddr(_))
        ));
        assert!(matches!(
            ServerInvite::parse("airhand://server?addr=2001:db8::1:4433"),
            Err(InviteError::InvalidAddr(_))
        ));
        assert!(matches!(
            ServerInvite::parse("airhand://server?addr=relay.example.com:4433&fp=deadbeef"),
            Err(InviteError::InvalidFingerprint(_))
        ));
        assert_eq!(
            ServerInvite::parse("airhand://server?addr=relay.example.com:4433&name=%ZZ"),
            Err(InviteError::InvalidPercentEncoding)
        );
    }
}

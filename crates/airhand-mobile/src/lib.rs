//! Airhand 的手机核心：Android（JNI，`android/native`）和 iOS（C ABI，`ios/native`）共用。
//!
//! * [`ctl`]：控制端（看 / 操作别的设备），包装 `airhand_link` 的控制端服务；
//! * [`host`]：被控端（手机被别人看 / 操作）：网络部分在这里，采集、编码、注入输入在各平台自己那边；
//! * 数据交换尽量简单：命令和事件是 JSON 字符串，画面 / 声音是字节。核心不回调界面：
//!   界面的线程用 `poll*` 阻塞地取（见 [`queue`]）。

pub mod ctl;
pub mod files;
pub mod host;
pub mod queue;
pub mod rt;
mod session_queue;
pub use session_queue::PopIntoResult;

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn unhex<const N: usize>(s: &str) -> Option<[u8; N]> {
    let s = s.trim();
    if s.len() != N * 2 {
        return None;
    }
    let mut out = [0u8; N];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}


/// 解析 `airhand://server?...` 配置码或纯 `host:port`，返回统一 JSON 给 Android/iOS。
/// 成功：`{"ok":true,"addr":"...","fp":"...","name":"..."|null,"uri":"..."}`
/// 失败：`{"ok":false,"error":"..."}`
pub fn parse_server_invite_json(input: &str) -> String {
    match airhand_link::invite::ServerInvite::parse(input) {
        Ok(inv) => serde_json::json!({
            "ok": true,
            "addr": inv.addr,
            "fp": inv.fp,
            "name": inv.name,
            "uri": inv.to_uri(),
        })
        .to_string(),
        Err(e) => serde_json::json!({
            "ok": false,
            "error": e.to_string(),
        })
        .to_string(),
    }
}

/// 生成标准 `airhand://server?...` 配置码，返回统一 JSON 给 Android/iOS。
pub fn format_server_invite_json(addr: &str, fp: &str, name: Option<&str>) -> String {
    match airhand_link::invite::ServerInvite::new(addr, fp, name) {
        Ok(inv) => serde_json::json!({
            "ok": true,
            "addr": inv.addr,
            "fp": inv.fp,
            "name": inv.name,
            "uri": inv.to_uri(),
        })
        .to_string(),
        Err(e) => serde_json::json!({
            "ok": false,
            "error": e.to_string(),
        })
        .to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_roundtrip() {
        let b = [0u8, 1, 0xab, 0xff];
        assert_eq!(hex(&b), "0001abff");
        assert_eq!(unhex::<4>("0001abff"), Some(b));
        assert_eq!(unhex::<4>("0001ABFF"), Some(b));
        assert_eq!(unhex::<4>("0001ab"), None);
        assert_eq!(unhex::<2>("zzzz"), None);
    }

    #[test]
    fn mobile_invite_json_roundtrip() {
        let fp = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let formatted = format_server_invite_json("Relay.Example.com:4433", fp, Some("我的节点"));
        let v: serde_json::Value = serde_json::from_str(&formatted).unwrap();
        assert_eq!(v["ok"], true);
        let uri = v["uri"].as_str().unwrap();

        let parsed = parse_server_invite_json(uri);
        let pv: serde_json::Value = serde_json::from_str(&parsed).unwrap();
        assert_eq!(pv["ok"], true);
        assert_eq!(pv["addr"], "relay.example.com:4433");
        assert_eq!(pv["fp"], fp);
        assert_eq!(pv["name"], "我的节点");

        let bad = parse_server_invite_json("https://bad.example.com");
        let bv: serde_json::Value = serde_json::from_str(&bad).unwrap();
        assert_eq!(bv["ok"], false);
    }
}

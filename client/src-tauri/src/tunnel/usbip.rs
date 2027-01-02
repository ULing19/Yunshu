//! 跨平台 USB 外设枚举与标准开源 USB/IP（`usbipd-win` / `usbip-win2` / Linux `usbip`）集成。
//!
//! - 服务端（共享本机 USB 外设给对端）：Windows 集成微软生态开源 `usbipd-win`，Linux 集成内核 `usbip`；
//! - 客户端（把对端或 Android OTG 的 USB 外设原生挂载为本机 USB 设备）：Windows 集成 `usbip-win2`，Linux 集成内核 `vhci-hcd` (`usbip`)；
//! - 未安装驱动时仍可完整枚举外设列表、给出明确的一键安装命令，且所有串口/烧录板无需任何驱动即可直接走内置 RFC 2217 / PTY 桥。

use std::process::Command;

use airhand_proto::remote::UsbDeviceInfo;
use anyhow::{Result, bail};
use tracing::info;

use super::serial::{extract_vid_pid, identify_chip};

pub const USBIP_DEFAULT_PORT: u16 = 3240;

/// Decode console output bytes cleanly: UTF-8 first, then Windows OEM/ACP codepage
/// (fixes GBK/CP936 mojibake from `usbipd.exe` and localized system tools).
pub(crate) fn decode_console_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.strip_prefix('\u{feff}').unwrap_or(s).to_string();
    }
    #[cfg(windows)]
    {
        use windows::Win32::Globalization::{
            CP_ACP, CP_OEMCP, MB_ERR_INVALID_CHARS, MultiByteToWideChar,
        };
        for cp in [CP_OEMCP, CP_ACP] {
            let needed = unsafe { MultiByteToWideChar(cp, MB_ERR_INVALID_CHARS, bytes, None) };
            if needed > 0 {
                let mut wide = vec![0u16; needed as usize];
                let written = unsafe {
                    MultiByteToWideChar(cp, MB_ERR_INVALID_CHARS, bytes, Some(&mut wide))
                };
                if written > 0 {
                    let s = String::from_utf16_lossy(&wide[..written as usize]);
                    return s.strip_prefix('\u{feff}').unwrap_or(&s).to_string();
                }
            }
        }
    }
    let s = String::from_utf8_lossy(bytes);
    s.strip_prefix('\u{feff}').unwrap_or(&s).to_string()
}

fn sanitize_device_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c == '\u{0}' || c.is_control() { ' ' } else { c })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn run_quiet(bin: &str, args: &[&str]) -> Option<(bool, String, String)> {
    let mut cmd = Command::new(bin);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok()?;
    Some((
        out.status.success(),
        decode_console_bytes(&out.stdout),
        decode_console_bytes(&out.stderr),
    ))
}

/// 查找 Windows `usbipd-win` 可执行文件
#[cfg(windows)]
fn usbipd_bin() -> Option<String> {
    if run_quiet("usbipd", &["--version"]).is_some_and(|(ok, _, _)| ok) {
        return Some("usbipd".into());
    }
    for cand in [
        r"C:\Program Files\usbipd-win\usbipd.exe",
        r"C:\Program Files (x86)\usbipd-win\usbipd.exe",
    ] {
        if std::path::Path::new(cand).exists() {
            return Some(cand.into());
        }
    }
    None
}

/// 查找 Windows `usbip-win2` 客户端可执行文件（不依赖 `version` 子命令退出码，优先检测标准安装路径与 PATH）
#[cfg(windows)]
fn usbip_client_bin() -> Option<String> {
    for cand in [
        r"C:\Program Files\USBip\usbip.exe",
        r"C:\Program Files\usbip-win2\usbip.exe",
        r"C:\Program Files (x86)\USBip\usbip.exe",
        r"C:\Program Files (x86)\usbip-win2\usbip.exe",
    ] {
        if std::path::Path::new(cand).exists() {
            return Some(cand.into());
        }
    }
    if let Some((true, stdout, _)) = run_quiet("where", &["usbip"])
        && let Some(first) = stdout.lines().map(str::trim).find(|l| !l.is_empty())
    {
        return Some(first.to_string());
    }
    None
}

/// 通过 UAC 提权执行 Windows 命令（用于 `usbipd bind` / `usbip attach` 需要管理员权限的场景）
#[cfg(windows)]
fn run_elevated_windows(exe: &str, args: &[&str]) -> bool {
    let escaped_exe = exe.replace('\'', "''");
    let escaped_args: Vec<String> = args
        .iter()
        .map(|a| format!("'{}'", a.replace('\'', "''")))
        .collect();
    let script = format!(
        "$p = Start-Process -FilePath '{escaped_exe}' -ArgumentList @({}) -Verb RunAs -WindowStyle Hidden -PassThru -Wait; if ($p) {{ exit $p.ExitCode }} else {{ exit 1 }}",
        escaped_args.join(",")
    );
    run_quiet("powershell", &["-NoProfile", "-NonInteractive", "-Command", &script])
        .is_some_and(|(ok, _, _)| ok)
}

/// 一键安装开源 USB/IP 驱动（Windows `usbipd-win` 服务端 / `usbip-win2` 客户端）
pub fn install_usbip_driver(role: &str) -> Result<String> {
    #[cfg(windows)]
    {
        let (pkg_id, display, fallback_url) = match role {
            "server" => (
                "dorssel.usbipd-win",
                "usbipd-win（本机共享 USB 驱动）",
                "https://github.com/dorssel/usbipd-win/releases",
            ),
            "client" => (
                "vadimgrn.usbip-win2",
                "usbip-win2（挂载远端/OTG USB 驱动）",
                "https://github.com/vadimgrn/usbip-win2/releases",
            ),
            _ => bail!("未知的驱动类型: {role}"),
        };
        let has_winget = run_quiet("winget", &["--version"]).is_some_and(|(ok, _, _)| ok);
        if !has_winget {
            let _ = run_quiet("cmd", &["/C", "start", "", fallback_url]);
            return Ok(format!(
                "当前系统未安装 winget，已打开 {display} 官方下载页，请下载安装后点击「刷新设备」。"
            ));
        }
        let ok = run_elevated_windows(
            "winget",
            &[
                "install",
                "--exact",
                "--id",
                pkg_id,
                "--accept-package-agreements",
                "--accept-source-agreements",
            ],
        );
        let ready = if role == "server" {
            usbip_server_ready()
        } else {
            usbip_client_ready()
        };
        if ready {
            Ok(format!("{display} 安装完成并已就绪！"))
        } else if ok {
            Ok(format!("{display} 安装程序已执行，若驱动刚安装完毕请点击「刷新设备」（部分环境需重启一次）。"))
        } else {
            let _ = run_quiet("cmd", &["/C", "start", "", fallback_url]);
            bail!("自动安装 {display} 未完成（可能取消了 UAC 授权或网络受限），已打开官方下载页。")
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = role;
        bail!("Linux 请在终端安装系统包：`sudo apt install usbip` 或 `linux-tools-generic`，并加载 `sudo modprobe usbip_host vhci-hcd`。")
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = role;
        bail!("macOS 无需安装 USB/IP 内核驱动：串口/开发板请直接使用免驱串口烧录（自动生成 /tmp/yunshu-tty-*），其他服务可使用内网端口转发。")
    }
}

/// 本机是否具备将 USB 外设通过 USB/IP 共享给对端的能力
pub fn usbip_server_ready() -> bool {
    #[cfg(windows)]
    {
        usbipd_bin().is_some()
    }
    #[cfg(target_os = "linux")]
    {
        run_quiet("usbip", &["version"]).is_some_and(|(ok, _, _)| ok)
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        false
    }
}

/// 本机是否具备将远端 / Android OTG 的 USB/IP 外设原生挂载到本机的能力
pub fn usbip_client_ready() -> bool {
    #[cfg(windows)]
    {
        usbip_client_bin().is_some()
    }
    #[cfg(target_os = "linux")]
    {
        run_quiet("usbip", &["version"]).is_some_and(|(ok, _, _)| ok)
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        false
    }
}

pub fn platform_name() -> String {
    if cfg!(windows) {
        "windows".into()
    } else if cfg!(target_os = "macos") {
        "mac".into()
    } else if cfg!(target_os = "linux") {
        "linux".into()
    } else {
        "other".into()
    }
}

fn classify_usb_kind(vid: u16, pid: u16, name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    // 1. Biometric / fingerprint sensors (checked early so vendor devices never misclassify)
    if matches!(vid, 0x06cb | 0x27c6 | 0x1c7a | 0x138a | 0x147e | 0x08ff)
        || lower.contains("biometric")
        || lower.contains("fingerprint")
        || lower.contains("synaptics")
        || lower.contains("goodix")
        || lower.contains("validity")
        || name.contains("指纹")
    {
        return Some("biometric".into());
    }
    // 2. Camera / video (must precede debugger/dfu so "Integrated Camera, Camera DFU Device" is video!)
    if lower.contains("camera")
        || lower.contains("webcam")
        || lower.contains("video")
        || lower.contains("capture")
        || name.contains("摄像头")
        || name.contains("摄像机")
        || name.contains("采集卡")
    {
        return Some("video".into());
    }
    // 3. Audio
    if lower.contains("audio")
        || lower.contains("microphone")
        || lower.contains("headset")
        || lower.contains("speaker")
        || lower.contains("dac")
        || name.contains("声卡")
        || name.contains("耳机")
        || name.contains("麦克风")
        || name.contains("音频")
    {
        return Some("audio".into());
    }
    // 4. Storage (covers Chinese Windows "USB 大容量存储设备")
    if lower.contains("mass storage")
        || name.contains("大容量存储")
        || name.contains("存储设备")
        || name.contains("移动硬盘")
        || lower.contains("u盘")
        || lower.contains("usb drive")
        || lower.contains("disk")
        || lower.contains("flash")
        || lower.contains("card reader")
        || name.contains("读卡器")
        || lower.contains("storage")
    {
        return Some("storage".into());
    }
    // 5. Wireless / Bluetooth / Network (covers Intel 8087 & "英特尔(R) 无线 Bluetooth(R)")
    if vid == 0x8087
        || lower.contains("bluetooth")
        || name.contains("蓝牙")
        || lower.contains("wi-fi")
        || lower.contains("wifi")
        || name.contains("无线")
        || lower.contains("ethernet")
        || lower.contains("rndis")
        || lower.contains("lan")
        || name.contains("网卡")
        || name.contains("网络适配器")
    {
        return Some("network".into());
    }
    // 6. Hardware debuggers & flashers (only match bare "dfu" when not camera/audio/bluetooth)
    let is_dfu_flasher = lower.contains("dfu")
        && !lower.contains("camera")
        && !lower.contains("audio")
        && !lower.contains("bluetooth")
        && !name.contains("摄像头")
        && !name.contains("蓝牙");
    if matches!(vid, 0x0483 | 0x1366 | 0x0d28 | 0xc251)
        || lower.contains("st-link")
        || lower.contains("stlink")
        || lower.contains("j-link")
        || lower.contains("jlink")
        || lower.contains("cmsis-dap")
        || lower.contains("daplink")
        || lower.contains("jtag")
        || lower.contains("swd")
        || lower.contains("isp")
        || is_dfu_flasher
    {
        return Some("debugger".into());
    }
    // 7. Serial / USB-TTL
    if identify_chip(Some(vid), Some(pid), name).is_some()
        || lower.contains("serial")
        || lower.contains("uart")
        || lower.contains("(com")
        || name.contains("串行")
        || name.contains("串口")
    {
        return Some("serial".into());
    }
    // 8. Phone / ADB / Fastboot
    if lower.contains("adb")
        || lower.contains("android")
        || lower.contains("fastboot")
        || lower.contains("mtp")
        || lower.contains("iphone")
        || lower.contains("ipad")
    {
        return Some("adb".into());
    }
    // 9. Printer
    if lower.contains("printer") || name.contains("打印") {
        return Some("printer".into());
    }
    // 10. Smartcard / UKey / FIDO
    if lower.contains("smart card")
        || lower.contains("smartcard")
        || lower.contains("ccid")
        || lower.contains("ukey")
        || name.contains("u盾")
        || name.contains("加密")
        || lower.contains("yubikey")
        || lower.contains("fido")
    {
        return Some("smartcard".into());
    }
    // 11. HID / Input devices (covers Chinese Windows "USB 输入设备", Logitech G502, Razer, ITE)
    if matches!(
        vid,
        0x046d | 0x1532 | 0x045e | 0x054c | 0x057e | 0x2dc8 | 0x056a | 0x048d
    ) || name.contains("输入设备")
        || lower.contains("usb input")
        || lower.contains("vhf")
        || lower.contains("gamepad")
        || lower.contains("controller")
        || lower.contains("xbox")
        || lower.contains("dualsense")
        || lower.contains("g502")
        || lower.contains("logitech")
        || lower.contains("razer")
        || lower.contains("keyboard")
        || lower.contains("mouse")
        || lower.contains("hid")
        || lower.contains("wacom")
        || name.contains("手柄")
        || name.contains("键盘")
        || name.contains("鼠标")
        || name.contains("数位板")
    {
        return Some("hid".into());
    }
    Some("usb".into())
}

/// 枚举本机连接的 USB 外设
pub fn list_usb_devices() -> Vec<UsbDeviceInfo> {
    #[cfg(windows)]
    {
        list_usb_windows()
    }
    #[cfg(target_os = "linux")]
    {
        list_usb_linux()
    }
    #[cfg(target_os = "macos")]
    {
        list_usb_macos()
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        Vec::new()
    }
}

#[cfg(windows)]
fn list_usb_windows() -> Vec<UsbDeviceInfo> {
    // 1. 优先解析 `usbipd list`（带精确 BUSID 与共享状态）
    if let Some(bin) = usbipd_bin()
        && let Some((true, stdout, _)) = run_quiet(&bin, &["list"])
    {
        let parsed = parse_usbipd_list(&stdout);
        if !parsed.is_empty() {
            return parsed;
        }
    }
    // 2. 未安装 usbipd-win 时通过 WMI 枚举当前在线 USB 外设（剔除 Root Hub / 复合控制器噪音）
    let mut out = Vec::new();
    let script = r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_PnPEntity -Filter "PNPDeviceID LIKE 'USB\\VID_%' AND Status='OK'" 2>$null | Select-Object -First 40 | ForEach-Object { "$($_.Name)`t$($_.PNPDeviceID)" }"#;
    if let Some((true, stdout, _)) = run_quiet(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", script],
    ) {
        let mut idx = 1u32;
        for line in stdout.lines() {
            let mut parts = line.split('\t');
            let name = sanitize_device_name(parts.next().unwrap_or(""));
            let pnp = parts.next().unwrap_or("").trim();
            if name.is_empty()
                || name.contains("Root Hub")
                || name.contains("Host Controller")
                || name.contains("Generic USB Hub")
                || name.contains("Composite Device")
            {
                continue;
            }
            let (Some(vid), Some(pid)) = extract_vid_pid(pnp) else {
                continue;
            };
            let kind = classify_usb_kind(vid, pid, &name);
            out.push(UsbDeviceInfo {
                busid: format!("usb-{idx}"),
                vid,
                pid,
                name,
                state: "available".into(),
                serial_port: None,
                kind,
            });
            idx += 1;
        }
    }
    out
}

/// 解析 `usbipd list` 输出表格
pub fn parse_usbipd_list(stdout: &str) -> Vec<UsbDeviceInfo> {
    let mut out = Vec::new();
    let mut in_connected = false;
    for raw in stdout.lines() {
        let line = raw.trim();
        if line.starts_with("Connected:") {
            in_connected = true;
            continue;
        }
        if line.starts_with("Persisted:") {
            break;
        }
        if !in_connected || line.is_empty() || line.starts_with("BUSID") {
            continue;
        }
        // 格式：`1-4    1a86:7523  USB-SERIAL CH340 (COM4)                        Not shared`
        let mut tokens = line.split_whitespace();
        let Some(busid) = tokens.next() else {
            continue;
        };
        if !busid.contains('-') || !busid.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            continue;
        }
        let Some(vidpid) = tokens.next() else {
            continue;
        };
        let Some((v_hex, p_hex)) = vidpid.split_once(':') else {
            continue;
        };
        let (Ok(vid), Ok(pid)) = (
            u16::from_str_radix(v_hex, 16),
            u16::from_str_radix(p_hex, 16),
        ) else {
            continue;
        };
        let rest_start = line.find(vidpid).map(|i| i + vidpid.len()).unwrap_or(0);
        let rest = line[rest_start..].trim();
        let (name_part, state) = if let Some(p) = rest.strip_suffix("Not shared") {
            (p.trim(), "available")
        } else if let Some(p) = rest.strip_suffix("Shared (forced)") {
            (p.trim(), "shared")
        } else if let Some(p) = rest.strip_suffix("Shared") {
            (p.trim(), "shared")
        } else if let Some(p) = rest.strip_suffix("Attached") {
            (p.trim(), "attached")
        } else {
            (rest, "available")
        };
        let serial_port = name_part.rfind("(COM").and_then(|s| {
            let sub = &name_part[s + 1..];
            sub.find(')').map(|e| sub[..e].to_string())
        });
        let clean_name = sanitize_device_name(name_part);
        let kind = classify_usb_kind(vid, pid, &clean_name);
        out.push(UsbDeviceInfo {
            busid: busid.to_string(),
            vid,
            pid,
            name: clean_name,
            state: state.to_string(),
            serial_port,
            kind,
        });
    }
    out
}

#[cfg(target_os = "linux")]
fn list_usb_linux() -> Vec<UsbDeviceInfo> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir("/sys/bus/usb/devices") else {
        return out;
    };
    for entry in rd.flatten() {
        let busid = entry.file_name().to_string_lossy().to_string();
        if busid.contains(':') || !busid.contains('-') {
            continue;
        }
        let base = entry.path();
        let Ok(v_str) = std::fs::read_to_string(base.join("idVendor")) else {
            continue;
        };
        let Ok(p_str) = std::fs::read_to_string(base.join("idProduct")) else {
            continue;
        };
        let (Ok(vid), Ok(pid)) = (
            u16::from_str_radix(v_str.trim(), 16),
            u16::from_str_radix(p_str.trim(), 16),
        ) else {
            continue;
        };
        let mfg = std::fs::read_to_string(base.join("manufacturer"))
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let prod = std::fs::read_to_string(base.join("product"))
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let name = format!("{mfg} {prod}").trim().to_string();
        let display = if name.is_empty() {
            format!("USB {vid:04x}:{pid:04x}")
        } else {
            name
        };
        let driver = std::fs::read_link(base.join("driver"))
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .unwrap_or_default();
        let state = if driver == "usbip-host" {
            "shared"
        } else {
            "available"
        };
        let kind = classify_usb_kind(vid, pid, &display);
        out.push(UsbDeviceInfo {
            busid,
            vid,
            pid,
            name: display,
            state: state.into(),
            serial_port: None,
            kind,
        });
    }
    out.sort_by(|a, b| a.busid.cmp(&b.busid));
    out
}

#[cfg(target_os = "macos")]
fn list_usb_macos() -> Vec<UsbDeviceInfo> {
    let mut out = Vec::new();
    let Some((true, stdout, _)) = run_quiet("ioreg", &["-p", "IOUSB", "-l", "-w", "0"]) else {
        return out;
    };
    let mut cur_name: Option<String> = None;
    let mut cur_vid: Option<u16> = None;
    let mut cur_pid: Option<u16> = None;
    let mut idx = 1u32;
    let flush = |out: &mut Vec<UsbDeviceInfo>,
                 idx: &mut u32,
                 name: &mut Option<String>,
                 vid: &mut Option<u16>,
                 pid: &mut Option<u16>| {
        if let (Some(n), Some(v), Some(p)) = (name.take(), vid.take(), pid.take()) {
            if !n.contains("Root Hub") && !n.contains("Apple Internal") {
                let kind = classify_usb_kind(v, p, &n);
                out.push(UsbDeviceInfo {
                    busid: format!("mac-{idx}"),
                    vid: v,
                    pid: p,
                    name: n,
                    state: "available".into(),
                    serial_port: None,
                    kind,
                });
                *idx += 1;
            }
        }
    };
    for line in stdout.lines() {
        let t = line.trim();
        if t.starts_with("+-o ") {
            flush(&mut out, &mut idx, &mut cur_name, &mut cur_vid, &mut cur_pid);
            let raw = t.trim_start_matches("+-o ");
            let title = raw.split('@').next().unwrap_or(raw).trim().to_string();
            cur_name = Some(title);
        } else if let Some(rest) = t.strip_prefix("\"idVendor\" = ") {
            cur_vid = rest.trim().parse::<u16>().ok();
        } else if let Some(rest) = t.strip_prefix("\"idProduct\" = ") {
            cur_pid = rest.trim().parse::<u16>().ok();
        } else if let Some(rest) = t.strip_prefix("\"USB Product Name\" = ") {
            let clean = rest.trim().trim_matches('"').to_string();
            if !clean.is_empty() {
                cur_name = Some(clean);
            }
        }
    }
    flush(&mut out, &mut idx, &mut cur_name, &mut cur_vid, &mut cur_pid);
    out
}

/// 绑定指定 USB 设备以供 USB/IP 共享（返回本机 USB/IP 服务端口 `3240`）
pub fn bind_usb_device(busid: &str) -> Result<u16> {
    #[cfg(windows)]
    {
        let Some(bin) = usbipd_bin() else {
            bail!("未检测到 usbipd-win。请先运行 `winget install --exact dorssel.usbipd-win` 后重试，或直接使用免驱串口模式。");
        };
        let Some((ok, stdout, stderr)) = run_quiet(&bin, &["bind", "--busid", busid]) else {
            bail!("无法启动 usbipd-win");
        };
        if !ok && !stderr.contains("already shared") && !stdout.contains("already shared") {
            let detail = if stderr.trim().is_empty() {
                stdout.trim()
            } else {
                stderr.trim()
            };
            let lower = detail.to_ascii_lowercase();
            // 未以管理员身份运行云枢时，自动弹出 UAC 提权完成 usbipd bind
            if lower.contains("administrator")
                || lower.contains("privilege")
                || lower.contains("access is denied")
                || lower.contains("管理员")
            {
                if run_elevated_windows(&bin, &["bind", "--busid", busid]) {
                    info!(busid, "usbipd bound local USB device via elevation");
                    return Ok(USBIP_DEFAULT_PORT);
                }
            }
            bail!("usbipd bind 失败: {detail}");
        }
        info!(busid, "usbipd bound local USB device");
        Ok(USBIP_DEFAULT_PORT)
    }
    #[cfg(target_os = "linux")]
    {
        let Some((ok, stdout, stderr)) = run_quiet("usbip", &["bind", "-b", busid]) else {
            bail!("未检测到 Linux usbip 工具，请先安装 linux-tools / usbip 包。");
        };
        if !ok && !stderr.contains("already bound") {
            let detail = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() };
            bail!("usbip bind 失败: {detail}");
        }
        Ok(USBIP_DEFAULT_PORT)
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = busid;
        bail!("当前系统暂不支持原生 USB/IP 设备级共享，请使用免驱串口/烧录透传或内网端口转发。")
    }
}

/// 解除 USB/IP 共享绑定
pub fn unbind_usb_device(busid: &str) {
    #[cfg(windows)]
    if let Some(bin) = usbipd_bin() {
        let _ = run_quiet(&bin, &["unbind", "--busid", busid]);
    }
    #[cfg(target_os = "linux")]
    {
        let _ = run_quiet("usbip", &["unbind", "-b", busid]);
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = busid;
}

/// 已挂载的 `usbip-win2` / Linux `vhci` 虚拟端口记录
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachedUsbIpPort {
    pub port: String,
    pub vid: u16,
    pub pid: u16,
    pub host: String,
    pub tcp_port: u16,
    pub busid: String,
}

/// 解析 `usbip port` 输出，提取所有已导入端口（支持 `Port 01:` + `(xxxx:yyyy)` + `-> usbip://host[:port]/busid`）
pub fn parse_usbip_ports(stdout: &str) -> Vec<AttachedUsbIpPort> {
    let mut out = Vec::new();
    let mut cur_port: Option<String> = None;
    let mut cur_vid: u16 = 0;
    let mut cur_pid: u16 = 0;
    for raw in stdout.lines() {
        let line = raw.trim();
        if line.to_ascii_lowercase().starts_with("port ")
            && let Some(p) = extract_attached_port(line)
        {
            cur_port = Some(p);
            cur_vid = 0;
            cur_pid = 0;
            continue;
        }
        let Some(ref port) = cur_port else {
            continue;
        };
        if let Some(open) = line.rfind('(')
            && let Some(close) = line[open + 1..].find(')')
        {
            let inner = &line[open + 1..open + 1 + close];
            if let Some((vh, ph)) = inner.split_once(':')
                && vh.len() == 4
                && ph.len() == 4
                && let (Ok(v), Ok(p)) = (u16::from_str_radix(vh, 16), u16::from_str_radix(ph, 16))
            {
                cur_vid = v;
                cur_pid = p;
                continue;
            }
        }
        if let Some(idx) = line.find("usbip://") {
            let rest = &line[idx + 8..];
            if let Some((authority, busid_raw)) = rest.split_once('/') {
                let busid = busid_raw.split_whitespace().next().unwrap_or("").trim();
                let (host, tcp_port) = if let Some((h, ps)) = authority.rsplit_once(':') {
                    (h.trim(), ps.trim().parse::<u16>().unwrap_or(USBIP_DEFAULT_PORT))
                } else {
                    (authority.trim(), USBIP_DEFAULT_PORT)
                };
                if !host.is_empty() && !busid.is_empty() {
                    out.push(AttachedUsbIpPort {
                        port: port.clone(),
                        vid: cur_vid,
                        pid: cur_pid,
                        host: host.to_string(),
                        tcp_port,
                        busid: busid.to_string(),
                    });
                    cur_port = None;
                }
            }
        }
    }
    out
}

/// 停止 `usbip-win2` 内核对某远端设备的后台自动重连尝试（避免拔线/取消共享后疯狂重连与重复挂载）
pub fn stop_usbip_attach_attempts(bind_host: &str, tcp_port: u16, busid: &str) {
    let host = if bind_host.trim().is_empty() {
        "127.0.0.1"
    } else {
        bind_host.trim()
    };
    #[cfg(windows)]
    if let Some(bin) = usbip_client_bin() {
        let port_s = tcp_port.to_string();
        let args = if tcp_port == USBIP_DEFAULT_PORT {
            vec!["attach", "-x", "-r", host, "-b", busid]
        } else {
            vec!["--tcp-port", &port_s, "attach", "-x", "-r", host, "-b", busid]
        };
        if let Some((ok, stdout, stderr)) = run_quiet(&bin, &args)
            && !ok
        {
            let lower = format!("{stdout} {stderr}").to_ascii_lowercase();
            if lower.contains("access") || lower.contains("privilege") || lower.contains("denied") || lower.contains("admin") {
                let _ = run_elevated_windows(&bin, &args);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (host, tcp_port, busid);
}

#[cfg(windows)]
fn list_attached_usb_ports(bin: &str) -> Vec<AttachedUsbIpPort> {
    run_quiet(bin, &["port"])
        .map(|(_, stdout, _)| parse_usbip_ports(&stdout))
        .unwrap_or_default()
}

/// 卸载所有与 `(bind_host, tcp_port, busid)` 匹配的本地回环虚拟端口，并停止自动重连
pub fn detach_matching_usb_ports(bind_host: &str, tcp_port: u16, busid: &str) {
    let host = if bind_host.trim().is_empty() {
        "127.0.0.1"
    } else {
        bind_host.trim()
    };
    stop_usbip_attach_attempts(host, tcp_port, busid);
    #[cfg(windows)]
    if let Some(bin) = usbip_client_bin() {
        let matches: Vec<String> = list_attached_usb_ports(&bin)
            .into_iter()
            .filter(|p| {
                (p.host == host && p.tcp_port == tcp_port)
                    || (p.host.starts_with("127.0.0.") && p.busid == busid)
            })
            .map(|p| p.port)
            .collect();
        for p in matches {
            detach_usb_device(&p);
        }
    }
    #[cfg(not(windows))]
    let _ = (host, tcp_port, busid);
}

/// 完整清理某条 USB/IP 共享目标（停止重连 + 按已知端口号卸载 + 扫描清理同目标残留端口）
pub fn detach_usb_target(bind_host: &str, tcp_port: u16, busid: &str, port_num: Option<&str>) {
    stop_usbip_attach_attempts(bind_host, tcp_port, busid);
    if let Some(p) = port_num {
        detach_usb_device(p);
    }
    detach_matching_usb_ports(bind_host, tcp_port, busid);
}

/// 将本机回环隧道上的远端 USB/IP 设备挂载为本机原生 USB 外设（返回已挂载的虚拟端口号以便卸载）
pub fn attach_usb_device(bind_host: &str, tcp_port: u16, busid: &str) -> Result<Option<String>> {
    let host = if bind_host.trim().is_empty() {
        "127.0.0.1"
    } else {
        bind_host.trim()
    };
    #[cfg(windows)]
    {
        let Some(bin) = usbip_client_bin() else {
            bail!("未检测到 usbip-win2 客户端驱动（请在电脑端云枢点击「一键安装 usbip-win2」或运行 `winget install -e --id vadimgrn.usbip-win2`）。");
        };
        // 挂载前先清理同目标/同 busid 的历史残留虚拟端口，杜绝重新插拔或重连叠出 H:/I:/J: 幽灵盘
        detach_matching_usb_ports(host, tcp_port, busid);
        let port_s = tcp_port.to_string();
        let args = if tcp_port == USBIP_DEFAULT_PORT {
            vec!["attach", "-r", host, "-b", busid, "--terse", "--once"]
        } else {
            vec![
                "--tcp-port",
                &port_s,
                "attach",
                "-r",
                host,
                "-b",
                busid,
                "--terse",
                "--once",
            ]
        };
        let Some((ok, stdout, stderr)) = run_quiet(&bin, &args) else {
            bail!("无法启动 usbip 客户端");
        };
        if !ok {
            let detail = if stderr.trim().is_empty() {
                stdout.trim()
            } else {
                stderr.trim()
            };
            let lower = detail.to_ascii_lowercase();
            if lower.contains("access") || lower.contains("privilege") || lower.contains("denied") || lower.contains("admin") {
                if run_elevated_windows(&bin, &args) {
                    let port_num = find_attached_port_by_busid(&bin, host, tcp_port, busid);
                    info!(host, tcp_port, busid, ?port_num, "attached remote USB/IP device on Windows via elevation");
                    disable_usbip_selective_suspend_async(bin, host.to_string(), tcp_port, busid.to_string());
                    return Ok(port_num);
                }
            }
            bail!("usbip attach 失败: {detail}");
        }
        let port_num = extract_attached_port(&stdout)
            .or_else(|| find_attached_port_by_busid(&bin, host, tcp_port, busid));
        info!(host, tcp_port, busid, ?port_num, "attached remote USB/IP device on Windows");
        disable_usbip_selective_suspend_async(bin, host.to_string(), tcp_port, busid.to_string());
        Ok(port_num)
    }
    #[cfg(target_os = "linux")]
    {
        let port_s = tcp_port.to_string();
        let Some((ok, stdout, stderr)) = run_quiet(
            "usbip",
            &["--tcp-port", &port_s, "attach", "-r", host, "-b", busid],
        ) else {
            bail!("未检测到 Linux usbip 工具，请安装 `usbip` 并加载 `vhci-hcd` 内核模块。");
        };
        if !ok {
            let detail = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() };
            bail!("usbip attach 失败: {detail}");
        }
        let port_num = extract_attached_port(&stdout);
        Ok(port_num)
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (host, tcp_port, busid);
        bail!("macOS 不支持第三方内核 USB/IP 挂载，请改用免驱串口（自动生成 /tmp/yunshu-tty-*）或端口转发。")
    }
}

pub fn detach_usb_device(port_num: &str) {
    #[cfg(windows)]
    if let Some(bin) = usbip_client_bin() {
        let mut ok = false;
        let mut detail = String::new();
        if let Some((s, stdout, stderr)) = run_quiet(&bin, &["detach", "-p", port_num]) {
            ok = s;
            detail = if stderr.trim().is_empty() { stdout } else { stderr };
        }
        if !ok {
            let lower = detail.to_ascii_lowercase();
            if lower.contains("not in use")
                || lower.contains("invalid")
                || lower.contains("no device")
                || lower.contains("not connected")
                || lower.contains("no such")
                || detail.contains("设备没有连接")
                || detail.contains("未连接")
            {
                return;
            }
            let needs_elev = lower.contains("access")
                || lower.contains("denied")
                || lower.contains("privilege")
                || lower.contains("admin")
                || detail.contains("拒绝访问")
                || detail.contains("权限")
                || detail.contains("管理员");
            if needs_elev && run_elevated_windows(&bin, &["detach", "-p", port_num]) {
                info!(port_num, "detached remote USB/IP port on Windows via elevation");
                return;
            }
            tracing::warn!(port_num, detail = %detail.trim(), "usbip detach failed");
        } else {
            info!(port_num, "detached remote USB/IP port on Windows");
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = run_quiet("usbip", &["detach", "-p", port_num]);
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = port_num;
}

fn extract_attached_port(text: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_digit()) {
            return Some(trimmed.to_string());
        }
        let lower = line.to_ascii_lowercase();
        if let Some(idx) = lower.find("port ") {
            let digits: String = line[idx + 5..]
                .trim_start()
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if !digits.is_empty() {
                return Some(digits);
            }
        }
    }
    None
}

#[cfg(windows)]
fn find_attached_port_by_busid(bin: &str, host: &str, tcp_port: u16, busid: &str) -> Option<String> {
    let ports = list_attached_usb_ports(bin);
    ports
        .iter()
        .rev()
        .find(|p| p.host == host && p.tcp_port == tcp_port && p.busid == busid)
        .or_else(|| ports.iter().rev().find(|p| p.busid == busid))
        .map(|p| p.port.clone())
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq)]
struct PnputilDeviceEntry {
    instance_id: String,
    status: String,
    problem_code: Option<u32>,
    problem_name: String,
    parent: String,
}

#[allow(dead_code)]
fn parse_pnputil_devices(text: &str) -> Vec<PnputilDeviceEntry> {
    let mut out = Vec::new();
    let mut cur: Option<PnputilDeviceEntry> = None;
    let mut pending_key: Option<&str> = None;

    for raw in text.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            pending_key = None;
            continue;
        }
        // CREATE_NO_WINDOW can use a different UI language from the interactive shell.
        if let Some(rest) = trimmed.strip_prefix("Instance ID:")
            .or_else(|| trimmed.strip_prefix("实例 ID:"))
            .or_else(|| trimmed.strip_prefix("实例 ID："))
        {
            if let Some(prev) = cur.take() {
                if !prev.instance_id.is_empty() {
                    out.push(prev);
                }
            }
            cur = Some(PnputilDeviceEntry {
                instance_id: rest.trim().to_string(),
                status: String::new(),
                problem_code: None,
                problem_name: String::new(),
                parent: String::new(),
            });
            pending_key = None;
            continue;
        }
        let Some(entry) = cur.as_mut() else {
            continue;
        };
        if let Some(key) = pending_key.take() {
            match key {
                "parent" => {
                    if entry.parent.is_empty() {
                        entry.parent = trimmed.to_string();
                    }
                }
                "problem_code" => {
                    if entry.problem_code.is_none() {
                        entry.problem_code = parse_pnputil_problem_u32(trimmed);
                    }
                }
                _ => {}
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Status:").or_else(|| trimmed.strip_prefix("状态:")) {
            entry.status = rest.trim().to_string();
        } else if let Some(rest) = trimmed.strip_prefix("Problem Code:").or_else(|| trimmed.strip_prefix("问题代码:")) {
            let val = rest.trim();
            entry.problem_code = parse_pnputil_problem_u32(val);
            if let (Some(s), Some(e)) = (val.find('['), val.find(']')) {
                if e > s + 1 {
                    entry.problem_name = val[s + 1..e].trim().to_string();
                }
            }
        } else if trimmed.starts_with("DEVPKEY_Device_Parent ") {
            pending_key = Some("parent");
        } else if trimmed.starts_with("DEVPKEY_Device_ProblemCode ") {
            pending_key = Some("problem_code");
        }
    }
    if let Some(last) = cur.take() {
        if !last.instance_id.is_empty() {
            out.push(last);
        }
    }
    out
}

#[allow(dead_code)]
fn parse_pnputil_problem_u32(s: &str) -> Option<u32> {
    let trimmed = s.trim();
    if let Some(hex) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
        let digits: String = hex.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
        return u32::from_str_radix(&digits, 16).ok();
    }
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u32>().ok()
    }
}

#[allow(dead_code)]
fn is_failed_usb_problem(entry: &PnputilDeviceEntry) -> bool {
    matches!(entry.problem_code, Some(10) | Some(43))
        || entry.problem_name == "CM_PROB_FAILED_POST_START"
        || entry.problem_name == "CM_PROB_FAILED_START"
}

#[cfg(windows)]
fn pnputil_parent_of(inst: &str) -> Option<String> {
    let (ok, stdout, _) = run_quiet("pnputil", &["/enum-devices", "/instanceid", inst, "/properties"])?;
    if !ok {
        return None;
    }
    parse_pnputil_devices(&stdout)
        .into_iter()
        .next()
        .map(|e| e.parent)
        .filter(|p| !p.is_empty())
}

#[cfg(windows)]
fn is_under_virtual_usb_root(inst: &str, initial_parent: Option<&str>) -> bool {
    let mut cur = match initial_parent.filter(|s| !s.is_empty()) {
        Some(p) => p.to_string(),
        None => match pnputil_parent_of(inst) {
            Some(p) => p,
            None => return false,
        },
    };
    for _ in 0..5 {
        if cur.eq_ignore_ascii_case(r"ROOT\USB\0000") {
            return true;
        }
        match pnputil_parent_of(&cur) {
            Some(next) if !next.eq_ignore_ascii_case(&cur) => cur = next,
            _ => break,
        }
    }
    false
}

#[cfg(windows)]
fn query_pnputil_device(inst: &str) -> Option<PnputilDeviceEntry> {
    let (ok, stdout, _) = run_quiet("pnputil", &["/enum-devices", "/instanceid", inst, "/properties"])?;
    if !ok {
        return None;
    }
    parse_pnputil_devices(&stdout).into_iter().next()
}

/// Limit the query to this hardware ID. A system-wide /properties dump can
/// take tens of seconds and includes far more data than this recovery needs.
#[cfg(windows)]
fn connected_usb_devices(vid: u16, pid: u16) -> Vec<PnputilDeviceEntry> {
    let id = format!(r"USB\VID_{vid:04X}&PID_{pid:04X}");
    let Some((true, stdout, _)) = run_quiet(
        "pnputil", &["/enum-devices", "/connected", "/deviceid", &id, "/properties"],
    ) else {
        return Vec::new();
    };
    let prefix = format!("{id}\\");
    parse_pnputil_devices(&stdout).into_iter()
        .filter(|d| d.instance_id.to_ascii_uppercase().starts_with(&prefix))
        .filter(|d| is_under_virtual_usb_root(&d.instance_id, Some(&d.parent)))
        .collect()
}

/// Perform a single clean USB/IP detach + re-attach on a wedged virtual device port.
/// Intentionally does NOT invoke `disable_usbip_selective_suspend_async` recursively.
#[cfg(windows)]
fn reattach_usbip_port_once(bin: &str, entry: &AttachedUsbIpPort) {
    info!(
        port = %entry.port,
        host = %entry.host,
        tcp_port = entry.tcp_port,
        busid = %entry.busid,
        "re-importing wedged virtual USB/IP device after Code 43/10"
    );
    detach_usb_device(&entry.port);
    std::thread::sleep(std::time::Duration::from_millis(500));
    let port_s = entry.tcp_port.to_string();
    let args = if entry.tcp_port == USBIP_DEFAULT_PORT {
        vec!["attach", "-r", entry.host.as_str(), "-b", entry.busid.as_str(), "--terse", "--once"]
    } else {
        vec![
            "--tcp-port",
            port_s.as_str(),
            "attach",
            "-r",
            entry.host.as_str(),
            "-b",
            entry.busid.as_str(),
            "--terse",
            "--once",
        ]
    };
    let ok = match run_quiet(bin, &args) {
        Some((true, _, _)) => true,
        Some((false, stdout, stderr)) => {
            let detail = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() };
            let lower = detail.to_ascii_lowercase();
            if lower.contains("access") || lower.contains("privilege") || lower.contains("denied") || lower.contains("admin") {
                run_elevated_windows(bin, &args)
            } else {
                tracing::warn!(busid = %entry.busid, detail, "usbip re-attach failed");
                false
            }
        }
        None => false,
    };
    if !ok {
        return;
    }
    std::thread::sleep(std::time::Duration::from_millis(1500));
    if entry.vid != 0 {
        for dev in connected_usb_devices(entry.vid, entry.pid) {
            let _ = disable_power_management_for_virtual_tree(&dev.instance_id);
            info!(
                inst = %dev.instance_id,
                status = %dev.status,
                problem_code = ?dev.problem_code,
                "applied power policy after clean USB/IP re-attach"
            );
        }
    }
}

/// Disable Windows USB Selective Suspend / DFx / UMDF idle power-down on a virtual
/// `usbip-win2` device instance AND (best-effort) its ancestor virtual root hub / host controller
/// (`ROOT\USB\0000`).
/// Returns `true` ONLY when the target device `inst`'s own power settings changed from enabled
/// to disabled (so changing `ROOT\USB\0000` never bounces an already-healthy child device).
#[cfg(windows)]
fn disable_power_management_for_virtual_tree(inst: &str) -> bool {
    use winreg::RegKey;
    use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WRITE};

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let mut dev_changed = false;

    if let Ok(dp_key) = hklm.open_subkey_with_flags(
        format!(r"SYSTEM\CurrentControlSet\Enum\{inst}\Device Parameters"),
        KEY_READ | KEY_WRITE,
    ) {
        for name in [
            "DeviceIdleEnabled",
            "DefaultIdleState",
            "UserSetDeviceIdleEnabled",
            "DeviceSelectiveSuspended",
            "EnhancedPowerManagementEnabled",
        ] {
            let prev: u32 = dp_key.get_value(name).unwrap_or(0);
            if prev == 1 {
                dev_changed = true;
            }
            let _ = dp_key.set_value(name, &0u32);
        }
        if let Ok(wdf_key) = dp_key.open_subkey_with_flags("WDF", KEY_READ | KEY_WRITE) {
            for name in ["WdfDirectedPowerTransitionEnable", "IdleInWorkingState"] {
                let prev: u32 = wdf_key.get_value(name).unwrap_or(0);
                if prev == 1 {
                    dev_changed = true;
                }
                let _ = wdf_key.set_value(name, &0u32);
            }
        }
        // Crucial for UMDF drivers (e.g. Synaptics FS7605 synaWudfBioUsb110):
        // WudfPowerPolicySettings\IdleInWorkingState defaults to 1 independently of WDF\.
        let wudf_pps = dp_key
            .open_subkey_with_flags("WudfPowerPolicySettings", KEY_READ | KEY_WRITE)
            .or_else(|_| dp_key.create_subkey("WudfPowerPolicySettings").map(|(k, _)| k));
        if let Ok(pps_key) = wudf_pps {
            let prev: u32 = pps_key.get_value("IdleInWorkingState").unwrap_or(0);
            if prev == 1 {
                dev_changed = true;
            }
            let _ = pps_key.set_value("IdleInWorkingState", &0u32);
        }
    } else {
        tracing::debug!(inst, "skipping selective suspend tweak (registry not writable)");
    }

    // Best-effort: disable IdleInWorkingState on the virtual root hub(s) under ROOT\USB\0000
    // WITHOUT setting dev_changed so healthy child devices are never bounced mid-session.
    if let Some((true, out, _)) = run_quiet("pnputil", &["/enum-devices", "/connected", "/class", "USB", "/properties"]) {
        for dev in parse_pnputil_devices(&out) {
            if dev.instance_id.to_ascii_uppercase().starts_with(r"USB\ROOT_HUB")
                && dev.parent.eq_ignore_ascii_case(r"ROOT\USB\0000")
            {
                if let Ok(wdf_key) = hklm.open_subkey_with_flags(
                    format!(r"SYSTEM\CurrentControlSet\Enum\{}\Device Parameters\WDF", dev.instance_id),
                    KEY_READ | KEY_WRITE,
                ) {
                    let _ = wdf_key.set_value("IdleInWorkingState", &0u32);
                }
            }
        }
    }

    // Best-effort: disable IdleInWorkingState and D3ColdSupported on ROOT\USB\0000 itself
    if let Ok(wdf_key) = hklm.open_subkey_with_flags(
        r"SYSTEM\CurrentControlSet\Enum\ROOT\USB\0000\Device Parameters\WDF",
        KEY_READ | KEY_WRITE,
    ) {
        let _ = wdf_key.set_value("IdleInWorkingState", &0u32);
    }
    if let Ok(d3_key) = hklm.open_subkey_with_flags(
        r"SYSTEM\CurrentControlSet\Enum\ROOT\USB\0000\Device Parameters\e5b3b5ac-9725-4f78-963f-03dfb1d828c7",
        KEY_READ | KEY_WRITE,
    ) {
        let _ = d3_key.set_value("D3ColdSupported", &0u32);
    }

    dev_changed
}

#[cfg(windows)]
fn restart_virtual_usb_device(
    inst: &str,
    is_failed: bool,
    changed: bool,
    problem: &str,
    reattach_target: Option<(&str, &AttachedUsbIpPort)>,
) {
    std::thread::sleep(std::time::Duration::from_millis(600));
    let restart = run_quiet("pnputil", &["/restart-device", inst]);
    let restarted_ok = restart.is_some_and(|(s, _, _)| s);
    info!(inst, changed, is_failed, problem, ok = restarted_ok, "applied virtual USB/IP power/Code43 recovery restart");
    if is_failed {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        let mut still_err = query_pnputil_device(inst).is_some_and(|d| is_failed_usb_problem(&d));
        if still_err {
            let _ = run_quiet("pnputil", &["/disable-device", inst]);
            std::thread::sleep(std::time::Duration::from_millis(400));
            let en = run_quiet("pnputil", &["/enable-device", inst]);
            info!(inst, ok = en.is_some_and(|(s, _, _)| s), "performed disable/enable Code43 recovery on virtual USB/IP device");
            std::thread::sleep(std::time::Duration::from_millis(1200));
            still_err = query_pnputil_device(inst).is_some_and(|d| is_failed_usb_problem(&d));
        }
        if still_err {
            if let Some((bin, entry)) = reattach_target {
                reattach_usbip_port_once(bin, entry);
            }
        }
    }
}

/// Disable Windows USB Selective Suspend / DFx / UMDF idle power-down on newly attached
/// `usbip-win2` virtual devices ONLY (verified under `ROOT\USB\0000` parent chain).
/// USB/IP v1.1.1 cannot relay server->client remote wakeup, so D2/D3 suspend leaves
/// fingerprint sensors unresponsive after long lock-screen idle.
/// Also handles virtual devices that enumerated directly into Code 43 (`CM_PROB_FAILED_POST_START`).
#[cfg(windows)]
fn disable_usbip_selective_suspend_async(bin: String, host: String, tcp_port: u16, busid: String) {
    std::thread::spawn(move || {
        let mut found_any = false;
        for delay_ms in [1500u64, 2500u64] {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            let ports = list_attached_usb_ports(&bin);
            let Some(entry) = ports
                .iter()
                .rev()
                .find(|p| p.host == host && p.tcp_port == tcp_port && p.busid == busid)
                .or_else(|| ports.iter().rev().find(|p| p.busid == busid))
                .cloned()
            else {
                continue;
            };
            if entry.vid == 0 {
                continue;
            }
            for dev in connected_usb_devices(entry.vid, entry.pid) {
                found_any = true;
                let dev_changed = disable_power_management_for_virtual_tree(&dev.instance_id);
                let is_failed = is_failed_usb_problem(&dev);
                if is_failed || dev_changed {
                    let problem = if !dev.problem_name.is_empty() {
                        dev.problem_name.clone()
                    } else {
                        dev.problem_code.map(|c| c.to_string()).unwrap_or_default()
                    };
                    restart_virtual_usb_device(&dev.instance_id, is_failed, dev_changed, &problem, Some((&bin, &entry)));
                } else {
                    info!(
                        inst = %dev.instance_id,
                        status = %dev.status,
                        "verified selective suspend/UMDF idle already disabled and virtual USB/IP device healthy"
                    );
                }
            }
            if found_any {
                break;
            }
        }
    });
}

/// Automatically recover any virtual USB/IP device under `ROOT\USB\0000` that entered
/// Code 43 / Code 10 (`CM_PROB_FAILED_POST_START` / `CM_PROB_FAILED_START`) after a Windows
/// lock-screen / unlock power transition. Debounced so rapid transitions never overlap.
pub fn recover_failed_virtual_usb_devices_async() {
    #[cfg(windows)]
    {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
        use std::time::{SystemTime, UNIX_EPOCH};

        static RUNNING: AtomicBool = AtomicBool::new(false);
        static LAST_RUN_MS: AtomicU64 = AtomicU64::new(0);

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let prev = LAST_RUN_MS.load(Ordering::Relaxed);
        if now_ms.saturating_sub(prev) < 4000 {
            return;
        }
        if RUNNING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
            .is_err()
        {
            return;
        }
        LAST_RUN_MS.store(now_ms, Ordering::Relaxed);

        std::thread::spawn(move || {
            struct Guard;
            impl Drop for Guard {
                fn drop(&mut self) {
                    RUNNING.store(false, Ordering::Release);
                }
            }
            let _guard = Guard;

            std::thread::sleep(std::time::Duration::from_millis(1500));
            let Some((true, stdout, _)) = run_quiet("pnputil", &["/enum-devices", "/connected", "/problem", "/properties"]) else {
                return;
            };
            let bin = usbip_client_bin();
            let attached_ports = bin.as_deref().map(list_attached_usb_ports).unwrap_or_default();

            for dev in parse_pnputil_devices(&stdout) {
                let upper = dev.instance_id.to_ascii_uppercase();
                if !upper.starts_with(r"USB\VID_") || !is_failed_usb_problem(&dev) {
                    continue;
                }
                if !is_under_virtual_usb_root(&dev.instance_id, Some(&dev.parent)) {
                    continue;
                }
                let changed = disable_power_management_for_virtual_tree(&dev.instance_id);
                let problem = if !dev.problem_name.is_empty() {
                    dev.problem_name.clone()
                } else {
                    dev.problem_code.map(|c| c.to_string()).unwrap_or_default()
                };
                let matched_entry = match extract_vid_pid(&upper) {
                    (Some(vid), Some(pid)) => attached_ports
                        .iter()
                        .rev()
                        .find(|p| p.vid == vid && p.pid == pid),
                    _ => None,
                };
                let reattach_target = match (bin.as_deref(), matched_entry) {
                    (Some(b), Some(e)) => Some((b, e)),
                    _ => None,
                };
                info!(inst = %dev.instance_id, changed, problem, "lock/unlock transition detected failed virtual USB/IP device; recovering");
                restart_virtual_usb_device(&dev.instance_id, true, changed, &problem, reattach_target);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usbipd_list_output() {
        let sample = "\
Connected:
BUSID  VID:PID    DEVICE                                                        STATE
1-4    1a86:7523  USB-SERIAL CH340 (COM4)                                       Not shared
2-1    0483:3748  STMicroelectronics ST-LINK/V2                                 Shared

Persisted:
GUID                                  DEVICE
";
        let list = parse_usbipd_list(sample);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].busid, "1-4");
        assert_eq!(list[0].vid, 0x1a86);
        assert_eq!(list[0].pid, 0x7523);
        assert_eq!(list[0].serial_port.as_deref(), Some("COM4"));
        assert_eq!(list[0].state, "available");
        assert_eq!(list[1].busid, "2-1");
        assert_eq!(list[1].kind.as_deref(), Some("debugger"));
        assert_eq!(list[1].state, "shared");
        assert_eq!(extract_attached_port("2\r\n").as_deref(), Some("2"));
        assert_eq!(extract_attached_port("Port 01: <Port in Use>").as_deref(), Some("01"));
        assert_eq!(classify_usb_kind(0x06cb, 0x00f0, "USB 06cb:00f0").as_deref(), Some("biometric"));
        assert_eq!(
            classify_usb_kind(0x174f, 0x246a, "Integrated Camera, Camera DFU Device, Tobii Experience").as_deref(),
            Some("video")
        );
        assert_eq!(
            classify_usb_kind(0x346d, 0x5678, "USB 大容量存储设备").as_deref(),
            Some("storage")
        );
        assert_eq!(
            classify_usb_kind(0x0c45, 0x800a, "USB 输入设备").as_deref(),
            Some("hid")
        );
        assert_eq!(
            classify_usb_kind(0x046d, 0xc08b, "G502 HERO, USB 输入设备, 虚拟 HID 框架(VHF) HID 设备").as_deref(),
            Some("hid")
        );
        assert_eq!(
            classify_usb_kind(0x8087, 0x0036, "英特尔(R) 无线 Bluetooth(R)").as_deref(),
            Some("network")
        );
        assert_eq!(
            classify_usb_kind(0x0483, 0x3748, "STMicroelectronics ST-LINK/V2").as_deref(),
            Some("debugger")
        );
    }

    #[cfg(windows)]
    #[test]
    fn decodes_chinese_oem_console_bytes_without_mojibake() {
        // UTF-8 valid string passes through cleanly (BOM stripped)
        assert_eq!(
            decode_console_bytes("\u{feff}USB 输入设备".as_bytes()),
            "USB 输入设备"
        );
        // Raw GBK bytes for "输入" (0xCA 0xE4 0xC8 0xEB) on CP936 Windows decode cleanly
        let gbk = [b'U', b'S', b'B', b' ', 0xCA, 0xE4, 0xC8, 0xEB];
        let decoded = decode_console_bytes(&gbk);
        assert!(!decoded.is_empty());
        assert!(decoded.starts_with("USB "));
    }

    #[test]
    fn parses_usbip_ports_multi_entry() {
        let sample = "\
Imported USB devices
====================
Port 01: device in use at Full Speed(12Mbps)
         Synaptics, Inc. : unknown product (06cb:00f0)
           -> usbip://127.0.0.1:3240/1-1
           -> remote bus/dev: 001/1006
Port 02: device in use at High Speed(480Mbps)
         unknown vendor : unknown product (346d:5678)
           -> usbip://127.0.0.2:3240/1-2
Port 03: device in use at High Speed(480Mbps)
         unknown vendor : unknown product (346d:5678)
           -> usbip://127.0.0.2/1-8
";
        let ports = parse_usbip_ports(sample);
        assert_eq!(ports.len(), 3);
        assert_eq!(ports[0].port, "01");
        assert_eq!((ports[0].vid, ports[0].pid), (0x06cb, 0x00f0));
        assert_eq!(ports[0].host, "127.0.0.1");
        assert_eq!(ports[0].tcp_port, 3240);
        assert_eq!(ports[0].busid, "1-1");
        assert_eq!(ports[1].port, "02");
        assert_eq!(ports[1].host, "127.0.0.2");
        assert_eq!(ports[1].busid, "1-2");
        assert_eq!(ports[2].port, "03");
        assert_eq!(ports[2].tcp_port, 3240);
        assert_eq!(ports[2].busid, "1-8");
    }

    #[test]
    fn parses_background_pnputil_chinese_properties() {
        let entries = parse_pnputil_devices(r"Microsoft PnP 工具

实例 ID:                USB\VID_06CB&PID_00F0\TEST
状态:                   有问题
属性:
    DEVPKEY_Device_ProblemCode [UINT32]:
        0x0000002B (43)
    DEVPKEY_Device_Parent [字符串]:
        USB\ROOT_HUB30\TEST

实例 ID:                USB\ROOT_HUB30\TEST
状态:                   已启动
属性:
    DEVPKEY_Device_ProblemCode [UINT32]:
        0x00000000 (0)
    DEVPKEY_Device_Parent [字符串]:
        ROOT\USB\0000");
        assert_eq!(entries.len(), 2);
        assert!(is_failed_usb_problem(&entries[0]));
        assert_eq!(entries[0].parent, entries[1].instance_id);
        assert_eq!(entries[1].parent, r"ROOT\USB\0000");
        assert_eq!(entries[1].problem_code, Some(0));
        assert!(!is_failed_usb_problem(&entries[1]));
    }

    #[test]
    fn parses_pnputil_problem_devices_and_parents() {
        let sample = "\
Microsoft PnP Utility

Instance ID:                USB\\VID_06CB&PID_00F0\\000000000001
Device Description:         Synaptics FS7605 Touch Fingerprint Sensor with PurePrint(TM)
Status:                     Problem
Problem Code:               43 (0x2B) [CM_PROB_FAILED_POST_START]
Properties:
    DEVPKEY_Device_ProblemCode [UINT32]:
        0x0000002B (43)
    DEVPKEY_Device_Parent [String]:
        USB\\ROOT_HUB30\\1&2b53a856&0&0

Instance ID:                ROOT\\AIRHANDVIRTUALDISPLAY\\0000
Status:                     Disabled
Problem Code:               22 (0x16) [CM_PROB_DISABLED]
Properties:
    DEVPKEY_Device_Parent [String]:
        HTREE\\ROOT\\0
";
        let entries = parse_pnputil_devices(sample);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].instance_id, r"USB\VID_06CB&PID_00F0\000000000001");
        assert_eq!(entries[0].status, "Problem");
        assert_eq!(entries[0].problem_code, Some(43));
        assert_eq!(entries[0].problem_name, "CM_PROB_FAILED_POST_START");
        assert_eq!(entries[0].parent, r"USB\ROOT_HUB30\1&2b53a856&0&0");
        assert!(is_failed_usb_problem(&entries[0]));

        assert_eq!(entries[1].instance_id, r"ROOT\AIRHANDVIRTUALDISPLAY\0000");
        assert_eq!(entries[1].problem_code, Some(22));
        assert_eq!(entries[1].problem_name, "CM_PROB_DISABLED");
        assert!(!is_failed_usb_problem(&entries[1]));
    }
}

//! 跨平台原生串口枚举、RFC 2217 + Raw TCP 烧录桥接与 macOS/Linux 免驱虚拟串口（PTY）。
//!
//! 零外部 C 依赖：
//! - Windows：Win32 `CreateFileW` / `GetCommState` / `SetCommState` / `EscapeCommFunction`（完整支持 DTR/RTS 触发 ESP32/STM32 自动进 Bootloader）；
//! - macOS / Linux：POSIX `termios` + `ioctl(TIOCMGET/TIOCMSET)` + macOS `IOSSIOSPEED` 任意波特率（460800 / 921600 / 1500000）+ `openpty` 虚拟串口 `/tmp/yunshu-tty-<port>`。

use std::io::{Read, Write};
use std::net::TcpListener as StdTcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use airhand_proto::remote::SerialPortInfo;
use anyhow::{Context, Result, bail};
#[cfg(unix)]
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[cfg(unix)]
use tokio::net::TcpStream;
#[cfg(unix)]
use tokio::task::AbortHandle;
use tracing::{debug, info, warn};

/// 根据 VID/PID 或描述自动识别常见 USB 转串口 / 烧录芯片
pub fn identify_chip(vid: Option<u16>, pid: Option<u16>, desc: &str) -> Option<String> {
    let lower = desc.to_ascii_lowercase();
    if lower.contains("bluetooth") || desc.contains("蓝牙") {
        return Some("Bluetooth SPP".into());
    }
    if let Some(v) = vid {
        return match v {
            0x1a86 => Some(match pid {
                Some(0x55d4) | Some(0x55d3) => "CH9102".into(),
                _ => "CH340/CH341".into(),
            }),
            0x10c4 => Some("CP210x".into()),
            0x0403 => Some("FTDI".into()),
            0x067b => Some("PL2303".into()),
            0x303a => Some("ESP32 USB-JTAG/Serial".into()),
            0x0483 => Some(match pid {
                Some(0x3748) | Some(0x374b) | Some(0x374e) | Some(0x374f) | Some(0x3752)
                | Some(0x3753) | Some(0x3754) => "ST-LINK".into(),
                _ => "STM32 VCP".into(),
            }),
            0x1366 => Some("J-Link".into()),
            0x2e8a => Some("Raspberry Pi Pico".into()),
            0x2341 | 0x2a03 => Some("Arduino".into()),
            0x0d28 => Some("CMSIS-DAP".into()),
            _ => None,
        };
    }
    if lower.contains("ch340") || lower.contains("ch341") || lower.contains("wch") {
        Some("CH340/CH341".into())
    } else if lower.contains("ch9102") {
        Some("CH9102".into())
    } else if lower.contains("cp210") || lower.contains("slab_usbtouart") || lower.contains("silicon labs") {
        Some("CP210x".into())
    } else if lower.contains("ftdi") || lower.contains("ft232") || lower.contains("ft2232") {
        Some("FTDI".into())
    } else if lower.contains("pl2303") || lower.contains("prolific") {
        Some("PL2303".into())
    } else if lower.contains("jtag") || lower.contains("espressif") {
        Some("ESP32 USB-JTAG/Serial".into())
    } else if lower.contains("stlink") || lower.contains("st-link") {
        Some("ST-LINK".into())
    } else if lower.contains("usbmodem") || lower.contains("acm") || lower.contains("usb serial") || desc.contains("USB 串行") {
        Some("CDC-ACM".into())
    } else {
        None
    }
}

/// 枚举本机全部可用串口（供 PC ↔ PC 双向串口共享面板浏览）
pub fn list_serial_ports() -> Vec<SerialPortInfo> {
    #[cfg(windows)]
    {
        list_serial_ports_windows()
    }
    #[cfg(target_os = "macos")]
    {
        list_serial_ports_macos()
    }
    #[cfg(target_os = "linux")]
    {
        list_serial_ports_linux()
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        Vec::new()
    }
}

#[cfg(windows)]
fn list_serial_ports_windows() -> Vec<SerialPortInfo> {
    use std::collections::HashMap;
    use std::os::windows::process::CommandExt;
    use winreg::RegKey;
    use winreg::enums::HKEY_LOCAL_MACHINE;

    let mut ports: Vec<String> = Vec::new();
    if let Ok(key) = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey("HARDWARE\\DEVICEMAP\\SERIALCOMM")
    {
        for (_, val) in key.enum_values().flatten() {
            if let Ok(name) = <String as winreg::types::FromRegValue>::from_reg_value(&val) {
                let trimmed = name.trim().to_string();
                if !trimmed.is_empty() && !ports.contains(&trimmed) {
                    ports.push(trimmed);
                }
            }
        }
    }

    // 通过轻量 PowerShell 补充友好名与 VID/PID（强制 UTF-8 输出并用 OEM/ACP 兜底解码，避免中文乱码）
    let mut friendly: HashMap<String, (String, Option<u16>, Option<u16>, bool)> = HashMap::new();
    let script = r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%(COM%'" 2>$null | ForEach-Object { "$($_.Name)`t$($_.PNPDeviceID)" }"#;
    if let Ok(out) = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(0x0800_0000)
        .output()
        && out.status.success()
    {
        let text = super::usbip::decode_console_bytes(&out.stdout);
        for line in text.lines() {
            let mut parts = line.split('\t');
            let name = parts.next().unwrap_or("").trim();
            let pnp = parts.next().unwrap_or("").trim();
            if let Some(com) = extract_com_from_name(name) {
                let (vid, pid) = extract_vid_pid(pnp);
                let is_bt = pnp.to_ascii_uppercase().starts_with("BTHENUM");
                if !ports.contains(&com) {
                    ports.push(com.clone());
                }
                friendly.insert(com, (name.to_string(), vid, pid, is_bt));
            }
        }
    }

    ports.sort_by_key(|p| {
        p.trim_start_matches("COM")
            .parse::<u32>()
            .unwrap_or(u32::MAX)
    });

    ports
        .into_iter()
        .map(|port| {
            let (name, vid, pid, is_bt) = friendly
                .remove(&port)
                .unwrap_or_else(|| (port.clone(), None, None, false));
            let chip = identify_chip(vid, pid, &name)
                .or_else(|| if is_bt { Some("Bluetooth SPP".into()) } else { None });
            SerialPortInfo {
                port,
                name,
                vid,
                pid,
                usb_busid: None,
                chip,
            }
        })
        .collect()
}

#[cfg(windows)]
fn extract_com_from_name(name: &str) -> Option<String> {
    let start = name.rfind("(COM")?;
    let rest = &name[start + 1..];
    let end = rest.find(')')?;
    let candidate = &rest[..end];
    if candidate.starts_with("COM") && candidate[3..].bytes().all(|b| b.is_ascii_digit()) {
        Some(candidate.to_string())
    } else {
        None
    }
}

pub(crate) fn extract_vid_pid(text: &str) -> (Option<u16>, Option<u16>) {
    let upper = text.to_ascii_uppercase();
    let parse_hex4 = |marker: &str| -> Option<u16> {
        let idx = upper.find(marker)?;
        let hex = upper.get(idx + marker.len()..idx + marker.len() + 4)?;
        u16::from_str_radix(hex, 16).ok()
    };
    (parse_hex4("VID_"), parse_hex4("PID_"))
}

#[cfg(target_os = "macos")]
fn list_serial_ports_macos() -> Vec<SerialPortInfo> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir("/dev") else {
        return out;
    };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("cu.") {
            continue;
        }
        if name.contains("Bluetooth") || name == "cu.debug-console" || name == "cu.wlan-debug" {
            continue;
        }
        let path = format!("/dev/{name}");
        let chip = identify_chip(None, None, &name);
        out.push(SerialPortInfo {
            port: path,
            name,
            vid: None,
            pid: None,
            usb_busid: None,
            chip,
        });
    }
    out.sort_by(|a, b| a.port.cmp(&b.port));
    out
}

#[cfg(target_os = "linux")]
fn list_serial_ports_linux() -> Vec<SerialPortInfo> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir("/dev") else {
        return out;
    };
    for entry in rd.flatten() {
        let fname = entry.file_name().to_string_lossy().to_string();
        if !(fname.starts_with("ttyUSB")
            || fname.starts_with("ttyACM")
            || fname.starts_with("ttyAMA"))
        {
            continue;
        }
        let path = format!("/dev/{fname}");
        let sys_base = format!("/sys/class/tty/{fname}/device/..");
        let vid = std::fs::read_to_string(format!("{sys_base}/idVendor"))
            .ok()
            .and_then(|s| u16::from_str_radix(s.trim(), 16).ok());
        let pid = std::fs::read_to_string(format!("{sys_base}/idProduct"))
            .ok()
            .and_then(|s| u16::from_str_radix(s.trim(), 16).ok());
        let product = std::fs::read_to_string(format!("{sys_base}/product"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let busid = std::fs::canonicalize(format!("/sys/class/tty/{fname}/device/.."))
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .filter(|s| s.contains('-'));
        let display = match product {
            Some(p) => format!("{p} ({fname})"),
            None => fname.clone(),
        };
        let chip = identify_chip(vid, pid, &display);
        out.push(SerialPortInfo {
            port: path,
            name: display,
            vid,
            pid,
            usb_busid: busid,
            chip,
        });
    }
    out.sort_by(|a, b| a.port.cmp(&b.port));
    out
}

// ───────────────────────── 原生串口抽象（波特率 + DTR / RTS） ─────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SerialConfig {
    pub baud: u32,
    pub data_bits: u8,
    pub parity: u8,    // RFC2217: 1=NONE, 2=ODD, 3=EVEN, 4=MARK, 5=SPACE
    pub stop_bits: u8, // RFC2217: 1=1, 2=2, 3=1.5
}

impl Default for SerialConfig {
    fn default() -> Self {
        Self {
            baud: 115200,
            data_bits: 8,
            parity: 1,
            stop_bits: 1,
        }
    }
}

#[cfg(windows)]
mod platform_serial {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Devices::Communication::{
        CLRDTR, CLRRTS, COMMTIMEOUTS, DCB, EVENPARITY, EscapeCommFunction, GetCommState,
        MARKPARITY, NOPARITY, ODDPARITY, ONE5STOPBITS, ONESTOPBIT, PURGE_RXCLEAR, PURGE_TXCLEAR,
        PurgeComm, SETBREAK, CLRBREAK, SETDTR, SETRTS, SPACEPARITY, SetCommState, SetCommTimeouts,
        TWOSTOPBITS,
    };
    use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE, OPEN_EXISTING, ReadFile, WriteFile,
    };
    use windows::core::PCWSTR;

    pub struct NativeSerial {
        handle: HANDLE,
        pub cfg: SerialConfig,
    }

    unsafe impl Send for NativeSerial {}

    impl NativeSerial {
        pub fn open(port: &str, baud: u32) -> Result<Self> {
            let full = if port.starts_with(r"\\.\") {
                port.to_string()
            } else {
                format!(r"\\.\{port}")
            };
            let wide: Vec<u16> = OsStr::new(&full)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let handle = unsafe {
                CreateFileW(
                    PCWSTR(wide.as_ptr()),
                    GENERIC_READ.0 | GENERIC_WRITE.0,
                    FILE_SHARE_NONE,
                    None,
                    OPEN_EXISTING,
                    FILE_ATTRIBUTE_NORMAL,
                    None,
                )
            }
            .with_context(|| format!("open serial port {port}"))?;

            let timeouts = COMMTIMEOUTS {
                ReadIntervalTimeout: 5,
                ReadTotalTimeoutMultiplier: 0,
                ReadTotalTimeoutConstant: 20,
                WriteTotalTimeoutMultiplier: 0,
                WriteTotalTimeoutConstant: 2000,
            };
            unsafe {
                let _ = SetCommTimeouts(handle, &timeouts);
            }
            let mut s = Self {
                handle,
                cfg: SerialConfig {
                    baud: baud.max(300),
                    ..Default::default()
                },
            };
            s.apply_config()?;
            Ok(s)
        }

        pub fn apply_config(&mut self) -> Result<()> {
            let mut dcb = DCB::default();
            dcb.DCBlength = std::mem::size_of::<DCB>() as u32;
            unsafe { GetCommState(self.handle, &mut dcb) }.context("GetCommState")?;
            dcb.BaudRate = self.cfg.baud;
            dcb.ByteSize = self.cfg.data_bits.clamp(5, 8);
            dcb.Parity = match self.cfg.parity {
                2 => ODDPARITY,
                3 => EVENPARITY,
                4 => MARKPARITY,
                5 => SPACEPARITY,
                _ => NOPARITY,
            };
            dcb.StopBits = match self.cfg.stop_bits {
                2 => TWOSTOPBITS,
                3 => ONE5STOPBITS,
                _ => ONESTOPBIT,
            };
            // 二进制模式、关闭软流控
            dcb._bitfield |= 0x0001; // fBinary
            dcb._bitfield &= !(0x0300); // fOutX / fInX off
            unsafe { SetCommState(self.handle, &dcb) }.context("SetCommState")?;
            Ok(())
        }

        pub fn set_dtr(&mut self, high: bool) {
            unsafe {
                let _ = EscapeCommFunction(self.handle, if high { SETDTR } else { CLRDTR });
            }
        }

        pub fn set_rts(&mut self, high: bool) {
            unsafe {
                let _ = EscapeCommFunction(self.handle, if high { SETRTS } else { CLRRTS });
            }
        }

        pub fn set_break(&mut self, on: bool) {
            unsafe {
                let _ = EscapeCommFunction(self.handle, if on { SETBREAK } else { CLRBREAK });
            }
        }

        pub fn purge(&mut self, rx: bool, tx: bool) {
            let mut flags = windows::Win32::Devices::Communication::PURGE_COMM_FLAGS(0);
            if rx {
                flags |= PURGE_RXCLEAR;
            }
            if tx {
                flags |= PURGE_TXCLEAR;
            }
            if flags.0 != 0 {
                unsafe {
                    let _ = PurgeComm(self.handle, flags);
                }
            }
        }

        pub fn read_chunk(&mut self, buf: &mut [u8]) -> Result<usize> {
            let mut n = 0u32;
            unsafe { ReadFile(self.handle, Some(buf), Some(&mut n), None) }
                .context("ReadFile serial")?;
            Ok(n as usize)
        }

        pub fn write_all_bytes(&mut self, mut data: &[u8]) -> Result<()> {
            while !data.is_empty() {
                let mut written = 0u32;
                unsafe { WriteFile(self.handle, Some(data), Some(&mut written), None) }
                    .context("WriteFile serial")?;
                if written == 0 {
                    bail!("serial write returned 0");
                }
                data = &data[written as usize..];
            }
            Ok(())
        }
    }

    impl Drop for NativeSerial {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.handle);
            }
        }
    }
}

#[cfg(unix)]
mod platform_serial {
    use super::*;
    use std::ffi::CString;
    use std::os::fd::RawFd;

    pub struct NativeSerial {
        fd: RawFd,
        pub cfg: SerialConfig,
    }

    impl NativeSerial {
        pub fn open(port: &str, baud: u32) -> Result<Self> {
            let cpath = CString::new(port).context("invalid serial path")?;
            let fd = unsafe { libc::open(cpath.as_ptr(), libc::O_RDWR | libc::O_NOCTTY | libc::O_NONBLOCK) };
            if fd < 0 {
                bail!("open serial {port} failed: {}", std::io::Error::last_os_error());
            }
            let mut s = Self {
                fd,
                cfg: SerialConfig {
                    baud: baud.max(300),
                    ..Default::default()
                },
            };
            s.apply_config()?;
            Ok(s)
        }

        pub fn apply_config(&mut self) -> Result<()> {
            unsafe {
                let mut tio: libc::termios = std::mem::zeroed();
                if libc::tcgetattr(self.fd, &mut tio) != 0 {
                    bail!("tcgetattr failed: {}", std::io::Error::last_os_error());
                }
                libc::cfmakeraw(&mut tio);
                tio.c_cflag |= libc::CLOCAL | libc::CREAD;
                tio.c_cflag &= !libc::CSIZE;
                tio.c_cflag |= match self.cfg.data_bits {
                    5 => libc::CS5,
                    6 => libc::CS6,
                    7 => libc::CS7,
                    _ => libc::CS8,
                };
                tio.c_cflag &= !(libc::PARENB | libc::PARODD);
                match self.cfg.parity {
                    2 => tio.c_cflag |= libc::PARENB | libc::PARODD,
                    3 => tio.c_cflag |= libc::PARENB,
                    _ => {}
                }
                if self.cfg.stop_bits == 2 {
                    tio.c_cflag |= libc::CSTOPB;
                } else {
                    tio.c_cflag &= !libc::CSTOPB;
                }
                let speed = standard_baud(self.cfg.baud);
                if let Some(sp) = speed {
                    libc::cfsetspeed(&mut tio, sp);
                }
                if libc::tcsetattr(self.fd, libc::TCSANOW, &tio) != 0 {
                    bail!("tcsetattr failed: {}", std::io::Error::last_os_error());
                }
                #[cfg(target_os = "macos")]
                if speed.is_none() || self.cfg.baud > 230400 {
                    // macOS IOSSIOSPEED：支持 460800 / 921600 / 1500000 等高速烧录波特率
                    const IOSSIOSPEED: libc::c_ulong = 0x8004_5402;
                    let rate = self.cfg.baud as libc::speed_t;
                    let _ = libc::ioctl(self.fd, IOSSIOSPEED, &rate);
                }
            }
            Ok(())
        }

        pub fn set_dtr(&mut self, high: bool) {
            self.set_modem_bit(libc::TIOCM_DTR, high);
        }

        pub fn set_rts(&mut self, high: bool) {
            self.set_modem_bit(libc::TIOCM_RTS, high);
        }

        fn set_modem_bit(&mut self, bit: libc::c_int, high: bool) {
            unsafe {
                let mut status: libc::c_int = 0;
                if libc::ioctl(self.fd, libc::TIOCMGET as _, &mut status) == 0 {
                    if high {
                        status |= bit;
                    } else {
                        status &= !bit;
                    }
                    let _ = libc::ioctl(self.fd, libc::TIOCMSET as _, &status);
                }
            }
        }

        pub fn set_break(&mut self, on: bool) {
            unsafe {
                let req = if on { libc::TIOCSBRK } else { libc::TIOCCBRK };
                let _ = libc::ioctl(self.fd, req as _);
            }
        }

        pub fn purge(&mut self, rx: bool, tx: bool) {
            let q = match (rx, tx) {
                (true, true) => libc::TCIOFLUSH,
                (true, false) => libc::TCIFLUSH,
                (false, true) => libc::TCOFLUSH,
                (false, false) => return,
            };
            unsafe {
                let _ = libc::tcflush(self.fd, q);
            }
        }

        pub fn read_chunk(&mut self, buf: &mut [u8]) -> Result<usize> {
            let mut pfd = libc::pollfd {
                fd: self.fd,
                events: libc::POLLIN,
                revents: 0,
            };
            let pr = unsafe { libc::poll(&mut pfd, 1, 20) };
            if pr <= 0 {
                return Ok(0);
            }
            let n = unsafe { libc::read(self.fd, buf.as_mut_ptr().cast(), buf.len()) };
            if n < 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::WouldBlock {
                    return Ok(0);
                }
                bail!("read serial failed: {err}");
            }
            Ok(n as usize)
        }

        pub fn write_all_bytes(&mut self, mut data: &[u8]) -> Result<()> {
            while !data.is_empty() {
                let n = unsafe { libc::write(self.fd, data.as_ptr().cast(), data.len()) };
                if n < 0 {
                    let err = std::io::Error::last_os_error();
                    if err.kind() == std::io::ErrorKind::WouldBlock {
                        std::thread::sleep(Duration::from_millis(2));
                        continue;
                    }
                    bail!("write serial failed: {err}");
                }
                data = &data[n as usize..];
            }
            Ok(())
        }
    }

    impl Drop for NativeSerial {
        fn drop(&mut self) {
            unsafe {
                libc::close(self.fd);
            }
        }
    }

    fn standard_baud(baud: u32) -> Option<libc::speed_t> {
        Some(match baud {
            1200 => libc::B1200,
            2400 => libc::B2400,
            4800 => libc::B4800,
            9600 => libc::B9600,
            19200 => libc::B19200,
            38400 => libc::B38400,
            57600 => libc::B57600,
            115200 => libc::B115200,
            230400 => libc::B230400,
            #[cfg(target_os = "linux")]
            460800 => libc::B460800,
            #[cfg(target_os = "linux")]
            500000 => libc::B500000,
            #[cfg(target_os = "linux")]
            921600 => libc::B921600,
            #[cfg(target_os = "linux")]
            1000000 => libc::B1000000,
            #[cfg(target_os = "linux")]
            1500000 => libc::B1500000,
            #[cfg(target_os = "linux")]
            2000000 => libc::B2000000,
            _ => return None,
        })
    }
}

#[cfg(any(windows, unix))]
use platform_serial::NativeSerial;

// ───────────────────────── RFC 2217 + Raw TCP 自动识别解析器 ─────────────────────────

const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;

const OPT_BINARY: u8 = 0;
const OPT_SGA: u8 = 3;
const OPT_COM_PORT: u8 = 44;

const CMD_SET_BAUDRATE: u8 = 1;
const CMD_SET_DATASIZE: u8 = 2;
const CMD_SET_PARITY: u8 = 3;
const CMD_SET_STOPSIZE: u8 = 4;
const CMD_SET_CONTROL: u8 = 5;
const CMD_PURGE_DATA: u8 = 12;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Rfc2217Event {
    Data(Vec<u8>),
    SetBaud(u32),
    SetDataBits(u8),
    SetParity(u8),
    SetStopBits(u8),
    SetDtr(bool),
    SetRts(bool),
    SetBreak(bool),
    Purge { rx: bool, tx: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParseState {
    Normal,
    Iac,
    Neg(u8),
    SbOption,
    SbData(u8),
    SbIac(u8),
}

/// 支持 RFC 2217（esptool / pyserial / PlatformIO）与纯 Raw TCP 自动切换的流式解析器。
/// 只有在收到合法 Telnet 协商（IAC WILL/DO/SB COM-PORT）时才激活 RFC 2217 转义模式，
/// 因此普通 Raw TCP 串口调试助手或 PTY 桥接零额外开销且不会误吞 `0xFF` 二进制烧录字节。
pub struct Rfc2217Parser {
    pub rfc2217_active: bool,
    state: ParseState,
    sb_buf: Vec<u8>,
    pub cfg: SerialConfig,
    pub dtr: bool,
    pub rts: bool,
}

impl Rfc2217Parser {
    pub fn new(initial_baud: u32) -> Self {
        Self {
            rfc2217_active: false,
            state: ParseState::Normal,
            sb_buf: Vec::new(),
            cfg: SerialConfig {
                baud: initial_baud.max(300),
                ..Default::default()
            },
            dtr: true,
            rts: true,
        }
    }

    /// 喂入来自 TCP 客户端的字节，返回解析出的事件与需要立刻回写给 TCP 客户端的 Telnet 应答
    pub fn feed(&mut self, input: &[u8]) -> (Vec<Rfc2217Event>, Vec<u8>) {
        let mut events = Vec::new();
        let mut replies = Vec::new();
        let mut out_data = Vec::new();

        for &b in input {
            match self.state {
                ParseState::Normal => {
                    if b == IAC {
                        self.state = ParseState::Iac;
                    } else {
                        out_data.push(b);
                    }
                }
                ParseState::Iac => match b {
                    IAC => {
                        out_data.push(IAC);
                        self.state = ParseState::Normal;
                    }
                    WILL | WONT | DO | DONT => {
                        self.state = ParseState::Neg(b);
                    }
                    SB => {
                        self.state = ParseState::SbOption;
                    }
                    _ => {
                        // 若未进入 RFC2217 模式，按原始字节透传，避免吞掉二进制协议的 0xFF
                        if !self.rfc2217_active {
                            out_data.push(IAC);
                            out_data.push(b);
                        }
                        self.state = ParseState::Normal;
                    }
                },
                ParseState::Neg(cmd) => {
                    match (cmd, b) {
                        (DO, OPT_COM_PORT) => {
                            self.rfc2217_active = true;
                            replies.extend_from_slice(&[IAC, WILL, OPT_COM_PORT]);
                        }
                        (WILL, OPT_COM_PORT) => {
                            self.rfc2217_active = true;
                            replies.extend_from_slice(&[IAC, DO, OPT_COM_PORT]);
                        }
                        (DO, OPT_BINARY) => {
                            self.rfc2217_active = true;
                            replies.extend_from_slice(&[IAC, WILL, OPT_BINARY]);
                        }
                        (WILL, OPT_BINARY) => {
                            self.rfc2217_active = true;
                            replies.extend_from_slice(&[IAC, DO, OPT_BINARY]);
                        }
                        (DO, OPT_SGA) => {
                            self.rfc2217_active = true;
                            replies.extend_from_slice(&[IAC, WILL, OPT_SGA]);
                        }
                        (WILL, OPT_SGA) => {
                            self.rfc2217_active = true;
                            replies.extend_from_slice(&[IAC, DO, OPT_SGA]);
                        }
                        (DO, opt) if self.rfc2217_active => {
                            replies.extend_from_slice(&[IAC, WONT, opt]);
                        }
                        (WILL, opt) if self.rfc2217_active => {
                            replies.extend_from_slice(&[IAC, DONT, opt]);
                        }
                        _ if !self.rfc2217_active => {
                            out_data.push(IAC);
                            out_data.push(cmd);
                            out_data.push(b);
                        }
                        _ => {}
                    }
                    self.state = ParseState::Normal;
                }
                ParseState::SbOption => {
                    self.sb_buf.clear();
                    self.state = ParseState::SbData(b);
                }
                ParseState::SbData(opt) => {
                    if b == IAC {
                        self.state = ParseState::SbIac(opt);
                    } else if self.sb_buf.len() < 128 {
                        self.sb_buf.push(b);
                    }
                }
                ParseState::SbIac(opt) => {
                    if b == IAC {
                        if self.sb_buf.len() < 128 {
                            self.sb_buf.push(IAC);
                        }
                        self.state = ParseState::SbData(opt);
                    } else if b == SE {
                        if opt == OPT_COM_PORT {
                            self.rfc2217_active = true;
                            if !out_data.is_empty() {
                                events.push(Rfc2217Event::Data(std::mem::take(&mut out_data)));
                            }
                            self.handle_com_port_sb(&mut events, &mut replies);
                        }
                        self.sb_buf.clear();
                        self.state = ParseState::Normal;
                    } else {
                        self.sb_buf.clear();
                        self.state = ParseState::Normal;
                    }
                }
            }
        }

        if !out_data.is_empty() {
            events.push(Rfc2217Event::Data(out_data));
        }
        (events, replies)
    }

    /// 将串口读出的字节封装发送给 TCP 客户端（RFC 2217 激活时自动对 `0xFF` 双写转义）
    pub fn encode_outgoing(&self, raw: &[u8]) -> Vec<u8> {
        if !self.rfc2217_active || !raw.contains(&IAC) {
            return raw.to_vec();
        }
        let mut out = Vec::with_capacity(raw.len() + 8);
        for &b in raw {
            out.push(b);
            if b == IAC {
                out.push(IAC);
            }
        }
        out
    }

    fn push_sb_reply(replies: &mut Vec<u8>, code: u8, payload: &[u8]) {
        replies.extend_from_slice(&[IAC, SB, OPT_COM_PORT, code]);
        for &b in payload {
            replies.push(b);
            if b == IAC {
                replies.push(IAC);
            }
        }
        replies.extend_from_slice(&[IAC, SE]);
    }

    fn handle_com_port_sb(&mut self, events: &mut Vec<Rfc2217Event>, replies: &mut Vec<u8>) {
        let Some(&cmd) = self.sb_buf.first() else {
            return;
        };
        let payload = &self.sb_buf[1..];
        match cmd {
            CMD_SET_BAUDRATE => {
                if payload.len() >= 4 {
                    let rate = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                    if rate > 0 {
                        self.cfg.baud = rate;
                        events.push(Rfc2217Event::SetBaud(rate));
                    }
                }
                Self::push_sb_reply(replies, 100 + CMD_SET_BAUDRATE, &self.cfg.baud.to_be_bytes());
            }
            CMD_SET_DATASIZE => {
                if let Some(&bits) = payload.first()
                    && (5..=8).contains(&bits)
                {
                    self.cfg.data_bits = bits;
                    events.push(Rfc2217Event::SetDataBits(bits));
                }
                Self::push_sb_reply(replies, 100 + CMD_SET_DATASIZE, &[self.cfg.data_bits]);
            }
            CMD_SET_PARITY => {
                if let Some(&p) = payload.first()
                    && (1..=5).contains(&p)
                {
                    self.cfg.parity = p;
                    events.push(Rfc2217Event::SetParity(p));
                }
                Self::push_sb_reply(replies, 100 + CMD_SET_PARITY, &[self.cfg.parity]);
            }
            CMD_SET_STOPSIZE => {
                if let Some(&s) = payload.first()
                    && (1..=3).contains(&s)
                {
                    self.cfg.stop_bits = s;
                    events.push(Rfc2217Event::SetStopBits(s));
                }
                Self::push_sb_reply(replies, 100 + CMD_SET_STOPSIZE, &[self.cfg.stop_bits]);
            }
            CMD_SET_CONTROL => {
                let code = payload.first().copied().unwrap_or(0);
                let reply_val = match code {
                    5 => {
                        events.push(Rfc2217Event::SetBreak(true));
                        5
                    }
                    6 => {
                        events.push(Rfc2217Event::SetBreak(false));
                        6
                    }
                    7 => if self.dtr { 8 } else { 9 },
                    8 => {
                        self.dtr = true;
                        events.push(Rfc2217Event::SetDtr(true));
                        8
                    }
                    9 => {
                        self.dtr = false;
                        events.push(Rfc2217Event::SetDtr(false));
                        9
                    }
                    10 => if self.rts { 11 } else { 12 },
                    11 => {
                        self.rts = true;
                        events.push(Rfc2217Event::SetRts(true));
                        11
                    }
                    12 => {
                        self.rts = false;
                        events.push(Rfc2217Event::SetRts(false));
                        12
                    }
                    other => other,
                };
                Self::push_sb_reply(replies, 100 + CMD_SET_CONTROL, &[reply_val]);
            }
            CMD_PURGE_DATA => {
                let mask = payload.first().copied().unwrap_or(3);
                events.push(Rfc2217Event::Purge {
                    rx: mask == 1 || mask == 3,
                    tx: mask == 2 || mask == 3,
                });
                Self::push_sb_reply(replies, 100 + CMD_PURGE_DATA, &[mask]);
            }
            0 => {
                // SIGNATURE
                Self::push_sb_reply(replies, 100, b"Yunshu-RFC2217");
            }
            other => {
                Self::push_sb_reply(replies, 100 + other, payload);
            }
        }
    }
}

// ───────────────────────── 本地串口 → TCP/RFC2217 桥接服务 ─────────────────────────

pub struct SerialBridgeServer {
    pub tcp_port: u16,
    stop: Arc<AtomicBool>,
}

impl SerialBridgeServer {
    /// 打开指定串口并在 `127.0.0.1:0` 上开启 RFC 2217 + Raw TCP 桥接服务（支持断线后复用同一串口）
    pub fn start(port_name: String, initial_baud: u32) -> Result<Self> {
        #[cfg(not(any(windows, unix)))]
        {
            let _ = (port_name, initial_baud);
            bail!("serial bridge is not supported on this platform");
        }
        #[cfg(any(windows, unix))]
        {
            // 先尝试打开一次验证串口可用且未被其它程序占用，然后关闭留给每次客户端连入独占打开（方便烧录工具反复重连）
            let probe = NativeSerial::open(&port_name, initial_baud)?;
            drop(probe);

            let listener = StdTcpListener::bind(("127.0.0.1", 0))
                .context("bind loopback serial bridge")?;
            let tcp_port = listener.local_addr()?.port();
            listener.set_nonblocking(true)?;
            let stop = Arc::new(AtomicBool::new(false));
            let stop_bg = stop.clone();
            let port_bg = port_name.clone();

            std::thread::Builder::new()
                .name(format!("yunshu-serial-{tcp_port}"))
                .spawn(move || {
                    info!(tcp_port, port = %port_bg, initial_baud, "serial RFC2217/TCP bridge started");
                    while !stop_bg.load(Ordering::Acquire) {
                        match listener.accept() {
                            Ok((stream, _)) => {
                                let _ = stream.set_nodelay(true);
                                let _ = stream.set_read_timeout(Some(Duration::from_millis(20)));
                                serve_serial_client(stream, &port_bg, initial_baud, &stop_bg);
                            }
                            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                                std::thread::sleep(Duration::from_millis(25));
                            }
                            Err(e) => {
                                warn!(tcp_port, "serial bridge accept ended: {e}");
                                break;
                            }
                        }
                    }
                    info!(tcp_port, port = %port_bg, "serial bridge stopped");
                })
                .context("spawn serial bridge thread")?;

            Ok(Self { tcp_port, stop })
        }
    }
}

impl Drop for SerialBridgeServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

#[cfg(any(windows, unix))]
fn serve_serial_client(
    mut tcp: std::net::TcpStream,
    port_name: &str,
    initial_baud: u32,
    stop: &AtomicBool,
) {
    let mut serial = match NativeSerial::open(port_name, initial_baud) {
        Ok(s) => s,
        Err(e) => {
            warn!(port = %port_name, "failed to open serial for tunnel client: {e:#}");
            return;
        }
    };
    let mut parser = Rfc2217Parser::new(initial_baud);
    let mut tcp_buf = [0u8; 4096];
    let mut ser_buf = [0u8; 4096];

    while !stop.load(Ordering::Acquire) {
        // 1. 读 TCP → 写串口 / 执行 RFC 2217 控制命令
        match tcp.read(&mut tcp_buf) {
            Ok(0) => break,
            Ok(n) => {
                let (events, replies) = parser.feed(&tcp_buf[..n]);
                if !replies.is_empty() && tcp.write_all(&replies).is_err() {
                    break;
                }
                let mut config_dirty = false;
                for ev in events {
                    match ev {
                        Rfc2217Event::Data(d) => {
                            if serial.write_all_bytes(&d).is_err() {
                                return;
                            }
                        }
                        Rfc2217Event::SetBaud(b) => {
                            serial.cfg.baud = b;
                            config_dirty = true;
                        }
                        Rfc2217Event::SetDataBits(bits) => {
                            serial.cfg.data_bits = bits;
                            config_dirty = true;
                        }
                        Rfc2217Event::SetParity(p) => {
                            serial.cfg.parity = p;
                            config_dirty = true;
                        }
                        Rfc2217Event::SetStopBits(s) => {
                            serial.cfg.stop_bits = s;
                            config_dirty = true;
                        }
                        Rfc2217Event::SetDtr(h) => serial.set_dtr(h),
                        Rfc2217Event::SetRts(h) => serial.set_rts(h),
                        Rfc2217Event::SetBreak(on) => serial.set_break(on),
                        Rfc2217Event::Purge { rx, tx } => serial.purge(rx, tx),
                    }
                }
                if config_dirty {
                    let _ = serial.apply_config();
                }
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut => {}
            Err(_) => break,
        }

        // 2. 读串口 → 写 TCP
        match serial.read_chunk(&mut ser_buf) {
            Ok(0) => {}
            Ok(n) => {
                let out = parser.encode_outgoing(&ser_buf[..n]);
                if tcp.write_all(&out).is_err() {
                    break;
                }
            }
            Err(e) => {
                debug!(port = %port_name, "serial read ended: {e:#}");
                break;
            }
        }
    }
}

// ───────────────────────── macOS / Linux 免驱虚拟串口 PTY 桥 ─────────────────────────

pub struct PtyBridge {
    pub path: String,
    #[cfg(unix)]
    task: Option<AbortHandle>,
}

impl PtyBridge {
    /// 在 macOS / Linux 上创建免驱虚拟串口符号链接 `/tmp/yunshu-tty-<tcp_port>`，桥接到 `127.0.0.1:<tcp_port>`；
    /// Windows 不使用 PTY（直接使用 `rfc2217://127.0.0.1:<port>` 或可选 `com0com`），返回 `Ok(None)`。
    pub fn start_for_port(tcp_port: u16) -> Result<Option<Self>> {
        #[cfg(not(unix))]
        {
            let _ = tcp_port;
            Ok(None)
        }
        #[cfg(unix)]
        {
            use std::ffi::CStr;
            use std::os::fd::RawFd;
            let mut master: RawFd = -1;
            let mut slave: RawFd = -1;
            let rc = unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            };
            if rc != 0 || master < 0 || slave < 0 {
                bail!("openpty failed: {}", std::io::Error::last_os_error());
            }
            unsafe {
                let mut tio: libc::termios = std::mem::zeroed();
                if libc::tcgetattr(slave, &mut tio) == 0 {
                    libc::cfmakeraw(&mut tio);
                    let _ = libc::tcsetattr(slave, libc::TCSANOW, &tio);
                }
            }
            let slave_ptr = unsafe { libc::ptsname(master) };
            if slave_ptr.is_null() {
                unsafe {
                    libc::close(master);
                    libc::close(slave);
                }
                bail!("ptsname returned null");
            }
            let slave_path = unsafe { CStr::from_ptr(slave_ptr) }
                .to_string_lossy()
                .to_string();
            let link_path = format!("/tmp/yunshu-tty-{tcp_port}");
            let _ = std::fs::remove_file(&link_path);
            std::os::unix::fs::symlink(&slave_path, &link_path)
                .with_context(|| format!("symlink {link_path} -> {slave_path}"))?;

            let stop = Arc::new(AtomicBool::new(false));
            let stop_bg = stop.clone();
            let handle = tokio::spawn(async move {
                // 保持 slave 打开避免对端全部关闭时 master 立即 EIO
                let _slave_guard = FdGuard(slave);
                let _master_guard = FdGuard(master);
                unsafe {
                    let flags = libc::fcntl(master, libc::F_GETFL);
                    libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK);
                }
                let mut pending = Vec::new();
                while !stop_bg.load(Ordering::Acquire) {
                    // 等本地 IDE / 烧录工具往 PTY 写入或打开后，再连向隧道端口
                    let mut pbuf = [0u8; 4096];
                    let n = unsafe { libc::read(master, pbuf.as_mut_ptr().cast(), pbuf.len()) };
                    if n > 0 {
                        pending.extend_from_slice(&pbuf[..n as usize]);
                        if let Ok(mut sock) = TcpStream::connect(("127.0.0.1", tcp_port)).await {
                            let _ = sock.set_nodelay(true);
                            if !pending.is_empty() && sock.write_all(&pending).await.is_err() {
                                pending.clear();
                                continue;
                            }
                            pending.clear();
                            let mut sbuf = [0u8; 4096];
                            loop {
                                if stop_bg.load(Ordering::Acquire) {
                                    break;
                                }
                                // PTY -> TCP
                                let rn = unsafe {
                                    libc::read(master, pbuf.as_mut_ptr().cast(), pbuf.len())
                                };
                                if rn > 0 && sock.write_all(&pbuf[..rn as usize]).await.is_err() {
                                    break;
                                }
                                // TCP -> PTY
                                match tokio::time::timeout(
                                    Duration::from_millis(12),
                                    sock.read(&mut sbuf),
                                )
                                .await
                                {
                                    Ok(Ok(0)) | Ok(Err(_)) => break,
                                    Ok(Ok(sn)) => {
                                        let mut off = 0;
                                        while off < sn {
                                            let wn = unsafe {
                                                libc::write(
                                                    master,
                                                    sbuf[off..sn].as_ptr().cast(),
                                                    sn - off,
                                                )
                                            };
                                            if wn <= 0 {
                                                break;
                                            }
                                            off += wn as usize;
                                        }
                                    }
                                    Err(_) => {}
                                }
                            }
                        }
                    } else {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                }
            });

            Ok(Some(Self {
                path: link_path,
                task: Some(handle.abort_handle()),
            }))
        }
    }
}

#[cfg(unix)]
struct FdGuard(std::os::fd::RawFd);
#[cfg(unix)]
impl Drop for FdGuard {
    fn drop(&mut self) {
        unsafe {
            libc::close(self.0);
        }
    }
}

impl Drop for PtyBridge {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(h) = self.task.take() {
            h.abort();
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc2217_parses_baud_dtr_rts_and_escapes_iac() {
        let mut p = Rfc2217Parser::new(115200);
        assert!(!p.rfc2217_active);
        // Raw binary bytes containing 0xFF pass straight through before RFC2217 negotiation
        let (evs0, rep0) = p.feed(&[0x01, 0xff, 0x02]);
        assert!(!p.rfc2217_active);
        assert!(rep0.is_empty());
        assert_eq!(evs0, vec![Rfc2217Event::Data(vec![0x01, 0xff, 0x02])]);

        // Negotiate COM-PORT-OPTION + SET-BAUDRATE 921600 + DTR OFF + RTS ON + payload with 0xFF
        let mut req = vec![IAC, DO, OPT_COM_PORT];
        req.extend_from_slice(&[IAC, SB, OPT_COM_PORT, CMD_SET_BAUDRATE]);
        req.extend_from_slice(&921600u32.to_be_bytes());
        req.extend_from_slice(&[IAC, SE]);
        req.extend_from_slice(&[IAC, SB, OPT_COM_PORT, CMD_SET_CONTROL, 9, IAC, SE]); // DTR OFF
        req.extend_from_slice(&[IAC, SB, OPT_COM_PORT, CMD_SET_CONTROL, 11, IAC, SE]); // RTS ON
        req.extend_from_slice(&[0xaa, IAC, IAC, 0x55]);

        let (evs, replies) = p.feed(&req);
        assert!(p.rfc2217_active);
        assert_eq!(p.cfg.baud, 921600);
        assert!(!p.dtr);
        assert!(p.rts);
        assert_eq!(
            evs,
            vec![
                Rfc2217Event::SetBaud(921600),
                Rfc2217Event::SetDtr(false),
                Rfc2217Event::SetRts(true),
                Rfc2217Event::Data(vec![0xaa, 0xff, 0x55]),
            ]
        );
        // Replies include WILL COM-PORT + baud/dtr/rts server confirmations
        assert!(replies.starts_with(&[IAC, WILL, OPT_COM_PORT]));
        assert_eq!(p.encode_outgoing(&[0x10, 0xff, 0x20]), vec![0x10, 0xff, 0xff, 0x20]);
    }
}

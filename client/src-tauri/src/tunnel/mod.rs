//! 桌面端（Windows / macOS / Linux）双向串口/烧录桥接、USB/IP 与内网端口转发本机管理器。

pub mod host;
pub mod serial;
pub mod usbip;

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use airhand_proto::remote::{SerialPortInfo, UsbDeviceInfo};
use serde::Serialize;

use serial::{PtyBridge, SerialBridgeServer, list_serial_ports};
use usbip::{
    attach_usb_device, bind_usb_device, detach_usb_device, detach_usb_target, install_usbip_driver,
    list_usb_devices, platform_name, unbind_usb_device, usbip_client_ready, usbip_server_ready,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDevicesReport {
    pub platform: String,
    pub usbip_server_ready: bool,
    pub usbip_client_ready: bool,
    pub serial_ports: Vec<SerialPortInfo>,
    pub usb_devices: Vec<UsbDeviceInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShareStarted {
    pub share_id: String,
    pub port: u16,
    pub busid: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAttachResult {
    pub attached: bool,
    pub port_num: Option<String>,
    pub message: Option<String>,
}

enum LocalShare {
    #[allow(dead_code)]
    Serial(SerialBridgeServer),
    UsbIp(String),
}

#[derive(Default)]
struct LocalManager {
    shares: HashMap<String, LocalShare>,
    ptys: HashMap<u16, PtyBridge>,
    attached_usbip: HashMap<String, (String, u16, String)>,
}

fn manager() -> &'static Mutex<LocalManager> {
    static M: OnceLock<Mutex<LocalManager>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(LocalManager::default()))
}

pub fn probe_local() -> LocalDevicesReport {
    LocalDevicesReport {
        platform: platform_name(),
        usbip_server_ready: usbip_server_ready(),
        usbip_client_ready: usbip_client_ready(),
        serial_ports: list_serial_ports(),
        usb_devices: list_usb_devices(),
    }
}

pub fn start_local_serial_share(port: String, baud: u32) -> Result<LocalShareStarted, String> {
    let srv = SerialBridgeServer::start(port.clone(), baud).map_err(|e| format!("{e:#}"))?;
    let tcp_port = srv.tcp_port;
    let share_id = format!("serial:{port}");
    manager()
        .lock()
        .unwrap()
        .shares
        .insert(share_id.clone(), LocalShare::Serial(srv));
    Ok(LocalShareStarted {
        share_id,
        port: tcp_port,
        busid: None,
    })
}

pub fn start_local_usb_share(busid: String) -> Result<LocalShareStarted, String> {
    let tcp_port = bind_usb_device(&busid).map_err(|e| format!("{e:#}"))?;
    let share_id = format!("usbip:{busid}");
    manager()
        .lock()
        .unwrap()
        .shares
        .insert(share_id.clone(), LocalShare::UsbIp(busid.clone()));
    Ok(LocalShareStarted {
        share_id,
        port: tcp_port,
        busid: Some(busid),
    })
}

pub fn stop_local_share(share_id: &str) {
    if let Some(share) = manager().lock().unwrap().shares.remove(share_id)
        && let LocalShare::UsbIp(busid) = share
    {
        std::thread::spawn(move || unbind_usb_device(&busid));
    }
}

pub fn create_local_pty(tcp_port: u16) -> Result<Option<String>, String> {
    let pty = PtyBridge::start_for_port(tcp_port).map_err(|e| format!("{e:#}"))?;
    let path = pty.as_ref().map(|p| p.path.clone());
    if let Some(p) = pty {
        manager().lock().unwrap().ptys.insert(tcp_port, p);
    }
    Ok(path)
}

pub fn stop_local_pty(tcp_port: u16) {
    manager().lock().unwrap().ptys.remove(&tcp_port);
}

pub fn attach_local_usbip(bind_host: String, tcp_port: u16, busid: String) -> LocalAttachResult {
    match attach_usb_device(&bind_host, tcp_port, &busid) {
        Ok(port_num) => {
            if let Some(ref p) = port_num {
                manager()
                    .lock()
                    .unwrap()
                    .attached_usbip
                    .insert(p.clone(), (bind_host, tcp_port, busid));
            }
            LocalAttachResult {
                attached: true,
                port_num,
                message: None,
            }
        }
        Err(e) => LocalAttachResult {
            attached: false,
            port_num: None,
            message: Some(format!("{e:#}")),
        },
    }
}

pub fn install_local_usbip_driver(role: String) -> Result<String, String> {
    install_usbip_driver(&role).map_err(|e| format!("{e:#}"))
}

pub fn detach_local_usbip(port_num: String) {
    let meta = manager().lock().unwrap().attached_usbip.remove(&port_num);
    if let Some((host, tcp_port, busid)) = meta {
        detach_usb_target(&host, tcp_port, &busid, Some(&port_num));
    } else {
        detach_usb_device(&port_num);
    }
}

/// 控制台退出时释放所有本地串口桥、PTY 与 USB/IP 共享绑定
pub fn shutdown_all() {
    let mut guard = manager().lock().unwrap();
    guard.ptys.clear();
    for (p, (host, tcp_port, busid)) in guard.attached_usbip.drain() {
        detach_usb_target(&host, tcp_port, &busid, Some(&p));
    }
    for (_, share) in guard.shares.drain() {
        if let LocalShare::UsbIp(busid) = share {
            unbind_usb_device(&busid);
        }
    }
}

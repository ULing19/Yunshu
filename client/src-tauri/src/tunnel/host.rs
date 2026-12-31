//! 被控端隧道、串口与 USB/IP 共享处理器（每个桌面 `HostSession` 持有一份，会话断开时自动全量释放）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use airhand_link::host::Outbox;
use airhand_proto::remote::{TUNNEL_MAX_CHUNK, TunnelMsg};
use airhand_proto::session::HostMsg;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tracing::{debug, info, warn};

use super::serial::{PtyBridge, SerialBridgeServer, list_serial_ports};
use super::usbip::{
    attach_usb_device, bind_usb_device, detach_usb_device, list_usb_devices, platform_name,
    unbind_usb_device, usbip_client_ready, usbip_server_ready,
};

const MAX_CONNS: usize = 128;
const MAX_LISTENERS: usize = 32;
const WRITE_MAX_BYTES: usize = 16 * 1024 * 1024;

struct HostConn {
    write_tx: mpsc::UnboundedSender<Vec<u8>>,
    pending_bytes: Arc<AtomicUsize>,
    opened_tx: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    task: AbortHandle,
}

struct ReverseListener {
    task: AbortHandle,
    pty: Option<PtyBridge>,
    usbip_port_num: Option<String>,
}

enum SharedHostDevice {
    #[allow(dead_code)]
    Serial(SerialBridgeServer),
    UsbIp(String),
}

struct Inner {
    /// 被控端反向发起连接的编号始终为偶数（2, 4, 6...）
    next_conn_id: AtomicU32,
    conns: Mutex<HashMap<u32, HostConn>>,
    listeners: Mutex<HashMap<u32, ReverseListener>>,
    shared: Mutex<HashMap<String, SharedHostDevice>>,
}

pub struct HostTunnels {
    inner: Arc<Inner>,
}

impl Default for HostTunnels {
    fn default() -> Self {
        Self {
            inner: Arc::new(Inner {
                next_conn_id: AtomicU32::new(2),
                conns: Mutex::new(HashMap::new()),
                listeners: Mutex::new(HashMap::new()),
                shared: Mutex::new(HashMap::new()),
            }),
        }
    }
}

impl HostTunnels {
    pub fn handle(&self, msg: TunnelMsg, out: &Outbox) {
        match msg {
            TunnelMsg::Open {
                conn_id,
                host,
                port,
            } => self.handle_open(conn_id, host, port, out.clone()),
            TunnelMsg::Opened { conn_id } => {
                if let Some(h) = self.inner.conns.lock().unwrap().get_mut(&conn_id)
                    && let Some(tx) = h.opened_tx.take()
                {
                    let _ = tx.send(Ok(()));
                }
            }
            TunnelMsg::Data { conn_id, data } => {
                if data.is_empty() {
                    return;
                }
                let len = data.len();
                let mut overflow = false;
                if let Some(h) = self.inner.conns.lock().unwrap().get(&conn_id) {
                    let prev = h.pending_bytes.fetch_add(len, Ordering::Relaxed);
                    if prev + len > WRITE_MAX_BYTES {
                        h.pending_bytes.fetch_sub(len, Ordering::Relaxed);
                        overflow = true;
                    } else if h.write_tx.send(data).is_err() {
                        h.pending_bytes.fetch_sub(len, Ordering::Relaxed);
                    }
                }
                if overflow
                    && let Some(h) = self.inner.conns.lock().unwrap().remove(&conn_id)
                {
                    warn!(conn_id, "host tunnel write buffer overflow; closing connection");
                    h.task.abort();
                    let _ = out.send(&HostMsg::Tunnel(TunnelMsg::Close {
                        conn_id,
                        error: Some("write buffer overflow".into()),
                    }));
                }
            }
            TunnelMsg::Close { conn_id, error } => {
                if let Some(mut h) = self.inner.conns.lock().unwrap().remove(&conn_id) {
                    if let Some(tx) = h.opened_tx.take() {
                        let _ = tx.send(Err(error.unwrap_or_else(|| "closed".into())));
                    }
                    let _ = h.write_tx.send(Vec::new());
                }
            }
            TunnelMsg::Listen {
                rule_id,
                bind_port,
                kind,
                label,
                busid,
            } => self.handle_listen(rule_id, bind_port, kind, label, busid, out.clone()),
            TunnelMsg::Unlisten { rule_id } => self.remove_listener(rule_id),
            TunnelMsg::ProbeDevices { req_id } => {
                let out_bg = out.clone();
                tokio::task::spawn_blocking(move || {
                    let report = TunnelMsg::DevicesReport {
                        req_id,
                        platform: platform_name(),
                        usbip_server_ready: usbip_server_ready(),
                        usbip_client_ready: usbip_client_ready(),
                        serial_ports: list_serial_ports(),
                        usb_devices: list_usb_devices(),
                    };
                    let _ = out_bg.send(&HostMsg::Tunnel(report));
                });
            }
            TunnelMsg::ShareDevice {
                req_id,
                kind,
                id,
                baud,
            } => self.handle_share_device(req_id, kind, id, baud.unwrap_or(115200), out.clone()),
            TunnelMsg::UnshareDevice { kind, id } => {
                let key = format!("{kind}:{id}");
                if let Some(dev) = self.inner.shared.lock().unwrap().remove(&key)
                    && let SharedHostDevice::UsbIp(busid) = dev
                {
                    std::thread::spawn(move || unbind_usb_device(&busid));
                }
            }
            TunnelMsg::Listening { .. }
            | TunnelMsg::DevicesReport { .. }
            | TunnelMsg::DeviceShared { .. } => {}
        }
    }

    fn handle_open(&self, conn_id: u32, host: String, port: u16, out: Outbox) {
        if self.inner.conns.lock().unwrap().len() >= MAX_CONNS {
            let _ = out.send(&HostMsg::Tunnel(TunnelMsg::Close {
                conn_id,
                error: Some("host tunnel connection limit reached".into()),
            }));
            return;
        }
        let target_host = if host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            host.trim().to_string()
        };
        let (write_tx, mut write_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let pending_bytes = Arc::new(AtomicUsize::new(0));
        let pending_wr = pending_bytes.clone();
        let inner = self.inner.clone();
        let task = tokio::spawn(async move {
            let stream = match tokio::time::timeout(
                Duration::from_secs(10),
                TcpStream::connect((target_host.as_str(), port)),
            )
            .await
            {
                Ok(Ok(s)) => s,
                Ok(Err(e)) => {
                    let _ = out
                        .send_wait(&HostMsg::Tunnel(TunnelMsg::Close {
                            conn_id,
                            error: Some(format!("connect {target_host}:{port} failed: {e}")),
                        }))
                        .await;
                    inner.conns.lock().unwrap().remove(&conn_id);
                    return;
                }
                Err(_) => {
                    let _ = out
                        .send_wait(&HostMsg::Tunnel(TunnelMsg::Close {
                            conn_id,
                            error: Some("host dial timeout".into()),
                        }))
                        .await;
                    inner.conns.lock().unwrap().remove(&conn_id);
                    return;
                }
            };
            let _ = stream.set_nodelay(true);
            if out
                .send_wait(&HostMsg::Tunnel(TunnelMsg::Opened { conn_id }))
                .await
                .is_err()
            {
                inner.conns.lock().unwrap().remove(&conn_id);
                return;
            }
            let (mut rd, mut wr) = stream.into_split();
            let out_rd = out.clone();
            let reader = async move {
                let mut buf = vec![0u8; TUNNEL_MAX_CHUNK];
                loop {
                    match rd.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if out_rd
                                .send_wait(&HostMsg::Tunnel(TunnelMsg::Data {
                                    conn_id,
                                    data: buf[..n].to_vec(),
                                }))
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                    }
                }
            };
            let writer = async move {
                while let Some(chunk) = write_rx.recv().await {
                    if chunk.is_empty() {
                        break;
                    }
                    pending_wr.fetch_sub(chunk.len(), Ordering::Relaxed);
                    if wr.write_all(&chunk).await.is_err() {
                        break;
                    }
                }
                let _ = wr.shutdown().await;
            };
            tokio::select! {
                _ = reader => {}
                _ = writer => {}
            }
            inner.conns.lock().unwrap().remove(&conn_id);
            let _ = out
                .send_wait(&HostMsg::Tunnel(TunnelMsg::Close {
                    conn_id,
                    error: None,
                }))
                .await;
        });

        self.inner.conns.lock().unwrap().insert(
            conn_id,
            HostConn {
                write_tx,
                pending_bytes,
                opened_tx: None,
                task: task.abort_handle(),
            },
        );
    }

    fn handle_listen(
        &self,
        rule_id: u32,
        bind_port: u16,
        kind: Option<String>,
        _label: Option<String>,
        busid: Option<String>,
        out: Outbox,
    ) {
        self.remove_listener(rule_id);
        if self.inner.listeners.lock().unwrap().len() >= MAX_LISTENERS {
            let _ = out.send(&HostMsg::Tunnel(TunnelMsg::Listening {
                rule_id,
                port: 0,
                pty_path: None,
                usbip_attached: None,
                error: Some("too many reverse listeners on host".into()),
            }));
            return;
        }
        let inner = self.inner.clone();
        let kind_s = kind.unwrap_or_else(|| "tcp".into());
        tokio::spawn(async move {
            // USB/IP 模式下优先绑定 3240 端口（Windows usbip-win2 仅连 3240；若 127.0.0.1:3240 已被 usbipd-win 占用则顺延 127.0.0.2..16:3240）
            let (listener, bind_host) = if bind_port == 0 && kind_s == "usbip" {
                let mut bound: Option<(TcpListener, String)> = None;
                for last_octet in 1u8..=16u8 {
                    let ip = format!("127.0.0.{last_octet}");
                    if let Ok(l) = TcpListener::bind((ip.as_str(), 3240)).await {
                        bound = Some((l, ip));
                        break;
                    }
                    if !cfg!(windows) {
                        break;
                    }
                }
                match bound {
                    Some(pair) => pair,
                    None => match TcpListener::bind(("127.0.0.1", 0)).await {
                        Ok(l) => (l, "127.0.0.1".to_string()),
                        Err(e) => {
                            let _ = out
                                .send_wait(&HostMsg::Tunnel(TunnelMsg::Listening {
                                    rule_id,
                                    port: 0,
                                    pty_path: None,
                                    usbip_attached: None,
                                    error: Some(format!("host bind 127.0.0.1:3240 failed: {e}")),
                                }))
                                .await;
                            return;
                        }
                    },
                }
            } else {
                match TcpListener::bind(("127.0.0.1", bind_port)).await {
                    Ok(l) => (l, "127.0.0.1".to_string()),
                    Err(e) => {
                        let _ = out
                            .send_wait(&HostMsg::Tunnel(TunnelMsg::Listening {
                                rule_id,
                                port: 0,
                                pty_path: None,
                                usbip_attached: None,
                                error: Some(format!("host bind 127.0.0.1:{bind_port} failed: {e}")),
                            }))
                            .await;
                        return;
                    }
                }
            };
            let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(bind_port);
            info!(rule_id, bind_host = %bind_host, actual_port, kind = %kind_s, "host reverse tunnel listening");

            // macOS / Linux 串口模式下自动创建免驱虚拟串口 /tmp/yunshu-tty-<port>
            let pty = if kind_s == "serial" {
                match PtyBridge::start_for_port(actual_port) {
                    Ok(p) => p,
                    Err(e) => {
                        warn!(rule_id, "couldn't create host PTY bridge: {e:#}");
                        None
                    }
                }
            } else {
                None
            };
            let pty_path = pty.as_ref().map(|p| p.path.clone());

            let inner_accept = inner.clone();
            let out_accept = out.clone();
            let accept_task = tokio::spawn(async move {
                loop {
                    let (stream, _) = match listener.accept().await {
                        Ok(pair) => pair,
                        Err(e) => {
                            debug!(rule_id, "host reverse listener ended: {e}");
                            break;
                        }
                    };
                    let _ = stream.set_nodelay(true);
                    spawn_reverse_host_conn(inner_accept.clone(), rule_id, stream, out_accept.clone());
                }
            });

            // USB/IP 模式下尝试自动挂载为电脑原生 USB 外设；未装驱动或失败时返回清晰提示给控制端
            let mut usbip_attached: Option<bool> = None;
            let mut usbip_port_num: Option<String> = None;
            let mut attach_hint: Option<String> = None;
            if kind_s == "usbip" {
                if let Some(ref b_id) = busid {
                    let b_clone = b_id.clone();
                    let h_clone = bind_host.clone();
                    match tokio::task::spawn_blocking(move || {
                        attach_usb_device(&h_clone, actual_port, &b_clone)
                    })
                    .await
                    {
                        Ok(Ok(pnum)) => {
                            usbip_attached = Some(true);
                            usbip_port_num = pnum;
                        }
                        Ok(Err(e)) => {
                            let msg = format!("{e:#}");
                            warn!(rule_id, "auto usbip attach failed: {msg}");
                            usbip_attached = Some(false);
                            attach_hint = Some(msg);
                        }
                        Err(_) => {
                            usbip_attached = Some(false);
                        }
                    }
                } else {
                    usbip_attached = Some(false);
                }
            }

            inner.listeners.lock().unwrap().insert(
                rule_id,
                ReverseListener {
                    task: accept_task.abort_handle(),
                    pty,
                    usbip_port_num,
                },
            );

            let _ = out
                .send_wait(&HostMsg::Tunnel(TunnelMsg::Listening {
                    rule_id,
                    port: actual_port,
                    pty_path,
                    usbip_attached,
                    error: attach_hint,
                }))
                .await;
        });
    }

    fn remove_listener(&self, rule_id: u32) {
        if let Some(l) = self.inner.listeners.lock().unwrap().remove(&rule_id) {
            l.task.abort();
            drop(l.pty);
            if let Some(pnum) = l.usbip_port_num {
                std::thread::spawn(move || detach_usb_device(&pnum));
            }
        }
    }

    fn handle_share_device(
        &self,
        req_id: u32,
        kind: String,
        id: String,
        baud: u32,
        out: Outbox,
    ) {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let key = format!("{kind}:{id}");
            let res: anyhow::Result<u16> = (|| match kind.as_str() {
                "serial" => {
                    let srv = SerialBridgeServer::start(id.clone(), baud)?;
                    let port = srv.tcp_port;
                    inner
                        .shared
                        .lock()
                        .unwrap()
                        .insert(key, SharedHostDevice::Serial(srv));
                    Ok(port)
                }
                "usbip" => {
                    let port = bind_usb_device(&id)?;
                    inner
                        .shared
                        .lock()
                        .unwrap()
                        .insert(key, SharedHostDevice::UsbIp(id.clone()));
                    Ok(port)
                }
                other => Err(anyhow::anyhow!("unsupported share kind: {other}")),
            })();
            let reply = match res {
                Ok(port) => TunnelMsg::DeviceShared {
                    req_id,
                    port,
                    error: None,
                },
                Err(e) => TunnelMsg::DeviceShared {
                    req_id,
                    port: 0,
                    error: Some(format!("{e:#}")),
                },
            };
            let _ = out.send(&HostMsg::Tunnel(reply));
        });
    }
}

fn spawn_reverse_host_conn(inner: Arc<Inner>, rule_id: u32, stream: TcpStream, out: Outbox) {
    if inner.conns.lock().unwrap().len() >= MAX_CONNS {
        return;
    }
    let conn_id = inner.next_conn_id.fetch_add(2, Ordering::Relaxed);
    let (write_tx, mut write_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let pending_bytes = Arc::new(AtomicUsize::new(0));
    let pending_wr = pending_bytes.clone();
    let (opened_tx, opened_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let inner_task = inner.clone();

    let task = tokio::spawn(async move {
        if out
            .send_wait(&HostMsg::Tunnel(TunnelMsg::Open {
                conn_id,
                host: format!("rule:{rule_id}"),
                port: 0,
            }))
            .await
            .is_err()
        {
            inner_task.conns.lock().unwrap().remove(&conn_id);
            return;
        }
        match tokio::time::timeout(Duration::from_secs(12), opened_rx).await {
            Ok(Ok(Ok(()))) => {}
            _ => {
                inner_task.conns.lock().unwrap().remove(&conn_id);
                let _ = out
                    .send_wait(&HostMsg::Tunnel(TunnelMsg::Close {
                        conn_id,
                        error: None,
                    }))
                    .await;
                return;
            }
        }
        let (mut rd, mut wr) = stream.into_split();
        let out_rd = out.clone();
        let reader = async move {
            let mut buf = vec![0u8; TUNNEL_MAX_CHUNK];
            loop {
                match rd.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if out_rd
                            .send_wait(&HostMsg::Tunnel(TunnelMsg::Data {
                                conn_id,
                                data: buf[..n].to_vec(),
                            }))
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }
        };
        let writer = async move {
            while let Some(chunk) = write_rx.recv().await {
                if chunk.is_empty() {
                    break;
                }
                pending_wr.fetch_sub(chunk.len(), Ordering::Relaxed);
                if wr.write_all(&chunk).await.is_err() {
                    break;
                }
            }
            let _ = wr.shutdown().await;
        };
        tokio::select! {
            _ = reader => {}
            _ = writer => {}
        }
        inner_task.conns.lock().unwrap().remove(&conn_id);
        let _ = out
            .send_wait(&HostMsg::Tunnel(TunnelMsg::Close {
                conn_id,
                error: None,
            }))
            .await;
    });

    inner.conns.lock().unwrap().insert(
        conn_id,
        HostConn {
            write_tx,
            pending_bytes,
            opened_tx: Some(opened_tx),
            task: task.abort_handle(),
        },
    );
}

impl Drop for HostTunnels {
    fn drop(&mut self) {
        for (_, l) in self.inner.listeners.lock().unwrap().drain() {
            l.task.abort();
            drop(l.pty);
            if let Some(pnum) = l.usbip_port_num {
                std::thread::spawn(move || detach_usb_device(&pnum));
            }
        }
        for (_, h) in self.inner.conns.lock().unwrap().drain() {
            h.task.abort();
        }
        for (_, dev) in self.inner.shared.lock().unwrap().drain() {
            if let SharedHostDevice::UsbIp(busid) = dev {
                std::thread::spawn(move || unbind_usb_device(&busid));
            }
        }
    }
}

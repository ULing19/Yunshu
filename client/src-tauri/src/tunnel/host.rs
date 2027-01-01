//! 被控端隧道、串口与 USB/IP 共享处理器（每个桌面 `HostSession` 持有一份，会话断开时自动全量释放）。

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
    attach_usb_device, bind_usb_device, detach_usb_device, detach_usb_target, list_usb_devices,
    platform_name, unbind_usb_device, usbip_client_ready, usbip_server_ready,
};

const MAX_CONNS: usize = 128;
const MAX_LISTENERS: usize = 32;
const WRITE_MAX_BYTES: usize = 16 * 1024 * 1024;

struct HostConn {
    rule_id: Option<u32>,
    write_tx: mpsc::UnboundedSender<Vec<u8>>,
    pending_bytes: Arc<AtomicUsize>,
    opened_tx: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    task: AbortHandle,
}

struct ReverseListener {
    task: AbortHandle,
    pty: Option<PtyBridge>,
    bind_host: String,
    actual_port: u16,
    busid: Option<String>,
    usbip_port_num: Option<String>,
    cancelled: Arc<AtomicBool>,
}

/// 可选 USB/IP 线协议跟踪器（仅当环境变量 `YUNSHU_USBIP_TRACE` 指向日志路径时启用）
struct UsbIpTracer {
    file: Mutex<std::fs::File>,
    label: String,
    c2s: Mutex<(Vec<u8>, bool)>,
    s2c: Mutex<(Vec<u8>, bool)>,
    pending: Mutex<HashMap<u32, (u32, u32)>>, // seq -> (ep, dir)
}

impl UsbIpTracer {
    fn maybe_open(label: String) -> Option<Arc<Self>> {
        let path = std::env::var("YUNSHU_USBIP_TRACE").ok()?;
        let path = path.trim();
        if path.is_empty() {
            return None;
        }
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .ok()?;
        Some(Arc::new(Self {
            file: Mutex::new(file),
            label,
            c2s: Mutex::new((Vec::new(), false)),
            s2c: Mutex::new((Vec::new(), false)),
            pending: Mutex::new(HashMap::new()),
        }))
    }

    fn log(&self, line: &str) {
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        if let Ok(mut f) = self.file.lock() {
            let _ = writeln!(f, "[{ms}] [{}] {line}", self.label);
            let _ = f.flush();
        }
    }

    fn hex(bytes: &[u8]) -> String {
        bytes
            .iter()
            .take(32)
            .map(|b| format!("{b:02x}"))
            .collect::<Vec<_>>()
            .join("")
    }

    fn on_c2s(&self, data: &[u8]) {
        let mut guard = self.c2s.lock().unwrap();
        let (buf, imported) = &mut *guard;
        buf.extend_from_slice(data);
        if !*imported {
            if buf.len() >= 8 {
                let ver = u16::from_be_bytes([buf[0], buf[1]]);
                let cmd = u16::from_be_bytes([buf[2], buf[3]]);
                if cmd == 0x8003 && buf.len() >= 40 {
                    let b = String::from_utf8_lossy(&buf[8..40])
                        .trim_end_matches('\0')
                        .to_string();
                    self.log(&format!("C->S OP_REQ_IMPORT ver=0x{ver:04x} busid={b}"));
                    buf.drain(..40);
                    *imported = true;
                } else if cmd == 0x8005 {
                    self.log(&format!("C->S OP_REQ_DEVLIST ver=0x{ver:04x}"));
                    buf.drain(..8);
                } else if buf.len() >= 8 {
                    self.log(&format!("C->S OP ver=0x{ver:04x} cmd=0x{cmd:04x} len={}", buf.len()));
                }
            }
            if !*imported {
                return;
            }
        }
        while buf.len() >= 48 {
            let cmd = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]);
            let seq = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
            let dir = u32::from_be_bytes([buf[12], buf[13], buf[14], buf[15]]);
            let ep = u32::from_be_bytes([buf[16], buf[17], buf[18], buf[19]]);
            if cmd == 1 {
                let tlen = u32::from_be_bytes([buf[24], buf[25], buf[26], buf[27]]) as usize;
                let total = 48 + if dir == 0 { tlen } else { 0 };
                if buf.len() < total {
                    break;
                }
                let setup = Self::hex(&buf[40..48]);
                let pay = if dir == 0 && tlen > 0 {
                    format!(" data={}", Self::hex(&buf[48..total]))
                } else {
                    String::new()
                };
                self.pending.lock().unwrap().insert(seq, (ep, dir));
                self.log(&format!(
                    "C->S SUBMIT seq={seq} ep={ep} dir={dir} len={tlen} setup={setup}{pay}"
                ));
                buf.drain(..total);
            } else if cmd == 2 {
                let target = u32::from_be_bytes([buf[20], buf[21], buf[22], buf[23]]);
                self.log(&format!("C->S UNLINK seq={seq} target={target}"));
                buf.drain(..48);
            } else {
                self.log(&format!("C->S UNKNOWN cmd={cmd} seq={seq} len={}", buf.len()));
                buf.clear();
                break;
            }
        }
    }

    fn on_s2c(&self, data: &[u8]) {
        let mut guard = self.s2c.lock().unwrap();
        let (buf, imported) = &mut *guard;
        buf.extend_from_slice(data);
        if !*imported {
            if buf.len() >= 8 {
                let ver = u16::from_be_bytes([buf[0], buf[1]]);
                let code = u16::from_be_bytes([buf[2], buf[3]]);
                let st = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
                if code == 0x0003 {
                    if st != 0 {
                        self.log(&format!("S->C OP_REP_IMPORT ver=0x{ver:04x} st={st}"));
                        buf.drain(..8);
                    } else if buf.len() >= 320 {
                        let spd = u32::from_be_bytes([buf[304], buf[305], buf[306], buf[307]]);
                        let vid = u16::from_be_bytes([buf[308], buf[309]]);
                        let pid = u16::from_be_bytes([buf[310], buf[311]]);
                        self.log(&format!(
                            "S->C OP_REP_IMPORT ok ver=0x{ver:04x} speed={spd} vidpid={vid:04x}:{pid:04x}"
                        ));
                        buf.drain(..320);
                        *imported = true;
                    }
                } else {
                    self.log(&format!("S->C OP code=0x{code:04x} st={st} len={}", buf.len()));
                    buf.clear();
                }
            }
            if !*imported {
                return;
            }
        }
        while buf.len() >= 48 {
            let cmd = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]);
            let seq = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
            let st = i32::from_be_bytes([buf[20], buf[21], buf[22], buf[23]]);
            let act = u32::from_be_bytes([buf[24], buf[25], buf[26], buf[27]]) as usize;
            if cmd == 3 {
                let meta = self.pending.lock().unwrap().get(&seq).copied();
                let extra = if meta.is_some_and(|(_, dir)| dir == 1) {
                    act
                } else {
                    0
                };
                let total = 48 + extra;
                if buf.len() < total {
                    break;
                }
                self.pending.lock().unwrap().remove(&seq);
                let pay = if extra > 0 {
                    format!(" data={}", Self::hex(&buf[48..total]))
                } else {
                    String::new()
                };
                let (ep, dir) = meta.unwrap_or((99, 99));
                self.log(&format!(
                    "S->C RET_SUBMIT seq={seq} ep={ep} dir={dir} st={st} act={act}{pay}"
                ));
                buf.drain(..total);
            } else if cmd == 4 {
                self.log(&format!("S->C RET_UNLINK seq={seq} st={st}"));
                buf.drain(..48);
            } else {
                self.log(&format!("S->C UNKNOWN cmd={cmd} seq={seq} len={}", buf.len()));
                buf.clear();
                break;
            }
        }
    }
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
                rule_id: None,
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
        let kind_s = kind.unwrap_or_else(|| "tcp".into());
        // 同一 busid 仅允许一个活跃反向监听器，防止重连/重插拔叠出重复虚拟端口
        if kind_s == "usbip"
            && let Some(ref b) = busid
        {
            let dups: Vec<u32> = self
                .inner
                .listeners
                .lock()
                .unwrap()
                .iter()
                .filter_map(|(rid, l)| (l.busid.as_deref() == Some(b.as_str())).then_some(*rid))
                .collect();
            for rid in dups {
                self.remove_listener(rid);
            }
        }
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
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancelled_bg = cancelled.clone();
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
            if cancelled_bg.load(Ordering::Acquire) {
                return;
            }
            let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(bind_port);
            info!(rule_id, bind_host = %bind_host, actual_port, kind = %kind_s, ?busid, "host reverse tunnel listening");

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
            let trace_prefix = if kind_s == "usbip" {
                Some(format!("r{rule_id}-{}", busid.as_deref().unwrap_or("usb")))
            } else {
                None
            };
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
                    let tracer = trace_prefix
                        .as_ref()
                        .and_then(|lbl| UsbIpTracer::maybe_open(lbl.clone()));
                    spawn_reverse_host_conn(
                        inner_accept.clone(),
                        rule_id,
                        stream,
                        out_accept.clone(),
                        tracer,
                    );
                }
            });

            // 在阻塞式 `attach_usb_device` 之前先登记占位监听器，保证途中收到 `Unlisten` 时能够立即取消并回收
            inner.listeners.lock().unwrap().insert(
                rule_id,
                ReverseListener {
                    task: accept_task.abort_handle(),
                    pty,
                    bind_host: bind_host.clone(),
                    actual_port,
                    busid: busid.clone(),
                    usbip_port_num: None,
                    cancelled: cancelled_bg.clone(),
                },
            );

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
                    // 若挂载期间收到取消/断开，立即卸载刚刚挂载的端口避免泄漏
                    if cancelled_bg.load(Ordering::Acquire) {
                        let b_cleanup = b_id.clone();
                        let h_cleanup = bind_host.clone();
                        let p_cleanup = usbip_port_num.clone();
                        std::thread::spawn(move || {
                            detach_usb_target(&h_cleanup, actual_port, &b_cleanup, p_cleanup.as_deref());
                        });
                        return;
                    }
                    if let Some(l) = inner.listeners.lock().unwrap().get_mut(&rule_id)
                        && Arc::ptr_eq(&l.cancelled, &cancelled_bg)
                    {
                        l.usbip_port_num = usbip_port_num;
                    }
                } else {
                    usbip_attached = Some(false);
                }
            }

            if cancelled_bg.load(Ordering::Acquire) {
                return;
            }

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
        let removed = self.inner.listeners.lock().unwrap().remove(&rule_id);
        let conns_to_close: Vec<HostConn> = {
            let mut conns = self.inner.conns.lock().unwrap();
            let cids: Vec<u32> = conns
                .iter()
                .filter_map(|(cid, h)| (h.rule_id == Some(rule_id)).then_some(*cid))
                .collect();
            cids.into_iter().filter_map(|cid| conns.remove(&cid)).collect()
        };
        for mut h in conns_to_close {
            if let Some(tx) = h.opened_tx.take() {
                let _ = tx.send(Err("listener removed".into()));
            }
            let _ = h.write_tx.send(Vec::new());
            h.task.abort();
        }
        if let Some(l) = removed {
            l.cancelled.store(true, Ordering::Release);
            l.task.abort();
            drop(l.pty);
            if let Some(b) = l.busid {
                let h = l.bind_host;
                let p = l.actual_port;
                let pnum = l.usbip_port_num;
                std::thread::spawn(move || detach_usb_target(&h, p, &b, pnum.as_deref()));
            } else if let Some(pnum) = l.usbip_port_num {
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

fn spawn_reverse_host_conn(
    inner: Arc<Inner>,
    rule_id: u32,
    stream: TcpStream,
    out: Outbox,
    tracer: Option<Arc<UsbIpTracer>>,
) {
    if inner.conns.lock().unwrap().len() >= MAX_CONNS {
        return;
    }
    let conn_id = inner.next_conn_id.fetch_add(2, Ordering::Relaxed);
    let (write_tx, mut write_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let pending_bytes = Arc::new(AtomicUsize::new(0));
    let pending_wr = pending_bytes.clone();
    let (opened_tx, opened_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let inner_task = inner.clone();
    let tracer_rd = tracer.clone();
    let tracer_wr = tracer;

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
                        if let Some(ref tr) = tracer_rd {
                            tr.on_c2s(&buf[..n]);
                        }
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
                if let Some(ref tr) = tracer_wr {
                    tr.on_s2c(&chunk);
                }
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
            rule_id: Some(rule_id),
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
            l.cancelled.store(true, Ordering::Release);
            l.task.abort();
            drop(l.pty);
            if let Some(b) = l.busid {
                let h = l.bind_host;
                let p = l.actual_port;
                let pnum = l.usbip_port_num;
                std::thread::spawn(move || detach_usb_target(&h, p, &b, pnum.as_deref()));
            } else if let Some(pnum) = l.usbip_port_num {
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

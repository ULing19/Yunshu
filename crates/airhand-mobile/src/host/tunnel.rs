//! 移动被控端（Android）的双向端口转发与 OTG 外设共享隧道处理器。
//!
//! * TCP 流量转发（正向 `Open`/`Data`/`Close` 与反向 `Listen`/`Unlisten`）完全在 Rust Tokio 异步引擎内以线速完成，
//!   无需往返 JNI；
//! * USB-OTG 外设扫描与免 Root 桥接（`ProbeDevices` / `ShareDevice` / `UnshareDevice`）通过事件派发给 Kotlin
//!   `HostService` → `OtgUsbBridge`，在手机端启动本地回环 TCP 服务（RFC 2217 串口或 USB/IP v1.1.1），
//!   再经 `Op::TunnelReply` 返回端口并由正向隧道透传至控制端。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use airhand_link::host::Outbox;
use airhand_proto::remote::{TUNNEL_MAX_CHUNK, TunnelMsg};
use airhand_proto::session::{HostMsg, Platform};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tracing::{debug, info};

use super::Shared;

const MAX_CONNS: usize = 64;
const MAX_LISTENERS: usize = 16;
const WRITE_MAX_BYTES: usize = 16 * 1024 * 1024;

struct MobileConn {
    rule_id: Option<u32>,
    write_tx: mpsc::UnboundedSender<Vec<u8>>,
    pending_bytes: Arc<AtomicUsize>,
    opened_tx: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    task: AbortHandle,
}

struct Inner {
    next_conn_id: AtomicU32,
    conns: Mutex<HashMap<u32, MobileConn>>,
    listeners: Mutex<HashMap<u32, AbortHandle>>,
}

pub(crate) struct MobileHostTunnels {
    session_id: u64,
    shared: Arc<Shared>,
    inner: Arc<Inner>,
}

impl MobileHostTunnels {
    pub(crate) fn new(session_id: u64, shared: Arc<Shared>) -> Self {
        Self {
            session_id,
            shared,
            inner: Arc::new(Inner {
                next_conn_id: AtomicU32::new(2),
                conns: Mutex::new(HashMap::new()),
                listeners: Mutex::new(HashMap::new()),
            }),
        }
    }

    pub(crate) fn handle(&self, msg: TunnelMsg, out: &Outbox, platform: Platform) {
        if platform == Platform::Ios {
            self.reply_ios_unsupported(msg, out);
            return;
        }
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
                ..
            } => self.handle_listen(rule_id, bind_port, kind, out.clone()),
            TunnelMsg::Unlisten { rule_id } => {
                if let Some(task) = self.inner.listeners.lock().unwrap().remove(&rule_id) {
                    task.abort();
                }
                let to_close: Vec<MobileConn> = {
                    let mut conns = self.inner.conns.lock().unwrap();
                    let cids: Vec<u32> = conns
                        .iter()
                        .filter_map(|(cid, h)| (h.rule_id == Some(rule_id)).then_some(*cid))
                        .collect();
                    cids.into_iter().filter_map(|cid| conns.remove(&cid)).collect()
                };
                for mut h in to_close {
                    if let Some(tx) = h.opened_tx.take() {
                        let _ = tx.send(Err("listener removed".into()));
                    }
                    let _ = h.write_tx.send(Vec::new());
                    h.task.abort();
                }
            }
            TunnelMsg::ProbeDevices { req_id } => {
                self.shared.event(json!({
                    "type": "tunnelProbeDevices",
                    "session": self.session_id.to_string(),
                    "reqId": req_id,
                }));
            }
            TunnelMsg::ShareDevice {
                req_id,
                kind,
                id,
                baud,
            } => {
                self.shared.event(json!({
                    "type": "tunnelShareDevice",
                    "session": self.session_id.to_string(),
                    "reqId": req_id,
                    "kind": kind,
                    "id": id,
                    "baud": baud.unwrap_or(115200),
                }));
            }
            TunnelMsg::UnshareDevice { kind, id } => {
                self.shared.event(json!({
                    "type": "tunnelUnshareDevice",
                    "session": self.session_id.to_string(),
                    "kind": kind,
                    "id": id,
                }));
            }
            TunnelMsg::Listening { .. }
            | TunnelMsg::DevicesReport { .. }
            | TunnelMsg::DeviceShared { .. } => {}
        }
    }

    fn reply_ios_unsupported(&self, msg: TunnelMsg, out: &Outbox) {
        match msg {
            TunnelMsg::ProbeDevices { req_id } => {
                let _ = out.send(&HostMsg::Tunnel(TunnelMsg::DevicesReport {
                    req_id,
                    platform: "ios".into(),
                    usbip_server_ready: false,
                    usbip_client_ready: false,
                    serial_ports: Vec::new(),
                    usb_devices: Vec::new(),
                }));
            }
            TunnelMsg::Open { conn_id, .. } => {
                let _ = out.send(&HostMsg::Tunnel(TunnelMsg::Close {
                    conn_id,
                    error: Some("iOS host does not support port forwarding".into()),
                }));
            }
            TunnelMsg::Listen { rule_id, .. } => {
                let _ = out.send(&HostMsg::Tunnel(TunnelMsg::Listening {
                    rule_id,
                    port: 0,
                    pty_path: None,
                    usbip_attached: None,
                    error: Some("iOS host does not support reverse port forwarding".into()),
                }));
            }
            TunnelMsg::ShareDevice { req_id, .. } => {
                let _ = out.send(&HostMsg::Tunnel(TunnelMsg::DeviceShared {
                    req_id,
                    port: 0,
                    error: Some("iOS host does not support USB-OTG sharing".into()),
                }));
            }
            _ => {}
        }
    }

    fn handle_open(&self, conn_id: u32, host: String, port: u16, out: Outbox) {
        if self.inner.conns.lock().unwrap().len() >= MAX_CONNS {
            let _ = out.send(&HostMsg::Tunnel(TunnelMsg::Close {
                conn_id,
                error: Some("mobile host tunnel connection limit reached".into()),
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
                            error: Some("mobile host dial timeout".into()),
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
            MobileConn {
                rule_id: None,
                write_tx,
                pending_bytes,
                opened_tx: None,
                task: task.abort_handle(),
            },
        );
    }

    fn handle_listen(&self, rule_id: u32, bind_port: u16, kind: Option<String>, out: Outbox) {
        if let Some(old) = self.inner.listeners.lock().unwrap().remove(&rule_id) {
            old.abort();
        }
        if self.inner.listeners.lock().unwrap().len() >= MAX_LISTENERS {
            let _ = out.send(&HostMsg::Tunnel(TunnelMsg::Listening {
                rule_id,
                port: 0,
                pty_path: None,
                usbip_attached: None,
                error: Some("too many reverse listeners on mobile host".into()),
            }));
            return;
        }
        let inner = self.inner.clone();
        let kind_s = kind.unwrap_or_else(|| "tcp".into());
        tokio::spawn(async move {
            let listener = match TcpListener::bind(("127.0.0.1", bind_port)).await {
                Ok(l) => l,
                Err(e) => {
                    let _ = out
                        .send_wait(&HostMsg::Tunnel(TunnelMsg::Listening {
                            rule_id,
                            port: 0,
                            pty_path: None,
                            usbip_attached: None,
                            error: Some(format!("mobile bind 127.0.0.1:{bind_port} failed: {e}")),
                        }))
                        .await;
                    return;
                }
            };
            let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(bind_port);
            info!(rule_id, actual_port, kind = %kind_s, "mobile host reverse tunnel listening");

            let inner_accept = inner.clone();
            let out_accept = out.clone();
            let accept_task = tokio::spawn(async move {
                loop {
                    let (stream, _) = match listener.accept().await {
                        Ok(pair) => pair,
                        Err(e) => {
                            debug!(rule_id, "mobile reverse listener ended: {e}");
                            break;
                        }
                    };
                    let _ = stream.set_nodelay(true);
                    spawn_reverse_mobile_conn(
                        inner_accept.clone(),
                        rule_id,
                        stream,
                        out_accept.clone(),
                    );
                }
            });
            inner
                .listeners
                .lock()
                .unwrap()
                .insert(rule_id, accept_task.abort_handle());

            let hint = if kind_s == "usbip" {
                Some("Android 非 Root 系统不支持直接把远端 USB/IP 挂载为内核 USB 外设，已为您在手机端 127.0.0.1 映射 TCP 端口（串口设备建议改用「免驱串口」）".into())
            } else {
                None
            };
            let _ = out
                .send_wait(&HostMsg::Tunnel(TunnelMsg::Listening {
                    rule_id,
                    port: actual_port,
                    pty_path: None,
                    usbip_attached: if kind_s == "usbip" { Some(false) } else { None },
                    error: hint,
                }))
                .await;
        });
    }
}

fn spawn_reverse_mobile_conn(inner: Arc<Inner>, rule_id: u32, stream: TcpStream, out: Outbox) {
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
        MobileConn {
            rule_id: Some(rule_id),
            write_tx,
            pending_bytes,
            opened_tx: Some(opened_tx),
            task: task.abort_handle(),
        },
    );
}

impl Drop for MobileHostTunnels {
    fn drop(&mut self) {
        for (_, l) in self.inner.listeners.lock().unwrap().drain() {
            l.abort();
        }
        for (_, c) in self.inner.conns.lock().unwrap().drain() {
            c.task.abort();
        }
        self.shared.event(json!({
            "type": "tunnelSessionEnded",
            "session": self.session_id.to_string(),
        }));
    }
}

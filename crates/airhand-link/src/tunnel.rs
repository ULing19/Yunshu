//! 双向内网端口转发、串口/OTG 烧录桥与 USB/IP 原生 TCP 多路复用引擎（桌面、Android、iOS 控制端共用）。
//!
//! 所有 TCP 字节流直接在 Rust Tokio 运行时中经会话 `SessionLane::Bulk` 端到端加密通道传输，
//! 不经过 WebView JS 或 JNI 拷贝，确保局域网/P2P 满速低延迟且具备完整异步背压（100% 无损，适合固件烧录与 USB/IP）。
//!
//! `conn_id` 分配约定：
//! - 控制端发起的连接（正向转发 Remote→Local）：奇数 `1, 3, 5, ...`；
//! - 被控端发起的连接（反向转发 Local/OTG→Remote）：偶数 `2, 4, 6, ...`。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use airhand_proto::framing;
use airhand_proto::handshake::SEAL_OVERHEAD;
use airhand_proto::remote::{TUNNEL_MAX_CHUNK, TunnelMsg};
use airhand_proto::session::ControllerMsg;
use bytes::Bytes;
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::runtime::Handle;
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tracing::{debug, info, warn};

use crate::controller::{SessionEvent, SessionUi};

/// 单条 TCP 连接发往本地 socket 的待写内存上限（严格 FIFO 无界通道 + 字节计数背压，杜绝 tokio::spawn 乱序）
const STREAM_WRITE_MAX_BYTES: usize = 16 * 1024 * 1024;
/// 单个会话最多同时开启的转发规则数
const MAX_RULES: usize = 32;
/// 单个会话最多同时并发的隧道 TCP 连接数
const MAX_CONNS: usize = 128;

/// 上报给界面的实时隧道规则状态快照
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelRuleStatus {
    pub rule_id: u32,
    /// `"forward"`（远端内网 → 本机）或 `"reverse"`（本机 / OTG → 远端）
    pub direction: String,
    /// `"starting"` / `"active"` / `"error"` / `"removed"`
    pub state: String,
    /// `"tcp"` / `"serial"` / `"usbip"`
    pub kind: String,
    pub label: String,
    pub local_host: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pty_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usbip_attached: Option<bool>,
    pub connections: u32,
    pub tx_bytes: u64,
    pub rx_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

struct RuleMeta {
    direction: String,
    state: String,
    kind: String,
    label: String,
    local_host: String,
    local_port: u16,
    remote_host: String,
    remote_port: u16,
    busid: Option<String>,
    pty_path: Option<String>,
    usbip_attached: Option<bool>,
    connections: AtomicU32,
    tx_bytes: AtomicU64,
    rx_bytes: AtomicU64,
    error: Option<String>,
    listener_task: Option<AbortHandle>,
}

impl RuleMeta {
    fn snapshot(&self, rule_id: u32) -> TunnelRuleStatus {
        TunnelRuleStatus {
            rule_id,
            direction: self.direction.clone(),
            state: self.state.clone(),
            kind: self.kind.clone(),
            label: self.label.clone(),
            local_host: self.local_host.clone(),
            local_port: self.local_port,
            remote_host: self.remote_host.clone(),
            remote_port: self.remote_port,
            busid: self.busid.clone(),
            pty_path: self.pty_path.clone(),
            usbip_attached: self.usbip_attached,
            connections: self.connections.load(Ordering::Relaxed),
            tx_bytes: self.tx_bytes.load(Ordering::Relaxed),
            rx_bytes: self.rx_bytes.load(Ordering::Relaxed),
            error: self.error.clone(),
        }
    }
}

struct ConnHandle {
    rule_id: u32,
    write_tx: mpsc::UnboundedSender<Vec<u8>>,
    pending_bytes: Arc<AtomicUsize>,
    opened_tx: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    task: AbortHandle,
}

pub struct ControllerTunnels {
    rt: Handle,
    bulk_tx: mpsc::Sender<Bytes>,
    ui: Arc<dyn SessionUi>,
    next_conn_id: AtomicU32,
    closed: AtomicBool,
    rules: Mutex<HashMap<u32, Arc<Mutex<RuleMeta>>>>,
    conns: Mutex<HashMap<u32, ConnHandle>>,
}

impl ControllerTunnels {
    pub fn new(rt: Handle, bulk_tx: mpsc::Sender<Bytes>, ui: Arc<dyn SessionUi>) -> Arc<Self> {
        Arc::new(Self {
            rt,
            bulk_tx,
            ui,
            // 控制端连接编号始终为奇数（1, 3, 5...）
            next_conn_id: AtomicU32::new(1),
            closed: AtomicBool::new(false),
            rules: Mutex::new(HashMap::new()),
            conns: Mutex::new(HashMap::new()),
        })
    }

    fn alloc_conn_id(&self) -> u32 {
        self.next_conn_id.fetch_add(2, Ordering::Relaxed)
    }

    async fn send_msg(bulk_tx: &mpsc::Sender<Bytes>, msg: TunnelMsg) -> bool {
        let wrapped = ControllerMsg::Tunnel(msg);
        let bytes = Bytes::from(framing::encode_with_spare(&wrapped, SEAL_OVERHEAD));
        if bytes.len() > airhand_proto::MAX_BULK_MSG {
            return false;
        }
        bulk_tx.send(bytes).await.is_ok()
    }

    fn send_msg_bg(&self, msg: TunnelMsg) {
        let tx = self.bulk_tx.clone();
        self.rt.spawn(async move {
            let _ = Self::send_msg(&tx, msg).await;
        });
    }

    fn emit_rule(&self, rule_id: u32, meta: &Arc<Mutex<RuleMeta>>) {
        let status = meta.lock().unwrap().snapshot(rule_id);
        let _ = self.ui.event(SessionEvent::TunnelRule { rule: status });
    }

    /// 正向转发（远端内网 `remote_host:remote_port` → 本机 `127.0.0.1:local_port`）
    #[allow(clippy::too_many_arguments)]
    pub fn add_forward(
        self: &Arc<Self>,
        rule_id: u32,
        local_port: u16,
        remote_host: String,
        remote_port: u16,
        kind: String,
        label: String,
    ) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        self.remove_rule(rule_id);
        {
            let rules = self.rules.lock().unwrap();
            if rules.len() >= MAX_RULES {
                let _ = self.ui.event(SessionEvent::TunnelRule {
                    rule: TunnelRuleStatus {
                        rule_id,
                        direction: "forward".into(),
                        state: "error".into(),
                        kind,
                        label,
                        local_host: "127.0.0.1".into(),
                        local_port,
                        remote_host,
                        remote_port,
                        busid: None,
                        pty_path: None,
                        usbip_attached: None,
                        connections: 0,
                        tx_bytes: 0,
                        rx_bytes: 0,
                        error: Some("too many active tunnel rules".into()),
                    },
                });
                return;
            }
        }
        let target_host = if remote_host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            remote_host.trim().to_string()
        };
        let meta = Arc::new(Mutex::new(RuleMeta {
            direction: "forward".into(),
            state: "starting".into(),
            kind,
            label,
            local_host: "127.0.0.1".into(),
            local_port,
            remote_host: target_host.clone(),
            remote_port,
            busid: None,
            pty_path: None,
            usbip_attached: None,
            connections: AtomicU32::new(0),
            tx_bytes: AtomicU64::new(0),
            rx_bytes: AtomicU64::new(0),
            error: None,
            listener_task: None,
        }));
        self.rules.lock().unwrap().insert(rule_id, meta.clone());
        self.emit_rule(rule_id, &meta);

        let this = self.clone();
        let meta_bg = meta.clone();
        let kind_bg = meta.lock().unwrap().kind.clone();
        let handle = self.rt.spawn(async move {
            // USB/IP 客户端（尤其是 Windows usbip-win2）固定连 3240 端口：自动分配时优先绑定 127.0.0.1:3240（或 127.0.0.2..16:3240）
            let (listener, bind_host) = if local_port == 0 && kind_bg == "usbip" {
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
                            {
                                let mut m = meta_bg.lock().unwrap();
                                m.state = "error".into();
                                m.error = Some(format!("bind 127.0.0.1:3240 failed: {e}"));
                            }
                            this.emit_rule(rule_id, &meta_bg);
                            return;
                        }
                    },
                }
            } else {
                match TcpListener::bind(("127.0.0.1", local_port)).await {
                    Ok(l) => (l, "127.0.0.1".to_string()),
                    Err(e) => {
                        {
                            let mut m = meta_bg.lock().unwrap();
                            m.state = "error".into();
                            m.error = Some(format!("bind 127.0.0.1:{local_port} failed: {e}"));
                        }
                        this.emit_rule(rule_id, &meta_bg);
                        return;
                    }
                }
            };
            let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(local_port);
            info!(
                rule_id,
                bind_host = %bind_host,
                actual_port,
                remote = %format!("{target_host}:{remote_port}"),
                "controller forward tunnel listening"
            );
            {
                let mut m = meta_bg.lock().unwrap();
                m.local_host = bind_host;
                m.local_port = actual_port;
                m.state = "active".into();
                m.error = None;
            }
            this.emit_rule(rule_id, &meta_bg);

            loop {
                let (stream, _) = match listener.accept().await {
                    Ok(pair) => pair,
                    Err(e) => {
                        debug!(rule_id, "forward listener accept ended: {e}");
                        break;
                    }
                };
                if this.closed.load(Ordering::Acquire) {
                    break;
                }
                let _ = stream.set_nodelay(true);
                this.spawn_forward_conn(
                    rule_id,
                    meta_bg.clone(),
                    stream,
                    target_host.clone(),
                    remote_port,
                );
            }
        });
        meta.lock().unwrap().listener_task = Some(handle.abort_handle());
    }

    fn spawn_forward_conn(
        self: &Arc<Self>,
        rule_id: u32,
        meta: Arc<Mutex<RuleMeta>>,
        stream: TcpStream,
        remote_host: String,
        remote_port: u16,
    ) {
        if self.conns.lock().unwrap().len() >= MAX_CONNS {
            warn!(rule_id, "tunnel connection limit reached");
            return;
        }
        let conn_id = self.alloc_conn_id();
        let (write_tx, mut write_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let pending_bytes = Arc::new(AtomicUsize::new(0));
        let pending_wr = pending_bytes.clone();
        let (opened_tx, opened_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let this = self.clone();
        let bulk_tx = self.bulk_tx.clone();
        let meta_task = meta.clone();

        let task = self.rt.spawn(async move {
            if !Self::send_msg(
                &bulk_tx,
                TunnelMsg::Open {
                    conn_id,
                    host: remote_host,
                    port: remote_port,
                },
            )
            .await
            {
                this.finish_conn(conn_id, rule_id, &meta_task, false);
                return;
            }
            match tokio::time::timeout(std::time::Duration::from_secs(12), opened_rx).await {
                Ok(Ok(Ok(()))) => {}
                _ => {
                    this.finish_conn(conn_id, rule_id, &meta_task, true);
                    return;
                }
            }
            {
                meta_task.lock().unwrap().connections.fetch_add(1, Ordering::Relaxed);
                this.emit_rule(rule_id, &meta_task);
            }
            let (mut rd, mut wr) = stream.into_split();
            let meta_tx = meta_task.clone();
            let bulk_rd = bulk_tx.clone();
            let reader = async move {
                let mut buf = vec![0u8; TUNNEL_MAX_CHUNK];
                loop {
                    match rd.read(&mut buf).await {
                        Ok(0) => break,
                        Ok(n) => {
                            meta_tx
                                .lock()
                                .unwrap()
                                .tx_bytes
                                .fetch_add(n as u64, Ordering::Relaxed);
                            if !Self::send_msg(
                                &bulk_rd,
                                TunnelMsg::Data {
                                    conn_id,
                                    data: buf[..n].to_vec(),
                                },
                            )
                            .await
                            {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
            };
            let meta_rx = meta_task.clone();
            let writer = async move {
                while let Some(chunk) = write_rx.recv().await {
                    if chunk.is_empty() {
                        break;
                    }
                    let len = chunk.len();
                    pending_wr.fetch_sub(len, Ordering::Relaxed);
                    if wr.write_all(&chunk).await.is_err() {
                        break;
                    }
                    meta_rx
                        .lock()
                        .unwrap()
                        .rx_bytes
                        .fetch_add(len as u64, Ordering::Relaxed);
                }
                let _ = wr.shutdown().await;
            };
            tokio::select! {
                _ = reader => {}
                _ = writer => {}
            }
            {
                meta_task.lock().unwrap().connections.fetch_sub(1, Ordering::Relaxed);
            }
            this.finish_conn(conn_id, rule_id, &meta_task, true);
        });

        self.conns.lock().unwrap().insert(
            conn_id,
            ConnHandle {
                rule_id,
                write_tx,
                pending_bytes,
                opened_tx: Some(opened_tx),
                task: task.abort_handle(),
            },
        );
    }

    /// 反向转发（本机 / Android OTG `local_host:local_port` → 远端 `127.0.0.1:remote_port`）
    #[allow(clippy::too_many_arguments)]
    pub fn add_reverse(
        self: &Arc<Self>,
        rule_id: u32,
        remote_port: u16,
        local_host: String,
        local_port: u16,
        kind: String,
        label: String,
        busid: Option<String>,
    ) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        self.remove_rule(rule_id);
        let host = if local_host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            local_host.trim().to_string()
        };
        let meta = Arc::new(Mutex::new(RuleMeta {
            direction: "reverse".into(),
            state: "starting".into(),
            kind: kind.clone(),
            label: label.clone(),
            local_host: host,
            local_port,
            remote_host: "127.0.0.1".into(),
            remote_port,
            busid: busid.clone(),
            pty_path: None,
            usbip_attached: None,
            connections: AtomicU32::new(0),
            tx_bytes: AtomicU64::new(0),
            rx_bytes: AtomicU64::new(0),
            error: None,
            listener_task: None,
        }));
        self.rules.lock().unwrap().insert(rule_id, meta.clone());
        self.emit_rule(rule_id, &meta);

        self.send_msg_bg(TunnelMsg::Listen {
            rule_id,
            bind_port: remote_port,
            kind: Some(kind),
            label: Some(label),
            busid,
        });
    }

    /// 停止并移除指定转发规则
    pub fn remove_rule(&self, rule_id: u32) {
        let removed = self.rules.lock().unwrap().remove(&rule_id);
        let Some(meta) = removed else {
            return;
        };
        let (is_reverse, mut snap) = {
            let mut m = meta.lock().unwrap();
            if let Some(h) = m.listener_task.take() {
                h.abort();
            }
            let rev = m.direction == "reverse";
            m.state = "removed".into();
            (rev, m.snapshot(rule_id))
        };
        snap.state = "removed".into();
        if is_reverse && !self.closed.load(Ordering::Acquire) {
            self.send_msg_bg(TunnelMsg::Unlisten { rule_id });
        }
        // 关闭该规则下所有活跃连接
        let to_close: Vec<u32> = {
            let conns = self.conns.lock().unwrap();
            conns
                .iter()
                .filter_map(|(cid, h)| (h.rule_id == rule_id).then_some(*cid))
                .collect()
        };
        for cid in to_close {
            if let Some(h) = self.conns.lock().unwrap().remove(&cid) {
                h.task.abort();
                if !self.closed.load(Ordering::Acquire) {
                    self.send_msg_bg(TunnelMsg::Close {
                        conn_id: cid,
                        error: None,
                    });
                }
            }
        }
        let _ = self.ui.event(SessionEvent::TunnelRule { rule: snap });
    }

    /// 直接透传控制类隧道消息（如 `ProbeDevices`、`ShareDevice`、`UnshareDevice`）
    pub fn send_control(&self, msg: TunnelMsg) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        self.send_msg_bg(msg);
    }

    fn finish_conn(
        &self,
        conn_id: u32,
        rule_id: u32,
        meta: &Arc<Mutex<RuleMeta>>,
        notify_peer: bool,
    ) {
        let existed = self.conns.lock().unwrap().remove(&conn_id).is_some();
        if existed && notify_peer && !self.closed.load(Ordering::Acquire) {
            self.send_msg_bg(TunnelMsg::Close {
                conn_id,
                error: None,
            });
        }
        if self.rules.lock().unwrap().contains_key(&rule_id) {
            self.emit_rule(rule_id, meta);
        }
    }

    /// 处理被控端发来的 `HostMsg::Tunnel(msg)`：字节流直通本地 socket，控制应答透传给界面
    pub fn handle_host_msg(self: &Arc<Self>, msg: TunnelMsg) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        match msg {
            TunnelMsg::Opened { conn_id } => {
                if let Some(h) = self.conns.lock().unwrap().get_mut(&conn_id)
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
                if let Some(h) = self.conns.lock().unwrap().get(&conn_id) {
                    let prev = h.pending_bytes.fetch_add(len, Ordering::Relaxed);
                    if prev + len > STREAM_WRITE_MAX_BYTES {
                        h.pending_bytes.fetch_sub(len, Ordering::Relaxed);
                        overflow = true;
                    } else if h.write_tx.send(data).is_err() {
                        h.pending_bytes.fetch_sub(len, Ordering::Relaxed);
                    }
                }
                if overflow
                    && let Some(h) = self.conns.lock().unwrap().remove(&conn_id)
                {
                    warn!(conn_id, "tunnel write buffer overflow; closing connection");
                    h.task.abort();
                    self.send_msg_bg(TunnelMsg::Close {
                        conn_id,
                        error: Some("write buffer overflow".into()),
                    });
                }
            }
            TunnelMsg::Close { conn_id, error } => {
                if let Some(mut h) = self.conns.lock().unwrap().remove(&conn_id) {
                    if let Some(tx) = h.opened_tx.take() {
                        let _ = tx.send(Err(error.unwrap_or_else(|| "closed".into())));
                    }
                    // 同步投递空帧作为有序 EOF 标记，保证不会抢在先前 Data 之前关闭 socket
                    let _ = h.write_tx.send(Vec::new());
                }
            }
            // 被控端反向连入（对应某条 `reverse` 规则，`host` 形如 `"rule:<rule_id>"`）
            TunnelMsg::Open { conn_id, host, .. } => {
                let Some(rule_id) = host
                    .strip_prefix("rule:")
                    .and_then(|s| s.parse::<u32>().ok())
                else {
                    self.send_msg_bg(TunnelMsg::Close {
                        conn_id,
                        error: Some("invalid reverse rule target".into()),
                    });
                    return;
                };
                let meta = self.rules.lock().unwrap().get(&rule_id).cloned();
                let Some(meta) = meta else {
                    self.send_msg_bg(TunnelMsg::Close {
                        conn_id,
                        error: Some("reverse rule not found".into()),
                    });
                    return;
                };
                let (local_host, local_port) = {
                    let m = meta.lock().unwrap();
                    (m.local_host.clone(), m.local_port)
                };
                self.spawn_reverse_conn(conn_id, rule_id, meta, local_host, local_port);
            }
            TunnelMsg::Listening {
                rule_id,
                port,
                pty_path,
                usbip_attached,
                error,
            } => {
                let meta = self.rules.lock().unwrap().get(&rule_id).cloned();
                if let Some(meta) = meta {
                    {
                        let mut m = meta.lock().unwrap();
                        if port > 0 {
                            m.state = "active".into();
                            m.remote_port = port;
                            m.pty_path = pty_path.clone();
                            m.usbip_attached = usbip_attached;
                            m.error = error.clone();
                        } else {
                            m.state = "error".into();
                            m.error = error.clone().or_else(|| Some("listen failed".into()));
                        }
                    }
                    self.emit_rule(rule_id, &meta);
                }
                let _ = self.ui.event(SessionEvent::Tunnel {
                    msg: TunnelMsg::Listening {
                        rule_id,
                        port,
                        pty_path,
                        usbip_attached,
                        error,
                    },
                });
            }
            other => {
                let _ = self.ui.event(SessionEvent::Tunnel { msg: other });
            }
        }
    }

    fn spawn_reverse_conn(
        self: &Arc<Self>,
        conn_id: u32,
        rule_id: u32,
        meta: Arc<Mutex<RuleMeta>>,
        local_host: String,
        local_port: u16,
    ) {
        if self.conns.lock().unwrap().len() >= MAX_CONNS {
            self.send_msg_bg(TunnelMsg::Close {
                conn_id,
                error: Some("connection limit reached".into()),
            });
            return;
        }
        let (write_tx, mut write_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let pending_bytes = Arc::new(AtomicUsize::new(0));
        let pending_wr = pending_bytes.clone();
        let this = self.clone();
        let bulk_tx = self.bulk_tx.clone();
        let meta_task = meta.clone();

        let task = self.rt.spawn(async move {
            let stream = match tokio::time::timeout(
                std::time::Duration::from_secs(10),
                TcpStream::connect((local_host.as_str(), local_port)),
            )
            .await
            {
                Ok(Ok(s)) => s,
                Ok(Err(e)) => {
                    let _ = Self::send_msg(
                        &bulk_tx,
                        TunnelMsg::Close {
                            conn_id,
                            error: Some(format!("connect {local_host}:{local_port} failed: {e}")),
                        },
                    )
                    .await;
                    this.conns.lock().unwrap().remove(&conn_id);
                    return;
                }
                Err(_) => {
                    let _ = Self::send_msg(
                        &bulk_tx,
                        TunnelMsg::Close {
                            conn_id,
                            error: Some("local dial timeout".into()),
                        },
                    )
                    .await;
                    this.conns.lock().unwrap().remove(&conn_id);
                    return;
                }
            };
            let _ = stream.set_nodelay(true);
            if !Self::send_msg(&bulk_tx, TunnelMsg::Opened { conn_id }).await {
                this.conns.lock().unwrap().remove(&conn_id);
                return;
            }
            {
                meta_task.lock().unwrap().connections.fetch_add(1, Ordering::Relaxed);
                this.emit_rule(rule_id, &meta_task);
            }
            let (mut rd, mut wr) = stream.into_split();
            let meta_tx = meta_task.clone();
            let bulk_rd = bulk_tx.clone();
            let reader = async move {
                let mut buf = vec![0u8; TUNNEL_MAX_CHUNK];
                loop {
                    match rd.read(&mut buf).await {
                        Ok(0) => break,
                        Ok(n) => {
                            meta_tx
                                .lock()
                                .unwrap()
                                .tx_bytes
                                .fetch_add(n as u64, Ordering::Relaxed);
                            if !Self::send_msg(
                                &bulk_rd,
                                TunnelMsg::Data {
                                    conn_id,
                                    data: buf[..n].to_vec(),
                                },
                            )
                            .await
                            {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
            };
            let meta_rx = meta_task.clone();
            let writer = async move {
                while let Some(chunk) = write_rx.recv().await {
                    if chunk.is_empty() {
                        break;
                    }
                    let len = chunk.len();
                    pending_wr.fetch_sub(len, Ordering::Relaxed);
                    if wr.write_all(&chunk).await.is_err() {
                        break;
                    }
                    meta_rx
                        .lock()
                        .unwrap()
                        .rx_bytes
                        .fetch_add(len as u64, Ordering::Relaxed);
                }
                let _ = wr.shutdown().await;
            };
            tokio::select! {
                _ = reader => {}
                _ = writer => {}
            }
            {
                meta_task.lock().unwrap().connections.fetch_sub(1, Ordering::Relaxed);
            }
            this.finish_conn(conn_id, rule_id, &meta_task, true);
        });

        self.conns.lock().unwrap().insert(
            conn_id,
            ConnHandle {
                rule_id,
                write_tx,
                pending_bytes,
                opened_tx: None,
                task: task.abort_handle(),
            },
        );
    }

    /// 会话结束时立即释放全部本地监听端口与活跃流
    pub fn shutdown(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        let rules: Vec<Arc<Mutex<RuleMeta>>> =
            self.rules.lock().unwrap().drain().map(|(_, v)| v).collect();
        for meta in rules {
            if let Some(h) = meta.lock().unwrap().listener_task.take() {
                h.abort();
            }
        }
        let conns: Vec<ConnHandle> = self.conns.lock().unwrap().drain().map(|(_, v)| v).collect();
        for h in conns {
            h.task.abort();
        }
    }
}

impl Drop for ControllerTunnels {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::controller::UiClosed;

    struct CaptureUi(Mutex<Vec<SessionEvent>>);
    impl SessionUi for CaptureUi {
        fn packet(&self, _: Vec<u8>) -> Result<(), UiClosed> {
            Ok(())
        }
        fn event(&self, ev: SessionEvent) -> Result<(), UiClosed> {
            self.0.lock().unwrap().push(ev);
            Ok(())
        }
    }

    #[tokio::test]
    async fn forward_tunnel_streams_losslessly_over_bulk_channel() {
        // 1. 启动一个真实本地回环 echo 服务器，模拟远端内网服务
        let echo_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let echo_port = echo_listener.local_addr().unwrap().port();
        let echo_task = tokio::spawn(async move {
            let (mut sock, _) = echo_listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            while let Ok(n) = sock.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                sock.write_all(&buf[..n]).await.unwrap();
            }
        });

        let (bulk_tx, mut bulk_rx) = mpsc::channel::<Bytes>(64);
        let ui = Arc::new(CaptureUi(Mutex::new(Vec::new())));
        let tunnels = ControllerTunnels::new(Handle::current(), bulk_tx, ui.clone());

        // 2. 启动正向转发（自动分配本地端口 -> echo_port）
        tunnels.add_forward(1, 0, "127.0.0.1".into(), echo_port, "tcp".into(), "echo".into());

        // 等待绑定完成
        let local_port = loop {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            let got = ui.0.lock().unwrap().iter().rev().find_map(|ev| match ev {
                SessionEvent::TunnelRule { rule } if rule.rule_id == 1 && rule.state == "active" => {
                    Some(rule.local_port)
                }
                _ => None,
            });
            if let Some(p) = got {
                break p;
            }
        };

        // 3. 模拟被控端处理 Bulk 隧道消息
        let tunnels_peer = tunnels.clone();
        let host_sim = tokio::spawn(async move {
            let mut peer_streams: HashMap<u32, mpsc::Sender<Vec<u8>>> = HashMap::new();
            while let Some(raw) = bulk_rx.recv().await {
                let framing::Decoded::Msg(decoded) =
                    framing::decode::<ControllerMsg>(&raw[framing::PREFIX..]).unwrap()
                else {
                    continue;
                };
                let ControllerMsg::Tunnel(msg) = decoded else {
                    continue;
                };
                match msg {
                    TunnelMsg::Open {
                        conn_id,
                        host,
                        port,
                    } => {
                        let s = TcpStream::connect((host.as_str(), port)).await.unwrap();
                        let (mut rd, mut wr) = s.into_split();
                        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(32);
                        peer_streams.insert(conn_id, tx);
                        tunnels_peer.handle_host_msg(TunnelMsg::Opened { conn_id });
                        let tp = tunnels_peer.clone();
                        tokio::spawn(async move {
                            let mut b = vec![0u8; 8192];
                            loop {
                                match rd.read(&mut b).await {
                                    Ok(0) | Err(_) => {
                                        tp.handle_host_msg(TunnelMsg::Close {
                                            conn_id,
                                            error: None,
                                        });
                                        break;
                                    }
                                    Ok(n) => {
                                        tp.handle_host_msg(TunnelMsg::Data {
                                            conn_id,
                                            data: b[..n].to_vec(),
                                        });
                                    }
                                }
                            }
                        });
                        tokio::spawn(async move {
                            while let Some(d) = rx.recv().await {
                                if d.is_empty() || wr.write_all(&d).await.is_err() {
                                    break;
                                }
                            }
                        });
                    }
                    TunnelMsg::Data { conn_id, data } => {
                        if let Some(tx) = peer_streams.get(&conn_id) {
                            let _ = tx.send(data).await;
                        }
                    }
                    TunnelMsg::Close { conn_id, .. } => {
                        peer_streams.remove(&conn_id);
                    }
                    _ => {}
                }
            }
        });

        // 4. 客户端连入转发后的本地端口，收发 128 KB 载荷验证无损完整
        let mut client = TcpStream::connect(("127.0.0.1", local_port)).await.unwrap();
        let payload: Vec<u8> = (0..(128 * 1024)).map(|i| (i % 251) as u8).collect();
        let mut client_write = payload.clone();
        let (mut crd, mut cwr) = client.split();
        let send_fut = async move {
            cwr.write_all(&client_write).await.unwrap();
            client_write.clear();
        };
        let mut received = vec![0u8; payload.len()];
        let recv_fut = crd.read_exact(&mut received);
        tokio::join!(send_fut, async { recv_fut.await.unwrap(); });
        assert_eq!(received, payload);

        tunnels.shutdown();
        host_sim.abort();
        echo_task.abort();
    }

    #[tokio::test]
    async fn tunnel_preserves_strict_fifo_order_for_tiny_chunks_and_close() {
        let srv = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let srv_port = srv.local_addr().unwrap().port();
        let accept_task = tokio::spawn(async move {
            let (mut sock, _) = srv.accept().await.unwrap();
            let mut got = Vec::new();
            sock.read_to_end(&mut got).await.unwrap();
            got
        });

        let (bulk_tx, mut bulk_rx) = mpsc::channel::<Bytes>(64);
        let ui = Arc::new(CaptureUi(Mutex::new(Vec::new())));
        let tunnels = ControllerTunnels::new(Handle::current(), bulk_tx, ui);
        tunnels.add_reverse(7, 0, "127.0.0.1".into(), srv_port, "usbip".into(), "order".into(), None);

        // 模拟被控端发起反向连接
        tunnels.handle_host_msg(TunnelMsg::Open {
            conn_id: 2,
            host: "rule:7".into(),
            port: 0,
        });
        loop {
            let raw = bulk_rx.recv().await.unwrap();
            if let framing::Decoded::Msg(ControllerMsg::Tunnel(TunnelMsg::Opened { conn_id: 2 })) =
                framing::decode::<ControllerMsg>(&raw[framing::PREFIX..]).unwrap()
            {
                break;
            }
        }

        // 连续同步投递 64 个 1 字节 Data 包后立刻投递 Close：必须严格按 0..64 顺序到达且无截断
        for b in 0u8..64u8 {
            tunnels.handle_host_msg(TunnelMsg::Data {
                conn_id: 2,
                data: vec![b],
            });
        }
        tunnels.handle_host_msg(TunnelMsg::Close {
            conn_id: 2,
            error: None,
        });

        let received = accept_task.await.unwrap();
        assert_eq!(received, (0u8..64u8).collect::<Vec<u8>>());
        tunnels.shutdown();
    }
}

//! 连中转用的 UDP socket：quinn 照常用它收发；打洞时从**同一个** socket 发几个字节（同一个本地端口，
//! 也就是服务器看到的那个 NAT 映射），对方的 NAT 才认得出来、放行之后的直连。
//!
//! socket 是双栈的（IPv6，同时收发 IPv4）：中转走哪种地址都行，直连也能两种地址都试（见 [`super::candidates`]）。
//! 系统不让开双栈的（关掉了 IPv6）退回按中转的地址族开。收发缓冲区调大了（见 [`crate::udp`]）。

use std::collections::HashMap;
use std::io::{self, IoSliceMut};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

use quinn::udp::{RecvMeta, Transmit};
use quinn::{AsyncUdpSocket, Runtime, UdpPoller};
use tokio::sync::oneshot;

/// 打洞包：几个字节，第一个字节是 0。不是 QUIC 包（QUIC 的短包头后面至少还有 8 字节的连接 ID），
/// 对方的 quinn 收到了直接丢掉，也不会回一个无状态重置
const PUNCH: [u8; 4] = [0, b'a', b'h', b'p'];

/// 包了一层的 socket：除了打洞和同 socket 双栈 STUN 探测，什么都原样交给 quinn 自己的实现
#[derive(Debug)]
struct PunchSocket {
    inner: Arc<dyn AsyncUdpSocket>,
    stun_active: AtomicUsize,
    stun_waiters: Mutex<HashMap<[u8; 12], oneshot::Sender<SocketAddr>>>,
    /// 测试用：只往这个地址发，发给别处的悄悄丢掉（模拟直连断了）
    #[cfg(feature = "test-hooks")]
    only_to: Mutex<Option<SocketAddr>>,
}

impl AsyncUdpSocket for PunchSocket {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        self.inner.clone().create_io_poller()
    }

    fn try_send(&self, transmit: &Transmit) -> io::Result<()> {
        #[cfg(feature = "test-hooks")]
        if self
            .only_to
            .lock()
            .unwrap()
            .is_some_and(|a| super::canonical(a) != super::canonical(transmit.destination))
        {
            return Ok(());
        }
        self.inner.try_send(transmit)
    }

    fn poll_recv(
        &self,
        cx: &mut Context,
        bufs: &mut [IoSliceMut<'_>],
        meta: &mut [RecvMeta],
    ) -> Poll<io::Result<usize>> {
        // 无 STUN 探测时走零锁快路径，对 120fps 画面零开销
        if self.stun_active.load(Ordering::Relaxed) == 0 {
            return self.inner.poll_recv(cx, bufs, meta);
        }

        loop {
            let count = match self.inner.poll_recv(cx, bufs, meta) {
                Poll::Ready(Ok(n)) => n,
                other => return other,
            };
            if count == 0 {
                return Poll::Ready(Ok(0));
            }

            let mut kept = 0usize;
            for i in 0..count {
                let len = meta[i].len.min(bufs[i].len());
                if let Some((tx_id, mapped)) = super::stun::parse_binding_response(&bufs[i][..len])
                {
                    let matched = {
                        let mut waiters = self.stun_waiters.lock().unwrap();
                        if let Some(tx) = waiters.remove(&tx_id) {
                            self.stun_active.store(waiters.len(), Ordering::Relaxed);
                            let _ = tx.send(mapped);
                            true
                        } else {
                            false
                        }
                    };
                    if matched {
                        continue;
                    }
                }
                if kept != i {
                    let copy_len = len.min(bufs[kept].len());
                    let (left, right) = bufs.split_at_mut(i);
                    left[kept][..copy_len].copy_from_slice(&right[0][..copy_len]);
                    meta[kept] = meta[i];
                    meta[kept].len = copy_len;
                }
                kept += 1;
            }

            if kept > 0 {
                return Poll::Ready(Ok(kept));
            }
        }
    }

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.inner.local_addr()
    }

    fn max_transmit_segments(&self) -> usize {
        self.inner.max_transmit_segments()
    }

    fn max_receive_segments(&self) -> usize {
        self.inner.max_receive_segments()
    }

    fn may_fragment(&self) -> bool {
        self.inner.may_fragment()
    }
}

/// 从连中转的那个 socket 发打洞包 / 同 socket 双栈 STUN 探测包
#[derive(Clone, Debug)]
pub struct Punch(Arc<PunchSocket>);

impl Punch {
    /// 往 `to` 发一个打洞包（打开本端 NAT 上通往它的映射）。发不出去就算了：过一会儿还会再发
    pub(crate) fn send(&self, to: SocketAddr) {
        self.send_raw(to, &PUNCH);
    }

    /// 往 `to` 发原始 UDP 载荷（用于打洞包和同 socket RFC 5389 STUN 探测）
    pub(crate) fn send_raw(&self, to: SocketAddr, contents: &[u8]) {
        // 双栈的 socket 只认 IPv6 的地址（IPv4 写成映射地址），quinn 自己发的包也是这样
        let to = match (to, self.0.local_addr()) {
            (SocketAddr::V4(v4), Ok(SocketAddr::V6(_))) => {
                SocketAddr::new(v4.ip().to_ipv6_mapped().into(), v4.port())
            }
            _ => to,
        };
        let _ = self.0.try_send(&Transmit {
            destination: to,
            ecn: None,
            contents,
            segment_size: None,
            src_ip: None,
        });
    }

    /// 注册一个 STUN 事务 ID 等待反射结果
    pub(crate) fn register_stun(&self, tx_id: [u8; 12]) -> oneshot::Receiver<SocketAddr> {
        let (tx, rx) = oneshot::channel();
        let mut waiters = self.0.stun_waiters.lock().unwrap();
        waiters.insert(tx_id, tx);
        self.0.stun_active.store(waiters.len(), Ordering::Relaxed);
        rx
    }

    /// 清理超时的 STUN 事务 ID
    pub(crate) fn unregister_stun(&self, tx_id: &[u8; 12]) {
        let mut waiters = self.0.stun_waiters.lock().unwrap();
        if waiters.remove(tx_id).is_some() {
            self.0.stun_active.store(waiters.len(), Ordering::Relaxed);
        }
    }

    /// 测试用：这个 socket 只往 `addr` 发包（`None`：恢复正常），发给别处的悄悄丢掉。
    /// 让被控端只能和中转说话，就模拟出直连突然断了
    #[cfg(feature = "test-hooks")]
    pub fn only_to(&self, addr: Option<SocketAddr>) {
        *self.0.only_to.lock().unwrap() = addr;
    }
}

/// [`bind`] 的结果：交给 quinn 的 socket、打洞用的句柄、quinn 的运行时
pub(crate) type Bound = (Arc<dyn AsyncUdpSocket>, Punch, Arc<dyn Runtime>);

/// 绑定一个给 quinn 用、也能打洞的 UDP socket：双栈的；开不了双栈时按 `peer`（要连的服务器）的地址族开
pub(crate) fn bind(peer: SocketAddr) -> io::Result<Bound> {
    let runtime =
        quinn::default_runtime().ok_or_else(|| io::Error::other("no async runtime found"))?;
    let socket = crate::udp::bind((Ipv6Addr::UNSPECIFIED, 0).into(), true).or_else(|_| {
        let any: SocketAddr = if peer.is_ipv6() {
            (Ipv6Addr::UNSPECIFIED, 0).into()
        } else {
            (Ipv4Addr::UNSPECIFIED, 0).into()
        };
        crate::udp::bind(any, false)
    })?;
    let socket = Arc::new(PunchSocket {
        inner: runtime.wrap_udp_socket(socket)?,
        stun_active: AtomicUsize::new(0),
        stun_waiters: Mutex::default(),
        #[cfg(feature = "test-hooks")]
        only_to: Default::default(),
    });
    Ok((socket.clone(), Punch(socket), runtime))
}

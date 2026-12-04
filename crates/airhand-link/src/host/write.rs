//! 被控端会话的写任务。每个显示器用自己的密钥，每一帧独立开流。声音使用数据报。
//! 画面、声音走哪条路由直连任务决定（[`Paths::media`]，见 `crate::direct`），这里每一帧、每一包看一眼。
//!
//! 画面的每一路（多屏同时显示时每个显示器一路，见 `airhand_proto::session` 的"多屏"）一个写任务、一个加密端，
//! 写在自己的通道上（`SessionLane::Video(第几路)`）；一路的写法和只有一路时一样。
//!

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use airhand_proto::SessionLane;
use airhand_proto::datagram;
use airhand_proto::fec_dgram;
use airhand_proto::handshake::SEAL_OVERHEAD;
use airhand_proto::media::{self, VideoHeader};
use anyhow::{Context, Result};
use bytes::{Bytes, BytesMut};
use quinn::{SendDatagramError, SendStream};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tracing::debug;

use super::queue::LaneReceiver;
use crate::audio::Bundler;
use crate::fec;
use crate::lanes::open_lane;
use crate::paths::{
    Paths, VIDEO_FEC_HEADROOM, send_datagram, send_datagram_with_headroom,
};
use crate::secure::Sealer;
use crate::tasks::try_join_all;
use crate::transport::{WRITE_TIMEOUT, seal, write_lane};

/// `VIDEO_FEC` 直连发送共享状态（所有路共用同一把 `video_fec` 加密器，各路有独立平滑丢包率）
pub(super) struct FecSender {
    pub enabled: bool,
    pub sealer: Arc<Mutex<Sealer>>,
    /// 每路原始分片丢包率（`f32::to_bits()`）
    pub raw_loss: Vec<Arc<AtomicU32>>,
}

/// 本端各条通道的写任务要的东西
pub(super) struct Writers {
    pub session_id: u64,
    pub paths: Paths,
    pub control: (SendStream, LaneReceiver, Sealer),
    pub bulk: (SendStream, LaneReceiver, Sealer),
    /// 画面的每一路（第 `i` 项是第 `i` 路）
    pub video: Vec<(Arc<FrameStreams>, mpsc::Receiver<Bytes>, Sealer)>,
    pub fec: FecSender,
    pub audio: (mpsc::Receiver<Bytes>, Sealer),
}

/// 所有的写任务，一个出错就都结束
pub(super) async fn write_all(w: Writers) -> Result<()> {
    let Writers {
        session_id,
        paths,
        control: (control, ctl_rx, ctl_sealer),
        bulk: (bulk, bulk_rx, bulk_sealer),
        video,
        fec,
        audio: (audio_rx, audio_sealer),
    } = w;
    let video = video
        .into_iter()
        .enumerate()
        .map(|(stream, (video, rx, sealer))| {
            let to = Target {
                session_id,
                stream: stream as u8,
                paths: paths.clone(),
                fec_enabled: fec.enabled,
                fec_sealer: fec.sealer.clone(),
                raw_loss: fec
                    .raw_loss
                    .get(stream)
                    .cloned()
                    .unwrap_or_else(|| Arc::new(AtomicU32::new(0))),
            };
            async move { write_frames(&video, rx, sealer, to).await }
        })
        .collect();
    tokio::try_join!(
        write_lane(control, ctl_rx, ctl_sealer, Some(paths.clone())),
        write_lane(bulk, bulk_rx, bulk_sealer, None),
        try_join_all(video),
        write_audio(paths, session_id, audio_rx, audio_sealer)
    )?;
    Ok(())
}

/// 直连上一帧画面这么久写不进去，就当它断了（这一帧改从中转发）
const DIRECT_WRITE_TIMEOUT: Duration = Duration::from_secs(2);
/// 300ms 重叠期直连已发出时，中转冗余副本的开流/写入上限：中转慢时直接放弃副本，绝不阻塞主循环或杀会话
const RELAY_MIRROR_TIMEOUT: Duration = Duration::from_secs(1);

/// 忘掉确认丢失的旧流句柄后 QUIC 仍会送完它。
const MAX_FRAME_STREAMS: usize = 4 * crate::flow::MAX_WINDOW as usize;

/// 在途的帧流（见模块说明）：按发出的先后，带着帧序号
#[derive(Default)]
pub(crate) struct FrameStreams(Mutex<VecDeque<(u32, SendStream)>>);

impl FrameStreams {
    fn add(&self, seq: u32, s: SendStream) {
        let mut q = self.0.lock().unwrap();
        if q.len() == MAX_FRAME_STREAMS {
            q.pop_front();
        }
        q.push_back((seq, s));
    }

    /// 控制端确认到了第 `seq` 帧（累积）：它和它之前的帧流不用管了
    pub(crate) fn acked(&self, seq: u32) {
        let mut q = self.0.lock().unwrap();
        while q
            .front()
            .is_some_and(|(s, _)| s.wrapping_sub(seq) as i32 <= 0)
        {
            q.pop_front();
        }
    }

    #[cfg(test)]
    pub(crate) fn add_for_test(&self, seq: u32, s: SendStream) {
        self.add(seq, s);
    }

    #[cfg(test)]
    pub(crate) fn len_for_test(&self) -> usize {
        self.0.lock().unwrap().len()
    }

    /// 控制端等不到了：第 `after` 帧之后的帧流都放弃（reset，不再重传）。返回放弃了几条
    pub(crate) fn abandon(&self, after: u32) -> usize {
        let mut q = self.0.lock().unwrap();
        let before = q.len();
        q.retain_mut(|(seq, s)| {
            let keep = seq.wrapping_sub(after) as i32 <= 0;
            if !keep {
                let _ = s.reset(0u32.into());
            }
            keep
        });
        before - q.len()
    }
}

/// 画面发给谁、是第几路、走哪条路
struct Target {
    session_id: u64,
    stream: u8,
    paths: Paths,
    fec_enabled: bool,
    fec_sealer: Arc<Mutex<Sealer>>,
    raw_loss: Arc<AtomicU32>,
}

/// 单个 FEC 分片等待发送缓冲的最长时间
const FEC_WAIT: Duration = Duration::from_millis(8);

/// 根据帧分片数与链路丢包率决定 FEC 发送的突发平滑参数 `(batch_size, pace_step)`。
///
/// * 零丢包且中小帧（<= 32 分片，约 40 KB）：0 延迟直出，避免 Windows 定时器粒度在每帧引入 8-15ms 隐性停顿；
/// * 大帧（关键帧/高码率帧 > 32 分片）或丢包链路（`raw_loss >= 0.5%` 且 `n > 12`）：最多拆成 2-3 个大步突发
///   （每帧累计让出 <= 1.2ms），既平滑 Wi-Fi AP 缓冲队列，又不拉垮 60-120fps 高码率吞吐。
fn fec_pacing_plan(shards: usize, raw_loss: f64) -> (usize, Duration) {
    let lossy = raw_loss >= 0.005;
    if shards <= 12 || (!lossy && shards <= 32) {
        return (shards.max(1), Duration::ZERO);
    }
    let batches = if shards > 48 { 3usize } else { 2usize };
    let batch_size = shards.div_ceil(batches).max(8);
    let step_us = if lossy { 600u64 } else { 400u64 };
    (batch_size, Duration::from_micros(step_us))
}

/// 尝试在直连 P2P 路径上以 `datagram::VIDEO_FEC` + 条件突发平滑（Pacing）发送一帧。
/// 返回 `Ok(true)` 表示已发完；`Ok(false)` 表示不适用 FEC（如超过分块上限或直连不支持数据报），应回退帧流；
/// `Err` 表示直连已断。
async fn try_write_fec(
    conn: &quinn::Connection,
    paths: &Paths,
    session_id: u64,
    stream: u8,
    seq: u32,
    is_key: bool,
    plain_frame: &[u8],
    sealer: &Mutex<Sealer>,
    raw_loss: f64,
) -> Result<bool> {
    let relay = paths.relay();
    // 第一性原理：仅在直连确实存在明显丢包（1.5% <= raw_loss < 8%）且未触发熔断时，才按需走中转跨路径 RS 校验；
    // 干净直连（局域网/优质公网 < 1.5% 丢包）全走直连内联冗余与 1200B MTU，绝不无故往小水管中转狂灌 15-25% 视频码率。
    let cross_path = paths.cross_path_parity_enabled()
        && raw_loss >= 0.015
        && raw_loss < 0.08
        && relay.max_datagram_size().is_some_and(|m| m >= datagram::MAX);
    // 跨路径 RS 协同时强制按中转保守 MTU (1000B) 对齐所有数据片与校验片；单直连态保持 DIRECT_MAX (1200B)
    let max_dgram = if cross_path {
        conn.max_datagram_size()
            .unwrap_or(datagram::MAX)
            .min(relay.max_datagram_size().unwrap_or(datagram::MAX))
            .min(datagram::MAX)
    } else {
        conn.max_datagram_size()
            .unwrap_or(datagram::MAX)
            .min(datagram::DIRECT_MAX)
    };
    let overhead = datagram::HEADER + SEAL_OVERHEAD + fec_dgram::HEADER_LEN;
    if max_dgram <= overhead + 64 {
        return Ok(false);
    }
    let max_shard = max_dgram - overhead;
    let parity_ratio = if cross_path {
        fec::adaptive_parity_ratio(raw_loss).clamp(0.15, 0.25)
    } else {
        fec::adaptive_parity_ratio(raw_loss)
    };
    let Some(shards) = fec::split_frame(stream, seq, plain_frame, max_shard, parity_ratio, is_key)
    else {
        return Ok(false);
    };

    let n = shards.len();
    let (batch_size, pace_step) = fec_pacing_plan(n, raw_loss);

    for (i, shard_plain) in shards.into_iter().enumerate() {
        let is_parity = fec_dgram::FecShardHeader::decode(&shard_plain)
            .is_some_and(|(hdr, _)| hdr.shard_idx >= hdr.data_shards);
        let sealed = {
            let mut s = sealer.lock().unwrap();
            s.seal_datagram_max(session_id, datagram::VIDEO_FEC, &shard_plain, max_dgram)?
        };
        let payload = Bytes::from(sealed);
        if cross_path && is_parity {
            // 校验片走中转时严格预留 32KB 控制面余量，避免挤丢中转 Ping/Pong/Probe/Control 流；
            // 若中转瞬时写失败则优雅退回直连（同样预留控制面余量）。
            match send_datagram_with_headroom(relay, payload.clone(), VIDEO_FEC_HEADROOM, FEC_WAIT)
                .await
            {
                Ok(stalled) => {
                    if stalled {
                        paths.record_datagram_stall();
                    }
                }
                Err(_) => {
                    let _ =
                        send_datagram_with_headroom(conn, payload, VIDEO_FEC_HEADROOM, FEC_WAIT)
                            .await;
                }
            }
        } else {
            match send_datagram_with_headroom(conn, payload, VIDEO_FEC_HEADROOM, FEC_WAIT).await {
                Ok(stalled) => {
                    if stalled {
                        paths.record_datagram_stall();
                    }
                }
                Err(SendDatagramError::ConnectionLost(e)) => return Err(e.into()),
                Err(SendDatagramError::UnsupportedByPeer | SendDatagramError::Disabled) => {
                    return Ok(false);
                }
                Err(SendDatagramError::TooLarge) => return Ok(false),
            }
        }
        if !pace_step.is_zero() && (i + 1) % batch_size == 0 && i + 1 < n {
            tokio::time::sleep(pace_step).await;
        }
    }
    Ok(true)
}

/// 帧流与 `VIDEO_FEC` 统一写任务：
/// * 直连通着且对端声明 `CAP_VIDEO_FEC` 时，优先走 `datagram::VIDEO_FEC`（RS-FEC 零重传 + 微步 Pacing）；
/// * 否则走每帧一条 QUIC 帧流（兼容旧端与保护中转带宽）。
/// 直连上写不进去：这一帧改从中转发，告诉直连任务。
async fn write_frames(
    streams: &FrameStreams,
    mut rx: mpsc::Receiver<Bytes>,
    mut sealer: Sealer,
    to: Target,
) -> Result<()> {
    let Target {
        session_id,
        stream,
        paths,
        fec_enabled,
        fec_sealer,
        raw_loss,
    } = to;
    let lane = SessionLane::Video(stream);
    while let Some(frame) = rx.recv().await {
        let h = frame
            .get(4..)
            .and_then(VideoHeader::decode_any)
            .context("not a video packet")?;
        // 发送前原地回填 EXT_TIMING 的 send_us（相对 capture_us 的微秒偏移），零额外拷贝（独占 Bytes 时）
        let frame = if h.timing.is_some() {
            let send_delta = crate::clock::now_us()
                .saturating_sub(h.capture_us)
                .min(u32::MAX as u64) as u32;
            let mut buf = match frame.try_into_mut() {
                Ok(m) => m,
                Err(shared) => BytesMut::from(&shared[..]),
            };
            if buf.len() > 4 {
                media::patch_timing_send_us(&mut buf[4..], send_delta);
            }
            buf.freeze()
        } else {
            frame
        };
        let seq = h.seq;
        let (direct, also_relay) = paths.media_plan();
        // 非重叠期的纯直连模式：优先走 RS-FEC 无重传数据报
        if let Some(conn) = direct.as_ref().filter(|_| !also_relay) {
            if fec_enabled {
                let loss = f32::from_bits(raw_loss.load(Ordering::Relaxed)) as f64;
                match try_write_fec(
                    conn,
                    &paths,
                    session_id,
                    stream,
                    seq,
                    h.key,
                    &frame[4..],
                    &fec_sealer,
                    loss,
                )
                .await
                {
                    Ok(true) => continue,
                    Ok(false) => {}
                    Err(e) => {
                        debug!(stream, "writing VIDEO_FEC to the direct path failed: {e:#}");
                        paths.report_broken(conn);
                    }
                }
            }
        }
        let sealed = seal(frame, &mut sealer)?;
        let mut sent_direct = false;
        if let Some(conn) = direct {
            // 开流、写这一帧加起来最多等这么久：直连卡住了就改从中转发，不先在开流上等好几秒
            let deadline = Instant::now() + DIRECT_WRITE_TIMEOUT;
            let written = async {
                let mut s = tokio::time::timeout_at(deadline, open_lane(&conn, session_id, lane))
                    .await
                    .context("timed out opening a frame stream on the direct path")??;
                write_frame(&mut s, sealed.clone(), deadline)
                    .await
                    .context("the direct path stalled")?;
                anyhow::Ok(s)
            };
            match written.await {
                Ok(s) => {
                    streams.add(seq, s);
                    sent_direct = true;
                    if !also_relay {
                        continue;
                    }
                }
                Err(e) => {
                    debug!(stream, "writing video to the direct path failed: {e:#}");
                    paths.report_broken(&conn);
                }
            }
        }
        // 纯中转、直连写入失败回退、或 300ms 软切换重叠期：同时向中转发一份（同一密文计数，接收端去重）。
        // 绝不因中转瞬时开流超时而终止整个会话（仅当中转连接确实已关闭时才向上报错）。
        if !sent_direct || also_relay {
            let timeout = if sent_direct {
                RELAY_MIRROR_TIMEOUT
            } else {
                WRITE_TIMEOUT
            };
            let deadline = Instant::now() + timeout;
            let opened =
                tokio::time::timeout_at(deadline, open_lane(paths.relay(), session_id, lane)).await;
            match opened {
                Ok(Ok(mut s)) => match write_frame(&mut s, sealed, deadline).await {
                    Ok(()) => streams.add(seq, s),
                    Err(e) if paths.relay().close_reason().is_some() => return Err(e),
                    Err(e) => debug!(stream, seq, "a video frame couldn't be written: {e:#}"),
                },
                Ok(Err(e)) if paths.relay().close_reason().is_some() => return Err(e),
                Ok(Err(e)) => {
                    debug!(stream, seq, "couldn't open relay video lane: {e:#}");
                }
                Err(_) => {
                    if let Some(reason) = paths.relay().close_reason() {
                        return Err(reason.into());
                    }
                    debug!(stream, seq, sent_direct, "timed out opening relay video lane");
                }
            }
        }
    }
    Ok(())
}

/// 往一条帧流写完这一帧、结束这条流，最多等到 `deadline`。写不完就 reset：没发出去的丢掉、不再重传。
/// 只是丢掉流句柄的话 quinn 会正常结束它：已经排进去的半帧照样在（卡住了的）路上发完，对方读到半截就结束了，
/// 白占一份带宽
async fn write_frame(s: &mut SendStream, sealed: Bytes, deadline: Instant) -> Result<()> {
    let written = match tokio::time::timeout_at(deadline, s.write_chunk(sealed)).await {
        Ok(r) => r.map_err(anyhow::Error::from),
        Err(_) => Err(anyhow::anyhow!("timed out writing a video frame")),
    }
    .and_then(|()| s.finish().map_err(Into::into));
    if written.is_err() {
        let _ = s.reset(0u32.into());
    }
    written
}

/// 声音的数据报：发送缓冲排满了最多等这么久，等不到这一包就丢了
const AUDIO_WAIT: Duration = Duration::from_millis(40);

/// 声音：`rx` 里排好队的声音包（`media::frame` 编好的，带长度前缀）连同之前几包的副本（[`Bundler`]）
/// 加密后发成数据报，发在画面走的那条路上（[`Paths::media`]）。单独一包都放不进一个数据报的
/// （`media::MAX_AUDIO_PACKET`）丢掉
async fn write_audio(
    paths: Paths,
    session_id: u64,
    mut rx: mpsc::Receiver<Bytes>,
    mut sealer: Sealer,
) -> Result<()> {
    let mut bundler = Bundler::default();
    while let Some(framed) = rx.recv().await {
        let len = framed.len();
        let Some(plain) = bundler.bundle(framed) else {
            debug!(len, "dropped an audio packet too large for a datagram");
            continue;
        };
        // 声音带宽极小：直连通着时双路镜像发送（同一密文计数，接收端防重放窗口自动去重），
        // 避免中转 ⇄ 直连切换或直连瞬断时出现音频爆音/断层。
        let d = Bytes::from(sealer.seal_datagram(session_id, datagram::AUDIO, &plain)?);
        if let Some(direct) = paths.direct() {
            if let Err(e) = send_datagram(&direct, d.clone(), AUDIO_WAIT).await {
                debug!("dropped an audio packet on direct path: {e}");
            }
        }
        match send_datagram(paths.relay(), d, AUDIO_WAIT).await {
            Ok(()) => {}
            Err(SendDatagramError::ConnectionLost(e)) => return Err(e.into()),
            Err(e) => debug!("dropped an audio packet on relay path: {e}"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lanes::Router;
    use crate::merge::{Merge, Video as Out};
    use airhand_proto::media;
    use airhand_proto::session::Codec;
    use tokio::time::Instant;

    /// 一帧画面（带长度前缀的明文，写任务收的那种）
    fn video(seq: u32, key: bool, reference: Option<u32>, size: usize) -> Bytes {
        let h = VideoHeader {
            seq,
            stream: 0,
            key,
            codec: Codec::H264,
            width: 8,
            height: 8,
            capture_us: 0,
            reference,
            color: None,
            timing: None,
        };
        Bytes::from(media::frame(&h.encode(), &[&vec![seq as u8; size]]))
    }

    fn test_target(session_id: u64, stream: u8, paths: Paths) -> Target {
        Target {
            session_id,
            stream,
            paths,
            fec_enabled: false,
            fec_sealer: Arc::new(Mutex::new(crate::secure::test_lane(false).0)),
            raw_loss: Arc::new(AtomicU32::new(0)),
        }
    }

    /// 多屏交替发送，每个显示器的关键帧和增量帧在各自的通道上按依赖交付。
    #[tokio::test]
    async fn two_streams_travel_independently() {
        const SID: u64 = 78;
        let (client, server) = crate::tests::quic_pair().await;
        let (router, _task) = Router::start(&server);
        let (mut inbox, _registration) = router.register(SID);
        let mut merges = Vec::new();
        let mut senders = Vec::new();
        let mut writers = Vec::new();
        for stream in 0..2u8 {
            let (sealer, opener) = crate::secure::test_lane(false);
            merges.push(Merge::new(
                SessionLane::Video(stream),
                opener,
                std::mem::replace(
                    &mut inbox.video[stream as usize],
                    mpsc::unbounded_channel().1,
                ),
            ));
            let streams = Arc::new(FrameStreams::default());
            let (tx, rx) = mpsc::channel(64);
            senders.push(tx);
            let to = test_target(SID, stream, Paths::new(client.clone()));
            writers.push(tokio::spawn(async move {
                write_frames(&streams, rx, sealer, to).await
            }));
        }
        // 两路交替发送，每一路先发关键帧。
        for seq in 1..=5u32 {
            for (stream, tx) in senders.iter().enumerate() {
                let key = seq == 1;
                let size = if key { 20_000 } else { 1500 * (stream + 1) };
                let mut f = video(seq, key, (!key).then(|| seq - 1), size).to_vec();
                f[4 + 12] = stream as u8;
                tx.send(Bytes::from(f)).await.unwrap();
            }
        }
        for (stream, m) in merges.iter_mut().enumerate() {
            for seq in 1..=5u32 {
                let f = loop {
                    let v = tokio::time::timeout(Duration::from_secs(5), m.next_video())
                        .await
                        .expect("no frame")
                        .unwrap()
                        .unwrap();
                    if let Out::Frame(f) = v {
                        break f;
                    }
                };
                let h = VideoHeader::decode(&f.data).unwrap();
                assert_eq!((h.stream, h.seq), (stream as u8, seq));
            }
        }
        drop(senders);
        for w in writers {
            w.await.unwrap().unwrap();
        }
    }

    /// 直连卡住了（对方不读，流量控制的额度用完了）：这一帧的流要 reset，不能正常结束
    /// （正常结束的话已经排进去的半帧照样在卡住的路上发完，对方读到半截），这一帧改从中转完整地发
    #[tokio::test]
    async fn a_stalled_direct_write_is_reset_and_the_frame_goes_through_the_relay() {
        use crate::lanes::Via;
        use airhand_proto::SessionHeader;
        const SID: u64 = 11;
        let (relay, relay_peer) = crate::tests::quic_pair().await;
        let (direct, direct_peer) = crate::tests::quic_pair().await;
        let paths = Paths::new(relay.clone());
        let mirror = paths.attach(direct.clone(), direct.open_uni().await.unwrap());
        drop(mirror);
        paths.set_media(Via::Direct);
        let broken = paths.broken();
        let (sealer, _opener) = crate::secure::test_lane(false);
        let (tx, rx) = mpsc::channel(1);
        let to = test_target(SID, 0, paths.clone());
        let _writer = crate::tasks::OwnedTask(tokio::spawn(async move {
            write_frames(&FrameStreams::default(), rx, sealer, to).await
        }));
        // 比直连上一条流的接收窗口（16 MiB）大
        let frame = video(1, true, None, 20 << 20);
        let sealed_len = frame.len() + airhand_proto::handshake::SEAL_OVERHEAD;
        tx.send(frame).await.unwrap();
        async fn header(recv: &mut quinn::RecvStream) -> Option<SessionHeader> {
            let mut b = [0u8; SessionHeader::LEN];
            recv.read_exact(&mut b).await.ok()?;
            SessionHeader::decode(&b)
        }
        // 直连上：读完会话头就不读了。attach 拿的那条控制流（上面丢掉了，没有数据就结束了）先到，跳过它
        let mut stalled = loop {
            let mut s = direct_peer.accept_uni().await.unwrap();
            if header(&mut s).await == Some(SessionHeader::new(SID, SessionLane::Video(0))) {
                break s;
            }
        };
        // 中转上：完整的一帧
        let got = tokio::time::timeout(Duration::from_secs(10), async {
            let mut r = relay_peer.accept_uni().await.unwrap();
            assert_eq!(
                header(&mut r).await,
                Some(SessionHeader::new(SID, SessionLane::Video(0)))
            );
            r.read_to_end(usize::MAX).await.unwrap()
        })
        .await
        .expect("the frame didn't come through the relay");
        assert_eq!(got.len(), sealed_len);
        assert!(
            broken.has_changed().unwrap(),
            "the direct path wasn't reported"
        );
        // 直连上的那条被放弃了：读下去是 reset，不是正常结束的半帧
        let rest = tokio::time::timeout(Duration::from_secs(5), stalled.read_to_end(usize::MAX))
            .await
            .expect("the stalled stream neither ended nor was reset");
        assert!(
            matches!(
                rest,
                Err(quinn::ReadToEndError::Read(quinn::ReadError::Reset(_)))
            ),
            "{:?}",
            rest.map(|b| b.len())
        );
    }

    /// 帧流，真的 QUIC 走一条丢 2% 的包、往返 60 ms 的路：丢了包的帧等 QUIC 重传就到了，控制端不能抢在重传之前报告
    /// 等不到（报告了被控端就要放弃在途的帧、编恢复帧，编码器没有长期参考帧时还是关键帧）。
    /// 这里被控端不理会报告，每一帧最后都会到：报告了的都是报早了的
    #[tokio::test]
    async fn losses_are_not_reported_before_the_retransmission() {
        use airhand_proto::session::REPORT_EVERY;
        const SID: u64 = 9;
        const RTT_MS: f64 = 60.0;
        let (client, server, _relay) =
            crate::tests::lossy_quic_pair(0.02, Duration::from_secs_f64(RTT_MS / 2000.0)).await;
        let (router, _task) = Router::start(&server);
        let (mut inbox, _registration) = router.register(SID);
        let (sealer, opener) = crate::secure::test_lane(false);
        let mut m = Merge::new(SessionLane::Video(0), opener, inbox.video.remove(0));
        m.set_rtt(RTT_MS);
        let stats = m.stats();
        let (tx, rx) = mpsc::channel(64);
        let _writer = {
            let to = test_target(SID, 0, Paths::new(client.clone()));
            crate::tasks::OwnedTask(tokio::spawn(async move {
                write_frames(&FrameStreams::default(), rx, sealer, to).await
            }))
        };
        // 60 fps，每帧 15 KB（十几个包），只有第一帧是关键帧
        let _source = crate::tasks::OwnedTask(tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_millis(16));
            for seq in 1u32.. {
                tick.tick().await;
                let f = video(seq, seq == 1, (seq > 1).then(|| seq - 1), 15_000);
                if tx.send(f).await.is_err() {
                    break;
                }
            }
        }));
        let started = Instant::now();
        let mut report_at = started + REPORT_EVERY;
        let (mut frames, mut stalled, mut reported, mut keyframes) = (0u32, 0u32, 0u32, 0u32);
        // 一次缺帧只算一次报告（之后定时重报的不算）
        let mut reporting = false;
        while started.elapsed() < Duration::from_secs(6) {
            match tokio::time::timeout_at(report_at, m.next_video()).await {
                Ok(v) => match v.unwrap().unwrap() {
                    Out::Frame(_) => {
                        frames += 1;
                        reporting = false;
                    }
                    Out::Lost { .. } => {
                        reported += u32::from(!reporting);
                        reporting = true;
                    }
                    Out::Keyframe { .. } => keyframes += 1,
                    Out::Skipped { .. } => {}
                },
                Err(_) => {
                    report_at += REPORT_EVERY;
                    stalled += stats.take().stalled;
                }
            }
        }
        println!(
            "{frames} frames, {stalled} stalled, {reported} reported lost too early, {keyframes} keyframe requests"
        );
        assert!(frames >= 250, "only {frames} frames");
        assert!(
            stalled >= 10,
            "the path should lose packets: {stalled} stalled"
        );
        assert!(
            reported * 10 <= stalled,
            "{reported} of {stalled} stalled frames were reported lost"
        );
        assert_eq!(keyframes, 0);
    }

    /// 帧流，真的 QUIC，往返 60 ms：丢 2% 的包时，帧等前面的帧重传、到达时刻跟着晚（和以前一条有序流时一样，
    /// 见 crate::merge 的"到达时刻"），码率控制当它是排队、把码率降下来；同一条路不丢包时一直是画质设置的码率
    #[tokio::test]
    async fn waiting_for_retransmissions_lowers_the_bitrate() {
        use crate::flow::{Flow, frame_bytes};
        use std::sync::atomic::AtomicBool;
        const SID: u64 = 10;
        const TARGET: u32 = 8_000;
        let mut got = Vec::new();
        for loss in [0.0, 0.02] {
            let (client, server, _relay) =
                crate::tests::lossy_quic_pair(loss, Duration::from_millis(30)).await;
            // 先跑一阵大块数据：拥塞窗口从很小开始涨，画面一开始就按 8 Mbps 发的话头几帧要在发送端排队、
            // 码率降下来再慢慢涨回去（本来就是排队，以前一条有序流时也一样），不是这个测试要看的
            let drain = {
                let server = server.clone();
                tokio::spawn(async move {
                    let mut r = server.accept_uni().await.unwrap();
                    r.read_to_end(usize::MAX).await.unwrap();
                })
            };
            let mut warm = client.open_uni().await.unwrap();
            warm.write_all(&vec![0u8; 2_000_000]).await.unwrap();
            warm.finish().unwrap();
            drain.await.unwrap();
            let (router, _task) = Router::start(&server);
            let (mut inbox, _registration) = router.register(SID);
            let (sealer, opener) = crate::secure::test_lane(false);
            let mut m = Merge::new(SessionLane::Video(0), opener, inbox.video.remove(0));
            let flow = Arc::new(Flow::default());
            flow.set_target(TARGET, true);
            let (tx, rx) = mpsc::channel(64);
            let _writer = {
                let to = test_target(SID, 0, Paths::new(client.clone()));
                crate::tasks::OwnedTask(tokio::spawn(async move {
                    write_frames(&FrameStreams::default(), rx, sealer, to).await
                }))
            };
            // 被控端：60 fps，一帧的大小按码率控制给的码率，在途窗口不够就跳过这一帧（和编码管线一样）
            let _source = {
                let flow = flow.clone();
                crate::tasks::OwnedTask(tokio::spawn(async move {
                    let stop = AtomicBool::new(false);
                    let mut tick = tokio::time::interval(Duration::from_millis(16));
                    let mut prev = None;
                    loop {
                        tick.tick().await;
                        if !flow.wait_window(60, &stop, Duration::ZERO) {
                            continue;
                        }
                        let size = frame_bytes(flow.bitrate_kbps(), 60);
                        let seq = flow.sent(size);
                        let f = video(seq, prev.is_none(), prev, size);
                        prev = Some(seq);
                        if tx.send(f).await.is_err() {
                            break;
                        }
                    }
                }))
            };
            // 控制端：交出来的帧（和跳过的）带着到达时刻确认
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(5) {
                let Ok(v) = tokio::time::timeout(Duration::from_millis(500), m.next_video()).await
                else {
                    continue;
                };
                match v.unwrap().unwrap() {
                    Out::Frame(f) => {
                        let seq = VideoHeader::decode(&f.data).unwrap().seq;
                        flow.ack(seq, Some(f.arrived));
                    }
                    Out::Skipped { seq, arrived } => flow.ack(seq, Some(arrived)),
                    Out::Lost { .. } | Out::Keyframe { .. } => {}
                }
            }
            got.push(flow.bitrate_kbps());
        }
        println!(
            "bitrate without loss {} kbps, with 2% loss {} kbps",
            got[0], got[1]
        );
        assert_eq!(got[0], TARGET);
        // 只看每帧自己开始到达的时刻时也会降一些（丢了帧开头的包时它自己晚到），大约到 3.6 Mbps；
        // 加上等前面的帧之后降到 1.5～2.3 Mbps
        assert!(got[1] * 10 <= TARGET * 3, "{got:?}");
    }

    /// 确认了的帧流不用管了（序号会绕回）；放弃的是控制端解到的那一帧之后的
    #[tokio::test]
    async fn frame_streams_are_forgotten_when_acked_and_reset_when_abandoned() {
        let (client, _server) = crate::tests::quic_pair().await;
        let streams = FrameStreams::default();
        for seq in [u32::MAX, 0, 1, 2] {
            let mut s = client.open_uni().await.unwrap();
            s.write_all(&seq.to_le_bytes()).await.unwrap();
            streams.add(seq, s);
        }
        streams.acked(0);
        let left = |s: &FrameStreams| {
            s.0.lock()
                .unwrap()
                .iter()
                .map(|(q, _)| *q)
                .collect::<Vec<_>>()
        };
        assert_eq!(left(&streams), [1, 2]);
        assert_eq!(streams.abandon(1), 1);
        assert_eq!(left(&streams), [1]);
        assert_eq!(streams.abandon(1), 0);
    }

    #[test]
    fn fec_pacing_plan_avoids_stalling_clean_lan_frames() {
        // 零丢包 LAN 的常规帧（<= 32 分片）：0 延迟直出，不阻塞高帧率
        assert_eq!(fec_pacing_plan(24, 0.0).1, Duration::ZERO);
        assert_eq!(fec_pacing_plan(32, 0.0).1, Duration::ZERO);
        // 超大关键帧或丢包链路才启用最多 2-3 批微步突发平滑
        let (batch, step) = fec_pacing_plan(60, 0.0);
        assert!(batch >= 16 && step <= Duration::from_micros(600));
        let (batch_loss, step_loss) = fec_pacing_plan(24, 0.02);
        assert!(batch_loss >= 8 && step_loss > Duration::ZERO && step_loss <= Duration::from_micros(600));
    }
}

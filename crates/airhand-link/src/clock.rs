//! 进程内统一单调时钟（微秒）：
//!
//! * 控制端：Ping 和输入里的 `t`、确认里画面的到达时刻、收包完成时刻；
//! * 被控端：音画采集时间（`capture_us`）、编码/发送阶段时间戳（`EXT_TIMING`）、Pong 的 `host_us`。
//!
//! 预留 60 秒裕量（`HEADROOM_US`），保证音频前瞻扣除等减法不会下溢。

use std::sync::LazyLock;
use std::time::Instant;

const HEADROOM_US: u64 = 60_000_000;

static EPOCH: LazyLock<Instant> = LazyLock::new(Instant::now);

/// 显式初始化时钟原点（幂等）
pub fn init() {
    let _ = *EPOCH;
}

/// 当前时刻（微秒）
pub fn now_us() -> u64 {
    us(Instant::now())
}

/// 将任意 `Instant` 转换为本时钟下的微秒值
pub fn us(t: Instant) -> u64 {
    let epoch = *EPOCH;
    if let Some(d) = t.checked_duration_since(epoch) {
        HEADROOM_US + d.as_micros() as u64
    } else {
        HEADROOM_US.saturating_sub(epoch.saturating_duration_since(t).as_micros() as u64)
    }
}

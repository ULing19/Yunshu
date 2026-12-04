package app.airhand.android.controller

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoQueueBudgetTest {
    @Test
    fun capsPendingAndDecodingFramesAsOneQueue() {
        // 低延迟模式最多允许 2 帧在途（1 解码 + 1 等待），第 3 帧立即触发陈旧积压清理
        assertFalse(DecoderQueueBudget.isFull(pending = 1, decoding = 1, syncEnabled = false))
        assertTrue(DecoderQueueBudget.isFull(pending = 1, decoding = 2, syncEnabled = false))
        assertTrue(DecoderQueueBudget.isFull(pending = 2, decoding = 1, syncEnabled = false))
    }

    @Test
    fun permitsAudioSyncToHoldFramesUntilTheirPlaybackTime() {
        assertFalse(DecoderQueueBudget.isFull(pending = 119, decoding = 12, syncEnabled = true))
        assertTrue(DecoderQueueBudget.isFull(pending = 120, decoding = 12, syncEnabled = true))
    }

    @Test
    fun expiresRealtimeBacklogBasedOnFrameRate() {
        val ms = 1_000_000L
        // 60fps -> 33.3ms (2 帧周期)
        assertFalse(DecoderQueueBudget.isExpired(32 * ms, 60))
        assertTrue(DecoderQueueBudget.isExpired(34 * ms, 60))
        // 120fps -> 25ms 下限
        assertFalse(DecoderQueueBudget.isExpired(24 * ms, 120))
        assertTrue(DecoderQueueBudget.isExpired(25 * ms, 120))
        // 30fps -> 66.6ms (2 帧周期)
        assertFalse(DecoderQueueBudget.isExpired(65 * ms, 30))
        assertTrue(DecoderQueueBudget.isExpired(67 * ms, 30))
        // 未知帧率 -> 67ms 上限
        assertTrue(DecoderQueueBudget.isExpired(67 * ms, 0))
    }
}

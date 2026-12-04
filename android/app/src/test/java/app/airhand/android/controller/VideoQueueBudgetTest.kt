package app.airhand.android.controller

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoQueueBudgetTest {
    @Test
    fun capsPendingAndDecodingFramesAsOneQueue() {
        // 30fps -> 6 帧, 60fps -> 11 帧, 120fps -> 22 帧
        assertFalse(DecoderQueueBudget.isFull(pending = 3, decoding = 2, syncEnabled = false, targetFps = 30))
        assertTrue(DecoderQueueBudget.isFull(pending = 4, decoding = 2, syncEnabled = false, targetFps = 30))
        assertFalse(DecoderQueueBudget.isFull(pending = 15, decoding = 6, syncEnabled = false, targetFps = 120))
        assertTrue(DecoderQueueBudget.isFull(pending = 16, decoding = 6, syncEnabled = false, targetFps = 120))
    }

    @Test
    fun permitsAudioSyncToHoldFramesUntilTheirPlaybackTime() {
        assertFalse(DecoderQueueBudget.isFull(pending = 119, decoding = 12, syncEnabled = true, targetFps = 60))
        assertTrue(DecoderQueueBudget.isFull(pending = 120, decoding = 12, syncEnabled = true, targetFps = 60))
    }

    @Test
    fun expiresRealtimeBacklogBasedOnFrameRate() {
        val ms = 1_000_000L
        // 60fps / 120fps -> 下限 150ms
        assertFalse(DecoderQueueBudget.isExpired(149 * ms, 120))
        assertTrue(DecoderQueueBudget.isExpired(150 * ms, 120))
        assertFalse(DecoderQueueBudget.isExpired(149 * ms, 60))
        assertTrue(DecoderQueueBudget.isExpired(150 * ms, 60))
        // 30fps -> 150ms
        assertFalse(DecoderQueueBudget.isExpired(149 * ms, 30))
        assertTrue(DecoderQueueBudget.isExpired(150 * ms, 30))
        // 未知帧率 -> 250ms 上限
        assertFalse(DecoderQueueBudget.isExpired(249 * ms, 0))
        assertTrue(DecoderQueueBudget.isExpired(250 * ms, 0))
    }
}

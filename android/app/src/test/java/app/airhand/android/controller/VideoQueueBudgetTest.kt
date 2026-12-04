package app.airhand.android.controller

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoQueueBudgetTest {
    @Test
    fun capsPendingAndDecodingFramesAsOneQueue() {
        // 30fps -> 4 帧, 60fps -> 5 帧, 120fps -> 10 帧
        assertFalse(DecoderQueueBudget.isFull(pending = 1, decoding = 2, syncEnabled = false, targetFps = 30))
        assertTrue(DecoderQueueBudget.isFull(pending = 2, decoding = 2, syncEnabled = false, targetFps = 30))
        assertFalse(DecoderQueueBudget.isFull(pending = 6, decoding = 3, syncEnabled = false, targetFps = 120))
        assertTrue(DecoderQueueBudget.isFull(pending = 7, decoding = 3, syncEnabled = false, targetFps = 120))
    }

    @Test
    fun permitsAudioSyncToHoldFramesUntilTheirPlaybackTime() {
        assertFalse(DecoderQueueBudget.isFull(pending = 119, decoding = 12, syncEnabled = true, targetFps = 60))
        assertTrue(DecoderQueueBudget.isFull(pending = 120, decoding = 12, syncEnabled = true, targetFps = 60))
    }

    @Test
    fun expiresRealtimeBacklogBasedOnFrameRate() {
        val ms = 1_000_000L
        // 60fps / 120fps -> 下限 75ms
        assertFalse(DecoderQueueBudget.isExpired(74 * ms, 120))
        assertTrue(DecoderQueueBudget.isExpired(75 * ms, 120))
        assertFalse(DecoderQueueBudget.isExpired(74 * ms, 60))
        assertTrue(DecoderQueueBudget.isExpired(75 * ms, 60))
        // 30fps -> 83ms (2500ms / 30)
        assertFalse(DecoderQueueBudget.isExpired(83 * ms, 30))
        assertTrue(DecoderQueueBudget.isExpired(84 * ms, 30))
        // 未知帧率 -> 160ms 上限
        assertFalse(DecoderQueueBudget.isExpired(159 * ms, 0))
        assertTrue(DecoderQueueBudget.isExpired(160 * ms, 0))
    }
}

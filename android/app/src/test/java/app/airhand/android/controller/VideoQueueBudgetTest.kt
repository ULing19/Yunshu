package app.airhand.android.controller

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoQueueBudgetTest {
    @Test
    fun capsPendingAndDecodingFramesAsOneQueue() {
        assertFalse(DecoderQueueBudget.isFull(pending = 2, decoding = 9, syncEnabled = false))
        assertTrue(DecoderQueueBudget.isFull(pending = 3, decoding = 9, syncEnabled = false))
    }

    @Test
    fun permitsAudioSyncToHoldFramesUntilTheirPlaybackTime() {
        assertFalse(DecoderQueueBudget.isFull(pending = 119, decoding = 12, syncEnabled = true))
        assertTrue(DecoderQueueBudget.isFull(pending = 120, decoding = 12, syncEnabled = true))
    }

    @Test
    fun expiresRealtimeBacklogBasedOnFrameRate() {
        val ms = 1_000_000L
        assertFalse(DecoderQueueBudget.isExpired(49 * ms, 60))
        assertTrue(DecoderQueueBudget.isExpired(50 * ms, 60))
        assertFalse(DecoderQueueBudget.isExpired(99 * ms, 30))
        assertTrue(DecoderQueueBudget.isExpired(100 * ms, 30))
        assertTrue(DecoderQueueBudget.isExpired(120 * ms, 0))
    }
}

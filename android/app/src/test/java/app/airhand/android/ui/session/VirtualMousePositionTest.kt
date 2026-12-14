package app.airhand.android.ui.session

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Test

class VirtualMousePositionTest {
    @Test
    fun keepsFloatingMouseInsideRemoteView() {
        assertEquals(
            IntOffset(240, 300),
            clampMousePosition(IntOffset(500, 700), IntSize(400, 500), IntSize(160, 200)),
        )
    }

    @Test
    fun clampsToOriginWhenWidgetExceedsRemoteView() {
        assertEquals(
            IntOffset.Zero,
            clampMousePosition(IntOffset(30, 30), IntSize(100, 120), IntSize(160, 200)),
        )
    }

    @Test
    fun trackpadMovesThePointerAndRetainsFractionalSensitivity() {
        val moves = mutableListOf<Pair<Int, Int>>()
        val travel = mutableListOf<Pair<Float, Float>>()
        val clicks = mutableListOf<String>()
        val trackpad = VirtualMouseTrackpad(
            sensitivityPercent = 50,
            wheelPerPixel = 1.5f,
            onMove = { dx, dy -> moves += dx to dy },
            onTravel = { dx, dy -> travel += dx to dy },
            onWheel = { _, _ -> error("single-finger movement must not scroll") },
            onClick = clicks::add,
        )

        trackpad.down(1, 0f, 0f, 0)
        trackpad.move(listOf(TrackpadPointer(1, 2f, 0f)))
        trackpad.move(listOf(TrackpadPointer(1, 8f, 0f)))
        trackpad.move(listOf(TrackpadPointer(1, 10f, 0f)))
        trackpad.up(1, 100)

        assertEquals(listOf(3 to 0, 1 to 0), moves)
        assertEquals(listOf(6f to 0f, 2f to 0f), travel)
        assertEquals(emptyList<String>(), clicks)
    }

    @Test
    fun trackpadTapsLeftAndTwoFingerTapsRight() {
        val clicks = mutableListOf<String>()
        val trackpad = VirtualMouseTrackpad(
            sensitivityPercent = 100,
            wheelPerPixel = 1.5f,
            onMove = { _, _ -> error("a tap must not move the pointer") },
            onWheel = { _, _ -> error("a tap must not scroll") },
            onClick = clicks::add,
        )

        trackpad.down(1, 0f, 0f, 0)
        trackpad.up(1, 100)
        trackpad.down(2, 0f, 0f, 200)
        trackpad.down(3, 10f, 0f, 220)
        trackpad.up(3, 260)
        trackpad.up(2, 280)

        assertEquals(listOf("left", "right"), clicks)
    }

    @Test
    fun twoFingerMovementScrollsAndDoesNotClickAfterOneFingerLifts() {
        val wheels = mutableListOf<Pair<Int, Int>>()
        val clicks = mutableListOf<String>()
        val trackpad = VirtualMouseTrackpad(
            sensitivityPercent = 100,
            wheelPerPixel = 1.5f,
            onMove = { _, _ -> error("two-finger movement must not move the pointer") },
            onTravel = { _, _ -> error("scrolling must leave the floating mouse in place") },
            onWheel = { dx, dy -> wheels += dx to dy },
            onClick = clicks::add,
        )

        trackpad.down(1, 0f, 0f, 0)
        trackpad.down(2, 10f, 0f, 10)
        trackpad.move(listOf(TrackpadPointer(1, 0f, 10f)))
        trackpad.up(2, 40)
        trackpad.move(listOf(TrackpadPointer(1, 0f, 20f)))
        trackpad.up(1, 80)

        assertEquals(listOf(0 to 15), wheels)
        assertEquals(emptyList<String>(), clicks)
    }

    @Test
    fun extraContactsAndCancelledGesturesCannotBecomeClicks() {
        val moves = mutableListOf<Pair<Int, Int>>()
        val wheels = mutableListOf<Pair<Int, Int>>()
        val clicks = mutableListOf<String>()
        val trackpad = VirtualMouseTrackpad(
            sensitivityPercent = 100,
            wheelPerPixel = 1.5f,
            onMove = { dx, dy -> moves += dx to dy },
            onWheel = { dx, dy -> wheels += dx to dy },
            onClick = clicks::add,
        )

        trackpad.down(1, 0f, 0f, 0)
        trackpad.down(2, 10f, 0f, 10)
        trackpad.down(3, 20f, 0f, 20)
        trackpad.move(listOf(
            TrackpadPointer(1, 0f, 20f),
            TrackpadPointer(2, 10f, 20f),
            TrackpadPointer(3, 20f, 20f),
        ))
        trackpad.cancel()

        assertEquals(emptyList<Pair<Int, Int>>(), moves)
        assertEquals(emptyList<Pair<Int, Int>>(), wheels)
        assertEquals(emptyList<String>(), clicks)
    }
}

package app.airhand.android.ui.session

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Test

class VirtualMousePositionTest {
    @Test
    fun movesThePictureOnlyAtTheEdgesAndLeavesRoomForTheMouse() {
        for (size in listOf(400f, 800f, 1600f)) {
            var origin = (800f - size) / 2
            for (index in (0..100) + (100 downTo 0)) {
                val pointer = index / 100f * size
                origin = mouseViewportOrigin(origin, size, pointer, 800f, 6f, 180f)
                val hotspot = origin + pointer
                check(hotspot in 5.99f..620.01f)
                if (size <= 800f && index == 50) assertEquals(400f, hotspot, 0.01f)
                if (size >= 800f && index == 100) assertEquals(620f, hotspot, 0.01f)
            }
        }
    }

    @Test
    fun wheelSelectsOneAxisAndReturnsToNeutral() {
        assertEquals(IntOffset.Zero, wheelStep(Offset(2f, -4f), 7f))
        assertEquals(IntOffset(120, 0), wheelStep(Offset(20f, -10f), 7f))
        assertEquals(IntOffset(-120, 0), wheelStep(Offset(-21f, 10f), 7f))
        assertEquals(IntOffset(0, 120), wheelStep(Offset(1f, -20f), 7f))
        assertEquals(IntOffset(0, -120), wheelStep(Offset(1f, 20f), 7f))
    }

    @Test
    fun keepsFloatingMouseInsideRemoteView() {
        assertEquals(
            IntOffset(240, 300),
            clampMousePosition(IntOffset(500, 700), IntSize(400, 500), IntSize(160, 200)),
        )
    }

    @Test
    fun keepsCollapsedMouseReachableAfterRotationAndResize() {
        val dock = IntSize(44, 44)
        val corner = clampMousePosition(IntOffset(900, 700), IntSize(844, 390), dock, 6)
        assertEquals(IntOffset(794, 340), corner)
        assertEquals(IntOffset(340, 340), clampMousePosition(corner, IntSize(390, 844), dock, 6))
        assertEquals(IntOffset(6, 6), clampMousePosition(IntOffset(-100, -10), IntSize(320, 568), dock, 6))
        assertEquals(IntOffset(1, 0), clampMousePosition(corner, IntSize(46, 42), dock, 6))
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
        val moves = mutableListOf<Pair<Float, Float>>()
        val clicks = mutableListOf<String>()
        val trackpad = VirtualMouseTrackpad(
            sensitivityPercent = 50,
            wheelPerPixel = 1.5f,
            onMove = { dx, dy -> moves += dx to dy },
            onWheel = { _, _ -> error("single-finger movement must not scroll") },
            onClick = clicks::add,
        )

        trackpad.down(1, 0f, 0f, 0)
        trackpad.move(listOf(TrackpadPointer(1, 2f, 0f)))
        trackpad.move(listOf(TrackpadPointer(1, 8f, 0f)))
        trackpad.move(listOf(TrackpadPointer(1, 10f, 0f)))
        trackpad.up(1, 100)

        assertEquals(listOf(1f to 0f, 3f to 0f, 1f to 0f), moves)
        assertEquals(emptyList<String>(), clicks)
    }

    @Test
    fun shortDragsAndReturningToTheStartNeverClick() {
        val moves = mutableListOf<Pair<Float, Float>>()
        val pad = VirtualMouseTrackpad(100, 1f, { x, y -> moves += x to y },
            { _, _ -> error("unexpected wheel") }, { error("drag became click") })
        pad.down(1, 10f, 10f, 0)
        pad.move(listOf(TrackpadPointer(1, 11f, 10f)))
        pad.move(listOf(TrackpadPointer(1, 12f, 10f)))
        pad.up(1, 50)
        pad.down(2, 20f, 20f, 100)
        pad.move(listOf(TrackpadPointer(2, 27f, 20f)))
        pad.move(listOf(TrackpadPointer(2, 20f, 20f)))
        pad.up(2, 170)
        assertEquals(listOf(2f to 0f, 7f to 0f, -7f to 0f), moves)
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
        val moves = mutableListOf<Pair<Float, Float>>()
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

        assertEquals(emptyList<Pair<Float, Float>>(), moves)
        assertEquals(emptyList<Pair<Int, Int>>(), wheels)
        assertEquals(emptyList<String>(), clicks)
    }
}

package app.airhand.android.ui.session

import android.view.MotionEvent
import app.airhand.android.controller.Input
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PointerButtonTrackerTest {
    @Test
    fun deduplicatesDownAndButtonPressForLeftClick() {
        val t = PointerButtonTracker()
        assertEquals(
            listOf(Input.LEFT to true),
            t.onEvent(MotionEvent.ACTION_DOWN, MotionEvent.BUTTON_PRIMARY, 0),
        )
        // Android API 23+ 随后下发 ACTION_BUTTON_PRESS：不能重复触发按下
        assertTrue(
            t.onEvent(MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.BUTTON_PRIMARY, MotionEvent.BUTTON_PRIMARY).isEmpty(),
        )
        assertEquals(
            listOf(Input.LEFT to false),
            t.onEvent(MotionEvent.ACTION_BUTTON_RELEASE, 0, MotionEvent.BUTTON_PRIMARY),
        )
        assertTrue(t.onEvent(MotionEvent.ACTION_UP, 0, 0).isEmpty())
        assertEquals(0, t.pressedMask)
    }

    @Test
    fun supportsRightClickViaGenericButtonPressAndRelease() {
        val t = PointerButtonTracker()
        // 平板 POGO 触控板右键仅经由 onGenericMotionEvent 的 ACTION_BUTTON_PRESS / RELEASE 下发
        assertEquals(
            listOf(Input.RIGHT to true),
            t.onEvent(MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.BUTTON_SECONDARY, MotionEvent.BUTTON_SECONDARY),
        )
        assertEquals(
            listOf(Input.RIGHT to false),
            t.onEvent(MotionEvent.ACTION_BUTTON_RELEASE, 0, MotionEvent.BUTTON_SECONDARY),
        )
        assertEquals(0, t.pressedMask)
    }

    @Test
    fun handlesRightClickEvenWhenDownHasZeroButtonState() {
        val t = PointerButtonTracker()
        // 部分 OEM 触控板右键先发 ACTION_DOWN(buttonState=0)，再发 ACTION_BUTTON_PRESS(BUTTON_SECONDARY)
        assertTrue(t.onEvent(MotionEvent.ACTION_DOWN, 0, 0).isEmpty())
        assertEquals(
            listOf(Input.RIGHT to true),
            t.onEvent(MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.BUTTON_SECONDARY, MotionEvent.BUTTON_SECONDARY),
        )
        assertEquals(
            listOf(Input.RIGHT to false),
            t.onEvent(MotionEvent.ACTION_BUTTON_RELEASE, 0, MotionEvent.BUTTON_SECONDARY),
        )
        assertTrue(t.onEvent(MotionEvent.ACTION_UP, 0, 0).isEmpty())
    }

    @Test
    fun handlesLeftRightChordAndResetOnFocusLoss() {
        val t = PointerButtonTracker()
        assertEquals(
            listOf(Input.LEFT to true),
            t.onEvent(MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.BUTTON_PRIMARY, MotionEvent.BUTTON_PRIMARY),
        )
        val both = MotionEvent.BUTTON_PRIMARY or MotionEvent.BUTTON_SECONDARY
        assertEquals(
            listOf(Input.RIGHT to true),
            t.onEvent(MotionEvent.ACTION_BUTTON_PRESS, both, MotionEvent.BUTTON_SECONDARY),
        )
        // 失焦或取消时一次性释放所有按住的键
        assertEquals(
            listOf(Input.LEFT to false, Input.RIGHT to false),
            t.reset(),
        )
        assertEquals(0, t.pressedMask)
    }
}

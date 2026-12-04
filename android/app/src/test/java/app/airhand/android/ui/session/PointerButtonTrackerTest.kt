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

    @Test
    fun mapsTouchpadBackButtonToRightClickWithoutAffectingMice() {
        val t = PointerButtonTracker()
        // 外接鼠标的侧键保留为 BACK
        assertEquals(
            listOf(Input.BACK to true),
            t.onEvent(MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.BUTTON_BACK, MotionEvent.BUTTON_BACK, mapBackToRight = false),
        )
        assertEquals(
            listOf(Input.BACK to false),
            t.onEvent(MotionEvent.ACTION_BUTTON_RELEASE, 0, MotionEvent.BUTTON_BACK, mapBackToRight = false),
        )
        // 触控板无侧键：OEM 若把实体右键映射到 BUTTON_BACK 则归一为右键
        assertEquals(
            listOf(Input.RIGHT to true),
            t.onEvent(MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.BUTTON_BACK, MotionEvent.BUTTON_BACK, mapBackToRight = true),
        )
        assertEquals(
            listOf(Input.RIGHT to false),
            t.onEvent(MotionEvent.ACTION_BUTTON_RELEASE, 0, MotionEvent.BUTTON_BACK, mapBackToRight = true),
        )
    }

    @Test
    fun touchpadSingleFingerTapEmitsLeftClick() {
        val p = PointerTouchpadTracker(slop = 12f, density = 2f)
        assertTrue(p.onEvent(MotionEvent.ACTION_DOWN, 1, 500f, 300f, 100L).isEmpty())
        assertTrue(p.onEvent(MotionEvent.ACTION_MOVE, 1, 504f, 303f, 120L).isEmpty())
        assertEquals(
            listOf(PointerTouchpadAction.Click(Input.LEFT)),
            p.onEvent(MotionEvent.ACTION_UP, 1, 504f, 303f, 160L),
        )
    }

    @Test
    fun touchpadTwoFingerTapEmitsRightClick() {
        val p = PointerTouchpadTracker(slop = 12f, density = 2f)
        assertTrue(p.onEvent(MotionEvent.ACTION_DOWN, 1, 500f, 300f, 100L).isEmpty())
        assertTrue(p.onEvent(MotionEvent.ACTION_POINTER_DOWN, 2, 505f, 302f, 115L).isEmpty())
        assertTrue(p.onEvent(MotionEvent.ACTION_POINTER_UP, 2, 505f, 302f, 160L).isEmpty())
        assertEquals(
            listOf(PointerTouchpadAction.Click(Input.RIGHT)),
            p.onEvent(MotionEvent.ACTION_UP, 1, 502f, 301f, 180L),
        )
    }

    @Test
    fun touchpadPointerModeDragEmitsScrollInsteadOfClick() {
        val p = PointerTouchpadTracker(slop = 12f, density = 2f)
        assertTrue(p.onEvent(MotionEvent.ACTION_DOWN, 1, 500f, 300f, 100L).isEmpty())
        // 越过 slop 进入滚动模式（首帧只建锚，不突跳）
        assertTrue(p.onEvent(MotionEvent.ACTION_MOVE, 1, 500f, 320f, 116L).isEmpty())
        val scroll = p.onEvent(MotionEvent.ACTION_MOVE, 1, 500f, 360f, 132L)
        assertEquals(1, scroll.size)
        val s = scroll[0] as PointerTouchpadAction.Scroll
        assertEquals(0, s.dx)
        assertTrue("expected positive natural scroll dy, got ${s.dy}", s.dy > 0)
        // 滚动抬手后绝不误触发左键点击
        assertTrue(p.onEvent(MotionEvent.ACTION_UP, 1, 500f, 360f, 160L).isEmpty())
    }

    @Test
    fun touchpadCancelPreventsTapAfterHardwareButton() {
        val p = PointerTouchpadTracker(slop = 12f, density = 2f)
        assertTrue(p.onEvent(MotionEvent.ACTION_DOWN, 1, 500f, 300f, 100L).isEmpty())
        p.cancel()
        assertTrue(p.onEvent(MotionEvent.ACTION_UP, 1, 500f, 300f, 150L).isEmpty())
    }
}

package app.airhand.android.ui.session

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VirtualKeysTest {
    @Test
    fun standardLayoutAndExtendedKeysArePresent() {
        val keys = (VirtualKeys.rows.flatten().flatten() + VirtualKeys.modifiers).toSet()
        assertEquals(107, keys.size)
        assertTrue(keys.containsAll(listOf("ControlRight", "ShiftRight", "F12", "NumpadEnter", "ArrowDown", "ContextMenu")))
        assertEquals("@", VirtualKeys.label("Digit2", true, false))
        assertEquals("⌘", VirtualKeys.label("MetaLeft", false, true))
    }

    @Test
    fun modifierLocksStayLocalUntilUsed() {
        val mods = VirtualModifiers().toggle("ControlLeft").toggle("ShiftRight").toggle("ShiftRight")
        assertEquals(listOf("ControlLeft", "ShiftRight"), mods.selected)
        assertEquals(listOf("ShiftRight"), mods.afterStroke().selected)
        assertEquals(VirtualModifiers(), mods.afterStroke().toggle("ShiftRight"))
    }
}

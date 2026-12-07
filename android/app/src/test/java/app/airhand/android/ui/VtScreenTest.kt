package app.airhand.android.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VtScreenTest {
    @Test
    fun rendersCursorPositionedTuiAndAltScreen() {
        val vt = VtScreen(cols = 40, rows = 6)
        vt.feed("PS C:\\Users\\demo> codex\r\n")
        assertFalse(vt.inAltScreen)
        assertTrue(vt.plainText().contains("codex"))

        // 进入备用屏并定位光标重绘 TUI
        vt.feed("\u001B[?1049h\u001B[1;1H\u001B[38;2;96;165;250mCodex CLI\u001B[0m\u001B[3;1H> Ask anything")
        assertTrue(vt.inAltScreen)
        val tui = vt.renderAnnotated()
        assertEquals("Codex CLI\n\n> Ask anything", tui.text)
        assertTrue(tui.spanStyles.isNotEmpty())

        // 退出备用屏恢复原命令行历史
        vt.feed("\u001B[?1049l")
        assertFalse(vt.inAltScreen)
        assertTrue(vt.plainText().contains("PS C:\\Users\\demo> codex"))
    }

    @Test
    fun handlesCarriageReturnProgressOverwriteAndEraseLine() {
        val vt = VtScreen(cols = 40, rows = 4)
        vt.feed("Downloading 10%\rDownloading 100%\u001B[K")
        assertEquals("Downloading 100%", vt.plainText())
    }

    @Test
    fun resizePreservesContentAndUtf8StreamHandlesSplitChars() {
        val vt = VtScreen(cols = 60, rows = 20)
        vt.feed("Hello Codex")
        vt.resize(48, 12)
        assertEquals(48, vt.cols)
        assertEquals(12, vt.rows)
        assertEquals("Hello Codex", vt.plainText())

        val dec = Utf8StreamDecoder()
        val bytes = "─你好─".toByteArray(Charsets.UTF_8)
        val part1 = dec.decode(bytes.copyOfRange(0, 4)) // splits 3-byte '你'
        val part2 = dec.decode(bytes.copyOfRange(4, bytes.size))
        assertEquals("─你好─", part1 + part2)
    }
}

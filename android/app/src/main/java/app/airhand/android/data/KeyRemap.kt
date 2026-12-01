package app.airhand.android.data

import android.view.KeyEvent
import app.airhand.android.controller.KeyMap
import org.json.JSONArray
import org.json.JSONObject

/**
 * 外接物理键盘的底层按键映射规则。
 *
 * 匹配优先级：硬件扫描码（Linux evdev [scanCode]）优先于 Android [keyCode]。
 * 这样即便某些平板键盘把 Esc 映射成 `KEYCODE_BACK` 或自定义按键发 `KEYCODE_UNKNOWN`，
 * 依然能按原始硬件扫描码精确识别并替换成目标键或组合键。
 */
data class KeyRemapRule(
    /** Linux evdev 硬件扫描码（> 0 时优先按硬件键位匹配；0 表示通用预设，按 keyCode 匹配） */
    val scanCode: Int = 0,
    /** Android `KeyEvent.KEYCODE_*`（scanCode == 0 时按它匹配，或换键盘未报 scanCode 时的回退） */
    val keyCode: Int = 0,
    /** 界面上展示的原按键名 */
    val sourceLabel: String = "",
    /** 发给远端的 W3C `KeyboardEvent.code` 列表：1 个为 1:1 映射（支持长按与组合键），多个为一键组合键 */
    val targets: List<String>,
) {
    /** 是否按硬件扫描码精确命中 */
    fun matchesScanCode(sc: Int): Boolean = scanCode > 0 && sc == scanCode

    /** 未命中扫描码时的 keyCode 匹配（仅在规则或事件之一未指定 scanCode 时回退，避免同 keyCode 不同物理键冲突） */
    fun matchesKeyCode(sc: Int, kc: Int): Boolean =
        keyCode > 0 && kc == keyCode && (scanCode == 0 || sc == 0)

    fun matches(sc: Int, kc: Int): Boolean = matchesScanCode(sc) || matchesKeyCode(sc, kc)

    /** 两条规则是否指向同一个原按键（新增/覆盖规则时去重） */
    fun sameSource(other: KeyRemapRule): Boolean =
        (scanCode > 0 && scanCode == other.scanCode) ||
            (keyCode > 0 && keyCode == other.keyCode && (scanCode == 0 || other.scanCode == 0))

    fun displaySource(): String = sourceLabel.ifBlank { KeyRemaps.describeSource(scanCode, keyCode) }

    fun displayTarget(): String = KeyRemaps.describeTargets(targets)

    fun toJson(): JSONObject = JSONObject()
        .put("scanCode", scanCode)
        .put("keyCode", keyCode)
        .put("sourceLabel", sourceLabel)
        .put("targets", JSONArray(targets))

    companion object {
        fun parse(o: JSONObject): KeyRemapRule? {
            val sc = o.optInt("scanCode", 0).coerceAtLeast(0)
            val kc = o.optInt("keyCode", 0).coerceAtLeast(0)
            if (sc == 0 && kc == 0) return null
            val arr = o.optJSONArray("targets") ?: return null
            val targets = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotBlank() } }
            if (targets.isEmpty()) return null
            return KeyRemapRule(
                scanCode = sc,
                keyCode = kc,
                sourceLabel = o.optString("sourceLabel", ""),
                targets = targets,
            )
        }
    }
}

object KeyRemaps {
    /** Linux input-event-codes.h 中的 `KEY_ESC` 扫描码：小米等平板外接键盘的 Esc 键即使报成 KEYCODE_BACK，scanCode 仍是 1 */
    const val LINUX_KEY_ESC = 1

    enum class TargetGroup { ESSENTIAL, MODIFIERS, COMBOS, NAVIGATION, FUNCTION }

    data class TargetOption(val targets: List<String>, val label: String, val group: TargetGroup)

    /** 一键启用的常用映射预设（面向 Android 14 / 平板磁吸与蓝牙键盘高频痛点） */
    val PRESETS: List<KeyRemapRule> = listOf(
        KeyRemapRule(keyCode = KeyEvent.KEYCODE_CAPS_LOCK, sourceLabel = "CapsLock", targets = listOf("Escape")),
        KeyRemapRule(keyCode = KeyEvent.KEYCODE_ALT_RIGHT, sourceLabel = "Right Alt", targets = listOf("MetaLeft")),
        KeyRemapRule(keyCode = KeyEvent.KEYCODE_CTRL_RIGHT, sourceLabel = "Right Ctrl", targets = listOf("MetaLeft")),
        KeyRemapRule(keyCode = KeyEvent.KEYCODE_GRAVE, sourceLabel = "` (~)", targets = listOf("Escape")),
        KeyRemapRule(keyCode = KeyEvent.KEYCODE_CAPS_LOCK, sourceLabel = "CapsLock", targets = listOf("MetaLeft")),
    )

    val TARGETS: List<TargetOption> = listOf(
        // 常用功能键
        TargetOption(listOf("Escape"), "Esc", TargetGroup.ESSENTIAL),
        TargetOption(listOf("MetaLeft"), "Win / ⌘", TargetGroup.ESSENTIAL),
        TargetOption(listOf("MetaRight"), "Right Win / ⌘", TargetGroup.ESSENTIAL),
        TargetOption(listOf("Tab"), "Tab", TargetGroup.ESSENTIAL),
        TargetOption(listOf("Backspace"), "Backspace", TargetGroup.ESSENTIAL),
        TargetOption(listOf("Delete"), "Delete", TargetGroup.ESSENTIAL),
        TargetOption(listOf("Backquote"), "` (~)", TargetGroup.ESSENTIAL),
        TargetOption(listOf("PrintScreen"), "PrintScreen", TargetGroup.ESSENTIAL),
        TargetOption(listOf("ContextMenu"), "Menu", TargetGroup.ESSENTIAL),
        TargetOption(listOf("CapsLock"), "CapsLock", TargetGroup.ESSENTIAL),
        // 修饰键
        TargetOption(listOf("ControlLeft"), "Left Ctrl", TargetGroup.MODIFIERS),
        TargetOption(listOf("ControlRight"), "Right Ctrl", TargetGroup.MODIFIERS),
        TargetOption(listOf("AltLeft"), "Left Alt", TargetGroup.MODIFIERS),
        TargetOption(listOf("AltRight"), "Right Alt", TargetGroup.MODIFIERS),
        TargetOption(listOf("ShiftLeft"), "Left Shift", TargetGroup.MODIFIERS),
        TargetOption(listOf("ShiftRight"), "Right Shift", TargetGroup.MODIFIERS),
        // 常用一键组合键
        TargetOption(listOf("MetaLeft", "KeyD"), "Win + D", TargetGroup.COMBOS),
        TargetOption(listOf("MetaLeft", "KeyE"), "Win + E", TargetGroup.COMBOS),
        TargetOption(listOf("MetaLeft", "Tab"), "Win + Tab", TargetGroup.COMBOS),
        TargetOption(listOf("AltLeft", "Tab"), "Alt + Tab", TargetGroup.COMBOS),
        TargetOption(listOf("MetaLeft", "ShiftLeft", "KeyS"), "Win + Shift + S", TargetGroup.COMBOS),
        TargetOption(listOf("MetaLeft", "KeyL"), "Win + L", TargetGroup.COMBOS),
        TargetOption(listOf("AltLeft", "F4"), "Alt + F4", TargetGroup.COMBOS),
        TargetOption(listOf("ControlLeft", "ShiftLeft", "Escape"), "Ctrl + Shift + Esc", TargetGroup.COMBOS),
        TargetOption(listOf("ControlLeft", "AltLeft", "Delete"), "Ctrl + Alt + Del", TargetGroup.COMBOS),
        TargetOption(listOf("MetaLeft", "Space"), "⌘ / Win + Space", TargetGroup.COMBOS),
        // 导航与编辑
        TargetOption(listOf("Home"), "Home", TargetGroup.NAVIGATION),
        TargetOption(listOf("End"), "End", TargetGroup.NAVIGATION),
        TargetOption(listOf("PageUp"), "PageUp", TargetGroup.NAVIGATION),
        TargetOption(listOf("PageDown"), "PageDown", TargetGroup.NAVIGATION),
        TargetOption(listOf("Insert"), "Insert", TargetGroup.NAVIGATION),
        TargetOption(listOf("ArrowUp"), "↑", TargetGroup.NAVIGATION),
        TargetOption(listOf("ArrowDown"), "↓", TargetGroup.NAVIGATION),
        TargetOption(listOf("ArrowLeft"), "←", TargetGroup.NAVIGATION),
        TargetOption(listOf("ArrowRight"), "→", TargetGroup.NAVIGATION),
        // F1-F12
        *(1..12).map { TargetOption(listOf("F$it"), "F$it", TargetGroup.FUNCTION) }.toTypedArray(),
    )

    /** 扫描码优先、keyCode 回退匹配规则 */
    fun findMatch(rules: List<KeyRemapRule>, scanCode: Int, keyCode: Int): KeyRemapRule? {
        if (rules.isEmpty()) return null
        if (scanCode > 0) {
            rules.firstOrNull { it.matchesScanCode(scanCode) }?.let { return it }
        }
        return rules.firstOrNull { it.matchesKeyCode(scanCode, keyCode) }
    }

    /** 新增或覆盖同源按键的映射规则 */
    fun upsert(rules: List<KeyRemapRule>, rule: KeyRemapRule): List<KeyRemapRule> =
        rules.filterNot { it.sameSource(rule) } + rule

    /** 切换预设：已启用完全相同的预设时移除，否则启用（覆盖同源旧规则） */
    fun togglePreset(rules: List<KeyRemapRule>, preset: KeyRemapRule): List<KeyRemapRule> {
        val active = rules.any { it.sameSource(preset) && it.targets == preset.targets }
        return if (active) rules.filterNot { it.sameSource(preset) && it.targets == preset.targets }
        else upsert(rules, preset)
    }

    fun isPresetActive(rules: List<KeyRemapRule>, preset: KeyRemapRule): Boolean =
        rules.any { it.sameSource(preset) && it.targets == preset.targets }

    fun describeSource(scanCode: Int, keyCode: Int): String {
        val name = when (keyCode) {
            KeyEvent.KEYCODE_BACK -> if (scanCode == LINUX_KEY_ESC) "Esc (Back)" else "Back"
            KeyEvent.KEYCODE_ESCAPE -> "Esc"
            KeyEvent.KEYCODE_CAPS_LOCK -> "CapsLock"
            KeyEvent.KEYCODE_CTRL_LEFT -> "Left Ctrl"
            KeyEvent.KEYCODE_CTRL_RIGHT -> "Right Ctrl"
            KeyEvent.KEYCODE_ALT_LEFT -> "Left Alt"
            KeyEvent.KEYCODE_ALT_RIGHT -> "Right Alt"
            KeyEvent.KEYCODE_SHIFT_LEFT -> "Left Shift"
            KeyEvent.KEYCODE_SHIFT_RIGHT -> "Right Shift"
            KeyEvent.KEYCODE_META_LEFT -> "Left Win / ⌘"
            KeyEvent.KEYCODE_META_RIGHT -> "Right Win / ⌘"
            KeyEvent.KEYCODE_GRAVE -> "` (~)"
            KeyEvent.KEYCODE_TAB -> "Tab"
            KeyEvent.KEYCODE_SPACE -> "Space"
            KeyEvent.KEYCODE_ENTER -> "Enter"
            KeyEvent.KEYCODE_DEL -> "Backspace"
            KeyEvent.KEYCODE_FORWARD_DEL -> "Delete"
            KeyEvent.KEYCODE_MENU -> "Menu"
            KeyEvent.KEYCODE_SEARCH -> "Search"
            KeyEvent.KEYCODE_LANGUAGE_SWITCH -> "Lang"
            KeyEvent.KEYCODE_SYSRQ -> "PrintScreen"
            KeyEvent.KEYCODE_UNKNOWN -> null
            else -> KeyMap.code(keyCode)?.let(::shortCode)
                ?: runCatching { KeyEvent.keyCodeToString(keyCode) }
                    .getOrNull()
                    ?.takeIf { it.startsWith("KEYCODE_") }
                    ?.removePrefix("KEYCODE_")
                    ?.replace('_', ' ')
        }
        return name ?: if (scanCode > 0) "SC #$scanCode" else "Key #$keyCode"
    }

    fun describeTargets(targets: List<String>): String = targets.joinToString(" + ", transform = ::shortCode)

    fun shortCode(code: String): String = when {
        code == "Escape" -> "Esc"
        code == "MetaLeft" -> "Win"
        code == "MetaRight" -> "Right Win"
        code == "ControlLeft" -> "Ctrl"
        code == "ControlRight" -> "Right Ctrl"
        code == "AltLeft" -> "Alt"
        code == "AltRight" -> "Right Alt"
        code == "ShiftLeft" -> "Shift"
        code == "ShiftRight" -> "Right Shift"
        code == "Backquote" -> "` (~)"
        code == "ContextMenu" -> "Menu"
        code == "ArrowUp" -> "↑"
        code == "ArrowDown" -> "↓"
        code == "ArrowLeft" -> "←"
        code == "ArrowRight" -> "→"
        code.startsWith("Key") && code.length == 4 -> code.substring(3)
        code.startsWith("Digit") && code.length == 6 -> code.substring(5)
        else -> code
    }
}

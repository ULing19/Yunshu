//! Windows 文本输入焦点探测：在控制端点击屏幕后，检测当前获得焦点的窗口/控件是否处于可编辑文本输入状态
//! （如输入框、富文本编辑器、地址栏、聊天框、VS Code、浏览器 `<input>`/`<textarea>`/`contenteditable`），
//! 用于通知手机/平板端自动弹出输入法软键盘。
//!
//! 双重探测策略：
//! 1. **Windows UI Automation (`IUIAutomation::GetFocusedElement`)**：跨 Win32 / WPF / UWP / Chromium / Electron / Office
//!    准确区分可编辑控件（`Edit`、`ComboBox` 非只读、`Document` 支持 `TextEditPattern` 或非只读 `ValuePattern`）与普通只读网页；
//! 2. **Win32 光标回退 (`GetGUIThreadInfo`)**：兼容未暴露 UIA 的自绘/老式 Win32 输入框（检测 `hwndCaret` + `GUI_CARETBLINKING`）。

use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationTextEditPattern, IUIAutomationValuePattern,
    UIA_ComboBoxControlTypeId, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
    UIA_TextEditPatternId, UIA_ValuePatternId,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GUI_CARETBLINKING, GUITHREADINFO, GetForegroundWindow, GetGUIThreadInfo,
    GetWindowThreadProcessId,
};
use windows::core::Interface;

/// 检测当前前景窗口焦点是否位于可编辑文本输入区域。
/// 应在阻塞线程池（`spawn_blocking`）中调用，避免阻塞 Tokio 异步线程。
pub fn is_text_input_focused() -> bool {
    // 锁屏界面有独立的解锁弹窗，不触发远端软键盘自动弹出
    if super::desktop::is_session_locked() {
        return false;
    }
    if let Some(editable) = detect_via_uia() {
        return editable;
    }
    detect_via_win32_caret()
}

/// 通过 UI Automation 检查当前焦点元素是否可编辑。
/// 返回 `Some(true/false)` 表示 UIA 明确判定结果；`None` 表示 UIA 不可用或无法确定，回退至 Win32 caret 检测。
fn detect_via_uia() -> Option<bool> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let uia: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let elem = uia.GetFocusedElement().ok()?;
        if !elem.CurrentIsEnabled().ok()?.as_bool() {
            return Some(false);
        }
        if !elem.CurrentIsKeyboardFocusable().ok()?.as_bool() {
            return Some(false);
        }
        let ctrl_type = elem.CurrentControlType().ok()?;
        let value_read_only = elem
            .GetCurrentPattern(UIA_ValuePatternId)
            .ok()
            .and_then(|unk| unk.cast::<IUIAutomationValuePattern>().ok())
            .and_then(|vp| vp.CurrentIsReadOnly().ok())
            .map(|b| b.as_bool());

        if ctrl_type == UIA_EditControlTypeId {
            // 普通输入框 / 密码框 / 浏览器 <input> / <textarea>：只要非只读即视为可输入
            return Some(value_read_only != Some(true));
        }

        if ctrl_type == UIA_ComboBoxControlTypeId {
            // 仅可编辑下拉框（例如资源管理器地址栏、运行对话框）触发，普通只读下拉菜单不触发
            return Some(value_read_only == Some(false));
        }

        if ctrl_type == UIA_DocumentControlTypeId {
            // 文档类控件（浏览器网页、PDF、Word、记事本、VS Code、contenteditable）：
            // 普通网页只读（无 TextEditPattern 且无非只读 ValuePattern），仅真正可编辑文档返回 true
            if value_read_only == Some(false) {
                return Some(true);
            }
            let has_text_edit = elem
                .GetCurrentPattern(UIA_TextEditPatternId)
                .ok()
                .and_then(|unk| unk.cast::<IUIAutomationTextEditPattern>().ok())
                .is_some();
            if has_text_edit && value_read_only != Some(true) {
                return Some(true);
            }
            return Some(false);
        }

        // 其他自定义控件（如部分 DirectUI / Qt / 终端）：交由 Win32 caret 二次判断
        None
    }
}

/// 回退检测：前景窗口所属 GUI 线程存在闪烁的 Win32 插入符（caret）。
fn detect_via_win32_caret() -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_invalid() {
            return false;
        }
        let tid = GetWindowThreadProcessId(fg, None);
        if tid == 0 {
            return false;
        }
        let mut info = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        if GetGUIThreadInfo(tid, &mut info).is_err() {
            return false;
        }
        !info.hwndCaret.is_invalid() && (info.flags.0 & GUI_CARETBLINKING.0) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_input_probe_runs_safely_without_panic() {
        // 无论当前测试环境前景窗口是什么，探测都不应崩溃或挂起
        let _ = is_text_input_focused();
    }
}

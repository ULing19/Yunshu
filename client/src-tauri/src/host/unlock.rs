//! Windows 锁屏远程自动解锁注入器（支持「登录选项」自动识别与切换 PIN / 密码）。
//!
//! 当 Windows 被控端以 SYSTEM 服务运行（见 `crate::winsvc`）且会话真正处于锁屏状态
//! （`desktop::is_session_locked()` 为 `true`，严格排除未锁屏的 UAC 弹窗）时，
//! 在独立 OS 线程上切到 `Winlogon` 安全桌面：
//! 1. 安全收起锁屏幕布（发送 `ControlLeft`，不产生可打印字符）；
//! 2. 通过 Windows UI Automation (`IUIAutomation`) 检查 `LogonUI.exe` 当前激活的输入框：
//!    - 若当前为人脸/指纹等无文本输入框界面，或激活的输入框与目标方式不匹配，
//!      自动展开「登录选项 / Sign-in options」并切换到对应的 PIN 或密码输入框并聚焦；
//!    - UIA 不可用时自动优雅退回直接注入，绝不影响解锁流程；
//! 3. 清空输入框、按节奏注入凭据，先观察 Windows Hello PIN 是否自动提交，必要时补按 Enter。
//!
//! 安全约束：
//! - 绝不记录 PIN/密码明文（连长度也不打印）；
//! - `UnlockSecret` 在函数返回后自动清零内存；
//! - 同一时刻最多只有一个解锁流程在运行（单飞锁）；
//! - 任一步检测到会话已解锁立即中止，绝不向已解锁桌面残留按键。

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use airhand_proto::session::{UnlockMethod, UnlockSecret};
use tracing::{debug, info, warn};
use windows::Win32::Foundation::RECT;
use windows::Win32::System::Com::{
    CLSCTX_ALL, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
    CoUninitialize,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern,
    IUIAutomationSelectionItemPattern, TreeScope_Descendants, UIA_ButtonControlTypeId,
    UIA_ControlTypePropertyId, UIA_EditControlTypeId, UIA_HyperlinkControlTypeId,
    UIA_InvokePatternId, UIA_ListItemControlTypeId, UIA_RadioButtonControlTypeId,
    UIA_SelectionItemPatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, KEYEVENTF_UNICODE,
    MOUSE_EVENT_FLAGS, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MOVE, MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT, SendInput, VIRTUAL_KEY, VK_CAPITAL,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};
use windows::Win32::System::Variant::VARIANT;
use windows::core::Interface;

use super::desktop;
use super::input::{INJECTED, keymap};
use super::power;

const MAX_SECRET_BYTES: usize = 256;
const CURTAIN_WAIT_MS: u64 = 450;
const UIA_STEP_WAIT_MS: u64 = 350;
const CHAR_PACE_MS: u64 = 20;
const AUTO_SUBMIT_POLL_STEPS: usize = 7; // 700 ms: 给 Windows Hello PIN 自动提交留足时间
const POST_ENTER_POLL_STEPS: usize = 15; // 1500 ms: 等待密码提交解锁完成
const POLL_STEP_MS: u64 = 100;
/// 防爆破/防 Windows 账户锁定冷却窗口（10 分钟）与窗口内允许的连续失败上限（达到 2 次即熔断，避免触发 Windows Hello 锁号）
const FAILURE_WINDOW: Duration = Duration::from_secs(10 * 60);
const MAX_CONSECUTIVE_FAILURES: usize = 2;

static UNLOCKING: AtomicBool = AtomicBool::new(false);
static UNLOCK_BREAKER: LazyLock<Mutex<UnlockBreaker>> =
    LazyLock::new(|| Mutex::new(UnlockBreaker::default()));

/// 锁屏自动解锁结果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UnlockOutcome {
    /// 已成功解锁（同时清空失败计数）
    Unlocked,
    /// 本次未成功解锁，但尚未触发冷却熔断（或未实际尝试注入，如会话未锁屏/并发中）
    Failed,
    /// 短时间内连续失败达到上限，已暂停自动解锁以防触发 Windows 账户锁定，需人工介入或等待冷却
    RateLimited { retry_after_secs: u64 },
}

#[derive(Default)]
pub(crate) struct UnlockBreaker {
    failures: VecDeque<Instant>,
}

impl UnlockBreaker {
    fn prune(&mut self, now: Instant) {
        while let Some(&front) = self.failures.front() {
            if now.saturating_duration_since(front) >= FAILURE_WINDOW {
                self.failures.pop_front();
            } else {
                break;
            }
        }
    }

    fn retry_after(&self, now: Instant) -> Duration {
        let Some(&oldest) = self.failures.front() else {
            return Duration::ZERO;
        };
        let elapsed = now.saturating_duration_since(oldest);
        FAILURE_WINDOW.saturating_sub(elapsed).max(Duration::from_secs(1))
    }

    /// 检查当前是否处于冷却熔断期；返回 `Err(剩余冷却时长)` 表示必须拒绝本次自动解锁。
    pub(crate) fn check(&mut self, now: Instant) -> Result<(), Duration> {
        self.prune(now);
        if self.failures.len() >= MAX_CONSECUTIVE_FAILURES {
            Err(self.retry_after(now))
        } else {
            Ok(())
        }
    }

    /// 记录一次实际注入后仍未解锁的失败；若刚达到熔断阈值则返回剩余冷却时长。
    pub(crate) fn record_failure(&mut self, now: Instant) -> Option<Duration> {
        self.prune(now);
        self.failures.push_back(now);
        if self.failures.len() >= MAX_CONSECUTIVE_FAILURES {
            Some(self.retry_after(now))
        } else {
            None
        }
    }

    /// 成功解锁（包括人工解锁）后清空连续失败计数。
    pub(crate) fn record_success(&mut self) {
        self.failures.clear();
    }
}

/// 当检测到会话已解锁（自动解锁成功或本机人工解锁）时重置防锁定失败计数。
pub(crate) fn reset_failures() {
    UNLOCK_BREAKER
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .record_success();
}

struct UnlockGuard;

impl UnlockGuard {
    fn acquire() -> Option<Self> {
        UNLOCKING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for UnlockGuard {
    fn drop(&mut self) {
        UNLOCKING.store(false, Ordering::Release);
    }
}

struct ComGuard(bool);

impl ComGuard {
    fn init() -> Self {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self(hr.is_ok())
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CredKind {
    Pin,
    Password,
}

impl CredKind {
    fn other(self) -> Self {
        match self {
            Self::Pin => Self::Password,
            Self::Password => Self::Pin,
        }
    }
}

/// 根据用户选择的解锁方式（或自动启发式）推断优先使用的凭据类型。
/// - 指定 `Pin` / `Password` 时严格遵循用户选择；
/// - `Auto` 模式：4–12 位纯 ASCII 数字优先尝试 PIN，其余（含字母/符号或更长）优先尝试登录密码。
pub(crate) fn infer_preferred_kind(secret: &str, method: UnlockMethod) -> CredKind {
    match method {
        UnlockMethod::Pin => CredKind::Pin,
        UnlockMethod::Password => CredKind::Password,
        _ => {
            if (4..=12).contains(&secret.len()) && secret.bytes().all(|b| b.is_ascii_digit()) {
                CredKind::Pin
            } else {
                CredKind::Password
            }
        }
    }
}

/// 判断文本中是否包含独立单词 `pin`（避免匹配到 `spinning` 等无关英文词）。
fn contains_pin_word(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        if &bytes[i..i + 3] == b"pin" {
            let before_ok = i == 0 || !bytes[i - 1].is_ascii_alphabetic();
            let after_ok = i + 3 == bytes.len() || !bytes[i + 3].is_ascii_alphabetic();
            if before_ok && after_ok {
                return true;
            }
        }
        i += 1;
    }
    false
}

/// 将 `LogonUI.exe` 中输入框或凭据磁贴的可见名称分类为 PIN 或登录密码。
/// 明确排除「忘记密码/PIN」「图片密码」「指纹/人脸/安全密钥」「登录选项」等非目标项。
pub(crate) fn classify_label(text: &str) -> Option<CredKind> {
    let lower = text.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    const EXCLUDE: &[&str] = &[
        "忘记",
        "忘記",
        "forgot",
        "reset",
        "重置",
        "图片",
        "圖片",
        "picture",
        "ピクチャ",
        "사진",
        "指纹",
        "指紋",
        "fingerprint",
        "人脸",
        "人臉",
        "面部",
        "face",
        "安全密钥",
        "安全金鑰",
        "security key",
        "fido",
        "智能卡",
        "smart card",
        "登录选项",
        "登入選項",
        "sign-in options",
        "signin options",
        "sign in options",
    ];
    if EXCLUDE.iter().any(|kw| lower.contains(kw)) {
        return None;
    }
    if contains_pin_word(&lower) {
        return Some(CredKind::Pin);
    }
    const PASSWORD_KWS: &[&str] = &[
        "密码",
        "密碼",
        "password",
        "パスワード",
        "암호",
        "kennwort",
        "mot de passe",
        "contraseña",
        "пароль",
    ];
    if PASSWORD_KWS.iter().any(|kw| lower.contains(kw)) {
        return Some(CredKind::Password);
    }
    None
}

/// 判断按钮/链接是否为 Windows 锁屏上的「登录选项 / Sign-in options」。
pub(crate) fn is_signin_options_label(text: &str) -> bool {
    let lower = text.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    const OPTIONS_KWS: &[&str] = &[
        "登录选项",
        "登入選項",
        "sign-in options",
        "signin options",
        "sign in options",
        "サインイン オプション",
        "로그인 옵션",
        "anmeldeoptionen",
        "options de connexion",
        "opciones de inicio de sesión",
        "параметры входа",
    ];
    OPTIONS_KWS.iter().any(|kw| lower.contains(kw))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum KeyAction {
    /// 物理键扫描码（数字与字母），`shift` 表示是否需要同时按住左 Shift
    Scan { code: &'static str, shift: bool },
    /// 符号、空格或非 ASCII 字符，通过 `KEYEVENTF_UNICODE` 注入，与键盘布局无关
    Unicode(char),
}

/// 将单个字符映射为注入动作：
/// - 数字 `0-9`：固定用物理扫描码 `Digit0`..`Digit9`（Windows Hello 数字 PIN 兼容且不受 Caps Lock 影响）；
/// - ASCII 字母：用物理扫描码 `KeyA`..`KeyZ`，结合 `caps_lock` 状态决定是否按 Shift，确保大小写绝对准确；
/// - 其余字符（符号、空格、非 ASCII）：走 `KEYEVENTF_UNICODE`，不受区域键盘布局差异影响。
pub(crate) fn char_to_key_action(c: char, caps_lock: bool) -> KeyAction {
    let digit = match c {
        '0' => Some("Digit0"),
        '1' => Some("Digit1"),
        '2' => Some("Digit2"),
        '3' => Some("Digit3"),
        '4' => Some("Digit4"),
        '5' => Some("Digit5"),
        '6' => Some("Digit6"),
        '7' => Some("Digit7"),
        '8' => Some("Digit8"),
        '9' => Some("Digit9"),
        _ => None,
    };
    if let Some(code) = digit {
        return KeyAction::Scan { code, shift: false };
    }
    let letter = match c.to_ascii_lowercase() {
        'a' => Some("KeyA"),
        'b' => Some("KeyB"),
        'c' => Some("KeyC"),
        'd' => Some("KeyD"),
        'e' => Some("KeyE"),
        'f' => Some("KeyF"),
        'g' => Some("KeyG"),
        'h' => Some("KeyH"),
        'i' => Some("KeyI"),
        'j' => Some("KeyJ"),
        'k' => Some("KeyK"),
        'l' => Some("KeyL"),
        'm' => Some("KeyM"),
        'n' => Some("KeyN"),
        'o' => Some("KeyO"),
        'p' => Some("KeyP"),
        'q' => Some("KeyQ"),
        'r' => Some("KeyR"),
        's' => Some("KeyS"),
        't' => Some("KeyT"),
        'u' => Some("KeyU"),
        'v' => Some("KeyV"),
        'w' => Some("KeyW"),
        'x' => Some("KeyX"),
        'y' => Some("KeyY"),
        'z' => Some("KeyZ"),
        _ => None,
    };
    if let Some(code) = letter {
        let shift = c.is_ascii_uppercase() ^ caps_lock;
        return KeyAction::Scan { code, shift };
    }
    KeyAction::Unicode(c)
}

fn mouse_input(flags: MOUSE_EVENT_FLAGS, dx: i32, dy: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: INJECTED,
            },
        },
    }
}

fn keybd(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: INJECTED,
            },
        },
    }
}

fn key_input(code: &str, down: bool) -> Option<INPUT> {
    let k = keymap::lookup(code)?;
    let up = if down {
        KEYBD_EVENT_FLAGS(0)
    } else {
        KEYEVENTF_KEYUP
    };
    Some(match k {
        keymap::Key::Scan(sc, ext) => {
            let ext = if ext {
                KEYEVENTF_EXTENDEDKEY
            } else {
                KEYBD_EVENT_FLAGS(0)
            };
            keybd(0, sc, KEYEVENTF_SCANCODE | ext | up)
        }
        keymap::Key::Vk(vk) => keybd(vk, 0, up),
    })
}

fn send_inputs(batch: &[INPUT]) -> bool {
    if batch.is_empty() {
        return true;
    }
    let sent = crate::host::dpi_aware(|| unsafe {
        SendInput(batch, std::mem::size_of::<INPUT>() as i32)
    });
    if sent > 0 {
        return true;
    }
    // 可能刚从锁屏幕布切换了输入桌面，重新挂载后重试一次
    if desktop::follow() {
        let retry = crate::host::dpi_aware(|| unsafe {
            SendInput(batch, std::mem::size_of::<INPUT>() as i32)
        });
        return retry > 0;
    }
    false
}

/// 在物理像素坐标 `(px, py)` 处执行一次左键单击（作为 UIA `Invoke` / `Select` 之外的兜底点击）。
fn click_screen_point(px: i32, py: i32) -> bool {
    let (vx, vy, vw, vh) = crate::host::dpi_aware(|| unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2),
            GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2),
        )
    });
    let nx = (((px - vx) as f64) * 65535.0 / (vw - 1) as f64)
        .round()
        .clamp(0.0, 65535.0) as i32;
    let ny = (((py - vy) as f64) * 65535.0 / (vh - 1) as f64)
        .round()
        .clamp(0.0, 65535.0) as i32;
    let abs = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    send_inputs(&[
        mouse_input(abs, nx, ny),
        mouse_input(MOUSEEVENTF_LEFTDOWN, 0, 0),
        mouse_input(MOUSEEVENTF_LEFTUP, 0, 0),
    ])
}

fn tap_key(code: &str) -> bool {
    let (Some(d), Some(u)) = (key_input(code, true), key_input(code, false)) else {
        return false;
    };
    send_inputs(&[d, u])
}

fn send_chord(modifier: &str, code: &str) -> bool {
    let (Some(md), Some(kd), Some(ku), Some(mu)) = (
        key_input(modifier, true),
        key_input(code, true),
        key_input(code, false),
        key_input(modifier, false),
    ) else {
        return false;
    };
    send_inputs(&[md, kd, ku, mu])
}

fn send_unicode_char(c: char) -> bool {
    let mut buf = [0u16; 2];
    let units = c.encode_utf16(&mut buf);
    let mut batch = Vec::with_capacity(units.len() * 2);
    for &u in units.iter() {
        batch.push(keybd(0, u, KEYEVENTF_UNICODE));
        batch.push(keybd(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
    }
    send_inputs(&batch)
}

fn caps_lock_on() -> bool {
    unsafe { (GetKeyState(i32::from(VK_CAPITAL.0)) & 1) != 0 }
}

/// 等待 `ms` 毫秒，期间每 `POLL_STEP_MS` 检查一次是否已解锁；若已解锁立即返回 `true`。
fn sleep_checking_unlocked(ms: u64) -> bool {
    let steps = (ms / POLL_STEP_MS) as usize;
    for _ in 0..steps {
        thread::sleep(Duration::from_millis(POLL_STEP_MS));
        if !desktop::is_session_locked() {
            return true;
        }
    }
    let rem = ms % POLL_STEP_MS;
    if rem > 0 {
        thread::sleep(Duration::from_millis(rem));
        if !desktop::is_session_locked() {
            return true;
        }
    }
    !desktop::is_session_locked()
}

/// 等待 `steps * POLL_STEP_MS`，期间每步检查一次是否已解锁；若已解锁立即返回 `true`。
fn wait_until_unlocked(steps: usize) -> bool {
    for _ in 0..steps {
        thread::sleep(Duration::from_millis(POLL_STEP_MS));
        if !desktop::is_session_locked() {
            return true;
        }
    }
    !desktop::is_session_locked()
}

// ───────────────────────────── LogonUI UI Automation ─────────────────────────────

fn element_visible(el: &IUIAutomationElement) -> bool {
    unsafe {
        let enabled = el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(true);
        let offscreen = el
            .CurrentIsOffscreen()
            .map(|b| b.as_bool())
            .unwrap_or(false);
        if !enabled || offscreen {
            return false;
        }
        el.CurrentBoundingRectangle()
            .map(|r| r.right > r.left && r.bottom > r.top)
            .unwrap_or(true)
    }
}

fn element_labels(el: &IUIAutomationElement) -> (String, String) {
    unsafe {
        let name = el
            .CurrentName()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let help = el
            .CurrentHelpText()
            .map(|s| s.to_string())
            .unwrap_or_default();
        (name, help)
    }
}

fn element_rect(el: &IUIAutomationElement) -> Option<RECT> {
    unsafe {
        let r = el.CurrentBoundingRectangle().ok()?;
        (r.right > r.left && r.bottom > r.top).then_some(r)
    }
}

fn find_by_control_types(
    uia: &IUIAutomation,
    root: &IUIAutomationElement,
    types: &[i32],
) -> Vec<IUIAutomationElement> {
    let mut cond = None;
    for &ct in types {
        let Ok(c) =
            (unsafe { uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(ct)) })
        else {
            continue;
        };
        cond = match cond {
            None => Some(c),
            Some(prev) => unsafe { uia.CreateOrCondition(&prev, &c) }.ok().or(Some(prev)),
        };
    }
    let Some(cond) = cond else {
        return Vec::new();
    };
    let Ok(arr) = (unsafe { root.FindAll(TreeScope_Descendants, &cond) }) else {
        return Vec::new();
    };
    let len = unsafe { arr.Length() }.unwrap_or(0);
    let mut out = Vec::with_capacity(len.max(0) as usize);
    for i in 0..len {
        if let Ok(el) = unsafe { arr.GetElement(i) } {
            out.push(el);
        }
    }
    out
}

/// 查找 `LogonUI` 中当前可见的密码/PIN 输入框（优先 `IsPassword == true`）。
fn find_active_edit(
    uia: &IUIAutomation,
    root: &IUIAutomationElement,
) -> Option<(IUIAutomationElement, Option<CredKind>)> {
    let edits = find_by_control_types(uia, root, &[UIA_EditControlTypeId.0]);
    let mut fallback: Option<(IUIAutomationElement, Option<CredKind>)> = None;
    for el in edits {
        if !element_visible(&el) {
            continue;
        }
        let is_pwd = unsafe { el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false) };
        let (name, help) = element_labels(&el);
        let kind = classify_label(&name).or_else(|| classify_label(&help));
        if is_pwd || kind.is_some() {
            return Some((el, kind));
        }
        if fallback.is_none() {
            fallback = Some((el, None));
        }
    }
    fallback
}

/// 查找「登录选项 / Sign-in options」按钮或链接。
fn find_signin_options(
    uia: &IUIAutomation,
    root: &IUIAutomationElement,
) -> Option<IUIAutomationElement> {
    let candidates = find_by_control_types(
        uia,
        root,
        &[
            UIA_ButtonControlTypeId.0,
            UIA_HyperlinkControlTypeId.0,
            UIA_ListItemControlTypeId.0,
        ],
    );
    for el in candidates {
        if !element_visible(&el) {
            continue;
        }
        let (name, help) = element_labels(&el);
        if is_signin_options_label(&name) || is_signin_options_label(&help) {
            return Some(el);
        }
    }
    None
}

/// 查找已展开的凭据磁贴（PIN 或密码），跳过 `Edit` 输入框本身。
fn find_credential_tile(
    uia: &IUIAutomation,
    root: &IUIAutomationElement,
    wanted: CredKind,
) -> Option<IUIAutomationElement> {
    let candidates = find_by_control_types(
        uia,
        root,
        &[
            UIA_ListItemControlTypeId.0,
            UIA_ButtonControlTypeId.0,
            UIA_RadioButtonControlTypeId.0,
            UIA_HyperlinkControlTypeId.0,
        ],
    );
    for el in candidates {
        if !element_visible(&el) {
            continue;
        }
        let (name, help) = element_labels(&el);
        let kind = classify_label(&name).or_else(|| classify_label(&help));
        if kind == Some(wanted) {
            return Some(el);
        }
    }
    None
}

/// 激活一个 UIA 按钮/磁贴：优先原生 `SelectionItem::Select` / `Invoke::Invoke`，不可用时点击中心坐标。
fn activate_element(el: &IUIAutomationElement) -> bool {
    unsafe {
        if let Ok(unk) = el.GetCurrentPattern(UIA_SelectionItemPatternId)
            && let Ok(sel) = unk.cast::<IUIAutomationSelectionItemPattern>()
            && sel.Select().is_ok()
        {
            return true;
        }
        if let Ok(unk) = el.GetCurrentPattern(UIA_InvokePatternId)
            && let Ok(inv) = unk.cast::<IUIAutomationInvokePattern>()
            && inv.Invoke().is_ok()
        {
            return true;
        }
    }
    if let Some(r) = element_rect(el) {
        return click_screen_point((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    }
    false
}

/// 聚焦输入框：先调 UIA `SetFocus`，若仍未拿到键盘焦点则点击其中心。
fn focus_edit(el: &IUIAutomationElement) {
    let _ = unsafe { el.SetFocus() };
    let focused = unsafe {
        el.CurrentHasKeyboardFocus()
            .map(|b| b.as_bool())
            .unwrap_or(false)
    };
    if !focused
        && let Some(r) = element_rect(el)
    {
        let _ = click_screen_point((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        thread::sleep(Duration::from_millis(60));
    }
}

/// 使用 UI Automation 检查 `LogonUI` 当前登录方式，必要时自动点击「登录选项」切到 PIN 或密码并聚焦输入框。
/// 若在等待过程中会话已解锁则返回 `true`（调用方可立即结束）。
fn ensure_logon_credential_field(secret: &str, method: UnlockMethod) -> bool {
    let _com = ComGuard::init();
    let uia: IUIAutomation = match unsafe {
        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_ALL))
    } {
        Ok(u) => u,
        Err(e) => {
            debug!("UIA unavailable on Winlogon desktop, falling back to direct typing: {e}");
            return false;
        }
    };
    let Ok(root) = (unsafe { uia.GetRootElement() }) else {
        return false;
    };

    let wanted = infer_preferred_kind(secret, method);
    let active = find_active_edit(&uia, &root);
    let active_kind = active.as_ref().and_then(|(_, k)| *k);
    debug!(?method, ?wanted, has_edit = active.is_some(), ?active_kind, "inspected LogonUI credential state");

    // 1. 当前已经处于目标输入框：直接确保聚焦即可
    if let Some((ref edit, Some(kind))) = active
        && kind == wanted
    {
        focus_edit(edit);
        return false;
    }

    // 2. 需要切换（当前为人脸/指纹无输入框，或处于另一种凭据输入框）：
    // 先看目标磁贴是否已经展开在屏幕上，避免重复点击「登录选项」把它收起
    let mut tile = find_credential_tile(&uia, &root, wanted);
    if tile.is_none()
        && let Some(opts) = find_signin_options(&uia, &root)
    {
        info!(?wanted, "opening Windows Sign-in options to select credential provider");
        if activate_element(&opts) {
            if sleep_checking_unlocked(UIA_STEP_WAIT_MS) {
                return true;
            }
            tile = find_credential_tile(&uia, &root, wanted);
        }
    }

    // Auto 模式下，若当前完全没有输入框（如人脸/指纹）且目标磁贴不存在，则回退到另一种文本凭据（PIN <-> 密码）
    if tile.is_none() && active.is_none() && method == UnlockMethod::Auto {
        tile = find_credential_tile(&uia, &root, wanted.other());
    }

    if let Some(target_tile) = tile {
        info!(?wanted, "switching Windows lock-screen credential provider");
        if activate_element(&target_tile) && sleep_checking_unlocked(UIA_STEP_WAIT_MS) {
            return true;
        }
    }

    // 3. 重新定位当前激活的输入框并确保它持有键盘焦点
    if let Some((edit, _)) = find_active_edit(&uia, &root) {
        focus_edit(&edit);
    }
    false
}

/// 在独立 OS 线程上执行 Windows 锁屏解锁序列（带防账户锁定熔断器）。
pub(crate) fn run_windows_unlock(
    secret: UnlockSecret,
    submit: bool,
    method: UnlockMethod,
) -> UnlockOutcome {
    let raw = secret.0.as_str();
    if raw.is_empty() || raw.len() > MAX_SECRET_BYTES {
        return UnlockOutcome::Failed;
    }
    if !desktop::is_session_locked() {
        info!("skipping unlock: Windows session is not locked");
        reset_failures();
        return UnlockOutcome::Failed;
    }
    // 10 分钟内连续失败达到上限时直接熔断，防止继续向 Winlogon 注入错密把 Windows 账户打锁
    if let Err(wait) = UNLOCK_BREAKER
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .check(Instant::now())
    {
        let retry_after_secs = wait.as_secs().max(1);
        warn!(
            retry_after_secs,
            "skipping auto-unlock: anti-lockout cooldown active, manual unlock required"
        );
        return UnlockOutcome::RateLimited { retry_after_secs };
    }
    let Some(_guard) = UnlockGuard::acquire() else {
        info!("skipping unlock: another unlock attempt is already in progress");
        return UnlockOutcome::Failed;
    };

    power::wake_display();

    if !desktop::follow() {
        warn!(
            "unlock aborted: cannot attach to Winlogon desktop (is Airhand running as SYSTEM service?)"
        );
        return UnlockOutcome::Failed;
    }

    let unlocked = perform_unlock_sequence(raw, submit, method);
    if unlocked {
        reset_failures();
        return UnlockOutcome::Unlocked;
    }

    let tripped = UNLOCK_BREAKER
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .record_failure(Instant::now());
    if let Some(wait) = tripped {
        let retry_after_secs = wait.as_secs().max(1);
        warn!(
            retry_after_secs,
            "consecutive Windows unlock failures reached limit; pausing auto-unlock to prevent account lockout"
        );
        UnlockOutcome::RateLimited { retry_after_secs }
    } else {
        UnlockOutcome::Failed
    }
}

fn perform_unlock_sequence(raw: &str, submit: bool, method: UnlockMethod) -> bool {
    // 1. 用左 Ctrl 收起锁屏幕布（不产生空格或可打印字符，即使输入框已聚焦也不会误输入）
    if !tap_key("ControlLeft") {
        warn!("unlock aborted: failed to dismiss lock curtain via SendInput");
        return false;
    }
    if sleep_checking_unlocked(CURTAIN_WAIT_MS) {
        return true;
    }

    // 2. 通过 UI Automation 自动识别并切换到 PIN / 密码输入框（处理人脸/指纹或上次选错登录选项的情况）
    let _ = desktop::follow();
    if ensure_logon_credential_field(raw, method) {
        return true;
    }

    // 3. 清空输入框中可能残留的字符（Ctrl+A -> Backspace）
    let _ = desktop::follow();
    let _ = send_chord("ControlLeft", "KeyA");
    thread::sleep(Duration::from_millis(30));
    let _ = tap_key("Backspace");
    thread::sleep(Duration::from_millis(60));

    // 4. 逐字符注入 PIN / 密码
    let caps = caps_lock_on();
    for ch in raw.chars() {
        if !desktop::is_session_locked() {
            return true;
        }
        let ok = match char_to_key_action(ch, caps) {
            KeyAction::Scan { code, shift: false } => tap_key(code),
            KeyAction::Scan { code, shift: true } => send_chord("ShiftLeft", code),
            KeyAction::Unicode(c) => send_unicode_char(c),
        };
        if !ok {
            warn!("unlock aborted: SendInput returned 0 while typing credential");
            return false;
        }
        thread::sleep(Duration::from_millis(CHAR_PACE_MS));
    }

    // 5. 先观察 Windows Hello PIN 是否已自动提交并解锁；若已解锁绝不再补按 Enter
    if wait_until_unlocked(AUTO_SUBMIT_POLL_STEPS) {
        return true;
    }

    // 6. 登录密码或未自动提交的 PIN：按用户开关决定是否补按一次 Enter
    if submit && desktop::is_session_locked() {
        let _ = desktop::follow();
        let _ = tap_key("Enter");
        return wait_until_unlocked(POST_ENTER_POLL_STEPS);
    }

    !desktop::is_session_locked()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_digits_letters_and_symbols() {
        assert_eq!(
            char_to_key_action('0', false),
            KeyAction::Scan {
                code: "Digit0",
                shift: false
            }
        );
        assert_eq!(
            char_to_key_action('7', true),
            KeyAction::Scan {
                code: "Digit7",
                shift: false
            }
        );
        assert_eq!(
            char_to_key_action('a', false),
            KeyAction::Scan {
                code: "KeyA",
                shift: false
            }
        );
        assert_eq!(
            char_to_key_action('A', false),
            KeyAction::Scan {
                code: "KeyA",
                shift: true
            }
        );
        // Caps Lock 开启时翻转 Shift，保证大小写准确
        assert_eq!(
            char_to_key_action('a', true),
            KeyAction::Scan {
                code: "KeyA",
                shift: true
            }
        );
        assert_eq!(
            char_to_key_action('A', true),
            KeyAction::Scan {
                code: "KeyA",
                shift: false
            }
        );
        // 符号与非 ASCII 走 Unicode，不受键盘布局影响
        assert_eq!(char_to_key_action('@', false), KeyAction::Unicode('@'));
        assert_eq!(char_to_key_action(' ', false), KeyAction::Unicode(' '));
        assert_eq!(char_to_key_action('中', false), KeyAction::Unicode('中'));
    }

    #[test]
    fn infers_and_classifies_logon_options() {
        assert_eq!(
            infer_preferred_kind("123456", UnlockMethod::Auto),
            CredKind::Pin
        );
        assert_eq!(
            infer_preferred_kind("Pass@123", UnlockMethod::Auto),
            CredKind::Password
        );
        // 显式指定优先于启发式（例如字母数字 PIN 或纯数字登录密码）
        assert_eq!(
            infer_preferred_kind("Abc123", UnlockMethod::Pin),
            CredKind::Pin
        );
        assert_eq!(
            infer_preferred_kind("123456", UnlockMethod::Password),
            CredKind::Password
        );

        assert_eq!(classify_label("PIN"), Some(CredKind::Pin));
        assert_eq!(classify_label("Windows Hello PIN"), Some(CredKind::Pin));
        assert_eq!(classify_label("输入 PIN"), Some(CredKind::Pin));
        assert_eq!(classify_label("密码"), Some(CredKind::Password));
        assert_eq!(classify_label("Password"), Some(CredKind::Password));
        assert_eq!(classify_label("登入密碼"), Some(CredKind::Password));

        // 绝不误选忘记链接、图片密码、生物识别或「登录选项」自身
        assert_eq!(classify_label("我忘记了我的 PIN"), None);
        assert_eq!(classify_label("I forgot my PIN"), None);
        assert_eq!(classify_label("图片密码"), None);
        assert_eq!(classify_label("Picture password"), None);
        assert_eq!(classify_label("Windows Hello 指纹"), None);
        assert_eq!(classify_label("登录选项"), None);
        assert_eq!(classify_label("spinning"), None);

        assert!(is_signin_options_label("登录选项"));
        assert!(is_signin_options_label("Sign-in options"));
        assert!(!is_signin_options_label("PIN"));
    }

    #[test]
    fn rejects_empty_secret_without_touching_input() {
        assert_eq!(
            run_windows_unlock(UnlockSecret(String::new()), true, UnlockMethod::Auto),
            UnlockOutcome::Failed
        );
    }

    #[test]
    fn breaker_trips_after_two_failures_in_window_and_resets_on_success_or_expiry() {
        let mut b = UnlockBreaker::default();
        let t0 = Instant::now();
        assert!(b.check(t0).is_ok());
        // 第 1 次失败尚未熔断
        assert!(b.record_failure(t0).is_none());
        assert!(b.check(t0 + Duration::from_secs(10)).is_ok());
        // 10 分钟内第 2 次连续失败立即触发熔断（距第 1 次失败已过 30s，剩余约 570s）
        let wait = b
            .record_failure(t0 + Duration::from_secs(30))
            .expect("should trip breaker on 2nd failure");
        assert_eq!(wait.as_secs(), 570);
        assert!(b.check(t0 + Duration::from_secs(60)).is_err());
        // 超过 10 分钟窗口后自动恢复
        assert!(b.check(t0 + FAILURE_WINDOW + Duration::from_secs(1)).is_ok());
        // 成功解锁（或人工介入解锁）立刻清空失败计数
        assert!(b.record_failure(t0 + FAILURE_WINDOW + Duration::from_secs(2)).is_some());
        b.record_success();
        assert!(b.check(t0 + FAILURE_WINDOW + Duration::from_secs(3)).is_ok());
    }
}

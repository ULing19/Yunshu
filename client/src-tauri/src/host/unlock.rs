//! Windows 锁屏远程自动解锁注入器。
//!
//! 当 Windows 被控端以 SYSTEM 服务运行（见 `crate::winsvc`）且会话真正处于锁屏状态
//! （`desktop::is_session_locked()` 为 `true`，严格排除未锁屏的 UAC 弹窗）时，
//! 在独立 OS 线程上切到 `Winlogon` 安全桌面，安全收起锁屏幕布、清空已有输入、
//! 按节奏注入控制端发来的 PIN 或登录密码，并在必要时按 Enter 提交。
//!
//! 安全约束：
//! - 绝不记录 PIN/密码明文（连长度也不打印）；
//! - `UnlockSecret` 在函数返回后自动清零内存；
//! - 同一时刻最多只有一个解锁流程在运行（单飞锁）；
//! - 任一步检测到会话已解锁立即中止，绝不向已解锁桌面残留按键。

use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use airhand_proto::session::UnlockSecret;
use tracing::{info, warn};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, KEYEVENTF_UNICODE, SendInput,
    VIRTUAL_KEY, VK_CAPITAL,
};

use super::desktop;
use super::input::{INJECTED, keymap};
use super::power;

const MAX_SECRET_BYTES: usize = 256;
const CURTAIN_WAIT_MS: u64 = 450;
const CHAR_PACE_MS: u64 = 20;
const AUTO_SUBMIT_POLL_STEPS: usize = 7; // 700 ms: 给 Windows Hello PIN 自动提交留足时间
const POST_ENTER_POLL_STEPS: usize = 15; // 1500 ms: 等待密码提交解锁完成
const POLL_STEP_MS: u64 = 100;

static UNLOCKING: AtomicBool = AtomicBool::new(false);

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
    let sent = unsafe { SendInput(batch, std::mem::size_of::<INPUT>() as i32) };
    if sent > 0 {
        return true;
    }
    // 可能刚从锁屏幕布切换了输入桌面，重新挂载后重试一次
    if desktop::follow() {
        let retry = unsafe { SendInput(batch, std::mem::size_of::<INPUT>() as i32) };
        return retry > 0;
    }
    false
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

/// 等待 `total_ms`，期间每 `POLL_STEP_MS` 检查一次是否已解锁；若已解锁立即返回 `true`。
fn wait_until_unlocked(steps: usize) -> bool {
    for _ in 0..steps {
        thread::sleep(Duration::from_millis(POLL_STEP_MS));
        if !desktop::is_session_locked() {
            return true;
        }
    }
    !desktop::is_session_locked()
}

/// 在独立 OS 线程上执行 Windows 锁屏解锁序列。返回最终是否已解锁。
pub(crate) fn run_windows_unlock(secret: UnlockSecret, submit: bool) -> bool {
    let raw = secret.0.as_str();
    if raw.is_empty() || raw.len() > MAX_SECRET_BYTES {
        return false;
    }
    if !desktop::is_session_locked() {
        info!("skipping unlock: Windows session is not locked");
        return false;
    }
    let Some(_guard) = UnlockGuard::acquire() else {
        info!("skipping unlock: another unlock attempt is already in progress");
        return false;
    };

    power::wake_display();

    if !desktop::follow() {
        warn!("unlock aborted: cannot attach to Winlogon desktop (is Airhand running as SYSTEM service?)");
        return false;
    }

    // 1. 用左 Ctrl 收起锁屏幕布（不产生空格或可打印字符，即使输入框已聚焦也不会误输入）
    if !tap_key("ControlLeft") {
        warn!("unlock aborted: failed to dismiss lock curtain via SendInput");
        return false;
    }
    let curtain_steps = (CURTAIN_WAIT_MS / POLL_STEP_MS).max(1) as usize;
    for _ in 0..curtain_steps {
        thread::sleep(Duration::from_millis(POLL_STEP_MS));
        if !desktop::is_session_locked() {
            return true;
        }
    }
    let rem = CURTAIN_WAIT_MS % POLL_STEP_MS;
    if rem > 0 {
        thread::sleep(Duration::from_millis(rem));
        if !desktop::is_session_locked() {
            return true;
        }
    }

    // 2. 清空输入框中可能残留的字符（Ctrl+A -> Backspace）
    let _ = desktop::follow();
    let _ = send_chord("ControlLeft", "KeyA");
    thread::sleep(Duration::from_millis(30));
    let _ = tap_key("Backspace");
    thread::sleep(Duration::from_millis(60));

    // 3. 逐字符注入 PIN / 密码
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

    // 4. 先观察 Windows Hello PIN 是否已自动提交并解锁；若已解锁绝不再补按 Enter
    if wait_until_unlocked(AUTO_SUBMIT_POLL_STEPS) {
        return true;
    }

    // 5. 登录密码或未自动提交的 PIN：按用户开关决定是否补按一次 Enter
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
    fn rejects_empty_secret_without_touching_input() {
        assert!(!run_windows_unlock(UnlockSecret(String::new()), true));
    }
}

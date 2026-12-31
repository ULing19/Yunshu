//! 弹出窗口：控制台把对方的一个显示器放到单独的窗口里（多屏，见界面的 `client/src/lib/popout.ts`）。
//! 本机也有好几个显示器时，一个窗口放一个显示器，各自全屏。
//!
//! 界面用 `window.open("about:blank#popout-…")` 打开。Tauri 默认不让网页开新窗口，控制台窗口的
//! `on_new_window`（[`on_new_window`]）把它建成一个普通的 Tauri 窗口，和控制台共用同一个 WebView 环境：
//! 两边的网页互相能访问，窗口里的东西都由控制台建、控制台管（画面也还是控制台的 Worker 画的，
//! 不用另外连一次对方）。
//!
//! 网址 # 后面是界面选好的窗口 label：之后全屏、关闭都由控制台按它调这里的命令
//! （网页全屏不会让 WebView2 的窗口变大；`window.close()` 在 macOS 上没有反应，在 Linux 上只关掉网页、留下空窗口）。
//!
//! 弹出的窗口带系统的标题栏（不像控制台是无边框的），全屏就是窗口本身的全屏：没有控制台那样被拖动边缘
//! 改大小拦住顶端的问题（见 [`crate::fullscreen`]）。macOS 上是系统全屏（单独的桌面空间）。

use tauri::webview::{Color, NewWindowFeatures, NewWindowResponse};
use tauri::{
    AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tracing::warn;

/// 弹出窗口的 label 都以它开头（界面在网址的 # 后面给出完整的 label）
const PREFIX: &str = "popout-";
/// 独立远控会话窗口的 label 前缀（创建后先隐藏，待连接成功且界面渲染就绪再显窗，避免失败时闪现空窗）
const SESSION_PREFIX: &str = "popout-sess-";
/// 副屏弹出窗口占它所在显示器可用区域的多少
const SHARE: f64 = 0.8;
/// 独立远控会话窗口占当前显示器可用区域的多少
const SESSION_SHARE_W: f64 = 0.84;
const SESSION_SHARE_H: f64 = 0.86;
/// 多窗口并开时的层叠偏移（像素）
const CASCADE_STEP: i32 = 34;

/// 控制台窗口里的网页要开新窗口：只认界面开的弹出窗口（`about:blank#popout-…`），别的一律不开
pub fn on_new_window(
    app: &AppHandle,
    url: Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    let Some(label) = label_of(&url) else {
        warn!(%url, "refusing to open a window");
        return NewWindowResponse::Deny;
    };
    if app.get_webview_window(&label).is_some() {
        warn!(label, "popout window already exists");
        return NewWindowResponse::Deny;
    }
    let is_session = label.starts_with(SESSION_PREFIX);
    let theme_mode = crate::current_theme_mode();
    let wt = crate::tauri_window_theme(&theme_mode);
    let bg = if matches!(wt, Some(tauri::Theme::Light)) {
        Color(246, 248, 252, 255)
    } else {
        Color(5, 6, 10, 255)
    };
    // 先不显示：摆好位置再显示，免得先在控制台上面闪一下；独立会话窗口由前端在连接并挂载就绪后主动显窗
    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(blank()))
        // 和控制台共用 WebView 的环境（Windows）、配置（macOS）、关联的 webview（Linux），界面才能访问它
        .window_features(features)
        .title("云枢")
        .min_inner_size(if is_session { 320.0 } else { 480.0 }, if is_session { 300.0 } else { 300.0 })
        .visible(false)
        .background_color(bg)
        .theme(wt)
        // 标题由界面写在网页的 <title> 里（哪台电脑 / 第几个显示器，跟着界面语言）
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        });
    // 控制台是隐私模式（InPrivate）：弹出窗口要和它在同一个配置里，WebView2 才肯把它当作 window.open 的结果
    #[cfg(windows)]
    let builder = {
        let builder = builder
            .incognito(true)
            .additional_browser_args("--no-proxy-server");
        if let Some(icon) = app.default_window_icon() {
            builder
                .icon(icon.clone())
                .expect("valid bundled Windows application icon")
        } else {
            builder
        }
    };
    match builder.build() {
        Ok(window) => {
            if is_session {
                place_session(app, &window);
            } else {
                place(app, &window);
                let _ = window.show();
                let _ = window.set_focus();
            }
            NewWindowResponse::Create { window }
        }
        Err(e) => {
            warn!("can't open a popout window: {e}");
            NewWindowResponse::Deny
        }
    }
}

fn blank() -> Url {
    Url::parse("about:blank").expect("about:blank is a valid URL")
}

/// `about:blank#popout-xxx` 里的 label（只允许小写字母、数字和 -，不太长）
fn label_of(url: &Url) -> Option<String> {
    if url.scheme() != "about" || url.path() != "blank" {
        return None;
    }
    let label = url.fragment()?;
    let rest = label.strip_prefix(PREFIX)?;
    let ok = !rest.is_empty()
        && label.len() <= 64
        && rest
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    ok.then(|| label.to_owned())
}

/// 界面给的 label 对应的弹出窗口（不是弹出窗口的 label 一律当作没有：这些命令不能拿来操作控制台）
pub fn window(app: &AppHandle, label: &str) -> Option<WebviewWindow> {
    if !label.starts_with(PREFIX) {
        return None;
    }
    app.get_webview_window(label)
}

/// 关掉所有弹出窗口（控制台关掉了、程序退出）
pub fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            let _ = window.destroy();
        }
    }
}

/// 同步系统标题栏深浅色主题到所有已打开的独立控制 / 副屏弹出窗口
pub fn set_theme_all(app: &AppHandle, theme: Option<tauri::Theme>) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            let _ = window.set_theme(theme);
        }
    }
}

/// 是否为本模块管理的弹出 / 独立远控窗口
pub fn is_popout(label: &str) -> bool {
    label.starts_with(PREFIX)
}

/// 按移动端画面宽高比调整独立远控窗口大小（消除竖屏手机左右黑边，同时不越出当前显示器可用区）
pub fn fit_aspect(
    app: &AppHandle,
    label: &str,
    width: f64,
    height: f64,
    min_w: f64,
    min_h: f64,
) -> Result<(), String> {
    let Some(w) = window(app, label) else {
        return Ok(());
    };
    if w.is_maximized().unwrap_or(false) || w.is_fullscreen().unwrap_or(false) {
        return Ok(());
    }
    let scale = w.scale_factor().unwrap_or(1.0).max(0.5);
    let mut target_w = width.max(280.0);
    let mut target_h = height.max(240.0);
    let monitor = w
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| w.primary_monitor().ok().flatten());
    if let Some(m) = &monitor {
        let area = m.work_area();
        let avail_w = (f64::from(area.size.width) / scale - 16.0).max(320.0);
        let avail_h = (f64::from(area.size.height) / scale - 16.0).max(300.0);
        if target_w > avail_w || target_h > avail_h {
            let s = (avail_w / target_w).min(avail_h / target_h);
            target_w = (target_w * s).max(280.0);
            target_h = (target_h * s).max(240.0);
        }
    }
    let _ = w.set_min_size(Some(tauri::LogicalSize::new(
        min_w.clamp(280.0, target_w),
        min_h.clamp(240.0, target_h),
    )));
    w.set_size(tauri::LogicalSize::new(target_w.round(), target_h.round()))
        .map_err(|e| e.to_string())?;
    // 调整宽高后保证窗口仍在当前显示器可见工作区内（若之前较宽导致缩窄后偏左，则保持居中观感）
    if let Some(m) = monitor {
        let area = m.work_area();
        if let (Ok(outer_pos), Ok(outer_size)) = (w.outer_position(), w.outer_size()) {
            let min_x = area.position.x;
            let min_y = area.position.y;
            let max_x = area.position.x + area.size.width.saturating_sub(outer_size.width) as i32;
            let max_y = area.position.y + area.size.height.saturating_sub(outer_size.height) as i32;
            let nx = outer_pos.x.clamp(min_x, max_x.max(min_x));
            let ny = outer_pos.y.clamp(min_y, max_y.max(min_y));
            if nx != outer_pos.x || ny != outer_pos.y {
                let _ = w.set_position(PhysicalPosition::new(nx, ny));
            }
        }
    }
    Ok(())
}

/// 独立远控会话窗口位置：默认开在主控制台所在显示器，多个控制窗口时优雅层叠偏移，确保彼此独立清晰可见
fn place_session(app: &AppHandle, window: &WebviewWindow) {
    let target = app
        .get_webview_window(crate::CONSOLE)
        .and_then(|c| c.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
        .or_else(|| window.available_monitors().ok().and_then(|m| m.into_iter().next()));
    let Some(target) = target else {
        return;
    };
    let existing = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(SESSION_PREFIX) && label != window.label())
        .count();
    let area = target.work_area();
    let w = (f64::from(area.size.width) * SESSION_SHARE_W).round() as u32;
    let h = (f64::from(area.size.height) * SESSION_SHARE_H).round() as u32;
    let base_x = area.position.x + ((area.size.width.saturating_sub(w)) / 2) as i32;
    let base_y = area.position.y + ((area.size.height.saturating_sub(h)) / 2) as i32;
    let step = (existing % 6) as i32;
    let offset = (step - 1) * CASCADE_STEP;
    let max_x = area.position.x + area.size.width.saturating_sub(w) as i32;
    let max_y = area.position.y + area.size.height.saturating_sub(h) as i32;
    let x = (base_x + offset).clamp(area.position.x, max_x.max(area.position.x));
    let y = (base_y + offset).clamp(area.position.y, max_y.max(area.position.y));
    let _ = window.set_position(PhysicalPosition::new(x, y));
    let _ = window.set_size(PhysicalSize::new(w, h));
}

/// 新窗口放在哪：本机有好几个显示器时放到控制台不在、也还没有弹出窗口的那个显示器上（都有了就是控制台不在的那个），
/// 只有一个显示器时放在控制台所在的显示器上。占那个显示器可用区域的 [`SHARE`]，居中
fn place(app: &AppHandle, window: &WebviewWindow) {
    let monitors = window.available_monitors().unwrap_or_default();
    let console = app
        .get_webview_window(crate::CONSOLE)
        .and_then(|c| c.current_monitor().ok().flatten());
    let taken: Vec<Monitor> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(PREFIX) && label != window.label())
        .filter_map(|(_, w)| w.current_monitor().ok().flatten())
        .collect();
    let same = |a: &Monitor, b: &Monitor| a.position() == b.position() && a.size() == b.size();
    let not_console = |m: &&Monitor| console.as_ref().is_none_or(|c| !same(m, c));
    let target = monitors
        .iter()
        .filter(not_console)
        .find(|m| !taken.iter().any(|t| same(m, t)))
        .or_else(|| monitors.iter().find(not_console))
        .or(console.as_ref());
    let Some(target) = target else {
        return;
    };
    let area = target.work_area();
    let w = (f64::from(area.size.width) * SHARE).round() as u32;
    let h = (f64::from(area.size.height) * SHARE).round() as u32;
    let x = area.position.x + ((area.size.width - w) / 2) as i32;
    let y = area.position.y + ((area.size.height - h) / 2) as i32;
    // 先挪过去再改大小：两个显示器的缩放不一样时，挪过去之后系统会按新的缩放改一次大小
    let _ = window.set_position(PhysicalPosition::new(x, y));
    let _ = window.set_size(PhysicalSize::new(w, h));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_popout_labels_are_accepted() {
        let label = |s: &str| label_of(&Url::parse(s).unwrap());
        assert_eq!(
            label("about:blank#popout-k2x9-3").as_deref(),
            Some("popout-k2x9-3")
        );
        assert_eq!(label("about:blank"), None);
        assert_eq!(label("about:blank#popout-"), None);
        assert_eq!(label("about:blank#main"), None);
        assert_eq!(label("about:blank#popout-A"), None);
        assert_eq!(label("about:blank#popout-a/b"), None);
        assert_eq!(label("https://example.com/#popout-a"), None);
        assert_eq!(
            label(&format!("about:blank#popout-{}", "a".repeat(64))),
            None
        );
    }
}

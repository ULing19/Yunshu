// 设置中心全局搜索与快捷场景预设
import type { PresetId } from "./presets";
import type { SettingsSection } from "./store";

export type QuickActionKind =
  | "toggle_privacy"
  | "toggle_mute_host_audio"
  | "toggle_device_preview"
  | "toggle_clipboard"
  | "toggle_local_cursor"
  | "toggle_show_stats"
  | "toggle_autostart"
  | "toggle_lock_on_end"
  | "toggle_prevent_sleep"
  | "jump"
  | "jump_drop";

export interface SettingsSearchEntry {
  id: string;
  section: SettingsSection;
  titleKey: string;
  descKey: string;
  keywords: string;
  action: QuickActionKind;
  requires?: Array<"desktop" | "host" | "server" | "sync">;
}

export const SETTINGS_CATALOG: SettingsSearchEntry[] = [
  {
    id: "auto_privacy",
    section: "general",
    titleKey: "privacy.auto",
    descKey: "privacy.autoHint",
    keywords: "办公防窥 防窥 关闭显示器 黑屏 息屏 关屏 隐私 privacy blank monitor screen curtain",
    action: "toggle_privacy",
    requires: ["desktop"],
  },
  {
    id: "mute_host_audio",
    section: "general",
    titleKey: "session.muteHostAudio",
    descKey: "session.muteHostAudioHint",
    keywords: "静音 被控端声音 扬声器 声音 音频 外放 办公防窥 mute host audio speaker sound quiet",
    action: "toggle_mute_host_audio",
  },
  {
    id: "device_preview",
    section: "general",
    titleKey: "devices.previewSetting",
    descKey: "devices.previewSettingHint",
    keywords: "预览 缩略图 在线 画面 截图 卡片 preview thumbnail online screenshot",
    action: "toggle_device_preview",
  },
  {
    id: "clipboard_sync",
    section: "general",
    titleKey: "session.clipSync",
    descKey: "session.clipSyncHint",
    keywords: "剪贴板 同步 复制 粘贴 剪切板 clipboard sync copy paste",
    action: "toggle_clipboard",
  },
  {
    id: "local_cursor",
    section: "general",
    titleKey: "session.localCursor",
    descKey: "settings.section.app",
    keywords: "本地光标 鼠标 指针 双光标 local cursor mouse pointer",
    action: "toggle_local_cursor",
  },
  {
    id: "show_stats",
    section: "general",
    titleKey: "session.showStats",
    descKey: "session.showStatsHint",
    keywords: "延迟 帧率 码率 性能 统计 监控 浮层 fps rtt bitrate latency stats overlay",
    action: "toggle_show_stats",
  },
  {
    id: "scenarios",
    section: "general",
    titleKey: "settings.scenariosTitle",
    descKey: "settings.scenario.office_secure.desc",
    keywords: "场景 预设 极速 流畅 办公 防窥 省电 节能 画质 scenario preset office battery smooth",
    action: "jump",
    requires: ["desktop"],
  },
  {
    id: "scroll_style",
    section: "general",
    titleKey: "scroll.auto",
    descKey: "settings.section.app",
    keywords: "滚屏 滚动 边缘滚动 滚动条 原始大小 1:1 scroll pan edge original size",
    action: "jump",
    requires: ["desktop"],
  },
  {
    id: "autostart",
    section: "general",
    titleKey: "tray.autostart",
    descKey: "settings.section.startup",
    keywords: "开机 启动 自启 后台 登录启动 autostart startup boot login",
    action: "toggle_autostart",
    requires: ["desktop"],
  },
  {
    id: "updates",
    section: "general",
    titleKey: "settings.tab.updates",
    descKey: "update.auto",
    keywords: "更新 升级 新版本 稳定版 测试版 检查更新 update upgrade version channel stable prerelease",
    action: "jump",
    requires: ["desktop"],
  },
  {
    id: "theme",
    section: "general",
    titleKey: "menu.theme",
    descKey: "settings.section.app",
    keywords: "主题 深色 浅色 暗黑 明亮 跟随系统 外观 theme dark light auto appearance",
    action: "jump",
  },
  {
    id: "language",
    section: "general",
    titleKey: "menu.language",
    descKey: "settings.section.app",
    keywords: "语言 中文 英文 简体 language zh en english chinese",
    action: "jump",
  },
  {
    id: "config_file",
    section: "general",
    titleKey: "menu.config",
    descKey: "settings.section.advanced",
    keywords: "配置文件 路径 快捷键 目录 config toml path shortcut",
    action: "jump",
    requires: ["desktop"],
  },
  {
    id: "close_to_tray",
    section: "general",
    titleKey: "menu.closeToTray",
    descKey: "menu.closeToTrayHint",
    keywords: "隐藏 托盘 后台 退出 关闭窗口 tray hide background quit",
    action: "jump",
    requires: ["desktop"],
  },
  {
    id: "lock_on_end",
    section: "host",
    titleKey: "tray.lockOnEnd",
    descKey: "settings.tab.host",
    keywords: "锁屏 断开 自动锁屏 隐私 安全 lock screen end disconnect security",
    action: "toggle_lock_on_end",
    requires: ["desktop", "host"],
  },
  {
    id: "prevent_sleep",
    section: "host",
    titleKey: "tray.preventSleep",
    descKey: "settings.tab.host",
    keywords: "睡眠 息屏 休眠 保持唤醒 不睡眠 电源 sleep awake battery power",
    action: "toggle_prevent_sleep",
    requires: ["desktop", "host"],
  },
  {
    id: "host_pairing",
    section: "host",
    titleKey: "hostCard.pairing",
    descKey: "settings.section.hostIdentity",
    keywords: "配对码 控制码 已配对 二维码 解绑 踢出 更换 重置 被控端 pairing code qr kick reset host",
    action: "jump",
    requires: ["desktop", "host"],
  },
  {
    id: "host_direct",
    section: "host",
    titleKey: "hostCard.lanReady",
    descKey: "settings.tab.host",
    keywords: "直连地址 局域网 端口 Tailscale IP direct lan port address",
    action: "jump",
    requires: ["desktop", "host"],
  },
  {
    id: "windows_signin",
    section: "host",
    titleKey: "settings.windowsSignIn",
    descKey: "settings.windowsSignInHint",
    keywords: "Windows 登录 锁屏唤醒 PIN 密码 sign in unlock",
    action: "jump",
    requires: ["desktop", "host"],
  },
  {
    id: "drop_settings",
    section: "general",
    titleKey: "settings.tab.drop",
    descKey: "drop.tempDaysLabel",
    keywords: "文件快传 传文件 保留天数 临时文件 ScanDrop 扫码配对 transfer drop temp days",
    action: "jump_drop",
    requires: ["desktop"],
  },
  {
    id: "server_config",
    section: "server",
    titleKey: "settings.tab.server",
    descKey: "server.title",
    keywords: "服务器 中转 节点 局域网 直连 地址 指纹 server relay lan direct node fingerprint",
    action: "jump",
    requires: ["server"],
  },
  {
    id: "sync_account",
    section: "sync",
    titleKey: "settings.tab.sync",
    descKey: "settings.tab.account",
    keywords: "账号 密码 登出 退出 登录设备 切换账号 云同步 webdav 备份 导入 导出 分享 sync account password logout sessions ssh",
    action: "jump",
    requires: ["desktop", "sync"],
  },
];

export interface SettingsAvailability {
  isDesktop: boolean;
  hasHost: boolean;
  hasServer: boolean;
  hasSync: boolean;
}

export function searchSettings(
  rawQuery: string,
  avail: SettingsAvailability,
  translate: (key: string) => string,
): SettingsSearchEntry[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);

  const eligible = SETTINGS_CATALOG.filter((item) => {
    if (!item.requires) return true;
    for (const req of item.requires) {
      if (req === "desktop" && !avail.isDesktop) return false;
      if (req === "host" && !avail.hasHost) return false;
      if (req === "server" && !avail.hasServer) return false;
      if (req === "sync" && !avail.hasSync) return false;
    }
    return true;
  });

  const scored: { item: SettingsSearchEntry; score: number }[] = [];
  for (const item of eligible) {
    const title = translate(item.titleKey).toLowerCase();
    const desc = translate(item.descKey).toLowerCase();
    const hay = `${title} ${desc} ${item.keywords.toLowerCase()}`;
    if (!tokens.every((tok) => hay.includes(tok))) continue;
    let score = 1;
    if (title.includes(q)) score += 10;
    else if (tokens.some((tok) => title.includes(tok))) score += 5;
    if (item.action !== "jump") score += 2;
    scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 6).map((x) => x.item);
}

export type SettingsScenarioId = "personal_lan" | "office_secure" | "laptop_battery";

export interface SettingsScenarioSpec {
  id: SettingsScenarioId;
  preset: PresetId;
  autoPrivacy: boolean;
  muteHostAudio: boolean;
  autoClipboardSync: boolean;
  lockOnEnd: boolean;
  preventSleep: boolean;
}

export const SETTINGS_SCENARIOS: SettingsScenarioSpec[] = [
  {
    id: "personal_lan",
    preset: "smooth",
    autoPrivacy: false,
    muteHostAudio: false,
    autoClipboardSync: true,
    lockOnEnd: false,
    preventSleep: true,
  },
  {
    id: "office_secure",
    preset: "balanced",
    autoPrivacy: true,
    muteHostAudio: true,
    autoClipboardSync: true,
    lockOnEnd: true,
    preventSleep: false,
  },
  {
    id: "laptop_battery",
    preset: "saver",
    autoPrivacy: false,
    muteHostAudio: false,
    autoClipboardSync: true,
    lockOnEnd: false,
    preventSleep: false,
  },
];

export interface CurrentSettingsSnapshot {
  preset: PresetId;
  autoPrivacy: boolean;
  muteHostAudio?: boolean;
  autoClipboardSync: boolean;
  lockOnEnd: boolean | null;
  preventSleep: boolean | null;
}

export function detectActiveScenario(cur: CurrentSettingsSnapshot): SettingsScenarioId | null {
  for (const sc of SETTINGS_SCENARIOS) {
    if (cur.preset !== sc.preset) continue;
    if (cur.autoPrivacy !== sc.autoPrivacy) continue;
    if (cur.muteHostAudio !== undefined && cur.muteHostAudio !== sc.muteHostAudio) continue;
    if (cur.autoClipboardSync !== sc.autoClipboardSync) continue;
    if (cur.lockOnEnd !== null && cur.lockOnEnd !== sc.lockOnEnd) continue;
    if (cur.preventSleep !== null && cur.preventSleep !== sc.preventSleep) continue;
    return sc.id;
  }
  return null;
}

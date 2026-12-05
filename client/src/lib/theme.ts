// 主题系统：支持跟随系统（auto）、浅色（light）、深色（dark），并在主窗口与 ScanDrop 浮窗之间实时同步。
export const THEME_MODES = ["auto", "light", "dark"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "airhand.theme";

export function loadThemeMode(): ThemeMode {
  try {
    const raw = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    return THEME_MODES.find((m) => m === raw) ?? "auto";
  } catch {
    return "auto";
  }
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "light" || mode === "dark") return mode;
  try {
    if (globalThis.matchMedia?.("(prefers-color-scheme: light)").matches) return "light";
  } catch {
    // ignore
  }
  return "dark";
}

export function applyThemeDom(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themeMode = mode;
  }
  return resolved;
}

/** 初始化主题并监听系统深浅色切换及跨窗口（ScanDrop 浮窗）storage 变更 */
export function initThemeSync(getMode: () => ThemeMode, onExternalMode?: (mode: ThemeMode) => void): () => void {
  applyThemeDom(getMode());

  const mq = typeof globalThis.matchMedia === "function" ? globalThis.matchMedia("(prefers-color-scheme: light)") : null;
  const onMediaChange = () => {
    const cur = getMode();
    if (cur === "auto") applyThemeDom("auto");
  };
  mq?.addEventListener?.("change", onMediaChange);

  const onStorage = (ev: StorageEvent) => {
    if (ev.key === THEME_STORAGE_KEY) {
      const next = loadThemeMode();
      applyThemeDom(next);
      onExternalMode?.(next);
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }

  return () => {
    mq?.removeEventListener?.("change", onMediaChange);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

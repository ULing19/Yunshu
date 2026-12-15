import { IOS } from "./lib/ios";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ScanDropWindow } from "./components/ScanDropWindow";
import { loadScopedThemeMode, store } from "./lib/store";
import { initThemeSync, THEME_MODES } from "./lib/theme";
import "./styles.css";

if (IOS && window.visualViewport) {
  const viewport = window.visualViewport;
  const resize = () => document.documentElement.style.setProperty("--ios-height", `${viewport.height}px`);
  viewport.addEventListener("resize", resize);
  resize();
}

const isScanDrop = new URLSearchParams(window.location.search).get("scandrop") === "1";

initThemeSync(
  () => isScanDrop ? THEME_MODES.find((mode) => mode === window.__AIRHAND_THEME__) ?? "auto" : store.get().themeMode,
  (next) => {
    if (!isScanDrop) store.setThemeMode(next, false);
  },
  loadScopedThemeMode,
  isScanDrop,
);

// 仅开发模式：方便用 DevTools / 自动化脚本查看会话状态（例如测量音画同步）
if (import.meta.env.DEV && !isScanDrop) Object.assign(window, { __airhand: { store } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isScanDrop ? <ScanDropWindow /> : <App />}
  </StrictMode>,
);

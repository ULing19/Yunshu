import { IOS } from "./lib/ios";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { loadScopedThemeMode, store } from "./lib/store";
import { initThemeSync } from "./lib/theme";
import "./styles.css";
import "./design-system.css";

if (IOS && window.visualViewport) {
  const viewport = window.visualViewport;
  const resize = () => document.documentElement.style.setProperty("--ios-height", `${viewport.height}px`);
  viewport.addEventListener("resize", resize);
  resize();
}

initThemeSync(
  () => store.get().themeMode,
  (next) => {
    store.setThemeMode(next, false);
  },
  loadScopedThemeMode,
  false,
);

// 仅开发模式：方便用 DevTools / 自动化脚本查看会话状态（例如测量音画同步）
if (import.meta.env.DEV) Object.assign(window, { __airhand: { store } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

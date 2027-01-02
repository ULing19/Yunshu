// 标签栏：也是无边框窗口的标题栏。
//
// - 工作台状态（0 个远控会话）：参考 UU 远程极简顶栏，不显示重复的 Logo、新建连接标签、快传胶囊、服务器状态或齿轮按钮
//   （左侧导航栏已统一承载品牌、页面切换与服务器状态），顶栏仅作清爽窗口拖拽条 + 右上角窗口控制按钮。
// - 会话状态（≥1 个远控会话）：展示多会话标签栏与快捷入口，可随时在活跃远程画面与主工作台之间无缝切换。
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { api } from "../lib/api";
import { closeTab, fmtCode, updateAccountState } from "../lib/actions";
import { useT } from "../lib/i18n";
import { sessionStateText } from "../lib/messages";
import { NATIVE_WINDOW_BUTTONS } from "../lib/platform";
import type { RemoteSession } from "../lib/session";
import { showGrid, store, useSession, useSessionTitle, useStore } from "../lib/store";
import { HostConnectedIndicator, QuickDropButton, ServerIndicator, SettingsButton } from "./AppMenu";
import {
  IconClose,
  IconGrid,
  IconLogout,
  IconMonitor,
  IconPlus,
  IconUserCircle,
  IconWarn,
  IconWinClose,
  IconWinMaximize,
  IconWinMinimize,
  IconWinRestore,
} from "./Icons";
import { Logo } from "./Logo";

export function TitleBar() {
  const sessions = useStore((s) => s.sessions);
  const view = useStore((s) => s.view);
  const app = useStore((s) => s.app);
  const account = useStore((s) => s.account);
  const authLocked = api.kind === "desktop" && !!api.account && (!account || (account.enabled && !account.loggedIn));
  const inOnboarding = api.kind === "desktop" && !!app && app.configured === false && !app.addressesLocked;
  const embeddedSessions = sessions.filter((s) => !(s.sessionWindow && !s.sessionWindow.closed));
  const windowedSessions = sessions.filter((s) => s.sessionWindow && !s.sessionWindow.closed);
  // 没有任何嵌入主窗口的远控会话且停留在工作台或登录门禁时，保持纯净可拖拽顶栏；
  // 独立远控窗口开启时在顶栏显示紧凑的控制窗口胶囊，点击即可前置对应独立窗口，主控制台始终保持自由可用。
  const minimalChrome = authLocked || (!inOnboarding && embeddedSessions.length === 0 && view === "new");

  useEffect(() => {
    const openServerSettings = () => {
      void api.takeOpenServerPanel?.();
      if (!store.get().app?.addressesLocked) store.openSettings("server");
    };
    void api.takeOpenServerPanel?.().then((yes) => {
      if (yes && !store.get().app?.addressesLocked) store.openSettings("server");
    });
    return api.onOpenServerPanel?.(openServerSettings);
  }, []);

  const onHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || !api.frame) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, textarea, select, [role='tab'], .win-buttons, .title-actions, .title-window-pills")) {
      return;
    }
    if (e.detail === 2) {
      void api.frame.toggleMaximize();
    } else {
      void api.frame.startDragging?.();
    }
  };

  if (minimalChrome && api.kind === "web") return null;

  return (
    <header
      className={`titlebar ${NATIVE_WINDOW_BUTTONS ? "native-buttons" : ""} ${minimalChrome ? "is-workbench" : ""}`}
      data-tauri-drag-region
      onMouseDown={onHeaderMouseDown}
    >
      {!NATIVE_WINDOW_BUTTONS && !minimalChrome && (
        <div className="brand" aria-hidden data-tauri-drag-region>
          <Logo size={18} />
        </div>
      )}
      {minimalChrome ? (
        <>
          {!authLocked && windowedSessions.length > 0 && (
            <div className="title-window-pills" role="list">
              {windowedSessions.map((s) => (
                <WindowSessionPill key={s.id} s={s} />
              ))}
            </div>
          )}
          <div className="title-drag-spacer" data-tauri-drag-region />
        </>
      ) : (
        <TabStrip />
      )}
      <div className="title-actions">
        {!authLocked && <HostConnectedIndicator />}
        {!minimalChrome && (
          <>
            <QuickDropButton />
            <ServerIndicator />
            <SettingsButton />
          </>
        )}
        {!authLocked && account?.enabled && account.loggedIn && <AccountMenuButton />}
      </div>
      {api.frame && !NATIVE_WINDOW_BUTTONS && <WindowButtons />}
    </header>
  );
}

function AccountMenuButton() {
  const t = useT();
  const account = useStore((s) => s.account);
  const app = useStore((s) => s.app);
  const status = useStore((s) => {
    const tState = s.tray?.hostServer.state;
    return tState === "connected" ? "connected" : tState === "connecting" ? "connecting" : "offline";
  });
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!account?.enabled || !account.loggedIn) return null;

  const mask = (p: string) => p.replace(/^(\+86)(\d{3})\d{4}(\d{4})$/, "$1 $2****$3");
  const maskedPhone = account.phone ? mask(account.phone) : t("settings.tab.account");
  const saved = account.savedAccounts ?? [];

  const handleLogout = async () => {
    if (!api.account || loggingOut) return;
    setLoggingOut(true);
    try {
      const next = await api.account.logout();
      updateAccountState(next);
      setOpen(false);
    } finally {
      setLoggingOut(false);
    }
  };

  const handleSwitch = async (userId: string) => {
    if (!api.account || switching) return;
    setSwitching(userId);
    try {
      const next = await api.account.switchSavedAccount(userId);
      updateAccountState(next);
      setOpen(false);
    } finally {
      setSwitching(null);
    }
  };

  return (
    <div
      className="title-account-wrap"
      ref={wrapRef}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={`title-account-btn ${open ? "on" : ""}`}
        title={maskedPhone}
        aria-label={t("settings.tab.account")}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <IconUserCircle size={18} />
        <span className={`title-account-dot ${status === "connected" ? "live" : status === "connecting" ? "connecting" : "closed"}`} />
      </button>

      {open && (
        <div className="uu-account-pop" role="menu">
          <button
            type="button"
            className="uu-account-logout"
            title={t("account.logoutBtn")}
            aria-label={t("account.logoutBtn")}
            disabled={loggingOut}
            onClick={() => void handleLogout()}
          >
            <IconLogout size={16} />
          </button>

          <div className="uu-account-avatar">
            <IconUserCircle size={28} />
          </div>
          <div className="uu-account-phone mono">{maskedPhone}</div>
          <div className="uu-account-meta">
            <span className={`dot ${status === "connected" ? "live" : status === "connecting" ? "connecting" : "closed"}`} />
            <span>{account.offlineGrace ? t("account.statusOfflineGrace") : t("account.statusVerified")}</span>
            {app?.hostname && <span className="muted">· {app.hostname}</span>}
          </div>

          {saved.length > 1 && (
            <div className="uu-account-saved">
              <div className="uu-account-saved-title">{t("account.savedAccountsTitle")}</div>
              {saved.map((item) => (
                <button
                  key={item.userId}
                  type="button"
                  className={`uu-account-saved-row ${item.active ? "active" : ""}`}
                  disabled={item.active || switching !== null}
                  onClick={() => void handleSwitch(item.userId)}
                >
                  <span className="mono ellipsis">{mask(item.phone)}</span>
                  <span className="uu-account-saved-tag">
                    {item.active ? "当前" : switching === item.userId ? "…" : t("auth.switchSavedAccount")}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="uu-account-foot">
            <button
              type="button"
              className="uu-account-link"
              onClick={() => {
                setOpen(false);
                store.openSettings("sync");
              }}
            >
              {t("settings.tab.account")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function WindowSessionPill({ s }: { s: RemoteSession }) {
  const t = useT();
  useSession(s);
  const name = useSessionTitle(s);
  const activeId = useStore((st) => st.activeSessionId);
  const active = activeId === s.id;
  return (
    <div
      role="listitem"
      className={`title-window-pill ${active ? "active" : ""} ${s.state}`}
      title={`${name} · ${fmtCode(s.code)}\n${t("session.focusWindow")} · ${sessionStateText(s)}`}
    >
      <button
        type="button"
        className="title-window-pill-main"
        onMouseDown={keepFocus}
        onClick={() => s.focusWindow()}
      >
        <span className={`dot ${s.state}`} />
        <span className="ellipsis">{name}</span>
      </button>
      <button
        type="button"
        className="title-window-pill-close"
        title={t("session.disconnect")}
        aria-label={t("session.disconnect")}
        onMouseDown={keepFocus}
        onClick={(e) => {
          e.stopPropagation();
          closeTab(s.id);
        }}
      >
        <IconClose size={11} />
      </button>
    </div>
  );
}

// ───────────────────────── 标签 ─────────────────────────

/** 拖动多远才算拖动（不然就只是点一下） */
const DRAG_THRESHOLD = 4;

function TabStrip() {
  const t = useT();
  const sessions = useStore((s) => s.sessions);
  const view = useStore((s) => s.view);
  const draft = useStore((s) => s.draft);
  const grid = useStore(showGrid);
  const strip = useRef<HTMLDivElement>(null);

  // 标签放不下时可以用滚轮横向滚动；切换后把当前标签滚到看得见的地方
  useEffect(() => {
    const el = strip.current!;
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    strip.current?.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [view, sessions.length]);

  /** 按下会话标签：切过去，按住拖动就排序 */
  const press = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0) return;
    store.setView(id);
    const el = e.currentTarget;
    let startX = e.clientX;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      let dx = ev.clientX - startX;
      if (!dragging) {
        if (Math.abs(dx) < DRAG_THRESHOLD) return;
        dragging = true;
        el.classList.add("dragging");
      }
      // 越过相邻标签的一半就交换位置。offsetLeft 不受 transform 影响，是标签本来的位置
      const tabs = [...el.parentElement!.querySelectorAll<HTMLElement>(".tab[data-session]")];
      const i = tabs.indexOf(el);
      const next = tabs[i + 1];
      const prev = tabs[i - 1];
      if (next) {
        const shift = next.offsetLeft + next.offsetWidth - (el.offsetLeft + el.offsetWidth);
        if (dx > shift / 2) {
          store.move(id, i + 1);
          startX += shift;
          dx -= shift;
        }
      }
      if (prev) {
        const shift = el.offsetLeft - prev.offsetLeft;
        if (dx < -shift / 2) {
          store.move(id, i - 1);
          startX -= shift;
          dx += shift;
        }
      }
      // 不拖出标签栏
      const first = tabs[0];
      const last = tabs[tabs.length - 1];
      const min = first.offsetLeft - el.offsetLeft;
      const max = last.offsetLeft + last.offsetWidth - (el.offsetLeft + el.offsetWidth);
      el.style.transform = `translateX(${Math.max(min, Math.min(max, dx))}px)`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      el.style.transform = "";
      el.classList.remove("dragging");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return (
    <div className="tabstrip" ref={strip} role="tablist" data-tauri-drag-region>
      {grid && (
        <div
          role="tab"
          aria-selected={view === "grid"}
          className={`tab pinned ${view === "grid" ? "active" : ""}`}
          title={t("tabs.grid")}
          onPointerDown={(e) => e.button === 0 && store.setView("grid")}
          onMouseDown={keepFocus}
        >
          <IconGrid size={15} />
          <span className="tab-count">{sessions.length}</span>
        </div>
      )}
      {sessions.map((s) => (
        <SessionTab key={s.id} s={s} active={view === s.id} onPress={press} />
      ))}
      {draft && (
        <div
          role="tab"
          aria-selected={view === "new"}
          className={`tab draft ${view === "new" ? "active" : ""}`}
          title={t("tabs.new")}
          onPointerDown={(e) => e.button === 0 && store.setView("new")}
          {...middleClickCloses("new")}
        >
          <span className="tab-icon">{draft.busy ? <span className="spinner tiny" /> : <IconMonitor size={15} />}</span>
          <span className="tab-title">{t("tabs.new")}</span>
          {/* 没有会话时它是唯一的标签，不能关 */}
          {sessions.length > 0 && <CloseButton view="new" title={t("tabs.closeDraft")} />}
        </div>
      )}
      <button className="tab-add" title={t("tabs.newTip")} onMouseDown={keepFocus} onClick={store.newTab}>
        <IconPlus size={16} />
      </button>
    </div>
  );
}

const BUSY = new Set(["connecting", "reconnecting"]);

function SessionTab({
  s,
  active,
  onPress,
}: {
  s: RemoteSession;
  active: boolean;
  onPress: (e: ReactPointerEvent<HTMLElement>, id: string) => void;
}) {
  const t = useT();
  useSession(s);
  const name = useSessionTitle(s);
  return (
    <div
      role="tab"
      aria-selected={active}
      data-session={s.id}
      className={`tab ${active ? "active" : ""} ${s.state}`}
      title={`${name}\n${t("session.focusWindow")} · ${sessionStateText(s)}`}
      onPointerDown={(e) => onPress(e, s.id)}
      {...middleClickCloses(s.id)}
    >
      <span className="tab-icon">
        {BUSY.has(s.state) ? (
          <span className="spinner tiny" />
        ) : s.state === "closed" ? (
          <IconWarn size={14} className="tab-warn" />
        ) : (
          <span className={`avatar tiny ${s.state}`}>{name.slice(0, 1).toUpperCase()}</span>
        )}
      </span>
      <span className="tab-title">{name}</span>
      <CloseButton view={s.id} title={t("tabs.closeSession")} />
    </div>
  );
}

function CloseButton({ view, title }: { view: string; title: string }) {
  return (
    <button
      className="tab-close"
      title={title}
      // 不要触发标签的切换和拖动
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={keepFocus}
      onClick={(e) => {
        e.stopPropagation();
        closeTab(view);
      }}
    >
      <IconClose size={12} />
    </button>
  );
}

/**
 * 按下标签栏里的东西时不要改变焦点。标签在 pointerdown 时就切换了，新页面会把焦点放到远程画面 / 控制码输入框，
 * 之后 mousedown 的默认行为又会把焦点移走（移到 body），按键就到不了远程电脑了
 */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

/** 中键点标签 = 关闭（并且不出现中键自动滚动） */
const middleClickCloses = (view: string) => ({
  onMouseDown: keepFocus,
  onAuxClick: (e: React.MouseEvent) => {
    if (e.button === 1) closeTab(view);
  },
});

// ───────────────────────── 窗口按钮 ─────────────────────────

function WindowButtons() {
  const t = useT();
  const frame = api.frame!;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const update = () =>
      void frame.isMaximized().then((m) => {
        setMaximized(m);
        // 没有最大化时 Linux 上画一圈细边框（系统不给无边框窗口画阴影）
        document.documentElement.classList.toggle("maximized", m);
      });
    update();
    return frame.onResized(update);
  }, [frame]);
  return (
    <div className="win-buttons">
      <button className="win-btn" title={t("window.minimize")} onMouseDown={keepFocus} onClick={() => void frame.minimize()}>
        <IconWinMinimize />
      </button>
      <button
        className="win-btn"
        title={maximized ? t("window.restore") : t("window.maximize")}
        onMouseDown={keepFocus}
        onClick={() => void frame.toggleMaximize()}
      >
        {maximized ? <IconWinRestore /> : <IconWinMaximize />}
      </button>
      {/* 和系统的关闭按钮一样：有会话时先确认（见 App 里的 onCloseRequested） */}
      <button className="win-btn close" title={t("window.close")} onClick={() => void frame.close()}>
        <IconWinClose />
      </button>
    </div>
  );
}

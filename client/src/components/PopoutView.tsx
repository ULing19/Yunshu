// 弹出窗口里的界面：
// 1. 桌面端独立远控会话窗口（session.sessionWindow）：将完整 SessionView 通过 portal 渲染到该独立 OS 窗口；
// 2. 多屏副屏弹出窗口（session.popoutWindows）：把对方的一个显示器放到单独的窗口里，支持独立全屏和放回。
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { createPortal } from "react-dom";
import { t, useT } from "../lib/i18n";
import { sessionStateText } from "../lib/messages";
import type { Popout } from "../lib/popout";
import type { RemoteSession } from "../lib/session";
import { useSession, useSessionTitle, useStore } from "../lib/store";
import { IconExpand, IconPopIn, IconShrink, IconWarn } from "./Icons";
import { SessionView, useToolbarReveal } from "./SessionView";

/** 所有会话的独立控制窗口与副屏弹出窗口 */
export function Popouts() {
  const sessions = useStore((st) => st.sessions);
  return (
    <>
      {sessions.map((s) => (
        <SessionPopouts key={s.id} s={s} />
      ))}
    </>
  );
}

function SessionPopouts({ s }: { s: RemoteSession }) {
  useSession(s);
  const win = s.sessionWindow;
  return (
    <>
      {win && win.ready && !win.closed &&
        createPortal(<SessionWindowHost s={s} popout={win} />, win.ui, win.label)}
      {s.popoutWindows.map(({ display, popout, gamePaused }) =>
        createPortal(
          <PopoutView s={s} p={popout} display={display} gamePaused={gamePaused} />,
          popout.ui,
          popout.label,
        ),
      )}
    </>
  );
}

/** 独立远控会话窗口宿主：React 挂载完 SessionView 后再显示并前置系统窗口，避免空窗闪烁 */
function SessionWindowHost({ s, popout }: { s: RemoteSession; popout: Popout }) {
  useEffect(() => {
    popout.show();
  }, [popout]);
  return <SessionView s={s} hostWindow={popout} />;
}

function PopoutView({ s, p, display, gamePaused }: { s: RemoteSession; p: Popout; display: number; gamePaused: boolean }) {
  // 订阅语言切换（文案直接用导入的 t）
  useT();
  const host = useSessionTitle(s);
  const title = `${host} · ${t("session.display", { n: display + 1 })}`;
  // 窗口标题（桌面版由 Rust 同步到系统标题栏）
  useEffect(() => p.setTitle(title), [p, title]);
  const fullscreen = p.fullscreen;
  const bar = useRef<HTMLElement>(null);
  const revealed = useToolbarReveal(fullscreen, bar, p.win);
  const live = s.state === "live";
  const st = s.stats;
  const [toast, setToast] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);

  useEffect(() => {
    const offerDropPaths = api.offerDropPaths;
    if (api.kind !== "desktop" || !offerDropPaths) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void p.onNativeFileDrop((event) => {
      if (!active) return;
      if (event.type === "leave") {
        p.setDropping(false);
        setDropping(false);
        return;
      }
      if (event.type === "enter" || event.type === "over") {
        p.setDropping(true);
        setDropping(true);
        return;
      }
      p.setDropping(false);
      setDropping(false);
      if (s.sid === null || !live || s.viewOnly || event.paths.length === 0) return;
      void offerDropPaths(s.sid, event.paths)
        .then(() => setToast(t("session.filesTransferred")))
        .catch((error) => {
          console.warn("couldn't transfer the dropped files from the secondary screen", error);
          setToast(t("session.filesTransferFailed"));
        });
    }).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    }).catch((error) => {
      console.warn("couldn't listen for files dropped on the secondary screen", error);
    });
    return () => {
      active = false;
      unlisten?.();
      p.setDropping(false);
    };
  }, [p, s.sid, live, s.viewOnly]);
  const rtt = st.rttMs != null ? Math.round(st.rttMs) : null;

  return (
    <>
      {fullscreen && <div className="hot-edge" />}
      <header ref={bar} className={`popout-bar ${revealed ? "revealed" : ""}`}>
        <span className={`dot ${s.state}`} />
        <span className="popout-title ellipsis">{title}</span>
        <span className="popout-stats">
          {live ? `${Math.round(st.fps)} fps · ${rtt != null ? rtt : "—"} ms` : sessionStateText(s)}
        </span>
        <button
          className={`tb-btn icon ${fullscreen ? "on" : ""}`}
          title={fullscreen ? t("session.exitFullscreen") : t("session.fullscreen")}
          // 在这个窗口里的点击里进入全屏：浏览器只在用户操作里让网页全屏
          onClick={() => void p.setFullscreen(!fullscreen)}
        >
          {fullscreen ? <IconShrink size={17} /> : <IconExpand size={17} />}
        </button>
        <button
          className="tb-btn icon"
          title={t("session.popIn")}
          onClick={() => {
            s.dockDisplay(display);
            if (!s.focusWindow()) window.focus();
            s.focus();
          }}
        >
          <IconPopIn size={17} />
        </button>
      </header>
      {!live && (
        <div className="stage-overlay">
          <div className="overlay-card">
            {s.state === "closed" ? <IconWarn size={28} /> : <span className="spinner large" />}
            <div className="overlay-title">{sessionStateText(s)}</div>
            {s.state === "closed" && <div className="muted small">{t("session.popoutClosedHint")}</div>}
          </div>
        </div>
      )}
      {live && gamePaused && <div className="lock-hint">{t("session.clickToLock")}</div>}
      {dropping && <div className="drop-hint">{t("session.dropFiles")}</div>}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

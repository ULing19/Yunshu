import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { closeTab } from "../lib/actions";
import { api } from "../lib/api";
import { useT, type MsgKey } from "../lib/i18n";
import type { RemoteSession } from "../lib/session";
import { store, useSession, useSessionTitle, useStore } from "../lib/store";
import {
  IconArrowRight, IconBolt, IconChevron, IconClipboard, IconClose, IconEye, IconFit, IconFolder,
  IconGrid, IconHeadphones, IconInfo, IconKey, IconKeyboard, IconMonitor, IconMouse, IconPencil,
  IconPointer, IconPower, IconShield, IconShrink, IconSliders, IconTerminal,
  IconVolume, IconVolumeOff,
} from "./Icons";
import { Logo } from "./Logo";
import type { PointerMode } from "./VirtualInput";
import "./PhoneSessionControls.css";

const pageTitles = {
  quality: "quality.title",
  scale: "scale.title",
  display: "session.switchDisplay",
  keys: "session.shortcuts",
  clipboard: "session.filesAndClipboard",
  audio: "session.sound",
  privacy: "session.privacy",
  mouse: "session.externalMouse",
  sessions: "session.switchSession",
  hud: "session.connectionInfo",
  disconnect: "session.disconnect",
  main: "session.moreControls",
} satisfies Record<string, MsgKey>;

export type SessionMenu = keyof typeof pageTitles | "quick" | null;

export function PhoneSessionList() {
  const t = useT();
  const sessions = useStore(st => st.sessions);
  if (!sessions.length) return null;
  return <nav className="phone-resume" aria-label={t("session.resume")}>
    {sessions.length > 1 && <button onClick={() => store.setView("grid")}><IconGrid />{t("tabs.grid")}</button>}
    {sessions.map(s => <ResumeButton key={s.id} s={s} />)}
  </nav>;
}

function ResumeButton({ s }: { s: RemoteSession }) {
  const t = useT();
  useSession(s);
  const title = useSessionTitle(s);
  return <button onClick={() => store.setView(s.id)}>
    <span className={`dot ${s.state}`} />{t("session.resume")}
    <strong className="ellipsis">{title}</strong><IconArrowRight size={16} />
  </button>;
}

type Drag = { id: number; x: number; y: number; width: number; height: number; left: number; top: number };
const unit = (n: number) => Math.max(0, Math.min(1, n));

const navigation = ["back", "home", "recents"] as const;

export function PhoneNavigation({ s, covered }: { s: RemoteSession; covered: boolean }) {
  const t = useT();
  const actions = navigation.filter(a => s.hostActions.includes(a));
  if (!actions.length) return null;
  return <nav className="phone-nav" inert={covered}>
    {actions.map(a => <button key={a} onClick={() => s.sendSystem(a)}>{t(`action.${a}`)}</button>)}
  </nav>;
}

// Relative position keeps the handle reachable after rotation and viewport changes.
function PhoneHandle({ open, onToggle, children }: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const [position, setPosition] = useState({ left: 1, top: 0.35 });
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const contact = useRef<Drag | null>(null);
  const moved = useRef(false);
  const onLeft = position.left < 0.5;

  function start(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0 || !e.isPrimary || contact.current || !area.current) return;
    moved.current = false;
    if (open) return;
    const button = e.currentTarget;
    button.setPointerCapture(e.pointerId);
    contact.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, ...position,
      width: Math.max(1, area.current.clientWidth - button.offsetWidth),
      height: Math.max(1, area.current.clientHeight - button.offsetHeight),
    };
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const start = contact.current;
    if (start?.id !== e.pointerId) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!moved.current && Math.hypot(dx, dy) < 5) return;
    moved.current = true;
    setDragging(true);
    setPosition({ left: unit(start.left + dx / start.width), top: unit(start.top + dy / start.height) });
  }
  function finish(e: PointerEvent<HTMLButtonElement>) {
    if (contact.current?.id !== e.pointerId) return;
    contact.current = null;
    if (e.type !== "pointerup") moved.current = true;
    setDragging(false);
    setPosition(p => ({ ...p, left: Math.round(p.left) }));
  }

  return <div ref={area} className="phone-handle-area" data-left={onLeft} data-open={open} data-dragging={dragging}>
    {open && <div className="phone-dismiss" onClick={onToggle} />}
    <div className="phone-pill" style={{
      top: `calc(${position.top} * (100% - var(--handle)))`,
      left: open ? undefined : `calc(${position.left} * (100% - var(--handle)))`,
    }}>
      <button type="button" className="phone-orb" aria-label={t("session.quickControls")} aria-expanded={open}
        onPointerDown={start} onPointerMove={move} onPointerUp={finish}
        onPointerCancel={finish} onLostPointerCapture={finish}
        onClick={e => {
          if (!moved.current || e.detail === 0) onToggle();
          moved.current = false;
        }}>
        {open ? <IconClose size={20} /> : <Logo size={30} />}
      </button>
      {open && children}
    </div>
  </div>;
}

type Props = {
  s: RemoteSession;
  title: string;
  path: string;
  menu: SessionMenu;
  hidden: boolean;
  setMenu: (menu: SessionMenu) => void;
  closeMenu: () => void;
  allowInput: boolean;
  mode: PointerMode;
  chooseMode: (mode: PointerMode) => void;
  keyboard: (ime: boolean) => void;
  toggleViewOnly: () => void;
  openExplorer: () => void;
  openTerminal: () => void;
  unlock: () => void;
  power: () => void;
  powerBusy: boolean;
  children: ReactNode;
};

export function PhoneSessionControls({
  s, title, path, menu, hidden, setMenu, closeMenu, allowInput, mode, chooseMode, keyboard,
  toggleViewOnly, openExplorer, openTerminal, unlock, power, powerBusy, children,
}: Props) {
  const t = useT();
  const multi = useStore(st => st.sessions.length > 1);
  const sheet = useRef<HTMLElement>(null);
  const mouseOn = mode === "mouse";
  const mouseLabel = t(mouseOn ? "virtual.exitMouse" : "virtual.mouse");
  const desktop = s.hostPlatform !== "android" && s.hostPlatform !== "ios";
  const audioLabel = t(s.audioEnabled ? "session.mute" : "session.unmute");
  const audioIcon = s.audioEnabled ? <IconVolume /> : <IconVolumeOff />;

  useEffect(() => {
    if (menu !== "quick") return;
    const timer = window.setTimeout(closeMenu, 4800);
    return () => clearTimeout(timer);
  }, [menu, closeMenu]);

  useLayoutEffect(() => {
    if (!menu) return;
    sheet.current?.focus({ preventScroll: true });
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      if (menu === "quick" || menu === "main") closeMenu();
      else setMenu("main");
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [menu, closeMenu, setMenu]);

  const stats = s.stats;
  const connection = [
    path, stats.rttMs != null && Math.round(stats.rttMs) + " ms",
    Math.round(stats.fps) + " fps", stats.width > 0 && `${stats.width}×${stats.height}`,
    s.encoder?.codec.toUpperCase(),
  ].filter(Boolean).join(" · ");

  return <>
    {s.viewOnly && !hidden && !menu && <span className="phone-view-only">
      <IconEye size={15} />{t("viewOnly.enter")}
    </span>}
    <div hidden={hidden || (menu !== null && menu !== "quick")}>
      <PhoneHandle open={menu === "quick"} onToggle={() => menu ? closeMenu() : setMenu("quick")}>
        {allowInput && <>
          <button aria-label={t("virtual.keyboard")} onClick={() => keyboard(false)}><IconKeyboard /></button>
          <button aria-label={mouseLabel} aria-pressed={mouseOn} onClick={() => chooseMode("mouse")}><IconMouse /></button>
        </>}
        <button aria-label={audioLabel} aria-pressed={s.audioEnabled} onClick={() => {
          s.setAudioEnabled(!s.audioEnabled);
        }}>{audioIcon}</button>
        {allowInput && <button aria-label={t("session.filesAndClipboard")} onClick={() => setMenu("clipboard")}>
          <IconClipboard />
        </button>}
        <button aria-label={t("session.moreControls")} onClick={() => setMenu("main")}><IconSliders /></button>
      </PhoneHandle>
    </div>
    {menu && menu !== "quick" && <div className="phone-scrim" onClick={e => {
      if (e.target === e.currentTarget) closeMenu();
    }}>
      <section className="phone-sheet" role="dialog" aria-modal="true" aria-label={t(pageTitles[menu])}
        ref={sheet} tabIndex={-1} data-page={menu}>
        <header>
          {menu === "main" ? <button className="phone-peer" onClick={() => setMenu("hud")}
            aria-label={t("session.connectionInfo")}>
            <span className="phone-peer-icon"><IconMonitor size={22} /></span>
            <span>
              <strong className="ellipsis">{title}</strong>
              <small>{connection}</small>
            </span>
            <IconInfo size={17} />
          </button> : <>
            <button className="phone-back" aria-label={t("action.back")} onClick={() => setMenu("main")}>
              <IconChevron size={21} />
            </button>
            <strong>{t(pageTitles[menu])}</strong>
          </>}
          <button aria-label={t("common.close")} onClick={closeMenu}><IconClose size={21} /></button>
        </header>
        <div className="phone-page" key={menu}>
          {menu === "main" ? <>
            {allowInput && <div className="phone-modes" role="group" aria-label={t("virtual.mode")}>
              <button aria-pressed={mode === "trackpad"} onClick={() => chooseMode("trackpad")}>{t("virtual.trackpad")}</button>
              <button aria-pressed={mode === "touch"} onClick={() => chooseMode("touch")}>{t("virtual.touch")}</button>
              <button aria-pressed={mouseOn} onClick={() => chooseMode("mouse")}>{mouseLabel}</button>
            </div>}
            <div className="phone-actions">
              {allowInput && <>
                <button onClick={() => keyboard(false)}><IconKeyboard />{t("virtual.keyboard")}</button>
                <button onClick={() => keyboard(true)}><IconPencil />{t("virtual.ime")}</button>
                <button onClick={() => setMenu("keys")}><IconBolt />{t("virtual.shortcuts")}</button>
              </>}
              <button onClick={() => setMenu("quality")}><IconSliders />{t("session.quality")}</button>
              <button onClick={() => setMenu("scale")}><IconFit />{t("scale.title")}</button>
              <button onClick={() => setMenu("audio")}><IconHeadphones />{t("session.sound")}</button>
              {allowInput && <button onClick={() => setMenu("clipboard")}><IconClipboard />{t("session.filesAndClipboard")}</button>}
              {allowInput && desktop && <>
                <button onClick={openExplorer}><IconFolder />{t("explorer.title")}</button>
                <button onClick={openTerminal}><IconTerminal />{t("terminal.title")}</button>
              </>}
              {(s.displays.length > 1 || s.extendState !== null) &&
                <button onClick={() => setMenu("display")}><IconMonitor />{t("session.switchDisplay")}</button>}
              {allowInput && desktop &&
                <button onClick={() => setMenu("mouse")}><IconPointer />{t("session.externalMouse")}</button>}
              {s.hostPlatform !== "ios" && <button aria-pressed={s.viewOnly} onClick={toggleViewOnly}>
                <IconEye />{t("viewOnly.enter")}
              </button>}
              {s.privacyState !== null && <button onClick={() => setMenu("privacy")}><IconShield />{t("session.privacy")}</button>}
              {allowInput && api.unlockVault && s.hostLocked !== null &&
                <button onClick={unlock}><IconKey />{t("unlock.title")}</button>}
              {allowInput && s.supportsPower && <button disabled={powerBusy} onClick={power}><IconPower />{t("power.menu")}</button>}
              {multi && <button onClick={() => setMenu("sessions")}><IconGrid />{t("session.switchSession")}</button>}
            </div>
          </> : menu === "disconnect" ? <p>{t("session.disconnectPrompt", { name: title })}</p> : children}
        </div>
        {(menu === "main" || menu === "disconnect") && <footer>
          {menu === "main" ? <>
            <button onClick={store.newTab}><IconShrink />{t("session.suspend")}</button>
            <button className="phone-danger" onClick={() => setMenu("disconnect")}>{t("session.disconnect")}</button>
          </> : <>
            <button onClick={closeMenu}>{t("confirm.cancel")}</button>
            <button className="phone-danger" onClick={() => closeTab(s.id)}>{t("session.disconnect")}</button>
          </>}
        </footer>}
      </section>
    </div>}
  </>;
}

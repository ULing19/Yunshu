import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { type MsgKey, useT } from "../lib/i18n";
import type { RemoteSession } from "../lib/session";
import { clampFloatingPosition, keyboardRows, keyLabel, keyStroke, modifiers, toggleModifier, VirtualPad, type FloatingPosition, type Modifiers } from "../lib/virtualInput";
import { IconChevron, IconClose, IconKeyboard, IconLock, IconMouse, IconPointer, IconSliders } from "./Icons";
import "./VirtualInput.css";

export type InputPanel = "keyboard" | "mouse";
type Props = {
  session: RemoteSession;
  sid: number;
  panel: InputPanel;
  combos: { label: MsgKey; keys: string[] }[];
  change: (panel: InputPanel | null) => void;
  floating?: boolean;
};
type Page = keyof typeof keyboardRows | "shortcuts" | "text";
const pages: Page[] = ["letters", "symbols", "functions", "numpad", "shortcuts", "text"];

export function VirtualInput({ session, sid, panel, change, combos, floating = false }: Props) {
  const t = useT();
  const title = t(panel === "keyboard" ? "virtual.keyboard" : "virtual.mouse");
  const rootRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; left: number; top: number } | null>(null);
  const [position, setPosition] = useState<FloatingPosition | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [mouseOptionsOpen, setMouseOptionsOpen] = useState(false);

  useEffect(() => {
    if (!floating) return;
    const root = rootRef.current;
    const container = root?.parentElement;
    if (!root || !container) return;
    const clampPosition = () => {
      setPosition(current => current && clampFloatingPosition(
        current, container.clientWidth, container.clientHeight, root.offsetWidth, root.offsetHeight,
      ));
    };
    const observer = new ResizeObserver(clampPosition);
    observer.observe(container);
    observer.observe(root);
    window.addEventListener("resize", clampPosition);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", clampPosition);
    };
  }, [floating]);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const root = rootRef.current;
    const container = root?.parentElement;
    if (!root || !container) return;
    const rootRect = root.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const left = rootRect.left - containerRect.left;
    const top = rootRect.top - containerRect.top;
    setPosition({ left, top });
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left, top };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const root = rootRef.current;
    const container = root?.parentElement;
    if (!drag || drag.pointerId !== event.pointerId || !root || !container) return;
    setPosition(clampFloatingPosition(
      { left: drag.left + event.clientX - drag.startX, top: drag.top + event.clientY - drag.startY },
      container.clientWidth, container.clientHeight, root.offsetWidth, root.offsetHeight,
    ));
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  }

  function nudge(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 24 : 8;
    const delta = ({
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    } as const)[event.key as "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown"];
    const root = rootRef.current;
    const container = root?.parentElement;
    if (!delta || !root || !container) return;
    event.preventDefault();
    const rect = root.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const current = position ?? { left: rect.left - containerRect.left, top: rect.top - containerRect.top };
    setPosition(clampFloatingPosition(
      { left: current.left + delta[0], top: current.top + delta[1] },
      container.clientWidth, container.clientHeight, root.offsetWidth, root.offsetHeight,
    ));
  }

  return (
    <section ref={rootRef} className={`vi${floating ? " vi-floating" : ""}${floating && panel === "mouse" ? " vi-floating-mouse" : ""}${floating && position ? " vi-positioned" : ""}`} aria-label={title}
      style={floating && position ? { left: position.left, top: position.top } : undefined}
      onKeyDown={e => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); change(null); }
    }} onContextMenu={e => { if (!(e.target instanceof HTMLTextAreaElement)) e.preventDefault(); }}>
      <div className="vi-inner">
        <div className="vi-header">
          {floating ? (
            <>
              <div className="vi-drag-handle" role="button" tabIndex={0} aria-label={t("virtual.dragPanel")}
                title={t("virtual.dragPanel")} onPointerDown={startDrag} onPointerMove={moveDrag}
                onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag} onKeyDown={nudge}>
                <span className="vi-grip" aria-hidden="true">⠿</span>
                {panel === "mouse" ? <IconMouse size={17} /> : <IconKeyboard size={17} />}<strong>{title}</strong>
              </div>
              {panel !== "mouse" && <button type="button" className="vi-switch" aria-label={t("virtual.keyboard")}
                title={t("virtual.keyboard")} onClick={() => change("keyboard")}><IconKeyboard size={16} /></button>}
              {panel === "mouse" && <button type="button" className="vi-options" aria-label={t("virtual.options")}
                aria-expanded={mouseOptionsOpen} title={t("virtual.options")}
                onClick={() => setMouseOptionsOpen(value => !value)}><IconSliders size={15} /></button>}
              {panel !== "mouse" && <button type="button" className="vi-collapse" aria-label={t(collapsed ? "virtual.expand" : "virtual.collapse")}
                title={t(collapsed ? "virtual.expand" : "virtual.collapse")}
                onClick={() => setCollapsed(value => !value)}>
                <span className={collapsed ? "vi-chevron-up" : "vi-chevron-down"}><IconChevron size={16} /></span>
              </button>}
            </>
          ) : (
            <>
              <IconKeyboard size={18} />
              <strong>{title}</strong>
              <button type="button" className="vi-switch" onClick={() => change("mouse")}>
                <IconMouse size={15} />{t("virtual.mouse")}
              </button>
            </>
          )}
          <button type="button" className="vi-close" aria-label={t("common.close")} onClick={() => change(null)}>
            <IconClose size={17} />
          </button>
        </div>
        {panel === "keyboard" ? <Keyboard session={session} sid={sid} combos={combos} /> :
          !collapsed && <MouseWidget session={session} sid={sid} optionsOpen={mouseOptionsOpen} />}
      </div>
    </section>
  );
}

function Keyboard({ session, sid, combos }: Pick<Props, "session" | "sid" | "combos">) {
  const t = useT();
  const [page, setPage] = useState<Page>("letters");
  const [mods, setMods] = useState<Modifiers>({});
  const [text, setText] = useState("");
  const shift = !!(mods.ShiftLeft || mods.ShiftRight);
  const active = Object.keys(mods);
  const nativeShot = session.hostActions.includes("screenshot");
  const shot = combos.find(c => c.label === "combo.snip" || c.label === "combo.macRegion" || c.label === "combo.printScreen");
  function screenshot() {
    if (!current()) return;
    setMods({});
    if (nativeShot) session.sendSystem("screenshot");
    else if (shot) session.sendCombo(shot.keys);
  }
  const current = () => session.sid === sid && session.state === "live" && !session.viewOnly;
  useEffect(() => {
    const reset = () => setMods({});
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, []);
  const key = (code: string) => {
    const modifier = /^(Control|Meta|Alt|Shift)(Left|Right)$/.test(code);
    const label = keyLabel(code, shift, session.hostPlatform);
    return <button type="button" key={code} data-code={code} title={code}
      className={"vi-key" + (modifier || code.length > 6 && !code.startsWith("Numpad") ? " vi-special" : "")}
      aria-pressed={modifier ? !!mods[code] : undefined} data-state={mods[code]}
      onClick={() => {
        if (!current()) return;
        if (modifier) { setMods(toggleModifier(mods, code)); return; }
        const stroke = keyStroke(mods, code);
        session.sendCombo(stroke.codes);
        setMods(stroke.next);
      }}>
      {label}{mods[code] === "locked" && <IconLock size={11} />}
    </button>;
  };
  return <>
    <div className="vi-tabs" role="group" aria-label={t("virtual.keyboard")}>
      {pages.map(p => <button type="button" key={p} aria-pressed={page === p} onClick={() => {
        if (p === "text" || p === "shortcuts") setMods({});
        setPage(p);
      }}>{t(("virtual." + p) as MsgKey)}</button>)}
      {(nativeShot || shot) && <button type="button" className="vi-shot"
        title={shot && !nativeShot ? t(shot.label) : t("action.screenshot")}
        onClick={screenshot}>{t("virtual.shot")}</button>}
    </div>
    {page === "text" ? (
      <form className="vi-text" onSubmit={e => {
        e.preventDefault();
        if (current() && text) { session.sendText(text); setText(""); }
      }}>
        <textarea placeholder={t("session.typeText")} aria-label={t("session.typeText")}
          autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={4096}
          value={text} onChange={e => setText(e.target.value)} />
        <button type="submit" disabled={!text}>{t("session.sendText")}</button>
      </form>
    ) : page === "shortcuts" ? (
      <div className="vi-combos">
        {session.hostActions.map(a => <button type="button" key={a}
          onClick={() => { if (current()) session.sendSystem(a); }}>{t(("action." + a) as MsgKey)}</button>)}
        {combos.map(c => <button type="button" key={c.label}
          onClick={() => { if (current()) session.sendCombo(c.keys); }}>{t(c.label)}</button>)}
      </div>
    ) : (
      <div className={"vi-keys vi-" + page}>
        <div className="vi-row vi-mods">
          {modifiers.map(key)}
          {active.length > 0 ? <>
            <button type="button" className="vi-commit" onClick={() => {
              if (current()) session.sendCombo(active);
              setMods({});
            }}>{t("virtual.send")}</button>
            <button type="button" onClick={() => setMods({})}>{t("virtual.clear")}</button>
          </> : <small>{t("virtual.modHint")}</small>}
        </div>
        {keyboardRows[page].map((row, i) => <div key={i} className="vi-row">{row.map(key)}</div>)}
      </div>
    )}
  </>;
}

function MouseWidget({ session, sid, optionsOpen }: Pick<Props, "session" | "sid"> & { optionsOpen: boolean }) {
  const t = useT();
  const [pad] = useState(() => new VirtualPad(events => session.sendVirtualPointer(sid, events)));
  const [drag, setDrag] = useState(false);
  const [speed, setSpeed] = useState(pad.speed);
  const deviceRef = useRef<HTMLDivElement | null>(null);
  const contactRef = useRef<HTMLSpanElement | null>(null);
  const contactTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  const contactsRef = useRef(new Set<number>());
  const buttonPointersRef = useRef(new Map<number, "left" | "right">());
  function cancel() {
    pad.cancel();
    contactsRef.current.clear();
    buttonPointersRef.current.clear();
    if (contactTimerRef.current !== null) window.clearTimeout(contactTimerRef.current);
    contactTimerRef.current = null;
    if (contactRef.current) contactRef.current.style.opacity = "0";
    setDrag(false);
  }
  useLayoutEffect(() => {
    session.setVirtualCursor(sid, true);
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
      pad.cancel();
      session.setVirtualCursor(sid, false);
    };
  }, [session, sid, pad]);

  const wheel = (dy: number) => pad.send([{ type: "wheel", dx: 0, dy }]);
  function showContact(event: PointerEvent<HTMLElement>) {
    const device = deviceRef.current;
    const marker = contactRef.current;
    if (!device || !marker) return;
    const rect = device.getBoundingClientRect();
    marker.style.left = `${event.clientX - rect.left}px`;
    marker.style.top = `${event.clientY - rect.top}px`;
    marker.style.opacity = "1";
    if (contactTimerRef.current !== null) window.clearTimeout(contactTimerRef.current);
    contactTimerRef.current = null;
  }
  function hideContactLater() {
    if (contactTimerRef.current !== null) window.clearTimeout(contactTimerRef.current);
    contactTimerRef.current = window.setTimeout(() => {
      contactTimerRef.current = null;
      if (contactRef.current) contactRef.current.style.opacity = "0";
    }, 160);
  }
  const buttonZone = (button: "left" | "right") => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || button === "left" && drag) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      buttonPointersRef.current.set(event.pointerId, button);
      pad.press(button, true);
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      const pressed = buttonPointersRef.current.get(event.pointerId);
      if (!pressed) return;
      buttonPointersRef.current.delete(event.pointerId);
      pad.press(pressed, false);
    },
    onPointerCancel: cancel,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => { if (event.detail === 0) pad.click(button); },
    onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => {
      if (buttonPointersRef.current.has(event.pointerId)) cancel();
    },
  });
  const trackpadHandlers = {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      contactsRef.current.add(event.pointerId);
      pad.start(event.pointerId, event.clientX, event.clientY, event.timeStamp);
      showContact(event);
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      pad.move(event.pointerId, event.clientX, event.clientY);
      if (contactsRef.current.has(event.pointerId)) showContact(event);
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      pad.end(event.pointerId, event.timeStamp);
      contactsRef.current.delete(event.pointerId);
      if (contactsRef.current.size === 0 && buttonPointersRef.current.size === 0) hideContactLater();
    },
    onPointerCancel: cancel,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => { if (event.detail === 0) pad.click("left"); },
    onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => {
      if (pad.active(event.pointerId)) cancel();
    },
  };
  return <div className="vi-mouse-widget">
    <div ref={deviceRef} className="vi-mouse-device" role="group" aria-label={t("virtual.mouse")}
      onPointerDown={showContact}
      onPointerMove={event => {
        if (buttonPointersRef.current.has(event.pointerId)) showContact(event);
      }}
      onPointerUp={() => {
        if (contactsRef.current.size === 0 && buttonPointersRef.current.size === 0) hideContactLater();
      }}
      onContextMenu={event => event.preventDefault()}>
      <div className="vi-mouse-buttons">
      <button type="button" className="vi-mouse-button vi-mouse-left" aria-label={t("virtual.left")}
          aria-pressed={drag} disabled={drag} {...buttonZone("left")}>
        </button>
        <button type="button" className="vi-mouse-button vi-mouse-right" aria-label={t("virtual.right")}
          {...buttonZone("right")}>
        </button>
      </div>
      <button type="button" className="vi-trackpad" aria-label={t("virtual.trackpad")}
        {...trackpadHandlers}>
        <span ref={contactRef} className="vi-contact" aria-hidden="true" />
      </button>
      <div className="vi-wheel" role="group" aria-label={t("virtual.wheel")}>
        <button type="button" aria-label={t("virtual.scrollUp")} onClick={() => wheel(120)}>⌃</button>
        <button type="button" aria-label={t("virtual.scrollDown")} onClick={() => wheel(-120)}>⌄</button>
      </div>
      <button type="button" className="vi-middle" aria-label={t("virtual.middle")}
        title={t("virtual.middle")} onClick={() => pad.click("middle")}>
        <span aria-hidden="true">＝</span>
      </button>
      <span ref={contactRef} className="vi-contact" aria-hidden="true" />
    </div>
    {optionsOpen && <div className="vi-mouse-extra">
      <div className="vi-mouse-shortcuts">
        <button type="button" className={drag ? "active" : ""} aria-pressed={drag}
          onClick={() => { pad.press("left", !drag); setDrag(value => !value); }}>
          <IconPointer size={14} />{t(drag ? "virtual.drop" : "virtual.drag")}
        </button>
        <button type="button" onClick={() => pad.click("back")}>{t("virtual.back")}</button>
        <button type="button" onClick={() => pad.click("forward")}>{t("virtual.forward")}</button>
      </div>
      <div className="vi-mouse-shortcuts">
        <label>{t("virtual.speed")}
          <input type="range" min={0.5} max={4} step={0.25} value={speed}
            onChange={event => { pad.speed = event.target.valueAsNumber; setSpeed(pad.speed); }} />
          <output>{speed}×</output>
        </label>
      </div>
    </div>}
  </div>;
}

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PowerAction } from "../lib/api";
import { useT } from "../lib/i18n";
import { IconClose, IconKey, IconLock, IconMoon, IconPower, IconRefresh } from "./Icons";

const POWER_ICONS = { lock: IconLock, sleep: IconMoon, restart: IconRefresh, shutdown: IconPower };
const POWER_ACTIONS: PowerAction[] = ["lock", "sleep", "restart", "shutdown"];

function DeviceDialog({ title, device, icon, danger, close, children }: {
  title: string; device: string; icon: ReactNode; danger?: boolean; close: () => void; children: ReactNode;
}) {
  const id = useId();
  const t = useT();
  return (
    <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) close(); }}>
      <section className={`modal device-control-dialog${danger ? " destructive" : ""}`} role="dialog"
        aria-modal="true" aria-labelledby={id} onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
        <header className="device-control-heading">
          <span className="device-control-icon">{icon}</span>
          <div><h3 id={id}>{title}</h3><p title={device}>{device}</p></div>
          <button className="icon-btn" type="button" title={t("confirm.cancel")} aria-label={t("confirm.cancel")} onClick={close}>
            <IconClose size={17} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

export function DeviceUnlockDialog({ device, load, save, close }: {
  device: string; load: () => Promise<boolean>; save: (password: string | null) => Promise<void>; close: () => void;
}) {
  const t = useT();
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const initialLoad = useRef(load);
  useEffect(() => {
    let active = true;
    void initialLoad.current().then(value => { if (active) setConfigured(value); }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, []);
  async function commit(password: string | null) {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await save(password);
      close();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <DeviceDialog title={t("unlock.title")} device={device} icon={<IconKey size={21} />} close={close}>
      <form onSubmit={e => { e.preventDefault(); if (field.current?.value) void commit(field.current.value); }}>
        <p className="device-control-help">{t("unlock.help")}</p>
        {configured !== null && <div className="device-control-status" data-enabled={configured}>
          <span />{t(configured ? "unlock.enabled" : "unlock.disabled")}
        </div>}
        <label className="sp-input-group device-control-password">
          <span>{t("unlock.password")}</span>
          <input ref={field} className="sp-input" type="password" autoFocus required maxLength={512} autoComplete="new-password" />
        </label>
        {error && <p className="device-control-error" role="alert">{t("unlock.unavailable")}</p>}
        <div className="modal-actions">
          {configured && <button type="button" className="ghost-btn" disabled={busy} onClick={() => void commit(null)}>{t("unlock.forget")}</button>}
          <button type="submit" className="btn btn-primary" disabled={busy || configured === null}>{t("unlock.save")}</button>
        </div>
      </form>
    </DeviceDialog>
  );
}

export function DevicePowerDialog({ device, action, choose, send, close }: {
  device: string; action: PowerAction | null; choose: (action: PowerAction) => void; send: (action: PowerAction) => void; close: () => void;
}) {
  const t = useT();
  const ActionIcon = action ? POWER_ICONS[action] : IconPower;
  const label = action && t(`power.${action}`);
  return (
    <DeviceDialog title={label ? t("power.confirmTitle", { action: label }) : t("power.menu")} device={device}
      icon={<ActionIcon size={21} />} danger={action === "shutdown" || action === "restart"} close={close}>
      {action && label ? (
        <>
          <p className="device-control-help">{t("power.confirmBody", { name: device, action: label })}</p>
          <div className="modal-actions">
            <button type="button" className="ghost-btn" autoFocus onClick={close}>{t("confirm.cancel")}</button>
            <button type="button" className={action === "sleep" ? "btn btn-primary" : "danger-btn"} onClick={() => send(action)}>
              {t("power.confirmOk", { action: label })}
            </button>
          </div>
        </>
      ) : (
        <div className="device-power-grid">
          {POWER_ACTIONS.map((item, index) => {
            const Icon = POWER_ICONS[item];
            return <button key={item} type="button" autoFocus={index === 0} className="device-power-action" data-danger={item === "shutdown"}
              onClick={() => choose(item)}><Icon size={20} /><span>{t(`power.${item}`)}</span></button>;
          })}
        </div>
      )}
    </DeviceDialog>
  );
}

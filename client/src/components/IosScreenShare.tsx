import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { readIosShareState, type IosShareState } from "../lib/actions";
import { IconMonitor } from "./Icons";
import { useT } from "../lib/i18n";

const empty: IosShareState = { broadcastAvailable: false, awaitingBroadcast: false, localCode: null, localHostKey: null, running: false, capturing: false, server: "", serverProblem: null, code: null, pairingCode: null, pairingLocked: false, pairedCount: 0, viewerCount: 0, error: null };

export function IosScreenShare() {
  const t = useT();
  const [state, setState] = useState(empty);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mounted = useRef(false);
  const [readError, setReadError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      const next = await readIosShareState();
      if (mounted.current && next) {
        setReadError(null);
        setState(next);
      }
    } catch (e) {
      if (mounted.current) setReadError(String(e));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    let timer: number;
    const poll = async () => {
      if (!document.hidden) await refresh();
      if (active) timer = window.setTimeout(poll, 1000);
    };
    void poll();
    return () => { active = false; mounted.current = false; window.clearTimeout(timer); };
  }, [refresh]);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await invoke("ios_share_start");
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setStarting(false);
    }
  };
  const stop = async () => {
    setError(null);
    try { await invoke("ios_share_stop"); }
    catch (e) { setError(String(e)); }
    await refresh();
  };

  const running = state.running || state.capturing;
  const waiting = state.awaitingBroadcast || starting;
  return (
    <section className="st-card uu-panel ios-share-panel">
      <div className="uu-panel-head">
        <div className="uu-panel-title-wrap">
          <span className="uu-panel-badge"><IconMonitor size={18} /></span>
          <h2 className="uu-panel-title">{t("iosShare.title")}</h2>
        </div>
        <span className={`nt-status-pill ${running ? "connected" : "idle"}`}>
          <span className={`dot ${running ? "live" : "idle"}`} />
          {t(running ? "iosShare.active" : waiting ? "iosShare.starting" : "iosShare.inactive")}
        </span>
      </div>
      <div className="uu-panel-body">
        <p className="muted small ios-share-copy">{t(state.broadcastAvailable ? "iosShare.broadcast" : "iosShare.explanation")}</p>
        {running && <p className="muted small ios-share-copy">{t("iosShare.controls")}</p>}
        {running && state.code && <div className="uu-code-block">
          <span className="uu-code-label">{t("hostCard.code")}</span>
          <code className="uu-big-code">{state.code}</code>
        </div>}
        {running && state.pairingCode && <div className="uu-pairing-box">
          <span className="uu-code-label">{t("connect.pairing")}</span>
          <code className="uu-sub-code">{state.pairingLocked ? t("tray.pairingLocked") : state.pairingCode}</code>
          <span className="muted small ios-share-viewers">{t("iosShare.viewers", { count: state.viewerCount })} · {t("tray.pairedReady", { count: state.pairedCount })}</span>
        </div>}
        {(error || readError || state.error || state.serverProblem) && <p role="alert" className="small" style={{ color: "var(--bad, #ef4444)", margin: 0 }}>{error || readError || state.error || state.serverProblem}</p>}
        <div>
          {running || state.awaitingBroadcast ? <button type="button" className="btn btn-sm" onClick={() => void stop()}>{t(running ? "iosShare.stop" : "confirm.cancel")}</button>
            : <button type="button" className="btn btn-sm btn-primary" disabled={starting} onClick={() => void start()}>{starting ? t("iosShare.starting") : t("iosShare.start")}</button>}
        </div>
      </div>
    </section>
  );
}

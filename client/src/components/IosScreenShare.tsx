import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useT } from "../lib/i18n";

type ShareState = {
  running: boolean;
  capturing: boolean;
  server: string;
  serverProblem: string | null;
  code: string | null;
  pairingCode: string | null;
  pairingLocked: boolean;
  pairedCount: number;
  viewerCount: number;
  error: string | null;
};

const empty: ShareState = { running: false, capturing: false, server: "", serverProblem: null, code: null, pairingCode: null, pairingLocked: false, pairedCount: 0, viewerCount: 0, error: null };

export function IosScreenShare() {
  const t = useT();
  const [state, setState] = useState(empty);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await invoke<ShareState>("ios_share_state");
        if (active) setState(next);
      } catch (e) {
        if (active) setError(String(e));
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await invoke("ios_share_start");
      setState(await invoke<ShareState>("ios_share_state"));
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
    try { setState(await invoke<ShareState>("ios_share_state")); } catch { /* polling will retry */ }
  };

  const running = state.running || state.capturing;
  return (
    <section className="st-card uu-panel" style={{ gridColumn: "1 / -1" }}>
      <div className="uu-panel-head">
        <div className="uu-panel-title-wrap">
          <span className="uu-panel-badge"><span aria-hidden="true">▣</span></span>
          <div>
            <h2 className="uu-panel-title">{t("iosShare.title")}</h2>
            <p className="uu-panel-sub">{t("iosShare.explanation")}</p>
          </div>
        </div>
        <span className={`nt-status-pill ${running ? "connected" : "offline"}`}>
          <span className={`dot ${running ? "live" : "closed"}`} />
          {running ? t("iosShare.active") : t("iosShare.inactive")}
        </span>
      </div>
      <div className="uu-panel-body" style={{ display: "grid", gap: 12 }}>
        <p className="muted small" style={{ margin: 0 }}>{t("iosShare.controls")}</p>
        {running && state.code && <div className="uu-code-block">
          <span className="uu-code-label">{t("hostCard.code")}</span>
          <code className="uu-big-code">{state.code}</code>
        </div>}
        {running && state.pairingCode && <div className="uu-pairing-box">
          <span className="uu-code-label">{t("connect.pairing")}</span>
          <code className="uu-sub-code">{state.pairingLocked ? t("tray.pairingLocked") : state.pairingCode}</code>
          <span className="muted small">{t("iosShare.viewers", { count: state.viewerCount })} · {t("tray.pairedReady", { count: state.pairedCount })}</span>
        </div>}
        {(error || state.error || state.serverProblem) && <p role="alert" className="small" style={{ color: "var(--bad, #ef4444)", margin: 0 }}>{error || state.error || state.serverProblem}</p>}
        <div>
          {running ? <button type="button" className="btn btn-sm" onClick={() => void stop()}>{t("iosShare.stop")}</button>
            : <button type="button" className="btn btn-sm btn-primary" disabled={starting} onClick={() => void start()}>{starting ? t("iosShare.starting") : t("iosShare.start")}</button>}
        </div>
      </div>
    </section>
  );
}

// 新建连接标签：输入控制码连接；下面是"我的设备"（连接过的电脑，保存在 config.toml 里），点一下就连。
//
// 输入的内容放在 store 里（Draft），切到别的标签再回来时还在。
import { useEffect, useRef, useState } from "react";
import { api, toProblem, type SavedDevice } from "../lib/api";
import { fmtCode, forgetDevice, openHostQrModal, openSession, renameDevice, resetDraft, restoreDevice } from "../lib/actions";
import { deviceTitle, matchDevice, relativeTime } from "../lib/devices";
import { getLang, useT } from "../lib/i18n";
import { problemText, sessionStateText } from "../lib/messages";
import { bestCodec } from "../lib/codec";
import { CODEC_LABEL, PRESETS, matchPreset, presetDesc, presetName, presetSettings } from "../lib/presets";
import { formatDeviceInvite, parseAnyInvite } from "../lib/qrInvite";
import type { RemoteSession } from "../lib/session";
import { store, useSession, useStore, type Draft } from "../lib/store";
import { CopyButton, formatCode6 } from "./AppMenu";

/** 根据主机系统名归类，用于设备卡片头像的差异化色彩标识 */
function osKey(os?: string): string {
  const s = (os ?? "").toLowerCase();
  if (s.includes("win")) return "win";
  if (s.includes("mac") || s.includes("darwin") || s.includes("osx")) return "mac";
  if (s.includes("linux") || s.includes("ubuntu") || s.includes("debian") || s.includes("arch")) return "linux";
  if (s.includes("android")) return "android";
  if (s.includes("ios") || s.includes("iphone") || s.includes("ipad")) return "ios";
  return "other";
}

/** 这些问题要用户输入配对码（对方的身份变了也是：重新配对才认新的身份） */
const PAIRING_PROBLEMS = new Set(["pairingRequired", "pairingFailed", "pairingUnavailable", "hostKeyChanged"]);
import {
  IconBolt,
  IconClose,
  IconDrop,
  IconEye,
  IconMonitor,
  IconPencil,
  IconQr,
  IconSearch,
  IconSettings,
  IconWarn,
} from "./Icons";

export function ConnectView() {
  const t = useT();
  const app = useStore((s) => s.app);
  const tray = useStore((s) => s.tray);
  const draft = useStore((s) => s.draft);
  const server = useStore((s) => s.server);
  const serverProblem = useStore((s) => s.serverProblem);
  const decoders = useStore((s) => s.decoders);
  const devices = useStore((s) => s.devices);
  const devicesSaved = useStore((s) => s.devicesSaved);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importNotice, setImportNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const openHostQr = async () => {
    setImportNotice(null);
    const ok = await openHostQrModal();
    if (!ok) {
      setImportNotice({ ok: false, text: t("hostCard.qrUnavailable") });
    }
  };

  // 新建连接标签总是有的时候才显示这一页；万一没有（例如状态不一致），补一个
  useEffect(() => {
    if (!draft) store.newTab();
  }, [draft]);

  const busy = draft?.busy ?? false;
  const error = draft?.error ?? null;

  // 打开这一页时光标放在第一个空格里；连接失败后放在最后一格，方便改
  useEffect(() => {
    const digits = store.get().draft?.digits ?? [];
    const i = digits.findIndex((d) => !d);
    inputs.current[i < 0 ? 5 : i]?.focus();
  }, []);
  useEffect(() => {
    // 要配对码时光标留在配对码里
    if (!busy && error && !PAIRING_PROBLEMS.has(error.kind)) inputs.current[5]?.focus();
  }, [busy, error]);

  if (!draft) return null;
  const { digits, preset, pairing } = draft;
  // 还不知道对方支持什么：先按本机能解码的选，连上后会按双方都支持的重新选（见 RemoteSession.fitCodec）
  const codec = bestCodec(decoders);
  const code = digits.join("");
  const ready = /^\d{6}$/.test(code) && code[0] !== "0";
  const online = server.state === "connected";
  // 输入的是我的设备里的：告诉用户是哪台
  const known = ready ? devices.find((d) => d.code === code) : undefined;

  // 对方要配对码（或者已经粘贴 / 输入了配对码）：显示配对码一栏
  const pairingProblem = error && PAIRING_PROBLEMS.has(error.kind);
  const showPairing = pairingProblem || pairing.length > 0;
  const pairingReady = /^\d{6}$/.test(pairing);

  const setFrom = (start: number, text: string) => {
    const only = text.replace(/\D/g, "");
    if (!only) return;
    const next = [...digits];
    let i = start;
    let used = 0;
    for (const ch of only) {
      if (i > 5) break;
      next[i++] = ch;
      used++;
    }
    // 一次粘贴了控制码和配对码（12 位）：后面 6 位是配对码
    const rest = only.slice(used);
    const patch: Partial<Draft> = { digits: next, error: null };
    if (start === 0 && rest.length === 6) patch.pairing = rest;
    store.patchDraft(patch);
    inputs.current[Math.min(i, 5)]?.focus();
  };

  const connect = () => {
    if (!ready || busy || !online) return;
    void openSession(code, presetSettings(preset, codec), { pairing: pairingReady ? pairing : null });
  };

  const pasteImportText = async () => {
    setImportNotice(null);
    try {
      const text = await api.localClipboardText();
      if (text.trim()) setImportText(text.trim());
    } catch (ex) {
      setImportNotice({ ok: false, text: problemText(toProblem(ex)) });
    }
  };

  const applyImport = async () => {
    const trimmed = importText.trim();
    if (!trimmed) return;
    setImportNotice(null);
    try {
      // 兼容 airhand-cfg:// 配置分享文本，不必再专门去找配置分享入口
      if (/^airhand-cfg:\/\//i.test(trimmed) && api.shareConfig) {
        const res = await api.shareConfig.importText(trimmed);
        store.setApp(res.app);
        setImportText("");
        setImportNotice({
          ok: true,
          text: t(res.scandropUpdated ? "shareCfg.importedDrop" : "qr.importShareCfgOk", {
            servers: res.serversImported,
          }),
        });
        return;
      }

      const parsed = parseAnyInvite(trimmed);
      if (!parsed) {
        setImportNotice({ ok: false, text: t("qr.importInvalid") });
        return;
      }
      if (parsed.kind === "server") {
        if (!api.saveServers || !app) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        const list = app.servers ?? (app.server ? [{ name: app.server, addr: app.server, fp: app.serverFp ?? "" }] : []);
        const entry = { name: parsed.name || parsed.addr, addr: parsed.addr, fp: parsed.fp ?? "" };
        const lower = entry.addr.toLowerCase();
        const next = [...list.filter((s) => s.addr.toLowerCase() !== lower), entry];
        const updated = await api.saveServers(next, entry.addr);
        store.setApp(updated);
        setImportText("");
        setImportNotice({ ok: true, text: t("qr.importServerOk") });
        return;
      }
      if (parsed.kind === "webdav") {
        if (!api.webdav) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        const existing = await api.webdav.loadConfig();
        await api.webdav.saveConfig({
          ...existing,
          url: parsed.url,
          username: parsed.username ?? existing.username,
          password: parsed.password ?? existing.password,
          remoteFile: parsed.remoteFile ?? existing.remoteFile,
        });
        setImportText("");
        setImportNotice({ ok: true, text: t("qr.importWebDavOk") });
        return;
      }
      if (parsed.kind === "scandropServer") {
        if (!api.scandrop) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        await api.scandrop.saveUrl(parsed.url);
        setImportText("");
        setImportNotice({ ok: true, text: t("qr.importScanDropOk") });
        return;
      }
      if (parsed.kind === "device") {
        let switchedServer = false;
        if (parsed.server && api.saveServers && app && parsed.server.toLowerCase() !== (app.activeServer || app.server).toLowerCase()) {
          const list = app.servers ?? (app.server ? [{ name: app.server, addr: app.server, fp: app.serverFp ?? "" }] : []);
          const entry = { name: parsed.server, addr: parsed.server, fp: parsed.fp ?? "" };
          const lower = entry.addr.toLowerCase();
          const next = [...list.filter((s) => s.addr.toLowerCase() !== lower), entry];
          const updated = await api.saveServers(next, entry.addr);
          store.setApp(updated);
          switchedServer = true;
        }
        store.patchDraft({
          digits: parsed.code.split(""),
          pairing: parsed.pairing ?? "",
          error: null,
        });
        setImportText("");
        if (switchedServer) {
          setImportNotice({ ok: true, text: t("qr.importDeviceSwitched") });
        } else {
          setImportOpen(false);
          if (online) {
            void openSession(parsed.code, presetSettings(preset, codec), { pairing: parsed.pairing ?? null });
          }
        }
        return;
      }
      setImportNotice({ ok: false, text: t("qr.importInvalid") });
    } catch (ex) {
      setImportNotice({ ok: false, text: problemText(toProblem(ex)) });
    }
  };

  /** 我的设备：用上次的画质连（没记下画质的用默认预设） */
  const openDevice = (d: SavedDevice) => void openSession(d.code, d.quality ?? presetSettings(preset, codec));

  const shareDevice = (d: SavedDevice) => {
    try {
      const uri = formatDeviceInvite({
        code: d.code,
        name: deviceTitle(d),
        server: app?.activeServer || app?.server || null,
        fp: app?.serverFp || null,
      });
      store.openQrModal({
        title: t("qr.deviceTitle", { name: deviceTitle(d) }),
        subtitle: t("qr.deviceSubtitle"),
        uri,
      });
    } catch {
      // invalid code
    }
  };

  const showHostCard = api.kind === "desktop" && !!tray && (tray.showsHost || tray.serviceMode);
  const split = showHostCard || devicesSaved || devices.length > 0;
  const serverShort =
    server.state === "connected"
      ? t("server.short.connected")
      : server.state === "connecting"
        ? t("server.short.connecting")
        : t("server.short.offline");

  return (
    <div className="newtab">
      <div className={`nt-wrap ${split ? "split" : ""}`}>
        <section className="nt-card">
          <div className="nt-head">
            <div className="nt-head-top">
              <div className="hero-icon">
                <IconMonitor size={24} />
              </div>
              <div className={`nt-status-pill ${server.state}`} title={t(server.state === "connected" ? "server.connected" : server.state === "connecting" ? "server.connecting" : "server.disconnected")}>
                <span className={`dot ${server.state === "connected" ? "live" : server.state === "connecting" ? "connecting" : "closed"}`} />
                <span>{serverShort}</span>
              </div>
            </div>
            <h1>{t("connect.title")}</h1>
            <p className="muted">{t("connect.hint")}</p>
          </div>

          <div className="nt-field">
            <div className="nt-label">
              <span>
                {t("connect.code")}
                {known && <span className="nt-known">{t("devices.known", { name: deviceTitle(known) })}</span>}
              </span>
              {code.length > 0 && !busy && (
                <button className="text-btn" onClick={() => (resetDraft(), inputs.current[0]?.focus())}>
                  {t("connect.clear")}
                </button>
              )}
            </div>
            <div
              className={`code-inputs ${error ? "invalid" : ""}`}
              onPaste={(e) => (e.preventDefault(), setFrom(0, e.clipboardData.getData("text")))}
            >
              {digits.map((d, i) => (
                <input
                  key={i}
                  ref={(el) => {
                    inputs.current[i] = el;
                  }}
                  className={`code-box ${d ? "filled" : ""} ${i === 3 ? "gap" : ""}`}
                  value={d}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={1}
                  disabled={busy}
                  aria-label={`${t("connect.code")} ${i + 1}`}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v.length > 1) return setFrom(i, v);
                    if (/^\d$/.test(v)) setFrom(i, v);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Backspace") {
                      e.preventDefault();
                      const next = [...digits];
                      if (next[i]) next[i] = "";
                      else if (i > 0) {
                        next[i - 1] = "";
                        inputs.current[i - 1]?.focus();
                      }
                      store.patchDraft({ digits: next, error: null });
                    } else if (e.key === "Delete") {
                      e.preventDefault();
                      const next = [...digits];
                      next[i] = "";
                      store.patchDraft({ digits: next, error: null });
                    } else if (e.key === "ArrowLeft" && i > 0) inputs.current[i - 1]?.focus();
                    else if (e.key === "ArrowRight" && i < 5) inputs.current[i + 1]?.focus();
                    else if (e.key === "Home") inputs.current[0]?.focus();
                    else if (e.key === "End") inputs.current[5]?.focus();
                    else if (e.key === "Enter") connect();
                  }}
                />
              ))}
            </div>
          </div>

          {showPairing && (
            <div className="nt-field">
              <div className="nt-label">
                <span>{t("connect.pairing")}</span>
              </div>
              <input
                className={`pairing-input ${pairingProblem && !pairingReady ? "invalid" : ""}`}
                value={pairing}
                inputMode="numeric"
                autoComplete="off"
                maxLength={7}
                placeholder="000 000"
                disabled={busy}
                aria-label={t("connect.pairing")}
                autoFocus={!!pairingProblem}
                onChange={(e) => store.patchDraft({ pairing: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") connect();
                }}
              />
              <div className="preset-desc muted small">{t("connect.pairingHint")}</div>
            </div>
          )}

          <div className="nt-field">
            <div className="nt-label">
              <span>{t("connect.quality")}</span>
            </div>
            <div className="segmented wrap presets">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  className={preset === p.id ? "active" : ""}
                  title={presetDesc(p.id)}
                  onClick={() => store.patchDraft({ preset: p.id })}
                  disabled={busy}
                >
                  {presetName(p.id)}
                </button>
              ))}
            </div>
            <div className="preset-desc muted small">
              {presetDesc(preset)} · {t("connect.prefer", { codec: CODEC_LABEL[codec] })}
            </div>
          </div>

          {error && (
            <div className="error-box" role="alert">
              <IconWarn size={15} />
              <span>{problemText(error)}</span>
            </div>
          )}
          {/* 连不上服务器：说明为什么连接按钮不能点（会自动重试，重试期间也留着） */}
          {!online && serverProblem && (
            <div className="error-box soft" role="status">
              <span className={`dot ${server.state === "connecting" ? "connecting" : "closed"}`} />
              <span>
                {problemText(serverProblem)}
                <span className="muted small block">
                  {t(server.state === "connecting" ? "server.retrying" : "server.retryLater")}
                </span>
              </span>
            </div>
          )}

          <button className="primary-btn" disabled={!ready || busy || !online} onClick={connect}>
            {busy ? <span className="spinner" /> : <IconBolt size={18} />}
            <span>{busy ? t("connect.busy") : !online ? t("connect.waitServer") : t("connect.go")}</span>
          </button>

          <div className="nt-tools">
            <button
              type="button"
              className={`chip-btn ${importOpen ? "accent" : ""}`}
              onClick={() => {
                setImportOpen((v) => !v);
                setImportNotice(null);
              }}
            >
              <IconQr size={13} />
              <span>{t("qr.importBtn")}</span>
            </button>
            {api.hostShareInfo && (
              <button type="button" className="chip-btn" onClick={() => void openHostQr()}>
                <IconQr size={13} />
                <span>{t("qr.shareHostBtn")}</span>
              </button>
            )}
          </div>

          {!importOpen && importNotice && (
            <div className={`wd-status ${importNotice.ok ? "ok" : "err"}`}>{importNotice.text}</div>
          )}

          {importOpen && (
            <div className="nt-import-bar">
              <div className="nt-import-row">
                <input
                  className="sp-input mono"
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder={t("qr.importPlaceholderAll")}
                  spellCheck={false}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void applyImport();
                  }}
                />
                <button type="button" className="chip-btn" onClick={() => void pasteImportText()}>
                  {t("qr.paste")}
                </button>
                <button
                  type="button"
                  className="chip-btn accent"
                  disabled={!importText.trim()}
                  onClick={() => void applyImport()}
                >
                  {t("qr.importApply")}
                </button>
              </div>
              {importNotice && (
                <div className={`wd-status ${importNotice.ok ? "ok" : "err"}`}>{importNotice.text}</div>
              )}
            </div>
          )}
        </section>

        <div className="nt-side">
          {showHostCard && <ThisPcCard onShowQr={() => void openHostQr()} />}
          <MyDevices
            onOpen={openDevice}
            onShare={shareDevice}
            disabled={busy || !online}
            maxItems={4}
            onViewAll={() => store.setNavPage("devices")}
          />
        </div>
      </div>
    </div>
  );
}

/** 桌面端右侧顶部的「本机被控端」状态卡：一眼看到本机控制码、配对码、快捷二维码、文件快传与被控设置 */
function ThisPcCard({ onShowQr }: { onShowQr: () => void }) {
  const t = useT();
  const app = useStore((s) => s.app);
  const tray = useStore((s) => s.tray);
  const [revealPairing, setRevealPairing] = useState(false);

  if (!tray) return null;

  const hostState = tray.serviceMode && !tray.serviceRunning
    ? "offline"
    : tray.hostServer.state === "connected"
      ? "connected"
      : tray.hostServer.state === "connecting"
        ? "connecting"
        : "offline";

  const statusText =
    tray.serviceMode && !tray.serviceRunning
      ? t("hostCard.serviceStopped")
      : tray.serviceMode && tray.serviceElsewhere
        ? t("hostCard.serviceElsewhere")
        : hostState === "connected"
          ? t("hostCard.online")
          : hostState === "connecting"
            ? t("hostCard.connecting")
            : t("hostCard.offline");

  const controlledName = tray.controllerNames?.[0]?.trim() || `${tray.controllerCount}`;

  return (
    <section className="nt-host-card">
      <div className="nt-host-head">
        <div className="nt-host-title">
          <IconMonitor size={15} />
          <span>{t("hostCard.title")}</span>
          {app?.hostname && <span className="nt-host-name">{app.hostname}</span>}
        </div>
        <div className={`nt-status-pill ${hostState}`}>
          <span className={`dot ${hostState === "connected" ? "live" : hostState === "connecting" ? "connecting" : "closed"}`} />
          <span>{statusText}</span>
        </div>
      </div>

      {tray.serviceMode && !tray.serviceRunning ? (
        <div className="nt-host-body">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void api.tray?.action("start_service")}>
            {t("tray.startService")}
          </button>
        </div>
      ) : (
        <div className="nt-host-body">
          <div className="nt-host-codes">
            <div className="nt-host-metric">
              <span className="nt-host-metric-label">{t("hostCard.code")}</span>
              <div className="nt-host-metric-val">
                <code className="nt-host-code">
                  {tray.hostCode !== null ? formatCode6(tray.hostCode) : "— — —"}
                </code>
                {tray.hostCode !== null && <CopyButton text={String(tray.hostCode).padStart(6, "0")} />}
              </div>
            </div>

            {tray.showsHost && (
              <div className="nt-host-metric">
                <span className="nt-host-metric-label">
                  {t("hostCard.pairing")}
                  {tray.paired > 0 && <span className="nt-host-paired-count"> · {t("tray.pairedReady", { count: tray.paired })}</span>}
                </span>
                <div className="nt-host-metric-val">
                  {tray.pairingLocked ? (
                    <>
                      <span className="badge err">{t("tray.pairingLocked")}</span>
                      <button
                        type="button"
                        className="chip-btn accent"
                        onClick={() => void api.tray?.action("new_pairing")}
                      >
                        {t("tray.newPairing")}
                      </button>
                    </>
                  ) : tray.pairing ? (
                    tray.paired === 0 || revealPairing ? (
                      <>
                        <code className="nt-host-code secondary">{formatCode6(tray.pairing)}</code>
                        <CopyButton text={tray.pairing} />
                        {tray.paired > 0 && (
                          <button type="button" className="chip-btn" onClick={() => setRevealPairing(false)}>
                            {t("hostCard.hidePairing")}
                          </button>
                        )}
                      </>
                    ) : (
                      <button type="button" className="chip-btn" onClick={() => setRevealPairing(true)}>
                        <IconEye size={13} />
                        <span>{t("hostCard.showPairing")}</span>
                      </button>
                    )
                  ) : (
                    <span className="muted small">—</span>
                  )}
                </div>
              </div>
            )}
          </div>

          {tray.controllerCount > 0 && (
            <div className="nt-host-live-bar">
              <span className="dot live" />
              <span className="nt-host-live-text">
                {t("hostCard.controlledBy", {
                  name: tray.controllerCount > 1 ? `${controlledName} +${tray.controllerCount - 1}` : controlledName,
                })}
              </span>
              {api.scandrop && (
                <button
                  type="button"
                  className="chip-btn accent"
                  onClick={() => void api.scandrop?.openWindow().catch(() => {})}
                >
                  <IconDrop size={12} />
                  <span>{t("hostCard.sendFiles")}</span>
                </button>
              )}
            </div>
          )}

          <div className="nt-host-actions">
            {tray.hostCode !== null && (
              <button type="button" className="btn btn-sm" onClick={onShowQr}>
                <IconQr size={13} />
                <span>{t("qr.shareHostBtn")}</span>
              </button>
            )}
            {api.scandrop && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void api.scandrop?.openWindow().catch(() => {})}
              >
                <IconDrop size={13} />
                <span>{t("titlebar.drop")}</span>
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => store.openSettings("host")}>
              <IconSettings size={13} />
              <span>{t("hostCard.manage")}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** 超过这么多台时显示搜索框 */
const SEARCH_FROM = 7;

/** 我的设备：连接过的电脑，最近连过的在前面。点一下就连；可以重命名、移除（能撤销） */
export function MyDevices({
  onOpen,
  onShare,
  disabled,
  maxItems,
  onViewAll,
}: {
  onOpen: (d: SavedDevice) => void;
  onShare: (d: SavedDevice) => void;
  disabled: boolean;
  maxItems?: number;
  onViewAll?: () => void;
}) {
  const t = useT();
  const devices = useStore((s) => s.devices);
  const saved = useStore((s) => s.devicesSaved);
  const sessions = useStore((s) => s.sessions);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [removed, setRemoved] = useState<SavedDevice | null>(null);

  // 撤销的机会只保留一会儿
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), 6000);
    return () => clearTimeout(timer);
  }, [removed]);

  if (devices.length === 0 && !removed) {
    // 第一次用：告诉用户连过的电脑会出现在这里
    return saved ? (
      <section className="nt-devices nt-devices-panel is-empty">
        <div className="section-title">
          <span>
            <IconMonitor size={14} />
            {t("devices.title")}
            <span className="count">0</span>
          </span>
        </div>
        <div className="nt-empty-card">
          <div className="nt-empty-icon">
            <IconMonitor size={24} />
          </div>
          <p className="nt-empty muted small">{t("devices.empty")}</p>
        </div>
      </section>
    ) : null;
  }
  const open = new Map(sessions.map((s) => [s.code, s]));
  const filtered = devices.filter((d) => matchDevice(d, query));
  const shown = maxItems && !query.trim() ? filtered.slice(0, maxItems) : filtered;
  const hasMore = !!maxItems && !query.trim() && filtered.length > maxItems;

  return (
    <section className="nt-devices nt-devices-panel">
      <div className="section-title">
        <span>
          <IconMonitor size={14} />
          {maxItems ? t("nav.recentDevices") : t("devices.title")}
          <span className="count">{devices.length}</span>
        </span>
        {onViewAll && devices.length > 0 ? (
          <button type="button" className="text-btn" onClick={onViewAll}>
            {t("nav.viewAllDevices", { count: devices.length })}
          </button>
        ) : devices.length >= SEARCH_FROM || !maxItems ? (
          <label className="nt-search">
            <IconSearch size={14} />
            <input
              value={query}
              placeholder={t("devices.search")}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            />
          </label>
        ) : (
          <span className="small">{t(saved ? "devices.hint" : "devices.hintWeb")}</span>
        )}
      </div>

      {removed && (
        <div className="undo-bar" role="status">
          <span>{t("devices.removed", { name: deviceTitle(removed) })}</span>
          <button
            className="text-btn"
            onClick={() => {
              restoreDevice(removed);
              setRemoved(null);
            }}
          >
            {t("devices.undo")}
          </button>
        </div>
      )}

      <div className="device-list">
        {shown.map((d) => (
          <DeviceItem
            key={d.code}
            d={d}
            session={open.get(d.code)}
            disabled={disabled}
            editing={editing === d.code}
            onOpen={() => onOpen(d)}
            onShare={() => onShare(d)}
            onEdit={(on) => setEditing(on ? d.code : null)}
            onForget={() => {
              forgetDevice(d.code);
              setRemoved(d);
            }}
          />
        ))}
      </div>
      {shown.length === 0 && <p className="nt-empty muted small">{t("devices.noMatch")}</p>}
      {hasMore && onViewAll && (
        <button type="button" className="btn btn-sm" style={{ alignSelf: "flex-start" }} onClick={onViewAll}>
          {t("nav.viewAllDevices", { count: devices.length })}
        </button>
      )}
    </section>
  );
}

function DeviceItem({
  d,
  session,
  disabled,
  editing,
  onOpen,
  onShare,
  onEdit,
  onForget,
}: {
  d: SavedDevice;
  /** 已经打开的标签（点一下就切过去） */
  session: RemoteSession | undefined;
  disabled: boolean;
  editing: boolean;
  onOpen: () => void;
  onShare: () => void;
  onEdit: (on: boolean) => void;
  onForget: () => void;
}) {
  const t = useT();
  useSession(session);
  const title = deviceTitle(d);
  // 打开着的可以随时切过去；其余的要等服务器连上、没有正在进行的连接
  const off = disabled && !session;
  const status = session
    ? session.state === "live"
      ? t("devices.open")
      : sessionStateText(session)
    : relativeTime(d.lastUsed, Date.now(), getLang() === "zh" ? "zh-CN" : "en");
  const p = d.quality ? matchPreset(d.quality) : null;
  const finish = (value: string | null) => {
    if (value !== null) renameDevice(d.code, value);
    onEdit(false);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`device-item ${session ? "open" : ""} ${off ? "disabled" : ""} ${editing ? "editing" : ""}`}
      title={[title !== d.name && d.name, d.os, fmtCode(d.code)].filter(Boolean).join(" · ")}
      onClick={() => !off && !editing && onOpen()}
      onKeyDown={(e) => e.key === "Enter" && !off && !editing && onOpen()}
    >
      <span className="avatar" data-os={osKey(d.os)}>{title.slice(0, 1).toUpperCase()}</span>
      <span className="device-meta">
        {editing ? (
          <input
            className="device-rename"
            autoFocus
            defaultValue={title}
            maxLength={60}
            onClick={(e) => e.stopPropagation()}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") finish(e.currentTarget.value);
              else if (e.key === "Escape") finish(null);
            }}
            onBlur={(e) => finish(e.currentTarget.value)}
          />
        ) : (
          <span className="device-name">{title}</span>
        )}
        <span className="device-sub">
          {session && <span className={`dot ${session.state}`} />}
          {fmtCode(d.code)}
          {status && ` · ${status}`}
          {!session && d.quality && ` · ${p ? presetName(p) : t("connect.customQuality")}`}
        </span>
      </span>
      {!editing && (
        <span className="device-actions">
          <button
            className="icon-btn subtle"
            title={t("qr.shareDevice")}
            onClick={(e) => {
              e.stopPropagation();
              onShare();
            }}
          >
            <IconQr size={13} />
          </button>
          <button
            className="icon-btn subtle"
            title={t("devices.rename")}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(true);
            }}
          >
            <IconPencil size={13} />
          </button>
          <button
            className="icon-btn subtle"
            title={t("devices.forget")}
            onClick={(e) => {
              e.stopPropagation();
              onForget();
            }}
          >
            <IconClose size={13} />
          </button>
        </span>
      )}
    </div>
  );
}

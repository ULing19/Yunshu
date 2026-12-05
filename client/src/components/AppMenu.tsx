// 标签栏右侧的两个按钮：
// * 服务器状态（ServerIndicator）：一直写着在线 / 连接中 / 离线，点开是服务器的详情，弹出层就在它下面；
// * 设置（SettingsButton）：本机名称、语言、配置文件、更新（桌面版）、切换为被控端、快捷键说明。
//   找到了新版本时齿轮上有个小点。
//
// 以前主菜单在最左边的 Logo 上：macOS 上和系统的红绿灯按钮挤在一起，点服务器状态也会在最左边弹出菜单。
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import {
  api,
  toProblem,
  type BackupEntry,
  type RemoteProfileSummary,
  type SyncSelection,
  type TraySnapshot,
  type UpdateChannel,
  type UpdateStatus,
  type WebDavConfig,
} from "../lib/api";
import { applyWebDavSyncResult, focusActive, refreshWebDavPeriodicSync, requestToHost } from "../lib/actions";
import { setLang, t, useLang, useT, type Lang } from "../lib/i18n";
import { problemText, updateProblemText } from "../lib/messages";
import { formatWebDavInvite, parseAnyInvite } from "../lib/qrInvite";
import { exportFrontendPrefs, serverStatus, store, useStore } from "../lib/store";
import {
  IconCheck,
  IconChevron,
  IconCloud,
  IconCloudDownload,
  IconCloudUpload,
  IconCopy,
  IconFileText,
  IconKeyboard,
  IconMonitor,
  IconQr,
  IconRefresh,
  IconServer,
  IconSettings,
  IconSparkle,
  IconSwap,
  IconWarn,
} from "./Icons";
import { Logo } from "./Logo";
import { Popover } from "./Popover";
import { QrMatrixSvg } from "./QrModal";

/** 弹出层的开关：关掉后键盘回到远程画面 */
function useMenu() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    focusActive();
  }, []);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  return { open, close, toggle };
}

// ───────────────────────── 设置 ─────────────────────────

export function SettingsButton() {
  const t = useT();
  const { open, close, toggle } = useMenu();
  // 找到了新版本：齿轮上一个小点，提示里写着版本号
  const update = useStore((s) => (s.update?.enabled && s.update.state === "available" ? s.update.release.version : null));
  const title = update ? `${t("menu.title")} · ${t("update.badge", { version: update })}` : t("menu.title");
  return (
    <div className="menu-anchor">
      <button
        className={`title-btn ${open ? "on" : ""}`}
        title={title}
        aria-label={title}
        aria-expanded={open}
        onClick={toggle}
      >
        <IconSettings size={17} />
        {update && <span className="title-dot" />}
      </button>
      {open && <AppMenu onClose={close} />}
    </div>
  );
}

function useTraySnapshot(): TraySnapshot | null {
  const [snap, setSnap] = useState<TraySnapshot | null>(null);
  useEffect(() => {
    const tray = api.tray;
    if (!tray) return;
    let alive = true;
    void tray.state().then((s) => {
      if (alive) setSnap(s);
    });
    const off = tray.onChanged((s) => setSnap(s));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return snap;
}

function formatHostCode(code: number): string {
  const s = String(code).padStart(6, "0");
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

function ShareConfigPanel() {
  const t = useT();
  const sc = api.shareConfig;
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  if (!sc) return null;

  const onExport = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const text = await sc.exportText();
      await navigator.clipboard.writeText(text);
      setNotice({ ok: true, text: t("shareCfg.exported") });
    } catch (e) {
      setNotice({ ok: false, text: problemText(toProblem(e)) });
    } finally {
      setBusy(false);
    }
  };

  const onImport = async () => {
    if (!raw.trim()) {
      setNotice({ ok: false, text: t("shareCfg.needText") });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await sc.importText(raw);
      store.setApp(res.app);
      setRaw("");
      setNotice({
        ok: true,
        text: t(res.scandropUpdated ? "shareCfg.importedDrop" : "shareCfg.imported", {
          servers: res.serversImported,
        }),
      });
    } catch (e) {
      setNotice({ ok: false, text: problemText(toProblem(e)) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="am-subpanel">
      <div className="muted small">{t("shareCfg.safeNote")}</div>
      <div className="am-btn-row">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void onExport()}>
          <IconCopy size={13} />
          <span>{t("shareCfg.export")}</span>
        </button>
      </div>
      <textarea
        className="am-textarea"
        rows={3}
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        placeholder={t("shareCfg.placeholder")}
      />
      <div className="am-btn-row">
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || !raw.trim()} onClick={() => void onImport()}>
          <span>{t("shareCfg.import")}</span>
        </button>
      </div>
      {notice && <div className={`small ${notice.ok ? "am-ok" : "am-err"}`}>{notice.text}</div>}
    </div>
  );
}

function AppMenu({ onClose }: { onClose: () => void }) {
  const t = useT();
  const app = useStore((s) => s.app);
  const web = api.kind === "web";
  const tray = useTraySnapshot();
  const [proOpen, setProOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [keys, setKeys] = useState(false);
  const [cloud, setCloud] = useState(false);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [floatEnabled, setFloatEnabled] = useState(true);

  useEffect(() => {
    if (!api.scandrop) return;
    let alive = true;
    void api.scandrop.getFloatEnabled().then((v) => {
      if (alive) setFloatEnabled(v);
    });
    return () => {
      alive = false;
    };
  }, []);

  const runTray = (action: string, closeMenu = false) => {
    if (closeMenu) onClose();
    void api.tray?.action(action);
  };

  return (
    <Popover className="app-menu" onClose={onClose}>
      <div className="am-head">
        <Logo size={34} />
        <div className="am-head-text">
          <div className="am-name">Airhand</div>
          <div className="muted small">{t(web ? "menu.versionWeb" : "menu.version", { version: app?.version ?? "—" })}</div>
        </div>
        <LangSwitch />
      </div>

      {/* 本机状态与高频入口（精简清爽：已配对不重复展示配对码，直接提供本机二维码 / 文件快传 / 服务器入口） */}
      <div className="am-group">
        <div className="am-row">
          <span className="am-label am-label-icon">
            <IconMonitor size={14} />
            {t("menu.name")}
          </span>
          <span className="am-value" title={web ? t("menu.nameHintWeb") : (app?.hostname ?? undefined)}>
            {app?.hostname || t("common.thisComputer")}
          </span>
        </div>
        {!web && tray && tray.showsHost && tray.hostCode !== null && (
          <div className="am-row">
            <span className="am-label">{t("tray.hostCode")}</span>
            <span className="am-code-wrap">
              <code className="am-code">{formatHostCode(tray.hostCode)}</code>
              <CopyButton text={String(tray.hostCode).padStart(6, "0")} />
            </span>
          </div>
        )}
        {!web && tray && tray.showsHost && (
          tray.pairingLocked ? (
            <div className="small am-err">{t("tray.pairingLocked")}</div>
          ) : tray.paired > 0 ? (
            <div className="am-row">
              <span className="am-label">{t("tray.pairingCode")}</span>
              <span className="am-value">{t("tray.pairedReady", { count: tray.paired })}</span>
            </div>
          ) : tray.pairing ? (
            <div className="am-row">
              <span className="am-label">{t("tray.pairingCode")}</span>
              <span className="am-code-wrap">
                <code className="am-code">{tray.pairing}</code>
                <CopyButton text={tray.pairing} />
              </span>
            </div>
          ) : null
        )}
        {!web && tray && tray.showsHost && tray.controllerCount > 0 && (
          <div className="am-row">
            <span className="am-label">{t("tray.controllers")}</span>
            <span className="am-value">{t("tray.controllersCount", { count: tray.controllerCount })}</span>
          </div>
        )}
        {!web && tray && (
          <div className="am-btn-row">
            {tray.showsHost && tray.hostCode !== null && (
              <button type="button" className="btn btn-sm" onClick={() => runTray("host_qr", true)}>
                <IconQr size={13} />
                <span>{t("qr.shareHostBtn")}</span>
              </button>
            )}
            {floatEnabled && (
              <button type="button" className="btn btn-sm" onClick={() => runTray("scandrop", true)}>
                {t("tray.scandrop")}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => runTray("server_settings", true)}>
              {t("tray.serverSettings")}
            </button>
          </div>
        )}
      </div>

      {/* 常用开关 */}
      {!web && (tray?.autostart !== null || api.scandrop) && (
        <div className="am-group">
          {tray && tray.autostart !== null && (
            <label className="am-toggle-row">
              <span className="am-label">{t("tray.autostart")}</span>
              <input
                type="checkbox"
                checked={tray.autostart}
                onChange={() => runTray("autostart")}
              />
            </label>
          )}
          {api.scandrop && (
            <label className="am-toggle-row">
              <span className="am-label">{t("scandrop.floatTitle")}</span>
              <input
                type="checkbox"
                checked={floatEnabled}
                onChange={(e) => {
                  const next = e.target.checked;
                  setFloatEnabled(next);
                  void api.scandrop?.setFloatEnabled(next);
                }}
              />
            </label>
          )}
        </div>
      )}

      <UpdateGroup />

      {/* 进阶与同步区（默认折叠：将配置分享、WebDAV 云同步、被控端低频项、配置文件与快捷键统一收拢，消除顶层杂乱） */}
      {!web && (
        <div className="am-actions">
          <button
            className={`am-item ${proOpen ? "open" : ""}`}
            aria-expanded={proOpen}
            onClick={() => setProOpen((p) => !p)}
          >
            <span className="am-item-icon">
              <IconSettings size={16} />
            </span>
            <span className="am-item-text">
              {t("menu.proTitle")}
              <span className="muted small block">{t("menu.proHint")}</span>
            </span>
            <IconChevron size={15} className="am-chevron" />
          </button>

          {proOpen && (
            <div className="am-pro-body">
              {api.shareConfig && (
                <>
                  <button
                    className={`am-item ${shareOpen ? "open" : ""}`}
                    aria-expanded={shareOpen}
                    onClick={() => setShareOpen((v) => !v)}
                  >
                    <span className="am-item-icon">
                      <IconCopy size={16} />
                    </span>
                    <span className="am-item-text">
                      {t("shareCfg.title")}
                      <span className="muted small block">{t("shareCfg.subtitle")}</span>
                    </span>
                    <IconChevron size={15} className="am-chevron" />
                  </button>
                  {shareOpen && <ShareConfigPanel />}
                </>
              )}
              {app?.configPath && (
                <div className="am-row am-stack" title={t("menu.configHint")}>
                  <div className="am-row-line">
                    <span className="am-label am-label-icon">
                      <IconFileText size={14} />
                      {t("menu.config")}
                    </span>
                    <CopyButton text={app.configPath} />
                  </div>
                  <div className="am-path">{breakablePath(app.configPath)}</div>
                </div>
              )}

              {tray && (
                <div className="am-pro-tray">
                  {tray.showsHost && tray.lockOnEnd !== null && (
                    <label className="am-toggle-row">
                      <span className="am-label">{t("tray.lockOnEnd")}</span>
                      <input
                        type="checkbox"
                        checked={tray.lockOnEnd}
                        onChange={() => runTray("lock_on_end")}
                      />
                    </label>
                  )}
                  {tray.showsHost && tray.preventSleep !== null && (
                    <label className="am-toggle-row">
                      <span className="am-label">{t("tray.preventSleep")}</span>
                      <input
                        type="checkbox"
                        checked={tray.preventSleep}
                        onChange={() => runTray("prevent_sleep")}
                      />
                    </label>
                  )}
                  {tray.showsHost && tray.pauseAwdl !== null && (
                    <label className="am-toggle-row">
                      <span className="am-label">{t("tray.pauseAwdl")}</span>
                      <input
                        type="checkbox"
                        checked={tray.pauseAwdl}
                        onChange={() => runTray("pause_awdl")}
                      />
                    </label>
                  )}
                  <div className="am-btn-row">
                    {tray.showsHost && (
                      <>
                        <button type="button" className="btn btn-sm" onClick={() => runTray("new_code")}>
                          {t("tray.newCode")}
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => runTray("new_pairing")}>
                          {t("tray.newPairing")}
                        </button>
                        {tray.paired > 0 && (
                          <button type="button" className="btn btn-sm" onClick={() => runTray("forget_paired")}>
                            {t("tray.forgetPaired", { count: tray.paired })}
                          </button>
                        )}
                        {tray.controllerCount > 0 && (
                          <button type="button" className="btn btn-sm" onClick={() => runTray("kick_all")}>
                            {t("tray.kickAll", { count: tray.controllerCount })}
                          </button>
                        )}
                      </>
                    )}
                    {tray.serviceMode && !tray.serviceRunning && (
                      <button type="button" className="btn btn-sm" onClick={() => runTray("start_service")}>
                        {t("tray.startService")}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {api.webdav && (
                <>
                  <button
                    className={`am-item ${cloud ? "open" : ""}`}
                    aria-expanded={cloud}
                    onClick={() => setCloud((c) => !c)}
                  >
                    <span className="am-item-icon">
                      <IconCloud size={16} />
                    </span>
                    <span className="am-item-text">
                      {t("webdav.title")}
                      <span className="muted small block">{t("webdav.subtitle")}</span>
                    </span>
                    <IconChevron size={15} className="am-chevron" />
                  </button>
                  {cloud && <WebDavPanel />}
                </>
              )}

              <button
                className="am-item"
                onClick={() => {
                  onClose();
                  requestToHost();
                }}
              >
                <span className="am-item-icon">
                  <IconSwap size={16} />
                </span>
                <span className="am-item-text">
                  {t("menu.toHost")}
                  <span className="muted small block">{t("menu.toHostHint")}</span>
                </span>
              </button>

              <button className={`am-item ${keys ? "open" : ""}`} aria-expanded={keys} onClick={() => setKeys((k) => !k)}>
                <span className="am-item-icon">
                  <IconKeyboard size={16} />
                </span>
                <span className="am-item-text">
                  {t("menu.shortcuts")}
                  <span className="muted small block">{t("menu.shortcutsHint")}</span>
                </span>
                <IconChevron size={15} className="am-chevron" />
              </button>
              {keys && (
                <div className="am-keys">
                  <Keys keys={["Ctrl", "T"]}>{t("shortcut.newTab")}</Keys>
                  <Keys keys={["Ctrl", "W"]}>{t("shortcut.closeTab")}</Keys>
                  <Keys keys={["Ctrl", "Tab"]}>{t("shortcut.nextTab")}</Keys>
                  <Keys keys={["Ctrl", "1~9"]}>{t("shortcut.nthTab")}</Keys>
                  <Keys keys={["Ctrl", "Shift", "T"]}>{t("shortcut.reopen")}</Keys>
                </div>
              )}

              {api.tray && (
                <div className="am-btn-row am-quit-row">
                  {confirmQuit ? (
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => runTray("quit", true)}>
                      {t("tray.quitConfirm")}
                    </button>
                  ) : (
                    <button type="button" className="btn btn-sm" onClick={() => setConfirmQuit(true)}>
                      {t("tray.quit")}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Popover>
  );
}

// ───────────────────────── WebDAV 云同步 ─────────────────────────

const EMPTY_WEBDAV: WebDavConfig = {
  url: "",
  username: "",
  password: "",
  remoteFile: "airhand-sync.json",
  profileId: "",
  autoSync: false,
  autoSyncIntervalMin: 30,
  backupRetention: 5,
  syncDevices: true,
  syncServer: true,
  syncSettings: true,
  sourceProfile: "__all__",
  lastSyncAt: 0,
  lastSyncStatus: "",
  deletedDevices: {},
};

const SYNC_INTERVAL_OPTIONS = [0, 5, 15, 30, 60, 360, 1440] as const;

function intervalLabel(min: number): string {
  switch (min) {
    case 0:
      return t("webdav.interval.changeOnly");
    case 5:
      return t("webdav.interval.5m");
    case 15:
      return t("webdav.interval.15m");
    case 30:
      return t("webdav.interval.30m");
    case 60:
      return t("webdav.interval.1h");
    case 360:
      return t("webdav.interval.6h");
    case 1440:
      return t("webdav.interval.24h");
    default:
      return t("webdav.interval.customMin", { min });
  }
}

function formatSyncTime(ms: number): string {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function WebDavPanel() {
  const t = useT();
  const dav = api.webdav;
  const [cfg, setCfg] = useState<WebDavConfig>(EMPTY_WEBDAV);
  const [loaded, setLoaded] = useState(false);
  const [profiles, setProfiles] = useState<RemoteProfileSummary[]>([]);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [selectedBackup, setSelectedBackup] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [qrMode, setQrMode] = useState<"none" | "share" | "import">("none");
  const [qrUri, setQrUri] = useState("");
  const [qrImportText, setQrImportText] = useState("");
  const [qrCopied, setQrCopied] = useState(false);
  const autoId = useId();
  const srcId = useId();
  const snapId = useId();
  const intervalId = useId();
  const retentionId = useId();

  useEffect(() => {
    if (!dav) return;
    let alive = true;
    void dav.loadConfig().then((c) => {
      if (!alive) return;
      setCfg(c);
      setLoaded(true);
      if (c.url.trim()) {
        void dav.test(c).then(
          (res) => {
            if (!alive) return;
            setProfiles(res.profiles);
            setBackups(res.backups);
          },
          () => {},
        );
      }
    });
    return () => {
      alive = false;
    };
  }, [dav]);

  if (!dav) return null;

  const patch = (p: Partial<WebDavConfig>, saveNow = false) => {
    setCfg((prev) => {
      const next = { ...prev, ...p };
      if (saveNow) {
        void dav
          .saveConfig(next)
          .then((saved) => void refreshWebDavPeriodicSync(saved))
          .catch(() => {});
      }
      return next;
    });
  };

  const persistCurrent = async (): Promise<WebDavConfig> => {
    const retention = Math.max(1, Math.min(50, Math.round(Number(cfg.backupRetention) || 5)));
    const normalized: WebDavConfig = {
      ...cfg,
      url: cfg.url.trim(),
      username: cfg.username.trim(),
      remoteFile: cfg.remoteFile.trim() || "airhand-sync.json",
      sourceProfile: cfg.sourceProfile || "__all__",
      backupRetention: retention,
      autoSyncIntervalMin: Math.max(0, Math.round(Number(cfg.autoSyncIntervalMin) || 0)),
    };
    const saved = await dav.saveConfig(normalized);
    setCfg(saved);
    void refreshWebDavPeriodicSync(saved);
    return saved;
  };

  const currentSelection = (c: WebDavConfig, includeBackupFile = false): SyncSelection => ({
    sourceProfile: c.sourceProfile || "__all__",
    syncDevices: c.syncDevices,
    syncServer: c.syncServer,
    syncSettings: c.syncSettings,
    backupFile: includeBackupFile && selectedBackup ? selectedBackup : null,
  });

  const runAction = async (kind: "test" | "backup" | "restore" | "sync") => {
    if (busy) return;
    if (!cfg.url.trim()) {
      setNotice({ ok: false, text: t("webdav.needUrl") });
      return;
    }
    if ((kind === "restore" || kind === "sync") && !cfg.syncDevices && !cfg.syncServer && !cfg.syncSettings) {
      setNotice({ ok: false, text: t("webdav.needScope") });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const saved = await persistCurrent();
      if (kind === "test") {
        const res = await dav.test(saved);
        setProfiles(res.profiles);
        setBackups(res.backups);
        if (selectedBackup && !res.backups.some((b) => b.fileName === selectedBackup)) {
          setSelectedBackup("");
        }
        setNotice({
          ok: true,
          text:
            res.profiles.length > 0
              ? t("webdav.testOk", { count: res.profiles.length, backups: res.backups.length + 1 })
              : t("webdav.testEmpty"),
        });
      } else if (kind === "backup") {
        const res = await dav.backup(exportFrontendPrefs());
        setProfiles(res.profiles);
        setBackups(res.backups);
        setCfg((prev) => ({ ...prev, lastSyncAt: res.syncedAt, lastSyncStatus: "ok" }));
        setNotice({
          ok: true,
          text: t("webdav.backupOk", { count: res.profiles.length, backups: res.backups.length + 1 }),
        });
      } else if (kind === "restore") {
        const res = await dav.restore(currentSelection(saved, true), exportFrontendPrefs());
        await applyWebDavSyncResult(res);
        setProfiles(res.profiles);
        setBackups(res.backups);
        setCfg((prev) => ({ ...prev, lastSyncAt: res.syncedAt, lastSyncStatus: "ok" }));
        setNotice({ ok: true, text: t("webdav.restoreOk") });
      } else {
        const res = await dav.sync(currentSelection(saved, false), exportFrontendPrefs());
        await applyWebDavSyncResult(res);
        setProfiles(res.profiles);
        setBackups(res.backups);
        setCfg((prev) => ({ ...prev, lastSyncAt: res.syncedAt, lastSyncStatus: "ok" }));
        setNotice({ ok: true, text: t("webdav.syncOk", { count: res.profiles.length }) });
      }
    } catch (ex) {
      setNotice({ ok: false, text: problemText(toProblem(ex)) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wd-panel">
      <label className="sp-input-group">
        <span className="am-label">{t("webdav.url")}</span>
        <input
          className="sp-input mono"
          type="text"
          value={cfg.url}
          disabled={!loaded || busy}
          placeholder={t("webdav.urlPlaceholder")}
          spellCheck={false}
          onChange={(e) => patch({ url: e.target.value })}
        />
      </label>
      <div className="wd-grid-2">
        <label className="sp-input-group">
          <span className="am-label">{t("webdav.username")}</span>
          <input
            className="sp-input"
            type="text"
            value={cfg.username}
            disabled={!loaded || busy}
            spellCheck={false}
            onChange={(e) => patch({ username: e.target.value })}
          />
        </label>
        <label className="sp-input-group">
          <span className="am-label">{t("webdav.password")}</span>
          <input
            className="sp-input"
            type="password"
            value={cfg.password}
            disabled={!loaded || busy}
            onChange={(e) => patch({ password: e.target.value })}
          />
        </label>
      </div>
      <label className="sp-input-group">
        <span className="am-label">{t("webdav.remoteFile")}</span>
        <input
          className="sp-input mono"
          type="text"
          value={cfg.remoteFile}
          disabled={!loaded || busy}
          spellCheck={false}
          onChange={(e) => patch({ remoteFile: e.target.value })}
        />
      </label>

      <div className="wd-switch-row" title={t("webdav.autoSyncHint")}>
        <label className="wd-switch-label" htmlFor={autoId}>
          <span>{t("webdav.autoSync")}</span>
          <span className="am-hint">{t("webdav.autoSyncHint")}</span>
        </label>
        <input
          id={autoId}
          type="checkbox"
          className="switch"
          checked={cfg.autoSync}
          disabled={!loaded || busy}
          onChange={(e) => patch({ autoSync: e.target.checked }, true)}
        />
      </div>

      <div className="wd-grid-2">
        <label className="sp-input-group" htmlFor={intervalId}>
          <span className="am-label">{t("webdav.autoSyncInterval")}</span>
          <select
            id={intervalId}
            className="sp-input wd-select"
            value={cfg.autoSyncIntervalMin}
            disabled={!loaded || busy || !cfg.autoSync}
            onChange={(e) => patch({ autoSyncIntervalMin: Number(e.target.value) }, true)}
          >
            {SYNC_INTERVAL_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {intervalLabel(m)}
              </option>
            ))}
          </select>
        </label>
        <label className="sp-input-group" htmlFor={retentionId} title={t("webdav.backupRetentionHint")}>
          <span className="am-label">{t("webdav.backupRetention")}</span>
          <input
            id={retentionId}
            className="sp-input mono"
            type="number"
            min={1}
            max={50}
            value={cfg.backupRetention}
            disabled={!loaded || busy}
            onChange={(e) => {
              const v = Math.max(1, Math.min(50, Number(e.target.value) || 1));
              patch({ backupRetention: v });
            }}
            onBlur={() => patch({ backupRetention: Math.max(1, Math.min(50, cfg.backupRetention || 1)) }, true)}
          />
        </label>
      </div>

      <label className="sp-input-group" htmlFor={srcId}>
        <span className="am-label">{t("webdav.sourceProfile")}</span>
        <select
          id={srcId}
          className="sp-input wd-select"
          value={cfg.sourceProfile || "__all__"}
          disabled={!loaded || busy}
          onChange={(e) => patch({ sourceProfile: e.target.value }, true)}
        >
          <option value="__all__">{t("webdav.sourceAll")}</option>
          {profiles.map((p) => (
            <option key={p.profileId} value={p.profileId}>
              {t("webdav.profileItem", {
                name: p.isSelf ? `${p.deviceName} · ${t("webdav.profileSelf")}` : p.deviceName,
                platform: p.platform || "unknown",
                count: p.deviceCount,
              })}
            </option>
          ))}
        </select>
      </label>

      {backups.length > 0 && (
        <label className="sp-input-group" htmlFor={snapId}>
          <span className="am-label">{t("webdav.restoreVersion")}</span>
          <select
            id={snapId}
            className="sp-input wd-select"
            value={selectedBackup}
            disabled={!loaded || busy}
            onChange={(e) => setSelectedBackup(e.target.value)}
          >
            <option value="">{t("webdav.versionLatest")}</option>
            {backups.map((b) => (
              <option key={b.fileName} value={b.fileName}>
                {t("webdav.versionItem", {
                  time: formatSyncTime(b.createdAt) || b.fileName,
                  name: b.deviceName || b.platform || "—",
                  count: b.profileCount,
                })}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="wd-scope">
        <div className="am-label">{t("webdav.scope")}</div>
        <label className="wd-check">
          <input
            type="checkbox"
            checked={cfg.syncDevices}
            disabled={!loaded || busy}
            onChange={(e) => patch({ syncDevices: e.target.checked }, true)}
          />
          <span>{t("webdav.scopeDevices")}</span>
        </label>
        <label className="wd-check">
          <input
            type="checkbox"
            checked={cfg.syncServer}
            disabled={!loaded || busy}
            onChange={(e) => patch({ syncServer: e.target.checked }, true)}
          />
          <span>{t("webdav.scopeServer")}</span>
        </label>
        <label className="wd-check">
          <input
            type="checkbox"
            checked={cfg.syncSettings}
            disabled={!loaded || busy}
            onChange={(e) => patch({ syncSettings: e.target.checked }, true)}
          />
          <span>{t("webdav.scopeSettings")}</span>
        </label>
      </div>

      <div className="wd-actions">
        <button type="button" className="chip-btn" disabled={!loaded || busy} onClick={() => void runAction("test")}>
          <IconRefresh size={13} className={busy ? "spin" : undefined} />
          <span>{t("webdav.test")}</span>
        </button>
        <button type="button" className="chip-btn" disabled={!loaded || busy} onClick={() => void runAction("backup")}>
          <IconCloudUpload size={13} />
          <span>{t("webdav.backup")}</span>
        </button>
        <button type="button" className="chip-btn" disabled={!loaded || busy} onClick={() => void runAction("restore")}>
          <IconCloudDownload size={13} />
          <span>{t("webdav.restore")}</span>
        </button>
        <button
          type="button"
          className="chip-btn accent"
          disabled={!loaded || busy}
          onClick={() => void runAction("sync")}
        >
          <IconCloud size={13} />
          <span>{busy ? t("webdav.busy") : t("webdav.sync")}</span>
        </button>
      </div>

      <div className="wd-qr-row">
        <button
          type="button"
          className={`chip-btn ${qrMode === "share" ? "accent" : ""}`}
          disabled={!loaded || busy}
          onClick={() => {
            if (qrMode === "share") {
              setQrMode("none");
              return;
            }
            if (!cfg.url.trim()) {
              setNotice({ ok: false, text: t("qr.webdavNeedUrl") });
              return;
            }
            try {
              const uri = formatWebDavInvite({
                url: cfg.url,
                username: cfg.username,
                password: cfg.password,
                remoteFile: cfg.remoteFile,
              });
              setQrUri(uri);
              setQrCopied(false);
              setQrMode("share");
              setNotice(null);
            } catch {
              setNotice({ ok: false, text: t("qr.webdavNeedUrl") });
            }
          }}
        >
          <IconQr size={13} />
          <span>{t("qr.webdavShare")}</span>
        </button>
        <button
          type="button"
          className={`chip-btn ${qrMode === "import" ? "accent" : ""}`}
          disabled={!loaded || busy}
          onClick={() => {
            setQrMode((m) => (m === "import" ? "none" : "import"));
            setNotice(null);
          }}
        >
          <span>{t("qr.webdavImport")}</span>
        </button>
      </div>

      {qrMode === "share" && qrUri && (
        <div className="wd-qr-box">
          <div className="sp-qr-box">
            <QrMatrixSvg text={qrUri} size={160} />
          </div>
          <div className="sp-addr mono qr-modal-uri">{qrUri}</div>
          <div className="qr-modal-warn small">{t("qr.webdavWarning")}</div>
          <button
            type="button"
            className="chip-btn accent"
            onClick={() => {
              void navigator.clipboard.writeText(qrUri).then(() => setQrCopied(true));
            }}
          >
            {qrCopied ? <IconCheck size={13} /> : <IconCopy size={13} />}
            <span>{t(qrCopied ? "qr.copied" : "qr.copyUri")}</span>
          </button>
        </div>
      )}

      {qrMode === "import" && (
        <div className="nt-import-row">
          <input
            className="sp-input mono"
            type="text"
            value={qrImportText}
            placeholder="airhand://webdav?url=..."
            spellCheck={false}
            onChange={(e) => setQrImportText(e.target.value)}
          />
          <button
            type="button"
            className="chip-btn accent"
            disabled={!qrImportText.trim()}
            onClick={() => {
              const parsed = parseAnyInvite(qrImportText);
              if (!parsed || parsed.kind !== "webdav") {
                setNotice({ ok: false, text: t("qr.importInvalid") });
                return;
              }
              patch(
                {
                  url: parsed.url,
                  username: parsed.username ?? cfg.username,
                  password: parsed.password ?? cfg.password,
                  remoteFile: parsed.remoteFile ?? cfg.remoteFile,
                },
                true,
              );
              setQrImportText("");
              setQrMode("none");
              setNotice({ ok: true, text: t("qr.importWebDavOk") });
            }}
          >
            {t("qr.importApply")}
          </button>
        </div>
      )}

      {notice && (
        <div className={`wd-status ${notice.ok ? "ok" : "err"}`} role={notice.ok ? "status" : "alert"}>
          {notice.text}
        </div>
      )}
      {cfg.lastSyncAt > 0 && (
        <div className="am-hint">{t("webdav.lastSync", { time: formatSyncTime(cfg.lastSyncAt) })}</div>
      )}
      <div className="am-hint">{t("webdav.securityHint")}</div>
    </div>
  );
}

// ───────────────────────── 自动更新 ─────────────────────────

const CHANNELS: UpdateChannel[] = ["stable", "prerelease"];

/**
 * 自动更新（桌面版，有更新源的构建才有）：现在怎么样、一个按钮（检查 / 更新 / 重试）、更新通道、自动检查。
 * 检查、下载、安装都在 Rust 里（托盘菜单里也有同样的选项），这里只显示和转达
 */
function UpdateGroup() {
  const t = useT();
  const u = useStore((s) => s.update);
  const updates = api.updates;
  const autoId = useId();
  if (!u?.enabled || !updates) return null;
  const release = "release" in u ? u.release : null;
  const pct = u.state === "downloading" && u.total > 0 ? Math.min(100, Math.floor((u.received * 100) / u.total)) : 0;
  const showRestartHint = u.canInstall && (u.state === "available" || (u.state === "failed" && release));
  return (
    <div className="am-group">
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label am-label-icon">
            <IconSparkle size={14} />
            {t("update.title")}
          </span>
          <UpdateButton u={u} />
        </div>
        <div className={`am-update ${u.state}`} role={u.state === "failed" ? "alert" : undefined}>
          <span>{updateStateText(u)}</span>
          {release?.prerelease && <span className="badge warn">{t("update.prereleaseBadge")}</span>}
          {release && (
            <button className="am-link" onClick={() => void updates.openPage()}>
              {t("update.notes")}
            </button>
          )}
        </div>
        {u.state === "downloading" && (
          <div className="am-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${pct}%` }} />
          </div>
        )}
        {showRestartHint && <div className="am-hint">{t("update.restartHint")}</div>}
        {!u.canInstall && release && <div className="am-hint">{t("update.manualHint")}</div>}
      </div>
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label">{t("update.channel")}</span>
          <div className="segmented lang-switch" role="group" aria-label={t("update.channel")}>
            {CHANNELS.map((c) => (
              <button
                key={c}
                className={u.channel === c ? "active" : ""}
                aria-pressed={u.channel === c}
                onClick={() => void updates.setChannel(c)}
              >
                {t(`update.channel.${c}` as const)}
              </button>
            ))}
          </div>
        </div>
        <div className="am-hint">{t(`update.channelHint.${u.channel}` as const)}</div>
      </div>
      <div className="am-row" title={t("update.autoHint")}>
        <label className="am-label" htmlFor={autoId}>
          {t("update.auto")}
        </label>
        <input
          id={autoId}
          type="checkbox"
          className="switch"
          checked={u.autoCheck}
          onChange={(e) => void updates.setAutoCheck(e.target.checked)}
        />
      </div>
    </div>
  );
}

/** 更新现在怎么样了 */
function updateStateText(u: UpdateStatus): string {
  switch (u.state) {
    case "idle":
      return t("update.idle");
    case "checking":
      return t("update.checking");
    case "upToDate":
      return t("update.upToDate");
    case "available":
      return t("update.available", { version: u.release.version });
    case "downloading": {
      const pct = u.total > 0 ? Math.min(100, Math.floor((u.received * 100) / u.total)) : 0;
      return t("update.downloading", { version: u.release.version, pct });
    }
    case "installing":
      return t("update.installing", { version: u.release.version });
    case "failed": {
      const reason = updateProblemText(u.problem);
      return u.release
        ? t("update.failedInstall", { version: u.release.version, reason })
        : t("update.failedCheck", { reason });
    }
  }
}

/** 更新那一行右边的按钮：找到了新版本是"更新"（不能自己装时是"去下载"），没能更新是"重试"，其它时候是"检查更新" */
function UpdateButton({ u }: { u: UpdateStatus }) {
  const t = useT();
  const updates = api.updates;
  if (!updates || u.state === "downloading" || u.state === "installing") return null;
  const release = "release" in u ? u.release : null;
  const manual = !u.canInstall || (u.state === "failed" && u.problem.kind === "noPermission");
  if (release) {
    const label = manual ? t("update.download") : t(u.state === "failed" ? "update.retry" : "update.install");
    return (
      <button className="chip-btn accent" onClick={() => void updates.install()}>
        {label}
      </button>
    );
  }
  return (
    <button className="chip-btn" disabled={u.state === "checking"} onClick={() => void updates.check()}>
      <IconRefresh size={13} className={u.state === "checking" ? "spin" : undefined} />
      <span>{t("update.check")}</span>
    </button>
  );
}

/** 长路径只在分隔符后面换行，不把文件名从中间断开 */
function breakablePath(path: string): ReactNode[] {
  return path.split(/(?<=[\\/])/).map((part, i) => (
    <span key={i}>
      {part}
      <wbr />
    </span>
  ));
}

/** 复制配置文件的路径（复制不了就什么也不做，路径本身也可以选中复制） */
function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <button
      className={`chip-btn ${done ? "done" : ""}`}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(
          () => setDone(true),
          () => {},
        )
      }
    >
      {done ? <IconCheck size={13} /> : <IconCopy size={13} />}
      <span>{t(done ? "menu.copied" : "menu.copy")}</span>
    </button>
  );
}

function Keys({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <>
      <span className="keys">
        {keys.map((k) => (
          <kbd key={k}>{k}</kbd>
        ))}
      </span>
      <span>{children}</span>
    </>
  );
}

/** 每个选项都用它自己的语言书写，看不懂当前语言的人也能找到 */
const LANGS: { id: Lang; label: string }[] = [
  { id: "zh", label: "中文" },
  { id: "en", label: "EN" },
];

export function LangSwitch() {
  const lang = useLang();
  const choose = (l: Lang) => {
    setLang(l);
    // 同步给 Rust 端：托盘菜单、窗口标题、之后产生的提示与错误
    void api.setLanguage(l);
  };
  return (
    <div className="segmented lang-switch" role="group" aria-label="Language / 语言" title="Language / 语言">
      {LANGS.map((l) => (
        <button key={l.id} className={lang === l.id ? "active" : ""} aria-pressed={lang === l.id} onClick={() => choose(l.id)}>
          {l.label}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────── 服务器状态 ─────────────────────────

/** 顶栏已连接远控设备提示：本机被平板/手机远控连接时直接绿点显示，点击打开文件快传悬浮窗 */
export function HostConnectedIndicator() {
  const t = useT();
  const tray = useTraySnapshot();
  if (api.kind === "web" || !tray || !tray.showsHost || tray.controllerCount <= 0) return null;
  const first = tray.controllerNames?.[0]?.trim();
  const name =
    first && tray.controllerCount > 1
      ? `${first} +${tray.controllerCount - 1}`
      : first || `${tray.controllerCount}`;
  return (
    <button
      type="button"
      className="server-ind connected"
      title={t("tray.remoteConnectedTip")}
      onClick={() => void api.tray?.action("scandrop")}
    >
      <span className="dot" />
      <span>{t("tray.remoteConnectedPill", { name })}</span>
    </button>
  );
}

/** 标签栏右侧的服务器状态：一直写着是什么状态；点一下在它下面打开服务器的详情 */
export function ServerIndicator() {
  const t = useT();
  const status = useStore(serverStatus);
  const server = useStore((s) => s.server);
  const app = useStore((s) => s.app);
  const [open, setOpen] = useState(false);
  const [startEditing, setStartEditing] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    setStartEditing(false);
    focusActive();
  }, []);
  const toggle = useCallback(() => {
    setStartEditing(false);
    setOpen((o) => !o);
  }, []);
  useEffect(() => {
    const openForEdit = () => {
      setStartEditing(true);
      setOpen(true);
    };
    void api.takeOpenServerPanel?.().then((yes) => {
      if (yes) openForEdit();
    });
    return api.onOpenServerPanel?.(openForEdit);
  }, []);
  const label = t(`server.${server.state}`);
  return (
    <div className="menu-anchor">
      <button
        className={`server-ind ${status} ${server.state === "connecting" ? "trying" : ""} ${open ? "on" : ""}`}
        title={`${t("server.title")} · ${label}${app && server.state === "connected" ? ` · ${app.server}` : ""}`}
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="dot" />
        <span className="server-ind-text">{t(`server.short.${status}`)}</span>
      </button>
      {open && <ServerPanel onClose={close} initialEditing={startEditing} />}
    </div>
  );
}

function ServerPanel({ onClose, initialEditing }: { onClose: () => void; initialEditing: boolean }) {
  const t = useT();
  const status = useStore(serverStatus);
  const server = useStore((s) => s.server);
  const problem = useStore((s) => s.serverProblem);
  const app = useStore((s) => s.app);
  const canEdit = !!(api.saveServers || api.saveServer);
  const [mode, setMode] = useState<"view" | "edit" | "import" | "share">(initialEditing && canEdit ? "import" : "view");
  const [name, setName] = useState("");
  const [addr, setAddr] = useState(app?.server ?? "");
  const [fp, setFp] = useState(app?.serverFp ?? "");
  const [inviteText, setInviteText] = useState("");
  const [shareUri, setShareUri] = useState("");
  const [shareSvg, setShareSvg] = useState("");
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const nameId = useId();
  const addrId = useId();
  const fpId = useId();

  const profiles = app?.servers ?? (app?.server ? [{ name: app.server, addr: app.server, fp: app.serverFp ?? "" }] : []);

  useEffect(() => {
    if (mode === "view" && app) {
      setAddr(app.server);
      setFp(app.serverFp ?? "");
    }
  }, [app, mode]);

  const persistServers = async (nextList: { name: string; addr: string; fp: string }[], nextActive: string) => {
    if (saving) return;
    setSaving(true);
    setErr(null);
    try {
      const next = api.saveServers
        ? await api.saveServers(nextList, nextActive)
        : api.saveServer
          ? await api.saveServer(nextActive, nextList.find((p) => p.addr === nextActive)?.fp ?? "")
          : null;
      if (next) store.setApp(next);
      setMode("view");
    } catch (ex) {
      setErr(problemText(toProblem(ex)));
    } finally {
      setSaving(false);
    }
  };

  const startManualEdit = (target?: { name: string; addr: string; fp: string }) => {
    setName(target?.name ?? "");
    setAddr(target?.addr ?? "");
    setFp(target?.fp ?? "");
    setErr(null);
    setMode("edit");
  };

  const openShare = async (target: { name: string; addr: string; fp: string }) => {
    if (!api.formatServerInvite) return;
    setErr(null);
    setCopied(false);
    try {
      const uri = await api.formatServerInvite(target.addr, target.fp, target.name === target.addr ? null : target.name);
      setShareUri(uri);
      const svg = api.renderInviteQrSvg ? await api.renderInviteQrSvg(uri) : "";
      setShareSvg(svg);
      setMode("share");
    } catch (ex) {
      setErr(problemText(toProblem(ex)));
    }
  };

  const submitManual = async (e: FormEvent) => {
    e.preventDefault();
    if (!addr.trim()) return;
    const item = { name: name.trim() || addr.trim(), addr: addr.trim(), fp: fp.trim() };
    const nextList = [...profiles.filter((p) => p.addr !== item.addr), item];
    await persistServers(nextList, item.addr);
  };

  const submitImport = async (e: FormEvent) => {
    e.preventDefault();
    if (!inviteText.trim() || !api.parseServerInvite) return;
    setErr(null);
    try {
      const parsed = await api.parseServerInvite(inviteText.trim());
      const item = { name: parsed.name || parsed.addr, addr: parsed.addr, fp: parsed.fp };
      const nextList = [...profiles.filter((p) => p.addr !== item.addr), item];
      setInviteText("");
      await persistServers(nextList, item.addr);
    } catch (ex) {
      setErr(problemText(toProblem(ex)));
    }
  };

  const pasteInvite = async () => {
    try {
      const text = await api.localClipboardText();
      if (text.trim()) setInviteText(text.trim());
    } catch (ex) {
      setErr(problemText(toProblem(ex)));
    }
  };

  const copyShareUri = async () => {
    if (!shareUri) return;
    try {
      await navigator.clipboard.writeText(shareUri);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Popover className="server-panel" onClose={onClose}>
      <div className="sp-head">
        <span className={`sp-icon ${status}`}>
          <IconServer size={18} />
        </span>
        <div className="sp-head-text">
          <div className="pop-title">{t("server.title")}</div>
          <div className={`sp-state ${status}`}>
            <span className="dot" />
            {t(`server.${server.state}`)}
          </div>
        </div>
      </div>

      {problem && status !== "connected" && mode === "view" && (
        <div className="error-box left" role="alert">
          <IconWarn size={15} />
          <span>
            {problemText(problem)}
            <span className="block sp-retry">{t(server.state === "connecting" ? "server.retrying" : "server.retryLater")}</span>
          </span>
        </div>
      )}

      {mode === "import" && (
        <form className="sp-form" onSubmit={(e) => void submitImport(e)}>
          <div className="am-row-line">
            <span className="am-label">{t("server.importInvite")}</span>
            <button type="button" className="chip-btn" disabled={saving} onClick={() => void pasteInvite()}>
              {t("server.pasteFromClipboard")}
            </button>
          </div>
          <input
            className="sp-input mono"
            type="text"
            value={inviteText}
            onChange={(e) => setInviteText(e.target.value)}
            placeholder={t("server.invitePlaceholder")}
            spellCheck={false}
            autoFocus
            disabled={saving}
          />
          {err && (
            <div className="error-box left" role="alert">
              <IconWarn size={15} />
              <span>{err}</span>
            </div>
          )}
          <div className="sp-actions">
            <button type="button" className="chip-btn" disabled={saving} onClick={() => startManualEdit()}>
              {t("server.edit")}
            </button>
            <button type="button" className="chip-btn" disabled={saving} onClick={() => setMode("view")}>
              {t("confirm.cancel")}
            </button>
            <button type="submit" className="chip-btn accent" disabled={saving || !inviteText.trim()}>
              {t(saving ? "server.saving" : "server.save")}
            </button>
          </div>
        </form>
      )}

      {mode === "edit" && (
        <form className="sp-form" onSubmit={(e) => void submitManual(e)}>
          <label className="sp-input-group" htmlFor={nameId}>
            <span className="am-label">{t("server.name")}</span>
            <input
              id={nameId}
              className="sp-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("server.namePlaceholder")}
              disabled={saving}
            />
          </label>
          <label className="sp-input-group" htmlFor={addrId}>
            <span className="am-label">{t("server.address")}</span>
            <input
              id={addrId}
              className="sp-input mono"
              type="text"
              value={addr}
              onChange={(e) => setAddr(e.target.value)}
              placeholder={t("server.addressPlaceholder")}
              spellCheck={false}
              autoFocus
              disabled={saving}
            />
          </label>
          <label className="sp-input-group" htmlFor={fpId}>
            <span className="am-label">{t("server.fingerprint")}</span>
            <input
              id={fpId}
              className="sp-input mono"
              type="text"
              value={fp}
              onChange={(e) => setFp(e.target.value)}
              placeholder={t("server.fingerprintPlaceholder")}
              spellCheck={false}
              disabled={saving}
            />
          </label>
          {err && (
            <div className="error-box left" role="alert">
              <IconWarn size={15} />
              <span>{err}</span>
            </div>
          )}
          <div className="sp-actions">
            <button type="button" className="chip-btn" disabled={saving} onClick={() => setMode("view")}>
              {t("confirm.cancel")}
            </button>
            <button type="submit" className="chip-btn accent" disabled={saving || !addr.trim()}>
              {t(saving ? "server.saving" : "server.save")}
            </button>
          </div>
        </form>
      )}

      {mode === "share" && (
        <div className="sp-form">
          {shareSvg && <div className="sp-qr-box" dangerouslySetInnerHTML={{ __html: shareSvg }} />}
          <div className="sp-addr mono">{shareUri}</div>
          <p className="sp-hint">{t("server.shareHint")}</p>
          <div className="sp-actions">
            <button type="button" className="chip-btn" onClick={() => setMode("view")}>
              {t("confirm.cancel")}
            </button>
            <button type="button" className="chip-btn accent" onClick={() => void copyShareUri()}>
              {t(copied ? "server.copiedInvite" : "server.copyInvite")}
            </button>
          </div>
        </div>
      )}

      {mode === "view" && app && (
        <div className="sp-field">
          <div className="am-row-line">
            <span className="am-label">{t("server.profiles")}</span>
            <div className="sp-field-tools">
              {!app.pinned && app.configured !== false && (
                <span className="badge warn" title={t("server.unpinnedHint")}>
                  {t("server.unpinned")}
                </span>
              )}
              {canEdit && (
                <button className="chip-btn" onClick={() => { setErr(null); setMode("import"); }}>
                  {t("server.add")}
                </button>
              )}
            </div>
          </div>

          <div className="sp-profile-list">
            {profiles.map((p) => {
              const isActive = p.addr === (app.activeServer || app.server);
              return (
                <div key={p.addr} className={`sp-profile-item ${isActive ? "active" : ""}`}>
                  <button
                    type="button"
                    className="sp-profile-main"
                    disabled={saving || isActive}
                    onClick={() => void persistServers(profiles, p.addr)}
                  >
                    <span className="sp-profile-name">{p.name || p.addr}</span>
                    <span className="sp-profile-addr mono">{p.addr}</span>
                  </button>
                  <div className="sp-profile-actions">
                    {api.formatServerInvite && (
                      <button type="button" className="chip-btn" onClick={() => void openShare(p)}>
                        {t("server.share")}
                      </button>
                    )}
                    {canEdit && (
                      <button type="button" className="chip-btn" onClick={() => startManualEdit(p)}>
                        {t("server.edit")}
                      </button>
                    )}
                    {canEdit && profiles.length > 1 && (
                      <button
                        type="button"
                        className="chip-btn"
                        disabled={saving}
                        onClick={() => {
                          const rest = profiles.filter((x) => x.addr !== p.addr);
                          const nextActive = isActive ? (rest[0]?.addr ?? "") : (app.activeServer || app.server);
                          void persistServers(rest, nextActive);
                        }}
                      >
                        {t("server.delete")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {mode !== "share" && <p className="sp-hint">{t(mode === "view" ? "server.hint" : "server.editHint")}</p>}
    </Popover>
  );
}

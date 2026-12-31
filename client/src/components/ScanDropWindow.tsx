import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import { useT } from "../lib/i18n";
import { IOS } from "../lib/ios";
import { api } from "../lib/api";
import { openIosUrl, readIosClipboard, shareIosFile, writeIosClipboard } from "../lib/download";
import { applyInvitePayload, scanAndApplyIosQr } from "../lib/inviteDispatch";
import {
  acquirePreviewQueue,
  getDevicePreviewStatus,
  scheduleDevicePreviews,
  usePreviewRevision,
} from "../lib/devicePreview";
import { QrCopyButton, QrMatrixSvg } from "./QrModal";
import { formatScanDropServerInvite } from "../lib/qrInvite";
import { fmtBytes } from "../lib/remoteTools";
import { ScanDropRtcBridge } from "../lib/scandropRtc";
import {
  IconClipboard,
  IconClose,
  IconCopy,
  IconDrop,
  IconExternal,
  IconFileText,
  IconFolder,
  IconQr,
  IconRefresh,
  IconTerminal,
} from "./Icons";
import { RemoteExplorerModal } from "./RemoteExplorerModal";
import { RemoteTerminalModal } from "./RemoteTerminalModal";
import { useRemoteDevices, useStore } from "../lib/store";
import { deviceOs, deviceTitle, isSameDevice } from "../lib/devices";
import { targetFromDevice, type RemoteTarget } from "../lib/remoteTools";

interface ClipboardPreview {
  kind: "none" | "text" | "image" | "files";
  summary: string;
  text?: string | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
}

interface DropRecord {
  id: number;
  kind: "url" | "text" | "image" | "file" | "dangerous";
  title: string;
  preview: string;
  path?: string | null;
  url?: string | null;
  dangerous: boolean;
  outgoing?: boolean;
  timestampMs: number;
}

interface DownloadOffer {
  id: string;
  senderName: string;
  files: { name: string; size: number }[];
  totalSize: number;
}

function DownloadRequest({ offer }: { offer: DownloadOffer }) {
  const t = useT();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const decide = async (accept: boolean) => {
    setPending(true);
    setError("");
    try {
      await invoke("scandrop_decide_download", { id: offer.id, accept });
    } catch (err) {
      setError(String(err));
    } finally {
      setPending(false);
    }
  };
  return (
    <article className="sd-offer" aria-busy={pending}>
      <div className="sd-offer-heading">
        <span className="sd-offer-icon"><IconFileText size={20} aria-hidden="true" /></span>
        <div className="sd-offer-summary">
          <strong>{t("drop.offerTitle")}</strong>
          <span className="sd-offer-sender" title={offer.senderName}>{offer.senderName}</span>
        </div>
        <span className="sd-offer-size">{fmtBytes(offer.totalSize)}</span>
      </div>
      <ul className="sd-offer-files">
        {offer.files.map((file, index) => (
          <li key={index} title={file.name}>{file.name}</li>
        ))}
      </ul>
      {error && <div className="wd-status err" role="alert">{error}</div>}
      <div className="sd-offer-actions">
        <button type="button" className="btn btn-sm" disabled={pending} onClick={() => void decide(false)}>{t("drop.declineOffer")}</button>
        <button type="button" className="btn btn-sm btn-primary" disabled={pending} onClick={() => void decide(true)}>{t("drop.downloadOffer")}</button>
      </div>
    </article>
  );
}

function DownloadRequests({ snap }: { snap: ScanDropSnapshot }) {
  if (!snap.incomingTransfers?.length) return null;
  return (
    <div className="sd-offers" aria-live="polite">
      {snap.incomingTransfers.map(offer => <DownloadRequest key={offer.id} offer={offer} />)}
    </div>
  );
}

interface ScanDropSnapshot {
  roomGeneration?: number;
  incomingTransfers?: DownloadOffer[];
  configured: boolean;
  scandropUrl: string;
  scandropUrlLocked?: boolean;
  scandropHotkey: string;
  scandropFloatEnabled: boolean;
  dropTempDays: number;
  roomId: string;
  accountRoom?: boolean;
  selfClientId?: string | null;
  qrUrl: string;
  wsConnected: boolean;
  peerCount: number;
  peerIds: string[];
  peerName?: string | null;
  peerNames: string[];
  remotePeerCount?: number;
  remotePeerName?: string | null;
  p2pConnected: boolean;
  p2pRoute?: string | null;
  statusText: string;
  errorText?: string | null;
  clipPreview: ClipboardPreview;
  autoSendOnJoin: boolean;
  records: DropRecord[];
}

const USE_NATIVE_FILE_PATHS = api.kind === "desktop" && !IOS && !/Android/i.test(navigator.userAgent);

const DEFAULT_EMBEDDED_SNAP: ScanDropSnapshot = {
  configured: false,
  scandropUrl: "",
  scandropUrlLocked: false,
  scandropHotkey: "",
  scandropFloatEnabled: true,
  dropTempDays: 7,
  roomId: "",
  accountRoom: false,
  selfClientId: null,
  qrUrl: "",
  wsConnected: false,
  peerCount: 0,
  peerIds: [],
  peerName: null,
  peerNames: [],
  remotePeerCount: 0,
  remotePeerName: null,
  p2pConnected: false,
  p2pRoute: null,
  statusText: "",
  errorText: null,
  clipPreview: {
    kind: "none",
    summary: "—",
    text: null,
    imageWidth: null,
    imageHeight: null,
  },
  autoSendOnJoin: false,
  records: [],
};

type RoomLoad = "loading" | "ready" | "failed";
type DropListener = (snap: ScanDropSnapshot | null, load: RoomLoad) => void;

// Each WebView has a single RTC bridge. Discard its snapshot and pending requests
// when the last subscriber leaves, including on account changes and sign-out.
function createDropSession() {
  const rtc = new ScanDropRtcBridge();
  const listeners = new Set<DropListener>();
  let snapshot: ScanDropSnapshot | null = null;
  let load: RoomLoad = "loading";
  let revision = 0;
  let replacingUrl: string | undefined;
  let disposed = false;
  let timeout: number | undefined;

  function publish() {
    for (const listener of listeners) listener(snapshot, load);
  }

  function receive(next: ScanDropSnapshot) {
    if (disposed) return;
    if ((next.roomGeneration ?? 0) < (snapshot?.roomGeneration ?? 0)) return;
    snapshot = next;
    // A clipboard or peer update from the old room cannot complete a refresh.
    if ((next.qrUrl && next.qrUrl !== replacingUrl) ||
        (!next.configured && !next.scandropUrlLocked && !next.errorText)) {
      revision++;
      replacingUrl = undefined;
      window.clearTimeout(timeout);
      load = "ready";
    } else if (load !== "loading") {
      load = "failed";
    }
    rtc.reconcile(next);
    publish();
  }

  async function request(refresh = false) {
    const id = ++revision;
    replacingUrl = refresh ? snapshot?.qrUrl : undefined;
    load = "loading";
    publish();
    window.clearTimeout(timeout);
    const fail = () => {
      if (disposed || id !== revision) return;
      revision++;
      load = "failed";
      publish();
    };
    timeout = window.setTimeout(fail, 10000);
    try {
      const next = await invoke<ScanDropSnapshot>(refresh ? "scandrop_refresh" : "scandrop_ensure_room")
        .catch(() => {
          if (refresh || disposed || id !== revision) throw new Error();
          return invoke<ScanDropSnapshot>("scandrop_state");
        });
      if (disposed || id !== revision) return;
      receive(next);
      if (load === "loading") fail();
    } catch {
      fail();
    }
  }

  const stopListening = getCurrentWebviewWindow().listen<ScanDropSnapshot>("scandrop://state", (event) => receive(event.payload));
  void rtc.start().catch(() => {});
  void request();

  return {
    request,
    subscribe(listener: DropListener) {
      listeners.add(listener);
      listener(snapshot, load);
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        disposed = true;
        window.clearTimeout(timeout);
        void stopListening.then((stop) => stop()).catch(() => {});
        rtc.dispose();
        dropSession = null;
      };
    },
  };
}

let dropSession: ReturnType<typeof createDropSession> | null = null;

function subscribeDrop(listener: DropListener) {
  dropSession ??= createDropSession();
  return dropSession.subscribe(listener);
}

function RoomStatus({ load }: { load: RoomLoad }) {
  const t = useT();
  return (
    <div className="sd-qr-state small muted" role="status">
      {load === "loading" ? t("sd.loading") : (
        <>
          <span>{t("sd.roomFailed")}</span>
          <button type="button" className="btn btn-sm" onClick={() => void dropSession?.request()}>
            <IconRefresh size={13} /> {t("sd.retryRoom")}
          </button>
        </>
      )}
    </div>
  );
}

function PairPanel({ snap, load, onSettings, onTransfer }: {
  snap: ScanDropSnapshot;
  load: RoomLoad;
  onSettings?: () => void;
  onTransfer?: () => void;
}) {
  const t = useT();
  const [showServer, setShowServer] = useState(false);
  const [joinLink, setJoinLink] = useState("");
  const [joinNotice, setJoinNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const submitJoinLink = async () => {
    const raw = joinLink.trim();
    if (!raw) return;
    const res = await applyInvitePayload(raw);
    setJoinNotice(res);
    if (res.ok) setJoinLink("");
  };
  const serverUri = useMemo(() => {
    if (snap.scandropUrlLocked || !snap.scandropUrl) return "";
    try {
      return formatScanDropServerInvite(snap.scandropUrl);
    } catch {
      return "";
    }
  }, [snap.scandropUrl, snap.scandropUrlLocked]);
  const room = !showServer || !serverUri;
  const uri = room ? (load === "loading" ? "" : snap.qrUrl) : serverUri;
  const count = snap.peerCount || snap.remotePeerCount || 0;
  if (!snap.configured && !snap.scandropUrlLocked && load === "ready") {
    return (
      <div className="sd-empty-pair">
        <IconQr size={28} className="muted" />
        <p className="muted small">{t("sd.pairUnconfigured")}</p>
        <div className="am-btn-row">
          {onSettings && <button type="button" className="btn btn-sm btn-primary" onClick={onSettings}>{t("sd.goConfig")}</button>}
          {count > 0 && onTransfer && <button type="button" className="btn btn-sm" onClick={onTransfer}>{t("sd.goTransfer")}</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="sd-pair">
      {count > 0 && onTransfer && (
        <div className="sd-banner ok">
          <span>{t("sd.pairOnline", { count })}{snap.peerNames.length > 0 && ` · ${snap.peerNames.join("、")}`}</span>
          <button type="button" className="chip-btn accent" onClick={onTransfer}>{t("sd.goTransfer")}</button>
        </div>
      )}
      {serverUri && (
        <div
          className="segmented sd-qr-switch sliding"
          style={{ "--seg-count": 2, "--seg-idx": room ? 0 : 1 } as React.CSSProperties}
        >
          <span className="seg-thumb" aria-hidden="true" />
          <button type="button" className={room ? "active" : ""} aria-pressed={room} onClick={() => setShowServer(false)}>
            {t("sd.qrRoom")}
          </button>
          <button type="button" className={room ? "" : "active"} aria-pressed={!room} onClick={() => setShowServer(true)}>
            {t("sd.qrServer")}
          </button>
        </div>
      )}
      {uri ? (
        <>
          <div className="muted small center">
            {room ? t(snap.accountRoom ? "sd.accountRoomHint" : "sd.pairHint") : t("sd.serverQrHint")}
          </div>
          <div className="sd-qr-wrap dp-qr-frame">
            <QrMatrixSvg text={uri} size={196} />
          </div>
          {room && load === "failed" && <span role="alert" className="small muted">{t("sd.roomFailed")}</span>}
        </>
      ) : <RoomStatus load={load} />}
      <div className="sd-pair-actions">
        {IOS && (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void scanAndApplyIosQr()}>
            <IconQr size={13} /> {t("qr.scanJoinRoom")}
          </button>
        )}
        <QrCopyButton uri={uri} link />
        {room && snap.qrUrl && !snap.accountRoom && (
          <button type="button" className="btn btn-sm" disabled={load === "loading"} onClick={() => void dropSession?.request(true)}>
            <IconRefresh size={13} /> {t("sd.newRoom")}
          </button>
        )}
      </div>
      <div className="sd-text-row" style={{ width: "100%", marginTop: 8 }}>
        <input
          className="sp-input"
          value={joinLink}
          onChange={(e) => setJoinLink(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void submitJoinLink(); }}
          placeholder={t("qr.pasteRoomLink")}
        />
        <button type="button" className="btn btn-sm" disabled={!joinLink.trim()} onClick={() => void submitJoinLink()}>
          {t("qr.importApply")}
        </button>
      </div>
      {joinNotice && <div className={`wd-status ${joinNotice.ok ? "ok" : "err"}`}>{joinNotice.text}</div>}
    </div>
  );
}

/** Keep the authenticated account-room bridge alive while the main desktop role is logged in. */
export function ScanDropRuntime({ active }: { active: boolean }) {
  useEffect(() => {
    if (!active) return;
    return subscribeDrop(() => {});
  }, [active]);
  return null;
}

function formatRecordTime(ts: number): string {
  if (!ts || ts <= 0) return "";
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

/**
 * 内嵌在主窗口「文件快传」页中的设置中心风格面板：
 * - 复用模块级常驻快照订阅与 P2P 桥接，切换页签零重建、零卡顿；
 * - 优先走 Tauri 原生文件拖拽路径直传（scandrop_send_files），避免大文件整包读入 WebView 内存卡死界面。
 */
export function EmbeddedDropPanel({
  mode = "transfer",
  onSwitchMode,
}: {
  mode?: "transfer" | "pair";
  onSwitchMode?: (m: "transfer" | "pair" | "settings") => void;
} = {}) {
  const t = useT();
  const [snap, setSnap] = useState(DEFAULT_EMBEDDED_SNAP);
  const [load, setLoad] = useState<RoomLoad>("loading");
  const [textDraft, setTextDraft] = useState("");
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [recordFilter, setRecordFilter] = useState<"all" | "in" | "out">("all");
  const [explorerTarget, setExplorerTarget] = useState<RemoteTarget | null>(null);
  const [terminalTarget, setTerminalTarget] = useState<{ target: RemoteTarget; cwd?: string } | null>(null);
  const remoteDevices = useRemoteDevices();
  const sessions = useStore((s) => s.sessions);
  const online = useStore((s) => s.server.state === "connected");
  const accountLoggedIn = useStore((s) => !!s.account?.loggedIn);
  const previewRev = usePreviewRevision();

  const desktopCandidates = useMemo(
    () =>
      remoteDevices.filter((d) => {
        const os = deviceOs(d.os);
        return os !== "android" && os !== "ios";
      }),
    [remoteDevices],
  );
  const candidatesSig = desktopCandidates.map((d) => `${d.code}:${d.hostKey ?? ""}`).join("|");

  // 订阅实时在线状态（DevicePresence），确保「远端文件」只展示当前真正在线的远端电脑
  useEffect(() => {
    if (desktopCandidates.length === 0) return;
    const release = acquirePreviewQueue();
    scheduleDevicePreviews(desktopCandidates, false);
    return release;
  }, [candidatesSig, online, accountLoggedIn]);

  // 仅保留当前在线（含活跃会话、中继在线推送、局域网发现）的非本机桌面端，并按公钥/设备名去重
  const desktopPeers = useMemo(() => {
    void previewRev;
    const liveList = desktopCandidates.filter((d) => {
      if (sessions.some((s) => s.state === "live" && isSameDevice(s, d))) return true;
      const st = getDevicePreviewStatus(d);
      return st === "online" || st === "locked";
    });
    const out: typeof liveList = [];
    const seenTitleOs = new Set<string>();
    for (const d of liveList) {
      if (out.some((x) => isSameDevice(x, d))) continue;
      const titleKey = `${deviceTitle(d).trim().toLowerCase()}|${deviceOs(d.os)}`;
      if (seenTitleOs.has(titleKey)) continue;
      seenTitleOs.add(titleKey);
      out.push(d);
      if (out.length >= 6) break;
    }
    return out;
  }, [desktopCandidates, sessions, previewRev]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const pairedRef = useRef(false);

  const showToast = (msg: string, ms = 2400) => {
    window.clearTimeout(toastTimerRef.current);
    setBusyMsg(msg);
    toastTimerRef.current = window.setTimeout(() => setBusyMsg(null), ms);
  };

  useEffect(() => {
    const unsubscribe = subscribeDrop((next, state) => {
      setLoad(state);
      if (next) setSnap(next);
    });
    return () => {
      window.clearTimeout(toastTimerRef.current);
      unsubscribe();
    };
  }, []);

  const hasScanDrop = snap.peerCount > 0;
  const hasRemote = (snap.remotePeerCount ?? 0) > 0;
  const paired = hasScanDrop || hasRemote;
  pairedRef.current = paired;

  // 监听 Tauri 原生文件拖放事件（桌面端）：直接把本地文件路径交给 Rust 后台流式发送，避免大文件卡死 WebView2
  useEffect(() => {
    if (!USE_NATIVE_FILE_PATHS || mode !== "transfer") return;
    let alive = true;
    const unlistenDrop = getCurrentWebviewWindow()
      .onDragDropEvent((ev) => {
        if (!alive) return;
        if (ev.payload.type === "leave") {
          setDragActive(false);
          return;
        }
        const position = "position" in ev.payload ? ev.payload.position : null;
        const scale = devicePixelRatio || 1;
        const inDropZone = position !== null && Boolean(
          document.elementFromPoint(position.x / scale, position.y / scale)?.closest(".dp-dropzone"),
        );
        if (ev.payload.type === "over" || ev.payload.type === "enter") {
          setDragActive(inDropZone);
        } else if (ev.payload.type === "drop") {
          setDragActive(false);
          if (!inDropZone) return;
          const paths = ev.payload.paths || [];
          if (paths.length === 0) return;
          if (!pairedRef.current) {
            showToast(t("sd.toastNoPeer"), 3000);
            return;
          }
          showToast(t("sd.toastSending", { count: paths.length }), 4000);
          void invoke("scandrop_send_files", { paths })
            .then(() => showToast(t("sd.toastQueuedFiles", { count: paths.length })))
            .catch((e) => showToast(t("sd.toastSendFail", { err: String(e) }), 3200));
        }
      })
      .catch(() => () => {});
    return () => {
      alive = false;
      void unlistenDrop.then((fn) => fn());
    };
  }, [mode, t]);

  const sendFilesList = async (files: File[]) => {
    if (files.length === 0) return;
    if (!paired) {
      showToast(t("sd.toastNoPeer"), 3000);
      return;
    }
    showToast(t("sd.toastSending", { count: files.length }), 4000);
    let ok = 0;
    for (const f of files) {
      try {
        const buf = await f.arrayBuffer();
        await invoke("scandrop_send_blob", buf, {
          headers: {
            "x-file-name": encodeURIComponent(f.name),
            "x-file-mime": f.type || "application/octet-stream",
          },
        });
        ok += 1;
      } catch (e) {
        showToast(t("sd.toastSendFail", { err: String(e) }), 3000);
        break;
      }
    }
    if (ok > 0) showToast(t("sd.toastSentFiles", { count: ok }));
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (photoInputRef.current) photoInputRef.current.value = "";
  };

  const chooseFiles = async () => {
    if (!paired) {
      showToast(t("sd.toastNoPeer"), 3000);
      return;
    }
    if (USE_NATIVE_FILE_PATHS) {
      try {
        const selected = await open({
          multiple: true,
          directory: false,
          title: t("sd.chooseFiles"),
        });
        const paths = selected === null ? [] : Array.isArray(selected) ? selected : [selected];
        if (paths.length === 0) return;
        showToast(t("sd.toastSending", { count: paths.length }), 4000);
        await invoke("scandrop_send_files", { paths });
        showToast(t("sd.toastQueuedFiles", { count: paths.length }));
      } catch (e) {
        showToast(t("sd.toastSendFail", { err: String(e) }), 3200);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const sendText = async () => {
    const trimmed = textDraft.trim();
    if (!trimmed) return;
    try {
      await invoke("scandrop_send_text", { text: trimmed });
      setTextDraft("");
      showToast(t("sd.toastSentText"));
    } catch (e) {
      showToast(t("sd.toastSendFail", { err: String(e) }), 2800);
    }
  };

  const sendClipboard = async () => {
    if (IOS) {
      try {
        const text = (await readIosClipboard()).trim();
        if (!text) {
          showToast(t("sd.toastSendFail", { err: "Clipboard is empty" }), 2200);
          return;
        }
        await invoke("scandrop_send_text", { text });
        showToast(t("sd.toastSentClip"));
      } catch (e) {
        showToast(t("sd.toastSendFail", { err: String(e) }), 2800);
      }
      return;
    }
    try {
      await invoke("scandrop_send_clipboard");
      showToast(t("sd.toastSentClip"));
    } catch (e) {
      showToast(t("sd.toastSendFail", { err: String(e) }), 2800);
    }
  };

  const copyRecord = async (rec: DropRecord) => {
    if (IOS) {
      const content = rec.url || rec.preview || rec.title;
      if (!content) return;
      try {
        await writeIosClipboard(content);
        showToast(t("sd.toastCopied"), 1500);
      } catch (e) {
        showToast(String(e), 2400);
      }
      return;
    }
    try {
      await invoke("scandrop_copy_record", { id: rec.id });
      showToast(t("sd.toastCopied"), 1500);
    } catch (e) {
      showToast(String(e), 2400);
    }
  };

  const visibleRecords = snap.records.filter((r) =>
    recordFilter === "all" ? true : recordFilter === "out" ? !!r.outgoing : !r.outgoing,
  );

  if (mode === "pair") {
    return (
      <div className="st-stack dp-pair-page">
        <div className="st-card st-form-card dp-pair-card">
          <PairPanel
            snap={snap}
            load={load}
            onSettings={onSwitchMode && (() => onSwitchMode("settings"))}
            onTransfer={onSwitchMode && (() => onSwitchMode("transfer"))}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="dp-studio-wrap">
      {busyMsg && <div className="sd-toast dp-floating-toast">{busyMsg}</div>}
      <div className="dp-studio-grid">
        {/* 左侧：连接状态、投递与文本输入、剪贴板与在线远端电脑 */}
        <div className="dp-studio-left">
          <div className="st-card dp-status-card">
            <div className="dp-status-hero">
              <div className="dp-status-left">
                <div className={`dp-status-orb ${paired ? "live" : snap.wsConnected ? "connecting" : ""}`} aria-hidden="true">
                  <IconDrop size={18} />
                </div>
                <div className="st-row-text">
                  <div className="dp-status-title-row">
                    <span className={`sd-dot ${paired ? "live" : snap.wsConnected ? "connecting" : "idle"}`} />
                    <span className="st-row-title">
                      {hasRemote && !hasScanDrop
                        ? t("sd.remoteBanner", { name: snap.remotePeerName || t("common.thisComputer") })
                        : paired
                          ? t("sd.pairOnline", { count: snap.peerCount || (snap.remotePeerCount ?? 0) })
                          : t("sd.noPeer")}
                    </span>
                  </div>
                  <div className="dp-status-meta">
                    {(snap.accountRoom || snap.wsConnected) && (
                      <span className="dp-meta-pill">
                        {snap.accountRoom ? t("sd.accountRoomBadge") : t("sd.roomReadyBadge")}
                      </span>
                    )}
                    {snap.p2pConnected && (
                      <span className="dp-meta-pill ok">
                        {snap.p2pRoute || "P2P"}
                      </span>
                    )}
                    {snap.peerNames.map((name, index) => (
                      <span className="dp-meta-pill ok" title={name} key={`${name}-${index}`}>{name}</span>
                    ))}
                  </div>
                </div>
              </div>
              {onSwitchMode && (
                <button
                  type="button"
                  className={`btn btn-sm ${paired ? "" : "btn-primary"}`}
                  onClick={() => onSwitchMode(snap.configured ? "pair" : "settings")}
                >
                  <IconQr size={13} />
                  <span>{snap.configured ? t("sd.tabPair") : t("sd.goConfig")}</span>
                </button>
              )}
            </div>
          </div>

          <div className="st-card dp-compose-card">
            {IOS ? (
              <div className="dp-ios-tile-grid">
                <button
                  type="button"
                  className="dp-ios-tile primary"
                  disabled={!paired}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <span className="dp-ios-tile-icon blue">
                    <IconDrop size={19} />
                  </span>
                  <span className="dp-ios-tile-label">{t("sd.sendFiles")}</span>
                </button>
                <button
                  type="button"
                  className="dp-ios-tile"
                  disabled={!paired}
                  onClick={() => photoInputRef.current?.click()}
                >
                  <span className="dp-ios-tile-icon violet">
                    <IconFileText size={19} />
                  </span>
                  <span className="dp-ios-tile-label">{t("sd.sendPhotos")}</span>
                </button>
                <button
                  type="button"
                  className="dp-ios-tile"
                  disabled={!paired}
                  onClick={() => void sendClipboard()}
                >
                  <span className="dp-ios-tile-icon mint">
                    <IconClipboard size={19} />
                  </span>
                  <span className="dp-ios-tile-label">{t("sd.sendClipNow")}</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => void sendFilesList(Array.from(e.target.files || []))}
                />
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => void sendFilesList(Array.from(e.target.files || []))}
                />
              </div>
            ) : (
              <div
                className={`sd-dropzone dp-dropzone ${dragActive ? "active" : ""} ${paired ? "" : "disabled"}`}
                role="group"
                aria-label={t("drop.inlineTitle")}
                onClick={() => void chooseFiles()}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  if (!dragActive) setDragActive(true);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target) setDragActive(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const list = Array.from(e.dataTransfer.files || []);
                  void sendFilesList(list);
                }}
              >
                <span className="sd-dropzone-icon dp-drop-icon" aria-hidden="true">
                  <IconDrop size={22} />
                </span>
                <div className="sd-dropzone-copy">
                  <div className="sd-dropzone-title">{t("drop.inlineTitle")}</div>
                  <div className="sd-dropzone-sub">{t("sd.dropSub")}</div>
                </div>
                <div className="dp-drop-btn-row" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={!paired}
                    onClick={() => void chooseFiles()}
                  >
                    <IconDrop size={13} />
                    <span>{t("sd.chooseFiles")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={snap.clipPreview.kind === "none" || !paired}
                    onClick={() => void sendClipboard()}
                  >
                    <IconClipboard size={13} />
                    <span>{t("sd.sendClip")}</span>
                  </button>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => void sendFilesList(Array.from(e.target.files || []))}
                />
              </div>
            )}

            <div className="dp-compose-sep" />

            <div className="sd-text-row dp-text-composer">
              <input
                className="sp-input"
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && paired) void sendText();
                }}
                placeholder={t("sd.textPlaceholder")}
                disabled={!paired}
              />
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!paired || !textDraft.trim()}
                onClick={() => void sendText()}
              >
                {t("sd.send")}
              </button>
            </div>
          </div>

          {!IOS && (
            <div className="st-card dp-clip-card">
              <div className="st-row dp-clip-row">
                <div className="st-row-text">
                  <div className="st-row-title">
                    {t("sd.clipboard")}
                    <span className="dp-clip-summary" title={snap.clipPreview.summary}>{snap.clipPreview.summary || "—"}</span>
                  </div>
                  <div className="st-row-desc">{t("sd.autoSendClip")}</div>
                </div>
                <div className="dp-clip-controls">
                  <input
                    type="checkbox"
                    className="switch switch-sm"
                    checked={snap.autoSendOnJoin}
                    aria-label={t("sd.autoSendClip")}
                    onChange={(e) => void invoke("scandrop_set_auto_send", { on: e.target.checked })}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void invoke("scandrop_refresh_clipboard")}
                    title={t("sd.clipRefresh")}
                  >
                    <IconRefresh size={13} />
                  </button>
                </div>
              </div>
            </div>
          )}

          {desktopPeers.length > 0 && (
            <div className="st-card dp-remote-fs-card">
              <div className="dp-remote-fs-head">
                <span className="dp-remote-fs-title">
                  <IconFolder size={14} />
                  <span>{t("explorer.title")}</span>
                </span>
                <span className="muted small">{t("sd.onlinePeersHint")} · {desktopPeers.length}</span>
              </div>
              <div className="dp-remote-fs-grid">
                {desktopPeers.map((d) => (
                  <div key={d.code} className="dp-remote-fs-item">
                    <button
                      type="button"
                      className="dp-remote-fs-main"
                      onClick={() => setExplorerTarget(targetFromDevice(d))}
                    >
                      <span className="dp-remote-fs-badge">
                        <IconFolder size={14} />
                      </span>
                      <span className="dp-remote-fs-meta">
                        <strong className="ellipsis">
                          <span className="dp-peer-dot" aria-hidden="true" />
                          {deviceTitle(d)}
                        </strong>
                        <span className="ellipsis muted">{d.os || d.code}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title={t("terminal.title")}
                      onClick={() => setTerminalTarget({ target: targetFromDevice(d) })}
                    >
                      <IconTerminal size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 接收邀请与传输记录 */}
        <div className="dp-studio-right">
          <DownloadRequests snap={snap} />
          <div className="st-card dp-history-card">
            <div className="dp-history-head">
              <div className="dp-history-title-wrap">
                <strong>{t("sd.recent", { count: visibleRecords.length })}</strong>
              </div>
              <div className="dp-history-tools">
                {snap.records.length > 0 && (
                  <div
                    className="segmented dp-filter-seg sliding"
                    style={
                      {
                        "--seg-count": 3,
                        "--seg-idx": recordFilter === "all" ? 0 : recordFilter === "in" ? 1 : 2,
                      } as React.CSSProperties
                    }
                  >
                    <span className="seg-thumb" aria-hidden="true" />
                    {(["all", "in", "out"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={recordFilter === f ? "active" : ""}
                        onClick={() => setRecordFilter(f)}
                      >
                        {t(f === "all" ? "sd.filterAll" : f === "in" ? "sd.filterIn" : "sd.filterOut")}
                      </button>
                    ))}
                  </div>
                )}
                {snap.records.length > 0 && (
                  <button
                    type="button"
                    className="text-btn sd-clear-btn"
                    onClick={() => void invoke("scandrop_clear_records").then(() => showToast(t("sd.toastCleared"), 1600))}
                  >
                    {t("sd.clearRecords")}
                  </button>
                )}
              </div>
            </div>
            <div className="dp-history-body">
              {visibleRecords.length === 0 ? (
                <div className="dp-empty-records">
                  <span className="dp-empty-orb">
                    <IconDrop size={20} />
                  </span>
                  <span className="muted small">{t("sd.emptyRecords")}</span>
                </div>
              ) : (
                visibleRecords.map((rec) => (
                  <div key={rec.id} className={`st-row dp-rec-row ${rec.dangerous ? "danger" : ""}`}>
                    <span className={`dp-rec-kind ${rec.outgoing ? "out" : "in"}`} aria-hidden="true">
                      {rec.kind === "url" ? (
                        <IconExternal size={14} />
                      ) : rec.kind === "text" ? (
                        <IconClipboard size={14} />
                      ) : (
                        <IconFileText size={14} />
                      )}
                    </span>
                    <div className="dp-rec-main">
                      <div className="sd-rec-top">
                        <span className={`sd-rec-tag ${rec.outgoing ? "out" : "in"}`}>
                          {rec.outgoing ? t("sd.tagOut") : t("sd.tagIn")}
                        </span>
                        <span className="sd-rec-title ellipsis">{rec.title}</span>
                        {rec.timestampMs > 0 && (
                          <span className="dp-rec-time">{formatRecordTime(rec.timestampMs)}</span>
                        )}
                      </div>
                      <div className="sd-rec-preview ellipsis">{rec.preview}</div>
                    </div>
                    <div className="sd-rec-actions">
                      {rec.url && (
                        <button
                          type="button"
                          className="chip-btn"
                          onClick={() =>
                            void (IOS ? openIosUrl(rec.url!) : invoke("scandrop_open_url", { url: rec.url }))
                          }
                        >
                          <IconExternal size={11} />
                          <span>{t("sd.openUrl")}</span>
                        </button>
                      )}
                      {rec.path && !rec.dangerous && (
                        <button
                          type="button"
                          className="chip-btn"
                          onClick={() =>
                            void (IOS ? shareIosFile(rec.path!) : invoke("scandrop_open_file", { path: rec.path }))
                          }
                        >
                          <span>{t(IOS ? "sd.shareFile" : "sd.openFile")}</span>
                        </button>
                      )}
                      {rec.path && !IOS && (
                        <button
                          type="button"
                          className="chip-btn"
                          onClick={() => void invoke("scandrop_open_folder", { path: rec.path })}
                        >
                          <span>{t("sd.openFolder")}</span>
                        </button>
                      )}
                      {!rec.dangerous && (!IOS || !rec.path) && (
                        <button type="button" className="chip-btn" onClick={() => void copyRecord(rec)}>
                          <IconCopy size={11} />
                          <span>{t("sd.copy")}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        title={t("sd.removeRecord")}
                        onClick={() => void invoke("scandrop_remove_record", { id: rec.id })}
                      >
                        <IconClose size={12} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {explorerTarget && (
        <RemoteExplorerModal
          target={explorerTarget}
          onClose={() => setExplorerTarget(null)}
          onOpenTerminal={(cwd) => {
            const tgt = explorerTarget;
            setExplorerTarget(null);
            setTerminalTarget({ target: tgt, cwd });
          }}
        />
      )}
      {terminalTarget && (
        <RemoteTerminalModal
          target={terminalTarget.target}
          initialCwd={terminalTarget.cwd}
          onClose={() => setTerminalTarget(null)}
        />
      )}
    </div>
  );
}


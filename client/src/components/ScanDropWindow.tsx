import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useT } from "../lib/i18n";
import { IOS } from "../lib/ios";
import { api, type RoomPeerInfo } from "../lib/api";
import {
  readIosClipboard,
  writeIosClipboard,
} from "../lib/download";
import { applyInvitePayload, scanAndApplyIosQr } from "../lib/inviteDispatch";
import { QrCopyButton, QrMatrixSvg } from "./QrModal";
import { formatScanDropServerInvite } from "../lib/qrInvite";
import { ScanDropRtcBridge } from "../lib/scandropRtc";
import {
  DualPaneFileTransfer,
  type ActiveBridgeTransfer,
  type DropHistoryRecord,
  type IncomingOfferItem,
} from "./DualPaneFileTransfer";
import {
  IconClipboard,
  IconDrop,
  IconQr,
  IconRefresh,
} from "./Icons";

interface ClipboardPreview {
  kind: "none" | "text" | "image" | "files";
  summary: string;
  text?: string | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
}

type DropRecord = DropHistoryRecord;
type DownloadOffer = IncomingOfferItem;

interface ScanDropSnapshot {
  roomGeneration?: number;
  incomingTransfers?: DownloadOffer[];
  activeTransfers?: ActiveBridgeTransfer[];
  dropAutoAccept?: boolean;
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
  roomPeers?: RoomPeerInfo[];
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
  roomPeers: [],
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

/**
 * 内嵌在主窗口「文件快传」页中的 UU 风格双栏双向互传与扫码快传面板：
 * - 复用模块级常驻快照订阅与 P2P 桥接，切换页签零重建、零卡顿；
 * - 所有接收确认均内联在底部「传输列表」中，不弹独立弹窗。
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
  const [dropHover, setDropHover] = useState(false);
  const quickFileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);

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
  const roomPeers = snap.roomPeers ?? [];

  const sendQuickPaths = async (paths: string[], targetPeerId?: string | null) => {
    const clean = paths.filter((p) => p && p.trim().length > 0);
    if (clean.length === 0) return;
    try {
      if (api.scandrop?.sendFilesTo) {
        await api.scandrop.sendFilesTo(clean, targetPeerId ?? null);
      } else {
        await invoke("scandrop_send_files", { paths: clean });
      }
      showToast(t("dp.quickSendOk", { count: clean.length }));
    } catch (e) {
      showToast(t("sd.toastSendFail", { err: String(e) }), 2800);
    }
  };

  const sendQuickBrowserFiles = async (files: File[], targetPeerId?: string | null) => {
    if (files.length === 0) return;
    let sent = 0;
    for (const file of files) {
      try {
        const buf = await file.arrayBuffer();
        const headers: Record<string, string> = {
          "x-file-name": encodeURIComponent(file.name || "file"),
          "x-file-mime": file.type || "application/octet-stream",
        };
        if (targetPeerId) headers["x-airhand-peer"] = encodeURIComponent(targetPeerId);
        await invoke("scandrop_send_blob", new Uint8Array(buf), { headers });
        sent++;
      } catch (e) {
        showToast(t("sd.toastSendFail", { err: String(e) }), 2800);
        return;
      }
    }
    if (sent > 0) showToast(t("dp.quickSendOk", { count: sent }));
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
    <div className="dp-studio-wrap dp2-page-wrap">
      {busyMsg && <div className="sd-toast dp-floating-toast">{busyMsg}</div>}

      {/* Compact Quick-Drop Bar: drag files/images directly (no control code required) + text/clipboard */}
      <div className="dp2-quickbar">
        <div
          className={`dp2-dropstrip ${dropHover ? "drag-over" : ""} ${paired ? "ready" : ""}`}
          data-quick-drop="1"
          onDragOver={(e) => {
            e.preventDefault();
            setDropHover(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDropHover(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDropHover(false);
            if (e.dataTransfer.getData("application/x-yunshu-pane")) return;
            const files = Array.from(e.dataTransfer.files || []);
            if (files.length > 0) void sendQuickBrowserFiles(files);
          }}
        >
          <span className="dp2-dropstrip-icon" aria-hidden="true">
            <IconDrop size={15} />
          </span>
          <div className="dp2-dropstrip-copy">
            <div className="dp2-dropstrip-title">
              <strong>{dropHover ? t("dp.dropStripActive") : t("dp.dropStripTitle")}</strong>
              <span className={`sd-dot ${paired ? "live" : snap.wsConnected ? "connecting" : "idle"}`} />
              {roomPeers.slice(0, 2).map((p) => (
                <span key={p.id} className={`dp2-peer-chip ${p.p2p ? "p2p" : "room"}`} title={p.name}>
                  <span className="ellipsis">{p.name}</span>
                  <em>{p.p2p ? (p.route || "P2P") : t("dp.badgeRoom")}</em>
                </span>
              ))}
              {roomPeers.length > 2 && (
                <span className="dp2-peer-chip more">+{roomPeers.length - 2}</span>
              )}
              {!paired && hasRemote === false && (
                <span className="muted small ellipsis">{t("dp.dropStripNoPeer")}</span>
              )}
            </div>
            <div className="dp2-dropstrip-sub muted ellipsis">
              {hasRemote && !hasScanDrop
                ? t("sd.remoteBanner", { name: snap.remotePeerName || t("common.thisComputer") })
                : t("dp.dropStripSub")}
            </div>
          </div>
          <input
            ref={quickFileInputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = "";
              if (files.length > 0) void sendQuickBrowserFiles(files);
            }}
          />
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!paired}
            onClick={() => quickFileInputRef.current?.click()}
          >
            {t("dp.pickFiles")}
          </button>
        </div>

        <div className="dp2-quick-send">
          <input
            className="sp-input dp2-quick-input"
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
            className="btn btn-sm"
            disabled={!paired || !textDraft.trim()}
            onClick={() => void sendText()}
          >
            {t("sd.send")}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!paired || (!IOS && snap.clipPreview.kind === "none")}
            onClick={() => void sendClipboard()}
            title={t("sd.sendClip")}
          >
            <IconClipboard size={13} />
            <span>{t("sd.sendClip")}</span>
          </button>
          {onSwitchMode && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onSwitchMode(snap.configured ? "pair" : "settings")}
            >
              <IconQr size={13} />
              <span>{snap.configured ? t("sd.tabPair") : t("sd.goConfig")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Primary UU-style Dual-Pane Bidirectional File Transfer & Unified Queue */}
      <DualPaneFileTransfer
        roomPeers={roomPeers}
        wsConnected={snap.wsConnected}
        onQuickSendPaths={sendQuickPaths}
        onQuickSendBrowserFiles={sendQuickBrowserFiles}
        incomingOffers={snap.incomingTransfers ?? []}
        activeBridgeTransfers={snap.activeTransfers ?? []}
        records={snap.records}
        autoAccept={snap.dropAutoAccept !== false}
        onToggleAutoAccept={(on) => {
          void api.scandrop?.setAutoAccept?.(on).catch((e) => showToast(String(e), 2800));
        }}
        onDecideOffer={(id, accept) => {
          void invoke("scandrop_decide_download", { id, accept }).catch((e) => showToast(String(e), 2800));
        }}
        onClearRecords={() => {
          void invoke("scandrop_clear_records").then(() => showToast(t("sd.toastCleared"), 1600));
        }}
        onRemoveRecord={(id) => {
          void invoke("scandrop_remove_record", { id });
        }}
        onCopyRecord={(rec) => void copyRecord(rec)}
        onNotify={(msg) => showToast(msg)}
      />
    </div>
  );
}


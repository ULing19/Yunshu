import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { api, type FsEntry, type FsReq, type FsResp, type FsRoot, type RoomPeerInfo, type SavedDevice } from "../lib/api";
import { openIosUrl, shareIosFile, writeIosClipboard } from "../lib/download";
import { deviceOs, deviceTitle, isSameDevice } from "../lib/devices";
import {
  acquirePreviewQueue,
  getDevicePreviewStatus,
  scheduleDevicePreviews,
  usePreviewRevision,
} from "../lib/devicePreview";
import { useT } from "../lib/i18n";
import { IOS } from "../lib/ios";
import { errorText } from "../lib/messages";
import {
  b64ToBytes,
  bytesToB64,
  detectPreviewKind,
  fmtBytes,
  FS_CHUNK_SIZE,
  joinRemotePath,
  mimeForName,
  PREVIEW_MEDIA_MAX_BYTES,
  PREVIEW_TEXT_MAX_BYTES,
  RemoteToolLink,
  targetFromDevice,
  type PreviewKind,
  type RemoteTarget,
} from "../lib/remoteTools";
import { useRemoteDevices, useStore } from "../lib/store";
import {
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconCheck,
  IconChevron,
  IconClose,
  IconCopy,
  IconDrop,
  IconExternal,
  IconEye,
  IconEyeOff,
  IconFileText,
  IconFolder,
  IconFolderPlus,
  IconInfo,
  IconMonitor,
  IconPause,
  IconPencil,
  IconPlay,
  IconRefresh,
  IconSearch,
  IconServer,
  IconSwap,
  IconTerminal,
  IconTrash,
} from "./Icons";
import { FileTypeIcon, IconEmptyBox, inferFileIconKind } from "./FileIcons";
import { RemoteTerminalModal } from "./RemoteTerminalModal";

export interface IncomingOfferItem {
  id: string;
  source?: string;
  senderName: string;
  files: { name: string; size: number }[];
  totalSize: number;
}

export interface ActiveBridgeTransfer {
  id: string;
  name: string;
  size: number;
  transferredBytes: number;
  outgoing: boolean;
  peerName: string;
  source: string;
}

export interface DropHistoryRecord {
  id: number;
  kind: "url" | "text" | "image" | "file" | "dangerous";
  title: string;
  preview: string;
  path?: string | null;
  url?: string | null;
  dangerous: boolean;
  outgoing?: boolean;
  timestampMs: number;
  sizeBytes?: number | null;
  srcPath?: string | null;
  dstPath?: string | null;
  peerName?: string | null;
}

type TransportKind = "local" | "live" | "room-p2p" | "room-ws" | "host" | "locked" | "offline";

interface EndpointOption {
  id: string; // "local", device code, or "room:<clientId>"
  label: string;
  sub: string;
  osKind: "win" | "mac" | "linux" | "android" | "ios" | "local";
  transportKind: TransportKind;
  online: boolean;
  locked: boolean;
  live: boolean;
  browsable: boolean;
  device?: SavedDevice;
  roomPeer?: RoomPeerInfo;
}

interface FsAdapter {
  id: string;
  label: string;
  chunkSize: number;
  call(req: FsReq): Promise<FsResp>;
  dispose(): void;
}

interface TransferTask {
  id: string;
  name: string;
  isDir: boolean;
  srcId: string;
  srcLabel: string;
  srcPath: string;
  srcSep: string;
  dstId: string;
  dstLabel: string;
  dstDir: string;
  dstPath: string;
  dstSep: string;
  localFile?: File;
  totalBytes: number;
  transferredBytes: number;
  speedBps: number;
  status: "queued" | "running" | "paused" | "done" | "cancelled" | "failed";
  error?: string;
  offset: number;
  targetPane: "left" | "right";
}

interface PreviewState {
  side: "left" | "right";
  adapter: FsAdapter;
  entry: FsEntry;
  kind: Exclude<PreviewKind, null> | "unsupported";
  loading: boolean;
  text?: string;
  truncated?: boolean;
  blobUrl?: string;
  error?: string;
}

function fmtTime(ms?: number | null): string {
  if (!ms || ms <= 0) return "—";
  try {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return "—";
  }
}

function fmtTimeFull(ms?: number | null): string {
  if (!ms || ms <= 0) return "";
  try {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return "";
  }
}

function fileExtLabel(name: string, fallback: string): string {
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toLowerCase();
  return fallback;
}

function osShortBadge(kind: EndpointOption["osKind"]): string {
  switch (kind) {
    case "win": return "Win";
    case "mac": return "Mac";
    case "linux": return "Linux";
    case "android": return "Android";
    case "ios": return "iOS";
    default: return "PC";
  }
}

const ROOM_FS_CHUNK_SIZE = 32 * 1024;

function normalizeOsKind(raw?: string | null): EndpointOption["osKind"] {
  if (!raw) return "linux";
  const k = raw.toLowerCase();
  if (k === "win" || k === "windows") return "win";
  if (k === "mac" || k === "macos" || k === "darwin") return "mac";
  if (k === "android") return "android";
  if (k === "ios" || k === "ipad" || k === "iphone") return "ios";
  const d = deviceOs(raw);
  if (d === "win" || d === "mac" || d === "android" || d === "ios") return d;
  return "linux";
}

function OsMiniIcon({ kind }: { kind: EndpointOption["osKind"] }) {
  if (kind === "android" || kind === "ios") {
    return (
      <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
        <path d="M11 18.5h2" />
      </svg>
    );
  }
  if (kind === "linux") return <IconServer size={13} />;
  return <IconMonitor size={13} />;
}

function transportBadgeLabel(kind: TransportKind, t: ReturnType<typeof useT>): string {
  switch (kind) {
    case "local": return t("dp.badgeLocal");
    case "live": return t("dp.badgeLive");
    case "room-p2p": return t("dp.badgeP2p");
    case "room-ws": return t("dp.badgeRoom");
    case "host": return t("dp.badgeHost");
    case "locked": return t("dp.badgeLocked");
    default: return t("dp.badgeOffline");
  }
}

function createLocalAdapter(label: string): FsAdapter {
  return {
    id: "local",
    label,
    chunkSize: FS_CHUNK_SIZE,
    call: async (req) => {
      if (!api.localFsCall) {
        return { kind: "err", message: "local filesystem unavailable" };
      }
      return await api.localFsCall(req);
    },
    dispose: () => {},
  };
}

function createRoomAdapter(id: string, peer: RoomPeerInfo): FsAdapter {
  return {
    id,
    label: peer.name,
    chunkSize: ROOM_FS_CHUNK_SIZE,
    call: async (req) => {
      if (!api.scandrop?.fsCall) {
        return { kind: "err", message: "room filesystem unavailable" };
      }
      return await api.scandrop.fsCall(peer.id, req);
    },
    dispose: () => {},
  };
}

async function createRemoteAdapter(id: string, device: SavedDevice): Promise<FsAdapter> {
  const target = targetFromDevice(device);
  const link = new RemoteToolLink();
  await link.connect(target);
  return {
    id,
    label: deviceTitle(device),
    chunkSize: FS_CHUNK_SIZE,
    call: (req) => link.fsCall(req),
    dispose: () => link.dispose(),
  };
}

function DevicePicker({
  endpoints,
  selectedId,
  otherId,
  otherSideLabel,
  onSelect,
}: {
  endpoints: EndpointOption[];
  selectedId: string;
  otherId: string;
  otherSideLabel: string;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = endpoints.find((e) => e.id === selectedId);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const localItems = endpoints.filter((e) => e.id === "local");
  const onlineItems = endpoints.filter((e) => e.id !== "local" && e.online);
  const offlineItems = endpoints.filter((e) => e.id !== "local" && !e.online);

  const renderItem = (ep: EndpointOption) => {
    const selected = ep.id === selectedId;
    const isOther = ep.id === otherId;
    return (
      <button
        key={ep.id}
        type="button"
        className={`dp2-picker-item ${selected ? "selected" : ""}`}
        onClick={() => {
          setOpen(false);
          onSelect(ep.id);
        }}
      >
        <span className={`dp2-picker-os ${ep.online ? "on" : ""}`}>
          <OsMiniIcon kind={ep.osKind} />
          <span className={`dp2-picker-dot ${ep.online ? "on" : ep.locked ? "lock" : ""}`} />
        </span>
        <span className="dp2-picker-item-copy">
          <span className="dp2-picker-item-name ellipsis">{ep.label}</span>
          <span className="dp2-picker-item-sub ellipsis">
            {ep.sub}
            {isOther ? ` · ${otherSideLabel}` : ""}
          </span>
        </span>
        <span className={`dp2-ch-pill ${ep.transportKind}`}>
          {transportBadgeLabel(ep.transportKind, t)}
        </span>
        {selected && <IconCheck size={13} />}
      </button>
    );
  };

  return (
    <div className="dp2-picker" ref={wrapRef}>
      <button
        type="button"
        className={`dp2-picker-trigger ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={t("dp.selectDevice")}
      >
        <span className={`dp2-picker-os ${current?.online ? "on" : ""}`}>
          <OsMiniIcon kind={current?.osKind ?? "local"} />
          <span className={`dp2-picker-dot ${current?.online ? "on" : current?.locked ? "lock" : ""}`} />
        </span>
        <span className="dp2-picker-label ellipsis">
          {current?.label || t("dp.selectDevice")}
        </span>
        {current && (
          <span className={`dp2-ch-pill ${current.transportKind}`}>
            {transportBadgeLabel(current.transportKind, t)}
          </span>
        )}
        <span className="dp2-picker-chev">
          <IconChevron size={13} />
        </span>
      </button>

      {open && (
        <div className="dp2-picker-pop" role="listbox">
          {localItems.length > 0 && (
            <>
              <div className="dp2-picker-group-label">{t("dp.groupLocal")}</div>
              {localItems.map(renderItem)}
            </>
          )}
          {onlineItems.length > 0 && (
            <>
              <div className="dp2-picker-group-label">{t("dp.groupOnline")} ({onlineItems.length})</div>
              {onlineItems.map(renderItem)}
            </>
          )}
          {offlineItems.length > 0 && (
            <>
              <div className="dp2-picker-group-label">{t("dp.groupOffline")} ({offlineItems.length})</div>
              {offlineItems.map(renderItem)}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function rootDisplayLabel(r: FsRoot, t: ReturnType<typeof useT>): string {
  switch (r.label) {
    case "Desktop": return t("explorer.rootDesktop");
    case "Downloads": return t("explorer.rootDownloads");
    case "Documents": return t("explorer.rootDocuments");
    case "Pictures": return t("dp.rootPictures");
    case "Videos": return t("dp.rootVideos");
    case "Music": return t("dp.rootMusic");
    case "Movies": return t("dp.rootMovies");
    case "DCIM": return t("dp.rootDcim");
    case "Home": return t("explorer.rootHome");
    case "内部存储": return t("dp.rootStorage");
    default: return r.label;
  }
}

const USE_NATIVE_OS_DROP = api.kind === "desktop" && !IOS && !/Android/i.test(navigator.userAgent);

function PaneView({
  side,
  endpoints,
  selectedId,
  otherId,
  onSelectId,
  adapter,
  cwd,
  sep,
  roots,
  entries,
  loading,
  error,
  selectedPaths,
  onChangeSelected,
  onNavigate,
  onRefresh,
  onCreateFolder,
  onRename,
  onDelete,
  onPreview,
  onSendSelected,
  onSendOne,
  onDropFromOtherPane,
  onUploadLocalFiles,
  onQuickSendFiles,
  onOpenTerminal,
  canSend,
  refreshTick,
}: {
  side: "left" | "right";
  endpoints: EndpointOption[];
  selectedId: string;
  otherId: string;
  onSelectId: (id: string) => void;
  adapter: FsAdapter | null;
  cwd: string;
  sep: string;
  roots: FsRoot[];
  entries: FsEntry[];
  loading: boolean;
  error: string | null;
  selectedPaths: Set<string>;
  onChangeSelected: (next: Set<string>) => void;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
  onCreateFolder: (name: string) => Promise<void>;
  onRename: (entry: FsEntry, nextName: string) => Promise<void>;
  onDelete: (entry: FsEntry) => Promise<void>;
  onPreview: (entry: FsEntry) => void;
  onSendSelected: () => void;
  onSendOne?: (entry: FsEntry) => void;
  onDropFromOtherPane: () => void;
  onUploadLocalFiles: (files: File[]) => void;
  onQuickSendFiles?: (files: File[], targetPeerId?: string | null) => void;
  onOpenTerminal?: () => void;
  canSend: boolean;
  refreshTick: number;
}) {
  const t = useT();
  const [filter, setFilter] = useState("");
  const [batchMode, setBatchMode] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState(cwd);
  const [locOpen, setLocOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const locRef = useRef<HTMLDivElement | null>(null);
  const prevEndpointRef = useRef(selectedId);
  const [dragOver, setDragOver] = useState(false);
  const [sortKey, setSortKey] = useState<"name" | "mtime" | "size">("mtime");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [propsTarget, setPropsTarget] = useState<{ entry: FsEntry; kind: string } | null>(null);
  const [propsCopied, setPropsCopied] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    entry: FsEntry | null;
    kind: string;
  } | null>(null);
  const [dialog, setDialog] = useState<
    | { kind: "mkdir"; value: string }
    | { kind: "rename"; entry: FsEntry; value: string }
    | { kind: "delete"; entry: FsEntry }
    | null
  >(null);
  const lastClickedIdx = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onDown = (e: PointerEvent) => {
      if (!ctxMenuRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [ctxMenu]);

  const openCtxAt = (clientX: number, clientY: number, entry: FsEntry | null, kind: string) => {
    if (IOS) return;
    const menuW = 220;
    const menuH = entry ? 310 : 160;
    const x = Math.max(8, Math.min(clientX, window.innerWidth - menuW - 8));
    const y = Math.max(8, Math.min(clientY, window.innerHeight - menuH - 8));
    setCtxMenu({ x, y, entry, kind });
  };

  const copyPlain = (text: string) => {
    if (IOS) void writeIosClipboard(text);
    else void navigator.clipboard?.writeText(text).catch(() => {});
  };

  const toggleSort = (key: "name" | "mtime" | "size") => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "name" ? "asc" : "desc");
    }
  };

  useEffect(() => {
    setPathDraft(cwd);
  }, [cwd, refreshTick]);

  useEffect(() => {
    if (prevEndpointRef.current !== selectedId) {
      prevEndpointRef.current = selectedId;
      setHistory([]);
      setLocOpen(false);
    }
  }, [selectedId]);

  useEffect(() => {
    if (!locOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!locRef.current?.contains(e.target as Node)) setLocOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLocOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [locOpen]);

  const navigateWithHistory = (nextPath: string) => {
    if (nextPath !== cwd) {
      setHistory((h) => (h[h.length - 1] === cwd ? h : [...h.slice(-24), cwd]));
    }
    setLocOpen(false);
    onNavigate(nextPath);
  };

  const goBack = () => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1];
      onNavigate(prev);
      return h.slice(0, -1);
    });
  };

  const currentEp = endpoints.find((e) => e.id === selectedId);
  const isRoot = cwd === "";

  // At root, show both drives and shortcuts in UU Remote's clean unified table.
  const rows = useMemo(() => {
    if (isRoot && roots.length > 0) {
      const q = filter.trim().toLowerCase();
      return roots
        .map((r) => ({
          entry: {
            name: rootDisplayLabel(r, t),
            path: r.path,
            isDir: true,
            size: 0,
            mtime: null,
          } as FsEntry,
          kind: r.kind,
        }))
        .filter((item) => !q || item.entry.name.toLowerCase().includes(q));
    }
    const q = filter.trim().toLowerCase();
    const list = entries.filter((e) => {
      if (!showHidden && e.name.startsWith(".")) return false;
      return !q || e.name.toLowerCase().includes(q);
    });
    list.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      const mul = sortDir === "asc" ? 1 : -1;
      if (sortKey === "name") return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) * mul;
      if (sortKey === "size") return ((a.size - b.size) || a.name.toLowerCase().localeCompare(b.name.toLowerCase())) * mul;
      const am = a.mtime ?? 0;
      const bm = b.mtime ?? 0;
      if (am === bm) return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      return (am - bm) * mul;
    });
    return list.map((entry) => ({ entry, kind: entry.isDir ? "folder" : "file" }));
  }, [isRoot, roots, entries, filter, showHidden, sortKey, sortDir, t]);

  const selectableEntries = rows.filter((r) => !isRoot || r.kind !== "drive").map((r) => r.entry);
  const allChecked =
    selectableEntries.length > 0 && selectableEntries.every((e) => selectedPaths.has(e.path));

  const goParent = () => {
    if (!cwd) return;
    if (sep === "\\") {
      const clean = cwd.replace(/[\\/]+$/, "");
      if (/^[A-Za-z]:$/.test(clean)) {
        navigateWithHistory("");
        return;
      }
      const idx = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
      if (idx <= 2) {
        navigateWithHistory(`${clean.slice(0, 2)}\\`);
      } else {
        navigateWithHistory(clean.slice(0, idx));
      }
    } else {
      const clean = cwd.replace(/\/+$/, "");
      if (!clean || clean === "/" || clean === "/storage/emulated/0") {
        navigateWithHistory("");
        return;
      }
      const idx = clean.lastIndexOf("/");
      navigateWithHistory(idx <= 0 ? "" : clean.slice(0, idx));
    }
  };

  const toggleOne = (entry: FsEntry, idx: number, shift: boolean) => {
    const next = new Set(selectedPaths);
    if (shift && lastClickedIdx.current !== null) {
      const lo = Math.min(lastClickedIdx.current, idx);
      const hi = Math.max(lastClickedIdx.current, idx);
      for (let i = lo; i <= hi; i++) {
        const row = rows[i];
        if (row && (!isRoot || row.kind !== "drive")) next.add(row.entry.path);
      }
    } else {
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
    }
    lastClickedIdx.current = idx;
    onChangeSelected(next);
  };

  const submitDialog = async () => {
    if (!dialog) return;
    const d = dialog;
    setDialog(null);
    if (d.kind === "mkdir" && d.value.trim()) {
      await onCreateFolder(d.value.trim());
    } else if (d.kind === "rename" && d.value.trim() && d.value.trim() !== d.entry.name) {
      await onRename(d.entry, d.value.trim());
    } else if (d.kind === "delete") {
      await onDelete(d.entry);
    }
  };

  const isPermErr = !!error && error.includes("PERMISSION_REQUIRED");
  const isDesktopRemote = !!currentEp && currentEp.id !== "local" && currentEp.osKind !== "android" && currentEp.osKind !== "ios" && !!currentEp.device;
  const isQuickOnlyPeer = !!currentEp && !!currentEp.roomPeer && !currentEp.browsable;

  return (
    <section
      className={`dp2-pane ${dragOver ? "drag-over" : ""}`}
      data-pane-side={side}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const from = e.dataTransfer.getData("application/x-yunshu-pane");
        if (from && from !== side) {
          onDropFromOtherPane();
          return;
        }
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length === 0) return;
        if (isQuickOnlyPeer || (currentEp?.roomPeer && isRoot)) {
          onQuickSendFiles?.(files, currentEp?.roomPeer?.id ?? null);
        } else if (adapter && !isRoot) {
          onUploadLocalFiles(files);
        }
      }}
    >
      {/* Symmetrical UU Pane Header: Device + Side Badge + Send */}
      <div className="dp2-pane-head">
        {side === "right" && (
          <button
            type="button"
            className="btn btn-sm btn-primary dp2-head-send"
            disabled={!canSend || selectedPaths.size === 0}
            onClick={onSendSelected}
          >
            <IconArrowLeft size={12} />
            <span>{t("dp.sendShort")}</span>
          </button>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
          {side === "right" && (
            <span className={`dp2-side-badge ${selectedId === "local" ? "is-local" : "is-remote"}`}>
              {t(selectedId === "local" ? "dp.badgeLocal" : "dp.badgeRemote")}
            </span>
          )}
          <DevicePicker
            endpoints={endpoints}
            selectedId={selectedId}
            otherId={otherId}
            otherSideLabel={t(side === "left" ? "dp.inRight" : "dp.inLeft")}
            onSelect={onSelectId}
          />
          {side === "left" && (
            <span className={`dp2-side-badge ${selectedId === "local" ? "is-local" : "is-remote"}`}>
              {t(selectedId === "local" ? "dp.badgeLocal" : "dp.badgeRemote")}
            </span>
          )}
        </div>
        {side === "left" && (
          <button
            type="button"
            className="btn btn-sm btn-primary dp2-head-send"
            disabled={!canSend || selectedPaths.size === 0}
            onClick={onSendSelected}
          >
            <span>{t("dp.sendShort")}</span>
            <IconArrowRight size={12} />
          </button>
        )}
      </div>

      {/* UU Unified Toolbar: ← ↑ ↻ 📁+ [此电脑 ⌄] [filter] */}
      <div className="dp2-path-row">
        <div className="dp2-pane-tools">
          <button
            type="button"
            className="icon-btn dp2-tool-btn"
            title={t("dp.back")}
            disabled={!adapter || history.length === 0}
            onClick={goBack}
          >
            <IconArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="icon-btn dp2-tool-btn"
            title={t("explorer.up")}
            disabled={!adapter || isRoot}
            onClick={goParent}
          >
            <IconArrowUp size={14} />
          </button>
          <button
            type="button"
            className="icon-btn dp2-tool-btn"
            title={t("dp.refresh")}
            disabled={!selectedId}
            onClick={onRefresh}
          >
            <IconRefresh size={13} />
          </button>
          <button
            type="button"
            className="icon-btn dp2-tool-btn"
            title={t("explorer.mkdir")}
            disabled={!adapter || isRoot}
            onClick={() => setDialog({ kind: "mkdir", value: "" })}
          >
            <IconFolderPlus size={14} />
          </button>
          <button
            type="button"
            className={`icon-btn dp2-tool-btn ${showHidden ? "on" : ""}`}
            title={t("dp.showHidden")}
            aria-label={t("dp.showHidden")}
            aria-pressed={showHidden}
            disabled={!adapter || isRoot}
            onClick={() => setShowHidden((v) => !v)}
          >
            {showHidden ? <IconEye size={13} /> : <IconEyeOff size={13} />}
          </button>
          <button
            type="button"
            className={`dp2-toggle-pill ${batchMode ? "active" : ""}`}
            aria-pressed={batchMode}
            title={t(batchMode ? "dp.batchDone" : "dp.batchSelect")}
            disabled={!adapter}
            onClick={() => {
              setBatchMode((v) => {
                if (v) onChangeSelected(new Set());
                return !v;
              });
            }}
          >
            <IconCheck size={11} />
            <span>{t(batchMode ? "dp.batchDone" : "dp.batchSelect")}</span>
          </button>
          {isDesktopRemote && onOpenTerminal && (
            <button
              type="button"
              className="icon-btn dp2-tool-btn"
              title={t("terminal.title")}
              onClick={onOpenTerminal}
            >
              <IconTerminal size={13} />
            </button>
          )}
        </div>

        <div className="dp2-loc-combo" ref={locRef}>
          <FileTypeIcon kind={isRoot ? "drive" : "folder"} size={14} />
          {editingPath ? (
            <form
              style={{ flex: 1, minWidth: 0, display: "flex" }}
              onSubmit={(e) => {
                e.preventDefault();
                setEditingPath(false);
                navigateWithHistory(pathDraft.trim());
              }}
            >
              <input
                autoFocus
                className="dp2-loc-input mono"
                value={pathDraft}
                onChange={(e) => setPathDraft(e.target.value)}
                onBlur={() => setEditingPath(false)}
                placeholder={t("explorer.pathPlaceholder")}
              />
            </form>
          ) : (
            <button
              type="button"
              className="dp2-loc-input ellipsis"
              style={{ textAlign: "left", cursor: "text" }}
              title={cwd || t("dp.thisPc")}
              onClick={() => setEditingPath(true)}
            >
              {cwd || t("dp.thisPc")}
            </button>
          )}
          <button
            type="button"
            className="dp2-loc-drop-btn"
            title={t("dp.thisPc")}
            disabled={!adapter}
            onClick={() => setLocOpen((v) => !v)}
          >
            <IconChevron size={13} />
          </button>
          {locOpen && (
            <div className="dp2-loc-menu" role="menu">
              <button
                type="button"
                className={`dp2-loc-item ${isRoot ? "active" : ""}`}
                onClick={() => navigateWithHistory("")}
              >
                <FileTypeIcon kind="drive" size={15} />
                <span className="ellipsis">{t("dp.thisPc")}</span>
              </button>
              {roots.map((r) => {
                const active = cwd.toLowerCase() === r.path.toLowerCase();
                const label = rootDisplayLabel(r, t);
                return (
                  <button
                    key={`${r.kind}:${r.path}`}
                    type="button"
                    className={`dp2-loc-item ${active ? "active" : ""}`}
                    title={r.path}
                    onClick={() => navigateWithHistory(r.path)}
                  >
                    <FileTypeIcon kind={inferFileIconKind(label, true, r.kind === "drive")} size={15} />
                    <span className="ellipsis">{label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="dp2-filter-box">
          <IconSearch size={12} />
          <input
            className="dp2-filter-input"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("dp.filterPlaceholder")}
          />
        </div>
      </div>

      {/* UU Table or Quick-Drop-Only Room Peer Card */}
      <div
        className="dp2-table-wrap"
        onContextMenu={(e) => {
          if (IOS) return;
          if ((e.target as HTMLElement).closest("tr.dp2-row")) return;
          e.preventDefault();
          openCtxAt(e.clientX, e.clientY, null, "bg");
        }}
      >
        {!selectedId ? (
          <div className="dp2-empty muted small">{t("dp.notConnected")}</div>
        ) : isQuickOnlyPeer ? (
          <div className="dp2-quick-peer-card">
            <span className="dp2-quick-peer-icon">
              <IconDrop size={20} />
            </span>
            <strong>{t("dp.roomQuickOnlyTitle", { name: currentEp?.label || "" })}</strong>
            <span className="muted small" style={{ maxWidth: 280 }}>{t("dp.roomQuickOnlyHint")}</span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => fileInputRef.current?.click()}
            >
              <IconDrop size={12} /> {t("dp.pickFiles")}
            </button>
          </div>
        ) : loading && rows.length === 0 ? (
          <div className="dp2-empty muted small">{t("dp.connecting")}</div>
        ) : error ? (
          <div className="dp2-empty dp2-err-box">
            <span className="small">{isPermErr ? t("dp.permissionHint") : error}</span>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
              <button type="button" className="btn btn-sm" onClick={onRefresh}>
                <IconRefresh size={12} /> {t("dp.refresh")}
              </button>
              {currentEp?.roomPeer && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <IconDrop size={12} /> {t("dp.pickFiles")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <table className="dp2-table">
            <thead>
              <tr>
                {batchMode && (
                  <th className="dp2-col-chk">
                    <input
                      type="checkbox"
                      checked={allChecked}
                      disabled={selectableEntries.length === 0}
                      onChange={() => {
                        if (allChecked) onChangeSelected(new Set());
                        else onChangeSelected(new Set(selectableEntries.map((e) => e.path)));
                      }}
                    />
                  </th>
                )}
                <th className="dp2-col-name">
                  <button type="button" className="dp2-sort-th" onClick={() => toggleSort("name")}>
                    <span>{t("dp.colName")}</span>
                    {sortKey === "name" && <span className="dp2-sort-ind">{sortDir === "asc" ? "↑" : "↓"}</span>}
                  </button>
                </th>
                <th className="dp2-col-mtime">
                  <button type="button" className="dp2-sort-th" onClick={() => toggleSort("mtime")}>
                    <span>{t("dp.colModified")}</span>
                    {sortKey === "mtime" && <span className="dp2-sort-ind">{sortDir === "asc" ? "↑" : "↓"}</span>}
                  </button>
                </th>
                <th className="dp2-col-type">{t("dp.colType")}</th>
                <th className="dp2-col-size">
                  <button type="button" className="dp2-sort-th" onClick={() => toggleSort("size")}>
                    <span>{t("dp.colSize")}</span>
                    {sortKey === "size" && <span className="dp2-sort-ind">{sortDir === "asc" ? "↑" : "↓"}</span>}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={batchMode ? 5 : 4} className="dp2-empty-cell muted small">
                    {t("explorer.empty")}
                  </td>
                </tr>
              ) : (
                rows.map(({ entry, kind }, idx) => {
                  const checked = selectedPaths.has(entry.path);
                  const canSelect = !isRoot || kind !== "drive";
                  const typeText =
                    kind === "drive"
                      ? t("dp.typeDrive")
                      : entry.isDir
                        ? t("dp.typeFolder")
                        : fileExtLabel(entry.name, t("dp.typeFile"));
                  return (
                    <tr
                      key={`${kind}:${entry.path}`}
                      className={`dp2-row ${checked ? "selected" : ""}`}
                      draggable={canSelect}
                      onDragStart={(e) => {
                        if (!selectedPaths.has(entry.path)) {
                          onChangeSelected(new Set([entry.path]));
                        }
                        e.dataTransfer.setData("application/x-yunshu-pane", side);
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("input,button")) return;
                        if (batchMode) {
                          if (!canSelect) return;
                          toggleOne(entry, idx, e.shiftKey);
                        } else if (entry.isDir) {
                          navigateWithHistory(entry.path);
                        } else {
                          onPreview(entry);
                        }
                      }}
                      onContextMenu={(e) => {
                        if (IOS) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (canSelect && !selectedPaths.has(entry.path)) {
                          onChangeSelected(new Set([entry.path]));
                        }
                        openCtxAt(e.clientX, e.clientY, entry, kind);
                      }}
                      onDoubleClick={() => {
                        if (entry.isDir) navigateWithHistory(entry.path);
                        else onPreview(entry);
                      }}
                    >
                      {batchMode && (
                        <td className="dp2-col-chk">
                          {canSelect ? (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                toggleOne(entry, idx, (e.nativeEvent as MouseEvent).shiftKey)
                              }
                            />
                          ) : null}
                        </td>
                      )}
                      <td className="dp2-col-name">
                        <div className="dp2-name-cell">
                          <span className={`dp2-row-icon ${kind}`}>
                            <FileTypeIcon kind={inferFileIconKind(entry.name, entry.isDir, kind === "drive")} size={17} />
                          </span>
                          <span className="ellipsis" title={entry.name}>{entry.name}</span>
                          <span className="dp2-row-ops">
                            {!isRoot && canSend && onSendOne && (
                              <button
                                type="button"
                                className="dp2-mini-op"
                                title={t("dp.sendNow")}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSendOne(entry);
                                }}
                              >
                                {side === "left" ? <IconArrowRight size={11} /> : <IconArrowLeft size={11} />}
                              </button>
                            )}
                            {!isRoot && !entry.isDir && detectPreviewKind(entry.name) && (
                              <button
                                type="button"
                                className="dp2-mini-op"
                                title={t("explorer.preview")}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPreview(entry);
                                }}
                              >
                                <IconEye size={11} />
                              </button>
                            )}
                            {!isRoot && !entry.isDir && !detectPreviewKind(entry.name) && selectedId === "local" && api.kind === "desktop" && (
                              <button
                                type="button"
                                className="dp2-mini-op"
                                title={t("dp.ctxOpen")}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void invoke("scandrop_open_file", { path: entry.path });
                                }}
                              >
                                <IconExternal size={11} />
                              </button>
                            )}
                            <button
                              type="button"
                              className="dp2-mini-op"
                              title={t("dp.propsAction")}
                              onClick={(e) => {
                                e.stopPropagation();
                                setPropsCopied(false);
                                setPropsTarget({ entry, kind });
                              }}
                            >
                              <IconInfo size={11} />
                            </button>
                            {!isRoot && (
                              <>
                                <button
                                  type="button"
                                  className="dp2-mini-op"
                                  title={t("dp.rename")}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDialog({ kind: "rename", entry, value: entry.name });
                                  }}
                                >
                                  <IconPencil size={11} />
                                </button>
                                <button
                                  type="button"
                                  className="dp2-mini-op danger"
                                  title={t("explorer.delete")}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDialog({ kind: "delete", entry });
                                  }}
                                >
                                  <IconTrash size={11} />
                                </button>
                              </>
                            )}
                          </span>
                        </div>
                      </td>
                      <td className="dp2-col-mtime mono">{fmtTime(entry.mtime)}</td>
                      <td className="dp2-col-type">{typeText}</td>
                      <td className="dp2-col-size mono">
                        {entry.isDir ? "—" : fmtBytes(entry.size)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
        {dragOver && <div className="dp2-drop-overlay">{t("dp.dropHere")}</div>}
      </div>

      {/* Pane Footer Action Strip */}
      <div className="dp2-pane-foot">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span className="small muted">
            {batchMode && selectedPaths.size > 0
              ? t("dp.selectedCount", { count: selectedPaths.size })
              : t("explorer.count", { count: rows.length })}
          </span>
          {selectableEntries.length > 0 && (
            <button
              type="button"
              className="dp2-q-link"
              onClick={() => {
                if (allChecked) {
                  onChangeSelected(new Set());
                } else {
                  setBatchMode(true);
                  onChangeSelected(new Set(selectableEntries.map((e) => e.path)));
                }
              }}
            >
              {t(allChecked ? "dp.clearSelection" : "dp.selectAll")}
            </button>
          )}
        </div>
        <div className="dp2-pane-foot-btns">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = "";
              if (files.length === 0) return;
              if (isQuickOnlyPeer || (currentEp?.roomPeer && isRoot)) {
                onQuickSendFiles?.(files, currentEp?.roomPeer?.id ?? null);
              } else {
                onUploadLocalFiles(files);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={!isQuickOnlyPeer && !(currentEp?.roomPeer && isRoot) && (!adapter || isRoot)}
            onClick={() => fileInputRef.current?.click()}
          >
            <IconDrop size={12} />
            <span>{t("dp.chooseLocal")}</span>
          </button>
        </div>
      </div>

      {ctxMenu && !IOS && createPortal(
        <div
          ref={ctxMenuRef}
          className="dp2-ctx-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          role="menu"
        >
          {ctxMenu.entry ? (() => {
            const entry = ctxMenu.entry!;
            const canPreview = !isRoot && !entry.isDir && !!detectPreviewKind(entry.name);
            const canTransfer = canSend && (!isRoot || ctxMenu.kind !== "drive");
            const isLocal = selectedId === "local" && api.kind === "desktop";
            return (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="dp2-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    if (entry.isDir) navigateWithHistory(entry.path);
                    else if (isLocal) void invoke("scandrop_open_file", { path: entry.path });
                    else if (canPreview) onPreview(entry);
                  }}
                >
                  {entry.isDir ? <IconFolder size={14} /> : <IconExternal size={14} />}
                  <span className="dp2-ctx-item-label">{t("dp.ctxOpen")}</span>
                </button>
                {canPreview && (
                  <button
                    type="button"
                    role="menuitem"
                    className="dp2-ctx-item"
                    onClick={() => {
                      setCtxMenu(null);
                      onPreview(entry);
                    }}
                  >
                    <IconEye size={14} />
                    <span className="dp2-ctx-item-label">{t("explorer.preview")}</span>
                  </button>
                )}
                {canTransfer && (
                  <button
                    type="button"
                    role="menuitem"
                    className="dp2-ctx-item"
                    onClick={() => {
                      setCtxMenu(null);
                      onChangeSelected(new Set([entry.path]));
                      window.setTimeout(() => onSendSelected(), 0);
                    }}
                  >
                    {side === "left" ? <IconArrowRight size={14} /> : <IconArrowLeft size={14} />}
                    <span className="dp2-ctx-item-label">
                      {t(side === "left" ? "dp.sendToRight" : "dp.sendToLeft")}
                    </span>
                  </button>
                )}
                <div className="dp2-ctx-sep" />
                {isLocal && (
                  <button
                    type="button"
                    role="menuitem"
                    className="dp2-ctx-item"
                    onClick={() => {
                      setCtxMenu(null);
                      void invoke("scandrop_open_folder", { path: entry.path });
                    }}
                  >
                    <IconFolder size={14} />
                    <span className="dp2-ctx-item-label">{t("dp.ctxReveal")}</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="dp2-ctx-item"
                  onClick={() => {
                    copyPlain(entry.path);
                    setCtxMenu(null);
                  }}
                >
                  <IconCopy size={14} />
                  <span className="dp2-ctx-item-label">{t("dp.ctxCopyPath")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dp2-ctx-item"
                  onClick={() => {
                    copyPlain(entry.name);
                    setCtxMenu(null);
                  }}
                >
                  <IconFileText size={14} />
                  <span className="dp2-ctx-item-label">{t("dp.ctxCopyName")}</span>
                </button>
                {!isRoot && (
                  <>
                    <div className="dp2-ctx-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="dp2-ctx-item"
                      onClick={() => {
                        setCtxMenu(null);
                        setDialog({ kind: "rename", entry, value: entry.name });
                      }}
                    >
                      <IconPencil size={14} />
                      <span className="dp2-ctx-item-label">{t("dp.rename")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="dp2-ctx-item danger"
                      onClick={() => {
                        setCtxMenu(null);
                        setDialog({ kind: "delete", entry });
                      }}
                    >
                      <IconTrash size={14} />
                      <span className="dp2-ctx-item-label">{t("explorer.delete")}</span>
                    </button>
                  </>
                )}
                <div className="dp2-ctx-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="dp2-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    setPropsCopied(false);
                    setPropsTarget({ entry, kind: ctxMenu.kind });
                  }}
                >
                  <IconInfo size={14} />
                  <span className="dp2-ctx-item-label">{t("dp.propsAction")}</span>
                </button>
              </>
            );
          })() : (
            <>
              <button
                type="button"
                role="menuitem"
                className="dp2-ctx-item"
                onClick={() => {
                  setCtxMenu(null);
                  onRefresh();
                }}
              >
                <IconRefresh size={14} />
                <span className="dp2-ctx-item-label">{t("dp.refresh")}</span>
              </button>
              {adapter && !isRoot && (
                <button
                  type="button"
                  role="menuitem"
                  className="dp2-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    setDialog({ kind: "mkdir", value: "" });
                  }}
                >
                  <IconFolderPlus size={14} />
                  <span className="dp2-ctx-item-label">{t("explorer.mkdir")}</span>
                </button>
              )}
              {selectedId === "local" && api.kind === "desktop" && !isRoot && cwd && (
                <button
                  type="button"
                  role="menuitem"
                  className="dp2-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    void invoke("scandrop_open_folder", { path: cwd });
                  }}
                >
                  <IconFolder size={14} />
                  <span className="dp2-ctx-item-label">{t("dp.ctxOpenDir")}</span>
                </button>
              )}
              {!isRoot && cwd && (
                <button
                  type="button"
                  role="menuitem"
                  className="dp2-ctx-item"
                  onClick={() => {
                    copyPlain(cwd);
                    setCtxMenu(null);
                  }}
                >
                  <IconCopy size={14} />
                  <span className="dp2-ctx-item-label">{t("dp.ctxCopyDirPath")}</span>
                </button>
              )}
            </>
          )}
        </div>,
        document.body,
      )}

      {propsTarget && createPortal(
        <div className="dp2-props-layer" onPointerDown={(e) => e.target === e.currentTarget && setPropsTarget(null)}>
          <div className="dp2-props-panel" role="dialog" aria-modal="false" aria-label={t("dp.propsTitle")}>
            <div className="dp2-props-head">
              <strong>{t("dp.propsTitle")}</strong>
              <button type="button" className="icon-btn" aria-label={t("dp.cancel")} onClick={() => setPropsTarget(null)}>
                <IconClose size={14} />
              </button>
            </div>
            <div className="dp2-props-body">
              <div className="dp2-props-grid">
                <div className="dp2-props-row">
                  <span className="dp2-props-lbl">{t("dp.propsName")}</span>
                  <span className="dp2-props-val">{propsTarget.entry.name}</span>
                </div>
                <div className="dp2-props-row">
                  <span className="dp2-props-lbl">{t("dp.propsType")}</span>
                  <span className="dp2-props-val">
                    {propsTarget.kind === "drive"
                      ? t("dp.typeDrive")
                      : propsTarget.entry.isDir
                        ? t("dp.typeFolder")
                        : fileExtLabel(propsTarget.entry.name, t("dp.typeFile")).toUpperCase()}
                  </span>
                </div>
                <div className="dp2-props-row">
                  <span className="dp2-props-lbl">{t("dp.propsPath")}</span>
                  <span className="dp2-props-val mono" style={{ wordBreak: "break-all" }}>{propsTarget.entry.path}</span>
                </div>
                <div className="dp2-props-row">
                  <span className="dp2-props-lbl">{t("dp.propsSize")}</span>
                  <span className="dp2-props-val mono">
                    {propsTarget.entry.isDir
                      ? "—"
                      : t("dp.propsBytes", {
                          human: fmtBytes(propsTarget.entry.size),
                          bytes: propsTarget.entry.size.toLocaleString(),
                        })}
                  </span>
                </div>
                <div className="dp2-props-row">
                  <span className="dp2-props-lbl">{t("dp.propsMtime")}</span>
                  <span className="dp2-props-val mono">{fmtTimeFull(propsTarget.entry.mtime) || t("dp.propsUnsupported")}</span>
                </div>
                <div className="dp2-props-row">
                  <span className="dp2-props-lbl">{t("dp.propsCtime")}</span>
                  <span className="dp2-props-val mono">{fmtTimeFull(propsTarget.entry.ctime) || t("dp.propsUnsupported")}</span>
                </div>
              </div>
            </div>
            <div className="dp2-props-foot">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  copyPlain(propsTarget.entry.path);
                  setPropsCopied(true);
                }}
              >
                <IconCopy size={12} /> {propsCopied ? t("dp.propsCopied") : t("dp.propsCopyPath")}
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setPropsTarget(null)}>
                {t("dp.cancel")}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {dialog && createPortal(
        <div className="modal-backdrop" style={{ zIndex: 1300 }} onPointerDown={(e) => e.target === e.currentTarget && setDialog(null)}>
          <div className="modal confirm-modal" style={{ maxWidth: 360 }}>
            <div className="modal-head">
              <strong>
                {dialog.kind === "mkdir"
                  ? t("explorer.mkdir")
                  : dialog.kind === "rename"
                    ? t("dp.rename")
                    : t("explorer.delete")}
              </strong>
              <button type="button" className="icon-btn" onClick={() => setDialog(null)}>
                <IconClose size={14} />
              </button>
            </div>
            <div className="modal-body">
              {dialog.kind === "delete" ? (
                <p className="small">{t("explorer.deleteConfirm", { name: dialog.entry.name })}</p>
              ) : (
                <input
                  autoFocus
                  className="sp-input"
                  value={dialog.value}
                  placeholder={dialog.kind === "mkdir" ? t("explorer.mkdirPrompt") : t("explorer.renamePrompt")}
                  onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submitDialog();
                  }}
                />
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-sm" onClick={() => setDialog(null)}>
                {t("dp.cancel")}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${dialog.kind === "delete" ? "btn-danger" : "btn-primary"}`}
                onClick={() => void submitDialog()}
              >
                <IconCheck size={12} /> {dialog.kind === "delete" ? t("explorer.delete") : t("drop.save")}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}

export function DualPaneFileTransfer({
  roomPeers = [],
  wsConnected = false,
  onQuickSendPaths,
  onQuickSendBrowserFiles,
  incomingOffers,
  activeBridgeTransfers,
  records,
  autoAccept,
  onToggleAutoAccept,
  onDecideOffer,
  onClearRecords,
  onRemoveRecord,
  onCopyRecord,
  onNotify,
}: {
  roomPeers?: RoomPeerInfo[];
  wsConnected?: boolean;
  onQuickSendPaths?: (paths: string[], targetPeerId?: string | null) => Promise<void>;
  onQuickSendBrowserFiles?: (files: File[], targetPeerId?: string | null) => Promise<void>;
  incomingOffers: IncomingOfferItem[];
  activeBridgeTransfers: ActiveBridgeTransfer[];
  records: DropHistoryRecord[];
  autoAccept: boolean;
  onToggleAutoAccept: (on: boolean) => void;
  onDecideOffer: (id: string, accept: boolean) => void;
  onClearRecords: () => void;
  onRemoveRecord: (id: number) => void;
  onCopyRecord: (rec: DropHistoryRecord) => void;
  onNotify: (msg: string) => void;
}) {
  const t = useT();
  const remoteDevices = useRemoteDevices();
  const sessions = useStore((s) => s.sessions);
  const online = useStore((s) => s.server.state === "connected");
  const accountLoggedIn = useStore((s) => !!s.account?.loggedIn);
  const previewRev = usePreviewRevision();
  const [terminalTarget, setTerminalTarget] = useState<{ target: RemoteTarget; cwd?: string } | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [previewZoomed, setPreviewZoomed] = useState(false);
  const [paneView, setPaneView] = useState<"both" | "left" | "right">("both");
  const [queueFilter, setQueueFilter] = useState<"all" | "active" | "done">("all");
  const [mobilePane, setMobilePane] = useState<"left" | "right">("left");

  const candSig = remoteDevices.map((d) => `${d.code}:${d.hostKey ?? ""}`).join("|");
  useEffect(() => {
    if (remoteDevices.length === 0) return;
    const release = acquirePreviewQueue();
    scheduleDevicePreviews(remoteDevices, false);
    return release;
  }, [candSig, online, accountLoggedIn]);

  // Merge local + ScanDrop room peers (code-free!) + saved devices (dedup by hostCode or name)
  const endpoints = useMemo<EndpointOption[]>(() => {
    void previewRev;
    const matchedRoomIds = new Set<string>();
    const out: EndpointOption[] = [
      {
        id: "local",
        label: t("dp.localDevice"),
        sub: IOS ? "iOS" : "Local",
        osKind: IOS ? "ios" : "local",
        transportKind: "local",
        online: true,
        locked: false,
        live: true,
        browsable: true,
      },
    ];
    const dedup: SavedDevice[] = [];
    for (const d of remoteDevices) {
      if (dedup.some((x) => isSameDevice(x, d))) continue;
      dedup.push(d);
    }
    for (const d of dedup) {
      const live = sessions.some((s) => s.state === "live" && isSameDevice(s, d));
      const st = getDevicePreviewStatus(d);
      const title = deviceTitle(d);
      const roomPeer = roomPeers.find(
        (rp) =>
          (rp.hostCode && rp.hostCode === d.code) ||
          rp.name.trim().toLowerCase() === title.trim().toLowerCase(),
      );
      if (roomPeer) matchedRoomIds.add(roomPeer.id);
      const hostOnline = live || st === "online";
      const isLocked = st === "locked";
      const isOnline = hostOnline || !!roomPeer;
      const transportKind: TransportKind = live
        ? "live"
        : roomPeer?.p2p
          ? "room-p2p"
          : roomPeer
            ? "room-ws"
            : hostOnline
              ? "host"
              : isLocked
                ? "locked"
                : "offline";
      const osKind = normalizeOsKind(d.os || roomPeer?.os);
      out.push({
        id: d.code,
        label: title,
        sub: d.os || osShortBadge(osKind),
        osKind,
        transportKind,
        online: isOnline,
        locked: isLocked && !roomPeer,
        live,
        browsable: hostOnline || !!roomPeer?.fsCap || !roomPeer,
        device: d,
        roomPeer,
      });
    }
    // Add room peers not present in saved devices list (e.g. freshly opened tablet/iPhone or scanned device)
    for (const rp of roomPeers) {
      if (matchedRoomIds.has(rp.id)) continue;
      const osKind = normalizeOsKind(rp.os);
      out.push({
        id: `room:${rp.id}`,
        label: rp.name,
        sub: osShortBadge(osKind),
        osKind,
        transportKind: rp.p2p ? "room-p2p" : "room-ws",
        online: true,
        locked: false,
        live: false,
        browsable: rp.fsCap,
        roomPeer: rp,
      });
    }
    const rank = (e: EndpointOption) =>
      e.transportKind === "live"
        ? 0
        : e.transportKind === "room-p2p"
          ? 1
          : e.transportKind === "room-ws"
            ? 2
            : e.transportKind === "host"
              ? 3
              : e.transportKind === "locked"
                ? 4
                : 5;
    return [
      out[0],
      ...out.slice(1).sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label)),
    ];
  }, [remoteDevices, roomPeers, sessions, previewRev, t]);

  const endpointsRef = useRef<EndpointOption[]>(endpoints);
  endpointsRef.current = endpoints;

  const [leftId, setLeftId] = useState("local");
  const [rightId, setRightId] = useState("");

  useEffect(() => {
    if (rightId && endpoints.some((e) => e.id === rightId)) return;
    const firstOnline = endpoints.find((e) => e.id !== "local" && e.online);
    const firstPeer = firstOnline ?? endpoints.find((e) => e.id !== "local");
    if (firstPeer) setRightId(firstPeer.id);
  }, [endpoints, rightId]);

  const adaptersRef = useRef<Map<string, FsAdapter>>(new Map());
  const localAdapter = useMemo(() => createLocalAdapter(t("dp.localDevice")), [t]);

  const ensureAdapter = useCallback(
    async (id: string): Promise<FsAdapter> => {
      if (id === "local") return localAdapter;
      const ep = endpointsRef.current.find((e) => e.id === id);
      if (!ep) throw new Error("device not found");
      const existing = adaptersRef.current.get(id);
      if (existing) return existing;

      // Smart priority: active remote control session -> code-free room FS -> host control code (with room fallback)
      if (ep.live && ep.device) {
        const created = await createRemoteAdapter(id, ep.device);
        adaptersRef.current.set(id, created);
        return created;
      }
      if (ep.roomPeer?.fsCap) {
        const created = createRoomAdapter(id, ep.roomPeer);
        adaptersRef.current.set(id, created);
        return created;
      }
      if (ep.device) {
        try {
          const created = await createRemoteAdapter(id, ep.device);
          adaptersRef.current.set(id, created);
          return created;
        } catch (err) {
          if (ep.roomPeer?.fsCap) {
            const fallback = createRoomAdapter(id, ep.roomPeer);
            adaptersRef.current.set(id, fallback);
            return fallback;
          }
          throw err;
        }
      }
      throw new Error(t("dp.roomNoFs"));
    },
    [localAdapter, t],
  );

  useEffect(() => {
    return () => {
      for (const a of adaptersRef.current.values()) a.dispose();
      adaptersRef.current.clear();
    };
  }, []);

  // Pane states
  const [leftState, setLeftState] = useState({
    adapter: null as FsAdapter | null,
    cwd: "",
    sep: "\\",
    roots: [] as FsRoot[],
    entries: [] as FsEntry[],
    loading: false,
    error: null as string | null,
    selected: new Set<string>(),
    tick: 0,
  });
  const [rightState, setRightState] = useState({
    adapter: null as FsAdapter | null,
    cwd: "",
    sep: "/",
    roots: [] as FsRoot[],
    entries: [] as FsEntry[],
    loading: false,
    error: null as string | null,
    selected: new Set<string>(),
    tick: 0,
  });

  const loadPaneDir = useCallback(async (side: "left" | "right", adapter: FsAdapter, path: string) => {
    const setter = side === "left" ? setLeftState : setRightState;
    setter((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const resp = await adapter.call({ op: "list", path });
      if (resp.kind === "err") {
        setter((prev) => ({ ...prev, loading: false, error: resp.message, selected: new Set() }));
      } else if (resp.kind === "listing") {
        setter((prev) => ({
          ...prev,
          cwd: resp.path,
          entries: resp.entries,
          loading: false,
          error: null,
          selected: new Set(),
          tick: prev.tick + 1,
        }));
      }
    } catch (e) {
      setter((prev) => ({ ...prev, loading: false, error: errorText(e) }));
    }
  }, []);

  const initPane = useCallback(
    async (side: "left" | "right", id: string, forceReconnect = false) => {
      const setter = side === "left" ? setLeftState : setRightState;
      if (!id) {
        setter((prev) => ({ ...prev, adapter: null, cwd: "", roots: [], entries: [], loading: false, error: null, selected: new Set() }));
        return;
      }
      const ep = endpointsRef.current.find((e) => e.id === id);
      if (ep?.roomPeer && !ep.browsable) {
        setter((prev) => ({ ...prev, adapter: null, cwd: "", roots: [], entries: [], loading: false, error: null, selected: new Set() }));
        return;
      }
      if (forceReconnect && id !== "local") {
        adaptersRef.current.get(id)?.dispose();
        adaptersRef.current.delete(id);
      }
      setter((prev) => ({ ...prev, loading: true, error: null, entries: [], roots: [], cwd: "", selected: new Set() }));
      try {
        const adapter = await ensureAdapter(id);
        const r = await adapter.call({ op: "roots" });
        if (r.kind === "roots") {
          setter((prev) => ({ ...prev, adapter, roots: r.roots, sep: r.sep || "/" }));
          // Start at root ("") so drives & shortcuts are immediately visible like UU Remote
          await loadPaneDir(side, adapter, "");
        } else if (r.kind === "err") {
          setter((prev) => ({ ...prev, adapter, loading: false, error: r.message }));
        }
      } catch (e) {
        setter((prev) => ({ ...prev, loading: false, error: errorText(e) }));
      }
    },
    [ensureAdapter, loadPaneDir],
  );

  useEffect(() => {
    void initPane("left", leftId);
  }, [leftId]);

  useEffect(() => {
    void initPane("right", rightId);
  }, [rightId]);

  // Auto-bind or auto-reconnect right pane when a room peer joins or upgrades fsCap while right pane is idle/errored
  const roomSig = roomPeers.map((p) => `${p.id}:${p.fsCap ? 1 : 0}:${p.p2p ? 1 : 0}`).join("|");
  useEffect(() => {
    if (!wsConnected || roomPeers.length === 0) return;
    const cur = endpointsRef.current.find((e) => e.id === rightId);
    if (!cur || (!cur.online && !rightState.adapter) || (rightState.error && cur.roomPeer?.fsCap)) {
      const target =
        (cur?.roomPeer?.fsCap ? cur : undefined) ??
        endpointsRef.current.find((e) => e.id !== "local" && e.id !== leftId && e.roomPeer?.fsCap) ??
        endpointsRef.current.find((e) => e.id !== "local" && e.id !== leftId && e.online);
      if (target) {
        if (target.id === rightId) {
          void initPane("right", target.id, true);
        } else {
          setRightId(target.id);
        }
      }
    }
  }, [roomSig, wsConnected]);

  const swapPanes = () => {
    setLeftId(rightId);
    setRightId(leftId);
  };

  // ── Chunked Transfer Queue Engine (supports Pause / Resume / Cancel / Folder Recursion) ──
  const [tasks, setTasks] = useState<TransferTask[]>([]);
  const tasksRef = useRef<TransferTask[]>([]);
  tasksRef.current = tasks;
  const controlFlagsRef = useRef<Map<string, { paused: boolean; cancelled: boolean }>>(new Map());
  const workerRunningRef = useRef(false);

  const patchTask = useCallback((id: string, patch: Partial<TransferTask>) => {
    setTasks((prev) => prev.map((tk) => (tk.id === id ? { ...tk, ...patch } : tk)));
  }, []);

  const expandAndRunTask = useCallback(
    async (task: TransferTask) => {
      const flags = controlFlagsRef.current.get(task.id) ?? { paused: false, cancelled: false };
      controlFlagsRef.current.set(task.id, flags);
      if (flags.cancelled) {
        patchTask(task.id, { status: "cancelled" });
        return;
      }
      if (flags.paused) {
        patchTask(task.id, { status: "paused" });
        return;
      }

      patchTask(task.id, { status: "running", error: undefined });
      const dstAdapter = await ensureAdapter(task.dstId);

      // Browser File upload path
      if (task.localFile) {
        const f = task.localFile;
        const total = f.size;
        let offset = task.offset;
        const tStart = performance.now();
        let bytesSinceStart = 0;
        try {
          if (total === 0) {
            const w = await dstAdapter.call({ op: "write", path: task.dstPath, offset: 0, data: "", truncate: true });
            if (w.kind === "err") throw new Error(w.message);
          } else {
            while (offset < total) {
              if (flags.cancelled) {
                await dstAdapter.call({ op: "delete", path: task.dstPath }).catch(() => {});
                patchTask(task.id, { status: "cancelled", offset });
                return;
              }
              if (flags.paused) {
                patchTask(task.id, { status: "paused", offset, speedBps: 0 });
                return;
              }
              const end = Math.min(total, offset + FS_CHUNK_SIZE);
              const slice = new Uint8Array(await f.slice(offset, end).arrayBuffer());
              const w = await dstAdapter.call({
                op: "write",
                path: task.dstPath,
                offset,
                data: bytesToB64(slice),
                truncate: offset === 0,
              });
              if (w.kind === "err") throw new Error(w.message);
              offset = end;
              bytesSinceStart += slice.byteLength;
              const elapsedSec = Math.max(0.05, (performance.now() - tStart) / 1000);
              patchTask(task.id, { transferredBytes: offset, offset, speedBps: bytesSinceStart / elapsedSec });
            }
          }
          patchTask(task.id, { status: "done", transferredBytes: total, offset: total, speedBps: 0 });
          void api.scandrop?.recordTransfer?.({
            outgoing: task.srcId === "local",
            title: task.name,
            sizeBytes: total,
            srcPath: task.srcPath,
            dstPath: task.dstPath,
            peerName: task.srcId === "local" ? task.dstLabel : task.srcLabel,
          });
        } catch (e) {
          patchTask(task.id, { status: "failed", error: errorText(e), speedBps: 0 });
        }
        return;
      }

      const srcAdapter = await ensureAdapter(task.srcId);
      if (task.isDir) {
        try {
          const mk = await dstAdapter.call({ op: "mkdir", path: task.dstPath });
          if (mk.kind === "err") throw new Error(mk.message);
          const list = await srcAdapter.call({ op: "list", path: task.srcPath });
          if (list.kind === "err") throw new Error(list.message);
          if (list.kind !== "listing") throw new Error("unexpected list response");
          const children: TransferTask[] = list.entries.map((child) => ({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: child.name,
            isDir: child.isDir,
            srcId: task.srcId,
            srcLabel: task.srcLabel,
            srcPath: child.path,
            srcSep: task.srcSep,
            dstId: task.dstId,
            dstLabel: task.dstLabel,
            dstDir: task.dstPath,
            dstPath: joinRemotePath(task.dstPath, child.name, task.dstSep),
            dstSep: task.dstSep,
            totalBytes: child.size,
            transferredBytes: 0,
            speedBps: 0,
            status: "queued",
            offset: 0,
            targetPane: task.targetPane,
          }));
          setTasks((prev) => [
            ...prev.map((tk) => (tk.id === task.id ? { ...tk, status: "done" as const } : tk)),
            ...children,
          ]);
        } catch (e) {
          patchTask(task.id, { status: "failed", error: errorText(e) });
        }
        return;
      }

      // Single file chunked streaming (Local ↔ Remote or Remote A ↔ Remote B)
      let offset = task.offset;
      let total = task.totalBytes;
      const tStart = performance.now();
      let bytesSinceStart = 0;
      try {
        while (true) {
          if (flags.cancelled) {
            await dstAdapter.call({ op: "delete", path: task.dstPath }).catch(() => {});
            patchTask(task.id, { status: "cancelled", offset, speedBps: 0 });
            return;
          }
          if (flags.paused) {
            patchTask(task.id, { status: "paused", offset, speedBps: 0 });
            return;
          }
          const chunkSize = Math.min(srcAdapter.chunkSize, dstAdapter.chunkSize);
          const rd = await srcAdapter.call({ op: "read", path: task.srcPath, offset, len: chunkSize });
          if (rd.kind === "err") throw new Error(rd.message);
          if (rd.kind !== "data") throw new Error("unexpected read response");
          total = rd.total || total;
          const chunk = b64ToBytes(rd.data);
          if (chunk.byteLength === 0 && offset === 0) {
            const w = await dstAdapter.call({ op: "write", path: task.dstPath, offset: 0, data: "", truncate: true });
            if (w.kind === "err") throw new Error(w.message);
            break;
          }
          if (chunk.byteLength > 0) {
            const w = await dstAdapter.call({
              op: "write",
              path: task.dstPath,
              offset,
              data: rd.data,
              truncate: offset === 0,
            });
            if (w.kind === "err") throw new Error(w.message);
            offset += chunk.byteLength;
            bytesSinceStart += chunk.byteLength;
            const elapsedSec = Math.max(0.05, (performance.now() - tStart) / 1000);
            patchTask(task.id, {
              totalBytes: total,
              transferredBytes: offset,
              offset,
              speedBps: bytesSinceStart / elapsedSec,
            });
          }
          if (rd.eof || chunk.byteLength === 0) break;
        }
        patchTask(task.id, { status: "done", totalBytes: total, transferredBytes: offset, offset, speedBps: 0 });
        void api.scandrop?.recordTransfer?.({
          outgoing: task.srcId === "local",
          title: task.name,
          sizeBytes: total || offset,
          srcPath: task.srcPath,
          dstPath: task.dstPath,
          peerName: task.srcId === "local" ? task.dstLabel : task.srcLabel,
        });
      } catch (e) {
        patchTask(task.id, { status: "failed", error: errorText(e), speedBps: 0 });
      }
    },
    [ensureAdapter, patchTask],
  );

  const pumpQueue = useCallback(async () => {
    if (workerRunningRef.current) return;
    workerRunningRef.current = true;
    try {
      const touchedPanes = new Set<"left" | "right">();
      while (true) {
        const next = tasksRef.current.find((tk) => tk.status === "queued");
        if (!next) break;
        await expandAndRunTask(next);
        touchedPanes.add(next.targetPane);
      }
      if (touchedPanes.has("left") && leftState.adapter && leftState.cwd) {
        void loadPaneDir("left", leftState.adapter, leftState.cwd);
      }
      if (touchedPanes.has("right") && rightState.adapter && rightState.cwd) {
        void loadPaneDir("right", rightState.adapter, rightState.cwd);
      }
    } finally {
      workerRunningRef.current = false;
    }
  }, [expandAndRunTask, leftState.adapter, leftState.cwd, rightState.adapter, rightState.cwd, loadPaneDir]);

  const enqueueEntries = useCallback(
    (fromSide: "left" | "right", chosen: FsEntry[]) => {
      const src = fromSide === "left" ? leftState : rightState;
      const dst = fromSide === "left" ? rightState : leftState;
      const srcId = fromSide === "left" ? leftId : rightId;
      const dstId = fromSide === "left" ? rightId : leftId;
      const dstPane: "left" | "right" = fromSide === "left" ? "right" : "left";
      if (!src.adapter || !dst.adapter) return;
      if (!dst.cwd) {
        onNotify(t("dp.needDestPath"));
        return;
      }
      if (srcId === dstId && src.cwd === dst.cwd) {
        onNotify(t("dp.sameDeviceWarn"));
        return;
      }
      if (chosen.length === 0) return;
      const newTasks: TransferTask[] = chosen.map((e) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: e.name,
        isDir: e.isDir,
        srcId,
        srcLabel: src.adapter!.label,
        srcPath: e.path,
        srcSep: src.sep,
        dstId,
        dstLabel: dst.adapter!.label,
        dstDir: dst.cwd,
        dstPath: joinRemotePath(dst.cwd, e.name, dst.sep),
        dstSep: dst.sep,
        totalBytes: e.size,
        transferredBytes: 0,
        speedBps: 0,
        status: "queued",
        offset: 0,
        targetPane: dstPane,
      }));
      setTasks((prev) => [...newTasks, ...prev]);
      onNotify(t("dp.transferStarted", { count: newTasks.length }));
      window.setTimeout(() => void pumpQueue(), 20);
    },
    [leftState, rightState, leftId, rightId, onNotify, t, pumpQueue],
  );

  const enqueueFromPane = useCallback(
    (fromSide: "left" | "right") => {
      const src = fromSide === "left" ? leftState : rightState;
      const chosen = src.entries.filter((e) => src.selected.has(e.path));
      enqueueEntries(fromSide, chosen);
    },
    [leftState, rightState, enqueueEntries],
  );

  const enqueueBrowserFiles = useCallback(
    (targetPane: "left" | "right", files: File[]) => {
      const dst = targetPane === "left" ? leftState : rightState;
      const dstId = targetPane === "left" ? leftId : rightId;
      if (!dst.adapter || !dst.cwd) {
        onNotify(t("dp.needDestPath"));
        return;
      }
      const newTasks: TransferTask[] = files.map((f) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: f.name,
        isDir: false,
        srcId: "local",
        srcLabel: t("dp.localDevice"),
        srcPath: f.name,
        srcSep: "/",
        dstId,
        dstLabel: dst.adapter!.label,
        dstDir: dst.cwd,
        dstPath: joinRemotePath(dst.cwd, f.name, dst.sep),
        dstSep: dst.sep,
        localFile: f,
        totalBytes: f.size,
        transferredBytes: 0,
        speedBps: 0,
        status: "queued",
        offset: 0,
        targetPane,
      }));
      setTasks((prev) => [...newTasks, ...prev]);
      onNotify(t("dp.transferStarted", { count: newTasks.length }));
      window.setTimeout(() => void pumpQueue(), 20);
    },
    [leftState, rightState, leftId, rightId, onNotify, t, pumpQueue],
  );

  // Native OS file drop onto Quick-Drop strip OR left/right panes (desktop Tauri)
  useEffect(() => {
    if (!USE_NATIVE_OS_DROP) return;
    let alive = true;
    const clearHover = () => {
      document.querySelectorAll(".dp2-dropstrip.drag-over, .dp2-pane.drag-over").forEach((el) => {
        el.classList.remove("drag-over");
      });
    };
    const unlisten = getCurrentWebviewWindow()
      .onDragDropEvent((ev) => {
        if (!alive) return;
        const payload = ev.payload;
        if (payload.type === "leave") {
          clearHover();
          return;
        }
        const scale = devicePixelRatio || 1;
        const el = document.elementFromPoint(payload.position.x / scale, payload.position.y / scale);
        const quickEl = el?.closest("[data-quick-drop]") as HTMLElement | null;
        const paneEl = el?.closest("[data-pane-side]") as HTMLElement | null;
        if (payload.type === "enter" || payload.type === "over") {
          clearHover();
          if (quickEl) quickEl.classList.add("drag-over");
          else if (paneEl) paneEl.classList.add("drag-over");
          return;
        }
        clearHover();
        const paths = payload.paths || [];
        if (paths.length === 0) return;
        if (quickEl) {
          void onQuickSendPaths?.(paths, null);
          return;
        }
        if (!paneEl) return;
        const side = paneEl.dataset.paneSide as "left" | "right";
        const dst = side === "left" ? leftState : rightState;
        const dstId = side === "left" ? leftId : rightId;
        const dstEp = endpointsRef.current.find((e) => e.id === dstId);
        // Room peer at root or quick-only peer -> direct code-free ScanDrop send!
        if (dstEp?.roomPeer && (!dstEp.browsable || !dst.cwd)) {
          void onQuickSendPaths?.(paths, dstEp.roomPeer.id);
          return;
        }
        if (!dst.adapter || !dst.cwd) {
          onNotify(t("dp.needDestPath"));
          return;
        }
        void (async () => {
          const newTasks: TransferTask[] = [];
          for (const p of paths) {
            const name = p.split(/[\\/]/).pop() || "file";
            let isDir = false;
            if (api.localFsCall) {
              try {
                const probe = await api.localFsCall({ op: "list", path: p });
                if (probe.kind === "listing") isDir = true;
              } catch {}
            }
            newTasks.push({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              name,
              isDir,
              srcId: "local",
              srcLabel: t("dp.localDevice"),
              srcPath: p,
              srcSep: p.includes("\\") ? "\\" : "/",
              dstId,
              dstLabel: dst.adapter!.label,
              dstDir: dst.cwd,
              dstPath: joinRemotePath(dst.cwd, name, dst.sep),
              dstSep: dst.sep,
              totalBytes: 0,
              transferredBytes: 0,
              speedBps: 0,
              status: "queued",
              offset: 0,
              targetPane: side,
            });
          }
          setTasks((prev) => [...newTasks, ...prev]);
          const firstDir = newTasks.find((tk) => tk.isDir);
          if (firstDir) onNotify(t("dp.dirDroppedQueued", { name: firstDir.name }));
          else onNotify(t("dp.transferStarted", { count: newTasks.length }));
          window.setTimeout(() => void pumpQueue(), 20);
        })();
      })
      .catch(() => () => {});
    return () => {
      alive = false;
      clearHover();
      void unlisten.then((fn) => fn());
    };
  }, [leftState, rightState, leftId, rightId, onQuickSendPaths, onNotify, t, pumpQueue]);

  // Queue bulk controls
  const pauseTask = (id: string) => {
    const flags = controlFlagsRef.current.get(id) ?? { paused: false, cancelled: false };
    flags.paused = true;
    controlFlagsRef.current.set(id, flags);
    patchTask(id, { status: "paused", speedBps: 0 });
  };
  const resumeTask = (id: string) => {
    const flags = controlFlagsRef.current.get(id) ?? { paused: false, cancelled: false };
    flags.paused = false;
    flags.cancelled = false;
    controlFlagsRef.current.set(id, flags);
    patchTask(id, { status: "queued" });
    window.setTimeout(() => void pumpQueue(), 20);
  };
  const cancelTask = (id: string) => {
    const flags = controlFlagsRef.current.get(id) ?? { paused: false, cancelled: false };
    flags.cancelled = true;
    controlFlagsRef.current.set(id, flags);
    patchTask(id, { status: "cancelled", speedBps: 0 });
  };
  const pauseAll = () => {
    for (const tk of tasksRef.current) {
      if (tk.status === "queued" || tk.status === "running") pauseTask(tk.id);
    }
  };
  const resumeAll = () => {
    let any = false;
    for (const tk of tasksRef.current) {
      if (tk.status === "paused" || tk.status === "failed") {
        const flags = controlFlagsRef.current.get(tk.id) ?? { paused: false, cancelled: false };
        flags.paused = false;
        flags.cancelled = false;
        controlFlagsRef.current.set(tk.id, flags);
        any = true;
      }
    }
    if (any) {
      setTasks((prev) =>
        prev.map((tk) => (tk.status === "paused" || tk.status === "failed" ? { ...tk, status: "queued" } : tk)),
      );
      window.setTimeout(() => void pumpQueue(), 20);
    }
  };
  const cancelAll = () => {
    for (const tk of tasksRef.current) {
      if (tk.status === "queued" || tk.status === "running" || tk.status === "paused") cancelTask(tk.id);
    }
  };
  const clearDone = () => {
    setTasks((prev) => prev.filter((tk) => tk.status === "queued" || tk.status === "running" || tk.status === "paused"));
    onClearRecords();
  };

  // Preview handler
  const closePreview = useCallback(() => {
    setPreviewZoomed(false);
    setPreview((cur) => {
      if (cur?.blobUrl) URL.revokeObjectURL(cur.blobUrl);
      return null;
    });
  }, []);
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePreview();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview, closePreview]);
  const openPreview = async (side: "left" | "right", adapter: FsAdapter, entry: FsEntry) => {
    const kind = detectPreviewKind(entry.name);
    if (!kind) {
      if (adapter.id === "local" && api.kind === "desktop") {
        void invoke("scandrop_open_file", { path: entry.path });
        return;
      }
      setPreviewZoomed(false);
      setPreview((cur) => {
        if (cur?.blobUrl) URL.revokeObjectURL(cur.blobUrl);
        return { side, adapter, entry, kind: "unsupported", loading: false };
      });
      return;
    }
    setPreviewZoomed(false);
    setPreview((cur) => {
      if (cur?.blobUrl) URL.revokeObjectURL(cur.blobUrl);
      return { side, adapter, entry, kind, loading: true };
    });
    const limit = kind === "text" ? PREVIEW_TEXT_MAX_BYTES : PREVIEW_MEDIA_MAX_BYTES;
    try {
      if (kind !== "text" && entry.size > limit) {
        setPreview({ side, adapter, entry, kind, loading: false, error: t("explorer.previewTooLarge", { max: fmtBytes(limit) }) });
        return;
      }
      const chunks: Uint8Array[] = [];
      let offset = 0;
      let total = entry.size;
      let truncated = false;
      const chunkCap = adapter.chunkSize || FS_CHUNK_SIZE;
      while (true) {
        const want = Math.min(chunkCap, limit - offset);
        if (want <= 0) {
          truncated = offset < total;
          break;
        }
        const rd = await adapter.call({ op: "read", path: entry.path, offset, len: want });
        if (rd.kind === "err") throw new Error(rd.message);
        if (rd.kind !== "data") break;
        total = rd.total || total;
        const b = b64ToBytes(rd.data);
        if (b.byteLength > 0) {
          chunks.push(b);
          offset += b.byteLength;
        }
        if (rd.eof || b.byteLength === 0) break;
      }
      const merged = new Uint8Array(offset);
      let pos = 0;
      for (const c of chunks) {
        merged.set(c, pos);
        pos += c.byteLength;
      }
      if (kind === "text") {
        setPreview({
          side,
          adapter,
          entry,
          kind,
          loading: false,
          text: new TextDecoder("utf-8", { fatal: false }).decode(merged),
          truncated,
        });
      } else {
        const blobUrl = URL.createObjectURL(new Blob([merged.buffer as ArrayBuffer], { type: mimeForName(entry.name) }));
        setPreview({ side, adapter, entry, kind, loading: false, blobUrl });
      }
    } catch (e) {
      setPreview({ side, adapter, entry, kind, loading: false, error: errorText(e) });
    }
  };

  // Filtered queue rows
  const activeTaskCount =
    tasks.filter((tk) => tk.status === "queued" || tk.status === "running" || tk.status === "paused").length +
    activeBridgeTransfers.length;
  const pendingCount = incomingOffers.length;
  const showPending = queueFilter !== "done";
  const showActive = queueFilter !== "done";
  const showDone = queueFilter !== "active";

  const visibleTasks = tasks.filter((tk) => {
    const isActive = tk.status === "queued" || tk.status === "running" || tk.status === "paused";
    if (queueFilter === "active") return isActive;
    if (queueFilter === "done") return !isActive;
    return true;
  });

  const makePaneOps = (side: "left" | "right") => {
    const st = side === "left" ? leftState : rightState;
    return {
      onCreateFolder: async (name: string) => {
        if (!st.adapter || !st.cwd) return;
        const r = await st.adapter.call({ op: "mkdir", path: joinRemotePath(st.cwd, name, st.sep) });
        if (r.kind === "err") onNotify(r.message);
        else await loadPaneDir(side, st.adapter, st.cwd);
      },
      onRename: async (entry: FsEntry, nextName: string) => {
        if (!st.adapter) return;
        const base = st.cwd || entry.path.slice(0, Math.max(0, entry.path.lastIndexOf(st.sep)));
        const r = await st.adapter.call({ op: "rename", from: entry.path, to: joinRemotePath(base, nextName, st.sep) });
        if (r.kind === "err") onNotify(r.message);
        else await loadPaneDir(side, st.adapter, st.cwd);
      },
      onDelete: async (entry: FsEntry) => {
        if (!st.adapter) return;
        const r = await st.adapter.call({ op: "delete", path: entry.path });
        if (r.kind === "err") onNotify(r.message);
        else await loadPaneDir(side, st.adapter, st.cwd);
      },
    };
  };

  const leftOps = makePaneOps("left");
  const rightOps = makePaneOps("right");
  const leftEp = endpoints.find((e) => e.id === leftId);
  const rightEp = endpoints.find((e) => e.id === rightId);

  const hasAnyQueueRow =
    (showPending && incomingOffers.length > 0) ||
    (showActive && activeBridgeTransfers.length > 0) ||
    visibleTasks.length > 0 ||
    (showDone && records.length > 0);

  return (
    <div className="dp2-shell">
      {/* Mobile portrait 2-pane toggle */}
      <div className="dp2-mobile-switch">
        <button
          type="button"
          className={`btn btn-sm ${mobilePane === "left" ? "btn-primary" : ""}`}
          onClick={() => setMobilePane("left")}
        >
          {leftEp?.label || t("dp.localDevice")}
        </button>
        <button
          type="button"
          className={`btn btn-sm ${mobilePane === "right" ? "btn-primary" : ""}`}
          onClick={() => setMobilePane("right")}
        >
          {rightEp?.label || t("dp.selectDevice")}
        </button>
      </div>

      {/* Dual-Pane Workspace */}
      <div className={`dp2-panes show-${mobilePane} view-${paneView}`}>
        <PaneView
          side="left"
          endpoints={endpoints}
          selectedId={leftId}
          otherId={rightId}
          onSelectId={setLeftId}
          adapter={leftState.adapter}
          cwd={leftState.cwd}
          sep={leftState.sep}
          roots={leftState.roots}
          entries={leftState.entries}
          loading={leftState.loading}
          error={leftState.error}
          selectedPaths={leftState.selected}
          onChangeSelected={(selected) => setLeftState((p) => ({ ...p, selected }))}
          onNavigate={(path) => {
            if (leftState.adapter) void loadPaneDir("left", leftState.adapter, path);
          }}
          onRefresh={() => {
            if (leftState.adapter) void loadPaneDir("left", leftState.adapter, leftState.cwd);
            else void initPane("left", leftId, true);
          }}
          onCreateFolder={leftOps.onCreateFolder}
          onRename={leftOps.onRename}
          onDelete={leftOps.onDelete}
          onPreview={(entry) => leftState.adapter && void openPreview("left", leftState.adapter, entry)}
          onSendSelected={() => enqueueFromPane("left")}
          onSendOne={(entry) => enqueueEntries("left", [entry])}
          onDropFromOtherPane={() => enqueueFromPane("right")}
          onUploadLocalFiles={(files) => enqueueBrowserFiles("left", files)}
          onQuickSendFiles={(files, pid) => void onQuickSendBrowserFiles?.(files, pid)}
          onOpenTerminal={
            leftEp?.device
              ? () => setTerminalTarget({ target: targetFromDevice(leftEp.device!), cwd: leftState.cwd })
              : undefined
          }
          canSend={!!leftState.adapter && !!rightState.adapter && !!rightState.cwd}
          refreshTick={leftState.tick}
        />

        <div className="dp2-split-rail" role="group" aria-label={t("dp.viewBoth")}>
          <button
            type="button"
            className="dp2-split-btn"
            title={t("dp.swapPanes")}
            aria-label={t("dp.swapPanes")}
            onClick={swapPanes}
          >
            <IconSwap size={13} />
          </button>
          <button
            type="button"
            className={`dp2-split-btn ${paneView === "right" ? "active" : ""}`}
            title={t("dp.viewRightOnly")}
            aria-label={t("dp.viewRightOnly")}
            aria-pressed={paneView === "right"}
            onClick={() => setPaneView(paneView === "right" ? "both" : "right")}
          >
            <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 5v14" />
              <path d="m17 7-5 5 5 5" />
            </svg>
          </button>
          <button
            type="button"
            className={`dp2-split-btn ${paneView === "both" ? "active" : ""}`}
            title={t("dp.viewBoth")}
            aria-label={t("dp.viewBoth")}
            aria-pressed={paneView === "both"}
            onClick={() => setPaneView("both")}
          >
            <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="M12 5v14" />
            </svg>
          </button>
          <button
            type="button"
            className={`dp2-split-btn ${paneView === "left" ? "active" : ""}`}
            title={t("dp.viewLeftOnly")}
            aria-label={t("dp.viewLeftOnly")}
            aria-pressed={paneView === "left"}
            onClick={() => setPaneView(paneView === "left" ? "both" : "left")}
          >
            <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m7 7 5 5-5 5" />
              <path d="M19 5v14" />
            </svg>
          </button>
        </div>

        <PaneView
          side="right"
          endpoints={endpoints}
          selectedId={rightId}
          otherId={leftId}
          onSelectId={setRightId}
          adapter={rightState.adapter}
          cwd={rightState.cwd}
          sep={rightState.sep}
          roots={rightState.roots}
          entries={rightState.entries}
          loading={rightState.loading}
          error={rightState.error}
          selectedPaths={rightState.selected}
          onChangeSelected={(selected) => setRightState((p) => ({ ...p, selected }))}
          onNavigate={(path) => {
            if (rightState.adapter) void loadPaneDir("right", rightState.adapter, path);
          }}
          onRefresh={() => {
            if (rightState.adapter) void loadPaneDir("right", rightState.adapter, rightState.cwd);
            else void initPane("right", rightId, true);
          }}
          onCreateFolder={rightOps.onCreateFolder}
          onRename={rightOps.onRename}
          onDelete={rightOps.onDelete}
          onPreview={(entry) => rightState.adapter && void openPreview("right", rightState.adapter, entry)}
          onSendSelected={() => enqueueFromPane("right")}
          onSendOne={(entry) => enqueueEntries("right", [entry])}
          onDropFromOtherPane={() => enqueueFromPane("left")}
          onUploadLocalFiles={(files) => enqueueBrowserFiles("right", files)}
          onQuickSendFiles={(files, pid) => void onQuickSendBrowserFiles?.(files, pid)}
          onOpenTerminal={
            rightEp?.device
              ? () => setTerminalTarget({ target: targetFromDevice(rightEp.device!), cwd: rightState.cwd })
              : undefined
          }
          canSend={!!leftState.adapter && !!rightState.adapter && !!leftState.cwd}
          refreshTick={rightState.tick}
        />
      </div>

      {/* Bottom Unified Transfer Queue (UU Remote Style — inline confirmations, zero popups!) */}
      <section className="dp2-queue">
        <div className="dp2-queue-head">
          <div className="dp2-queue-title">
            <strong>{t("dp.queueTitle")}</strong>
            {pendingCount > 0 && <span className="dp2-badge warn">{pendingCount}</span>}
            {activeTaskCount > 0 && <span className="dp2-badge live">{activeTaskCount}</span>}
            <div className="dp2-q-filters">
              {(["all", "active", "done"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`dp2-q-pill ${queueFilter === f ? "active" : ""}`}
                  onClick={() => setQueueFilter(f)}
                >
                  {t(
                    f === "all"
                      ? "dp.queueFilterAll"
                      : f === "active"
                        ? "dp.queueFilterActive"
                        : "dp.queueFilterDone",
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="dp2-queue-actions">
            <label className="dp2-auto-accept" title={t("drop.autoAcceptHint")}>
              <span>{t("drop.autoAcceptShort")}</span>
              <input
                type="checkbox"
                className="switch switch-sm"
                checked={autoAccept}
                onChange={(e) => onToggleAutoAccept(e.target.checked)}
              />
            </label>
            <button type="button" className="dp2-q-btn" onClick={pauseAll} disabled={activeTaskCount === 0}>
              <IconPause size={12} />
              <span>{t("dp.queuePauseAll")}</span>
            </button>
            <button
              type="button"
              className="dp2-q-btn"
              onClick={resumeAll}
              disabled={!tasks.some((tk) => tk.status === "paused" || tk.status === "failed")}
            >
              <IconPlay size={12} />
              <span>{t("dp.queueResumeAll")}</span>
            </button>
            <button type="button" className="dp2-q-btn" onClick={cancelAll} disabled={activeTaskCount === 0}>
              <IconClose size={12} />
              <span>{t("dp.queueCancelAll")}</span>
            </button>
            <button
              type="button"
              className="dp2-q-btn"
              onClick={clearDone}
              disabled={records.length === 0 && !tasks.some((tk) => tk.status !== "queued" && tk.status !== "running" && tk.status !== "paused")}
            >
              <IconTrash size={12} />
              <span>{t("dp.queueClearDone")}</span>
            </button>
          </div>
        </div>

        <div className="dp2-queue-body">
          <table className="dp2-q-table">
            <thead>
              <tr>
                <th>{t("dp.qColName")}</th>
                <th style={{ width: 170 }}>{t("dp.qColStatus")}</th>
                <th style={{ width: 92 }}>{t("dp.qColSize")}</th>
                <th>{t("dp.qColSrc")}</th>
                <th>{t("dp.qColDst")}</th>
                <th style={{ width: 160 }}>{t("dp.qColActions")}</th>
              </tr>
            </thead>
            <tbody>
              {!hasAnyQueueRow && (
                <tr>
                  <td colSpan={6} className="dp2-empty-cell">
                    <div className="dp2-empty-box">
                      <IconEmptyBox size={68} />
                      <span>{t("dp.queueEmpty")}</span>
                    </div>
                  </td>
                </tr>
              )}

              {/* 1. Pending Incoming Offers — Inline Confirm / Decline (NO popup!) */}
              {showPending &&
                incomingOffers.map((offer) => {
                  const title =
                    offer.files.length === 1
                      ? offer.files[0].name
                      : `${offer.files[0]?.name ?? "File"} (+${offer.files.length - 1})`;
                  return (
                    <tr key={`offer:${offer.id}`} className="dp2-q-row pending">
                      <td className="ellipsis" title={offer.files.map((f) => f.name).join(", ")}>
                        <strong>{title}</strong>
                      </td>
                      <td>
                        <span className="dp2-st-tag pending">{t("dp.stPending")}</span>
                      </td>
                      <td className="mono">{fmtBytes(offer.totalSize)}</td>
                      <td className="ellipsis muted">{offer.senderName}</td>
                      <td className="ellipsis muted">—</td>
                      <td>
                        <div className="dp2-q-ops">
                          <button
                            type="button"
                            className="btn btn-sm btn-primary dp2-inline-btn"
                            onClick={() => onDecideOffer(offer.id, true)}
                          >
                            {t("dp.accept")}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm dp2-inline-btn"
                            onClick={() => onDecideOffer(offer.id, false)}
                          >
                            {t("dp.decline")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}

              {/* 2. Active ScanDrop transfers */}
              {showActive &&
                activeBridgeTransfers.map((tr) => {
                  const pct = tr.size > 0 ? Math.min(100, Math.round((tr.transferredBytes * 100) / tr.size)) : 0;
                  return (
                    <tr key={`sd:${tr.id}`} className="dp2-q-row">
                      <td className="ellipsis" title={tr.name}>{tr.name}</td>
                      <td>
                        <div className="dp2-prog-cell">
                          <div className="dp2-prog-track"><div className="dp2-prog-fill" style={{ width: `${pct}%` }} /></div>
                          <span className="mono small">{pct}%</span>
                        </div>
                      </td>
                      <td className="mono">{fmtBytes(tr.size)}</td>
                      <td className="ellipsis muted">{tr.outgoing ? t("dp.localDevice") : tr.peerName}</td>
                      <td className="ellipsis muted">{tr.outgoing ? tr.peerName : t("dp.localDevice")}</td>
                      <td className="muted small">{t("dp.stRunning")}</td>
                    </tr>
                  );
                })}

              {/* 3. Dual-Pane Queue Tasks */}
              {visibleTasks.map((tk) => {
                const pct =
                  tk.status === "done"
                    ? 100
                    : tk.totalBytes > 0
                      ? Math.min(100, Math.round((tk.transferredBytes * 100) / tk.totalBytes))
                      : 0;
                const statusLabel =
                  tk.status === "queued"
                    ? t("dp.stQueued")
                    : tk.status === "running"
                      ? `${pct}% · ${tk.speedBps > 0 ? `${fmtBytes(tk.speedBps)}/s` : t("dp.stRunning")}`
                      : tk.status === "paused"
                        ? t("dp.stPaused")
                        : tk.status === "done"
                          ? t("dp.stDone")
                          : tk.status === "cancelled"
                            ? t("dp.stCancelled")
                            : tk.error || t("dp.stFailed");
                return (
                  <tr key={tk.id} className={`dp2-q-row ${tk.status}`}>
                    <td className="ellipsis" title={tk.name}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%" }}>
                        <FileTypeIcon kind={inferFileIconKind(tk.name, tk.isDir)} size={15} />
                        <span className="ellipsis">{tk.name}</span>
                      </span>
                    </td>
                    <td>
                      {tk.status === "running" || tk.status === "paused" ? (
                        <div className="dp2-prog-cell">
                          <div className="dp2-prog-track"><div className={`dp2-prog-fill ${tk.status}`} style={{ width: `${pct}%` }} /></div>
                          <span className="mono small ellipsis">{statusLabel}</span>
                        </div>
                      ) : (
                        <span className={`dp2-st-tag ${tk.status}`} title={statusLabel}>{statusLabel}</span>
                      )}
                    </td>
                    <td className="mono">{tk.isDir ? "—" : fmtBytes(tk.totalBytes)}</td>
                    <td className="ellipsis muted mono" title={`${tk.srcLabel}: ${tk.srcPath}`}>
                      {tk.srcLabel} · {tk.srcPath}
                    </td>
                    <td className="ellipsis muted mono" title={`${tk.dstLabel}: ${tk.dstPath}`}>
                      {tk.dstLabel} · {tk.dstPath}
                    </td>
                    <td>
                      <div className="dp2-q-ops">
                        {(tk.status === "running" || tk.status === "queued") && (
                          <button type="button" className="dp2-q-link" onClick={() => pauseTask(tk.id)}>
                            {t("dp.pause")}
                          </button>
                        )}
                        {(tk.status === "paused" || tk.status === "failed") && (
                          <button type="button" className="dp2-q-link primary" onClick={() => resumeTask(tk.id)}>
                            {t("dp.resume")}
                          </button>
                        )}
                        {(tk.status === "running" || tk.status === "queued" || tk.status === "paused") && (
                          <button type="button" className="dp2-q-link danger" onClick={() => cancelTask(tk.id)}>
                            {t("dp.cancel")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {/* 4. Persisted History Records */}
              {showDone &&
                records.map((rec) => (
                  <tr key={`rec:${rec.id}`} className="dp2-q-row done">
                    <td className="ellipsis" title={rec.title}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%" }}>
                        <FileTypeIcon kind={inferFileIconKind(rec.title, false)} size={15} />
                        <span className="ellipsis">{rec.title}</span>
                      </span>
                    </td>
                    <td>
                      <span className={`dp2-st-tag ${rec.outgoing ? "sent" : "received"}`}>
                        {rec.outgoing ? t("dp.stSent") : t("dp.stReceived")}
                      </span>
                    </td>
                    <td className="mono">{rec.sizeBytes != null && rec.sizeBytes > 0 ? fmtBytes(rec.sizeBytes) : "—"}</td>
                    <td className="ellipsis muted mono" title={rec.srcPath || rec.peerName || rec.preview}>
                      {rec.srcPath || (rec.outgoing ? t("dp.localDevice") : rec.peerName || "—")}
                    </td>
                    <td className="ellipsis muted mono" title={rec.dstPath || rec.path || rec.preview}>
                      {rec.dstPath || rec.path || (rec.outgoing ? rec.peerName || "—" : rec.preview)}
                    </td>
                    <td>
                      <div className="dp2-q-ops">
                        {rec.url && (
                          <button
                            type="button"
                            className="dp2-q-link primary"
                            onClick={() =>
                              void (IOS ? openIosUrl(rec.url!) : invoke("scandrop_open_url", { url: rec.url }))
                            }
                          >
                            <IconExternal size={11} />
                          </button>
                        )}
                        {rec.path && !rec.dangerous && (
                          <button
                            type="button"
                            className="dp2-q-link primary"
                            onClick={() =>
                              void (IOS ? shareIosFile(rec.path!) : invoke("scandrop_open_file", { path: rec.path }))
                            }
                          >
                            {t(IOS ? "sd.shareFile" : "sd.openFile")}
                          </button>
                        )}
                        {rec.path && !IOS && (
                          <button
                            type="button"
                            className="dp2-q-link"
                            onClick={() => void invoke("scandrop_open_folder", { path: rec.path })}
                          >
                            {t("sd.openFolder")}
                          </button>
                        )}
                        {!rec.dangerous && !rec.path && (
                          <button type="button" className="dp2-q-link" onClick={() => onCopyRecord(rec)}>
                            <IconCopy size={11} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="dp2-q-link danger"
                          title={t("sd.removeRecord")}
                          onClick={() => onRemoveRecord(rec.id)}
                        >
                          <IconClose size={11} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Inline File Preview Modal (Portaled to document.body & viewport-bounded) */}
      {preview && createPortal(
        <div
          className="modal-backdrop"
          style={{ zIndex: 1400 }}
          onPointerDown={(e) => e.target === e.currentTarget && closePreview()}
        >
          <div className="modal fx-preview-modal" role="dialog" aria-modal="true" aria-label={preview.entry.name}>
            <div className="fx-head">
              <div className="fx-preview-title-wrap">
                <strong className="ellipsis" title={preview.entry.path}>{preview.entry.name}</strong>
                {!preview.entry.isDir && preview.entry.size > 0 && (
                  <span className="fx-preview-meta mono">{fmtBytes(preview.entry.size)}</span>
                )}
              </div>
              <div className="fx-head-actions">
                {(() => {
                  const other = preview.side === "left" ? rightState : leftState;
                  const canSendPreview = !!other.adapter && !!other.cwd && !preview.entry.isDir;
                  return (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={!canSendPreview}
                      onClick={() => {
                        enqueueEntries(preview.side, [preview.entry]);
                        closePreview();
                      }}
                    >
                      {preview.side === "left" ? <IconArrowRight size={12} /> : <IconArrowLeft size={12} />}
                      <span>{t("dp.sendNow")}</span>
                    </button>
                  );
                })()}
                {!preview.loading && !preview.error && preview.kind === "text" && preview.text !== undefined && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      if (IOS) void writeIosClipboard(preview.text || "");
                      else void navigator.clipboard?.writeText(preview.text || "");
                      onNotify(t("qr.copied"));
                    }}
                  >
                    <IconCopy size={12} /> {t("sd.copy")}
                  </button>
                )}
                {!preview.loading && !preview.error && preview.kind === "image" && preview.blobUrl && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setPreviewZoomed((z) => !z)}
                  >
                    {t(previewZoomed ? "dp.previewZoomReset" : "dp.previewZoomIn")}
                  </button>
                )}
                {preview.adapter.id === "local" && api.kind === "desktop" && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void invoke("scandrop_open_file", { path: preview.entry.path })}
                  >
                    <IconExternal size={12} /> {t("dp.ctxOpen")}
                  </button>
                )}
                <button type="button" className="icon-btn" onClick={closePreview} aria-label={t("common.close")}>
                  <IconClose size={15} />
                </button>
              </div>
            </div>
            <div className={`fx-preview-body ${previewZoomed ? "zoomed" : ""}`}>
              {preview.loading && <div className="muted small">{t("sd.loading")}</div>}
              {preview.error && <div className="wd-status err">{preview.error}</div>}
              {!preview.loading && !preview.error && preview.kind === "text" && (
                <>
                  {preview.truncated && <div className="muted small">{t("explorer.previewTruncated")}</div>}
                  <pre className="fx-preview-text">{preview.text}</pre>
                  {IOS && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void writeIosClipboard(preview.text || "")}
                    >
                      <IconCopy size={12} /> {t("sd.copy")}
                    </button>
                  )}
                </>
              )}
              {!preview.loading && !preview.error && preview.kind === "image" && preview.blobUrl && (
                <img
                  className={`fx-preview-img ${previewZoomed ? "zoomed" : ""}`}
                  src={preview.blobUrl}
                  alt={preview.entry.name}
                  title={t(previewZoomed ? "dp.previewZoomReset" : "dp.previewZoomIn")}
                  onClick={() => setPreviewZoomed((z) => !z)}
                />
              )}
              {!preview.loading && !preview.error && preview.kind === "pdf" && preview.blobUrl && (
                <iframe className="fx-preview-pdf" src={preview.blobUrl} title={preview.entry.name} />
              )}
              {!preview.loading && !preview.error && preview.kind === "audio" && preview.blobUrl && (
                <audio controls src={preview.blobUrl} style={{ width: "100%", maxWidth: 520 }} />
              )}
              {!preview.loading && !preview.error && preview.kind === "video" && preview.blobUrl && (
                <video controls src={preview.blobUrl} style={{ maxWidth: "100%", maxHeight: "calc(100vh - 152px)", borderRadius: 8 }} />
              )}
              {!preview.loading && !preview.error && preview.kind === "unsupported" && (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, padding: "28px 16px", textAlign: "center" }}>
                  <FileTypeIcon kind={inferFileIconKind(preview.entry.name, false, false)} size={42} />
                  <strong style={{ fontSize: 15, wordBreak: "break-all" }}>{preview.entry.name}</strong>
                  <span className="muted small mono">
                    {fmtBytes(preview.entry.size)}
                    {preview.entry.mtime ? ` · ${fmtTime(preview.entry.mtime)}` : ""}
                  </span>
                  <span className="muted small mono" style={{ maxWidth: 460, wordBreak: "break-all" }}>
                    {preview.entry.path}
                  </span>
                  <span className="muted small">{t("dp.previewUnsupported")}</span>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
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

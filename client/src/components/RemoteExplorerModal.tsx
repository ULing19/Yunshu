import { saveDownload, writeIosClipboard } from "../lib/download";
import { IOS } from "../lib/ios";
// 远端资源管理器弹窗：支持盘符/快捷目录、任意路径直达、上传/下载/新建文件夹/重命名/删除，
// 以及常见格式（图片、文本/代码/日志/Markdown、PDF、音频、视频）的直接在线预览。
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type FsEntry, type FsRoot } from "../lib/api";
import { useT } from "../lib/i18n";
import { errorText } from "../lib/messages";
import {
  detectPreviewKind,
  fmtBytes,
  joinRemotePath,
  mimeForName,
  PREVIEW_MEDIA_MAX_BYTES,
  PREVIEW_TEXT_MAX_BYTES,
  RemoteToolLink,
  type PreviewKind,
  type RemoteTarget,
} from "../lib/remoteTools";
import {
  IconArrowUp,
  IconClose,
  IconCopy,
  IconDrop,
  IconEye,
  IconFolder,
  IconFolderPlus,
  IconPencil,
  IconRefresh,
  IconTerminal,
} from "./Icons";
import { FileTypeIcon, inferFileIconKind } from "./FileIcons";

interface PreviewState {
  entry: FsEntry;
  kind: Exclude<PreviewKind, null>;
  loading: boolean;
  progress?: { done: number; total: number };
  text?: string;
  truncated?: boolean;
  blobUrl?: string;
  error?: string;
}

export function RemoteExplorerModal({
  target,
  onClose,
  onOpenTerminal,
}: {
  target: RemoteTarget;
  onClose: () => void;
  onOpenTerminal?: (cwd: string) => void;
}) {
  const t = useT();
  const linkRef = useRef<RemoteToolLink | null>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [connecting, setConnecting] = useState(true);
  const [connError, setConnError] = useState<string | null>(null);
  const [roots, setRoots] = useState<FsRoot[]>([]);
  const [sep, setSep] = useState("\\");
  const [cwd, setCwd] = useState("");
  const [pathInput, setPathInput] = useState("");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busyTask, setBusyTask] = useState<string | null>(null);
  const [fsDialog, setFsDialog] = useState<
    | { kind: "mkdir"; value: string }
    | { kind: "rename"; entry: FsEntry; value: string }
    | { kind: "delete"; entry: FsEntry }
    | null
  >(null);
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const clearPreviewUrl = (p: PreviewState | null) => {
    if (p?.blobUrl) URL.revokeObjectURL(p.blobUrl);
  };

  const loadDir = useCallback(async (path: string) => {
    const link = linkRef.current;
    if (!link) return;
    setLoadingList(true);
    setListError(null);
    try {
      const resp = await link.fsCall({ op: "list", path });
      if (resp.kind === "err") {
        setListError(resp.message);
      } else if (resp.kind === "listing") {
        setCwd(resp.path);
        setPathInput(resp.path);
        setParentPath(resp.parent ?? null);
        setEntries(resp.entries);
      }
    } catch (e) {
      setListError(errorText(e));
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const link = new RemoteToolLink();
    linkRef.current = link;

    (async () => {
      try {
        await link.connect(target);
        if (!alive) return;
        const r = await link.fsCall({ op: "roots" });
        if (!alive) return;
        if (r.kind === "roots") {
          setRoots(r.roots);
          setSep(r.sep || "\\");
          const initial = r.home || r.roots[0]?.path || "";
          setConnecting(false);
          await loadDir(initial);
        } else if (r.kind === "err") {
          setConnError(r.message);
          setConnecting(false);
        }
      } catch (e) {
        if (!alive) return;
        setConnError(errorText(e));
        setConnecting(false);
      }
    })();

    const ownerWin = backdropRef.current?.ownerDocument?.defaultView ?? window;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPreview((cur) => {
          if (cur) {
            clearPreviewUrl(cur);
            return null;
          }
          onClose();
          return null;
        });
      }
    };
    ownerWin.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      ownerWin.removeEventListener("keydown", onKey);
      link.dispose();
      linkRef.current = null;
    };
  }, [target, loadDir, onClose]);

  useEffect(() => {
    return () => {
      setPreview((cur) => {
        clearPreviewUrl(cur);
        return null;
      });
    };
  }, []);

  const flashStatus = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => setStatusMsg((cur) => (cur === msg ? null : cur)), 3200);
  };

  const openPreview = async (entry: FsEntry) => {
    const kind = detectPreviewKind(entry.name);
    if (!kind) {
      void downloadEntry(entry);
      return;
    }
    const link = linkRef.current;
    if (!link) return;
    setPreview((cur) => {
      clearPreviewUrl(cur);
      return { entry, kind, loading: true };
    });
    try {
      const limit = kind === "text" ? PREVIEW_TEXT_MAX_BYTES : PREVIEW_MEDIA_MAX_BYTES;
      if (kind !== "text" && entry.size > limit) {
        setPreview({
          entry,
          kind,
          loading: false,
          error: t("explorer.previewTooLarge", { max: fmtBytes(limit) }),
        });
        return;
      }
      const { bytes, truncated } = await link.readFileAll(entry.path, limit, (done, total) => {
        setPreview((cur) => (cur?.entry.path === entry.path ? { ...cur, progress: { done, total } } : cur));
      });
      if (kind === "text") {
        const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        setPreview({ entry, kind, loading: false, text, truncated });
      } else {
        const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeForName(entry.name) });
        const blobUrl = URL.createObjectURL(blob);
        setPreview({ entry, kind, loading: false, blobUrl });
      }
    } catch (e) {
      setPreview({ entry, kind, loading: false, error: errorText(e) });
    }
  };

  const downloadEntry = async (entry: FsEntry) => {
    const link = linkRef.current;
    if (!link || busyTask) return;
    setBusyTask(t("explorer.downloading", { name: entry.name, pct: 0 }));
    try {
      const { bytes } = await link.readFileAll(entry.path, undefined, (done, total) => {
        const pct = total > 0 ? Math.min(100, Math.round((done * 100) / total)) : 100;
        setBusyTask(t("explorer.downloading", { name: entry.name, pct }));
      });
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeForName(entry.name) });
      await saveDownload(blob, entry.name);
      void api.scandrop?.recordTransfer?.({
        outgoing: false,
        title: entry.name,
        sizeBytes: bytes.byteLength,
        srcPath: entry.path,
        dstPath: "",
        peerName: target.name,
      });
      flashStatus(t("explorer.downloaded", { name: entry.name }));
    } catch (e) {
      setListError(errorText(e));
    } finally {
      setBusyTask(null);
    }
  };

  const uploadFiles = async (files: FileList | File[]) => {
    const link = linkRef.current;
    if (!link || !cwd || busyTask) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    try {
      for (const f of list) {
        const buf = new Uint8Array(await f.arrayBuffer());
        const remotePath = joinRemotePath(cwd, f.name, sep);
        setBusyTask(t("explorer.uploading", { name: f.name, pct: 0 }));
        await link.uploadFile(remotePath, buf, (done, total) => {
          const pct = total > 0 ? Math.min(100, Math.round((done * 100) / total)) : 100;
          setBusyTask(t("explorer.uploading", { name: f.name, pct }));
        });
        void api.scandrop?.recordTransfer?.({
          outgoing: true,
          title: f.name,
          sizeBytes: buf.byteLength,
          srcPath: f.name,
          dstPath: remotePath,
          peerName: target.name,
        });
      }
      flashStatus(t("explorer.uploaded", { count: list.length }));
      await loadDir(cwd);
    } catch (e) {
      setListError(errorText(e));
    } finally {
      setBusyTask(null);
    }
  };

  const createFolder = () => {
    if (!linkRef.current || !cwd) return;
    setFsDialog({ kind: "mkdir", value: "" });
  };

  const renameEntry = (entry: FsEntry) => {
    if (!linkRef.current) return;
    setFsDialog({ kind: "rename", entry, value: entry.name });
  };

  const deleteEntry = (entry: FsEntry) => {
    if (!linkRef.current) return;
    setFsDialog({ kind: "delete", entry });
  };

  const submitFsDialog = async () => {
    const link = linkRef.current;
    const dlg = fsDialog;
    if (!link || !dlg) return;
    setFsDialog(null);
    if (dlg.kind === "mkdir") {
      const name = dlg.value.trim();
      if (!name || !cwd) return;
      const r = await link.fsCall({ op: "mkdir", path: joinRemotePath(cwd, name, sep) });
      if (r.kind === "err") setListError(r.message);
      else {
        flashStatus(t("explorer.created", { name }));
        await loadDir(cwd);
      }
    } else if (dlg.kind === "rename") {
      const next = dlg.value.trim();
      if (!next || next === dlg.entry.name) return;
      const baseDir = cwd || dlg.entry.path.slice(0, Math.max(0, dlg.entry.path.lastIndexOf(sep)));
      const r = await link.fsCall({ op: "rename", from: dlg.entry.path, to: joinRemotePath(baseDir, next, sep) });
      if (r.kind === "err") setListError(r.message);
      else await loadDir(cwd);
    } else if (dlg.kind === "delete") {
      const r = await link.fsCall({ op: "delete", path: dlg.entry.path });
      if (r.kind === "err") setListError(r.message);
      else {
        flashStatus(t("explorer.deleted", { name: dlg.entry.name }));
        await loadDir(cwd);
      }
    }
  };

  const rootLabel = (r: FsRoot) => {
    if (r.kind === "shortcut") {
      if (r.label === "Desktop") return t("explorer.rootDesktop");
      if (r.label === "Downloads") return t("explorer.rootDownloads");
      if (r.label === "Documents") return t("explorer.rootDocuments");
      if (r.label === "Home") return t("explorer.rootHome");
    }
    return r.label;
  };

  return (
    <div
      ref={backdropRef}
      className="modal-backdrop"
      data-tauri-drag-region="false"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
      style={{ zIndex: 1200 }}
    >
      <div
        className="modal fx-modal"
        role="dialog"
        aria-modal="true"
        style={{
          width: IOS ? "100vw" : undefined,
          height: IOS ? "var(--ios-height, 100dvh)" : undefined,
          paddingTop: IOS ? "env(safe-area-inset-top, 0px)" : undefined,
          paddingBottom: IOS ? "var(--safe-bottom, 0px)" : undefined,
          borderRadius: IOS ? 0 : undefined,
        }}
      >
        {/* 顶栏 */}
        <div className="fx-head">
          <div className="fx-head-title">
            <span className="fx-head-icon"><IconFolder size={18} /></span>
            <div className="fx-head-text">
              <strong className="ellipsis">{target.name}</strong>
              <span className="muted small ellipsis">{t("explorer.title")}</span>
            </div>
          </div>
          <div className="fx-head-actions">
            {onOpenTerminal && (
              <button
                type="button"
                className="btn btn-sm"
                title={t("terminal.openHere")}
                onClick={() => onOpenTerminal(cwd)}
              >
                <IconTerminal size={14} />
                <span>{t("terminal.title")}</span>
              </button>
            )}
            <button type="button" className="icon-btn" title={t("sd.close")} onClick={onClose}>
              <IconClose size={16} />
            </button>
          </div>
        </div>

        {/* 地址栏 + 操作按钮 */}
        <div className="fx-bar">
          <button
            type="button"
            className="icon-btn fx-up"
            disabled={connecting || parentPath === null}
            onClick={() => parentPath !== null && void loadDir(parentPath)}
            title={t("explorer.up")}
            aria-label={t("explorer.up")}
          >
            <IconArrowUp size={15} />
          </button>
          <form
            className="fx-path"
            onSubmit={(e) => {
              e.preventDefault();
              void loadDir(pathInput);
            }}
          >
            <input
              className="input mono fx-path-input"
              value={pathInput}
              placeholder={t("explorer.pathPlaceholder")}
              aria-label={t("explorer.pathPlaceholder")}
              disabled={connecting}
              onChange={(e) => setPathInput(e.target.value)}
            />
            <button type="submit" className="btn btn-sm" disabled={connecting || loadingList}>
              {t("explorer.go")}
            </button>
          </form>
          <button
            type="button"
            className="icon-btn"
            title={t("account.sessions.refresh")}
            disabled={connecting || loadingList}
            onClick={() => void loadDir(cwd)}
          >
            <IconRefresh size={14} />
          </button>
          <button
            type="button"
            className="btn btn-sm fx-action"
            disabled={connecting || !cwd || !!busyTask}
            onClick={() => void createFolder()}
          >
            <IconFolderPlus size={14} />
            <span>{t("explorer.mkdir")}</span>
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary fx-action"
            disabled={connecting || !cwd || !!busyTask}
            onClick={() => fileInputRef.current?.click()}
          >
            <IconDrop size={13} />
            <span>{t("explorer.upload")}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              if (e.target.files?.length) void uploadFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>

        {/* 主区域：左侧快捷入口 + 右侧文件列表 */}
        <div className="fx-body">
          <aside className="fx-side" aria-label={t("explorer.roots")}>
            {roots.map((r) => {
              const active = cwd.toLowerCase() === r.path.toLowerCase();
              return (
                <button
                  key={`${r.kind}:${r.path}`}
                  type="button"
                  className={`dd-item fx-root ${active ? "active" : ""}`}
                  onClick={() => void loadDir(r.path)}
                  title={r.path}
                >
                  <span className="ellipsis">{rootLabel(r)}</span>
                </button>
              );
            })}
          </aside>

          <div
            className={`fx-main ${dragOver ? "dropping" : ""}`}
            onDragOver={(e) => {
              if (!cwd) return;
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) void uploadFiles(e.dataTransfer.files);
            }}
          >
            {(connError || listError) && (
              <div className="fx-error" role="alert">
                <span className="ellipsis">{connError || listError}</span>
                <button
                  type="button"
                  className="text-btn"
                  aria-label={t("common.close")}
                  onClick={() => {
                    setConnError(null);
                    setListError(null);
                  }}
                >
                  ✕
                </button>
              </div>
            )}

            {connecting ? (
              <div className="fx-state">
                <span className="spinner" />
                <span className="muted">{t("session.connecting")}</span>
              </div>
            ) : loadingList ? (
              <div className="fx-state">
                <span className="spinner" />
                <span className="muted">{t("sd.loading")}</span>
              </div>
            ) : entries.length === 0 ? (
              <div className="fx-state">
                <span className="muted small">{t("explorer.empty")}</span>
              </div>
            ) : (
              <div className="fx-list">
                {entries.map((entry) => {
                  const previewable = !entry.isDir && detectPreviewKind(entry.name) !== null;
                  return (
                    <div
                      key={entry.path}
                      className="fx-row"
                      onClick={() => {
                        if (entry.isDir) void loadDir(entry.path);
                        else if (previewable) void openPreview(entry);
                        else void downloadEntry(entry);
                      }}
                    >
                      <span className={`fx-row-icon ${entry.isDir ? "dir" : ""}`}>
                        <FileTypeIcon kind={inferFileIconKind(entry.name, entry.isDir)} size={18} />
                      </span>
                      <span className="ellipsis fx-row-name">{entry.name}</span>
                      <span className="muted small mono fx-row-size">
                        {entry.isDir ? "—" : fmtBytes(entry.size)}
                      </span>
                      <div className="fx-row-actions" onClick={(e) => e.stopPropagation()}>
                        {previewable && (
                          <button
                            type="button"
                            className="icon-btn"
                            title={t("explorer.preview")}
                            onClick={() => void openPreview(entry)}
                          >
                            <IconEye size={14} />
                          </button>
                        )}
                        {!entry.isDir && (
                          <button
                            type="button"
                            className="icon-btn"
                            title={t("session.download")}
                            disabled={!!busyTask}
                            onClick={() => void downloadEntry(entry)}
                          >
                            ↓
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          title={t("devices.rename")}
                          onClick={() => void renameEntry(entry)}
                        >
                          <IconPencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title={t("explorer.delete")}
                          onClick={() => void deleteEntry(entry)}
                        >
                          <IconClose size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* 底部状态条 */}
            <div className="fx-foot">
              <span className="muted ellipsis">
                {busyTask || statusMsg || t("explorer.count", { count: entries.length })}
              </span>
              <span className="muted small fx-foot-hint">{t("explorer.dropHint")}</span>
            </div>
          </div>

          {/* 常见格式直接预览浮层 */}
          {preview && (
            <div className="fx-preview">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 14px",
                  borderBottom: "1px solid var(--border)",
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>
                    {preview.entry.name}
                  </div>
                  <div className="muted small mono">
                    {fmtBytes(preview.entry.size)}
                    {preview.truncated ? ` · ${t("explorer.previewTruncated")}` : ""}
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {preview.text !== undefined && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        void writeIosClipboard(preview.text!);
                        flashStatus(t("sd.toastCopied"));
                      }}
                    >
                      <IconCopy size={13} />
                      <span>{t("sd.copy")}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void downloadEntry(preview.entry)}
                  >
                    {t("session.download")}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => {
                      clearPreviewUrl(preview);
                      setPreview(null);
                    }}
                  >
                    <IconClose size={16} />
                  </button>
                </div>
              </div>

              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflow: "auto",
                  display: "flex",
                  alignItems: preview.kind === "text" || preview.kind === "pdf" ? "stretch" : "center",
                  justifyContent: preview.kind === "text" || preview.kind === "pdf" ? "stretch" : "center",
                  padding: preview.kind === "pdf" ? 0 : 16,
                }}
              >
                {preview.loading ? (
                  <div style={{ margin: "auto", display: "flex", alignItems: "center", gap: 10 }}>
                    <span className="spinner" />
                    <span className="muted">
                      {preview.progress && preview.progress.total > 0
                        ? `${Math.round((preview.progress.done * 100) / preview.progress.total)}%`
                        : t("sd.loading")}
                    </span>
                  </div>
                ) : preview.error ? (
                  <div style={{ margin: "auto", textAlign: "center" }}>
                    <p style={{ color: "var(--err, #ef4444)", marginBottom: 12 }}>{preview.error}</p>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void downloadEntry(preview.entry)}
                    >
                      {t("session.download")}
                    </button>
                  </div>
                ) : preview.kind === "image" && preview.blobUrl ? (
                  <img
                    src={preview.blobUrl}
                    alt={preview.entry.name}
                    style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: 8 }}
                  />
                ) : preview.kind === "text" ? (
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      width: "100%",
                      fontSize: 12.5,
                      lineHeight: 1.55,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      userSelect: "text",
                    }}
                  >
                    {preview.text}
                  </pre>
                ) : preview.kind === "pdf" && preview.blobUrl ? (
                  <iframe
                    src={preview.blobUrl}
                    title={preview.entry.name}
                    style={{ width: "100%", height: "100%", border: "none" }}
                  />
                ) : preview.kind === "audio" && preview.blobUrl ? (
                  <audio src={preview.blobUrl} controls autoPlay style={{ width: "min(480px, 90%)" }} />
                ) : preview.kind === "video" && preview.blobUrl ? (
                  <video
                    src={preview.blobUrl}
                    controls
                    autoPlay
                    style={{ maxWidth: "100%", maxHeight: "100%", borderRadius: 8 }}
                  />
                ) : null}
              </div>
            </div>
          )}
        </div>
        {fsDialog && (
          <div
            className="modal-backdrop"
            style={{ zIndex: 1300 }}
            onPointerDown={(e) => e.target === e.currentTarget && setFsDialog(null)}
          >
            <div className="modal" style={{ maxWidth: 380 }}>
              <h3>
                {fsDialog.kind === "mkdir"
                  ? t("explorer.mkdirPrompt")
                  : fsDialog.kind === "rename"
                    ? t("explorer.renamePrompt")
                    : t("explorer.delete")}
              </h3>
              {fsDialog.kind === "delete" ? (
                <p className="muted small">{t("explorer.deleteConfirm", { name: fsDialog.entry.name })}</p>
              ) : (
                <input
                  className="sp-input"
                  autoFocus
                  value={fsDialog.value}
                  onChange={(e) => setFsDialog({ ...fsDialog, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submitFsDialog();
                  }}
                />
              )}
              <div className="modal-actions">
                <button type="button" className="ghost-btn" onClick={() => setFsDialog(null)}>
                  {t("confirm.cancel")}
                </button>
                <button
                  type="button"
                  className="primary-btn compact"
                  style={fsDialog.kind === "delete" ? { background: "var(--bad)" } : undefined}
                  onClick={() => void submitFsDialog()}
                >
                  {fsDialog.kind === "delete" ? t("explorer.delete") : t("qr.importApply")}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

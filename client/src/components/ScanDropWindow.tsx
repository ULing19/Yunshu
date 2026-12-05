import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { encodeQrMatrix } from "../lib/qr";
import { formatScanDropServerInvite, parseAnyInvite } from "../lib/qrInvite";
import { ScanDropRtcBridge } from "../lib/scandropRtc";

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

interface ScanDropSnapshot {
  configured: boolean;
  scandropUrl: string;
  scandropHotkey: string;
  scandropFloatEnabled: boolean;
  dropTempDays: number;
  roomId: string;
  selfClientId?: string | null;
  qrUrl: string;
  wsConnected: boolean;
  peerCount: number;
  peerIds: string[];
  peerName?: string | null;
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

type ViewTab = "transfer" | "pair" | "settings";

function QrSvg({ text, size = 176 }: { text: string; size?: number }) {
  const matrix = useMemo(() => (text ? encodeQrMatrix(text) : []), [text]);
  if (!matrix.length) return null;
  const n = matrix.length;
  const pad = 2;
  const viewSize = n + pad * 2;
  const rects: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        rects.push(`M${c + pad},${r + pad}h1v1h-1z`);
      }
    }
  }
  return (
    <svg
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      width={size}
      height={size}
      style={{
        background: "#ffffff",
        borderRadius: 12,
        padding: 6,
        display: "block",
        boxShadow: "0 4px 18px rgba(0, 0, 0, 0.28)",
      }}
    >
      <path d={rects.join("")} fill="#0f172a" />
    </svg>
  );
}

export function ScanDropWindow() {
  const [snap, setSnap] = useState<ScanDropSnapshot | null>(null);
  const [tab, setTab] = useState<ViewTab>("pair");
  const tabRef = useRef<ViewTab>("pair");
  tabRef.current = tab;
  const prevPeersRef = useRef(0);

  const [pairQrKind, setPairQrKind] = useState<"room" | "server">("room");
  const [urlInput, setUrlInput] = useState("");
  const [hotkeyInput, setHotkeyInput] = useState("");
  const [floatEnabledInput, setFloatEnabledInput] = useState(true);
  const [tempDaysInput, setTempDaysInput] = useState("7");

  const [textDraft, setTextDraft] = useState("");
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string, ms = 2200) => {
    setBusyMsg(msg);
    window.setTimeout(() => setBusyMsg((cur) => (cur === msg ? null : cur)), ms);
  };

  useEffect(() => {
    const rtc = new ScanDropRtcBridge();
    void rtc.start();

    invoke<ScanDropSnapshot>("scandrop_state").then((s) => {
      const totalPeers = s.peerCount + (s.remotePeerCount ?? 0);
      setSnap(s);
      rtc.reconcile(s);
      prevPeersRef.current = totalPeers;
      setUrlInput(s.scandropUrl);
      setHotkeyInput(s.scandropHotkey);
      setFloatEnabledInput(s.scandropFloatEnabled !== false);
      setTempDaysInput(String(s.dropTempDays));
      if (totalPeers > 0) {
        setTab("transfer");
      } else if (!s.configured) {
        setTab("settings");
      } else {
        setTab("pair");
      }
    });

    const unlistenState = listen<ScanDropSnapshot>("scandrop://state", (ev) => {
      const next = ev.payload;
      const prevPeers = prevPeersRef.current;
      const nextPeers = next.peerCount + (next.remotePeerCount ?? 0);
      prevPeersRef.current = nextPeers;
      setSnap(next);
      rtc.reconcile(next);
      // 首次配对或远控设备接入时自动切到独立的文件传输页，不再用配对二维码占屏
      if (prevPeers === 0 && nextPeers > 0 && (tabRef.current === "pair" || tabRef.current === "settings")) {
        setTab("transfer");
      }
    });

    const win = getCurrentWebviewWindow();
    const unlistenDrop = win.onDragDropEvent(async (ev) => {
      if (ev.payload.type === "over" || ev.payload.type === "enter") {
        setDragActive(true);
      } else if (ev.payload.type === "leave") {
        setDragActive(false);
      } else if (ev.payload.type === "drop") {
        setDragActive(false);
        const paths = ev.payload.paths;
        if (paths.length > 0) {
          if (prevPeersRef.current <= 0) {
            showToast("尚未连接手机或平板，请先扫码配对或在平板端连接本机", 3200);
            return;
          }
          showToast(`正在发送 ${paths.length} 个文件…`, 3500);
          try {
            await invoke("scandrop_send_files", { paths });
            setTab("transfer");
            showToast(`已发送 ${paths.length} 个文件`);
          } catch (e) {
            showToast(`发送失败：${String(e)}`, 3200);
          }
        }
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (tabRef.current === "settings") {
          setTab(prevPeersRef.current > 0 ? "transfer" : "pair");
        } else {
          void win.close();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      rtc.dispose();
      window.removeEventListener("keydown", onKeyDown);
      unlistenState.then((fn) => fn());
      unlistenDrop.then((fn) => fn());
    };
  }, []);

  if (!snap) {
    return (
      <div
        style={{
          height: "100vh",
          background: "#0b0f17",
          color: "#94a3b8",
          fontFamily: "system-ui, -apple-system, sans-serif",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 12,
        }}
      >
        加载中…
      </div>
    );
  }

  const closeWindow = () => {
    void getCurrentWebviewWindow().close();
  };

  const saveConfig = async () => {
    const days = Math.max(0, Number.parseInt(tempDaysInput, 10) || 0);
    let cleanUrl = urlInput.trim();
    const parsed = parseAnyInvite(cleanUrl);
    if (parsed?.kind === "scandropServer") {
      cleanUrl = parsed.url;
      setUrlInput(cleanUrl);
    }
    setBusyMsg(null);
    try {
      await invoke("scandrop_save_settings", {
        scandropUrl: cleanUrl,
        scandropHotkey: hotkeyInput.trim(),
        scandropFloatEnabled: floatEnabledInput,
        dropTempDays: days,
      });
      if (floatEnabledInput) {
        const hasAny = snap.peerCount > 0 || (snap.remotePeerCount ?? 0) > 0;
        setTab(hasAny ? "transfer" : "pair");
      }
    } catch (e) {
      showToast(`保存失败：${String(e)}`, 3000);
    }
  };

  const sendClipboard = async () => {
    try {
      await invoke("scandrop_send_clipboard");
      showToast("已发送剪贴板");
    } catch (e) {
      showToast(`发送失败：${String(e)}`, 2800);
    }
  };

  const sendText = async () => {
    const trimmed = textDraft.trim();
    if (!trimmed) return;
    try {
      await invoke("scandrop_send_text", { text: trimmed });
      setTextDraft("");
      showToast("已发送文本");
    } catch (e) {
      showToast(`发送失败：${String(e)}`, 2800);
    }
  };

  const onPickFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    showToast(`正在发送 ${files.length} 个文件…`, 4000);
    let ok = 0;
    for (const f of files) {
      try {
        const buf = await f.arrayBuffer();
        await invoke("scandrop_send_blob", {
          name: f.name,
          mime: f.type || "application/octet-stream",
          data: Array.from(new Uint8Array(buf)),
        });
        ok += 1;
      } catch (e) {
        showToast(`发送 ${f.name} 失败：${String(e)}`, 3000);
        break;
      }
    }
    if (ok > 0) showToast(`已发送 ${ok} 个文件`);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const clearRecords = async () => {
    await invoke("scandrop_clear_records");
    showToast("已清空传输记录", 1500);
  };

  const hasScanDrop = snap.peerCount > 0;
  const hasRemote = (snap.remotePeerCount ?? 0) > 0;
  const paired = hasScanDrop || hasRemote;
  const dotColor = paired ? "#22c55e" : snap.wsConnected ? "#38bdf8" : "#64748b";
  const routeLabel = snap.p2pConnected
    ? snap.p2pRoute === "lan"
      ? "局域网直连"
      : snap.p2pRoute === "ts"
        ? "Tailscale直连"
        : snap.p2pRoute === "ipv6"
          ? "IPv6直连"
          : "P2P直连"
    : "中继";
  const headerStatus =
    hasRemote && !hasScanDrop
      ? snap.remotePeerName
        ? `远控直连 · ${snap.remotePeerName}`
        : `远控直连 · ${snap.remotePeerCount} 台`
      : hasRemote && hasScanDrop
        ? `直连 · ${snap.peerName || snap.remotePeerName || "已连接"}`
        : hasScanDrop
          ? snap.peerName
            ? `${routeLabel} · ${snap.peerName}`
            : `已连接 ${snap.peerCount} 台（${routeLabel}）`
          : snap.wsConnected
            ? "待配对"
            : snap.configured
              ? snap.statusText
              : "未配置";

  let serverShareUri = "";
  if (snap.scandropUrl) {
    try {
      serverShareUri = formatScanDropServerInvite(snap.scandropUrl);
    } catch {
      serverShareUri = "";
    }
  }
  const activeQrUri = pairQrKind === "server" && serverShareUri ? serverShareUri : snap.qrUrl;

  return (
    <div
      style={{
        height: "100vh",
        background: "#0b0f17",
        color: "#e2e8f0",
        fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        border: dragActive ? "1.5px dashed #38bdf8" : "1px solid rgba(148, 163, 184, 0.16)",
        overflow: "hidden",
        userSelect: "none",
      }}
    >
      {/* 极简顶部拖拽栏 */}
      <div
        style={{
          height: 36,
          padding: "0 8px 0 12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: "1px solid rgba(148, 163, 184, 0.1)",
          flexShrink: 0,
        }}
      >
        <div
          data-tauri-drag-region
          style={{
            display: "flex",
            alignItems: "center",
            gap: 7,
            minWidth: 0,
            flex: 1,
            height: "100%",
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: dotColor,
              boxShadow: paired ? "0 0 8px #22c55e" : "none",
              flexShrink: 0,
            }}
          />
          <span
            data-tauri-drag-region
            style={{
              fontSize: 12,
              fontWeight: 500,
              color: paired ? "#e2e8f0" : "#94a3b8",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {headerStatus}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <button
            onClick={() => setTab((cur) => (cur === "settings" ? (paired ? "transfer" : "pair") : "settings"))}
            style={{
              ...iconBtnStyle,
              color: tab === "settings" ? "#38bdf8" : "#94a3b8",
            }}
            title="设置"
            aria-label="设置"
          >
            ⚙
          </button>
          <button onClick={closeWindow} style={iconBtnStyle} title="关闭 (Esc)" aria-label="关闭">
            ×
          </button>
        </div>
      </div>

      {/* 模块分离导航：文件传输 vs 配对/分享（不塞同一个视图；有远控直连时即使未配 ScanDrop 也可直接传文件） */}
      {(snap.configured || hasRemote) && tab !== "settings" && (
        <div
          style={{
            display: "flex",
            gap: 6,
            padding: "8px 12px 0",
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={() => setTab("transfer")}
            style={tab === "transfer" ? segBtnActiveStyle : segBtnStyle}
          >
            文件传输{snap.records.length > 0 ? ` (${snap.records.length})` : ""}
          </button>
          {snap.configured && (
            <button
              type="button"
              onClick={() => setTab("pair")}
              style={tab === "pair" ? segBtnActiveStyle : segBtnStyle}
            >
              {hasScanDrop ? "分享加入" : "扫码配对"}
            </button>
          )}
        </div>
      )}

      {/* 主内容区 */}
      <div
        style={{
          flex: 1,
          padding: "10px 12px 12px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          overflowY: "auto",
        }}
      >
        {snap.errorText && (
          <div
            style={{
              fontSize: 11,
              color: "#fca5a5",
              background: "rgba(127, 29, 29, 0.35)",
              border: "1px solid rgba(239, 68, 68, 0.35)",
              padding: "6px 8px",
              borderRadius: 8,
              lineHeight: 1.4,
            }}
          >
            {snap.errorText}
          </div>
        )}

        {/* 模块 A：设置页 */}
        {tab === "settings" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <label style={labelStyle}>ScanDrop 服务地址（支持粘贴 airhand://scandrop 配置码）</label>
            <input
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://drop.example.com/"
              style={inputStyle}
            />
            <label style={labelStyle}>全局快捷键</label>
            <input
              value={hotkeyInput}
              onChange={(e) => setHotkeyInput(e.target.value)}
              placeholder="Alt+Shift+Q"
              style={inputStyle}
            />
            <label style={labelStyle}>临时图片保留天数（0 不清理）</label>
            <input
              type="number"
              min={0}
              value={tempDaysInput}
              onChange={(e) => setTempDaysInput(e.target.value)}
              style={inputStyle}
            />
            <label
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: 12,
                color: "#cbd5e1",
                padding: "6px 2px",
                cursor: "pointer",
              }}
            >
              <span>启用桌面独立传文件悬浮窗</span>
              <input
                type="checkbox"
                checked={floatEnabledInput}
                onChange={(e) => setFloatEnabledInput(e.target.checked)}
                style={{ accentColor: "#38bdf8" }}
              />
            </label>
            <button onClick={saveConfig} style={{ ...primaryBtnStyle, marginTop: 4, width: "100%", padding: "8px 12px" }}>
              保存设置
            </button>
          </div>
        )}

        {/* 模块 B：独立配对 / 分享页 */}
        {tab === "pair" && (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, paddingTop: 4 }}>
            {paired ? (
              <div
                style={{
                  width: "100%",
                  fontSize: 11,
                  color: "#86efac",
                  background: "rgba(20, 83, 45, 0.28)",
                  border: "1px solid rgba(34, 197, 94, 0.28)",
                  borderRadius: 8,
                  padding: "6px 9px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  boxSizing: "border-box",
                }}
              >
                <span>已有 {snap.peerCount} 台设备在线，可扫码加入更多设备</span>
                <button style={miniBtnStyle} onClick={() => setTab("transfer")}>
                  去传文件
                </button>
              </div>
            ) : (
              <div style={{ fontSize: 11, color: "#94a3b8", textAlign: "center" }}>
                使用手机扫描二维码即可建立端到端加密通道
              </div>
            )}

            {serverShareUri && (
              <div style={{ display: "flex", gap: 6, width: "100%" }}>
                <button
                  type="button"
                  onClick={() => setPairQrKind("room")}
                  style={pairQrKind === "room" ? miniTabActiveStyle : miniTabStyle}
                >
                  当前房间二维码
                </button>
                <button
                  type="button"
                  onClick={() => setPairQrKind("server")}
                  style={pairQrKind === "server" ? miniTabActiveStyle : miniTabStyle}
                >
                  服务地址二维码
                </button>
              </div>
            )}

            <QrSvg text={activeQrUri} />

            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#94a3b8" }}>
              {pairQrKind === "room" ? (
                <>
                  <span>房间号</span>
                  <span
                    style={{
                      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                      color: "#e2e8f0",
                      letterSpacing: 1.2,
                      fontSize: 12,
                    }}
                  >
                    {snap.roomId}
                  </span>
                </>
              ) : (
                <span>扫码可同步 ScanDrop 服务地址</span>
              )}
            </div>

            <div style={{ display: "flex", gap: 8, width: "100%" }}>
              <button
                type="button"
                style={{ ...secondaryBtnStyle, flex: 1 }}
                onClick={() => {
                  if (!activeQrUri) return;
                  void navigator.clipboard.writeText(activeQrUri).then(() => {
                    setCopiedLink(true);
                    window.setTimeout(() => setCopiedLink(false), 1600);
                  });
                }}
              >
                {copiedLink ? "已复制链接" : "复制链接"}
              </button>
              {pairQrKind === "room" && (
                <button
                  type="button"
                  style={{ ...secondaryBtnStyle, flex: 1 }}
                  onClick={() => invoke("scandrop_refresh")}
                >
                  换新房间
                </button>
              )}
            </div>
          </div>
        )}

        {/* 模块 C：独立文件传输页（已配对或已建立远控连接时不显示配对码，支持任意文件、图片、文本与剪贴板） */}
        {tab === "transfer" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {hasRemote && !hasScanDrop && (
              <div
                style={{
                  fontSize: 11,
                  color: "#86efac",
                  background: "rgba(20, 83, 45, 0.28)",
                  border: "1px solid rgba(34, 197, 94, 0.28)",
                  borderRadius: 8,
                  padding: "6px 9px",
                  lineHeight: 1.4,
                }}
              >
                已通过远控直连 {snap.remotePeerName || "设备"}，拖入文件或发文字将直接传到对方平板/手机
              </div>
            )}
            {!paired && (
              <div
                style={{
                  fontSize: 11,
                  color: "#cbd5e1",
                  background: "rgba(30, 41, 59, 0.55)",
                  border: "1px solid rgba(148, 163, 184, 0.14)",
                  borderRadius: 8,
                  padding: "7px 9px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span>暂无已连接设备（可远控连接或扫码）</span>
                {snap.configured && (
                  <button style={primaryBtnStyle} onClick={() => setTab("pair")}>
                    去扫码配对
                  </button>
                )}
              </div>
            )}

            {/* 拖拽 / 选择任意文件与图片 */}
            <div
              onClick={() => paired && fileInputRef.current?.click()}
              style={{
                border: dragActive ? "1.5px dashed #38bdf8" : "1.5px dashed rgba(148, 163, 184, 0.25)",
                background: dragActive ? "rgba(56, 189, 248, 0.1)" : "rgba(15, 23, 42, 0.65)",
                borderRadius: 10,
                padding: "14px 10px",
                textAlign: "center",
                cursor: paired ? "pointer" : "default",
                opacity: paired ? 1 : 0.6,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 500, color: "#e2e8f0" }}>
                拖拽任意文件 / 图片到这里，或点击选择
              </div>
              <div style={{ fontSize: 11, color: "#64748b", marginTop: 3 }}>
                支持文档、压缩包、音视频、图片等所有格式
              </div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                style={{ display: "none" }}
                onChange={(e) => void onPickFiles(e.target.files)}
              />
            </div>

            {/* 发送文本 */}
            <div style={{ display: "flex", gap: 6 }}>
              <input
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && paired) void sendText();
                }}
                placeholder="输入文字或链接直接发送…"
                disabled={!paired}
                style={{ ...inputStyle, flex: 1, minWidth: 0, userSelect: "text" }}
              />
              <button
                type="button"
                disabled={!paired || !textDraft.trim()}
                onClick={() => void sendText()}
                style={{
                  ...primaryBtnStyle,
                  opacity: !paired || !textDraft.trim() ? 0.38 : 1,
                }}
              >
                发送
              </button>
            </div>

            {/* 剪贴板同步条（保留原有文字/图片剪贴板同步能力） */}
            <div
              style={{
                background: "rgba(30, 41, 59, 0.5)",
                border: "1px solid rgba(148, 163, 184, 0.12)",
                borderRadius: 10,
                padding: "8px 10px",
                display: "flex",
                flexDirection: "column",
                gap: 7,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <div
                  style={{
                    fontSize: 11,
                    color: "#94a3b8",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    flex: 1,
                  }}
                  title={snap.clipPreview.summary}
                >
                  剪贴板：<span style={{ color: "#e2e8f0" }}>{snap.clipPreview.summary}</span>
                </div>
                <button
                  type="button"
                  style={miniBtnStyle}
                  onClick={() => invoke("scandrop_refresh_clipboard")}
                  title="刷新剪贴板"
                >
                  ↻
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <label
                  style={{
                    fontSize: 11,
                    color: "#94a3b8",
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={snap.autoSendOnJoin}
                    onChange={(e) => invoke("scandrop_set_auto_send", { on: e.target.checked })}
                    style={{ margin: 0, accentColor: "#38bdf8" }}
                  />
                  扫码自动发剪贴板
                </label>
                <button
                  disabled={snap.clipPreview.kind === "none" || !paired}
                  onClick={sendClipboard}
                  style={{
                    ...primaryBtnStyle,
                    opacity: snap.clipPreview.kind === "none" || !paired ? 0.38 : 1,
                    cursor: snap.clipPreview.kind === "none" || !paired ? "default" : "pointer",
                  }}
                >
                  发剪贴板
                </button>
              </div>
            </div>

            {busyMsg && <div style={{ fontSize: 11, color: "#7dd3fc", textAlign: "center" }}>{busyMsg}</div>}

            {/* 传输记录（支持单条删除与一键清理记录） */}
            {snap.records.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                  <span style={{ fontSize: 11, color: "#64748b" }}>最近传输 ({snap.records.length})</span>
                  <button
                    type="button"
                    style={{ ...miniBtnStyle, color: "#fca5a5" }}
                    onClick={() => void clearRecords()}
                  >
                    清理记录
                  </button>
                </div>
                {snap.records.map((rec) => (
                  <div
                    key={rec.id}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                      padding: "7px 9px",
                      borderRadius: 8,
                      background: rec.dangerous ? "rgba(127, 29, 29, 0.25)" : "rgba(30, 41, 59, 0.45)",
                      border: rec.dangerous
                        ? "1px solid rgba(239, 68, 68, 0.45)"
                        : "1px solid rgba(148, 163, 184, 0.1)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          fontSize: 10,
                          padding: "1px 5px",
                          borderRadius: 4,
                          background: rec.outgoing ? "rgba(37, 99, 235, 0.3)" : "rgba(22, 163, 74, 0.28)",
                          color: rec.outgoing ? "#93c5fd" : "#86efac",
                          flexShrink: 0,
                        }}
                      >
                        {rec.outgoing ? "发" : "收"}
                      </span>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 500,
                          color: rec.dangerous ? "#fca5a5" : "#f1f5f9",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          flex: 1,
                        }}
                      >
                        {rec.title}
                      </div>
                      <button
                        type="button"
                        style={{ ...iconBtnStyle, width: 20, height: 20, fontSize: 12 }}
                        title="移除记录"
                        onClick={() => invoke("scandrop_remove_record", { id: rec.id })}
                      >
                        ×
                      </button>
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: rec.dangerous ? "#fecaca" : "#94a3b8",
                        wordBreak: "break-all",
                      }}
                    >
                      {rec.preview}
                    </div>
                    <div style={{ display: "flex", gap: 6, marginTop: 1 }}>
                      {rec.url && (
                        <button style={miniBtnStyle} onClick={() => invoke("scandrop_open_url", { url: rec.url })}>
                          打开链接
                        </button>
                      )}
                      {rec.path && !rec.dangerous && (
                        <button style={miniBtnStyle} onClick={() => invoke("scandrop_open_file", { path: rec.path })}>
                          打开文件
                        </button>
                      )}
                      {rec.path && (
                        <button style={miniBtnStyle} onClick={() => invoke("scandrop_open_folder", { path: rec.path })}>
                          打开目录
                        </button>
                      )}
                      {!rec.dangerous && (
                        <button style={miniBtnStyle} onClick={() => invoke("scandrop_copy_record", { id: rec.id })}>
                          复制
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const labelStyle: React.CSSProperties = {
  fontSize: 11,
  color: "#94a3b8",
};

const inputStyle: React.CSSProperties = {
  background: "#111827",
  color: "#f8fafc",
  border: "1px solid rgba(148, 163, 184, 0.2)",
  borderRadius: 7,
  padding: "6px 9px",
  fontSize: 12,
  outline: "none",
};

const iconBtnStyle: React.CSSProperties = {
  background: "transparent",
  color: "#94a3b8",
  border: "none",
  borderRadius: 6,
  width: 26,
  height: 26,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: 14,
  lineHeight: 1,
  cursor: "pointer",
};

const segBtnStyle: React.CSSProperties = {
  flex: 1,
  background: "rgba(30, 41, 59, 0.45)",
  color: "#94a3b8",
  border: "1px solid rgba(148, 163, 184, 0.12)",
  borderRadius: 8,
  padding: "6px 8px",
  fontSize: 12,
  fontWeight: 500,
  cursor: "pointer",
};

const segBtnActiveStyle: React.CSSProperties = {
  ...segBtnStyle,
  background: "rgba(37, 99, 235, 0.22)",
  color: "#e0f2fe",
  border: "1px solid rgba(56, 189, 248, 0.45)",
};

const miniTabStyle: React.CSSProperties = {
  flex: 1,
  background: "rgba(30, 41, 59, 0.4)",
  color: "#94a3b8",
  border: "1px solid rgba(148, 163, 184, 0.12)",
  borderRadius: 6,
  padding: "4px 6px",
  fontSize: 11,
  cursor: "pointer",
};

const miniTabActiveStyle: React.CSSProperties = {
  ...miniTabStyle,
  background: "rgba(56, 189, 248, 0.18)",
  color: "#7dd3fc",
  border: "1px solid rgba(56, 189, 248, 0.4)",
};

const primaryBtnStyle: React.CSSProperties = {
  background: "#2563eb",
  color: "#fff",
  border: "none",
  borderRadius: 6,
  padding: "5px 12px",
  fontSize: 11,
  fontWeight: 500,
  cursor: "pointer",
  flexShrink: 0,
};

const secondaryBtnStyle: React.CSSProperties = {
  background: "rgba(51, 65, 85, 0.65)",
  color: "#e2e8f0",
  border: "1px solid rgba(148, 163, 184, 0.16)",
  borderRadius: 7,
  padding: "6px 10px",
  fontSize: 11,
  fontWeight: 500,
  cursor: "pointer",
};

const miniBtnStyle: React.CSSProperties = {
  background: "rgba(51, 65, 85, 0.7)",
  color: "#e2e8f0",
  border: "none",
  borderRadius: 5,
  padding: "2px 8px",
  fontSize: 11,
  cursor: "pointer",
};

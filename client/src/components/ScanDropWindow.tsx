import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { encodeQrMatrix } from "../lib/qr";
import { ScanDropRtcBridge } from "../lib/scandropRtc";

interface ClipboardPreview {
  kind: "none" | "text" | "image";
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
  timestampMs: number;
}

interface ScanDropSnapshot {
  configured: boolean;
  scandropUrl: string;
  scandropHotkey: string;
  dropTempDays: number;
  roomId: string;
  selfClientId?: string | null;
  qrUrl: string;
  wsConnected: boolean;
  peerCount: number;
  peerIds: string[];
  peerName?: string | null;
  p2pConnected: boolean;
  p2pRoute?: string | null;
  statusText: string;
  errorText?: string | null;
  clipPreview: ClipboardPreview;
  autoSendOnJoin: boolean;
  records: DropRecord[];
}

function QrSvg({ text }: { text: string }) {
  const matrix = useMemo(() => (text ? encodeQrMatrix(text) : []), [text]);
  if (!matrix.length) return null;
  const n = matrix.length;
  const pad = 2;
  const size = n + pad * 2;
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
      viewBox={`0 0 ${size} ${size}`}
      width="172"
      height="172"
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
  const [editingCfg, setEditingCfg] = useState(false);
  const editingCfgRef = useRef(false);
  editingCfgRef.current = editingCfg;
  const [urlInput, setUrlInput] = useState("");
  const [hotkeyInput, setHotkeyInput] = useState("");
  const [tempDaysInput, setTempDaysInput] = useState("7");
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    const rtc = new ScanDropRtcBridge();
    void rtc.start();

    invoke<ScanDropSnapshot>("scandrop_state").then((s) => {
      setSnap(s);
      rtc.reconcile(s);
      setUrlInput(s.scandropUrl);
      setHotkeyInput(s.scandropHotkey);
      setTempDaysInput(String(s.dropTempDays));
      if (!s.configured) setEditingCfg(true);
    });

    const unlistenState = listen<ScanDropSnapshot>("scandrop://state", (ev) => {
      setSnap(ev.payload);
      rtc.reconcile(ev.payload);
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
          setBusyMsg(`正在发送 ${paths.length} 个文件…`);
          try {
            await invoke("scandrop_send_files", { paths });
            setBusyMsg("文件已发送");
          } catch (e) {
            setBusyMsg(`发送失败：${String(e)}`);
          }
          setTimeout(() => setBusyMsg(null), 2500);
        }
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editingCfgRef.current) {
          setEditingCfg(false);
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
    setBusyMsg(null);
    try {
      await invoke("scandrop_save_settings", {
        scandropUrl: urlInput.trim(),
        scandropHotkey: hotkeyInput.trim(),
        dropTempDays: days,
      });
      setEditingCfg(false);
    } catch (e) {
      setBusyMsg(`保存失败：${String(e)}`);
    }
  };

  const sendClipboard = async () => {
    try {
      await invoke("scandrop_send_clipboard");
      setBusyMsg("已发送到手机");
    } catch (e) {
      setBusyMsg(`发送失败：${String(e)}`);
    }
    setTimeout(() => setBusyMsg(null), 2200);
  };

  const dotColor = snap.peerCount > 0 ? "#22c55e" : snap.wsConnected ? "#38bdf8" : "#64748b";
  const routeLabel =
    snap.p2pConnected
      ? snap.p2pRoute === "lan"
        ? "局域网直连"
        : snap.p2pRoute === "ts"
          ? "Tailscale直连"
          : snap.p2pRoute === "ipv6"
            ? "IPv6直连"
            : "P2P直连"
      : "中继";
  const headerStatus =
    snap.peerCount > 0
      ? snap.peerName
        ? `${routeLabel} · ${snap.peerName}`
        : `手机已连接（${routeLabel}）`
      : snap.wsConnected
        ? "等待手机扫码"
        : snap.configured
          ? snap.statusText
          : "未配置";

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
      {/* 极简无边框顶部拖拽条（拖拽区仅覆盖左侧状态与空白区，避免与右侧按钮冲突） */}
      <div
        style={{
          height: 36,
          padding: "0 10px 0 12px",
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
              boxShadow: snap.peerCount > 0 ? "0 0 8px #22c55e" : "none",
              flexShrink: 0,
            }}
          />
          <span
            data-tauri-drag-region
            style={{
              fontSize: 12,
              fontWeight: 500,
              color: snap.peerCount > 0 ? "#e2e8f0" : "#94a3b8",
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
            onClick={() => invoke("scandrop_refresh")}
            style={iconBtnStyle}
            title="换新房间"
            aria-label="刷新房间"
          >
            ↻
          </button>
          <button
            onClick={() => setEditingCfg((v) => !v)}
            style={{
              ...iconBtnStyle,
              color: editingCfg ? "#38bdf8" : "#94a3b8",
            }}
            title={editingCfg ? "返回二维码" : "设置"}
            aria-label="设置"
          >
            ⚙
          </button>
          <button
            onClick={closeWindow}
            style={iconBtnStyle}
            title="关闭 (Esc)"
            aria-label="关闭"
          >
            ×
          </button>
        </div>
      </div>

      {/* 主体内容区 */}
      <div
        style={{
          flex: 1,
          padding: "12px 14px",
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

        {editingCfg ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <label style={labelStyle}>ScanDrop 服务地址</label>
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
            <button onClick={saveConfig} style={{ ...primaryBtnStyle, marginTop: 6, width: "100%", padding: "7px 12px" }}>
              保存并生成二维码
            </button>
          </div>
        ) : (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: "6px 0 2px",
            }}
          >
            <QrSvg text={snap.qrUrl} />
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#64748b" }}>
              <span
                style={{
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  color: "#cbd5e1",
                  letterSpacing: 1.2,
                  fontSize: 12,
                }}
              >
                {snap.roomId}
              </span>
              <span>·</span>
              <span>拖入文件回传手机</span>
            </div>
          </div>
        )}

        {/* 紧凑剪贴板发送条 */}
        {!editingCfg && (
          <div
            style={{
              background: "rgba(30, 41, 59, 0.55)",
              border: "1px solid rgba(148, 163, 184, 0.12)",
              borderRadius: 10,
              padding: "8px 10px",
              display: "flex",
              flexDirection: "column",
              gap: 7,
            }}
          >
            <div
              style={{
                fontSize: 11,
                color: "#94a3b8",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={snap.clipPreview.summary}
            >
              剪贴板：<span style={{ color: "#e2e8f0" }}>{snap.clipPreview.summary}</span>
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
                扫码自动发
              </label>
              <button
                disabled={snap.clipPreview.kind === "none" || snap.peerCount === 0}
                onClick={sendClipboard}
                style={{
                  ...primaryBtnStyle,
                  opacity: snap.clipPreview.kind === "none" || snap.peerCount === 0 ? 0.38 : 1,
                  cursor: snap.clipPreview.kind === "none" || snap.peerCount === 0 ? "default" : "pointer",
                }}
              >
                发送
              </button>
            </div>
          </div>
        )}

        {busyMsg && (
          <div style={{ fontSize: 11, color: "#7dd3fc", textAlign: "center" }}>{busyMsg}</div>
        )}

        {/* 有接收记录时才轻量化展示，无记录时保持极简空白 */}
        {!editingCfg && snap.records.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
            <div style={{ fontSize: 11, color: "#64748b", paddingLeft: 2 }}>最近接收</div>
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
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 500,
                    color: rec.dangerous ? "#fca5a5" : "#f1f5f9",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {rec.title}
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

const primaryBtnStyle: React.CSSProperties = {
  background: "#2563eb",
  color: "#fff",
  border: "none",
  borderRadius: 6,
  padding: "4px 12px",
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

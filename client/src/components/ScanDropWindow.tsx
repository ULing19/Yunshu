import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { encodeQrMatrix } from "../lib/qr";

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
  qrUrl: string;
  wsConnected: boolean;
  peerCount: number;
  peerName?: string | null;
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
      width="176"
      height="176"
      style={{ background: "#fff", borderRadius: 10, padding: 4, display: "block" }}
    >
      <path d={rects.join("")} fill="#111" />
    </svg>
  );
}

export function ScanDropWindow() {
  const [snap, setSnap] = useState<ScanDropSnapshot | null>(null);
  const [editingCfg, setEditingCfg] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [hotkeyInput, setHotkeyInput] = useState("");
  const [tempDaysInput, setTempDaysInput] = useState("7");
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    invoke<ScanDropSnapshot>("scandrop_state").then((s) => {
      setSnap(s);
      setUrlInput(s.scandropUrl);
      setHotkeyInput(s.scandropHotkey);
      setTempDaysInput(String(s.dropTempDays));
      if (!s.configured) setEditingCfg(true);
    });

    const unlistenState = listen<ScanDropSnapshot>("scandrop://state", (ev) => {
      setSnap(ev.payload);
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

    return () => {
      unlistenState.then((fn) => fn());
      unlistenDrop.then((fn) => fn());
    };
  }, []);

  if (!snap) {
    return (
      <div style={{ padding: 20, color: "#e5e7eb", fontFamily: "system-ui, sans-serif" }}>
        加载中…
      </div>
    );
  }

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

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#111827",
        color: "#f3f4f6",
        fontFamily: "system-ui, -apple-system, sans-serif",
        padding: 14,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: 10,
        border: dragActive ? "2px dashed #38bdf8" : "2px solid transparent",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Airhand × ScanDrop</div>
          <div style={{ fontSize: 12, color: snap.peerCount > 0 ? "#34d399" : "#9ca3af" }}>
            {snap.statusText}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            onClick={() => invoke("scandrop_refresh")}
            style={btnStyle}
            title="换新房间"
          >
            刷新
          </button>
          <button onClick={() => setEditingCfg((v) => !v)} style={btnStyle}>
            {editingCfg ? "返回" : "设置"}
          </button>
        </div>
      </div>

      {snap.errorText && (
        <div style={{ fontSize: 12, color: "#fca5a5", background: "#7f1d1d44", padding: "6px 8px", borderRadius: 6 }}>
          {snap.errorText}
        </div>
      )}

      {editingCfg ? (
        <div style={cardStyle}>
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
          <button onClick={saveConfig} style={{ ...primaryBtnStyle, marginTop: 6 }}>
            保存并生成二维码
          </button>
        </div>
      ) : (
        <div style={{ ...cardStyle, alignItems: "center", textAlign: "center" }}>
          <QrSvg text={snap.qrUrl} />
          <div style={{ fontSize: 12, color: "#9ca3af", marginTop: 4 }}>
            房间号：<strong style={{ color: "#f9fafb", letterSpacing: 1 }}>{snap.roomId}</strong>
            {" · "}拖入文件可直接回传手机
          </div>
        </div>
      )}

      <div style={cardStyle}>
        <div style={{ fontSize: 12, color: "#9ca3af" }}>
          当前剪贴板：<span style={{ color: "#e5e7eb" }}>{snap.clipPreview.summary}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={snap.autoSendOnJoin}
              onChange={(e) => invoke("scandrop_set_auto_send", { on: e.target.checked })}
            />
            扫码后自动发
          </label>
          <button
            disabled={snap.clipPreview.kind === "none" || snap.peerCount === 0}
            onClick={sendClipboard}
            style={{
              ...primaryBtnStyle,
              opacity: snap.clipPreview.kind === "none" || snap.peerCount === 0 ? 0.45 : 1,
            }}
          >
            立即发送
          </button>
        </div>
      </div>

      {busyMsg && <div style={{ fontSize: 12, color: "#93c5fd" }}>{busyMsg}</div>}

      <div style={{ ...cardStyle, flex: 1, overflowY: "auto" }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: "#9ca3af" }}>最近接收（仅本机内存）</div>
        {snap.records.length === 0 ? (
          <div style={{ fontSize: 12, color: "#6b7280" }}>暂无记录</div>
        ) : (
          snap.records.map((rec) => (
            <div
              key={rec.id}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                padding: "6px 8px",
                borderRadius: 6,
                background: rec.dangerous ? "#7f1d1d33" : "#1f2937",
                border: rec.dangerous ? "1px solid #ef4444" : "1px solid #374151",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: rec.dangerous ? "#fca5a5" : "#f3f4f6" }}>
                {rec.title}
              </div>
              <div style={{ fontSize: 11, color: rec.dangerous ? "#fecaca" : "#9ca3af", wordBreak: "break-all" }}>
                {rec.preview}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                {rec.url && (
                  <button style={miniBtnStyle} onClick={() => invoke("scandrop_open_url", { url: rec.url })}>
                    浏览器打开
                  </button>
                )}
                {rec.path && (
                  <button style={miniBtnStyle} onClick={() => invoke("scandrop_open_folder", { path: rec.path })}>
                    打开所在文件夹
                  </button>
                )}
                {!rec.dangerous && (
                  <button style={miniBtnStyle} onClick={() => invoke("scandrop_copy_record", { id: rec.id })}>
                    重新复制
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

const cardStyle: React.CSSProperties = {
  background: "#1f2937aa",
  border: "1px solid #374151",
  borderRadius: 10,
  padding: 10,
  display: "flex",
  flexDirection: "column",
  gap: 6,
};

const labelStyle: React.CSSProperties = {
  fontSize: 12,
  color: "#9ca3af",
};

const inputStyle: React.CSSProperties = {
  background: "#0f172a",
  color: "#f9fafb",
  border: "1px solid #374151",
  borderRadius: 6,
  padding: "6px 8px",
  fontSize: 12,
};

const btnStyle: React.CSSProperties = {
  background: "#374151",
  color: "#f3f4f6",
  border: "none",
  borderRadius: 6,
  padding: "4px 10px",
  fontSize: 12,
  cursor: "pointer",
};

const primaryBtnStyle: React.CSSProperties = {
  background: "#2563eb",
  color: "#fff",
  border: "none",
  borderRadius: 6,
  padding: "5px 12px",
  fontSize: 12,
  cursor: "pointer",
};

const miniBtnStyle: React.CSSProperties = {
  background: "#374151",
  color: "#e5e7eb",
  border: "none",
  borderRadius: 4,
  padding: "2px 8px",
  fontSize: 11,
  cursor: "pointer",
};

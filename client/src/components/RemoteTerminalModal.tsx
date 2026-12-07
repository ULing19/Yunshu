// 远端交互式终端弹窗：支持从设备列表直接经轻连接访问远端设备命令行（Windows PowerShell/CMD 或 Unix Shell）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../lib/i18n";
import { errorText } from "../lib/messages";
import { b64ToBytes, bytesToB64, RemoteToolLink, type RemoteTarget } from "../lib/remoteTools";
import { IconClose, IconRefresh, IconTerminal } from "./Icons";

const MAX_BUFFER_CHARS = 160_000;

interface AnsiSpan {
  text: string;
  color?: string;
  bold?: boolean;
}

const ANSI_COLORS: Record<number, string> = {
  30: "#4b5563",
  31: "#f87171",
  32: "#4ade80",
  33: "#facc15",
  34: "#60a5fa",
  35: "#c084fc",
  36: "#22d3ee",
  37: "#e5e7eb",
  90: "#9ca3af",
  91: "#fca5a5",
  92: "#86efac",
  93: "#fde047",
  94: "#93c5fd",
  95: "#d8b4fe",
  96: "#67e8f9",
  97: "#ffffff",
};

/** 清理 ConPTY / VT100 控制序列（OSC 标题、私有模式等），保留 SGR 颜色并解析为轻量彩色片段 */
function normalizeChunk(raw: string): { text: string; cleared: boolean } {
  let cleared = false;
  let s = raw
    // 去掉 OSC 序列 (\x1b]...BEL 或 \x1b]...\x1b\\)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    // 检测清屏序列
    .replace(/\x1b\[2J/g, () => {
      cleared = true;
      return "";
    })
    // 去掉非 SGR 的 CSI 控制序列（光标移动、私有模式 ?25h/?25l 等）
    .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z@`]/g, (m) => {
      // 将 CSI C (光标右移) 当空格近似处理
      if (m.endsWith("C")) return " ";
      return "";
    })
    // 去掉其它单字符 ESC 序列
    .replace(/\x1b[=>()M78]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  return { text: s, cleared };
}

function parseAnsi(input: string): AnsiSpan[] {
  const out: AnsiSpan[] = [];
  const re = /\x1b\[([0-9;]*)m/g;
  let last = 0;
  let color: string | undefined;
  let bold = false;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    if (m.index > last) {
      out.push({ text: input.slice(last, m.index), color, bold });
    }
    const codes = (m[1] || "0").split(";").map((x) => Number(x || "0"));
    for (const c of codes) {
      if (c === 0) {
        color = undefined;
        bold = false;
      } else if (c === 1) {
        bold = true;
      } else if (c === 22) {
        bold = false;
      } else if (c === 39) {
        color = undefined;
      } else if (ANSI_COLORS[c]) {
        color = ANSI_COLORS[c];
      }
    }
    last = re.lastIndex;
  }
  if (last < input.length) {
    out.push({ text: input.slice(last), color, bold });
  }
  return out;
}

export function RemoteTerminalModal({
  target,
  initialCwd,
  onClose,
}: {
  target: RemoteTarget;
  initialCwd?: string;
  onClose: () => void;
}) {
  const t = useT();
  const isWin = /win/i.test(target.os || "");
  const [shellPref, setShellPref] = useState<string>(isWin ? "powershell" : "");
  const [shellLabel, setShellLabel] = useState("");
  const [cwdLabel, setCwdLabel] = useState(initialCwd ?? "");
  const [status, setStatus] = useState<"connecting" | "open" | "exited" | "error">("connecting");
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [output, setOutput] = useState("");
  const [cmdInput, setCmdInput] = useState("");
  const [restartTick, setRestartTick] = useState(0);

  const linkRef = useRef<RemoteToolLink | null>(null);
  const termIdRef = useRef(1);
  const screenRef = useRef<HTMLDivElement>(null);
  const decoderRef = useRef(new TextDecoder("utf-8", { fatal: false }));

  const sendRaw = useCallback((text: string) => {
    const link = linkRef.current;
    if (!link || !text) return;
    const bytes = new TextEncoder().encode(text);
    void link.termSend({ op: "input", termId: termIdRef.current, data: bytesToB64(bytes) });
  }, []);

  useEffect(() => {
    let alive = true;
    const link = new RemoteToolLink();
    linkRef.current = link;
    const tid = termIdRef.current;
    decoderRef.current = new TextDecoder("utf-8", { fatal: false });
    setStatus("connecting");
    setErrMsg(null);
    setOutput("");

    const unsubTerm = link.onTerm((ev) => {
      if (!alive || ev.termId !== tid) return;
      if (ev.kind === "opened") {
        setShellLabel(ev.shell);
        setCwdLabel(ev.cwd);
        setStatus("open");
      } else if (ev.kind === "output") {
        const raw = decoderRef.current.decode(b64ToBytes(ev.data), { stream: true });
        const { text, cleared } = normalizeChunk(raw);
        setOutput((prev) => {
          const next = cleared ? text : prev + text;
          return next.length > MAX_BUFFER_CHARS ? next.slice(next.length - MAX_BUFFER_CHARS) : next;
        });
      } else if (ev.kind === "exited") {
        setStatus("exited");
        setOutput((prev) => `${prev}\n[process exited${ev.code != null ? ` (code ${ev.code})` : ""}]\n`);
      } else if (ev.kind === "error") {
        setStatus("error");
        setErrMsg(ev.message);
      }
    });

    const unsubClose = link.onClose((reason) => {
      if (!alive) return;
      setStatus("error");
      setErrMsg(reason);
    });

    (async () => {
      try {
        await link.connect(target);
        if (!alive) return;
        await link.termSend({
          op: "open",
          termId: tid,
          cols: 110,
          rows: 32,
          cwd: initialCwd || null,
          shell: shellPref || null,
        });
      } catch (e) {
        if (!alive) return;
        setStatus("error");
        setErrMsg(errorText(e));
      }
    })();

    return () => {
      alive = false;
      unsubTerm();
      unsubClose();
      void link.termSend({ op: "close", termId: tid }).catch(() => {});
      link.dispose();
      linkRef.current = null;
    };
  }, [target, initialCwd, shellPref, restartTick]);

  useEffect(() => {
    const el = screenRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  const spans = useMemo(() => parseAnsi(output), [output]);

  const handleScreenKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (status !== "open") return;
    if (e.ctrlKey && !e.altKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === "c") {
        const sel = window.getSelection()?.toString();
        if (sel) return; // 有选中文本时允许复制
        e.preventDefault();
        sendRaw("\x03");
        return;
      }
      if (k === "d") {
        e.preventDefault();
        sendRaw("\x04");
        return;
      }
      if (k === "l") {
        e.preventDefault();
        setOutput("");
        sendRaw("\x0c");
        return;
      }
      if (k === "v") {
        e.preventDefault();
        void navigator.clipboard?.readText().then((txt) => txt && sendRaw(txt));
        return;
      }
    }
    if (e.key === "Enter") {
      e.preventDefault();
      sendRaw("\r");
    } else if (e.key === "Backspace") {
      e.preventDefault();
      sendRaw("\x7f");
    } else if (e.key === "Tab") {
      e.preventDefault();
      sendRaw("\t");
    } else if (e.key === "Escape") {
      e.preventDefault();
      sendRaw("\x1b");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      sendRaw("\x1b[A");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      sendRaw("\x1b[B");
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      sendRaw("\x1b[C");
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      sendRaw("\x1b[D");
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      sendRaw(e.key);
    }
  };

  const submitLine = () => {
    if (status !== "open") return;
    sendRaw(`${cmdInput}\r`);
    setCmdInput("");
  };

  return (
    <div
      className="modal-backdrop"
      data-tauri-drag-region="false"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
      style={{ zIndex: 1210 }}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        style={{
          width: "min(960px, 94vw)",
          height: "min(640px, 86vh)",
          maxWidth: "none",
          padding: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          background: "#0b1020",
          color: "#e5e7eb",
          border: "1px solid rgba(255,255,255,0.12)",
        }}
      >
        {/* 顶部工具条 */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "10px 14px",
            borderBottom: "1px solid rgba(255,255,255,0.1)",
            background: "#111827",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <IconTerminal size={17} />
            <strong className="ellipsis" style={{ fontSize: 13.5 }}>
              {t("terminal.title")} · {target.name}
            </strong>
            {shellLabel && (
              <span
                className="mono"
                style={{
                  fontSize: 11,
                  padding: "2px 7px",
                  borderRadius: 999,
                  background: "rgba(59,130,246,0.2)",
                  color: "#93c5fd",
                }}
              >
                {shellLabel}
              </span>
            )}
            {cwdLabel && (
              <span className="mono ellipsis" style={{ fontSize: 11.5, color: "#9ca3af", maxWidth: 260 }}>
                {cwdLabel}
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {isWin && (
              <select
                value={shellPref}
                onChange={(e) => {
                  termIdRef.current += 1;
                  setShellPref(e.target.value);
                }}
                style={{
                  height: 28,
                  borderRadius: 6,
                  background: "#1f2937",
                  color: "#e5e7eb",
                  border: "1px solid rgba(255,255,255,0.14)",
                  fontSize: 12,
                  padding: "0 8px",
                }}
              >
                <option value="powershell">PowerShell</option>
                <option value="cmd">CMD</option>
              </select>
            )}
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: "#1f2937", color: "#e5e7eb", borderColor: "rgba(255,255,255,0.14)" }}
              onClick={() => sendRaw("\x03")}
              disabled={status !== "open"}
            >
              Ctrl+C
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: "#1f2937", color: "#e5e7eb", borderColor: "rgba(255,255,255,0.14)" }}
              onClick={() => setOutput("")}
            >
              {t("terminal.clear")}
            </button>
            <button
              type="button"
              className="icon-btn"
              style={{ color: "#e5e7eb" }}
              title={t("session.reconnect")}
              onClick={() => {
                termIdRef.current += 1;
                setRestartTick((v) => v + 1);
              }}
            >
              <IconRefresh size={14} />
            </button>
            <button type="button" className="icon-btn" style={{ color: "#e5e7eb" }} onClick={onClose}>
              <IconClose size={16} />
            </button>
          </div>
        </div>

        {/* 终端输出屏（点击聚焦可直接键盘交互） */}
        <div
          ref={screenRef}
          tabIndex={0}
          onKeyDown={handleScreenKeyDown}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "12px 14px",
            fontFamily: "ui-monospace, SFMono-Regular, Consolas, 'Cascadia Mono', monospace",
            fontSize: 13,
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            outline: "none",
            userSelect: "text",
          }}
        >
          {status === "connecting" && <span style={{ color: "#9ca3af" }}>{t("terminal.connecting")}</span>}
          {status === "error" && errMsg && <span style={{ color: "#f87171" }}>{errMsg}</span>}
          {spans.map((sp, i) => (
            <span
              key={i}
              style={{
                color: sp.color,
                fontWeight: sp.bold ? 600 : undefined,
              }}
            >
              {sp.text}
            </span>
          ))}
        </div>

        {/* 底部命令行输入框（兼容中文输入法与快捷发送整行命令） */}
        <form
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 12px",
            borderTop: "1px solid rgba(255,255,255,0.1)",
            background: "#111827",
          }}
          onSubmit={(e) => {
            e.preventDefault();
            submitLine();
          }}
        >
          <span className="mono" style={{ color: "#60a5fa", fontWeight: 700 }}>
            &gt;
          </span>
          <input
            value={cmdInput}
            onChange={(e) => setCmdInput(e.target.value)}
            placeholder={t("terminal.inputPlaceholder")}
            disabled={status !== "open"}
            className="mono"
            style={{
              flex: 1,
              height: 32,
              background: "#0b1020",
              color: "#f9fafb",
              border: "1px solid rgba(255,255,255,0.14)",
              borderRadius: 6,
              padding: "0 10px",
              fontSize: 12.5,
            }}
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={status !== "open"}>
            {t("sd.send")}
          </button>
        </form>
      </div>
    </div>
  );
}

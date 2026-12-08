// LumeTerm 风格多标签 SSH 终端工作台（基于真实 @xterm/xterm + Fit/WebLinks/Search 插件 + 纯 Rust russh/SFTP/无代理探针）。
// 支持同时连接多台 Linux / macOS / Windows 主机（Tailscale / 局域网 / 公网 / JumpHost 跳板机），
// 切换远控标签或其他页面时保持所有 SSH 会话后台常驻运行，支持随时瞬时恢复。
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { b64ToBytes, bytesToB64, fmtBytes } from "../lib/remoteTools";
import {
  classifyHostNetwork,
  parseQuickSshTarget,
  sshStore,
  useSshStore,
  type SftpEntry,
  type SshAuthType,
  type SshHostProfile,
  type SshNetworkKind,
  type SshTabSession,
} from "../lib/sshClient";
import {
  computeInlineGhost,
  computeTerminalSuggestions,
  extractRemotePathQuery,
  predictCwdAfterCommand,
  type RemoteDirEntry,
  type TermSuggestion,
} from "../lib/terminalCompletion";
import { IconClose, IconRefresh, IconTerminal } from "./Icons";

const NET_BADGE: Record<SshNetworkKind, { label: string; bg: string; fg: string }> = {
  tailscale: { label: "Tailscale", bg: "rgba(139, 92, 246, 0.22)", fg: "#c4b5fd" },
  lan: { label: "局域网", bg: "rgba(34, 197, 94, 0.2)", fg: "#86efac" },
  public: { label: "公网", bg: "rgba(59, 130, 246, 0.22)", fg: "#93c5fd" },
};

const XTERM_THEME = {
  background: "#0d1117",
  foreground: "#e6edf3",
  cursor: "#60a5fa",
  cursorAccent: "#0d1117",
  selectionBackground: "rgba(96, 165, 250, 0.35)",
  black: "#484f58",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#facc15",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#e5e7eb",
  brightBlack: "#6e7681",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
  brightYellow: "#fde047",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#ffffff",
};

export function SshWorkspace() {
  const hosts = useSshStore((s) => s.hosts);
  const tabs = useSshStore((s) => s.tabs);
  const activeTabId = useSshStore((s) => s.activeTabId);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  const [editingHost, setEditingHost] = useState<Partial<SshHostProfile> | null>(null);
  const [quickTarget, setQuickTarget] = useState("");
  const [quickAuth, setQuickAuth] = useState<SshAuthType>("password");
  const [quickPassword, setQuickPassword] = useState("");
  const [quickKey, setQuickKey] = useState("");
  const [quickError, setQuickError] = useState<string | null>(null);
  const [hostFilter, setHostFilter] = useState("");

  const handleQuickConnect = async () => {
    const parsed = parseQuickSshTarget(quickTarget);
    if (!parsed) {
      setQuickError("请输入有效地址，例如 root@100.88.1.2 或 ubuntu@myhost.ts.net:2222");
      return;
    }
    setQuickError(null);
    const saved = sshStore.saveHost({
      name: `${parsed.username}@${parsed.host}`,
      host: parsed.host,
      port: parsed.port,
      username: parsed.username,
      authType: quickAuth,
      password: quickAuth === "password" ? quickPassword : undefined,
      privateKey: quickAuth === "key" ? quickKey : undefined,
    });
    setQuickTarget("");
    setQuickPassword("");
    await sshStore.openTab(saved);
  };

  const filteredHosts = useMemo(() => {
    const q = hostFilter.trim().toLowerCase();
    if (!q) return hosts;
    return hosts.filter(
      (h) =>
        h.name.toLowerCase().includes(q) ||
        h.host.toLowerCase().includes(q) ||
        h.username.toLowerCase().includes(q) ||
        classifyHostNetwork(h.host).includes(q),
    );
  }, [hosts, hostFilter]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        minHeight: 0,
        background: "#0d1117",
        color: "#e6edf3",
      }}
    >
      {/* LumeTerm 顶部多会话标签栏 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          padding: "6px 10px",
          background: "#161b22",
          borderBottom: "1px solid #30363d",
          overflowX: "auto",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          onClick={() => sshStore.selectTab(null)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "5px 11px",
            borderRadius: 8,
            border: `1px solid ${activeTabId === null ? "#3b82f6" : "#30363d"}`,
            background: activeTabId === null ? "#1e3a5f" : "#21262d",
            color: activeTabId === null ? "#93c5fd" : "#e6edf3",
            fontSize: 12,
            fontWeight: 600,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          <span>+ 主机 / 新建</span>
        </button>

        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const dotColor =
            tab.status === "open" ? "#22c55e" : tab.status === "connecting" ? "#f59e0b" : "#ef4444";
          const net = NET_BADGE[tab.network];
          return (
            <div
              key={tab.id}
              onClick={() => sshStore.selectTab(tab.id)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                padding: "5px 8px 5px 10px",
                borderRadius: 8,
                border: `1px solid ${isActive ? "#3b82f6" : "#30363d"}`,
                background: isActive ? "#0d1117" : "#21262d",
                color: isActive ? "#ffffff" : "#c9d1d9",
                fontSize: 12,
                cursor: "pointer",
                whiteSpace: "nowrap",
                maxWidth: 240,
              }}
            >
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: dotColor, flexShrink: 0 }} />
              <span
                style={{
                  fontSize: 10,
                  padding: "1px 5px",
                  borderRadius: 4,
                  background: net.bg,
                  color: net.fg,
                  flexShrink: 0,
                }}
              >
                {net.label}
              </span>
              <span className="ellipsis" style={{ fontWeight: isActive ? 600 : 400 }}>
                {tab.title}
              </span>
              {tab.unread && !isActive && (
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#38bdf8", flexShrink: 0 }} />
              )}
              <button
                type="button"
                className="icon-btn"
                style={{ width: 20, height: 20, color: "#8b949e" }}
                onClick={(e) => {
                  e.stopPropagation();
                  sshStore.closeTab(tab.id);
                }}
                title="关闭标签"
              >
                <IconClose size={12} />
              </button>
            </div>
          );
        })}
      </div>

      {/* 主体：新建/主机管理视图 或 活跃 LumeTerm xterm.js 终端视图 */}
      {activeTab ? (
        <SshTabTerminalPane key={activeTab.id} tab={activeTab} />
      ) : (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "20px 24px",
            display: "flex",
            flexDirection: "column",
            gap: 18,
          }}
        >
          {/* 快速直连卡片（兼容 Tailscale / 局域网 / 公网 / 免密 SSH） */}
          <div
            style={{
              background: "#161b22",
              border: "1px solid #30363d",
              borderRadius: 12,
              padding: 16,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <IconTerminal size={18} />
                <strong style={{ fontSize: 14.5 }}>快速 SSH 连接（支持 Tailscale / 局域网 / 公网）</strong>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() =>
                  setEditingHost({
                    name: "",
                    host: "",
                    port: 22,
                    username: "root",
                    authType: "password",
                  })
                }
              >
                + 添加主机（含跳板机/私钥）
              </button>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input
                className="mono"
                value={quickTarget}
                onChange={(e) => setQuickTarget(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void handleQuickConnect()}
                placeholder="user@host[:port]  例如 root@100.88.1.2 或 ubuntu@box.ts.net"
                style={{
                  flex: "2 1 280px",
                  height: 36,
                  borderRadius: 8,
                  background: "#0d1117",
                  color: "#f9fafb",
                  border: "1px solid #30363d",
                  padding: "0 12px",
                  fontSize: 13,
                }}
              />
              <select
                value={quickAuth}
                onChange={(e) => setQuickAuth(e.target.value as SshAuthType)}
                style={{
                  height: 36,
                  borderRadius: 8,
                  background: "#0d1117",
                  color: "#e6edf3",
                  border: "1px solid #30363d",
                  padding: "0 10px",
                  fontSize: 12.5,
                }}
              >
                <option value="password">密码认证</option>
                <option value="none">Tailscale 免密</option>
                <option value="key">私钥 PEM</option>
              </select>
              {quickAuth === "password" && (
                <input
                  type="password"
                  value={quickPassword}
                  onChange={(e) => setQuickPassword(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void handleQuickConnect()}
                  placeholder="SSH 密码"
                  style={{
                    flex: "1 1 160px",
                    height: 36,
                    borderRadius: 8,
                    background: "#0d1117",
                    color: "#f9fafb",
                    border: "1px solid #30363d",
                    padding: "0 12px",
                    fontSize: 13,
                  }}
                />
              )}
              <button
                type="button"
                className="btn btn-primary"
                style={{ height: 36, padding: "0 18px" }}
                onClick={() => void handleQuickConnect()}
              >
                连接
              </button>
            </div>

            {quickAuth === "key" && (
              <textarea
                className="mono"
                rows={3}
                value={quickKey}
                onChange={(e) => setQuickKey(e.target.value)}
                placeholder="粘贴 OpenSSH 私钥（-----BEGIN OPENSSH PRIVATE KEY----- ...）"
                style={{
                  width: "100%",
                  borderRadius: 8,
                  background: "#0d1117",
                  color: "#e6edf3",
                  border: "1px solid #30363d",
                  padding: 10,
                  fontSize: 12,
                }}
              />
            )}

            {quickError && <div style={{ color: "#f87171", fontSize: 12 }}>{quickError}</div>}
          </div>

          {/* 已保存 SSH 主机网格 */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <strong style={{ fontSize: 14 }}>已保存 SSH 主机 ({hosts.length})</strong>
            <input
              value={hostFilter}
              onChange={(e) => setHostFilter(e.target.value)}
              placeholder="搜索主机名 / IP / Tailscale / 局域网..."
              style={{
                width: 240,
                height: 32,
                borderRadius: 8,
                background: "#161b22",
                color: "#e6edf3",
                border: "1px solid #30363d",
                padding: "0 10px",
                fontSize: 12.5,
              }}
            />
          </div>

          {filteredHosts.length === 0 ? (
            <div
              style={{
                background: "#161b22",
                border: "1px dashed #30363d",
                borderRadius: 12,
                padding: 28,
                textAlign: "center",
                color: "#8b949e",
                fontSize: 13,
              }}
            >
              暂无已保存的 SSH 主机。可在上方直接输入 <code>root@100.x.y.z</code> 或点击「+ 添加主机」保存常用 Linux 服务器。
            </div>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(270px, 1fr))",
                gap: 12,
              }}
            >
              {filteredHosts.map((h) => {
                const netKind = classifyHostNetwork(h.host);
                const net = NET_BADGE[netKind];
                return (
                  <div
                    key={h.id}
                    style={{
                      background: "#161b22",
                      border: "1px solid #30363d",
                      borderRadius: 12,
                      padding: 14,
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <strong className="ellipsis" style={{ fontSize: 13.5 }}>
                        {h.name}
                      </strong>
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: net.bg,
                          color: net.fg,
                          fontWeight: 600,
                          flexShrink: 0,
                        }}
                      >
                        {net.label}
                      </span>
                    </div>
                    <div className="mono ellipsis" style={{ fontSize: 12, color: "#8b949e" }}>
                      {h.username}@{h.host}:{h.port}
                      {h.jump ? ` ⇢ via ${h.jump.host}` : ""}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        style={{ flex: 1 }}
                        onClick={() => void sshStore.openTab(h)}
                      >
                        打开终端
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ background: "#21262d", color: "#c9d1d9", borderColor: "#30363d" }}
                        onClick={() => setEditingHost(h)}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ background: "#3f1d24", color: "#fca5a5", borderColor: "rgba(239,68,68,0.4)" }}
                        onClick={() => sshStore.deleteHost(h.id)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {editingHost && (
        <SshHostEditorModal
          initial={editingHost}
          onClose={() => setEditingHost(null)}
          onSave={(saved, connectNow) => {
            setEditingHost(null);
            if (connectNow) void sshStore.openTab(saved);
          }}
        />
      )}
    </div>
  );
}

/** 单个 LumeTerm xterm.js 终端标签页：实时系统探针 + xterm.js + SFTP 抽屉 + Fish/Fig 智能补全栏 */
function SshTabTerminalPane({ tab }: { tab: SshTabSession }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);

  const [fontSize, setFontSize] = useState(13);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [sftpOpen, setSftpOpen] = useState(false);
  const [smartBarOpen, setSmartBarOpen] = useState(true);
  const [cmdInput, setCmdInput] = useState("");
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [remoteEntries, setRemoteEntries] = useState<RemoteDirEntry[]>([]);
  const dirCacheRef = useRef<Map<string, RemoteDirEntry[]>>(new Map());
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const term = new Terminal({
      fontFamily: "ui-monospace, SFMono-Regular, 'Cascadia Mono', Consolas, Menlo, monospace",
      fontSize,
      lineHeight: 1.32,
      cursorBlink: true,
      scrollback: 5000,
      theme: XTERM_THEME,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    const links = new WebLinksAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(links);
    term.loadAddon(search);
    term.open(container);
    fit.fit();
    term.focus();

    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    const onDataDisp = term.onData((data) => {
      sshStore.sendInput(tab.id, data);
    });
    const onResizeDisp = term.onResize(({ cols, rows }) => {
      sshStore.resizeTab(tab.id, cols, rows);
    });

    // 订阅并自动重放历史缓冲，切回标签零丢字
    const unsubOut = sshStore.subscribeOutput(tab.id, (bytes) => {
      term.write(bytes);
    });

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // 忽略隐藏时尺寸异常
      }
    });
    ro.observe(container);

    // 初始同步一次尺寸
    sshStore.resizeTab(tab.id, term.cols, term.rows);

    return () => {
      ro.disconnect();
      unsubOut();
      onDataDisp.dispose();
      onResizeDisp.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
  }, [tab.id]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    fitRef.current?.fit();
  }, [fontSize]);

  // 远端 SFTP 路径实时补全
  const pathQuery = useMemo(
    () => extractRemotePathQuery(cmdInput, tab.cwd === "~" ? "." : tab.cwd, false),
    [cmdInput, tab.cwd],
  );

  useEffect(() => {
    if (!pathQuery || tab.status !== "open" || !smartBarOpen) {
      setRemoteEntries([]);
      return;
    }
    const key = pathQuery.dirPath;
    const cached = dirCacheRef.current.get(key);
    if (cached) {
      setRemoteEntries(cached);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const resp = await sshStore.sftpCall(tab.id, { op: "list", path: pathQuery.dirPath });
      if (cancelled) return;
      if (resp.kind === "listing") {
        const list = resp.entries.map((e) => ({ name: e.name, isDir: e.isDir }));
        dirCacheRef.current.set(key, list);
        setRemoteEntries(list);
      } else {
        setRemoteEntries([]);
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pathQuery, tab.id, tab.status, smartBarOpen]);

  const suggestions = useMemo(
    () => computeTerminalSuggestions(cmdInput, false, tab.history, pathQuery, remoteEntries, 10),
    [cmdInput, tab.history, pathQuery, remoteEntries],
  );
  const inlineGhost = useMemo(() => computeInlineGhost(cmdInput, suggestions), [cmdInput, suggestions]);

  const applySuggestion = useCallback((s: TermSuggestion) => {
    setCmdInput(s.insertText);
    setHistoryIdx(-1);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      const pos = s.cursorPos ?? s.insertText.length;
      el.setSelectionRange(pos, pos);
    });
  }, []);

  const submitSmartCmd = () => {
    if (tab.status !== "open") return;
    sshStore.sendInput(tab.id, `${cmdInput}\r`);
    const nextCwd = predictCwdAfterCommand(tab.cwd, cmdInput, false);
    if (nextCwd !== tab.cwd) dirCacheRef.current.clear();
    sshStore.recordHistory(tab.id, cmdInput, nextCwd);
    setCmdInput("");
    setHistoryIdx(-1);
  };

  const probe = tab.probe;
  const memPct = probe && probe.memTotalMb > 0 ? Math.round((probe.memUsedMb / probe.memTotalMb) * 100) : 0;

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      {/* LumeTerm 实时主机探针 + 工具条 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "6px 12px",
          background: "#11161d",
          borderBottom: "1px solid #30363d",
          fontSize: 11.5,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flexWrap: "wrap" }}>
          <span className="mono" style={{ color: "#93c5fd" }}>
            {tab.profile.username}@{tab.profile.host}:{tab.profile.port}
          </span>
          {probe ? (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "#c9d1d9" }} className="mono">
              <span style={{ color: probe.cpuPct > 80 ? "#f87171" : "#4ade80" }}>
                CPU {probe.cpuPct.toFixed(0)}%
              </span>
              <span style={{ color: memPct > 85 ? "#f87171" : "#60a5fa" }}>
                RAM {(probe.memUsedMb / 1024).toFixed(1)}/{(probe.memTotalMb / 1024).toFixed(1)}G
              </span>
              <span style={{ color: "#facc15" }}>Load {probe.load1.toFixed(2)}</span>
              <span style={{ color: probe.diskPct > 85 ? "#f87171" : "#c084fc" }}>Disk {probe.diskPct}%</span>
              <span style={{ color: "#8b949e" }}>Up {probe.uptime}</span>
            </div>
          ) : (
            <span style={{ color: "#8b949e" }}>
              {tab.status === "connecting" ? "正在建立 SSH 连接..." : tab.error ? tab.error : "已连接"}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm"
            style={{
              background: sftpOpen ? "#1e3a5f" : "#21262d",
              color: sftpOpen ? "#93c5fd" : "#e6edf3",
              borderColor: sftpOpen ? "#3b82f6" : "#30363d",
              fontSize: 11.5,
            }}
            onClick={() => setSftpOpen((v) => !v)}
          >
            SFTP 文件
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{
              background: smartBarOpen ? "#14532d" : "#21262d",
              color: smartBarOpen ? "#86efac" : "#8b949e",
              borderColor: smartBarOpen ? "#22c55e" : "#30363d",
              fontSize: 11.5,
            }}
            onClick={() => setSmartBarOpen((v) => !v)}
          >
            智能补全栏
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ background: "#21262d", color: "#e6edf3", borderColor: "#30363d", fontSize: 11.5 }}
            onClick={() => setSearchOpen((v) => !v)}
          >
            查找
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ background: "#21262d", color: "#e6edf3", borderColor: "#30363d", fontSize: 11.5 }}
            onClick={() => setFontSize((s) => (s >= 17 ? 11 : s + 1))}
          >
            {fontSize}px
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ background: "#21262d", color: "#e6edf3", borderColor: "#30363d", fontSize: 11.5 }}
            onClick={() => {
              termRef.current?.clear();
              sshStore.clearBacklog(tab.id);
              sshStore.sendInput(tab.id, "\x0c");
            }}
          >
            清屏
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ color: "#e6edf3" }}
            title="重连 SSH"
            onClick={() => void sshStore.reconnectTab(tab.id, termRef.current?.cols ?? 110, termRef.current?.rows ?? 32)}
          >
            <IconRefresh size={14} />
          </button>
        </div>
      </div>

      {/* 查找条 */}
      {searchOpen && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "5px 12px",
            background: "#161b22",
            borderBottom: "1px solid #30363d",
          }}
        >
          <input
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (e.target.value) searchRef.current?.findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (e.shiftKey) searchRef.current?.findPrevious(searchQuery);
                else searchRef.current?.findNext(searchQuery);
              } else if (e.key === "Escape") {
                setSearchOpen(false);
              }
            }}
            placeholder="在终端输出中搜索..."
            style={{
              width: 240,
              height: 28,
              borderRadius: 6,
              background: "#0d1117",
              color: "#f9fafb",
              border: "1px solid #30363d",
              padding: "0 8px",
              fontSize: 12,
            }}
          />
          <button type="button" className="btn btn-sm" onClick={() => searchRef.current?.findPrevious(searchQuery)}>
            上一个
          </button>
          <button type="button" className="btn btn-sm" onClick={() => searchRef.current?.findNext(searchQuery)}>
            下一个
          </button>
          <button type="button" className="icon-btn" onClick={() => setSearchOpen(false)}>
            <IconClose size={13} />
          </button>
        </div>
      )}

      {/* 中间区域：xterm.js 终端 + 可选 SFTP 侧边抽屉 */}
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        <div
          ref={hostRef}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            padding: "8px 10px",
            background: "#0d1117",
          }}
        />
        {sftpOpen && (
          <SftpSideDrawer
            tabId={tab.id}
            onCd={(path) => {
              sshStore.sendInput(tab.id, `cd "${path}"\r`);
              sshStore.recordHistory(tab.id, `cd "${path}"`, path);
              termRef.current?.focus();
            }}
          />
        )}
      </div>

      {/* Fish + Fig 成熟智能补全与快捷命令栏（可折叠，也可直接点击上方 xterm 键盘直输） */}
      {smartBarOpen && (
        <div style={{ borderTop: "1px solid #30363d", background: "#161b22" }}>
          {suggestions.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "5px 10px",
                overflowX: "auto",
                background: "#11161d",
                borderBottom: "1px solid #21262d",
              }}
            >
              {suggestions.map((s) => {
                const badge =
                  s.kind === "dir"
                    ? { label: "DIR", bg: "#1e3a5f", fg: "#93c5fd" }
                    : s.kind === "file"
                      ? { label: "FILE", bg: "#164e63", fg: "#67e8f9" }
                      : s.kind === "history"
                        ? { label: "HIST", bg: "#451a03", fg: "#fcd34d" }
                        : s.kind === "flag"
                          ? { label: "FLAG", bg: "#064e3b", fg: "#6ee7b7" }
                          : s.kind === "subcmd"
                            ? { label: "SUB", bg: "#3b0764", fg: "#d8b4fe" }
                            : { label: "CMD", bg: "#1f2937", fg: "#9ca3af" };
                return (
                  <button
                    key={`${s.kind}-${s.insertText}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applySuggestion(s);
                    }}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      padding: "3px 8px",
                      borderRadius: 7,
                      background: "#21262d",
                      border: "1px solid #30363d",
                      color: "#e6edf3",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      fontSize: 11.5,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 700,
                        padding: "1px 4px",
                        borderRadius: 4,
                        background: badge.bg,
                        color: badge.fg,
                      }}
                    >
                      {badge.label}
                    </span>
                    <span className="mono">{s.label}</span>
                    {s.hint && s.kind !== "history" && (
                      <span style={{ color: "#8b949e", fontSize: 10.5 }}>{s.hint}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitSmartCmd();
            }}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "7px 10px",
            }}
          >
            <span className="mono" style={{ color: "#4ade80", fontWeight: 700, fontSize: 12 }}>
              $
            </span>
            <div style={{ position: "relative", flex: 1, height: 34 }}>
              {/* Fish / zsh-autosuggestions 风格行内幽灵提示 */}
              {inlineGhost && (
                <div
                  className="mono"
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    inset: 0,
                    display: "flex",
                    alignItems: "center",
                    padding: "0 10px",
                    fontSize: 12.5,
                    pointerEvents: "none",
                    whiteSpace: "pre",
                    overflow: "hidden",
                  }}
                >
                  <span style={{ visibility: "hidden" }}>{cmdInput}</span>
                  <span style={{ color: "#6e7681" }}>{inlineGhost}</span>
                </div>
              )}
              <input
                ref={inputRef}
                value={cmdInput}
                onChange={(e) => {
                  setCmdInput(e.target.value);
                  setHistoryIdx(-1);
                }}
                onKeyDown={(e) => {
                  if ((e.key === "Tab" || (e.key === "ArrowRight" && inputRef.current?.selectionStart === cmdInput.length)) && inlineGhost) {
                    e.preventDefault();
                    setCmdInput(cmdInput + inlineGhost);
                    return;
                  }
                  if (e.key === "Tab") {
                    e.preventDefault();
                    if (cmdInput.trim() && suggestions.length > 0) applySuggestion(suggestions[0]);
                    else sshStore.sendInput(tab.id, "\t");
                  } else if (e.key === "ArrowUp" && tab.history.length > 0) {
                    e.preventDefault();
                    const nextIdx = Math.min(historyIdx + 1, tab.history.length - 1);
                    setHistoryIdx(nextIdx);
                    setCmdInput(tab.history[nextIdx]);
                  } else if (e.key === "ArrowDown" && historyIdx >= 0) {
                    e.preventDefault();
                    const nextIdx = historyIdx - 1;
                    setHistoryIdx(nextIdx);
                    setCmdInput(nextIdx >= 0 ? tab.history[nextIdx] : "");
                  }
                }}
                placeholder="智能补全命令栏（→ / Tab 接受幽灵建议，亦可直接点击上方终端键盘输入）"
                className="mono"
                style={{
                  position: "relative",
                  width: "100%",
                  height: "100%",
                  background: "rgba(13,17,23,0.7)",
                  color: "#f9fafb",
                  border: "1px solid #30363d",
                  borderRadius: 7,
                  padding: "0 10px",
                  fontSize: 12.5,
                  outline: "none",
                }}
              />
            </div>
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              style={{ height: 34, padding: "0 14px" }}
              disabled={tab.status !== "open"}
            >
              发送
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

/** 嵌入式 SFTP 侧边文件管理器（复用同一条 SSH 连接） */
function SftpSideDrawer({ tabId, onCd }: { tabId: string; onCd: (path: string) => void }) {
  const [cwd, setCwd] = useState("~");
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const loadDir = useCallback(
    async (path: string) => {
      setLoading(true);
      setErr(null);
      const resp = await sshStore.sftpCall(tabId, { op: "list", path });
      setLoading(false);
      if (resp.kind === "listing") {
        setCwd(resp.cwd);
        setEntries(resp.entries);
      } else if (resp.kind === "err") {
        setErr(resp.message);
      }
    },
    [tabId],
  );

  useEffect(() => {
    void loadDir("~");
  }, [loadDir]);

  const downloadFile = async (entry: SftpEntry) => {
    const chunks: Uint8Array[] = [];
    let offset = 0;
    while (true) {
      const r = await sshStore.sftpCall(tabId, { op: "read", path: entry.path, offset, len: 192 * 1024 });
      if (r.kind !== "data") {
        setErr(r.kind === "err" ? r.message : "download failed");
        return;
      }
      const b = b64ToBytes(r.data);
      if (b.length > 0) {
        chunks.push(b);
        offset += b.length;
      }
      if (r.eof || b.length === 0) break;
    }
    const blob = new Blob(chunks as BlobPart[]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = entry.name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const uploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setLoading(true);
    for (const file of Array.from(files)) {
      const buf = new Uint8Array(await file.arrayBuffer());
      const remotePath = cwd === "/" ? `/${file.name}` : `${cwd.replace(/\/+$/, "")}/${file.name}`;
      let offset = 0;
      if (buf.length === 0) {
        await sshStore.sftpCall(tabId, { op: "write", path: remotePath, offset: 0, data: "", truncate: true });
      } else {
        while (offset < buf.length) {
          const slice = buf.subarray(offset, Math.min(buf.length, offset + 192 * 1024));
          const r = await sshStore.sftpCall(tabId, {
            op: "write",
            path: remotePath,
            offset,
            data: bytesToB64(slice),
            truncate: offset === 0,
          });
          if (r.kind === "err") {
            setErr(r.message);
            break;
          }
          offset += slice.length;
        }
      }
    }
    await loadDir(cwd);
  };

  const parentDir = () => {
    if (cwd === "/" || cwd === "~") return "/";
    const idx = cwd.replace(/\/+$/, "").lastIndexOf("/");
    return idx <= 0 ? "/" : cwd.slice(0, idx);
  };

  return (
    <div
      style={{
        width: 300,
        borderLeft: "1px solid #30363d",
        background: "#11161d",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "8px 10px",
          borderBottom: "1px solid #30363d",
          fontSize: 12,
        }}
      >
        <button type="button" className="btn btn-sm" onClick={() => void loadDir(parentDir())}>
          上级
        </button>
        <span className="mono ellipsis" style={{ flex: 1, color: "#93c5fd" }} title={cwd}>
          {cwd}
        </span>
        <button type="button" className="btn btn-sm" onClick={() => onCd(cwd)} title="终端切换到此目录">
          cd
        </button>
        <button type="button" className="btn btn-sm" onClick={() => uploadInputRef.current?.click()}>
          上传
        </button>
        <input
          ref={uploadInputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            void uploadFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {err && <div style={{ padding: "6px 10px", color: "#f87171", fontSize: 11.5 }}>{err}</div>}
      <div style={{ flex: 1, overflowY: "auto", padding: 6, display: "flex", flexDirection: "column", gap: 3 }}>
        {loading && entries.length === 0 && (
          <div style={{ padding: 12, color: "#8b949e", fontSize: 12 }}>加载中...</div>
        )}
        {entries.map((entry) => (
          <div
            key={entry.path}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              padding: "5px 8px",
              borderRadius: 6,
              background: "#161b22",
              fontSize: 12,
              cursor: entry.isDir ? "pointer" : "default",
            }}
            onClick={() => entry.isDir && void loadDir(entry.path)}
          >
            <span className="mono ellipsis" style={{ flex: 1, color: entry.isDir ? "#93c5fd" : "#e6edf3" }}>
              {entry.isDir ? `📁 ${entry.name}` : entry.name}
            </span>
            {!entry.isDir && (
              <>
                <span style={{ color: "#8b949e", fontSize: 10.5, flexShrink: 0 }}>{fmtBytes(entry.size)}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ height: 22, padding: "0 6px", fontSize: 10.5 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    void downloadFile(entry);
                  }}
                >
                  下载
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 新增/编辑 SSH 主机弹窗（支持 Tailscale/局域网/公网 + 密码/私钥 + 可选 JumpHost 跳板机） */
function SshHostEditorModal({
  initial,
  onClose,
  onSave,
}: {
  initial: Partial<SshHostProfile>;
  onClose: () => void;
  onSave: (saved: SshHostProfile, connectNow: boolean) => void;
}) {
  const [name, setName] = useState(initial.name ?? "");
  const [host, setHost] = useState(initial.host ?? "");
  const [port, setPort] = useState(String(initial.port ?? 22));
  const [username, setUsername] = useState(initial.username ?? "root");
  const [authType, setAuthType] = useState<SshAuthType>(initial.authType ?? "password");
  const [password, setPassword] = useState(initial.password ?? "");
  const [privateKey, setPrivateKey] = useState(initial.privateKey ?? "");
  const [passphrase, setPassphrase] = useState(initial.passphrase ?? "");
  const [useJump, setUseJump] = useState(!!initial.jump);
  const [jumpHost, setJumpHost] = useState(initial.jump?.host ?? "");
  const [jumpPort, setJumpPort] = useState(String(initial.jump?.port ?? 22));
  const [jumpUser, setJumpUser] = useState(initial.jump?.username ?? "root");
  const [jumpPassword, setJumpPassword] = useState(initial.jump?.password ?? "");

  const save = (connectNow: boolean) => {
    if (!host.trim()) return;
    const saved = sshStore.saveHost({
      id: initial.id,
      name: name.trim() || `${username.trim() || "root"}@${host.trim()}`,
      host: host.trim(),
      port: Number.parseInt(port, 10) || 22,
      username: username.trim() || "root",
      authType,
      password: authType === "password" ? password : undefined,
      privateKey: authType === "key" ? privateKey : undefined,
      passphrase: authType === "key" ? passphrase : undefined,
      jump:
        useJump && jumpHost.trim()
          ? {
              host: jumpHost.trim(),
              port: Number.parseInt(jumpPort, 10) || 22,
              username: jumpUser.trim() || "root",
              password: jumpPassword || undefined,
            }
          : null,
    });
    onSave(saved, connectNow);
  };

  return (
    <div className="modal-backdrop" style={{ zIndex: 1250 }} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="modal"
        style={{
          width: "min(520px, 92vw)",
          background: "#161b22",
          color: "#e6edf3",
          border: "1px solid #30363d",
          borderRadius: 12,
          padding: 18,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>{initial.id ? "编辑 SSH 主机" : "添加 SSH 主机"}</strong>
          <button type="button" className="icon-btn" onClick={onClose}>
            <IconClose size={15} />
          </button>
        </div>

        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="备注名称（如 生产 Linux / Tailscale 开发机）" className="input" />
        <div style={{ display: "flex", gap: 8 }}>
          <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="主机 IP / *.ts.net / 域名" className="input mono" style={{ flex: 1 }} />
          <input value={port} onChange={(e) => setPort(e.target.value)} placeholder="22" className="input mono" style={{ width: 84 }} />
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="用户名 (root/ubuntu)" className="input mono" style={{ flex: 1 }} />
          <select value={authType} onChange={(e) => setAuthType(e.target.value as SshAuthType)} className="input" style={{ width: 150 }}>
            <option value="password">密码认证</option>
            <option value="key">私钥 (PEM/PPK)</option>
            <option value="none">Tailscale 免密</option>
          </select>
        </div>

        {authType === "password" && (
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="SSH 密码" className="input" />
        )}
        {authType === "key" && (
          <>
            <textarea
              rows={4}
              value={privateKey}
              onChange={(e) => setPrivateKey(e.target.value)}
              placeholder="粘贴 OpenSSH 私钥内容..."
              className="input mono"
              style={{ fontSize: 11.5 }}
            />
            <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder="私钥口令（无口令可留空）" className="input" />
          </>
        )}

        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "#c9d1d9", cursor: "pointer" }}>
          <input type="checkbox" checked={useJump} onChange={(e) => setUseJump(e.target.checked)} />
          <span>通过跳板机 (JumpHost / ProxyJump) 连接</span>
        </label>
        {useJump && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 10, borderRadius: 8, background: "#0d1117", border: "1px solid #30363d" }}>
            <div style={{ display: "flex", gap: 8 }}>
              <input value={jumpHost} onChange={(e) => setJumpHost(e.target.value)} placeholder="跳板机 Host" className="input mono" style={{ flex: 1 }} />
              <input value={jumpPort} onChange={(e) => setJumpPort(e.target.value)} placeholder="22" className="input mono" style={{ width: 76 }} />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input value={jumpUser} onChange={(e) => setJumpUser(e.target.value)} placeholder="跳板机用户" className="input mono" style={{ flex: 1 }} />
              <input type="password" value={jumpPassword} onChange={(e) => setJumpPassword(e.target.value)} placeholder="跳板机密码" className="input" style={{ flex: 1 }} />
            </div>
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn" onClick={() => save(false)}>
            仅保存
          </button>
          <button type="button" className="btn btn-primary" onClick={() => save(true)}>
            保存并连接
          </button>
        </div>
      </div>
    </div>
  );
}

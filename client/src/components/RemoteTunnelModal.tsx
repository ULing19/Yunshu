// 双向内网端口转发、免驱串口/烧录透传与原生 USB/IP 外设共享面板
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type LocalDevicesReport,
  type SerialPortInfo,
  type TunnelRuleStatus,
  type UsbDeviceInfo,
} from "../lib/api";
import { useT } from "../lib/i18n";
import { errorText } from "../lib/messages";
import { fmtBytes, RemoteToolLink, type RemoteTarget, type TunnelSessionLike } from "../lib/remoteTools";
import type { RemoteSession } from "../lib/session";
import { useSession } from "../lib/store";
import { IconCheck, IconClose, IconCopy, IconPlug, IconRefresh, IconTerminal, IconUsb } from "./Icons";
import { IconEmptyBox } from "./FileIcons";

type TabId = "ports" | "serial" | "usb";

interface RemoteDevicesSnapshot {
  platform: string;
  usbipServerReady: boolean;
  usbipClientReady: boolean;
  serialPorts: SerialPortInfo[];
  usbDevices: UsbDeviceInfo[];
}

interface PendingRemoteShare {
  reqId: number;
  kind: "serial" | "usbip";
  id: string;
  label: string;
  busid?: string;
}

interface RuleAttachment {
  localShareId?: string;
  localShareBusid?: string;
  remoteShare?: { kind: "serial" | "usbip"; id: string };
  localPtyPort?: number;
  localPtyPath?: string | null;
  localUsbipPortNum?: string | null;
  localUsbipAttached?: boolean;
  localUsbipNote?: string | null;
}

const BAUD_RATES = [9600, 57600, 115200, 230400, 460800, 921600, 1500000];

const PORT_PRESETS: { label: string; host: string; remotePort: number; localPort: number }[] = [
  { label: "OpenOCD / GDB", host: "127.0.0.1", remotePort: 3333, localPort: 3333 },
  { label: "J-Link GDB", host: "127.0.0.1", remotePort: 2331, localPort: 2331 },
  { label: "ADB Server", host: "127.0.0.1", remotePort: 5037, localPort: 5037 },
  { label: "Web / Vite", host: "127.0.0.1", remotePort: 8080, localPort: 8080 },
  { label: "SSH", host: "127.0.0.1", remotePort: 22, localPort: 2222 },
  { label: "LAN Router", host: "192.168.1.1", remotePort: 80, localPort: 18080 },
];

function fmtVidPid(vid?: number | null, pid?: number | null): string | null {
  if (vid == null || pid == null) return null;
  return `${vid.toString(16).padStart(4, "0").toUpperCase()}:${pid.toString(16).padStart(4, "0").toUpperCase()}`;
}

export function RemoteTunnelModal({
  s,
  target,
  onClose,
}: {
  s?: RemoteSession;
  target?: RemoteTarget;
  onClose: () => void;
}) {
  if (s) {
    return <LiveSessionTunnelModal s={s} onClose={onClose} />;
  }
  if (target) {
    return <DeviceTargetTunnelModal target={target} onClose={onClose} />;
  }
  return null;
}

function LiveSessionTunnelModal({ s, onClose }: { s: RemoteSession; onClose: () => void }) {
  useSession(s);
  return <TunnelModalInner s={s} onClose={onClose} />;
}

function DeviceTargetTunnelModal({ target, onClose }: { target: RemoteTarget; onClose: () => void }) {
  const t = useT();
  const [link, setLink] = useState<RemoteToolLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    const tool = new RemoteToolLink();
    const unsub = tool.addEventListener((ev) => {
      if (alive && (ev.type === "hello" || ev.type === "tunnelRule" || ev.type === "tunnel")) {
        setTick((n) => n + 1);
      }
    });
    void tool
      .connect(target)
      .then(() => {
        if (!alive) {
          tool.dispose();
          return;
        }
        setLink(tool);
      })
      .catch((e) => {
        tool.dispose();
        if (alive) setError(errorText(e));
      });
    return () => {
      alive = false;
      unsub();
      tool.dispose();
    };
  }, [target]);

  if (!link) {
    return (
      <div className="modal-backdrop tunnel-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
        <section className="modal tunnel-modal" style={{ maxWidth: 420 }} role="dialog" aria-modal="true">
          <header className="tunnel-head">
            <div className="tunnel-head-title">
              <span className="tunnel-head-icon"><IconPlug size={18} /></span>
              <div>
                <h2>{target.name || t("tunnel.title")}</h2>
                <p className="muted small">{t("tunnel.title")}</p>
              </div>
            </div>
            <button type="button" className="icon-btn subtle" aria-label={t("common.close")} onClick={onClose}>
              <IconClose size={17} />
            </button>
          </header>
          <div className="tunnel-body" style={{ padding: "32px 20px", textAlign: "center" }}>
            {error ? (
              <div className="tunnel-banner err" style={{ justifyContent: "center" }}>{error}</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
                <span className="spinner" />
                <span className="muted small">{t("session.connecting")}</span>
              </div>
            )}
          </div>
        </section>
      </div>
    );
  }
  return <TunnelModalInner s={link} onClose={onClose} />;
}

function TunnelModalInner({
  s,
  onClose,
}: {
  s: TunnelSessionLike;
  onClose: () => void;
}) {
  const t = useT();
  const backdropRef = useRef<HTMLDivElement>(null);

  const [tab, setTab] = useState<TabId>("ports");
  const [direction, setDirection] = useState<"forward" | "reverse">("forward");
  const [localPortInput, setLocalPortInput] = useState("8080");
  const [remoteHostInput, setRemoteHostInput] = useState("127.0.0.1");
  const [remotePortInput, setRemotePortInput] = useState("8080");
  const [labelInput, setLabelInput] = useState("");
  const [baud, setBaud] = useState(115200);

  const [remoteDevs, setRemoteDevs] = useState<RemoteDevicesSnapshot | null>(null);
  const [localDevs, setLocalDevs] = useState<LocalDevicesReport | null>(null);
  const [probingRemote, setProbingRemote] = useState(false);
  const [probingLocal, setProbingLocal] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [installingDriver, setInstallingDriver] = useState<"server" | "client" | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 关联到 ruleId 的本机附加状态（PTY / usbip attach / 本机或远端共享释放句柄）
  const [attachments, setAttachments] = useState<Record<number, RuleAttachment>>({});
  const pendingShareRef = useRef<PendingRemoteShare | null>(null);
  const pendingAttachRef = useRef<Map<number, { kind: "serial" | "usbip"; busid?: string }>>(new Map());

  const showMsg = useCallback((kind: "ok" | "err", text: string) => {
    setNotice({ kind, text });
  }, []);

  const copyText = useCallback(async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      showMsg("err", t("tunnel.copyFailed"));
    }
  }, [showMsg, t]);

  const refreshDevices = useCallback(() => {
    if (s.supportsTunnel) {
      setProbingRemote(true);
      s.probeRemoteDevices();
    }
    if (api.tunnelLocal) {
      setProbingLocal(true);
      void api.tunnelLocal
        .probe()
        .then((rep) => setLocalDevs(rep))
        .catch((e) => showMsg("err", errorText(e)))
        .finally(() => setProbingLocal(false));
    }
  }, [s, showMsg]);

  useEffect(() => {
    refreshDevices();
  }, [refreshDevices]);

  // 多窗口安全 ESC 关闭（使用当前弹窗所属文档窗口）
  useEffect(() => {
    const win = backdropRef.current?.ownerDocument.defaultView ?? window;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        onClose();
      }
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [onClose]);

  // 订阅远端设备枚举与共享响应
  useEffect(() => {
    return s.addEventListener((ev) => {
      if (ev.type === "tunnel") {
        const m = ev.msg;
        if (m.op === "devicesReport") {
          setProbingRemote(false);
          setRemoteDevs({
            platform: m.platform,
            usbipServerReady: m.usbipServerReady,
            usbipClientReady: m.usbipClientReady,
            serialPorts: m.serialPorts,
            usbDevices: m.usbDevices,
          });
        } else if (m.op === "deviceShared") {
          const pending = pendingShareRef.current;
          if (!pending || pending.reqId !== m.reqId) return;
          pendingShareRef.current = null;
          setBusyKey(null);
          if (!m.port || m.port <= 0) {
            showMsg("err", m.error || t("tunnel.shareFailed"));
            return;
          }
          const ruleId = s.addForwardTunnel({
            localPort: 0,
            remoteHost: "127.0.0.1",
            remotePort: m.port,
            kind: pending.kind,
            label: pending.label,
          });
          if (ruleId !== null) {
            setAttachments((prev) => ({
              ...prev,
              [ruleId]: {
                ...prev[ruleId],
                remoteShare: { kind: pending.kind, id: pending.id },
              },
            }));
            pendingAttachRef.current.set(ruleId, {
              kind: pending.kind,
              busid: pending.busid,
            });
            showMsg("ok", t("tunnel.mappedOk", { name: pending.label }));
          }
        }
      } else if (ev.type === "tunnelRule" && ev.rule.state === "active" && ev.rule.direction === "forward") {
        const rule = ev.rule;
        const req = pendingAttachRef.current.get(rule.ruleId);
        if (!req || !api.tunnelLocal || !rule.localPort) return;
        pendingAttachRef.current.delete(rule.ruleId);
        if (req.kind === "serial") {
          // macOS / Linux 自动创建 /tmp/yunshu-tty-<port> 虚拟串口，Windows 返回 null 走 rfc2217://
          void api.tunnelLocal
            .createPty(rule.localPort)
            .then((ptyPath) => {
              if (!ptyPath) return;
              setAttachments((prev) => ({
                ...prev,
                [rule.ruleId]: {
                  ...prev[rule.ruleId],
                  localPtyPort: rule.localPort,
                  localPtyPath: ptyPath,
                },
              }));
            })
            .catch(() => {});
        } else if (req.kind === "usbip" && req.busid) {
          const bindHost = rule.localHost || "127.0.0.1";
          void api.tunnelLocal
            .attachUsbIp(bindHost, rule.localPort, req.busid)
            .then((res) => {
              setAttachments((prev) => ({
                ...prev,
                [rule.ruleId]: {
                  ...prev[rule.ruleId],
                  localUsbipAttached: res.attached,
                  localUsbipPortNum: res.portNum ?? null,
                  localUsbipNote: res.message ?? null,
                },
              }));
              if (res.attached) {
                showMsg("ok", t("tunnel.usbAttachedLocal", { busid: req.busid! }));
              } else if (res.message) {
                showMsg("err", res.message);
              }
            })
            .catch((e) => showMsg("err", errorText(e)));
        }
      }
    });
  }, [s, showMsg, t]);

  const rules = s.tunnelRules;

  const handleAddPortRule = () => {
    const lp = Number(localPortInput.trim());
    const rp = Number(remotePortInput.trim());
    const host = remoteHostInput.trim() || "127.0.0.1";
    if (!Number.isInteger(lp) || lp < 0 || lp > 65535 || !Number.isInteger(rp) || rp < 0 || rp > 65535) {
      showMsg("err", t("tunnel.invalidPort"));
      return;
    }
    if (direction === "forward") {
      if (rp === 0) {
        showMsg("err", t("tunnel.invalidPort"));
        return;
      }
      const id = s.addForwardTunnel({
        localPort: lp,
        remoteHost: host,
        remotePort: rp,
        kind: "tcp",
        label: labelInput.trim() || `${host}:${rp}`,
      });
      if (id !== null) {
        setLabelInput("");
        showMsg("ok", t("tunnel.ruleAdded"));
      }
    } else {
      if (lp === 0) {
        showMsg("err", t("tunnel.invalidPort"));
        return;
      }
      const id = s.addReverseTunnel({
        remotePort: rp,
        localHost: host,
        localPort: lp,
        kind: "tcp",
        label: labelInput.trim() || `${host}:${lp}`,
      });
      if (id !== null) {
        setLabelInput("");
        showMsg("ok", t("tunnel.ruleAdded"));
      }
    }
  };

  const handleInstallDriver = async (role: "server" | "client") => {
    if (!api.tunnelLocal) return;
    const pkgName = role === "server" ? "usbipd-win" : "usbip-win2";
    setInstallingDriver(role);
    showMsg("ok", t("tunnel.installingDriver", { name: pkgName }));
    try {
      const msg = await api.tunnelLocal.installDriver(role);
      showMsg("ok", msg);
      refreshDevices();
    } catch (e) {
      showMsg("err", errorText(e));
    } finally {
      setInstallingDriver(null);
    }
  };

  const handleMapRemoteSerial = (p: SerialPortInfo) => {
    const key = `r-ser:${p.port}`;
    setNotice(null);
    const reqId = s.shareRemoteDevice("serial", p.port, baud);
    if (!reqId) {
      showMsg("err", t("tunnel.shareFailed"));
      return;
    }
    setBusyKey(key);
    pendingShareRef.current = {
      reqId,
      kind: "serial",
      id: p.port,
      label: p.chip ? `${p.port} (${p.chip})` : p.name || p.port,
    };
  };

  const handleShareLocalSerial = async (p: SerialPortInfo) => {
    if (!api.tunnelLocal) return;
    const key = `l-ser:${p.port}`;
    setBusyKey(key);
    setNotice(null);
    try {
      const started = await api.tunnelLocal.shareSerial(p.port, baud);
      const label = p.chip ? `${p.port} (${p.chip})` : p.name || p.port;
      const ruleId = s.addReverseTunnel({
        remotePort: 0,
        localHost: "127.0.0.1",
        localPort: started.port,
        kind: "serial",
        label,
      });
      if (ruleId !== null) {
        setAttachments((prev) => ({
          ...prev,
          [ruleId]: { ...prev[ruleId], localShareId: started.shareId },
        }));
        showMsg("ok", t("tunnel.sharedToRemote", { name: label }));
      }
    } catch (e) {
      showMsg("err", errorText(e));
    } finally {
      setBusyKey(null);
    }
  };

  const handleMapRemoteUsb = (u: UsbDeviceInfo) => {
    const key = `r-usb:${u.busid}`;
    setNotice(null);
    const reqId = s.shareRemoteDevice("usbip", u.busid);
    if (!reqId) {
      showMsg("err", t("tunnel.shareFailed"));
      return;
    }
    setBusyKey(key);
    pendingShareRef.current = {
      reqId,
      kind: "usbip",
      id: u.busid,
      label: u.name || u.busid,
      busid: u.busid,
    };
  };

  const handleShareLocalUsb = async (u: UsbDeviceInfo) => {
    if (!api.tunnelLocal) return;
    const key = `l-usb:${u.busid}`;
    setBusyKey(key);
    setNotice(null);
    try {
      const started = await api.tunnelLocal.shareUsb(u.busid);
      const ruleId = s.addReverseTunnel({
        remotePort: 0,
        localHost: "127.0.0.1",
        localPort: started.port,
        kind: "usbip",
        label: u.name || u.busid,
        busid: u.busid,
      });
      if (ruleId !== null) {
        setAttachments((prev) => ({
          ...prev,
          [ruleId]: {
            ...prev[ruleId],
            localShareId: started.shareId,
            localShareBusid: u.busid,
          },
        }));
        showMsg("ok", t("tunnel.sharedToRemote", { name: u.name || u.busid }));
      }
    } catch (e) {
      showMsg("err", errorText(e));
    } finally {
      setBusyKey(null);
    }
  };

  const findActiveRemoteUsbRule = (busid: string): TunnelRuleStatus | undefined =>
    rules.find(
      (r) =>
        r.direction === "forward" &&
        r.kind === "usbip" &&
        (r.busid === busid || attachments[r.ruleId]?.remoteShare?.id === busid),
    );

  const findActiveLocalUsbRule = (busid: string): TunnelRuleStatus | undefined =>
    rules.find(
      (r) =>
        r.direction === "reverse" &&
        r.kind === "usbip" &&
        (r.busid === busid || attachments[r.ruleId]?.localShareBusid === busid),
    );

  const handleStopRule = async (r: TunnelRuleStatus, silentMsg?: string) => {
    const att = attachments[r.ruleId];
    s.removeTunnel(r.ruleId);
    if (att?.remoteShare) {
      s.unshareRemoteDevice(att.remoteShare.kind, att.remoteShare.id);
    }
    if (api.tunnelLocal) {
      if (att?.localUsbipPortNum) {
        void api.tunnelLocal.detachUsbIp(att.localUsbipPortNum).catch(() => {});
      }
      if (att?.localPtyPort) {
        void api.tunnelLocal.stopPty(att.localPtyPort).catch(() => {});
      }
      if (att?.localShareId) {
        void api.tunnelLocal.stopShare(att.localShareId).catch(() => {});
      }
    }
    setAttachments((prev) => {
      const next = { ...prev };
      delete next[r.ruleId];
      return next;
    });
    if (silentMsg) showMsg("ok", silentMsg);
  };

  const filteredRules = useMemo(() => {
    if (tab === "ports") return rules;
    if (tab === "serial") return rules.filter((r) => r.kind === "serial");
    return rules.filter((r) => r.kind === "usbip");
  }, [rules, tab]);

  const kindTag = (kind?: string | null) => {
    switch (kind) {
      case "debugger":
        return t("tunnel.usbKindDebugger");
      case "serial":
        return t("tunnel.usbKindSerial");
      case "storage":
        return t("tunnel.usbKindStorage");
      case "hid":
        return t("tunnel.usbKindHid");
      case "audio":
        return t("tunnel.usbKindAudio");
      case "video":
        return t("tunnel.usbKindVideo");
      case "adb":
        return t("tunnel.usbKindAdb");
      case "printer":
        return t("tunnel.usbKindPrinter");
      case "network":
        return t("tunnel.usbKindNetwork");
      case "smartcard":
        return t("tunnel.usbKindSmartcard");
      case "biometric":
        return t("tunnel.usbKindBiometric");
      default:
        return t("tunnel.usbKindGeneric");
    }
  };

  return (
    <div
      ref={backdropRef}
      className="modal-backdrop tunnel-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section className="modal-card tunnel-modal" role="dialog" aria-modal="true" aria-label={t("tunnel.title")}>
        <header className="tunnel-head">
          <div className="tunnel-title-row">
            <span className="tunnel-head-icon">
              <IconUsb size={18} />
            </span>
            <div>
              <h2 style={{ display: "inline-flex", alignItems: "center" }}>
                <span>{s.hostName || t("tunnel.title")}</span>
                <span className="tunnel-conn-dot">
                  <span className="dot live" />
                  <span>{t("tunnel.connected")}</span>
                </span>
              </h2>
              <p className="muted small">{t("tunnel.title")}</p>
            </div>
          </div>
          <div className="tunnel-head-actions">
            <button
              type="button"
              className="ghost-btn small"
              disabled={probingRemote || probingLocal}
              onClick={refreshDevices}
              title={t("tunnel.refresh")}
            >
              <IconRefresh size={14} />
              <span>{t("tunnel.refresh")}</span>
            </button>
            <button type="button" className="icon-btn subtle" aria-label={t("common.close")} onClick={onClose}>
              <IconClose size={17} />
            </button>
          </div>
        </header>

        <nav className="tunnel-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "ports"}
            className={`tunnel-tab ${tab === "ports" ? "active" : ""}`}
            onClick={() => setTab("ports")}
          >
            <IconPlug size={15} />
            <span>{t("tunnel.tabPorts")}</span>
            {rules.length > 0 && <span className="tunnel-count">{rules.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "serial"}
            className={`tunnel-tab ${tab === "serial" ? "active" : ""}`}
            onClick={() => setTab("serial")}
          >
            <IconTerminal size={15} />
            <span>{t("tunnel.tabSerial")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "usb"}
            className={`tunnel-tab ${tab === "usb" ? "active" : ""}`}
            onClick={() => setTab("usb")}
          >
            <IconUsb size={15} />
            <span>{t("tunnel.tabUsb")}</span>
          </button>
        </nav>

        <div className="tunnel-body">
          {!s.supportsTunnel && (
            <div className="tunnel-banner warn">{t("tunnel.hostNotSupported")}</div>
          )}
          {notice && (
            <div className={`tunnel-banner ${notice.kind === "err" ? "err" : "ok"}`}>
              <span>{notice.text}</span>
              <button type="button" className="icon-btn subtle" onClick={() => setNotice(null)}>
                <IconClose size={14} />
              </button>
            </div>
          )}

          {tab === "ports" && (
            <div className="tunnel-section">
              <div className="tunnel-presets">
                {PORT_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className="tunnel-chip"
                    onClick={() => {
                      setDirection("forward");
                      setRemoteHostInput(p.host);
                      setRemotePortInput(String(p.remotePort));
                      setLocalPortInput(String(p.localPort));
                      setLabelInput(p.label);
                    }}
                  >
                    {p.label} · :{p.remotePort}
                  </button>
                ))}
              </div>

              <div className="tunnel-form-card">
                <div className="tunnel-dir-toggle" role="group">
                  <button
                    type="button"
                    className={direction === "forward" ? "active" : ""}
                    onClick={() => setDirection("forward")}
                  >
                    {t("tunnel.dirForward")}
                  </button>
                  <button
                    type="button"
                    className={direction === "reverse" ? "active" : ""}
                    onClick={() => setDirection("reverse")}
                  >
                    {t("tunnel.dirReverse")}
                  </button>
                </div>

                <div className="tunnel-form-grid">
                  <label>
                    <span>{direction === "forward" ? t("tunnel.remoteHost") : t("tunnel.localHost")}</span>
                    <input
                      type="text"
                      value={remoteHostInput}
                      onChange={(e) => setRemoteHostInput(e.target.value)}
                      placeholder="127.0.0.1 / 192.168.1.x"
                    />
                  </label>
                  <label>
                    <span>{direction === "forward" ? t("tunnel.remotePort") : t("tunnel.localPort")}</span>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={direction === "forward" ? remotePortInput : localPortInput}
                      onChange={(e) =>
                        direction === "forward"
                          ? setRemotePortInput(e.target.value)
                          : setLocalPortInput(e.target.value)
                      }
                    />
                  </label>
                  <label>
                    <span>{direction === "forward" ? t("tunnel.localListenPort") : t("tunnel.remoteListenPort")}</span>
                    <input
                      type="number"
                      min={0}
                      max={65535}
                      value={direction === "forward" ? localPortInput : remotePortInput}
                      onChange={(e) =>
                        direction === "forward"
                          ? setLocalPortInput(e.target.value)
                          : setRemotePortInput(e.target.value)
                      }
                      placeholder="0 = 自动"
                    />
                  </label>
                  <label>
                    <span>{t("tunnel.ruleLabel")}</span>
                    <input
                      type="text"
                      value={labelInput}
                      onChange={(e) => setLabelInput(e.target.value)}
                      placeholder={t("tunnel.ruleLabelPlaceholder")}
                    />
                  </label>
                </div>

                <div className="tunnel-form-foot">
                  <span className="muted small">
                    {direction === "forward" ? t("tunnel.forwardHint") : t("tunnel.reverseHint")}
                  </span>
                  <button
                    type="button"
                    className="primary-btn small"
                    disabled={!s.supportsTunnel}
                    onClick={handleAddPortRule}
                  >
                    {t("tunnel.addRule")}
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === "serial" && (
            <div className="tunnel-section">
              <div className="tunnel-serial-bar">
                <div className="muted small">{t("tunnel.serialIntro")}</div>
                <label className="tunnel-baud">
                  <span>{t("tunnel.baudRate")}</span>
                  <select value={baud} onChange={(e) => setBaud(Number(e.target.value))}>
                    {BAUD_RATES.map((b) => (
                      <option key={b} value={b}>
                        {b} bps
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="tunnel-two-col">
                <div className="tunnel-dev-card">
                  <div className="tunnel-dev-head">
                    <strong>{t("tunnel.remoteSerials")}</strong>
                    <span className="muted small">{remoteDevs?.platform || s.hostPlatform || "—"}</span>
                  </div>
                  {probingRemote ? (
                    <div className="tunnel-empty">{t("tunnel.scanning")}</div>
                  ) : !remoteDevs?.serialPorts.length ? (
                    <div className="tunnel-empty">{t("tunnel.noSerials")}</div>
                  ) : (
                    <div className="tunnel-dev-list">
                      {remoteDevs.serialPorts.map((p) => {
                        const vp = fmtVidPid(p.vid, p.pid);
                        return (
                          <div key={p.port} className="tunnel-dev-row">
                            <div className="tunnel-dev-info">
                              <div className="tunnel-dev-name">
                                <strong>{p.port}</strong>
                                {p.chip && <span className="tunnel-badge">{p.chip}</span>}
                              </div>
                              <div className="muted small ellipsis">
                                {p.name}
                                {vp ? ` · ${vp}` : ""}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="primary-btn small"
                              disabled={!s.supportsTunnel || busyKey === `r-ser:${p.port}`}
                              onClick={() => handleMapRemoteSerial(p)}
                            >
                              {busyKey === `r-ser:${p.port}` ? t("tunnel.mapping") : t("tunnel.mapToLocal")}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {api.tunnelLocal && (
                  <div className="tunnel-dev-card">
                    <div className="tunnel-dev-head">
                      <strong>{t("tunnel.localSerials")}</strong>
                      <span className="muted small">{localDevs?.platform || "local"}</span>
                    </div>
                    {probingLocal ? (
                      <div className="tunnel-empty">{t("tunnel.scanning")}</div>
                    ) : !localDevs?.serialPorts.length ? (
                      <div className="tunnel-empty">{t("tunnel.noSerials")}</div>
                    ) : (
                      <div className="tunnel-dev-list">
                        {localDevs.serialPorts.map((p) => {
                          const vp = fmtVidPid(p.vid, p.pid);
                          return (
                            <div key={p.port} className="tunnel-dev-row">
                              <div className="tunnel-dev-info">
                                <div className="tunnel-dev-name">
                                  <strong>{p.port}</strong>
                                  {p.chip && <span className="tunnel-badge">{p.chip}</span>}
                                </div>
                                <div className="muted small ellipsis">
                                  {p.name}
                                  {vp ? ` · ${vp}` : ""}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="ghost-btn small"
                                disabled={!s.supportsTunnel || busyKey === `l-ser:${p.port}`}
                                onClick={() => void handleShareLocalSerial(p)}
                              >
                                {busyKey === `l-ser:${p.port}` ? t("tunnel.sharing") : t("tunnel.shareToRemote")}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "usb" && (
            <div className="tunnel-section">
              <div className="tunnel-driver-strip">
                <div className="tunnel-driver-pill">
                  <span>{t("tunnel.remoteUsbip")}</span>
                  <strong className={remoteDevs?.usbipServerReady ? "ok" : "warn"}>
                    {remoteDevs?.usbipServerReady ? t("tunnel.driverReady") : t("tunnel.driverMissing")}
                  </strong>
                </div>
                {api.tunnelLocal && (
                  <>
                    <div className="tunnel-driver-pill">
                      <span>{t("tunnel.localUsbipClient")}</span>
                      <strong className={localDevs?.usbipClientReady ? "ok" : "warn"}>
                        {localDevs?.usbipClientReady ? t("tunnel.driverReady") : t("tunnel.driverMissing")}
                      </strong>
                    </div>
                    <div className="tunnel-driver-pill">
                      <span>{t("tunnel.localUsbipServer")}</span>
                      <strong className={localDevs?.usbipServerReady ? "ok" : "warn"}>
                        {localDevs?.usbipServerReady ? t("tunnel.driverReady") : t("tunnel.driverMissing")}
                      </strong>
                    </div>
                  </>
                )}
                {api.tunnelLocal && localDevs?.platform === "windows" && (!localDevs.usbipClientReady || !localDevs.usbipServerReady) && (
                  <div className="tunnel-driver-cmds">
                    {!localDevs.usbipClientReady && (
                      <button
                        type="button"
                        className="primary-btn small"
                        disabled={installingDriver !== null}
                        onClick={() => void handleInstallDriver("client")}
                      >
                        {installingDriver === "client"
                          ? t("tunnel.installingDriver", { name: "usbip-win2" })
                          : t("tunnel.installDriverBtn", { name: "usbip-win2" })}
                      </button>
                    )}
                    {!localDevs.usbipServerReady && (
                      <button
                        type="button"
                        className="ghost-btn small"
                        disabled={installingDriver !== null}
                        onClick={() => void handleInstallDriver("server")}
                      >
                        {installingDriver === "server"
                          ? t("tunnel.installingDriver", { name: "usbipd-win" })
                          : t("tunnel.installDriverBtn", { name: "usbipd-win" })}
                      </button>
                    )}
                  </div>
                )}
                {(!remoteDevs?.usbipServerReady || (api.tunnelLocal && localDevs?.platform !== "windows" && !localDevs?.usbipClientReady)) && (
                  <div className="tunnel-driver-cmds">
                    <button
                      type="button"
                      className="tunnel-chip"
                      onClick={() => void copyText("winget-srv", "winget install --exact dorssel.usbipd-win")}
                    >
                      {copiedKey === "winget-srv" ? <IconCheck size={12} /> : <IconCopy size={12} />}
                      <span>usbipd-win ({t("tunnel.copyInstallCmd")})</span>
                    </button>
                    <button
                      type="button"
                      className="tunnel-chip"
                      onClick={() => void copyText("winget-cli", "winget install -e --id vadimgrn.usbip-win2")}
                    >
                      {copiedKey === "winget-cli" ? <IconCheck size={12} /> : <IconCopy size={12} />}
                      <span>usbip-win2 ({t("tunnel.copyInstallCmd")})</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="tunnel-owner-hint">{t("tunnel.ownerHint")}</div>

              <div className="tunnel-two-col">
                <div className="tunnel-dev-card">
                  <div className="tunnel-dev-head">
                    <strong>{t("tunnel.remoteUsbList")}</strong>
                    <span className="muted small">{remoteDevs?.platform || s.hostPlatform || "—"}</span>
                  </div>
                  {probingRemote ? (
                    <div className="tunnel-empty">{t("tunnel.scanning")}</div>
                  ) : !remoteDevs?.usbDevices.length ? (
                    <div className="tunnel-empty">{t("tunnel.noUsbDevices")}</div>
                  ) : (
                    <div className="tunnel-dev-list">
                      {remoteDevs.usbDevices.map((u) => {
                        const activeRule = findActiveRemoteUsbRule(u.busid);
                        const onLocal = !!activeRule;
                        const busy = busyKey === `r-usb:${u.busid}`;
                        return (
                          <div key={u.busid} className="tunnel-dev-row">
                            <div className="tunnel-dev-info">
                              <div className="tunnel-dev-name">
                                <strong className="ellipsis">{u.name}</strong>
                                <span className="tunnel-badge">{kindTag(u.kind)}</span>
                              </div>
                              <div className="muted small">
                                {u.busid} · {fmtVidPid(u.vid, u.pid)}
                                {u.serialPort ? ` · ${u.serialPort}` : ""}
                              </div>
                            </div>
                            <div className="tunnel-dev-actions">
                              {u.serialPort && (
                                <button
                                  type="button"
                                  className="ghost-btn small"
                                  disabled={!s.supportsTunnel || busy}
                                  onClick={() =>
                                    handleMapRemoteSerial({
                                      port: u.serialPort!,
                                      name: u.name,
                                      vid: u.vid,
                                      pid: u.pid,
                                      chip: u.kind === "serial" ? "UART" : null,
                                    })
                                  }
                                >
                                  {t("tunnel.quickSerial")}
                                </button>
                              )}
                              <div className="tunnel-owner-switch" role="group">
                                <button
                                  type="button"
                                  className={!onLocal ? "active" : ""}
                                  disabled={!s.supportsTunnel || busy || !onLocal}
                                  onClick={() => {
                                    if (activeRule) {
                                      void handleStopRule(
                                        activeRule,
                                        t("tunnel.releasedToHost", { name: u.name || u.busid }),
                                      );
                                    }
                                  }}
                                >
                                  {t("tunnel.useOnRemote")}
                                </button>
                                <button
                                  type="button"
                                  className={onLocal ? "active shared" : ""}
                                  disabled={!s.supportsTunnel || busy || onLocal}
                                  onClick={() => handleMapRemoteUsb(u)}
                                >
                                  {busy ? t("tunnel.switching") : t("tunnel.useOnLocal")}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {api.tunnelLocal && (
                  <div className="tunnel-dev-card">
                    <div className="tunnel-dev-head">
                      <strong>{t("tunnel.localUsbList")}</strong>
                      <span className="muted small">{localDevs?.platform || "local"}</span>
                    </div>
                    {probingLocal ? (
                      <div className="tunnel-empty">{t("tunnel.scanning")}</div>
                    ) : !localDevs?.usbDevices.length ? (
                      <div className="tunnel-empty">{t("tunnel.noUsbDevices")}</div>
                    ) : (
                      <div className="tunnel-dev-list">
                        {localDevs.usbDevices.map((u) => {
                          const activeRule = findActiveLocalUsbRule(u.busid);
                          const onRemote = !!activeRule;
                          const busy = busyKey === `l-usb:${u.busid}`;
                          return (
                            <div key={u.busid} className="tunnel-dev-row">
                              <div className="tunnel-dev-info">
                                <div className="tunnel-dev-name">
                                  <strong className="ellipsis">{u.name}</strong>
                                  <span className="tunnel-badge">{kindTag(u.kind)}</span>
                                </div>
                                <div className="muted small">
                                  {u.busid} · {fmtVidPid(u.vid, u.pid)}
                                  {u.serialPort ? ` · ${u.serialPort}` : ""}
                                </div>
                              </div>
                              <div className="tunnel-dev-actions">
                                {u.serialPort && (
                                  <button
                                    type="button"
                                    className="ghost-btn small"
                                    disabled={!s.supportsTunnel || busy}
                                    onClick={() =>
                                      void handleShareLocalSerial({
                                        port: u.serialPort!,
                                        name: u.name,
                                        vid: u.vid,
                                        pid: u.pid,
                                      })
                                    }
                                  >
                                    {t("tunnel.quickSerial")}
                                  </button>
                                )}
                                <div className="tunnel-owner-switch" role="group">
                                  <button
                                    type="button"
                                    className={!onRemote ? "active" : ""}
                                    disabled={!s.supportsTunnel || busy || !onRemote}
                                    onClick={() => {
                                      if (activeRule) {
                                        void handleStopRule(
                                          activeRule,
                                          t("tunnel.releasedToLocal", { name: u.name || u.busid }),
                                        );
                                      }
                                    }}
                                  >
                                    {t("tunnel.useOnLocal")}
                                  </button>
                                  <button
                                    type="button"
                                    className={onRemote ? "active shared" : ""}
                                    disabled={!s.supportsTunnel || busy || onRemote}
                                    onClick={() => void handleShareLocalUsb(u)}
                                  >
                                    {busy ? t("tunnel.switching") : t("tunnel.useOnRemote")}
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 活跃隧道与已映射设备列表 */}
          <div className="tunnel-active-wrap">
            <div className="tunnel-active-head">
              <strong>{tab === "ports" ? t("tunnel.mapList") : t("tunnel.activeRules")}</strong>
              <span className="muted small">{filteredRules.length}</span>
            </div>
            {filteredRules.length === 0 ? (
              <div className="tunnel-map-empty">
                <IconEmptyBox size={80} />
                <span>{t("tunnel.noRules")}</span>
              </div>
            ) : tab === "ports" ? (
              <div className="tunnel-map-table-wrap">
                <table className="tunnel-map-table">
                  <thead>
                    <tr>
                      <th>{t("tunnel.colName")}</th>
                      <th>{t("tunnel.colLocalPort")}</th>
                      <th>{t("tunnel.colTargetAddr")}</th>
                      <th>{t("tunnel.colTargetPort")}</th>
                      <th>{t("tunnel.colStatus")}</th>
                      <th>{t("tunnel.colAction")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRules.map((r) => {
                      const isFwd = r.direction === "forward";
                      const listenHost = isFwd ? (r.localHost || "127.0.0.1") : "127.0.0.1";
                      const listenPort = isFwd ? r.localPort : r.remotePort;
                      const endpoint = `${listenHost}:${listenPort}`;
                      const targetAddr = isFwd ? r.remoteHost : r.localHost;
                      const targetPort = isFwd ? r.remotePort : r.localPort;
                      return (
                        <tr key={r.ruleId}>
                          <td>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                              <strong>{r.label || endpoint}</strong>
                              <span className="tunnel-badge">{isFwd ? t("tunnel.badgeForward") : t("tunnel.badgeReverse")}</span>
                            </div>
                          </td>
                          <td className="mono">{listenPort > 0 ? listenPort : "—"}</td>
                          <td className="mono">{targetAddr || "127.0.0.1"}</td>
                          <td className="mono">{targetPort > 0 ? targetPort : "—"}</td>
                          <td>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                              <span className={`tunnel-state-dot ${r.state}`} />
                              <span>{r.error ? r.error : r.state}</span>
                            </span>
                          </td>
                          <td>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                              {listenPort > 0 && (
                                <button
                                  type="button"
                                  className="ghost-btn small"
                                  onClick={() => void copyText(`ep-${r.ruleId}`, endpoint)}
                                >
                                  {copiedKey === `ep-${r.ruleId}` ? <IconCheck size={12} /> : <IconCopy size={12} />}
                                </button>
                              )}
                              <button
                                type="button"
                                className="ghost-btn small danger"
                                onClick={() => void handleStopRule(r)}
                              >
                                {t("tunnel.stop")}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="tunnel-rule-list">
                {filteredRules.map((r) => {
                  const att = attachments[r.ruleId];
                  const isFwd = r.direction === "forward";
                  const ptyPath = isFwd ? att?.localPtyPath : r.ptyPath;
                  const usbAttached = isFwd ? att?.localUsbipAttached : r.usbipAttached;
                  const listenHost = isFwd ? (r.localHost || "127.0.0.1") : "127.0.0.1";
                  const listenPort = isFwd ? r.localPort : r.remotePort;
                  const endpoint = `${listenHost}:${listenPort}`;
                  const rfcUrl = `rfc2217://${endpoint}?ign_set_control`;
                  const espCmd = `esptool --port ${ptyPath || rfcUrl} chip_id`;
                  const usbAttachCmd = r.busid
                    ? listenPort === 3240
                      ? `usbip attach -r ${listenHost} -b ${r.busid}`
                      : `usbip --tcp-port ${listenPort} attach -r ${listenHost} -b ${r.busid}`
                    : "";
                  return (
                    <div key={r.ruleId} className={`tunnel-rule-card state-${r.state}`}>
                      <div className="tunnel-rule-main">
                        <div className="tunnel-rule-top">
                          <span className={`tunnel-state-dot ${r.state}`} />
                          <strong>{r.label || endpoint}</strong>
                          <span className="tunnel-badge">
                            {isFwd ? t("tunnel.badgeForward") : t("tunnel.badgeReverse")}
                          </span>
                          <span className="tunnel-badge">{r.kind.toUpperCase()}</span>
                          {usbAttached && <span className="tunnel-badge ok">{t("tunnel.mounted")}</span>}
                        </div>
                        <div className="muted small tunnel-rule-route">
                          {isFwd
                            ? `${r.remoteHost}:${r.remotePort} → ${endpoint}`
                            : `${r.localHost}:${r.localPort} → 远端 ${endpoint}`}
                          {r.connections > 0 ? ` · ${r.connections} conn` : ""}
                          {r.txBytes + r.rxBytes > 0
                            ? ` · ↑${fmtBytes(r.txBytes)} ↓${fmtBytes(r.rxBytes)}`
                            : ""}
                        </div>
                        {ptyPath && (
                          <div className="tunnel-rule-cmd">
                            <code>{ptyPath}</code>
                            <button
                              type="button"
                              className="tunnel-copy-btn"
                              onClick={() => void copyText(`pty-${r.ruleId}`, ptyPath)}
                            >
                              {copiedKey === `pty-${r.ruleId}` ? <IconCheck size={12} /> : <IconCopy size={12} />}
                              <span>PTY</span>
                            </button>
                          </div>
                        )}
                        {r.kind === "serial" && listenPort > 0 && (
                          <div className="tunnel-rule-cmd">
                            <code>{rfcUrl}</code>
                            <button
                              type="button"
                              className="tunnel-copy-btn"
                              onClick={() => void copyText(`rfc-${r.ruleId}`, rfcUrl)}
                            >
                              {copiedKey === `rfc-${r.ruleId}` ? <IconCheck size={12} /> : <IconCopy size={12} />}
                              <span>RFC2217</span>
                            </button>
                            <button
                              type="button"
                              className="tunnel-copy-btn"
                              onClick={() => void copyText(`esp-${r.ruleId}`, espCmd)}
                            >
                              {copiedKey === `esp-${r.ruleId}` ? <IconCheck size={12} /> : <IconCopy size={12} />}
                              <span>esptool</span>
                            </button>
                          </div>
                        )}
                        {r.kind === "usbip" && !usbAttached && usbAttachCmd && listenPort > 0 && (
                          <div className="tunnel-rule-cmd">
                            <code>{usbAttachCmd}</code>
                            <button
                              type="button"
                              className="tunnel-copy-btn"
                              onClick={() => void copyText(`usb-${r.ruleId}`, usbAttachCmd)}
                            >
                              {copiedKey === `usb-${r.ruleId}` ? <IconCheck size={12} /> : <IconCopy size={12} />}
                              <span>usbip</span>
                            </button>
                          </div>
                        )}
                        {(r.error || att?.localUsbipNote) && (
                          <div className="small err">{r.error || att?.localUsbipNote}</div>
                        )}
                      </div>
                      <div className="tunnel-rule-actions">
                        {r.kind === "tcp" && listenPort > 0 && (
                          <button
                            type="button"
                            className="ghost-btn small"
                            onClick={() => void copyText(`ep-${r.ruleId}`, endpoint)}
                          >
                            {copiedKey === `ep-${r.ruleId}` ? <IconCheck size={13} /> : <IconCopy size={13} />}
                            <span>{endpoint}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="ghost-btn small danger"
                          onClick={() => void handleStopRule(r)}
                        >
                          {t("tunnel.stop")}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

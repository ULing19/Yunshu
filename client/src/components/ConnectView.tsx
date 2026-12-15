import { useEffect, useId, useRef, useState } from "react";
import { api, toProblem, type DiscoveredHost, type PowerAction, type SavedDevice } from "../lib/api";
import { cancelConnection, fmtCode, forgetDevice, openHostQrModal, openSession, renameDevice, renameDeviceGroup, resetDraft, restoreDevice, sendDevicePower, setDeviceGroup, toggleHostPreference } from "../lib/actions";
import { canConnectOffline, deviceOs as osKey, deviceTitle, isSixDigitCode, matchDevice, relativeTime } from "../lib/devices";
import { getLang, useT } from "../lib/i18n";
import { errorText, problemText, sessionStateText } from "../lib/messages";
import { bestCodec } from "../lib/codec";
import { CODEC_LABEL, PRESETS, matchPreset, presetDesc, presetName, presetSettings, type PresetId } from "../lib/presets";
import { parseAnyInvite } from "../lib/qrInvite";
import type { RemoteSession } from "../lib/session";
import { store, useSession, useStore, type Draft } from "../lib/store";
import { CopyButton, formatCode6 } from "./AppMenu";
import {
  IconArrowRight,
  IconBolt,
  IconChevron,
  IconClipboard,
  IconClose,
  IconDrop,
  IconEye,
  IconFolder,
  IconHistory,
  IconKey,
  IconLock,
  IconMonitor,
  IconMoon,
  IconMore,
  IconPencil,
  IconPower,
  IconQr,
  IconRefresh,
  IconSearch,
  IconServer,
  IconShield,
  IconTerminal,
  IconWarn,
} from "./Icons";
import { DevicePowerDialog, DeviceUnlockDialog } from "./DeviceControlDialogs";
import { Popover } from "./Popover";
import { RemoteExplorerModal } from "./RemoteExplorerModal";
import { RemoteTerminalModal } from "./RemoteTerminalModal";
import { netBadgeStyle, SshHostEditorModal, SshQuickConnectPanel, useIsDarkTheme } from "./SshWorkspace";
import { classifyHostNetwork, sshStore, useSshStore, type DiscoveredSshHost, type SshHostProfile } from "../lib/sshClient";
import { targetFromDevice, type RemoteTarget } from "../lib/remoteTools";
import { IOS } from "../lib/ios";
import { IosScreenShare } from "./IosScreenShare";

const PAIRING_PROBLEMS = new Set(["pairingRequired", "pairingFailed", "pairingUnavailable", "hostKeyChanged"]);

const PRESET_SHORT_ZH: Record<PresetId, string> = {
  saver: "省流",
  balanced: "均衡",
  smooth: "流畅",
  hd: "2K",
  native: "原画",
  ultra: "90Hz",
  extreme: "120Hz",
};

const PRESET_SHORT_EN: Record<PresetId, string> = {
  saver: "Save",
  balanced: "Bal",
  smooth: "60p",
  hd: "2K",
  native: "Raw",
  ultra: "90Hz",
  extreme: "120Hz",
};

const PRESET_ACCENT: Record<PresetId, string> = {
  saver: "#10b981",
  balanced: "#3b82f6",
  smooth: "#4f7cff",
  hd: "#6366f1",
  native: "#8b5cf6",
  ultra: "#c026d3",
  extreme: "#f43f5e",
};

/** 从连续弹簧进度 pos ∈ [0, PRESETS.length - 1] 同步插值出规格读数，保证轨道、滑钮、数值由同一弹簧驱动 */
function formatInterpolatedSpec(pos: number, codecLabel: string): string {
  const maxIdx = PRESETS.length - 1;
  const clamped = Math.min(maxIdx, Math.max(0, pos));
  const lo = Math.floor(clamped);
  const hi = Math.min(maxIdx, lo + 1);
  const frac = clamped - lo;
  const a = PRESETS[lo].settings;
  const b = PRESETS[hi].settings;
  const nearest = PRESETS[Math.round(clamped)].settings;
  const res = nearest.maxShort > 0 ? `${nearest.maxShort}p` : "1:1";
  const fps = Math.round(a.fps + (b.fps - a.fps) * frac);
  const kbps = a.bitrateKbps + (b.bitrateKbps - a.bitrateKbps) * frac;
  const mbpsVal = kbps / 1000;
  const mbps = mbpsVal >= 10 ? `${Math.round(mbpsVal)}` : mbpsVal % 1 === 0 ? `${mbpsVal.toFixed(0)}` : mbpsVal.toFixed(1);
  return `${res} · ${fps}fps · ${mbps} Mbps · ${codecLabel}`;
}

function QualityPicker({
  preset,
  codec,
  disabled,
  onChange,
}: {
  preset: PresetId;
  codec: keyof typeof CODEC_LABEL;
  disabled: boolean;
  onChange: (id: PresetId) => void;
}) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const specRef = useRef<HTMLSpanElement>(null);

  const count = PRESETS.length;
  const maxIdx = count - 1;
  const activeIdx = Math.max(0, PRESETS.findIndex((p) => p.id === preset));
  const [dragging, setDragging] = useState(false);
  const [visualIdx, setVisualIdx] = useState(activeIdx);

  // 轨道、滑钮和规格读数共用同一个动画进度。
  const physRef = useRef({
    pos: activeIdx,
    vel: 0,
    target: activeIdx,
    press: 0,
    targetPress: 0,
    stretch: 0,
    tilt: 0,
    dragging: false,
    pointerId: null as number | null,
    downClientX: 0,
    lastX: 0,
    lastTime: 0,
    raf: 0,
    lastFrame: 0,
  });
  const codecLabel = CODEC_LABEL[codec];
  const codecLabelRef = useRef(codecLabel);
  codecLabelRef.current = codecLabel;

  const paint = () => {
    const ph = physRef.current;
    const root = rootRef.current;
    const idx = Math.min(maxIdx, Math.max(0, Math.round(ph.pos)));
    const pId = PRESETS[idx].id;
    const accent = PRESET_ACCENT[pId];
    if (root) {
      root.style.setProperty("--liq-pos", Math.min(maxIdx, Math.max(0, ph.pos)).toFixed(4));
      root.style.setProperty("--liq-press", ph.press.toFixed(4));
      root.style.setProperty("--liq-stretch", Math.abs(ph.stretch).toFixed(4));
      root.style.setProperty("--liq-tilt", ph.tilt.toFixed(4));
      root.style.setProperty("--q-accent", accent);
    }
    if (specRef.current) {
      specRef.current.textContent = formatInterpolatedSpec(ph.pos, codecLabelRef.current);
    }
    setVisualIdx((prev) => (prev === idx ? prev : idx));
  };

  const stopRaf = () => {
    const ph = physRef.current;
    if (ph.raf) {
      cancelAnimationFrame(ph.raf);
      ph.raf = 0;
    }
  };

  const ensureSpring = () => {
    const ph = physRef.current;
    if (ph.raf) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (!ph.dragging) ph.pos = ph.target;
      ph.vel = ph.press = ph.stretch = ph.tilt = 0;
      paint();
      return;
    }
    ph.lastFrame = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - ph.lastFrame) / 1000));
      ph.lastFrame = now;

      if (!ph.dragging) {
        // 统一阻尼弹簧：轨道、滑钮与数值同相回弹至目标档位
        const stiffness = 360;
        const damping = 25;
        const accel = (ph.target - ph.pos) * stiffness - ph.vel * damping;
        ph.vel += accel * dt;
        ph.pos += ph.vel * dt;
        ph.pos = Math.min(maxIdx + 0.14, Math.max(-0.14, ph.pos));
        // 速度耦合液态拉伸形变
        const targetStretch = Math.max(-0.16, Math.min(0.16, ph.vel * 0.016));
        ph.stretch += (targetStretch - ph.stretch) * Math.min(1, dt * 18);
        ph.tilt += (targetStretch * 1.4 - ph.tilt) * Math.min(1, dt * 16);
      } else {
        // 拖动静止瞬间平滑回正拉伸
        ph.stretch *= Math.pow(0.001, dt);
        ph.tilt *= Math.pow(0.001, dt);
      }

      // 按压膨起系数平滑过渡
      ph.press += (ph.targetPress - ph.press) * Math.min(1, dt * 22);
      paint();

      const settled =
        !ph.dragging &&
        Math.abs(ph.target - ph.pos) < 0.0008 &&
        Math.abs(ph.vel) < 0.002 &&
        Math.abs(ph.stretch) < 0.001 &&
        Math.abs(ph.targetPress - ph.press) < 0.002;

      if (settled) {
        ph.pos = ph.target;
        ph.vel = 0;
        ph.stretch = 0;
        ph.tilt = 0;
        ph.press = ph.targetPress;
        paint();
        ph.raf = 0;
      } else {
        ph.raf = requestAnimationFrame(step);
      }
    };
    ph.raf = requestAnimationFrame(step);
  };

  // 键盘操作和外部设置也使用同一条轨道。
  useEffect(() => {
    const ph = physRef.current;
    ph.target = activeIdx;
    if (!ph.dragging) {
      if (Math.abs(ph.pos - activeIdx) < 0.0008) {
        ph.pos = activeIdx;
        paint();
      } else {
        ensureSpring();
      }
    }
  }, [activeIdx]);

  useEffect(() => {
    const ph = physRef.current;
    if (!disabled || ph.pointerId === null) return;
    ph.pointerId = null;
    ph.dragging = false;
    ph.targetPress = 0;
    ph.target = activeIdx;
    setDragging(false);
    ensureSpring();
  }, [disabled, activeIdx]);

  // 编解码器文字变化时同步刷新读数
  useEffect(() => {
    paint();
  }, [codecLabel]);

  useEffect(() => () => stopRaf(), []);

  const rawPosFromClientX = (clientX: number) => {
    const el = barRef.current;
    if (!el) return activeIdx;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return activeIdx;
    const innerWidth = Math.max(1, rect.width - 6);
    const slotW = innerWidth / count;
    const startX = rect.left + 3 + slotW / 2;
    const span = Math.max(1, innerWidth - slotW);
    return Math.min(maxIdx, Math.max(0, ((clientX - startX) / span) * maxIdx));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0 || physRef.current.pointerId !== null) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const ph = physRef.current;
    const nextPos = rawPosFromClientX(e.clientX);
    const snapped = Math.min(maxIdx, Math.max(0, Math.round(nextPos)));
    const nearThumb = Math.abs(nextPos - ph.pos) < 0.68;
    ph.pointerId = e.pointerId;
    ph.downClientX = e.clientX;
    ph.targetPress = 1;
    ph.target = snapped;
    ph.lastX = nextPos;
    ph.lastTime = performance.now();
    if (nearThumb) {
      // 按在滑钮附近：立刻进入零延迟跟手模式
      ph.dragging = true;
      ph.pos = nextPos;
      ph.vel = 0;
    } else {
      // 点击时先吸附，继续拖动超过 3px 后跟随指针。
      ph.dragging = false;
    }
    setDragging(true);
    paint();
    ensureSpring();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ph = physRef.current;
    if (ph.pointerId !== e.pointerId || disabled) return;
    if (!ph.dragging) {
      if (Math.abs(e.clientX - ph.downClientX) < 3) return;
      ph.dragging = true;
      ph.lastX = rawPosFromClientX(e.clientX);
      ph.lastTime = performance.now();
    }
    const now = performance.now();
    const nextPos = rawPosFromClientX(e.clientX);
    const dt = Math.max(0.004, (now - ph.lastTime) / 1000);
    const instVel = (nextPos - ph.lastX) / dt;
    ph.lastX = nextPos;
    ph.lastTime = now;
    ph.pos = nextPos; // 零延迟跟手
    ph.vel = Math.max(-22, Math.min(22, instVel));
    const targetStretch = Math.max(-0.18, Math.min(0.18, ph.vel * 0.015));
    ph.stretch = ph.stretch * 0.45 + targetStretch * 0.55;
    ph.tilt = ph.tilt * 0.45 + targetStretch * 1.4 * 0.55;
    const snapped = Math.min(maxIdx, Math.max(0, Math.round(nextPos)));
    ph.target = snapped;
    paint();
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const ph = physRef.current;
    if (ph.pointerId !== e.pointerId) return;
    ph.pointerId = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const cancelled = e.type !== "pointerup" || disabled;
    const wasDragging = ph.dragging;
    ph.dragging = false;
    ph.targetPress = 0;
    const snapped = cancelled ? activeIdx : Math.round(rawPosFromClientX(e.clientX));
    ph.target = snapped;
    if (cancelled) {
      ph.vel = 0;
    } else if (wasDragging) {
      ph.vel = Math.max(-10, Math.min(10, ph.vel * 0.35));
    }
    setDragging(false);
    ensureSpring();
    const nextId = PRESETS[snapped]?.id;
    if (!cancelled && nextId && nextId !== preset) onChange(nextId);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled || physRef.current.pointerId !== null) return;
    let next = activeIdx;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = Math.max(0, activeIdx - 1);
    else if (e.key === "ArrowRight" || e.key === "ArrowUp") next = Math.min(maxIdx, activeIdx + 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = maxIdx;
    else return;
    e.preventDefault();
    const nextId = PRESETS[next]?.id;
    if (nextId && nextId !== preset) onChange(nextId);
  };

  const displayPreset = PRESETS[visualIdx]?.id ?? preset;
  const accent = PRESET_ACCENT[displayPreset];
  const shortMap = getLang() === "zh" ? PRESET_SHORT_ZH : PRESET_SHORT_EN;

  return (
    <div
      className={`nt-field uu-liq-root ${dragging ? "dragging" : ""} ${disabled ? "disabled" : ""}`}
      ref={rootRef}
      style={
        {
          "--liq-pos": String(physRef.current.pos),
          "--liq-press": "0",
          "--liq-stretch": "0",
          "--liq-tilt": "0",
          "--q-accent": accent,
        } as React.CSSProperties
      }
    >
      <div className="nt-label">
        <span className="uu-qslider-title">
          <span>{t("connect.quality")}</span>
          <span className="uu-qslider-tier-badge">{presetName(displayPreset)}</span>
        </span>
        <span className="uu-quality-spec-pill uu-liq-spec-pill" ref={specRef}>
          {formatInterpolatedSpec(activeIdx, codecLabel)}
        </span>
      </div>

      <div
        ref={barRef}
        className="uu-liq-bar"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={t("connect.quality")}
        aria-valuemin={0}
        aria-valuemax={maxIdx}
        aria-valuenow={activeIdx}
        aria-valuetext={`${presetName(preset)} (${presetDesc(preset)})`}
        aria-disabled={disabled}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
        onKeyDown={handleKeyDown}
      >
        <div className="uu-liq-fill" aria-hidden="true" />

        {/* 液态玻璃水滴底座（居中在当前槽位，按压膨起 + 拖动速度拉伸） */}
        <div className="uu-liq-droplet" aria-hidden="true" />

        {/* 单行 7 档刻度标签 */}
        <div className="uu-liq-labels">
          {PRESETS.map((p, idx) => (
            <span
              key={p.id}
              className={`uu-liq-label ${idx === visualIdx ? "active" : ""}`}
              title={presetDesc(p.id)}
            >
              {shortMap[p.id]}
            </span>
          ))}
        </div>

        {/* 液态玻璃前表面折射高光环（叠加于标签之上，保证文字清晰同时呈现通透玻璃反射） */}
        <div className="uu-liq-lens-rim" aria-hidden="true" />
      </div>
    </div>
  );
}

/** 规范化局域网 / Tailscale 直连地址（兼容已带端口的 `ip:port`、裸 IP、IPv6 及自愈重复端口） */
export function formatDirectEndpoint(rawAddr: string, defaultPort = 4434): string {
  let s = rawAddr.trim();
  if (!s) return "";
  if (s.startsWith("[") && s.includes("]:")) {
    const closeIdx = s.indexOf("]:");
    const inside = s.slice(1, closeIdx);
    if (inside.split(":").length - 1 === 1) {
      s = inside;
    } else {
      return s;
    }
  }
  while (true) {
    const lastColon = s.lastIndexOf(":");
    if (lastColon <= 0) break;
    const lastPort = Number(s.slice(lastColon + 1));
    if (!Number.isInteger(lastPort) || lastPort < 1 || lastPort > 65535) break;
    const head = s.slice(0, lastColon);
    const prevColon = head.lastIndexOf(":");
    if (prevColon > 0 && !head.startsWith("[") && !head.slice(0, prevColon).includes(":")) {
      const firstPort = Number(head.slice(prevColon + 1));
      if (Number.isInteger(firstPort) && firstPort >= 1 && firstPort <= 65535) {
        s = head;
        continue;
      }
    }
    break;
  }
  if (s.startsWith("[")) {
    return s.includes("]:") ? s : `${s}:${defaultPort}`;
  }
  const colons = s.split(":").length - 1;
  if (colons === 0) return `${s}:${defaultPort}`;
  if (colons === 1) return s;
  return `[${s}]:${defaultPort}`;
}

export function ConnectView({ scanRequest }: { scanRequest: number }) {
  const t = useT();
  const app = useStore((s) => s.app);
  const tray = useStore((s) => s.tray);
  const draft = useStore((s) => s.draft);
  const server = useStore((s) => s.server);
  const serverProblem = useStore((s) => s.serverProblem);
  const decoders = useStore((s) => s.decoders);
  const devices = useStore((s) => s.devices);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importNotice, setImportNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const connectMode = draft?.mode ?? (store.get().skipRelayOnboarding ? "direct" : "relay");
  const directAddr = draft?.directAddr ?? "";
  const setDirectAddr = (value: string) => store.patchDraft({ directAddr: value, directHostKey: undefined, pairing: "", error: null });
  const setConnectMode = (mode: Draft["mode"]) => {
    if (mode === connectMode) return;
    store.patchDraft({ mode, pairing: "", error: null });
    setImportNotice(null);
  };
  const [scanningLan, setScanningLan] = useState(false);
  const [lanHosts, setLanHosts] = useState<DiscoveredHost[]>([]);
  const [lanScanned, setLanScanned] = useState(false);

  const openHostQr = async () => {
    setImportNotice(null);
    const ok = await openHostQrModal();
    if (!ok) {
      setImportNotice({ ok: false, text: t("hostCard.qrUnavailable") });
    }
  };

  useEffect(() => {
    if (!draft) store.newTab();
  }, [draft]);

  const busy = draft?.busy ?? false;
  const error = draft?.error ?? null;

  useEffect(() => {
    if (IOS || busy || draft?.error) return;
    const digits = store.get().draft?.digits ?? [];
    const i = digits.findIndex((d) => !d);
    inputs.current[i < 0 ? 5 : i]?.focus();
  }, []);
  useEffect(() => {
    if (!busy && error && !PAIRING_PROBLEMS.has(error.kind)) inputs.current[5]?.focus();
  }, [busy, error]);

  useEffect(() => {
    if (scanRequest === 0 || busy) return;
    setConnectMode("direct");
    void scanLan();
  }, [scanRequest]);

  if (!draft) return null;
  const { digits, preset, pairing, viewOnly } = draft;
  const codec = bestCodec(decoders);
  const code = digits.join("");
  const ready = isSixDigitCode(code);
  const directReady = directAddr.trim().length > 0;
  const online = server.state === "connected";
  const known = ready ? devices.find((d) => d.code === code) : undefined;

  const pairingProblem = error && PAIRING_PROBLEMS.has(error.kind);
  const showPairing = pairingProblem || pairing.length > 0;
  const pairingReady = /^\d{6}$/.test(pairing);
  const serverRequired = connectMode === "relay" && !canConnectOffline(known);
  const canStart = !busy && (connectMode === "direct" ? directReady : ready)
    && (!serverRequired || online) && (!showPairing || pairingReady);

  const setFrom = (start: number, text: string) => {
    const only = text.replace(/\D/g, "");
    if (!only) return;
    const next = [...digits];
    let i = start;
    let used = 0;
    for (const ch of only) {
      if (i > 5) break;
      next[i++] = ch;
      used++;
    }
    const rest = only.slice(used);
    const patch: Partial<Draft> = { digits: next, pairing: "", error: null };
    if (start === 0 && rest.length === 6) patch.pairing = rest;
    store.patchDraft(patch);
    inputs.current[Math.min(i, 5)]?.focus();
  };

  const pasteCode = async () => {
    try {
      const text = await api.localClipboardText();
      if (text.trim()) setFrom(0, text.trim());
    } catch {
      // ignore
    }
  };

  const scanLan = async () => {
    if (scanningLan) return;
    setScanningLan(true);
    setLanHosts([]);
    setImportNotice(null);
    setLanScanned(false);
    try {
      const hints = (await api.peerDirectHints?.().catch(() => [])) ?? [];
      const hosts = await api.discoverLan(900, hints);
      setLanHosts(hosts);
      setLanScanned(true);
    } catch (ex) {
      setImportNotice({ ok: false, text: problemText(toProblem(ex)) });
    } finally {
      setScanningLan(false);
    }
  };

  const connectDirectHost = (targetAddr: string, hostKey?: string) => {
    const addr = formatDirectEndpoint(targetAddr);
    if (!addr || busy) return;
    const sameTarget = addr === formatDirectEndpoint(directAddr)
      && (!hostKey || !draft.directHostKey || hostKey === draft.directHostKey);
    void openSession(addr, presetSettings(preset, codec), {
      pairing: sameTarget && pairingReady ? pairing : null,
      viewOnly,
      hostKey: hostKey ?? (sameTarget ? draft.directHostKey : undefined),
    });
  };

  const connect = () => {
    if (!canStart) return;
    if (connectMode === "direct") {
      connectDirectHost(directAddr);
      return;
    }
    void openSession(code, presetSettings(preset, codec), { pairing: pairingReady ? pairing : null, viewOnly });
  };

  const pasteImportText = async () => {
    setImportNotice(null);
    try {
      const text = await api.localClipboardText();
      if (text.trim()) setImportText(text.trim());
    } catch (ex) {
      setImportNotice({ ok: false, text: problemText(toProblem(ex)) });
    }
  };

  const applyImport = async () => {
    const trimmed = importText.trim();
    if (!trimmed) return;
    setImportNotice(null);
    try {
      if (/^airhand-cfg:\/\//i.test(trimmed) && api.shareConfig) {
        if (app?.addressesLocked) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        const res = await api.shareConfig.importText(trimmed);
        store.setApp(res.app);
        setImportText("");
        setImportNotice({
          ok: true,
          text: t(res.scandropUpdated ? "shareCfg.importedDrop" : "qr.importShareCfgOk", {
            servers: res.serversImported,
          }),
        });
        return;
      }

      const parsed = parseAnyInvite(trimmed);
      if (!parsed) {
        setImportNotice({ ok: false, text: t("qr.importInvalid") });
        return;
      }
      if (parsed.kind === "server") {
        if (!api.saveServers || !app || app.addressesLocked) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        const list = app.servers ?? (app.server ? [{ name: app.server, addr: app.server, fp: app.serverFp ?? "" }] : []);
        const entry = { name: parsed.name || parsed.addr, addr: parsed.addr, fp: parsed.fp ?? "" };
        const lower = entry.addr.toLowerCase();
        const next = [...list.filter((s) => s.addr.toLowerCase() !== lower), entry];
        const updated = await api.saveServers(next, entry.addr);
        store.setApp(updated);
        setImportText("");
        setImportNotice({ ok: true, text: t("qr.importServerOk") });
        return;
      }
      if (parsed.kind === "webdav") {
        if (!api.webdav || app?.addressesLocked || app?.authRequired) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        const existing = await api.webdav.loadConfig();
        await api.webdav.saveConfig({
          ...existing,
          url: parsed.url,
          username: parsed.username ?? existing.username,
          password: parsed.password ?? existing.password,
          remoteFile: parsed.remoteFile ?? existing.remoteFile,
        });
        setImportText("");
        setImportNotice({ ok: true, text: t("qr.importWebDavOk") });
        return;
      }
      if (parsed.kind === "scandropServer") {
        if (!api.scandrop || app?.addressesLocked) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        await api.scandrop.saveUrl(parsed.url);
        setImportText("");
        setImportNotice({ ok: true, text: t("qr.importScanDropOk") });
        return;
      }
      if (parsed.kind === "scandropRoom") {
        if (!api.scandrop?.joinRoom) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        const m = parsed.url.match(/#(?:.*&)?k=([A-Za-z0-9_-]+)/);
        if (!m?.[1]) {
          setImportNotice({ ok: false, text: t("qr.importInvalid") });
          return;
        }
        await api.scandrop.joinRoom(parsed.roomId, m[1], parsed.accountRoom);
        setImportText("");
        setImportNotice({ ok: true, text: t("qr.importScanDropRoomOk", { room: parsed.roomId }) });
        return;
      }
      if (parsed.kind === "device") {
        let switchedServer = false;
        if (
          !app?.addressesLocked &&
          parsed.server &&
          api.saveServers &&
          app &&
          parsed.server.toLowerCase() !== (app.activeServer || app.server).toLowerCase()
        ) {
          const list = app.servers ?? (app.server ? [{ name: app.server, addr: app.server, fp: app.serverFp ?? "" }] : []);
          const entry = { name: parsed.server, addr: parsed.server, fp: parsed.fp ?? "" };
          const lower = entry.addr.toLowerCase();
          const next = [...list.filter((s) => s.addr.toLowerCase() !== lower), entry];
          const updated = await api.saveServers(next, entry.addr);
          store.setApp(updated);
          switchedServer = true;
        }
        if (parsed.sdRoom && parsed.sdKey && api.scandrop?.joinRoom) {
          void api.scandrop.joinRoom(parsed.sdRoom, parsed.sdKey).catch(() => {});
        }
        store.patchDraft({
          mode: "relay",
          digits: parsed.code.split(""),
          pairing: parsed.pairing ?? "",
          error: null,
        });
        setImportText("");
        if (switchedServer) {
          setImportNotice({ ok: true, text: t("qr.importDeviceSwitched") });
        } else {
          setImportOpen(false);
          if (online) {
            void openSession(parsed.code, presetSettings(preset, codec), { pairing: parsed.pairing ?? null, viewOnly });
          }
        }
        return;
      }
      setImportNotice({ ok: false, text: t("qr.importInvalid") });
    } catch (ex) {
      setImportNotice({ ok: false, text: problemText(toProblem(ex)) });
    }
  };

  const showHostPanel = api.kind === "desktop" && !!tray && (tray.showsHost || tray.serviceMode);

  return (
    <div className={`uu-workbench ${showHostPanel || IOS ? "two-col" : "single-col"}`}>

      <section className="st-card uu-panel uu-connect-panel">
        <div className="uu-panel-head">
          <div className="uu-panel-title-wrap">
            <span className="uu-panel-badge accent">
              <IconBolt size={15} />
            </span>
            <div>
              <h2 className="uu-panel-title">{t("connect.title")}</h2>
              <p className="uu-panel-sub">
                {connectMode === "ssh"
                  ? t("connect.sshShortHint")
                  : t(connectMode === "direct" ? "connect.directShortHint" : "connect.shortHint")}
              </p>
            </div>
          </div>
          {!app?.addressesLocked && !app?.authRequired && (
            <button
              type="button"
              className={`chip-btn ${importOpen ? "accent" : ""}`}
              onClick={() => {
                setImportOpen((v) => !v);
                setImportNotice(null);
              }}
            >
              <IconQr size={13} />
              <span>{t("qr.importShort")}</span>
            </button>
          )}
        </div>

        <div className="uu-panel-body">
          <div className="segmented connect-modes">
            <button
              type="button"
              className={connectMode === "relay" ? "active" : ""}
              aria-pressed={connectMode === "relay"}
              disabled={busy}
              onClick={() => setConnectMode("relay")}
            >
              <IconBolt size={14} />
              <span>{t("connect.modeCode")}</span>
            </button>
            <button
              type="button"
              className={connectMode === "direct" ? "active" : ""}
              aria-pressed={connectMode === "direct"}
              disabled={busy}
              onClick={() => setConnectMode("direct")}
            >
              <IconServer size={14} />
              <span>{t("connect.modeLan")}</span>
            </button>
            {api.kind !== "web" && (
              <button
                type="button"
                className={connectMode === "ssh" ? "active" : ""}
                aria-pressed={connectMode === "ssh"}
                disabled={busy}
                onClick={() => setConnectMode("ssh")}
              >
                <IconTerminal size={14} />
                <span>{t("connect.modeSsh")}</span>
              </button>
            )}
          </div>

          {connectMode === "ssh" ? (
            <SshQuickConnectPanel />
          ) : connectMode === "relay" ? (
            <div className="nt-field">
              <div className="nt-label">
                <span>
                  {t("connect.code")}
                  {known && <span className="nt-known">{t("devices.known", { name: deviceTitle(known) })}</span>}
                </span>
                <div className="uu-code-tools">
                  {code.length === 0 && !busy && (
                    <button type="button" className="text-btn uu-inline-link" onClick={() => void pasteCode()}>
                      <IconClipboard size={12} />
                      <span>{t("qr.paste")}</span>
                    </button>
                  )}
                  {code.length > 0 && !busy && (
                    <button type="button" className="text-btn" onClick={() => (resetDraft(), inputs.current[0]?.focus())}>
                      {t("connect.clear")}
                    </button>
                  )}
                </div>
              </div>
              <div
                className={`code-inputs ${error ? "invalid" : ""}`}
                onPaste={(e) => (e.preventDefault(), setFrom(0, e.clipboardData.getData("text")))}
              >
                {digits.map((d, i) => (
                  <input
                    key={i}
                    ref={(el) => {
                      inputs.current[i] = el;
                    }}
                    className={`code-box ${d ? "filled" : ""} ${i === 3 ? "gap" : ""}`}
                    value={d}
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={1}
                    disabled={busy}
                    aria-label={`${t("connect.code")} ${i + 1}`}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (!v) {
                        const next = [...digits];
                        next[i] = "";
                        store.patchDraft({ digits: next, pairing: "", error: null });
                        return;
                      }
                      if (v.length > 1) return setFrom(i, v);
                      if (/^\d$/.test(v)) setFrom(i, v);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Backspace") {
                        e.preventDefault();
                        const next = [...digits];
                        if (next[i]) next[i] = "";
                        else if (i > 0) {
                          next[i - 1] = "";
                          inputs.current[i - 1]?.focus();
                        }
                        store.patchDraft({ digits: next, pairing: "", error: null });
                      } else if (e.key === "Delete") {
                        e.preventDefault();
                        const next = [...digits];
                        next[i] = "";
                        store.patchDraft({ digits: next, pairing: "", error: null });
                      } else if (e.key === "ArrowLeft" && i > 0) inputs.current[i - 1]?.focus();
                      else if (e.key === "ArrowRight" && i < 5) inputs.current[i + 1]?.focus();
                      else if (e.key === "Home") inputs.current[0]?.focus();
                      else if (e.key === "End") inputs.current[5]?.focus();
                      else if (e.key === "Enter") connect();
                    }}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="nt-field">
              <div className="nt-label">
                <span>{t("connect.directAddr")}</span>
                <button
                  type="button"
                  className="chip-btn"
                  disabled={scanningLan || busy}
                  onClick={() => void scanLan()}
                >
                  <IconSearch size={12} />
                  <span>{t(scanningLan ? "connect.scanningLan" : "connect.scanLan")}</span>
                </button>
              </div>
              <input
                className={`uu-direct-input ${error ? "invalid" : ""}`}
                value={directAddr}
                autoComplete="off"
                placeholder={t("connect.directPlaceholder")}
                disabled={busy}
                aria-label={t("connect.directAddr")}
                onChange={(e) => setDirectAddr(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") connect();
                }}
              />
              {lanHosts.length > 0 && (
                <div className="uu-scan-list">
                  {lanHosts.map((h) => {
                    const primary = h.addrs[0];
                    const target = primary ? formatDirectEndpoint(primary, h.directPort) : "";
                    const hostOnly = (primary || "").replace(/^\[/, "").split("]")[0].split(":")[0];
                    const octets = hostOnly.split(".");
                    const looksTailscale =
                      (octets.length === 4 && Number(octets[0]) === 100 && Number(octets[1]) >= 64 && Number(octets[1]) <= 127) ||
                      (primary || "").toLowerCase().includes("fd7a:115c:a1e0:");
                    const effectiveKind = looksTailscale ? "tailscale" : h.pathKind;
                    const kindLabel =
                      effectiveKind === "tailscale"
                        ? t("session.pathTailscale")
                        : effectiveKind === "lan"
                          ? t("session.pathLan")
                          : t("session.pathP2p");
                    return (
                      <button
                        key={h.hostKey}
                        type="button"
                        className="uu-scan-host"
                        disabled={busy || !target}
                        onClick={() => {
                          if (!target) return;
                          connectDirectHost(target, h.hostKey);
                        }}
                      >
                        <span className="uu-scan-host-main">
                          <span className="uu-scan-host-name">{h.hostName}</span>
                          <code className="uu-scan-host-addr">{target}</code>
                        </span>
                        <span className={`uu-addr-tag ${effectiveKind}`}>{kindLabel}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {lanScanned && lanHosts.length === 0 && (
                <div className="muted small" style={{ marginTop: 6 }}>
                  {t("connect.noLanHosts")}
                </div>
              )}
            </div>
          )}

          {connectMode !== "ssh" && showPairing && (
            <div className="nt-field">
              <div className="nt-label">
                <span>{t("connect.pairing")}</span>
              </div>
              <input
                className={`pairing-input ${pairingProblem && !pairingReady ? "invalid" : ""}`}
                value={pairing}
                inputMode="numeric"
                autoComplete="off"
                maxLength={7}
                placeholder="000 000"
                disabled={busy}
                aria-label={t("connect.pairing")}
                autoFocus={!!pairingProblem}
                onChange={(e) => store.patchDraft({ pairing: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") connect();
                }}
              />
              <div className="preset-desc muted small">{t("connect.pairingHint")}</div>
            </div>
          )}

          {connectMode !== "ssh" && (
            <QualityPicker
              preset={preset}
              codec={codec}
              disabled={busy}
              onChange={(id) => store.patchDraft({ preset: id })}
            />
          )}

          {connectMode !== "ssh" && error && (
            <div className="error-box left" role="alert">
              <IconWarn size={15} />
              <span>{problemText(error)}</span>
            </div>
          )}
          {serverRequired && !online && serverProblem && (
            <div className="error-box soft" role="status">
              <span className={`dot ${server.state === "connecting" ? "connecting" : "closed"}`} />
              <span>
                {problemText(serverProblem)}
                <span className="muted small block">
                  {t(server.state === "connecting" ? "server.retrying" : "server.retryLater")}
                </span>
              </span>
            </div>
          )}

          {!app?.addressesLocked && !app?.authRequired && importOpen && (
            <div className="nt-import-bar">
              <div className="nt-import-row">
                <input
                  className="sp-input mono"
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder={app?.addressesLocked ? t("qr.importPlaceholderPrivate") : t("qr.importPlaceholderAll")}
                  spellCheck={false}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void applyImport();
                  }}
                />
                <button type="button" className="chip-btn" onClick={() => void pasteImportText()}>
                  {t("qr.paste")}
                </button>
                <button
                  type="button"
                  className="chip-btn accent"
                  disabled={!importText.trim()}
                  onClick={() => void applyImport()}
                >
                  {t("qr.importApply")}
                </button>
              </div>
              {importNotice && (
                <div className={`wd-status ${importNotice.ok ? "ok" : "err"}`}>{importNotice.text}</div>
              )}
            </div>
          )}
          {!importOpen && importNotice && (
            <div className={`wd-status ${importNotice.ok ? "ok" : "err"}`}>{importNotice.text}</div>
          )}
        </div>

        {connectMode !== "ssh" && (
          <div className="uu-panel-foot connect-actions">
            {busy ? (
              <>
                <span role="status" className="connect-pending"><span className="spinner" />{t("connect.busy")}</span>
                <button type="button" className="btn" onClick={cancelConnection}>{t("confirm.cancel")}</button>
              </>
            ) : (
              <>
                <label className="watch-option">
                  <input type="checkbox" checked={viewOnly} className="switch switch-sm"
                    onChange={(event) => store.patchDraft({ viewOnly: event.target.checked })} />
                  {t("viewOnly.enter")}
                </label>
                <button type="button" className="primary-btn uu-connect-btn" disabled={!canStart} onClick={connect}>
                  {viewOnly ? <IconEye size={17} /> : <IconArrowRight size={17} />}
                  <span>{serverRequired && !online ? t("connect.waitServer")
                    : viewOnly ? t("connect.watch") : t(connectMode === "direct" ? "connect.directGo" : "connect.go")}</span>
                </button>
              </>
            )}
          </div>
        )}
      </section>
      {showHostPanel && <ThisPcPanel onShowQr={() => void openHostQr()} />}
      {IOS && <IosScreenShare />}
      <RecentDevices />
    </div>
  );
}

function RecentDevices() {
  const t = useT();
  const devices = useStore((s) => s.devices);
  const self = useStore((s) => s.tray?.hostCode);
  const sessions = useStore((s) => s.sessions);
  const draft = useStore((s) => s.draft);
  const online = useStore((s) => s.server.state === "connected");
  const decoders = useStore((s) => s.decoders);
  const recent = devices.filter((d) => d.code !== String(self));
  if (!recent.length) return null;
  return (
    <section className="recent-section">
      <div className="recent-heading">
        <h2><IconHistory size={16} />{t("nav.recentDevices")}</h2>
        <button className="text-btn" type="button" onClick={() => store.setNavPage("devices")}>
          {t("nav.viewAllDevices", { count: recent.length })}<IconArrowRight size={13} />
        </button>
      </div>
      <div className="recent-list">
        {recent.slice(0, 3).map((d) => {
          const session = sessions.find((s) => s.code === d.code || (d.hostKey && d.hostKey === s.hostKey));
          const settings = d.quality ?? presetSettings(draft?.preset ?? "balanced", bestCodec(decoders));
          const disabled = draft?.busy || (!session && !online && !canConnectOffline(d));
          return (
            <button key={d.code} type="button" className="recent-device" disabled={disabled}
              title={[deviceTitle(d), d.os, fmtCode(d.code)].filter(Boolean).join(" · ")}
              onClick={() => void openSession(d.code, settings, { viewOnly: draft?.viewOnly })}>
              <span className="recent-icon" data-os={osKey(d.os)}><IconMonitor size={19} /></span>
              <span className="recent-meta">
                <strong className="ellipsis">{deviceTitle(d)}</strong>
                <span className="ellipsis">{session ? sessionStateText(session)
                  : [d.os || fmtCode(d.code), relativeTime(d.lastUsed, Date.now(), getLang())].filter(Boolean).join(" · ")}</span>
              </span>
              {draft?.viewOnly ? <IconEye size={15} /> : <IconArrowRight size={15} />}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function classifyDirectAddrTag(addr: string): { kind: "lan" | "tailscale" | "v6"; label: string } {
  const lower = addr.toLowerCase();
  if (lower.includes("fd7a:115c:a1e0:")) return { kind: "tailscale", label: "Tailscale v6" };
  if (addr.startsWith("[")) return { kind: "v6", label: "IPv6" };
  const host = addr.split(":")[0];
  const parts = host.split(".");
  if (parts.length === 4) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (a === 100 && b >= 64 && b <= 127) return { kind: "tailscale", label: "Tailscale" };
  }
  return { kind: "lan", label: "LAN" };
}

/** 左面板：允许控制本机（设置中心同款卡片行结构，与右侧远程连接卡片等高铺满） */
function ThisPcPanel({ onShowQr }: { onShowQr: () => void }) {
  const t = useT();
  const app = useStore((s) => s.app);
  const account = useStore((s) => s.account);
  const tray = useStore((s) => s.tray);
  const [revealPairing, setRevealPairing] = useState(false);
  const lockSwitchId = useId();
  const autoSwitchId = useId();
  const sleepSwitchId = useId();

  if (!tray) return null;

  const hostState =
    tray.serviceMode && !tray.serviceRunning
      ? "offline"
      : tray.hostServer.state === "connected"
        ? "connected"
        : tray.hostServer.state === "connecting"
          ? "connecting"
          : "offline";

  const statusText =
    tray.serviceMode && !tray.serviceRunning
      ? t("hostCard.serviceStopped")
      : tray.serviceMode && tray.serviceElsewhere
        ? t("hostCard.serviceElsewhere")
        : hostState === "connected"
          ? t("hostCard.online")
          : hostState === "connecting"
            ? t("hostCard.connecting")
            : t("hostCard.offline");

  const controlledName = tray.controllerNames?.[0]?.trim() || `${tray.controllerCount}`;

  return (
    <section className="st-card uu-panel uu-host-panel">
      <div className="uu-panel-head">
        <div className="uu-panel-title-wrap">
          <span className="uu-panel-badge">
            <IconMonitor size={15} />
          </span>
          <div>
            <h2 className="uu-panel-title">{t("hostCard.allowTitle")}</h2>
            <p className="uu-panel-sub">{app?.hostname || t("common.thisComputer")}</p>
          </div>
        </div>
        <div className={`nt-status-pill ${hostState}`}>
          <span className={`dot ${hostState === "connected" ? "live" : hostState === "connecting" ? "connecting" : "closed"}`} />
          <span>{statusText}</span>
        </div>
      </div>

      {tray.serviceMode && !tray.serviceRunning ? (
        <div className="uu-panel-body uu-service-stopped">
          <p className="muted small">{t("hostCard.serviceStopped")}</p>
          <button type="button" className="btn btn-primary" onClick={() => void api.tray?.action("start_service")}>
            {t("tray.startService")}
          </button>
        </div>
      ) : (
        <div className="uu-panel-body">
          <div className="uu-code-block">
            <span className="uu-code-label">{t("hostCard.code")}</span>
            <div className="uu-code-main-row">
              <code className="uu-big-code">{tray.hostCode !== null ? formatCode6(tray.hostCode) : "— — —"}</code>
              {tray.hostCode !== null && (
                <div className="uu-code-actions">
                  <button type="button" className="chip-btn accent" onClick={onShowQr} title={t("qr.hostTitle")}>
                    <IconQr size={13} />
                    <span>{t("qr.shareHostBtn")}</span>
                  </button>
                  <CopyButton text={String(tray.hostCode).padStart(6, "0")} />
                </div>
              )}
            </div>
          </div>

          {((tray.directAddrs?.length ?? 0) > 0 || (app?.directAddrs?.length ?? 0) > 0) && (
            <details className="uu-direct-box">
              <summary><IconServer size={15} />{t("hostCard.directAddrs")}<IconChevron size={14} /></summary>
              <div className="uu-addr-list">
                {(tray.directAddrs && tray.directAddrs.length > 0 ? tray.directAddrs : (app?.directAddrs ?? [])).map((addr) => {
                  const tag = classifyDirectAddrTag(addr);
                  return (
                    <div key={addr} className="uu-addr-pill">
                      <span className={`uu-addr-tag ${tag.kind}`}>{tag.label}</span>
                      <code className="uu-addr-text">{addr}</code>
                      <CopyButton text={addr} compact />
                    </div>
                  );
                })}
              </div>
            </details>
          )}

          {tray.showsHost && (
            <div className="uu-pairing-box">
              <div className="uu-pairing-meta">
                <span className="uu-code-label">
                  {t("hostCard.pairing")}
                  {tray.paired > 0 && <span className="nt-host-paired-count"> · {t("tray.pairedReady", { count: tray.paired })}</span>}
                </span>
                {tray.pairingLocked ? (
                  <span className="badge err">{t("tray.pairingLocked")}</span>
                ) : tray.pairing ? (
                  <code className="uu-sub-code">
                    {tray.paired === 0 || revealPairing ? formatCode6(tray.pairing) : "••• •••"}
                  </code>
                ) : (
                  <span className="muted small">—</span>
                )}
              </div>
              <div className="uu-pairing-actions">
                {tray.pairingLocked ? (
                  <button type="button" className="chip-btn accent" onClick={() => void api.tray?.action("new_pairing")}>
                    {t("tray.newPairing")}
                  </button>
                ) : (
                  tray.pairing && (
                    <>
                      {tray.paired > 0 && (
                        <button
                          type="button"
                          className="icon-btn"
                          title={t(revealPairing ? "hostCard.hidePairing" : "hostCard.showPairing")}
                          onClick={() => setRevealPairing((v) => !v)}
                        >
                          <IconEye size={14} />
                        </button>
                      )}
                      <CopyButton text={tray.pairing} compact />
                      <button
                        type="button"
                        className="icon-btn"
                        title={t("tray.newPairing")}
                        onClick={() => void api.tray?.action("new_pairing")}
                      >
                        <IconRefresh size={13} />
                      </button>
                    </>
                  )
                )}
              </div>
            </div>
          )}

          {/* 设置中心式内联安全开关行，充分利用卡片中部空间 */}
          <div className="uu-inline-rows">
            {tray.lockOnEnd !== null && (
              <div className="uu-inline-row">
                <label className="st-row-main" htmlFor={lockSwitchId}>
                  <span className="st-row-title">{t("tray.lockOnEnd")}</span>
                </label>
                <input
                  id={lockSwitchId}
                  type="checkbox"
                  className="switch switch-sm"
                  checked={tray.lockOnEnd}
                  onChange={() => void toggleHostPreference("lock_on_end")}
                />
              </div>
            )}
            {tray.preventSleep !== null && (
              <div className="uu-inline-row">
                <label className="st-row-main" htmlFor={sleepSwitchId}>
                  <span className="st-row-title">{t("tray.preventSleep")}</span>
                </label>
                <input
                  id={sleepSwitchId}
                  type="checkbox"
                  className="switch switch-sm"
                  checked={tray.preventSleep}
                  onChange={() => void toggleHostPreference("prevent_sleep")}
                />
              </div>
            )}
            {tray.autostart !== null && (
              <div className="uu-inline-row">
                <label className="st-row-main" htmlFor={autoSwitchId}>
                  <span className="st-row-title">{t("tray.autostart")}</span>
                </label>
                <input
                  id={autoSwitchId}
                  type="checkbox"
                  className="switch switch-sm"
                  checked={tray.autostart}
                  onChange={() => void api.tray?.action("autostart")}
                />
              </div>
            )}
          </div>

          {tray.controllerCount > 0 && (
            <div className="nt-host-live-bar">
              <span className="dot live" />
              <span className="nt-host-live-text">
                {t("hostCard.controlledBy", {
                  name: tray.controllerCount > 1 ? `${controlledName} +${tray.controllerCount - 1}` : controlledName,
                })}
              </span>
              {api.scandrop && (
                <button
                  type="button"
                  className="chip-btn accent"
                  onClick={() => void api.scandrop?.openWindow().catch(() => {})}
                >
                  <IconDrop size={12} />
                  <span>{t("hostCard.sendFiles")}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="uu-panel-foot uu-host-foot">
        {!app?.addressesLocked && <span className="muted small ellipsis">{app?.server}</span>}
        <div className="uu-foot-links">
          {account?.enabled && account?.loggedIn && (
            <button type="button" className="text-btn uu-inline-link" onClick={() => store.openSettings("sync")}>
              <IconMonitor size={13} />
              <span>{t("account.sessions.manageLink")}</span>
            </button>
          )}
          <button type="button" className="text-btn uu-inline-link" onClick={() => store.openSettings("host")}>
            <IconShield size={13} />
            <span>{t("hostCard.manage")}</span>
            <IconArrowRight size={12} />
          </button>
        </div>
      </div>
    </section>
  );
}

type OsFilter = "all" | "win" | "mac" | "linux" | "mobile";

/** 设备列表页：采用和设置中心完全一致的一行一行分组容器（st-card + st-row） */
export function MyDevices({
  onOpen,
  onViewOnly,
  onShare,
  disabled,
}: {
  onOpen: (d: SavedDevice) => void;
  onViewOnly: (d: SavedDevice) => void;
  onShare: (d: SavedDevice) => void;
  disabled: boolean;
}) {
  const t = useT();
  const rawDevices = useStore((s) => s.devices);
  const tray = useStore((s) => s.tray);
  const selfCode = tray?.hostCode != null ? String(tray.hostCode).padStart(6, "0") : null;
  const devices = selfCode ? rawDevices.filter((d) => d.code !== selfCode) : rawDevices;
  const saved = useStore((s) => s.devicesSaved);
  const online = useStore((s) => s.server.state === "connected");
  const sessions = useStore((s) => s.sessions);
  const [query, setQuery] = useState("");
  const [osFilter, setOsFilter] = useState<OsFilter>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [removed, setRemoved] = useState<SavedDevice | null>(null);
  const [menuCode, setMenuCode] = useState<string | null>(null);
  const [sshMenuId, setSshMenuId] = useState<string | null>(null);
  const [unlockDevice, setUnlockDevice] = useState<SavedDevice | null>(null);
  const [confirmPower, setConfirmPower] = useState<{ device: SavedDevice; action: PowerAction } | null>(null);
  const [powerNotice, setPowerNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [powerBusy, setPowerBusy] = useState(false);
  const [explorerTarget, setExplorerTarget] = useState<RemoteTarget | null>(null);
  const [terminalTarget, setTerminalTarget] = useState<{ target: RemoteTarget; cwd?: string } | null>(null);
  const [groupEditTarget, setGroupEditTarget] = useState<
    | { kind: "device"; device: SavedDevice }
    | { kind: "ssh"; host: SshHostProfile }
    | null
  >(null);
  const [groupEditInput, setGroupEditInput] = useState("");
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
  const [renameGroupInput, setRenameGroupInput] = useState("");
  const [sshEditorHost, setSshEditorHost] = useState<Partial<SshHostProfile> | null>(null);
  const [scanningTs, setScanningTs] = useState(false);
  const [tsPeers, setTsPeers] = useState<DiscoveredSshHost[]>([]);
  const [tsErr, setTsErr] = useState<string | null>(null);
  const dark = useIsDarkTheme();
  const sshHosts = useSshStore((s) => s.hosts);
  const sshTabs = useSshStore((s) => s.tabs);
  const desktopSshEnabled = api.kind !== "web";
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem("airhand.deviceGroups.collapsed.v1");
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  const toggleGroupCollapsed = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem("airhand.deviceGroups.collapsed.v1", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const existingGroups = Array.from(
    new Set([
      ...devices.map((d) => d.group?.trim() || ""),
      ...(desktopSshEnabled ? sshHosts.map((h) => h.group?.trim() || "") : []),
    ].filter(Boolean)),
  ).sort((a, b) => a.localeCompare(b, "zh-CN"));

  const scanTailscaleSsh = async () => {
    if (scanningTs) return;
    setScanningTs(true);
    setTsErr(null);
    try {
      const list = await sshStore.discoverTailscale();
      setTsPeers(list.filter((p) => p.sshOpen || p.tailscaleSsh));
      if (list.length === 0) setTsErr("未发现其他在线 Tailscale 节点");
    } catch (e) {
      setTsErr(e instanceof Error ? e.message : String(e));
      setTsPeers([]);
    } finally {
      setScanningTs(false);
    }
  };

  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), 6000);
    return () => clearTimeout(timer);
  }, [removed]);

  useEffect(() => {
    if (!powerNotice) return;
    const timer = window.setTimeout(() => setPowerNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [powerNotice]);

  const executePower = async (device: SavedDevice, action: PowerAction) => {
    setConfirmPower(null);
    setMenuCode(null);
    if (powerBusy) return;
    setPowerBusy(true);
    const name = deviceTitle(device);
    const label = t(`power.${action}` as const);
    setPowerNotice({ ok: true, text: t("power.sending", { name, action: label }) });
    try {
      await sendDevicePower(device, action);
      setPowerNotice({ ok: true, text: t("power.sent", { name, action: label }) });
    } catch (e) {
      setPowerNotice({ ok: false, text: t("power.failed", { action: label, reason: errorText(e) }) });
    } finally {
      setPowerBusy(false);
    }
  };

  const requestPower = (device: SavedDevice, action: PowerAction) => {
    setMenuCode(null);
    if (action === "lock") {
      void executePower(device, action);
    } else {
      setConfirmPower({ device, action });
    }
  };

  if (devices.length === 0 && !removed && !tsPeers.length && !tsErr && (!desktopSshEnabled || sshHosts.length === 0)) {
    return (
      <div className="st-stack">
        <div className="st-card st-empty-box">
          <div className="nt-empty-icon">
            <IconMonitor size={22} />
          </div>
          <p className="nt-empty muted small">{t(saved ? "devices.empty" : "devices.hintWeb")}</p>
          {desktopSshEnabled && (
            <div style={{ display: "flex", gap: 8, marginTop: 10, justifyContent: "center" }}>
              <button
                type="button"
                className="chip-btn"
                style={{ height: 28, padding: "0 11px" }}
                disabled={scanningTs}
                onClick={() => void scanTailscaleSsh()}
              >
                <IconRefresh size={12} />
                <span>{scanningTs ? "扫描中..." : "扫描 Tailscale"}</span>
              </button>
              <button
                type="button"
                className="chip-btn accent"
                style={{ height: 28, padding: "0 12px" }}
                onClick={() =>
                  setSshEditorHost({ name: "", host: "", port: 22, username: "root", authType: "password" })
                }
              >
                + 添加 SSH 主机
              </button>
            </div>
          )}
        </div>
        {sshEditorHost && (
          <SshHostEditorModal
            initial={sshEditorHost}
            onClose={() => setSshEditorHost(null)}
            onSave={(s, connectNow) => {
              setSshEditorHost(null);
              if (connectNow) void sshStore.openTab(s);
            }}
          />
        )}
      </div>
    );
  }

  const open = new Map(sessions.map((s) => [s.code, s]));
  const filteredDevices = devices.filter((d) => {
    if (!matchDevice(d, query)) return false;
    if (osFilter === "all") return true;
    const k = osKey(d.os);
    if (osFilter === "mobile") return k === "android" || k === "ios";
    return k === osFilter;
  });
  const includeSsh = desktopSshEnabled && (osFilter === "all" || osFilter === "linux");
  const qLower = query.trim().toLowerCase();
  const filteredSsh = includeSsh
    ? sshHosts.filter(
        (h) =>
          !qLower ||
          h.name.toLowerCase().includes(qLower) ||
          h.host.toLowerCase().includes(qLower) ||
          h.username.toLowerCase().includes(qLower) ||
          (h.group?.toLowerCase().includes(qLower) ?? false) ||
          classifyHostNetwork(h.host).includes(qLower),
      )
    : [];
  const totalCount = devices.length + (desktopSshEnabled ? sshHosts.length : 0);
  const winCount = devices.filter((d) => osKey(d.os) === "win").length;
  const macCount = devices.filter((d) => osKey(d.os) === "mac").length;
  const linuxCount =
    devices.filter((d) => osKey(d.os) === "linux").length + (desktopSshEnabled ? sshHosts.length : 0);
  const mobileCount = devices.filter((d) => {
    const k = osKey(d.os);
    return k === "android" || k === "ios";
  }).length;

  type UnifiedEntry =
    | { kind: "device"; key: string; group: string; item: SavedDevice }
    | { kind: "ssh"; key: string; group: string; item: SshHostProfile };

  const unifiedEntries: UnifiedEntry[] = [
    ...filteredDevices.map((item) => ({
      kind: "device" as const,
      key: `dev:${item.code}`,
      group: item.group?.trim() || "",
      item,
    })),
    ...filteredSsh.map((item) => ({
      kind: "ssh" as const,
      key: `ssh:${item.id}`,
      group: item.group?.trim() || "",
      item,
    })),
  ];

  return (
    <div className="st-stack">
      <div className="uu-dir-toolbar" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="ws-subtabs" role="tablist">
          {(
            [
              { id: "all", label: t("devices.filterAll", { count: totalCount }) },
              { id: "win", label: winCount > 0 ? `Windows (${winCount})` : "Windows" },
              { id: "mac", label: macCount > 0 ? `macOS (${macCount})` : "macOS" },
              { id: "linux", label: linuxCount > 0 ? `Linux (${linuxCount})` : "Linux" },
              {
                id: "mobile",
                label: mobileCount > 0 ? `${t("devices.filterMobile")} (${mobileCount})` : t("devices.filterMobile"),
              },
            ] as { id: OsFilter; label: string }[]
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={osFilter === item.id}
              className={`ws-subtab ${osFilter === item.id ? "active" : ""}`}
              onClick={() => setOsFilter(item.id)}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        <div className="directory-tools">
          {desktopSshEnabled && sshTabs.length > 0 && (
            <button
              type="button"
              className="chip-btn"
              style={{ height: 28, padding: "0 10px" }}
              onClick={() => sshStore.openWorkspace()}
            >
              <IconTerminal size={12} />
              <span>SSH ({sshTabs.length})</span>
            </button>
          )}
          {includeSsh && (
            <>
              <button
                type="button"
                className="chip-btn"
                style={{ height: 28, padding: "0 10px" }}
                disabled={scanningTs}
                onClick={() => void scanTailscaleSsh()}
              >
                <IconRefresh size={12} />
                <span>{scanningTs ? "扫描中..." : "扫描 Tailscale"}</span>
              </button>
              <button
                type="button"
                className="chip-btn accent"
                style={{ height: 28, padding: "0 11px" }}
                onClick={() =>
                  setSshEditorHost({ name: "", host: "", port: 22, username: "root", authType: "password" })
                }
              >
                + SSH
              </button>
            </>
          )}
          <label className="nt-search uu-dir-search">
            <IconSearch size={14} />
            <input
              value={query}
              placeholder={t("devices.search")}
              aria-label={t("devices.search")}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            />
          </label>
        </div>
      </div>

      {tsErr && (
        <div className="undo-bar err" role="status">
          <span>{tsErr}</span>
          <button type="button" className="text-btn" onClick={() => setTsErr(null)}>
            ✕
          </button>
        </div>
      )}

      {tsPeers.length > 0 && (
        <div className="st-card">
          {tsPeers.map((peer) => {
            const existing = sshHosts.find((h) => h.host === peer.host);
            const badge = netBadgeStyle("tailscale", dark);
            return (
              <div
                key={`ts-${peer.host}`}
                className="st-row"
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--good)" }} />
                    <strong style={{ color: "var(--text)" }}>{existing?.name || peer.hostname}</strong>
                    <span
                      style={{
                        fontSize: 10.5,
                        padding: "1px 7px",
                        borderRadius: 999,
                        background: badge.bg,
                        color: badge.fg,
                        fontWeight: 600,
                      }}
                    >
                      {peer.tailscaleSsh ? "Tailscale 免密" : "Tailscale · 22"}
                    </span>
                    {peer.rttMs != null && (
                      <span className="mono" style={{ fontSize: 11, color: "var(--good)" }}>
                        {peer.rttMs}ms
                      </span>
                    )}
                  </div>
                  <div className="mono ellipsis" style={{ fontSize: 12, color: "var(--text-3)", marginTop: 2 }}>
                    {peer.host}
                    {peer.dnsName ? ` · ${peer.dnsName}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    if (existing) {
                      void sshStore.openTab(existing);
                    } else if (peer.tailscaleSsh) {
                      const lower = (peer.hostname || "").toLowerCase();
                      const user = lower.includes("azure")
                        ? "azureuser"
                        : lower.includes("ubuntu")
                          ? "ubuntu"
                          : lower.includes("debian")
                            ? "debian"
                            : "root";
                      const savedHost = sshStore.saveHost({
                        name: peer.hostname || peer.host,
                        host: peer.host,
                        port: peer.port,
                        username: user,
                        authType: "none",
                      });
                      void sshStore.openTab(savedHost);
                    } else {
                      setSshEditorHost({
                        name: peer.hostname || peer.host,
                        host: peer.host,
                        port: peer.port,
                        username: "root",
                        authType: "password",
                      });
                    }
                  }}
                >
                  {existing ? "直连" : peer.tailscaleSsh ? "免密连接" : "连接"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {powerNotice && (
        <div className={`undo-bar ${powerNotice.ok ? "" : "err"}`} role="status">
          <span>{powerNotice.text}</span>
          <button type="button" className="text-btn" onClick={() => setPowerNotice(null)}>
            ✕
          </button>
        </div>
      )}

      {removed && (
        <div className="undo-bar" role="status">
          <span>{t("devices.removed", { name: deviceTitle(removed) })}</span>
          <button
            type="button"
            className="text-btn"
            onClick={() => {
              restoreDevice(removed);
              setRemoved(null);
            }}
          >
            {t("devices.undo")}
          </button>
        </div>
      )}

      {unifiedEntries.length === 0 ? (
        <div className="st-card st-empty-box">
          <p className="nt-empty muted small">{t("devices.noMatch")}</p>
        </div>
      ) : (
        (() => {
          const grouped = new Map<string, UnifiedEntry[]>();
          for (const entry of unifiedEntries) {
            const arr = grouped.get(entry.group);
            if (arr) arr.push(entry);
            else grouped.set(entry.group, [entry]);
          }
          const keys = Array.from(grouped.keys()).sort((a, b) => {
            if (!a) return 1;
            if (!b) return -1;
            return a.localeCompare(b, "zh-CN");
          });
          return keys.map((gKey) => {
            const items = grouped.get(gKey) ?? [];
            const colKey = gKey || "__ungrouped__";
            const collapsed = !qLower && !!collapsedGroups[colKey];
            const label = gKey || t("devices.ungrouped");
            return (
              <section className="st-section" key={colKey}>
                <div
                  className="st-section-title"
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
                >
                  <button
                    type="button"
                    className="group-hdr-btn"
                    aria-expanded={!collapsed}
                    disabled={!!qLower}
                    onClick={() => toggleGroupCollapsed(colKey)}
                  >
                    <span style={{ fontSize: 10.5, opacity: 0.75 }}>{collapsed ? "▸" : "▾"}</span>
                    <span>{label}</span>
                    <span className="group-count-pill">{items.length}</span>
                  </button>
                  {gKey && (
                    <button
                      type="button"
                      className="text-btn"
                      style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5 }}
                      onClick={() => {
                        setRenamingGroup(gKey);
                        setRenameGroupInput(gKey);
                      }}
                    >
                      <IconPencil size={12} />
                      <span>{t("devices.editGroup")}</span>
                    </button>
                  )}
                </div>
                {!collapsed && (
                  <div className="st-card device-row-list">
                    {items.map((entry) => {
                      if (entry.kind === "device") {
                        const d = entry.item;
                        return (
                          <DeviceRowItem
                            key={entry.key}
                            d={d}
                            session={open.get(d.code)}
                            disabled={disabled || (!online && !canConnectOffline(d))}
                            editing={editing === d.code}
                            menuOpen={menuCode === d.code}
                            powerBusy={powerBusy}
                            onToggleMenu={() => setMenuCode((cur) => (cur === d.code ? null : d.code))}
                            onCloseMenu={() => setMenuCode((cur) => (cur === d.code ? null : cur))}
                            onOpen={() => onOpen(d)}
                            onViewOnly={() => {
                              setMenuCode(null);
                              onViewOnly(d);
                            }}
                            onExplorer={() => {
                              setMenuCode(null);
                              setExplorerTarget(targetFromDevice(d));
                            }}
                            onTerminal={() => {
                              setMenuCode(null);
                              setTerminalTarget({ target: targetFromDevice(d) });
                            }}
                            onGroup={() => {
                              setMenuCode(null);
                              setGroupEditTarget({ kind: "device", device: d });
                              setGroupEditInput(d.group?.trim() || "");
                            }}
                            onPower={(action) => requestPower(d, action)}
                            onUnlock={() => { setMenuCode(null); setUnlockDevice(d); }}
                            onShare={() => onShare(d)}
                            onEdit={(on) => setEditing(on ? d.code : null)}
                            onForget={() => {
                              forgetDevice(d.code);
                              setRemoved(d);
                            }}
                          />
                        );
                      }
                      const h = entry.item;
                      const net = netBadgeStyle(classifyHostNetwork(h.host), dark);
                      const liveTab = sshTabs.find((tab) => tab.profile.id === h.id || tab.profile.host === h.host);
                      return (
                        <div
                          key={entry.key}
                          className="st-row device-row-item"
                          onClick={() => {
                            if (liveTab) sshStore.openWorkspace(liveTab.id);
                            else void sshStore.openTab(h);
                          }}
                        >
                          <div className="device-row-left">
                            <span
                              className="avatar"
                              data-os="linux"
                              style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
                            >
                              <IconTerminal size={17} />
                            </span>
                            <div className="device-meta">
                              <span className="device-name" style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                                {liveTab && (
                                  <span
                                    style={{
                                      width: 7,
                                      height: 7,
                                      borderRadius: "50%",
                                      background: liveTab.status === "open" ? "var(--good)" : "var(--ok)",
                                      flexShrink: 0,
                                    }}
                                  />
                                )}
                                <span className="ellipsis">{h.name}</span>
                                <span
                                  style={{
                                    fontSize: 10,
                                    padding: "1px 6px",
                                    borderRadius: 999,
                                    background: net.bg,
                                    color: net.fg,
                                    fontWeight: 600,
                                    flexShrink: 0,
                                  }}
                                >
                                  {net.label}
                                </span>
                                {h.authType === "none" && (
                                  <span style={{ fontSize: 10.5, color: "var(--text-3)", fontWeight: 400 }}>免密</span>
                                )}
                              </span>
                              <span className="device-sub mono">
                                {h.username}@{h.host}:{h.port}
                                {h.jump ? ` ⇢ via ${h.jump.host}` : ""}
                              </span>
                            </div>
                          </div>
                          <div className="device-row-right" onClick={(e) => e.stopPropagation()}>
                            <div className="menu-anchor">
                              <button
                                type="button"
                                className={`icon-btn ${sshMenuId === h.id ? "on" : ""}`}
                                title="更多操作"
                                onClick={() => setSshMenuId((cur) => (cur === h.id ? null : h.id))}
                              >
                                <IconMore size={15} />
                              </button>
                              {sshMenuId === h.id && (
                                <Popover
                                  portal
                                  className="dropdown"
                                  onClose={() => setSshMenuId((cur) => (cur === h.id ? null : cur))}
                                >
                                  <button
                                    type="button"
                                    className="dd-item"
                                    onClick={() => {
                                      setSshMenuId(null);
                                      setGroupEditTarget({ kind: "ssh", host: h });
                                      setGroupEditInput(h.group?.trim() || "");
                                    }}
                                  >
                                    <span className="dd-main">
                                      <IconFolder size={14} />
                                      <span>{h.group ? `分组：${h.group}` : "设置分组"}</span>
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    className="dd-item"
                                    onClick={() => {
                                      setSshMenuId(null);
                                      setSshEditorHost(h);
                                    }}
                                  >
                                    <span className="dd-main">
                                      <IconPencil size={14} />
                                      <span>编辑主机</span>
                                    </span>
                                  </button>
                                  <div className="dd-sep" />
                                  <button
                                    type="button"
                                    className="dd-item"
                                    style={{ color: "var(--bad, #ef4444)" }}
                                    onClick={() => {
                                      setSshMenuId(null);
                                      sshStore.deleteHost(h.id);
                                    }}
                                  >
                                    <span className="dd-main">
                                      <IconClose size={14} />
                                      <span>删除主机</span>
                                    </span>
                                  </button>
                                </Popover>
                              )}
                            </div>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => {
                                if (liveTab) sshStore.openWorkspace(liveTab.id);
                                else void sshStore.openTab(h);
                              }}
                            >
                              {liveTab ? "切回终端" : "SSH 终端"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          });
        })()
      )}
      {groupEditTarget && (
        <div
          className="modal-backdrop"
          data-tauri-drag-region="false"
          onPointerDown={(e) => e.target === e.currentTarget && setGroupEditTarget(null)}
        >
          <div
            className="modal"
            style={{
              width: "min(400px, 92vw)",
              background: "var(--surface-modal)",
              color: "var(--text)",
              border: "1px solid var(--line-3)",
              borderRadius: 14,
              padding: 18,
              display: "flex",
              flexDirection: "column",
              gap: 10,
              textAlign: "left",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>
                设置分组 ·{" "}
                {groupEditTarget.kind === "device" ? deviceTitle(groupEditTarget.device) : groupEditTarget.host.name}
              </strong>
              <button type="button" className="icon-btn" onClick={() => setGroupEditTarget(null)}>
                <IconClose size={14} />
              </button>
            </div>
            <input
              className="sp-input"
              autoFocus
              maxLength={40}
              value={groupEditInput}
              onChange={(e) => setGroupEditInput(e.target.value)}
              placeholder="输入分组名（如 公司 / 家里 / 路由器，留空为未分类）"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const val = groupEditInput.trim() || null;
                  if (groupEditTarget.kind === "device") setDeviceGroup(groupEditTarget.device.code, val);
                  else sshStore.setHostGroup(groupEditTarget.host.id, val);
                  setGroupEditTarget(null);
                }
              }}
            />
            {existingGroups.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {existingGroups.map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={`chip-btn ${groupEditInput.trim() === g ? "accent" : ""}`}
                    onClick={() => setGroupEditInput(g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              {(groupEditTarget.kind === "device" ? groupEditTarget.device.group : groupEditTarget.host.group) && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (groupEditTarget.kind === "device") setDeviceGroup(groupEditTarget.device.code, null);
                    else sshStore.setHostGroup(groupEditTarget.host.id, null);
                    setGroupEditTarget(null);
                  }}
                >
                  移出分组
                </button>
              )}
              <button type="button" className="btn" onClick={() => setGroupEditTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const val = groupEditInput.trim() || null;
                  if (groupEditTarget.kind === "device") setDeviceGroup(groupEditTarget.device.code, val);
                  else sshStore.setHostGroup(groupEditTarget.host.id, val);
                  setGroupEditTarget(null);
                }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
      {renamingGroup && (
        <div
          className="modal-backdrop"
          data-tauri-drag-region="false"
          onPointerDown={(e) => e.target === e.currentTarget && setRenamingGroup(null)}
        >
          <div
            className="modal"
            style={{
              width: "min(380px, 92vw)",
              background: "var(--surface-modal)",
              color: "var(--text)",
              border: "1px solid var(--line-3)",
              borderRadius: 14,
              padding: 18,
              display: "flex",
              flexDirection: "column",
              gap: 10,
              textAlign: "left",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>编辑分组「{renamingGroup}」</strong>
              <button type="button" className="icon-btn" onClick={() => setRenamingGroup(null)}>
                <IconClose size={14} />
              </button>
            </div>
            <input
              className="sp-input"
              autoFocus
              maxLength={40}
              value={renameGroupInput}
              onChange={(e) => setRenameGroupInput(e.target.value)}
              placeholder="新的分组名称（留空则解散分组）"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  renameDeviceGroup(renamingGroup, renameGroupInput);
                  sshStore.renameHostGroup(renamingGroup, renameGroupInput);
                  setRenamingGroup(null);
                }
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  renameDeviceGroup(renamingGroup, "");
                  sshStore.renameHostGroup(renamingGroup, "");
                  setRenamingGroup(null);
                }}
              >
                解散分组
              </button>
              <button type="button" className="btn" onClick={() => setRenamingGroup(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  renameDeviceGroup(renamingGroup, renameGroupInput);
                  sshStore.renameHostGroup(renamingGroup, renameGroupInput);
                  setRenamingGroup(null);
                }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
      {sshEditorHost && (
        <SshHostEditorModal
          initial={sshEditorHost}
          onClose={() => setSshEditorHost(null)}
          onSave={(s, connectNow) => {
            setSshEditorHost(null);
            if (connectNow) void sshStore.openTab(s);
          }}
        />
      )}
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
      {confirmPower && (
        <DevicePowerDialog device={deviceTitle(confirmPower.device)} action={confirmPower.action}
          choose={action => requestPower(confirmPower.device, action)} send={action => void executePower(confirmPower.device, action)}
          close={() => setConfirmPower(null)} />
      )}
      {unlockDevice && api.savedDeviceUnlock && (
        <DeviceUnlockDialog key={unlockDevice.code} device={deviceTitle(unlockDevice)} windows={osKey(unlockDevice.os) === "win"}
          load={() => api.savedDeviceUnlock!(unlockDevice.code, unlockDevice.hostKey!, false)}
          save={async (password, options) => { await api.savedDeviceUnlock!(unlockDevice.code, unlockDevice.hostKey!, true, password, options); }}
          close={() => setUnlockDevice(null)} />
      )}
    </div>
  );
}

function DeviceRowItem({
  d,
  session,
  disabled,
  editing,
  menuOpen,
  powerBusy,
  onToggleMenu,
  onCloseMenu,
  onOpen,
  onViewOnly,
  onExplorer,
  onTerminal,
  onGroup,
  onPower,
  onUnlock,
  onShare,
  onEdit,
  onForget,
}: {
  d: SavedDevice;
  session: RemoteSession | undefined;
  disabled: boolean;
  editing: boolean;
  menuOpen: boolean;
  powerBusy: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onOpen: () => void;
  onViewOnly: () => void;
  onExplorer: () => void;
  onTerminal: () => void;
  onGroup: () => void;
  onPower: (action: PowerAction) => void;
  onUnlock: () => void;
  onShare: () => void;
  onEdit: (on: boolean) => void;
  onForget: () => void;
}) {
  const t = useT();
  useSession(session);
  const title = deviceTitle(d);
  const off = disabled && !session;
  const platform = osKey(d.os);
  const supportsPower = session?.state === "live" ? session.supportsPower : ["win", "mac"].includes(platform);
  const isDesktop = osKey(d.os) !== "android" && osKey(d.os) !== "ios";
  const status = session
    ? session.state === "live"
      ? t("devices.open")
      : sessionStateText(session)
    : relativeTime(d.lastUsed, Date.now(), getLang() === "zh" ? "zh-CN" : "en");
  const p = d.quality ? matchPreset(d.quality) : null;
  const finish = (value: string | null) => {
    if (value !== null) renameDevice(d.code, value);
    onEdit(false);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`st-row device-row-item ${session ? "open" : ""} ${off ? "disabled" : ""} ${editing ? "editing" : ""}`}
      title={[title !== d.name && d.name, d.os, fmtCode(d.code)].filter(Boolean).join(" · ")}
      onClick={() => !off && !editing && onOpen()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || off || editing || !["Enter", " "].includes(e.key)) return;
        e.preventDefault();
        onOpen();
      }}
    >
      <div className="device-row-left">
        <span className="avatar" data-os={osKey(d.os)}>
          {title.slice(0, 1).toUpperCase()}
        </span>
        <div className="device-meta">
          {editing ? (
            <input
              className="device-rename"
              autoFocus
              defaultValue={title}
              maxLength={60}
              onClick={(e) => e.stopPropagation()}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") finish(e.currentTarget.value);
                else if (e.key === "Escape") finish(null);
              }}
              onBlur={(e) => finish(e.currentTarget.value)}
            />
          ) : (
            <span className="device-name">{title}</span>
          )}
          <span className="device-sub">
            {session && <span className={`dot ${session.state}`} />}
            <span className="mono">{fmtCode(d.code)}</span>
            {d.os && ` · ${d.os}`}
            {status && ` · ${status}`}
            {!session && d.quality && ` · ${p ? presetName(p) : t("connect.customQuality")}`}
          </span>
        </div>
      </div>

      {!editing && (
        <div className="device-row-right" onClick={(e) => e.stopPropagation()}>
          <div className="device-shortcuts">
            <button type="button" className="icon-btn" disabled={off} title={t("viewOnly.enter")}
              aria-label={t("viewOnly.enter")} onClick={onViewOnly}><IconEye size={16} /></button>
            {isDesktop && <>
              <button type="button" className="icon-btn" disabled={off} title={t("explorer.title")}
                aria-label={t("explorer.title")} onClick={onExplorer}><IconFolder size={16} /></button>
              <button type="button" className="icon-btn" disabled={off} title={t("terminal.title")}
                aria-label={t("terminal.title")} onClick={onTerminal}><IconTerminal size={16} /></button>
            </>}
          </div>
          <div className="menu-anchor">
            <button
              type="button"
              className={`icon-btn ${menuOpen ? "on" : ""}`}
              title={t("devices.more")}
              aria-expanded={menuOpen}
              onClick={onToggleMenu}
            >
              <IconMore size={14} />
            </button>
            {menuOpen && (
              <Popover portal className="dropdown" onClose={onCloseMenu}>
                <button type="button" className="dd-item" disabled={off} onClick={onViewOnly}>
                  <span className="dd-main">
                    <IconEye size={14} />
                    <span>{t("viewOnly.enter")}</span>
                  </span>
                </button>
                {isDesktop && (
                  <>
                    <button type="button" className="dd-item" disabled={off} onClick={onExplorer}>
                      <span className="dd-main">
                        <IconFolder size={14} />
                        <span>{t("explorer.title")}</span>
                      </span>
                    </button>
                    <button type="button" className="dd-item" disabled={off} onClick={onTerminal}>
                      <span className="dd-main">
                        <IconTerminal size={14} />
                        <span>{t("terminal.title")}</span>
                      </span>
                    </button>
                  </>
                )}
                <div className="dd-sep" />
                <button type="button" className="dd-item" onClick={onGroup}>
                  <span className="dd-main">
                    <IconFolder size={14} />
                    <span>{d.group ? `分组：${d.group}` : "设置分组"}</span>
                  </span>
                </button>
                {isSixDigitCode(d.code) && (
                  <button
                    type="button"
                    className="dd-item"
                    onClick={() => {
                      onCloseMenu();
                      onShare();
                    }}
                  >
                    <span className="dd-main">
                      <IconQr size={14} />
                      <span>{t("qr.shareDevice")}</span>
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="dd-item"
                  onClick={() => {
                    onCloseMenu();
                    onEdit(true);
                  }}
                >
                  <span className="dd-main">
                    <IconPencil size={14} />
                    <span>{t("devices.rename")}</span>
                  </span>
                </button>
                {api.savedDeviceUnlock && ["win", "mac"].includes(platform) && (
                  <button type="button" className="dd-item" disabled={!d.hostKey} title={!d.hostKey ? t("unlock.pairFirst") : undefined} onClick={onUnlock}>
                    <span className="dd-main"><IconKey size={14} /><span>{t("unlock.title")}</span></span>
                  </button>
                )}
                {supportsPower && !session?.viewOnly && (
                  <>
                    <div className="dd-sep" />
                    <button type="button" className="dd-item" disabled={off || powerBusy} onClick={() => onPower("lock")}>
                      <span className="dd-main">
                        <IconLock size={14} />
                        <span>{t("power.lock")}</span>
                      </span>
                    </button>
                    <button type="button" className="dd-item" disabled={off || powerBusy} onClick={() => onPower("sleep")}>
                      <span className="dd-main">
                        <IconMoon size={14} />
                        <span>{t("power.sleep")}</span>
                      </span>
                    </button>
                    <button type="button" className="dd-item" disabled={off || powerBusy} onClick={() => onPower("restart")}>
                      <span className="dd-main">
                        <IconRefresh size={14} />
                        <span>{t("power.restart")}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="dd-item"
                      style={{ color: "var(--bad, #ef4444)" }}
                      disabled={off || powerBusy}
                      onClick={() => onPower("shutdown")}
                    >
                      <span className="dd-main">
                        <IconPower size={14} />
                        <span>{t("power.shutdown")}</span>
                      </span>
                    </button>
                  </>
                )}
                <div className="dd-sep" />
                <button
                  type="button"
                  className="dd-item"
                  style={{ color: "var(--bad, #ef4444)" }}
                  onClick={() => {
                    onCloseMenu();
                    onForget();
                  }}
                >
                  <span className="dd-main">
                    <IconClose size={14} />
                    <span>{t("devices.forget")}</span>
                  </span>
                </button>
              </Popover>
            )}
          </div>
          <button type="button" className="btn btn-sm btn-primary" disabled={off} onClick={onOpen}>
            <span>{session ? t("devices.open") : t("connect.go")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

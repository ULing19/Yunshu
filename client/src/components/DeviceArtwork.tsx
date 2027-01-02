// 柔和云雾感硬件矢量插画组件：在设备离线、休眠或关闭实时缩略图时提供克制、清晰的形态占位
import type { CSSProperties } from "react";

export type DeviceHardwareKind = "workstation" | "laptop" | "tablet" | "phone" | "server" | "tv";

export function inferDeviceKind(os?: string | null, name?: string | null): DeviceHardwareKind {
  const n = (name ?? "").toLowerCase();
  const s = (os ?? "").toLowerCase();
  const k = s.includes("win")
    ? "win"
    : s.includes("mac") || s.includes("darwin") || s.includes("osx")
      ? "mac"
      : s.includes("linux") || s.includes("ubuntu") || s.includes("debian") || s.includes("arch") || s.includes("ssh")
        ? "linux"
        : s.includes("android")
          ? "android"
          : s.includes("ios") || s.includes("iphone") || s.includes("ipad")
            ? "ios"
            : "other";
  if (n.includes("tv") || n.includes("电视") || n.includes("box") || n.includes("盒子")) return "tv";
  const isTabletModel =
    n.includes("pad") ||
    n.includes("tab") ||
    n.includes("平板") ||
    n.includes("matepad") ||
    n.includes("xiaomipad") ||
    n.includes("redmipad") ||
    /^(pa2[3-9]|dpd|opd)/i.test(n.trim()) ||
    /\b(pa2[3-9]\d{2}|dpd\d{4}|opd\d{4})\b/i.test(n);
  if (isTabletModel) return "tablet";
  if (k === "android" || k === "ios") {
    return "phone";
  }
  if (k === "mac") {
    if (n.includes("mini") || n.includes("studio") || n.includes("imac")) return "workstation";
    return "laptop";
  }
  if (k === "linux") {
    if (n.includes("book") || n.includes("thinkpad") || n.includes("laptop")) return "laptop";
    return "server";
  }
  if (n.includes("book") || n.includes("laptop") || n.includes("xps") || n.includes("thinkpad") || n.includes("笔记本")) {
    return "laptop";
  }
  return "workstation";
}

export function DeviceArtwork({
  kind,
  live = true,
  ledColor,
  className,
  style,
}: {
  kind: DeviceHardwareKind;
  live?: boolean;
  ledColor?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const shell = "var(--art-shell, color-mix(in srgb, var(--surface-card) 86%, var(--line) 14%))";
  const shell2 = "var(--art-shell-2, var(--well))";
  const stroke = "var(--art-stroke, var(--line-2))";
  const shadow = "var(--art-shadow, rgba(0, 212, 186, 0.1))";
  const bezel = "var(--art-bezel, #11161e)";
  const scr = live ? "var(--art-scr-live, #172430)" : "var(--art-scr-off, #181e27)";
  const led = !live ? "var(--text-3)" : (ledColor ?? "var(--good)");
  const accent = "var(--accent)";

  switch (kind) {
    case "workstation":
      return (
        <svg viewBox="0 0 220 120" fill="none" className={className} style={style} aria-hidden="true">
          <ellipse cx="108" cy="108" rx="82" ry="5" fill={shadow} />
          <rect x="16" y="14" width="132" height="72" rx="8" fill={shell} stroke={stroke} strokeWidth="1.2" />
          <rect x="21" y="19" width="122" height="62" rx="4.5" fill={bezel} />
          <rect x="24" y="22" width="116" height="56" rx="3" fill={scr} />
          {live && (
            <>
              <rect x="29" y="27" width="30" height="46" rx="3" fill="rgba(15,23,42,0.45)" />
              <line x1="34" y1="34" x2="52" y2="34" stroke="rgba(255,255,255,0.45)" strokeWidth="1.6" strokeLinecap="round" />
              <line x1="34" y1="41" x2="48" y2="41" stroke="rgba(255,255,255,0.24)" strokeWidth="1.4" strokeLinecap="round" />
              <rect x="64" y="27" width="71" height="28" rx="3" fill="rgba(15,23,42,0.45)" />
              <polyline points="69,48 82,40 94,44 107,33 120,38 130,31" fill="none" stroke={accent} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              <rect x="64" y="59" width="71" height="14" rx="3" fill="rgba(15,23,42,0.45)" />
              <line x1="70" y1="66" x2="112" y2="66" stroke="rgba(255,255,255,0.34)" strokeWidth="1.4" strokeLinecap="round" />
            </>
          )}
          <path d="M75 86 H89 V99 H62 V103 H102 V99 H89" fill={shell2} stroke={stroke} strokeWidth="1.1" strokeLinejoin="round" />
          <rect x="160" y="28" width="42" height="74" rx="8" fill={shell} stroke={stroke} strokeWidth="1.2" />
          <rect x="166" y="35" width="30" height="40" rx="4" fill={shell2} stroke={stroke} strokeWidth="0.9" />
          {[43, 50, 57, 64].map((y) => (
            <line key={y} x1="172" y1={y} x2="190" y2={y} stroke={stroke} strokeWidth="1.3" strokeLinecap="round" />
          ))}
          <circle cx="190" cy="87" r="2.8" fill={led} />
        </svg>
      );

    case "laptop":
      return (
        <svg viewBox="0 0 220 120" fill="none" className={className} style={style} aria-hidden="true">
          <ellipse cx="110" cy="108" rx="78" ry="4.5" fill={shadow} />
          <rect x="38" y="16" width="144" height="80" rx="9" fill={shell} stroke={stroke} strokeWidth="1.2" />
          <rect x="43" y="21" width="134" height="70" rx="5" fill={bezel} />
          <rect x="46" y="24" width="128" height="64" rx="3" fill={scr} />
          {live && (
            <>
              <rect x="53" y="31" width="114" height="50" rx="3.5" fill="rgba(15,23,42,0.42)" />
              <circle cx="62" cy="38" r="2" fill="#f87171" />
              <circle cx="69" cy="38" r="2" fill="#fbbf24" />
              <circle cx="76" cy="38" r="2" fill="#34d399" />
              <line x1="60" y1="49" x2="112" y2="49" stroke="rgba(255,255,255,0.45)" strokeWidth="1.6" strokeLinecap="round" />
              <line x1="60" y1="57" x2="148" y2="57" stroke="rgba(255,255,255,0.22)" strokeWidth="1.4" strokeLinecap="round" />
              <line x1="60" y1="65" x2="132" y2="65" stroke={accent} strokeWidth="1.5" strokeLinecap="round" />
            </>
          )}
          <path d="M24 96 H196 L190 103 C189 104 187 104.5 184 104.5 H36 C33 104.5 31 104 30 103 L24 96 Z" fill={shell} stroke={stroke} strokeWidth="1.2" />
          <rect x="96" y="96" width="28" height="3.2" rx="1.6" fill={stroke} />
          <circle cx="182" cy="100.5" r="2.2" fill={led} />
        </svg>
      );

    case "tablet":
      return (
        <svg viewBox="0 0 220 120" fill="none" className={className} style={style} aria-hidden="true">
          <ellipse cx="110" cy="109" rx="70" ry="4" fill={shadow} />
          <rect x="38" y="18" width="144" height="84" rx="12" fill={shell} stroke={stroke} strokeWidth="1.3" />
          <rect x="44" y="24" width="132" height="72" rx="7" fill={bezel} />
          <rect x="47" y="27" width="126" height="66" rx="4.5" fill={scr} />
          {live && (
            <>
              <rect x="53" y="33" width="66" height="54" rx="4" fill="rgba(255,255,255,0.08)" />
              <line x1="60" y1="43" x2="102" y2="43" stroke="rgba(255,255,255,0.5)" strokeWidth="1.6" strokeLinecap="round" />
              <line x1="60" y1="52" x2="110" y2="52" stroke="rgba(255,255,255,0.25)" strokeWidth="1.4" strokeLinecap="round" />
              <rect x="125" y="33" width="42" height="54" rx="4" fill="rgba(15,23,42,0.45)" />
              <polyline points="131,71 140,60 150,65 161,51" fill="none" stroke={accent} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </>
          )}
          <circle cx="167" cy="33" r="2.4" fill={led} />
        </svg>
      );

    case "phone":
      return (
        <svg viewBox="0 0 220 120" fill="none" className={className} style={style} aria-hidden="true">
          <ellipse cx="110" cy="111" rx="34" ry="3.5" fill={shadow} />
          <rect x="82" y="10" width="56" height="96" rx="14" fill={shell} stroke={stroke} strokeWidth="1.4" />
          <rect x="87" y="15" width="46" height="86" rx="10" fill={bezel} />
          <rect x="89.5" y="17.5" width="41" height="81" rx="8" fill={scr} />
          <rect x="103" y="21" width="14" height="3.2" rx="1.6" fill="#0f172a" />
          {live && (
            <>
              <rect x="94" y="30" width="32" height="22" rx="4" fill="rgba(15,23,42,0.45)" />
              <polyline points="98,45 106,38 114,41 122,34" fill="none" stroke={accent} strokeWidth="1.5" strokeLinecap="round" />
              <rect x="94" y="57" width="32" height="35" rx="4" fill="rgba(255,255,255,0.06)" />
              <circle cx="110" cy="74" r="3" fill={led} />
            </>
          )}
        </svg>
      );

    case "server":
      return (
        <svg viewBox="0 0 220 120" fill="none" className={className} style={style} aria-hidden="true">
          <ellipse cx="110" cy="107" rx="70" ry="4" fill={shadow} />
          <rect x="44" y="22" width="132" height="34" rx="9" fill={shell} stroke={stroke} strokeWidth="1.2" />
          <rect x="44" y="62" width="132" height="34" rx="9" fill={shell} stroke={stroke} strokeWidth="1.2" />
          {[36, 42].map((y) => (
            <line key={y} x1="56" y1={y} x2="128" y2={y} stroke={stroke} strokeWidth="1.5" strokeLinecap="round" />
          ))}
          {[76, 82].map((y) => (
            <line key={y} x1="56" y1={y} x2="128" y2={y} stroke={stroke} strokeWidth="1.5" strokeLinecap="round" />
          ))}
          <circle cx="154" cy="39" r="3" fill={led} />
          <circle cx="164" cy="39" r="2.4" fill={accent} opacity={live ? 0.85 : 0.25} />
          <circle cx="154" cy="79" r="3" fill={led} opacity={live ? 0.7 : 0.25} />
          <circle cx="164" cy="79" r="2.4" fill={stroke} />
        </svg>
      );

    case "tv":
    default:
      return (
        <svg viewBox="0 0 220 120" fill="none" className={className} style={style} aria-hidden="true">
          <ellipse cx="110" cy="109" rx="76" ry="4" fill={shadow} />
          <rect x="22" y="16" width="176" height="78" rx="9" fill={bezel} stroke={stroke} strokeWidth="1.2" />
          <rect x="27" y="21" width="166" height="68" rx="5" fill={scr} />
          {live && (
            <polyline points="42,66 68,54 90,60 114,42 138,52 162,38 180,46" fill="none" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          )}
          <line x1="60" y1="94" x2="50" y2="105" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" />
          <line x1="160" y1="94" x2="170" y2="105" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="110" cy="91" r="2.2" fill={led} />
        </svg>
      );
  }
}

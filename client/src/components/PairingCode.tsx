import { useEffect, useState, type InputHTMLAttributes } from "react";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { IconEye, IconEyeOff } from "./Icons";

export function formatCode6(raw: number | string): string {
  const s = String(raw).replace(/\D/g, "").padStart(6, "0");
  return s.length === 6 ? `${s.slice(0, 3)} ${s.slice(3)}` : String(raw);
}

function usePairingVisibility() {
  const t = useT();
  const [visible, setVisible] = useState(false);
  const label = t(visible ? "hostCard.hidePairing" : "hostCard.showPairing");
  useEffect(() => {
    if (!visible) return;
    const hide = () => setVisible(false);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [visible]);
  const toggle = (
    <button type="button" className="icon-btn pairing-eye" title={label} aria-label={label}
      onClick={() => setVisible(!visible)}>
      {visible ? <IconEyeOff size={16} /> : <IconEye size={16} />}
    </button>
  );
  return { visible, toggle };
}

/** 换码或切换账号时同步重置显示状态，避免新配对码短暂露出。 */
export function PairingCode({ code }: { code: string }) {
  const userId = useStore((s) => s.account?.userId);
  return <PairingCodeValue key={`${userId ?? ""}:${code}`} code={code} />;
}

function PairingCodeValue({ code }: { code: string }) {
  const { visible, toggle } = usePairingVisibility();
  return (
    <span className="pairing-value">
      <code className="uu-sub-code">{visible ? formatCode6(code) : "••• •••"}</code>
      {toggle}
    </span>
  );
}

export function PairingInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const { visible, toggle } = usePairingVisibility();
  return (
    <div className="pairing-field">
      <input {...props} type={visible ? "text" : "password"} inputMode="numeric" autoComplete="off" />
      {toggle}
    </div>
  );
}

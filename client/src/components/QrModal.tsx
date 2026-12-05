import { useEffect, useMemo, useState } from "react";
import { encodeQrMatrix } from "../lib/qr";
import { useT } from "../lib/i18n";
import { IconCheck, IconClose, IconCopy } from "./Icons";

export function QrMatrixSvg({ text, size = 184 }: { text: string; size?: number }) {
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
      style={{ display: "block", background: "#ffffff", borderRadius: 10, padding: 6 }}
    >
      <path d={rects.join("")} fill="#0f172a" />
    </svg>
  );
}

export function QrShareModal({
  title,
  subtitle,
  uri,
  warning,
  onClose,
}: {
  title: string;
  subtitle?: string;
  uri: string;
  warning?: string;
  onClose: () => void;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const copyUri = async () => {
    try {
      await navigator.clipboard.writeText(uri);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-tauri-drag-region="false"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="modal qr-modal">
        <div className="qr-modal-head">
          <div>
            <h3>{title}</h3>
            {subtitle && <p className="muted small">{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn subtle" onClick={onClose} aria-label={t("confirm.cancel")}>
            <IconClose size={16} />
          </button>
        </div>
        <div className="sp-qr-box">
          <QrMatrixSvg text={uri} size={196} />
        </div>
        <div className="sp-addr mono qr-modal-uri">{uri}</div>
        {warning && <p className="qr-modal-warn small">{warning}</p>}
        <div className="modal-actions">
          <button type="button" className="ghost-btn" onClick={onClose}>
            {t("common.close")}
          </button>
          <button type="button" className="primary-btn compact" onClick={() => void copyUri()}>
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
            <span>{t(copied ? "qr.copied" : "qr.copyUri")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

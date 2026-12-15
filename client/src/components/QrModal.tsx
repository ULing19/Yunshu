import { useEffect, useMemo, useRef, useState } from "react";
import { encodeQrMatrix } from "../lib/qr";
import { useT } from "../lib/i18n";
import { IconCheck, IconClose, IconCopy } from "./Icons";

export function QrMatrixSvg({ text, size = 184, className }: { text: string; size?: number; className?: string }) {
  const t = useT();
  const qr = useMemo(() => {
    const matrix = encodeQrMatrix(text);
    if (!matrix.length) return null;
    const paths: string[] = [];
    const pad = 4;
    for (const [row, cells] of matrix.entries()) {
      for (let col = 0; col < cells.length; col++) {
        if (!cells[col]) continue;
        const start = col;
        while (cells[col + 1]) col++;
        const width = col - start + 1;
        paths.push(`M${start + pad} ${row + pad}h${width}v1h-${width}z`);
      }
    }
    return { side: matrix.length + pad * 2, path: paths.join("") };
  }, [text]);
  if (!qr) return <span role="status" className="qr-unavailable">{t("qr.tooLong")}</span>;
  const pixels = Math.max(size, qr.side * 3);
  return (
    <svg
      className={className}
      viewBox={`0 0 ${qr.side} ${qr.side}`}
      width={pixels}
      height={pixels}
      shapeRendering="crispEdges"
      style={{ display: "block", maxWidth: "100%", height: "auto", background: "#fff" }}
    >
      <path d={qr.path} fill="#0f172a" />
    </svg>
  );
}

export function QrCopyButton({ uri, link = false }: { uri: string; link?: boolean }) {
  const t = useT();
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const attempt = useRef(0);
  useEffect(() => {
    setFeedback(null);
    return () => { attempt.current++; };
  }, [uri]);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const copy = async () => {
    const id = ++attempt.current;
    try {
      await navigator.clipboard.writeText(uri);
      if (id === attempt.current) setFeedback("copied");
    } catch {
      if (id === attempt.current) setFeedback("failed");
    }
  };
  const label = link ? t("sd.copyLink") : t("qr.copyUri");
  const success = link ? t("sd.copiedLink") : t("qr.copied");
  return (
    <button type="button" disabled={!uri} className={link ? "btn btn-sm" : "primary-btn compact"} onClick={copy}>
      {feedback === "copied" ? <IconCheck size={14} /> : <IconCopy size={14} />}
      <span aria-live="polite">{feedback === "failed" ? t("qr.copyFailed") : feedback ? success : label}</span>
    </button>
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
          <QrCopyButton uri={uri} />
        </div>
      </div>
    </div>
  );
}

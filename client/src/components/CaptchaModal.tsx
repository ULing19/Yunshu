// 服务端校验的滑块拼图人机验证弹窗（用于发送验证码、短信登录/注册、密码登录、重置密码）
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, type CaptchaChallenge } from "../lib/api";
import { useT } from "../lib/i18n";
import { IconCheck, IconClose, IconRefresh, IconShield, IconWarn } from "./Icons";

export function CaptchaModal({
  purpose,
  onVerified,
  onClose,
}: {
  purpose: string;
  onVerified: (captchaToken: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [challenge, setChallenge] = useState<CaptchaChallenge | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "verifying" | "passed" | "failed" | "error">("loading");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [offsetX, setOffsetX] = useState(0);
  const [dragging, setDragging] = useState(false);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const challengeRef = useRef<CaptchaChallenge | null>(null);
  const onVerifiedRef = useRef(onVerified);
  onVerifiedRef.current = onVerified;
  const dragStartRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    t0: number;
    maxTrack: number;
    maxLogical: number;
    trail: [number, number, number][];
    lastLogical: number;
  } | null>(null);
  const detachWindowDragRef = useRef<(() => void) | null>(null);
  const aliveRef = useRef(true);

  const stopWindowDragListeners = useCallback(() => {
    detachWindowDragRef.current?.();
    detachWindowDragRef.current = null;
  }, []);

  const loadChallenge = useCallback(async () => {
    const authApi = api.account;
    if (!authApi) return;
    stopWindowDragListeners();
    setStatus("loading");
    setStatusMsg(null);
    setOffsetX(0);
    setDragging(false);
    dragStartRef.current = null;
    try {
      const ch = await authApi.captchaChallenge(purpose);
      if (!aliveRef.current) return;
      challengeRef.current = ch;
      setChallenge(ch);
      setStatus("ready");
    } catch {
      if (!aliveRef.current) return;
      challengeRef.current = null;
      setChallenge(null);
      setStatus("error");
      setStatusMsg(t("auth.captcha.loadFail"));
    }
  }, [purpose, stopWindowDragListeners, t]);

  useEffect(() => {
    aliveRef.current = true;
    void loadChallenge();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      aliveRef.current = false;
      stopWindowDragListeners();
      window.removeEventListener("keydown", onKey);
    };
  }, [loadChallenge, onClose, stopWindowDragListeners]);

  const maxLogical = challenge ? Math.max(1, challenge.width - challenge.pieceSize) : 248;

  const updateDragPosition = useCallback((clientX: number, clientY: number) => {
    const st = dragStartRef.current;
    if (!st) return;
    const dxPx = Math.max(0, Math.min(st.maxTrack, clientX - st.clientX));
    const dyPx = Math.round(clientY - st.clientY);
    const logicalX = Math.round((dxPx / st.maxTrack) * st.maxLogical);
    const dt = Math.max(0, Math.round(performance.now() - st.t0));
    setOffsetX(logicalX);
    st.lastLogical = logicalX;
    if (st.trail.length < 400) {
      const prev = st.trail[st.trail.length - 1];
      if (!prev || prev[0] !== logicalX || dt - prev[2] >= 12) {
        st.trail.push([logicalX, dyPx, dt]);
      }
    }
  }, []);

  const finishDrag = useCallback(async () => {
    stopWindowDragListeners();
    const st = dragStartRef.current;
    dragStartRef.current = null;
    const curChallenge = challengeRef.current;
    if (!st || !curChallenge || !api.account) {
      setDragging(false);
      return;
    }
    setDragging(false);
    const durationMs = Math.max(1, Math.round(performance.now() - st.t0));
    const finalX = st.lastLogical;
    if (finalX < 25) {
      setOffsetX(0);
      return;
    }
    if (st.trail.length < 4) {
      st.trail.push([Math.round(finalX * 0.35), 0, Math.round(durationMs * 0.35)]);
      st.trail.push([Math.round(finalX * 0.7), 1, Math.round(durationMs * 0.7)]);
    }
    st.trail.push([finalX, 0, durationMs]);
    setStatus("verifying");
    try {
      const res = await api.account.captchaVerify(curChallenge.challengeId, finalX, durationMs, st.trail);
      if (!aliveRef.current) return;
      if (res.ok && res.captchaToken) {
        setStatus("passed");
        setStatusMsg(t("auth.captcha.passed"));
        window.setTimeout(() => {
          if (aliveRef.current) onVerifiedRef.current(res.captchaToken);
        }, 280);
      } else {
        throw new Error("captcha_failed");
      }
    } catch {
      if (!aliveRef.current) return;
      setStatus("failed");
      setStatusMsg(t("auth.captcha.mismatch"));
      window.setTimeout(() => {
        if (aliveRef.current) void loadChallenge();
      }, 650);
    }
  }, [loadChallenge, stopWindowDragListeners, t]);

  const cancelDrag = useCallback(() => {
    stopWindowDragListeners();
    dragStartRef.current = null;
    setDragging(false);
    setOffsetX(0);
  }, [stopWindowDragListeners]);

  const onThumbPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0 || status !== "ready" || !challenge) return;
    const track = trackRef.current;
    if (!track) return;
    stopWindowDragListeners();
    const thumbWidth = e.currentTarget.offsetWidth || 44;
    const maxTrack = Math.max(1, track.clientWidth - thumbWidth);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 某些输入设备不支持 pointer capture，依赖下方 window 监听兜底
    }
    setDragging(true);
    setStatusMsg(null);
    setOffsetX(0);
    const pid = e.pointerId;
    dragStartRef.current = {
      pointerId: pid,
      clientX: e.clientX,
      clientY: e.clientY,
      t0: performance.now(),
      maxTrack,
      maxLogical,
      trail: [[0, 0, 0]],
      lastLogical: 0,
    };

    const onWinMove = (ev: PointerEvent) => {
      if (dragStartRef.current?.pointerId !== ev.pointerId) return;
      updateDragPosition(ev.clientX, ev.clientY);
    };
    const onWinUp = (ev: PointerEvent) => {
      if (dragStartRef.current?.pointerId !== ev.pointerId) return;
      void finishDrag();
    };
    const onWinCancel = (ev: PointerEvent) => {
      if (dragStartRef.current?.pointerId !== ev.pointerId) return;
      cancelDrag();
    };
    window.addEventListener("pointermove", onWinMove);
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinCancel);
    detachWindowDragRef.current = () => {
      window.removeEventListener("pointermove", onWinMove);
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinCancel);
    };
  };

  const pct = Math.max(0, Math.min(1, offsetX / maxLogical));

  const modalNode = (
    <div
      className="modal-backdrop captcha-backdrop"
      data-tauri-drag-region="false"
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
    >
      <div
        className={`modal captcha-modal ${status === "failed" ? "shake" : ""}`}
        data-tauri-drag-region="false"
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="captcha-head">
          <div className="captcha-title">
            <IconShield size={16} />
            <span>{t("auth.captcha.title")}</span>
          </div>
          <div className="captcha-head-actions">
            <button
              type="button"
              className="icon-btn"
              title={t("auth.captcha.refresh")}
              disabled={status === "loading" || status === "verifying" || status === "passed"}
              onClick={() => void loadChallenge()}
            >
              <IconRefresh size={15} />
            </button>
            <button type="button" className="icon-btn" title={t("confirm.cancel")} onClick={onClose}>
              <IconClose size={15} />
            </button>
          </div>
        </div>

        <div className="captcha-stage">
          {challenge ? (
            <div
              className="captcha-canvas"
              style={{ aspectRatio: `${challenge.width} / ${challenge.height}` }}
            >
              <img className="captcha-bg" src={challenge.bgPng} alt="" draggable={false} />
              <img
                className="captcha-piece"
                src={challenge.piecePng}
                alt=""
                draggable={false}
                style={{
                  width: `${(challenge.pieceSize / challenge.width) * 100}%`,
                  height: `${(challenge.pieceSize / challenge.height) * 100}%`,
                  top: `${(challenge.y / challenge.height) * 100}%`,
                  left: `${(offsetX / challenge.width) * 100}%`,
                }}
              />
              {status === "verifying" && (
                <div className="captcha-overlay">
                  <span className="spinner" />
                </div>
              )}
              {status === "passed" && (
                <div className="captcha-overlay ok">
                  <IconCheck size={24} />
                  <span>{t("auth.captcha.passed")}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="captcha-canvas captcha-loading">
              {status === "error" ? (
                <>
                  <IconWarn size={20} />
                  <span>{statusMsg || t("auth.captcha.loadFail")}</span>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => void loadChallenge()}>
                    {t("auth.captcha.refresh")}
                  </button>
                </>
              ) : (
                <>
                  <span className="spinner" />
                  <span className="muted small">{t("auth.captcha.loading")}</span>
                </>
              )}
            </div>
          )}
        </div>

        <div
          ref={trackRef}
          className={`captcha-track ${dragging ? "dragging" : ""} ${status === "passed" ? "ok" : status === "failed" ? "err" : ""}`}
          data-tauri-drag-region="false"
        >
          <div className="captcha-fill" style={{ width: `calc(${pct * 100}% + ${22 * (1 - pct)}px)` }} />
          <div className="captcha-track-label">
            {status === "passed"
              ? t("auth.captcha.passed")
              : status === "failed"
                ? t("auth.captcha.mismatch")
                : status === "verifying"
                  ? t("auth.captcha.verifying")
                  : t("auth.captcha.hint")}
          </div>
          <button
            type="button"
            className="captcha-thumb"
            data-tauri-drag-region="false"
            draggable={false}
            disabled={status !== "ready"}
            style={{ left: `calc(${pct} * (100% - 44px))` }}
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
            onPointerDown={onThumbPointerDown}
            aria-label={t("auth.captcha.hint")}
          >
            {status === "passed" ? <IconCheck size={17} /> : <span className="captcha-arrow">→</span>}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalNode, document.body) : modalNode;
}

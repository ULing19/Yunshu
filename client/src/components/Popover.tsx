import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** 弹出层底边离窗口底边至少留这么多 */
const BOTTOM_MARGIN = 12;

/**
 * 弹出层（工具栏菜单、画质面板、主菜单、设备行菜单）：点击外面或按 Esc 时关闭。
 * 支持在主窗口及独立远控会话窗口（Popout）内自动绑定到所在窗口的 document / window。
 *
 * 默认放在 `.menu-anchor` 里；当 `portal` 为 true 时挂载到所在窗口的 `body` 并基于锚点按钮的
 * `getBoundingClientRect()` 使用 `position: fixed` 自动定位（支持底部空间不足时自动向上翻转），
 * 彻底避免被 `.st-card` 的 `overflow: hidden` / `contain: layout` 裁切。
 */
export function Popover({
  className,
  onClose,
  portal = false,
  children,
}: {
  className: string;
  onClose: () => void;
  portal?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const markerRef = useRef<HTMLSpanElement>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!portal) return;
    const body = markerRef.current?.ownerDocument?.body ?? (typeof document !== "undefined" ? document.body : null);
    setPortalTarget(body);
  }, [portal]);

  useEffect(() => {
    const ownerDoc = (portal ? markerRef.current : ref.current)?.ownerDocument ?? document;
    const ownerWin = ownerDoc.defaultView ?? window;
    const close = (e: PointerEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      const anchor = portal ? markerRef.current?.parentElement : ref.current?.parentElement;
      if (anchor && anchor.contains(target)) return;
      onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // 推迟到下一轮再开始监听：打开弹出层的那次点击不算"点击外面"
    const timer = ownerWin.setTimeout(() => ownerWin.addEventListener("pointerdown", close), 0);
    ownerWin.addEventListener("keydown", esc);
    return () => {
      ownerWin.clearTimeout(timer);
      ownerWin.removeEventListener("pointerdown", close);
      ownerWin.removeEventListener("keydown", esc);
    };
  }, [onClose, portal, portalTarget]);

  useLayoutEffect(() => {
    const el = ref.current;
    const anchor = portal ? markerRef.current?.parentElement : el?.parentElement;
    if (!el || !anchor) return;
    const ownerWin = el.ownerDocument?.defaultView ?? window;
    const fit = () => {
      const rect = anchor.getBoundingClientRect();
      if (portal) {
        const popW = el.offsetWidth || 210;
        const popH = el.offsetHeight || 180;
        const spaceBelow = ownerWin.innerHeight - rect.bottom - BOTTOM_MARGIN;
        const spaceAbove = rect.top - BOTTOM_MARGIN;
        const openUp = spaceBelow < popH && spaceAbove > spaceBelow;
        const left = Math.max(8, Math.min(rect.right - popW, ownerWin.innerWidth - popW - 8));
        const top = openUp
          ? Math.max(8, rect.top - popH - 6)
          : Math.min(rect.bottom + 6, ownerWin.innerHeight - BOTTOM_MARGIN - 80);
        const maxH = openUp ? Math.max(140, rect.top - 14) : Math.max(140, ownerWin.innerHeight - top - BOTTOM_MARGIN);
        el.style.position = "fixed";
        el.style.top = `${top}px`;
        el.style.left = `${left}px`;
        el.style.right = "auto";
        el.style.zIndex = "1200";
        el.style.maxHeight = `${maxH}px`;
        el.style.overflowY = "auto";
        el.style.setProperty("--pop-max-h", `${maxH}px`);
      } else {
        // 先清空上次动态偏移再测量自然位置，避免连续 resize 叠加错位
        el.style.transform = "";
        const box = el.getBoundingClientRect();
        const maxW = Math.max(180, ownerWin.innerWidth - 16);
        el.style.maxWidth = `${maxW}px`;
        let shiftX = 0;
        if (box.right > ownerWin.innerWidth - 8) {
          shiftX = ownerWin.innerWidth - 8 - box.right;
        }
        if (box.left + shiftX < 8) {
          shiftX += 8 - (box.left + shiftX);
        }
        if (Math.abs(shiftX) >= 0.5) {
          el.style.transform = `translateX(${Math.round(shiftX)}px)`;
        }
        const maxH = Math.max(140, ownerWin.innerHeight - Math.max(8, box.top) - BOTTOM_MARGIN);
        el.style.setProperty("--pop-max-h", `${maxH}px`);
      }
    };
    fit();
    ownerWin.addEventListener("resize", fit);
    if (portal) ownerWin.addEventListener("scroll", fit, true);
    return () => {
      ownerWin.removeEventListener("resize", fit);
      if (portal) ownerWin.removeEventListener("scroll", fit, true);
    };
  }, [portal, portalTarget]);

  const node = (
    // 标签栏整个是窗口的拖动区域：弹出层里的空白处不能拖动窗口
    <div className={`popover ${className}`} ref={ref} data-tauri-drag-region="false">
      {children}
    </div>
  );

  if (portal && typeof document !== "undefined") {
    return (
      <>
        <span ref={markerRef} style={{ display: "none" }} />
        {portalTarget ? createPortal(node, portalTarget) : null}
      </>
    );
  }
  return node;
}

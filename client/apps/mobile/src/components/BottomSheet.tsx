import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  m3PredictiveEase,
  usePredictiveBack,
  type BackGestureEvent,
} from "../native/predictiveBack";

const EXIT_MS = 190;
const SPRING_BACK_MS = 220;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function BottomSheet({
  open,
  title,
  onClose,
  zIndex = 100,
  canDismiss = true,
  onBlocked,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  zIndex?: number;
  /** 设为 false 时禁止点击遮罩/关闭按钮/返回手势关闭，并在返回时给阻尼回弹提示 */
  canDismiss?: boolean;
  onBlocked?: () => void;
  children: ReactNode;
}) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const closingRef = useRef(false);
  const lastScaleRef = useRef<{ x: number; y: number }>({ x: 1, y: 1 });
  const onCloseRef = useRef(onClose);
  const canDismissRef = useRef(canDismiss);
  const onBlockedRef = useRef(onBlocked);
  onCloseRef.current = onClose;
  canDismissRef.current = canDismiss;
  onBlockedRef.current = onBlocked;

  function clearTimer() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function clearInlineStyles() {
    const backdrop = backdropRef.current;
    const sheet = sheetRef.current;
    if (backdrop) {
      backdrop.style.transition = "";
      backdrop.style.opacity = "";
      backdrop.style.willChange = "";
    }
    if (sheet) {
      sheet.style.transition = "";
      sheet.style.transform = "";
      sheet.style.transformOrigin = "";
      sheet.style.willChange = "";
    }
    lastScaleRef.current = { x: 1, y: 1 };
  }

  function springBack() {
    const backdrop = backdropRef.current;
    const sheet = sheetRef.current;
    if (backdrop) {
      backdrop.style.transition = "opacity 200ms ease";
      backdrop.style.opacity = "1";
    }
    if (sheet) {
      sheet.style.transition = `transform ${SPRING_BACK_MS}ms cubic-bezier(0.16, 1, 0.3, 1)`;
      sheet.style.transform = "translate3d(0, 0, 0) scale(1, 1)";
    }
    lastScaleRef.current = { x: 1, y: 1 };
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      clearInlineStyles();
    }, SPRING_BACK_MS + 20);
  }

  function requestClose() {
    if (closingRef.current) return;
    if (!canDismissRef.current) {
      onBlockedRef.current?.();
      return;
    }
    onCloseRef.current();
  }

  function handleGesture(ev: BackGestureEvent) {
    if (closingRef.current) return;
    const backdrop = backdropRef.current;
    const sheet = sheetRef.current;
    const reduced = prefersReducedMotion();

    if (ev.phase === "start") {
      clearTimer();
      lastScaleRef.current = { x: 1, y: 1 };
      if (!reduced) {
        if (backdrop) {
          backdrop.style.animation = "none";
          backdrop.style.transition = "none";
          backdrop.style.willChange = "opacity";
        }
        if (sheet) {
          sheet.style.animation = "none";
          sheet.style.transition = "none";
          sheet.style.transformOrigin = "center bottom";
          sheet.style.willChange = "transform";
        }
      }
      return;
    }

    if (ev.phase === "progress") {
      if (reduced) return;
      const eased = m3PredictiveEase(ev.progress);
      if (!canDismissRef.current) {
        if (sheet) {
          const sy = 1 - eased * 0.025;
          lastScaleRef.current = { x: 1, y: sy };
          sheet.style.transform = `scale(1, ${sy.toFixed(4)})`;
        }
        return;
      }
      // 纯 GPU transform 压缩（不改 border-radius 避免每帧重绘），抽屉本体始终 100% 实色零残影
      if (sheet) {
        const sx = 1 - eased * 0.075;
        const sy = 1 - eased * 0.135;
        lastScaleRef.current = { x: sx, y: sy };
        sheet.style.transform = `scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      }
      if (backdrop) {
        backdrop.style.opacity = (1 - eased * 0.55).toFixed(3);
      }
      return;
    }

    if (ev.phase === "cancel") {
      springBack();
      return;
    }

    if (ev.phase === "commit") {
      if (!canDismissRef.current) {
        springBack();
        onBlockedRef.current?.();
        return;
      }
      if (!ev.fromGesture || !sheet || reduced) {
        clearTimer();
        clearInlineStyles();
        onCloseRef.current();
        return;
      }
      closingRef.current = true;
      const { x, y } = lastScaleRef.current;
      // 保持当前压缩比例直接实色滑离底边，避免突然回弹变宽或发虚残影
      sheet.style.transition = `transform ${EXIT_MS}ms cubic-bezier(0.25, 0, 0.2, 1)`;
      sheet.style.transform = `translate3d(0, 105%, 0) scale(${x.toFixed(4)}, ${y.toFixed(4)})`;
      if (backdrop) {
        backdrop.style.transition = `opacity ${EXIT_MS}ms ease`;
        backdrop.style.opacity = "0";
      }
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        closingRef.current = false;
        onCloseRef.current();
      }, EXIT_MS);
    }
  }

  usePredictiveBack({
    enabled: open,
    priority: zIndex,
    onBack: requestClose,
    onGesture: handleGesture,
  });

  useLayoutEffect(() => {
    if (!open) {
      clearTimer();
      closingRef.current = false;
      clearInlineStyles();
    }
    return () => {
      clearTimer();
      closingRef.current = false;
    };
  }, [open]);

  if (!open) return null;

  const content = (
    <div className="m-sheet-mask" style={{ zIndex }}>
      <div ref={backdropRef} className="m-sheet-backdrop" onClick={requestClose} />
      <div ref={sheetRef} className="m-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="m-sheet-grab" />
        <div className="m-sheet-head">
          <h3>{title}</h3>
          <button
            type="button"
            className="m-icon-btn"
            onClick={requestClose}
            disabled={!canDismiss}
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>
        <div className="m-sheet-body">{children}</div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}

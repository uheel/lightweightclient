import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  computeSheetKeyboardLayout,
  getKeyboardState,
  registerOpenSheet,
  subscribeKeyboardState,
  type KeyboardState,
} from "../native/keyboardInset";
import {
  m3PredictiveEase,
  usePredictiveBack,
  type BackGestureEvent,
} from "../native/predictiveBack";

const EXIT_MS = 200;
const SPRING_BACK_MS = 200;
const CURVE_EMPHASIZED_DECEL = "cubic-bezier(0.05, 0.7, 0.1, 1)";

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
  subHeader,
  tall = false,
  bodyRef,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  zIndex?: number;
  /** 设为 false 时禁止点击遮罩/关闭按钮/返回手势关闭，并在返回时给阻尼回弹提示 */
  canDismiss?: boolean;
  onBlocked?: () => void;
  /** 固定在标题栏下方、不随正文滚动的子头部区域（如搜索框与筛选栏） */
  subHeader?: ReactNode;
  /** 为搜索型长列表抽屉维持稳定高度，避免筛选结果变少时抽屉突然收缩下坠 */
  tall?: boolean;
  bodyRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const maskRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const liftRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const internalBodyRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const closingRef = useRef(false);
  const lastScaleRef = useRef<{ x: number; y: number }>({ x: 1, y: 1 });
  const onCloseRef = useRef(onClose);
  const canDismissRef = useRef(canDismiss);
  const onBlockedRef = useRef(onBlocked);
  onCloseRef.current = onClose;
  canDismissRef.current = canDismiss;
  onBlockedRef.current = onBlocked;

  function assignBodyRef(node: HTMLDivElement | null) {
    internalBodyRef.current = node;
    if (bodyRef) {
      bodyRef.current = node;
    }
  }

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
      backdrop.style.transition = `opacity ${SPRING_BACK_MS}ms ease`;
      backdrop.style.opacity = "1";
    }
    if (sheet) {
      sheet.style.transition = `transform ${SPRING_BACK_MS}ms ${CURVE_EMPHASIZED_DECEL}`;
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
      // 对齐 Material 3 BottomSheet 底部锚定阻尼缩放，纯 GPU transform 零重绘
      if (sheet) {
        const sx = 1 - eased * 0.06;
        const sy = 1 - eased * 0.1;
        lastScaleRef.current = { x: sx, y: sy };
        sheet.style.transform = `scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      }
      if (backdrop) {
        backdrop.style.opacity = (1 - eased * 0.45).toFixed(3);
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
      sheet.style.transition = `transform ${EXIT_MS}ms cubic-bezier(0.3, 0, 0.8, 0.15)`;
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
      return;
    }

    const releaseSheet = registerOpenSheet();
    const maskEl = maskRef.current;
    const liftEl = liftRef.current;
    const sheetEl = sheetRef.current;
    let cachedSheetH = sheetEl ? sheetEl.offsetHeight : 0;
    let cachedTopSafe = maskEl ? parseFloat(window.getComputedStyle(maskEl).paddingTop) || 12 : 12;
    let lastLift = -1;
    let lastBodyPad = -1;
    let prevSettledOpen = false;

    const scrollBodyInputIfNeeded = (kb: KeyboardState) => {
      const bodyEl = internalBodyRef.current;
      if (!bodyEl || kb.inset < 60) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !bodyEl.contains(active)) return;
      const vpH = maskEl?.clientHeight || document.documentElement.clientHeight || window.innerHeight || 0;
      if (vpH <= 0) return;
      const rect = active.getBoundingClientRect();
      const visibleBottom = vpH - kb.inset - 12;
      if (rect.bottom > visibleBottom) {
        active.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    };

    const applyKeyboard = (kb: KeyboardState) => {
      if (!liftEl || !maskEl) return;
      if (!kb.animating && sheetEl) {
        cachedSheetH = sheetEl.offsetHeight || cachedSheetH;
        cachedTopSafe = parseFloat(window.getComputedStyle(maskEl).paddingTop) || cachedTopSafe;
      }
      const vpH = maskEl.clientHeight || document.documentElement.clientHeight || window.innerHeight || 0;
      const layout = computeSheetKeyboardLayout({
        sheetHeight: cachedSheetH,
        viewportHeight: vpH,
        topSafePx: cachedTopSafe,
        inset: kb.inset,
        targetInset: kb.targetInset,
        sessionPeakInset: kb.sessionPeakInset,
        animating: kb.animating,
        topOffset: kb.topOffset,
      });

      if (layout.liftPx !== lastLift) {
        lastLift = layout.liftPx;
        liftEl.style.transform = layout.liftPx > 0 ? `translate3d(0, ${-layout.liftPx}px, 0)` : "";
      }
      if (layout.bodyPadPx !== lastBodyPad) {
        lastBodyPad = layout.bodyPadPx;
        if (sheetEl) {
          sheetEl.style.setProperty("--m-sheet-kb-pad", `${layout.bodyPadPx}px`);
        }
      }

      const settledOpen = kb.kbOpen && !kb.animating && kb.inset >= 60;
      if (settledOpen && !prevSettledOpen) {
        window.requestAnimationFrame(() => scrollBodyInputIfNeeded(kb));
      }
      prevSettledOpen = settledOpen;
    };

    applyKeyboard(getKeyboardState());
    const unsubKb = subscribeKeyboardState(applyKeyboard);

    const onBodyFocusIn = () => {
      const kb = getKeyboardState();
      if (kb.kbOpen && !kb.animating) {
        window.requestAnimationFrame(() => scrollBodyInputIfNeeded(kb));
      }
    };
    const bodyEl = internalBodyRef.current;
    bodyEl?.addEventListener("focusin", onBodyFocusIn);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && sheetEl) {
      ro = new ResizeObserver(() => {
        const kb = getKeyboardState();
        if (kb.animating) return;
        const nextH = sheetEl.offsetHeight;
        if (nextH > 0 && nextH !== cachedSheetH) {
          cachedSheetH = nextH;
          applyKeyboard(kb);
        }
      });
      ro.observe(sheetEl);
    }

    return () => {
      ro?.disconnect();
      bodyEl?.removeEventListener("focusin", onBodyFocusIn);
      unsubKb();
      releaseSheet();
      if (liftEl) liftEl.style.transform = "";
      if (sheetEl) sheetEl.style.removeProperty("--m-sheet-kb-pad");
      clearTimer();
      closingRef.current = false;
    };
  }, [open, tall]);

  if (!open) return null;

  const content = (
    <div ref={maskRef} className="m-sheet-mask" style={{ zIndex }}>
      <div ref={backdropRef} className="m-sheet-backdrop" onClick={requestClose} />
      <div ref={liftRef} className={`m-sheet-lift${tall ? " m-sheet-lift-tall" : ""}`}>
        <div ref={sheetRef} className={`m-sheet${tall ? " m-sheet-tall" : ""}`} onClick={(e) => e.stopPropagation()}>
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
          {subHeader && <div className="m-sheet-subhead">{subHeader}</div>}
          <div ref={assignBodyRef} className="m-sheet-body">
            {children}
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}

import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  BACK_PRIORITY,
  computeCrossActivityBackState,
  m3PredictiveEase,
  usePredictiveBack,
  type BackGestureEvent,
} from "../native/predictiveBack";

const COMMIT_UNDERLAY_MS = 280;
const COMMIT_FG_SLIDE_MS = 240;
const COMMIT_FG_ALPHA_MS = 130;
const TAP_UNDERLAY_MS = 260;
const TAP_FG_ALPHA_MS = 140;
const SPRING_BACK_MS = 200;
// Material 3 Emphasized Decelerate & Fast Alpha Out
const CURVE_EMPHASIZED_DECEL = "cubic-bezier(0.05, 0.7, 0.1, 1)";
const CURVE_FAST_ALPHA_OUT = "cubic-bezier(0.3, 0, 1, 1)";

export interface PredictiveBackSurfaceHandle {
  /** 以与原生跨页预见性返回一致的双层曲线退场动画触发返回（供左上角返回按钮调用） */
  triggerBack: () => void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function maxScrimOpacity(): number {
  if (typeof document === "undefined") return 0.16;
  return document.documentElement.dataset.theme === "dark" ? 0.28 : 0.16;
}

/**
 * 120fps 纯 GPU 合成层双层预见性返回容器（对齐 Android 15–17 AOSP DefaultCrossActivityBackAnimation）：
 * - 拖动全过程仅修改 transform 与 opacity，前景页带物理圆角水平锁定微缩至 0.90 并向对侧轻拉露出上一页；
 * - 松手提交时前景页保持当前比例向右滑移并快速淡出，底层上一页同步以 Emphasized 曲线平滑展开回全屏。
 */
export function PredictiveBackSurface({
  enabled,
  priority = BACK_PRIORITY.SUBVIEW,
  canDismiss = true,
  variant = "page",
  hasUnderlay = false,
  underlayRef,
  scrimRef,
  surfaceRef,
  onBack,
  onBlocked,
  className,
  style,
  dataRole,
  children,
}: {
  enabled: boolean;
  priority?: number;
  canDismiss?: boolean;
  variant?: "page" | "subpane";
  hasUnderlay?: boolean;
  underlayRef?: RefObject<HTMLElement | null>;
  scrimRef?: RefObject<HTMLDivElement | null>;
  surfaceRef?: RefObject<PredictiveBackSurfaceHandle | null>;
  onBack: () => void;
  onBlocked?: () => void;
  className?: string;
  style?: CSSProperties;
  dataRole?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const closingRef = useRef(false);
  const lastDirRef = useRef<1 | -1>(1);
  const lastFgTxRef = useRef(0);
  const lastFgScaleRef = useRef(1);
  const enabledRef = useRef(enabled);
  const canDismissRef = useRef(canDismiss);
  const hasUnderlayRef = useRef(hasUnderlay);
  const onBackRef = useRef(onBack);
  const onBlockedRef = useRef(onBlocked);
  enabledRef.current = enabled;
  canDismissRef.current = canDismiss;
  hasUnderlayRef.current = hasUnderlay;
  onBackRef.current = onBack;
  onBlockedRef.current = onBlocked;

  function clearTimer() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function clearInlineStyles() {
    const el = ref.current;
    if (el) {
      el.style.transition = "";
      el.style.transform = "";
      el.style.opacity = "";
      el.style.willChange = "";
      el.style.pointerEvents = "";
      el.classList.remove("m-pb-active");
    }
    const underlay = underlayRef?.current;
    if (underlay) {
      underlay.style.transition = "";
      underlay.style.transform = "";
      underlay.style.willChange = "";
    }
    const scrim = scrimRef?.current;
    if (scrim) {
      scrim.style.transition = "";
      scrim.style.opacity = "";
      scrim.style.willChange = "";
    }
    lastFgTxRef.current = 0;
    lastFgScaleRef.current = 1;
    if (variant === "page" && typeof document !== "undefined") {
      delete document.documentElement.dataset.pbActive;
    }
  }

  function applyPageProgress(progress: number, swipeEdge: 0 | 1) {
    const el = ref.current;
    if (!el) return;
    const underlay = underlayRef?.current;
    const scrim = scrimRef?.current;
    const vpW = el.clientWidth || (typeof window !== "undefined" ? window.innerWidth : 400);
    const st = computeCrossActivityBackState(progress, swipeEdge, vpW, maxScrimOpacity());

    lastFgTxRef.current = st.fgTxPx;
    lastFgScaleRef.current = st.fgScale;
    el.style.transform = `translate3d(${st.fgTxPx.toFixed(2)}px, 0, 0) scale(${st.fgScale.toFixed(4)})`;

    if (underlay) {
      underlay.style.transform = `translate3d(${st.underlayTxPx.toFixed(2)}px, 0, 0) scale(${st.underlayScale.toFixed(4)})`;
    }
    if (scrim) {
      scrim.style.opacity = st.scrimOpacity.toFixed(3);
    }
  }

  function springBack() {
    const el = ref.current;
    const underlay = underlayRef?.current;
    const scrim = scrimRef?.current;

    if (el) {
      el.style.transition = `transform ${SPRING_BACK_MS}ms ${CURVE_EMPHASIZED_DECEL}, opacity 140ms ease`;
      el.style.transform = "translate3d(0, 0, 0) scale(1)";
      el.style.opacity = "1";
    }
    if (underlay && variant === "page") {
      underlay.style.transition = `transform ${SPRING_BACK_MS}ms ${CURVE_EMPHASIZED_DECEL}`;
      underlay.style.transform = "translate3d(-32px, 0, 0) scale(0.94)";
    }
    if (scrim && variant === "page") {
      scrim.style.transition = `opacity ${SPRING_BACK_MS}ms ease`;
      scrim.style.opacity = String(maxScrimOpacity());
    }
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      clearInlineStyles();
    }, SPRING_BACK_MS + 16);
  }

  function playCommitExit(fromGesture: boolean, dir: 1 | -1) {
    const el = ref.current;
    const underlay = underlayRef?.current;
    const scrim = scrimRef?.current;
    const reduced = prefersReducedMotion();

    if (!el || reduced) {
      clearTimer();
      onBackRef.current();
      return;
    }

    closingRef.current = true;
    el.style.pointerEvents = "none";

    if (variant === "page") {
      const totalMs = fromGesture ? COMMIT_UNDERLAY_MS : TAP_UNDERLAY_MS;
      const fgSlideMs = fromGesture ? COMMIT_FG_SLIDE_MS : TAP_UNDERLAY_MS;
      const fgAlphaMs = fromGesture ? COMMIT_FG_ALPHA_MS : TAP_FG_ALPHA_MS;

      if (!fromGesture) {
        el.style.transition = "none";
        el.style.willChange = "transform, opacity";
        el.classList.add("m-pb-active");
        if (!hasUnderlayRef.current) {
          document.documentElement.dataset.pbActive = "true";
        }
        if (underlay) {
          underlay.style.transition = "none";
          underlay.style.willChange = "transform";
          underlay.style.transform = "translate3d(-32px, 0, 0) scale(0.95)";
        }
        if (scrim) {
          scrim.style.transition = "none";
          scrim.style.willChange = "opacity";
          scrim.style.opacity = String(maxScrimOpacity());
        }
        void el.offsetWidth;
      }

      // 前景页保持当前微缩比例向右平滑移出并在前 130ms 内利落淡出（对齐 AOSP DefaultCrossActivityBackAnimation）
      const exitTx = fromGesture ? lastFgTxRef.current + 96 : 56;
      const exitScale = fromGesture ? Math.min(lastFgScaleRef.current, 0.9) : 0.93;
      el.style.transition = `transform ${fgSlideMs}ms ${CURVE_EMPHASIZED_DECEL}, opacity ${fgAlphaMs}ms ${CURVE_FAST_ALPHA_OUT}`;
      el.style.transform = `translate3d(${exitTx.toFixed(1)}px, 0, 0) scale(${exitScale.toFixed(4)})`;
      el.style.opacity = "0";

      if (underlay) {
        underlay.style.transition = `transform ${totalMs}ms ${CURVE_EMPHASIZED_DECEL}`;
        underlay.style.transform = "translate3d(0, 0, 0) scale(1)";
      }
      if (scrim) {
        scrim.style.transition = `opacity ${totalMs}ms ${CURVE_EMPHASIZED_DECEL}`;
        scrim.style.opacity = "0";
      }

      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        closingRef.current = false;
        onBackRef.current();
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            if (ref.current && enabledRef.current && !closingRef.current) {
              clearInlineStyles();
            }
          });
        });
      }, totalMs);
      return;
    }

    const subMs = 200;
    el.style.transition = `transform ${subMs}ms ${CURVE_EMPHASIZED_DECEL}, opacity 130ms ${CURVE_FAST_ALPHA_OUT}`;
    el.style.transform = `translate3d(${dir * 56}px, 0, 0) scale(0.92)`;
    el.style.opacity = "0";

    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      closingRef.current = false;
      onBackRef.current();
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          if (ref.current && enabledRef.current && !closingRef.current) {
            clearInlineStyles();
          }
        });
      });
    }, subMs);
  }

  useImperativeHandle(
    surfaceRef,
    () => ({
      triggerBack() {
        if (closingRef.current) return;
        if (!canDismissRef.current) {
          onBlockedRef.current?.();
          return;
        }
        lastDirRef.current = 1;
        lastFgTxRef.current = 0;
        lastFgScaleRef.current = 1;
        playCommitExit(false, 1);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  function handleGesture(ev: BackGestureEvent) {
    if (closingRef.current) return;
    const el = ref.current;
    const underlay = underlayRef?.current;
    const scrim = scrimRef?.current;
    const reduced = prefersReducedMotion();
    const dir: 1 | -1 = ev.fromGesture ? (ev.swipeEdge === 1 ? -1 : 1) : 1;

    if (ev.phase === "start") {
      clearTimer();
      lastDirRef.current = dir;
      lastFgTxRef.current = 0;
      lastFgScaleRef.current = 1;
      if (el && !reduced) {
        el.style.transition = "none";
        el.style.willChange = "transform, opacity";
        if (variant === "page") {
          el.classList.add("m-pb-active");
          if (!hasUnderlayRef.current) {
            document.documentElement.dataset.pbActive = "true";
          }
          if (underlay && canDismissRef.current) {
            underlay.style.transition = "none";
            underlay.style.willChange = "transform";
            underlay.style.transform = "translate3d(-32px, 0, 0) scale(0.94)";
          }
          if (scrim && canDismissRef.current) {
            scrim.style.transition = "none";
            scrim.style.willChange = "opacity";
            scrim.style.opacity = String(maxScrimOpacity());
          }
          if (ev.progress > 0 && canDismissRef.current) {
            applyPageProgress(ev.progress, ev.swipeEdge);
          }
        }
      }
      return;
    }

    if (ev.phase === "progress") {
      if (!el || reduced) return;
      lastDirRef.current = dir;
      if (!canDismissRef.current) {
        const eased = m3PredictiveEase(ev.progress);
        const tx = dir * eased * 8;
        const sc = 1 - eased * 0.025;
        el.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0) scale(${sc.toFixed(4)})`;
        return;
      }
      if (variant === "page") {
        applyPageProgress(ev.progress, ev.swipeEdge);
      } else {
        const eased = m3PredictiveEase(ev.progress);
        const tx = dir * eased * 24;
        const sc = 1 - eased * 0.06;
        const op = 1 - eased * 0.18;
        el.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0) scale(${sc.toFixed(4)})`;
        el.style.opacity = op.toFixed(3);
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
      const commitDir: 1 | -1 = ev.fromGesture ? lastDirRef.current : 1;
      if (variant === "subpane" && !ev.fromGesture) {
        clearTimer();
        onBackRef.current();
        return;
      }
      playCommitExit(Boolean(ev.fromGesture), commitDir);
    }
  }

  usePredictiveBack({
    enabled,
    priority,
    onBack: () => {
      if (!canDismissRef.current) {
        onBlockedRef.current?.();
        return;
      }
      if (variant === "page") {
        playCommitExit(false, 1);
      } else {
        onBackRef.current();
      }
    },
    onGesture: handleGesture,
  });

  useLayoutEffect(() => {
    if (!enabled) {
      clearTimer();
      closingRef.current = false;
      clearInlineStyles();
    }
    return () => {
      clearTimer();
      closingRef.current = false;
      clearInlineStyles();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  return (
    <div
      ref={ref}
      className={className ? `m-pb-surface ${className}` : "m-pb-surface"}
      style={style}
      data-role={dataRole}
    >
      {children}
    </div>
  );
}

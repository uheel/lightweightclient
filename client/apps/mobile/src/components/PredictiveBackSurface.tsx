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
  m3PredictiveEase,
  usePredictiveBack,
  type BackGestureEvent,
} from "../native/predictiveBack";

const GESTURE_EXIT_MS = 210;
const TAP_EXIT_MS = 230;
const SPRING_BACK_MS = 220;
// 轻盈 Expo-Out 曲线：起手无阻滞、落点丝滑轻盈
const CURVE_LIGHT_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
const CURVE_OPACITY_OUT = "cubic-bezier(0.3, 0, 0.85, 1)";

export interface PredictiveBackSurfaceHandle {
  /** 以与预见性返回一致的双层曲线退场动画触发返回（供左上角返回按钮调用） */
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
  if (typeof document === "undefined") return 0.24;
  return document.documentElement.dataset.theme === "dark" ? 0.38 : 0.24;
}

/**
 * 120fps 纯 GPU 合成层双层预见性返回容器：
 * - 拖动全过程严格只改 transform 与 opacity（在 start 时一次性设定 32px 圆角贴合屏幕物理圆角，
 *   绝不在 progress 每帧改 border-radius，杜绝 Chromium WebView 主线程重绘与阴影重光栅卡顿）；
 * - 搭配原生 VSync 合帧直连通道，呈现 X / Pixel 级轻盈、跟手、顺滑的悬浮缩放与惯性退场体验。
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
  const startTouchYRef = useRef<number | null>(null);
  const lastTyRef = useRef(0);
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
    startTouchYRef.current = null;
    lastTyRef.current = 0;
    if (variant === "page" && typeof document !== "undefined") {
      delete document.documentElement.dataset.pbActive;
    }
  }

  function springBack() {
    const el = ref.current;
    const underlay = underlayRef?.current;
    const scrim = scrimRef?.current;

    if (el) {
      // 仅对 transform 做纯 GPU 弹性复位，不触碰 border-radius 避免重绘卡顿
      el.style.transition = `transform ${SPRING_BACK_MS}ms ${CURVE_LIGHT_OUT}, opacity 160ms ease`;
      el.style.transform = "translate3d(0, 0, 0) scale(1)";
      el.style.opacity = "1";
    }
    if (underlay && variant === "page") {
      underlay.style.transition = `transform ${SPRING_BACK_MS}ms ${CURVE_LIGHT_OUT}`;
      underlay.style.transform = "translate3d(-24px, 0, 0) scale(0.955)";
    }
    if (scrim && variant === "page") {
      scrim.style.transition = "opacity 180ms ease";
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
    const duration = fromGesture ? GESTURE_EXIT_MS : TAP_EXIT_MS;

    if (!fromGesture && variant === "page") {
      el.style.transition = "none";
      el.style.willChange = "transform, opacity";
      el.classList.add("m-pb-active");
      if (!hasUnderlayRef.current) {
        document.documentElement.dataset.pbActive = "true";
      }
      if (underlay) {
        underlay.style.transition = "none";
        underlay.style.willChange = "transform";
        underlay.style.transform = "translate3d(-24px, 0, 0) scale(0.955)";
      }
      if (scrim) {
        scrim.style.transition = "none";
        scrim.style.willChange = "opacity";
        scrim.style.opacity = String(maxScrimOpacity());
      }
      void el.offsetWidth;
    }

    const opacityMs = Math.round(duration * 0.85);
    el.style.transition = `transform ${duration}ms ${CURVE_LIGHT_OUT}, opacity ${opacityMs}ms ${CURVE_OPACITY_OUT}`;

    if (variant === "page") {
      // 顺着手指当前动量方向轻盈甩离（左滑继续向左、右滑/点击返回向右），不反向急刹，轻快干脆
      const exitX = fromGesture ? dir * 64 : 58;
      const exitScale = fromGesture ? 0.76 : 0.92;
      const exitTy = fromGesture ? lastTyRef.current : 0;
      el.style.transform = `translate3d(${exitX}%, ${exitTy.toFixed(1)}px, 0) scale(${exitScale})`;
    } else {
      el.style.transform = `translate3d(${dir * 60}px, 0, 0) scale(0.9)`;
    }
    el.style.opacity = "0";

    if (underlay && variant === "page") {
      underlay.style.transition = `transform ${duration}ms ${CURVE_LIGHT_OUT}`;
      underlay.style.transform = "translate3d(0, 0, 0) scale(1)";
    }
    if (scrim && variant === "page") {
      scrim.style.transition = `opacity ${duration}ms ${CURVE_LIGHT_OUT}`;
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
    }, duration);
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
        lastTyRef.current = 0;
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
      startTouchYRef.current = typeof ev.touchY === "number" ? ev.touchY : null;
      lastTyRef.current = 0;
      if (el && !reduced) {
        el.style.transition = "none";
        el.style.willChange = "transform, opacity";
        if (variant === "page") {
          // 一次性挂上 m-pb-active（含固定 32px 圆角与轻量立体边），后续 120fps 拖动零重绘
          el.classList.add("m-pb-active");
          if (!hasUnderlayRef.current) {
            document.documentElement.dataset.pbActive = "true";
          }
          if (underlay && canDismissRef.current) {
            underlay.style.transition = "none";
            underlay.style.willChange = "transform";
            underlay.style.transform = "translate3d(-24px, 0, 0) scale(0.955)";
          }
          if (scrim && canDismissRef.current) {
            scrim.style.transition = "none";
            scrim.style.willChange = "opacity";
            scrim.style.opacity = String(maxScrimOpacity());
          }
        }
      }
      return;
    }

    if (ev.phase === "progress") {
      if (!el || reduced) return;
      lastDirRef.current = dir;
      const eased = m3PredictiveEase(ev.progress);
      if (!canDismissRef.current) {
        const tx = dir * eased * 10;
        const sc = 1 - eased * 0.03;
        el.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0) scale(${sc.toFixed(4)})`;
        return;
      }
      if (variant === "page") {
        // 纯 GPU transform：大幅轻盈悬浮（缩至 82.5% + 横移 ±19.5% + 柔和纵向跟手）
        const txPct = dir * eased * 19.5;
        const sc = 1 - eased * 0.175;
        let ty = 0;
        if (typeof ev.touchY === "number" && startTouchYRef.current !== null) {
          const dpr = window.devicePixelRatio || 1;
          const dyCss = (ev.touchY - startTouchYRef.current) / dpr;
          ty = Math.tanh(dyCss / 140) * 28 * eased;
        }
        lastTyRef.current = ty;
        el.style.transform = `translate3d(${txPct.toFixed(2)}%, ${ty.toFixed(2)}px, 0) scale(${sc.toFixed(4)})`;

        if (underlay) {
          const uTx = -(24 - eased * 16);
          const uScale = 0.955 + eased * 0.03;
          underlay.style.transform = `translate3d(${uTx.toFixed(2)}px, 0, 0) scale(${uScale.toFixed(4)})`;
        }
        if (scrim) {
          const op = maxScrimOpacity() * (1 - eased * 0.68);
          scrim.style.opacity = op.toFixed(3);
        }
      } else {
        const tx = dir * eased * 32;
        const sc = 1 - eased * 0.07;
        const op = 1 - eased * 0.25;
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

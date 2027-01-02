export interface SheetViewportMetrics {
  layoutHeight: number;
  vvHeight?: number;
  vvOffsetTop?: number;
  vvScale?: number;
  nativeOverlap: number;
}

export interface SheetViewportInsets {
  topOffset: number;
  bottomOffset: number;
  kbOpen: boolean;
}

export interface KeyboardState {
  /** 当前实时键盘重叠高度（CSS px，动画期间逐帧变化） */
  inset: number;
  /** 当前动画的目标键盘高度（CSS px） */
  targetInset: number;
  /** 本轮键盘展开周期内的峰值高度（用于高抽屉弹出/收起全程对称等比移动） */
  sessionPeakInset: number;
  /** 是否正处于原生 IME 动画过程中 */
  animating: boolean;
  /** visualViewport 顶部偏移（iOS / 浏览器平移视口场景） */
  topOffset: number;
  /** 键盘是否处于打开或正在展开状态 */
  kbOpen: boolean;
}

export interface SheetKeyboardLayoutInput {
  sheetHeight: number;
  viewportHeight: number;
  topSafePx: number;
  inset: number;
  targetInset: number;
  sessionPeakInset: number;
  animating: boolean;
  topOffset?: number;
}

export interface SheetKeyboardLayout {
  /** 抽屉纯 GPU 向上平移距离（CSS px） */
  liftPx: number;
  /** 高抽屉正文区底部滚动补偿高度（CSS px，动画期间保持恒定避免逐帧重排） */
  bodyPadPx: number;
}

const VV_SHRINK_THRESHOLD_PX = 40;
const KB_OPEN_THRESHOLD_PX = 60;

/**
 * 计算底部抽屉避让软键盘所需的视口上下偏移量：
 * - 若 visualViewport 本身因软键盘收缩（iOS / 浏览器 / 收缩型 WebView），按 visualViewport 对齐可视区域；
 * - 否则回退到原生 Android WindowInsetsCompat.Type.ime() 与 WebView 底边的实际重叠量。
 */
export function computeSheetViewportInsets(metrics: SheetViewportMetrics): SheetViewportInsets {
  const layoutHeight = Math.max(0, metrics.layoutHeight || 0);
  const nativeOverlap = Math.max(0, Math.round((metrics.nativeOverlap || 0) * 2) / 2);
  const scale = metrics.vvScale ?? 1;
  const hasValidVv =
    typeof metrics.vvHeight === "number" &&
    metrics.vvHeight > 0 &&
    layoutHeight > 0 &&
    Math.abs(scale - 1) < 0.05;

  if (hasValidVv) {
    const vvHeight = metrics.vvHeight!;
    const vvOffsetTop = Math.max(0, metrics.vvOffsetTop ?? 0);
    const shrink = layoutHeight - vvHeight;
    if (shrink >= VV_SHRINK_THRESHOLD_PX) {
      const topOffset = Math.max(0, Math.round(vvOffsetTop));
      const bottomOffset = Math.max(0, Math.round(layoutHeight - (vvOffsetTop + vvHeight)));
      return {
        topOffset,
        bottomOffset,
        kbOpen: shrink >= KB_OPEN_THRESHOLD_PX || bottomOffset >= KB_OPEN_THRESHOLD_PX,
      };
    }
  }

  return {
    topOffset: 0,
    bottomOffset: nativeOverlap,
    kbOpen: nativeOverlap >= KB_OPEN_THRESHOLD_PX,
  };
}

/**
 * 计算单个底部抽屉在当前键盘帧下的纯 GPU 抬升量与滚动区底部补偿：
 * - 短抽屉（maxLift >= peak）：1:1 紧贴键盘上沿随动，底部补偿为 0；
 * - 高抽屉（maxLift < peak，如机构/房间搜索抽屉）：按 maxLift / peak 全程等比平滑抬升与回落，
 *   避免中途撞顶急停；底部补偿仅随目标高度切换一次，动画全程零布局重排。
 */
export function computeSheetKeyboardLayout(input: SheetKeyboardLayoutInput): SheetKeyboardLayout {
  const sheetH = Math.max(0, input.sheetHeight || 0);
  const vpH = Math.max(0, input.viewportHeight || 0);
  const topSafe = Math.max(0, input.topSafePx || 0);
  const topOff = Math.max(0, input.topOffset || 0);
  const inset = Math.max(0, input.inset || 0);
  const target = Math.max(0, input.targetInset || 0);
  const peak = Math.max(inset, target, input.sessionPeakInset || 0);

  const effectiveTop = Math.max(topSafe, topOff > 0 ? topOff + 12 : 0);
  const maxLift = Math.max(0, vpH - effectiveTop - sheetH);

  let liftPx = 0;
  if (inset > 0 && peak > 0) {
    const ratio = maxLift < peak ? maxLift / peak : 1;
    liftPx = Math.min(maxLift, inset * ratio);
  }

  // 收起动画进行中保持已有滚动底部补偿不变，待动画结束后再归零，杜绝收起首帧滚动条跳动
  const padRefKb = input.animating ? Math.max(target, peak) : inset;
  const padLift = Math.min(maxLift, padRefKb);
  const bodyPadPx = padRefKb > 0 ? Math.max(0, Math.round(padRefKb - padLift)) : 0;

  return {
    liftPx: Math.round(liftPx * 2) / 2,
    bodyPadPx,
  };
}

interface NativeKbStatePayload {
  inset?: number;
  target?: number;
  animating?: boolean;
}

declare global {
  interface Window {
    __nativeKbInset?: number;
    __nativeKbState?: NativeKbStatePayload;
    __setNativeKbInset?: (px: number) => void;
    __setNativeKbState?: (insetPx: number, targetPx: number, animatingFlag: number) => void;
  }
}

type KeyboardListener = (state: KeyboardState) => void;

const EMPTY_STATE: KeyboardState = {
  inset: 0,
  targetInset: 0,
  sessionPeakInset: 0,
  animating: false,
  topOffset: 0,
  kbOpen: false,
};

let initialized = false;
let currentState: KeyboardState = { ...EMPTY_STATE };
let openSheetCount = 0;
const listeners = new Set<KeyboardListener>();
let syncFn: (() => void) | null = null;

export function getKeyboardState(): KeyboardState {
  return currentState;
}

export function subscribeKeyboardState(listener: KeyboardListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 登记当前处于打开态的 BottomSheet，使背景 #root 在抽屉输入期间保持静止不重排 */
export function registerOpenSheet(): () => void {
  openSheetCount++;
  syncFn?.();
  return () => {
    openSheetCount = Math.max(0, openSheetCount - 1);
    syncFn?.();
  };
}

function isFocusableTextControl(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable) return true;
  if (el.tagName === "INPUT") {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return type !== "checkbox" && type !== "radio" && type !== "button" && type !== "submit" && type !== "file";
  }
  return false;
}

function scrollFocusedPageControlIntoView(kbInset: number): void {
  if (typeof document === "undefined" || kbInset < KB_OPEN_THRESHOLD_PX) return;
  const active = document.activeElement;
  if (!isFocusableTextControl(active)) return;
  if (active.closest(".m-sheet-mask")) return;
  const layoutHeight = document.documentElement.clientHeight || window.innerHeight || 0;
  if (layoutHeight <= 0) return;
  const rect = active.getBoundingClientRect();
  const visibleBottom = layoutHeight - kbInset - 16;
  if (rect.bottom > visibleBottom || rect.top < 48) {
    active.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

function normalizeHalfPx(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.round(v * 2) / 2);
}

/**
 * 初始化软键盘视口偏移同步：
 * - 实时更新 CSS 变量 --m-kb-inset / --m-kb-top / --m-kb-page-inset 与 html[data-kb-open] / [data-kb-page-open]；
 * - 通知已挂载的 BottomSheet 执行纯 GPU translate3d 抬升。
 */
export function initKeyboardInsetTracking(): void {
  if (initialized || typeof window === "undefined" || typeof document === "undefined") return;
  initialized = true;

  const initNative = window.__nativeKbState;
  let nativeOverlap = normalizeHalfPx(
    typeof initNative?.inset === "number"
      ? initNative.inset
      : typeof window.__nativeKbInset === "number"
        ? window.__nativeKbInset
        : 0,
  );
  let nativeTarget = normalizeHalfPx(
    typeof initNative?.target === "number" ? initNative.target : nativeOverlap,
  );
  let nativeAnimating = Boolean(initNative?.animating);
  let sessionPeak = Math.max(nativeOverlap, nativeTarget);

  let lastTop = -1;
  let lastBottom = -1;
  let lastPageInset = -1;
  let lastOpen: boolean | null = null;
  let lastPageOpen: boolean | null = null;
  let prevPageSettledOpen = false;

  const sync = () => {
    const root = document.documentElement;
    const layoutHeight = root.clientHeight || window.innerHeight || 0;
    const vv = window.visualViewport;
    const computed = computeSheetViewportInsets({
      layoutHeight,
      vvHeight: vv?.height,
      vvOffsetTop: vv?.offsetTop,
      vvScale: vv?.scale,
      nativeOverlap,
    });

    const usingVv =
      typeof vv?.height === "number" &&
      layoutHeight > 0 &&
      Math.abs((vv.scale ?? 1) - 1) < 0.05 &&
      layoutHeight - vv.height >= VV_SHRINK_THRESHOLD_PX;

    const inset = computed.bottomOffset;
    const animating = usingVv ? false : nativeAnimating;
    const targetInset = usingVv ? inset : nativeTarget;

    if (inset <= 0 && !animating && targetInset <= 0) {
      sessionPeak = 0;
    } else {
      sessionPeak = Math.max(sessionPeak, inset, targetInset);
    }

    const kbOpen = computed.kbOpen || targetInset >= KB_OPEN_THRESHOLD_PX;
    const pageInset = openSheetCount > 0 ? 0 : inset;
    const pageOpen = openSheetCount === 0 && kbOpen;

    if (computed.topOffset !== lastTop) {
      lastTop = computed.topOffset;
      root.style.setProperty("--m-kb-top", `${computed.topOffset}px`);
    }
    if (inset !== lastBottom) {
      lastBottom = inset;
      root.style.setProperty("--m-kb-inset", `${inset}px`);
    }
    if (pageInset !== lastPageInset) {
      lastPageInset = pageInset;
      root.style.setProperty("--m-kb-page-inset", `${pageInset}px`);
    }
    if (kbOpen !== lastOpen) {
      lastOpen = kbOpen;
      if (kbOpen) {
        root.setAttribute("data-kb-open", "true");
      } else {
        root.removeAttribute("data-kb-open");
      }
    }
    if (pageOpen !== lastPageOpen) {
      lastPageOpen = pageOpen;
      if (pageOpen) {
        root.setAttribute("data-kb-page-open", "true");
      } else {
        root.removeAttribute("data-kb-page-open");
      }
    }

    const nextState: KeyboardState = {
      inset,
      targetInset,
      sessionPeakInset: sessionPeak,
      animating,
      topOffset: computed.topOffset,
      kbOpen,
    };

    const changed =
      nextState.inset !== currentState.inset ||
      nextState.targetInset !== currentState.targetInset ||
      nextState.sessionPeakInset !== currentState.sessionPeakInset ||
      nextState.animating !== currentState.animating ||
      nextState.topOffset !== currentState.topOffset ||
      nextState.kbOpen !== currentState.kbOpen;

    currentState = nextState;
    if (changed) {
      for (const listener of listeners) {
        listener(nextState);
      }
    }

    const pageSettledOpen = pageOpen && !animating && inset >= KB_OPEN_THRESHOLD_PX;
    if (pageSettledOpen && !prevPageSettledOpen) {
      window.requestAnimationFrame(() => scrollFocusedPageControlIntoView(inset));
    }
    prevPageSettledOpen = pageSettledOpen;
  };

  syncFn = sync;

  window.__setNativeKbState = (insetPx: number, targetPx: number, animatingFlag: number) => {
    const nextInset = normalizeHalfPx(insetPx);
    const nextTarget = normalizeHalfPx(targetPx);
    const nextAnim = Boolean(animatingFlag);
    if (nextInset === nativeOverlap && nextTarget === nativeTarget && nextAnim === nativeAnimating) {
      return;
    }
    nativeOverlap = nextInset;
    nativeTarget = nextTarget;
    nativeAnimating = nextAnim;
    sync();
  };

  window.__setNativeKbInset = (px: number) => {
    const normalized = normalizeHalfPx(px);
    if (normalized === nativeOverlap && normalized === nativeTarget && !nativeAnimating) return;
    nativeOverlap = normalized;
    nativeTarget = normalized;
    nativeAnimating = false;
    sync();
  };

  document.addEventListener("focusin", () => {
    if (openSheetCount === 0 && currentState.kbOpen && !currentState.animating) {
      window.requestAnimationFrame(() => scrollFocusedPageControlIntoView(currentState.inset));
    }
  });

  window.addEventListener("resize", sync, { passive: true });
  window.visualViewport?.addEventListener("resize", sync, { passive: true });
  window.visualViewport?.addEventListener("scroll", sync, { passive: true });
  sync();
}

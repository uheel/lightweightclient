import { useEffect, useRef } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";

export type BackGesturePhase = "start" | "progress" | "commit" | "cancel";

export interface BackGestureEvent {
  phase: BackGesturePhase;
  /** 0..1 的手势进度（start/progress 有效；commit 时为 1，cancel 时为 0） */
  progress: number;
  /** 0 = 左侧边缘向内滑；1 = 右侧边缘向内滑 */
  swipeEdge: 0 | 1;
  touchX?: number;
  touchY?: number;
  /** commit 时标明是否来自跟手滑动手势（false 表示三键返回/实体键/Esc） */
  fromGesture?: boolean;
}

export interface BackHandlerRegistration {
  /**
   * 拦截优先级（越高越先响应返回）：
   * - TAB_OR_PAGE (10): 顶层 Tab / 页面切换（如登录页 → 选身份页、设备 Tab → 快配 Tab）
   * - SUBVIEW (20): 页面内二级视图（如列表 → 单房详情、快配表单/执行页 → 首页）
   * - SHEET_BASE (100+): BottomSheet 抽屉（自动沿用其 zIndex，如 100 / 120 / 130）
   * - 抽屉内部子视图：在其宿主抽屉 zIndex 上加 SHEET_INNER_OFFSET (+5)，低于更高层 Picker (120+)
   */
  priority: number;
  onGesture?: (ev: BackGestureEvent) => void;
  /** 仅在组件未通过 onGesture 自定义提交时触发，或作为非手势返回的默认动作 */
  onBack: (fromGesture: boolean) => void;
}

export const BACK_PRIORITY = {
  TAB_OR_PAGE: 10,
  SUBVIEW: 20,
  SHEET_BASE: 100,
  SHEET_INNER_OFFSET: 5,
} as const;

/**
 * 轻盈跟手缓动曲线：
 * Android 14/15 的 BackEventCompat.progress 本身已由系统做过平滑插值，
 * 这里仅施加极轻微的 1.35 次方柔化，确保全行程 1:1 跟手不发沉、后半段不发黏。
 */
export function m3PredictiveEase(progress: number): number {
  const p = Math.max(0, Math.min(1, progress));
  return 1 - Math.pow(1 - p, 1.35);
}

interface InternalEntry extends BackHandlerRegistration {
  id: number;
  order: number;
}

interface NativeBackProgressPayload {
  progress?: number;
  swipeEdge?: number;
  touchX?: number;
  touchY?: number;
}

interface PredictiveBackNativePlugin {
  setEnabled(opts: { enabled: boolean }): Promise<void>;
  getCapabilities(): Promise<{ supported: boolean; sdkInt: number }>;
}

const PredictiveBackPlugin = registerPlugin<PredictiveBackNativePlugin>("PredictiveBack");

/**
 * 优先级 + LIFO 栈式预见性返回调度器（纯 TS 可单测）：
 * - 栈空时通知原生关闭 OnBackPressedCallback，放行 Android 系统返回桌面预见动画；
 * - 栈非空时将当前手势生命周期（start/progress/commit/cancel）精确路由给栈顶条目，
 *   并在单次手势期间锁定目标，避免手势途中抖动错位。
 */
export class PredictiveBackManager {
  private entries = new Map<number, InternalEntry>();
  private nextId = 1;
  private nextOrder = 1;
  private activeGestureId: number | null = null;
  private lastSwipeEdge: 0 | 1 = 0;
  private lastNotifiedEnabled: boolean | null = null;
  private enabledListeners = new Set<(enabled: boolean) => void>();

  register(reg: BackHandlerRegistration): () => void {
    const id = this.nextId++;
    const order = this.nextOrder++;
    this.entries.set(id, { ...reg, id, order });
    this.syncEnabled();
    return () => {
      if (this.entries.delete(id)) {
        if (this.activeGestureId === id) {
          this.activeGestureId = null;
        }
        this.syncEnabled();
      }
    };
  }

  size(): number {
    return this.entries.size;
  }

  peekTop(): InternalEntry | undefined {
    let best: InternalEntry | undefined;
    for (const entry of this.entries.values()) {
      if (
        !best ||
        entry.priority > best.priority ||
        (entry.priority === best.priority && entry.order > best.order)
      ) {
        best = entry;
      }
    }
    return best;
  }

  onEnabledChange(cb: (enabled: boolean) => void): () => void {
    this.enabledListeners.add(cb);
    cb(this.entries.size > 0);
    return () => {
      this.enabledListeners.delete(cb);
    };
  }

  dispatchStart(payload: NativeBackProgressPayload): void {
    const top = this.peekTop();
    if (!top) {
      this.activeGestureId = null;
      return;
    }
    this.activeGestureId = top.id;
    const edge: 0 | 1 = payload.swipeEdge === 1 ? 1 : 0;
    this.lastSwipeEdge = edge;
    top.onGesture?.({
      phase: "start",
      progress: clamp01(payload.progress ?? 0),
      swipeEdge: edge,
      touchX: payload.touchX,
      touchY: payload.touchY,
      fromGesture: true,
    });
  }

  dispatchProgress(payload: NativeBackProgressPayload): void {
    const target = this.resolveActiveTarget(true);
    if (!target) return;
    const edge: 0 | 1 = payload.swipeEdge === 1 ? 1 : 0;
    this.lastSwipeEdge = edge;
    target.onGesture?.({
      phase: "progress",
      progress: clamp01(payload.progress ?? 0),
      swipeEdge: edge,
      touchX: payload.touchX,
      touchY: payload.touchY,
      fromGesture: true,
    });
  }

  dispatchCancel(): void {
    const target = this.resolveActiveTarget(false);
    this.activeGestureId = null;
    if (!target) return;
    target.onGesture?.({
      phase: "cancel",
      progress: 0,
      swipeEdge: this.lastSwipeEdge,
      fromGesture: true,
    });
  }

  dispatchCommit(fromGesture: boolean): boolean {
    const target = fromGesture ? this.resolveActiveTarget(true) : this.peekTop();
    this.activeGestureId = null;
    if (!target) return false;
    if (target.onGesture) {
      target.onGesture({
        phase: "commit",
        progress: 1,
        swipeEdge: this.lastSwipeEdge,
        fromGesture,
      });
    } else {
      target.onBack(fromGesture);
    }
    return true;
  }

  private resolveActiveTarget(fallbackToTop: boolean): InternalEntry | undefined {
    if (this.activeGestureId !== null) {
      const hit = this.entries.get(this.activeGestureId);
      if (hit) return hit;
    }
    if (!fallbackToTop) return undefined;
    const top = this.peekTop();
    if (top) this.activeGestureId = top.id;
    return top;
  }

  private syncEnabled(): void {
    const enabled = this.entries.size > 0;
    if (this.lastNotifiedEnabled === enabled) return;
    this.lastNotifiedEnabled = enabled;
    for (const cb of this.enabledListeners) {
      cb(enabled);
    }
  }
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export const predictiveBack = new PredictiveBackManager();

let initialized = false;

interface PredictiveBackWindow extends Window {
  /** 原生 PredictiveBackPlugin VSync 直连高速通道（0=start, 1=progress, 2=commit, 3=cancel） */
  __pb?: (phase: number, value: number, swipeEdge: number, touchY: number) => void;
}

/** 初始化原生 Android 预见性返回桥接与浏览器 Esc 降级 */
export function initPredictiveBack(): void {
  if (initialized) return;
  initialized = true;

  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android") {
    if (typeof window !== "undefined") {
      (window as PredictiveBackWindow).__pb = (phase, value, swipeEdge, touchY) => {
        if (phase === 0) {
          predictiveBack.dispatchStart({ progress: value, swipeEdge, touchY });
        } else if (phase === 1) {
          predictiveBack.dispatchProgress({ progress: value, swipeEdge, touchY });
        } else if (phase === 2) {
          predictiveBack.dispatchCommit(value >= 0.5);
        } else if (phase === 3) {
          predictiveBack.dispatchCancel();
        }
      };
    }

    predictiveBack.onEnabledChange((enabled) => {
      PredictiveBackPlugin.setEnabled({ enabled }).catch(() => {});
    });
    return;
  }

  // 浏览器开发调试模式：支持按 Escape 触发当前栈顶返回
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (predictiveBack.size() > 0) {
        e.preventDefault();
        predictiveBack.dispatchCommit(false);
      }
    });
  }
}

/**
 * 声明式订阅预见性返回栈：
 * - 回调通过 ref 保持最新引用，仅在 enabled/priority 变化时更新注册，避免手势进行中抖动。
 */
export function usePredictiveBack({
  enabled,
  priority,
  onBack,
  onGesture,
}: {
  enabled: boolean;
  priority: number;
  onBack: (fromGesture: boolean) => void;
  onGesture?: (ev: BackGestureEvent) => void;
}) {
  const onBackRef = useRef(onBack);
  const onGestureRef = useRef(onGesture);
  onBackRef.current = onBack;
  onGestureRef.current = onGesture;

  useEffect(() => {
    if (!enabled) return;
    return predictiveBack.register({
      priority,
      onBack: (fromGesture) => onBackRef.current(fromGesture),
      onGesture: onGesture ? (ev) => onGestureRef.current?.(ev) : undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, priority, Boolean(onGesture)]);
}

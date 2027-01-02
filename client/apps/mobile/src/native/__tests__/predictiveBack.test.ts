import { describe, expect, it, vi } from "vitest";
import {
  BACK_PRIORITY,
  computeCrossActivityBackState,
  m3PredictiveEase,
  PredictiveBackManager,
  type BackGestureEvent,
} from "../predictiveBack";

describe("PredictiveBackManager", () => {
  it("toggles native enabled state cleanly across 0 <-> N stack transitions", () => {
    const mgr = new PredictiveBackManager();
    const states: boolean[] = [];
    mgr.onEnabledChange((en) => states.push(en));
    expect(states).toEqual([false]);

    const off1 = mgr.register({ priority: BACK_PRIORITY.TAB_OR_PAGE, onBack: () => {} });
    expect(states).toEqual([false, true]);

    const off2 = mgr.register({ priority: BACK_PRIORITY.SHEET_BASE, onBack: () => {} });
    // 不重复触发已为 true 的通知
    expect(states).toEqual([false, true]);

    off1();
    expect(states).toEqual([false, true]);

    off2();
    expect(states).toEqual([false, true, false]);
  });

  it("dispatches to highest priority first and breaks ties by LIFO order", () => {
    const mgr = new PredictiveBackManager();
    const log: string[] = [];

    const offTab = mgr.register({ priority: BACK_PRIORITY.TAB_OR_PAGE, onBack: () => log.push("tab") });
    const offSheet1 = mgr.register({ priority: BACK_PRIORITY.SHEET_BASE, onBack: () => log.push("sheet1") });
    const offSheet2 = mgr.register({ priority: BACK_PRIORITY.SHEET_BASE, onBack: () => log.push("sheet2") });
    const offInner = mgr.register({
      priority: BACK_PRIORITY.SHEET_BASE + BACK_PRIORITY.SHEET_INNER_OFFSET,
      onBack: () => log.push("inner"),
    });
    const offOrg = mgr.register({ priority: 130, onBack: () => log.push("org") });

    mgr.dispatchCommit(false);
    offOrg();
    mgr.dispatchCommit(false);
    offInner();
    mgr.dispatchCommit(false);
    offSheet2();
    mgr.dispatchCommit(false);
    offSheet1();
    mgr.dispatchCommit(false);
    offTab();

    expect(log).toEqual(["org", "inner", "sheet2", "sheet1", "tab"]);
    expect(mgr.dispatchCommit(false)).toBe(false);
  });

  it("routes start/progress/cancel/commit gesture events and locks target during an active drag", () => {
    const mgr = new PredictiveBackManager();
    const eventsA: BackGestureEvent[] = [];
    const eventsB: BackGestureEvent[] = [];

    mgr.register({
      priority: BACK_PRIORITY.SHEET_BASE,
      onBack: () => {},
      onGesture: (ev) => eventsA.push(ev),
    });

    mgr.dispatchStart({ progress: 0, swipeEdge: 1, touchX: 390, touchY: 500 });
    // 手势中途新注册低优先级条目，不应抢占正在拖动的栈顶
    mgr.register({
      priority: BACK_PRIORITY.SUBVIEW,
      onBack: () => {},
      onGesture: (ev) => eventsB.push(ev),
    });
    mgr.dispatchProgress({ progress: 0.45, swipeEdge: 1 });
    mgr.dispatchCancel();

    expect(eventsA.map((e) => [e.phase, e.progress, e.swipeEdge])).toEqual([
      ["start", 0, 1],
      ["progress", 0.45, 1],
      ["cancel", 0, 1],
    ]);
    expect(eventsB).toHaveLength(0);

    // 下一轮完整提交手势
    mgr.dispatchStart({ progress: 0.05, swipeEdge: 0 });
    mgr.dispatchProgress({ progress: 0.8, swipeEdge: 0 });
    mgr.dispatchCommit(true);

    expect(eventsA.slice(3).map((e) => [e.phase, e.progress, e.swipeEdge, e.fromGesture])).toEqual([
      ["start", 0.05, 0, true],
      ["progress", 0.8, 0, true],
      ["commit", 1, 0, true],
    ]);
  });

  it("handles 3-button back tap (commit without prior start) with fromGesture=false", () => {
    const mgr = new PredictiveBackManager();
    const onBack = vi.fn();
    const onGesture = vi.fn();

    mgr.register({ priority: BACK_PRIORITY.SUBVIEW, onBack });
    expect(mgr.dispatchCommit(false)).toBe(true);
    expect(onBack).toHaveBeenCalledWith(false);

    mgr.register({ priority: BACK_PRIORITY.SHEET_BASE, onBack: () => {}, onGesture });
    expect(mgr.dispatchCommit(false)).toBe(true);
    expect(onGesture).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "commit", progress: 1, fromGesture: false }),
    );
  });

  it("safely ignores cancel if the active gesture target unmounts mid-drag", () => {
    const mgr = new PredictiveBackManager();
    const events: BackGestureEvent[] = [];
    const off = mgr.register({
      priority: BACK_PRIORITY.SHEET_BASE,
      onBack: () => {},
      onGesture: (ev) => events.push(ev),
    });

    mgr.dispatchStart({ progress: 0, swipeEdge: 0 });
    off();
    expect(() => mgr.dispatchCancel()).not.toThrow();
    expect(events).toHaveLength(1);
    expect(mgr.size()).toBe(0);
  });

  it("computes clamped AOSP BACK_GESTURE cubic-bezier(0.1, 0.1, 0, 1) ease curve", () => {
    expect(m3PredictiveEase(-0.5)).toBe(0);
    expect(m3PredictiveEase(0)).toBe(0);
    expect(m3PredictiveEase(1)).toBe(1);
    expect(m3PredictiveEase(2)).toBe(1);
    // BACK_GESTURE 曲线在前半段即快速建立视觉响应，中点约 0.89~0.90，后半段柔和阻尼
    expect(m3PredictiveEase(0.1625)).toBeCloseTo(0.5375, 2);
    expect(m3PredictiveEase(0.5)).toBeGreaterThan(0.86);
    expect(m3PredictiveEase(0.5)).toBeLessThan(0.92);
    expect(m3PredictiveEase(0.25)).toBeLessThan(m3PredictiveEase(0.5));
    expect(m3PredictiveEase(0.5)).toBeLessThan(m3PredictiveEase(0.75));
  });

  it("computes AOSP DefaultCrossActivityBackAnimation transforms symmetrically for left and right edges", () => {
    const start = computeCrossActivityBackState(0, 0, 412, 0.16);
    expect(start.fgScale).toBe(1);
    expect(start.fgTxPx).toBe(0);
    expect(start.underlayScale).toBe(0.94);
    expect(start.underlayTxPx).toBe(-32);
    expect(start.scrimOpacity).toBeCloseTo(0.16, 4);

    const fullLeft = computeCrossActivityBackState(1, 0, 412, 0.16);
    const fullRight = computeCrossActivityBackState(1, 1, 412, 0.16);
    expect(fullLeft.fgScale).toBeCloseTo(0.9, 4);
    expect(fullRight.fgScale).toBeCloseTo(0.9, 4);
    // 412 * 0.05 - 8 = 12.6px，左右起滑严格对称
    expect(fullLeft.fgTxPx).toBeCloseTo(12.6, 2);
    expect(fullRight.fgTxPx).toBeCloseTo(-12.6, 2);
    expect(fullLeft.underlayScale).toBeCloseTo(0.965, 4);
    expect(fullLeft.underlayTxPx).toBeCloseTo(-16, 2);
    expect(fullLeft.scrimOpacity).toBeCloseTo(0.16 * 0.45, 4);
  });
});

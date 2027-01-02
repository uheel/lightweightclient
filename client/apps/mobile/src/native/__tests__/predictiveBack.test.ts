import { describe, expect, it, vi } from "vitest";
import {
  BACK_PRIORITY,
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

  it("computes clamped lightweight responsive predictive ease curve", () => {
    expect(m3PredictiveEase(-0.5)).toBe(0);
    expect(m3PredictiveEase(0)).toBe(0);
    expect(m3PredictiveEase(1)).toBe(1);
    expect(m3PredictiveEase(2)).toBe(1);
    // 轻度减速曲线在中点略高于线性 0.5（~0.61），保证全行程跟手不发黏
    expect(m3PredictiveEase(0.5)).toBeGreaterThan(0.55);
    expect(m3PredictiveEase(0.5)).toBeLessThan(0.7);
    expect(m3PredictiveEase(0.25)).toBeLessThan(m3PredictiveEase(0.5));
  });
});

import { describe, expect, it } from "vitest";
import { computeSheetKeyboardLayout, computeSheetViewportInsets } from "../keyboardInset";

describe("computeSheetViewportInsets", () => {
  it("uses native IME overlap on Android 15 edge-to-edge when visualViewport does not shrink", () => {
    expect(
      computeSheetViewportInsets({
        layoutHeight: 850,
        vvHeight: 850,
        vvOffsetTop: 0,
        vvScale: 1,
        nativeOverlap: 340,
      }),
    ).toEqual({ topOffset: 0, bottomOffset: 340, kbOpen: true });
  });

  it("avoids double-counting on Android 8-14 adjustResize when WebView already shrank", () => {
    expect(
      computeSheetViewportInsets({
        layoutHeight: 510,
        vvHeight: 510,
        vvOffsetTop: 0,
        vvScale: 1,
        nativeOverlap: 0,
      }),
    ).toEqual({ topOffset: 0, bottomOffset: 0, kbOpen: false });
  });

  it("uses visualViewport shrink when visualViewport responds to soft keyboard", () => {
    expect(
      computeSheetViewportInsets({
        layoutHeight: 850,
        vvHeight: 510,
        vvOffsetTop: 0,
        vvScale: 1,
        nativeOverlap: 340,
      }),
    ).toEqual({ topOffset: 0, bottomOffset: 340, kbOpen: true });
  });

  it("aligns topOffset and bottomOffset when visualViewport shrinks and pans downward", () => {
    expect(
      computeSheetViewportInsets({
        layoutHeight: 850,
        vvHeight: 510,
        vvOffsetTop: 100,
        vvScale: 1,
        nativeOverlap: 340,
      }),
    ).toEqual({ topOffset: 100, bottomOffset: 240, kbOpen: true });
  });

  it("returns zero offsets when keyboard is closed", () => {
    expect(
      computeSheetViewportInsets({
        layoutHeight: 850,
        vvHeight: 850,
        vvOffsetTop: 0,
        vvScale: 1,
        nativeOverlap: 0,
      }),
    ).toEqual({ topOffset: 0, bottomOffset: 0, kbOpen: false });
  });
});

describe("computeSheetKeyboardLayout", () => {
  it("lifts tall sheets proportionally across the full open/close trajectory without hitting the ceiling mid-way", () => {
    // 915px viewport, 56px topSafe, 695px tall sheet => maxLift = 164px, final keyboard = 340px
    const startOpen = computeSheetKeyboardLayout({
      sheetHeight: 695,
      viewportHeight: 915,
      topSafePx: 56,
      inset: 0,
      targetInset: 340,
      sessionPeakInset: 340,
      animating: true,
    });
    expect(startOpen).toEqual({ liftPx: 0, bodyPadPx: 176 });

    const midOpen = computeSheetKeyboardLayout({
      sheetHeight: 695,
      viewportHeight: 915,
      topSafePx: 56,
      inset: 170,
      targetInset: 340,
      sessionPeakInset: 340,
      animating: true,
    });
    expect(midOpen).toEqual({ liftPx: 82, bodyPadPx: 176 });

    const endOpen = computeSheetKeyboardLayout({
      sheetHeight: 695,
      viewportHeight: 915,
      topSafePx: 56,
      inset: 340,
      targetInset: 340,
      sessionPeakInset: 340,
      animating: false,
    });
    expect(endOpen).toEqual({ liftPx: 164, bodyPadPx: 176 });

    // 收起动画中保持对称轨迹与恒定 bodyPadPx，待动画结束后归零
    const midClose = computeSheetKeyboardLayout({
      sheetHeight: 695,
      viewportHeight: 915,
      topSafePx: 56,
      inset: 170,
      targetInset: 0,
      sessionPeakInset: 340,
      animating: true,
    });
    expect(midClose).toEqual({ liftPx: 82, bodyPadPx: 176 });

    const endClose = computeSheetKeyboardLayout({
      sheetHeight: 695,
      viewportHeight: 915,
      topSafePx: 56,
      inset: 0,
      targetInset: 0,
      sessionPeakInset: 0,
      animating: false,
    });
    expect(endClose).toEqual({ liftPx: 0, bodyPadPx: 0 });
  });

  it("tracks the keyboard 1:1 with zero scroll padding for short sheets", () => {
    const mid = computeSheetKeyboardLayout({
      sheetHeight: 350,
      viewportHeight: 915,
      topSafePx: 56,
      inset: 185.5,
      targetInset: 340,
      sessionPeakInset: 340,
      animating: true,
    });
    expect(mid).toEqual({ liftPx: 185.5, bodyPadPx: 0 });

    const full = computeSheetKeyboardLayout({
      sheetHeight: 350,
      viewportHeight: 915,
      topSafePx: 56,
      inset: 340,
      targetInset: 340,
      sessionPeakInset: 340,
      animating: false,
    });
    expect(full).toEqual({ liftPx: 340, bodyPadPx: 0 });
  });
});

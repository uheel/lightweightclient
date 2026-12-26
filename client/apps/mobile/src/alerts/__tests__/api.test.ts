import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PLATFORM_TIME_ZONE,
  resetServerClock,
  setPlatformTimeZone,
  syncPlatformTimeState,
} from "@radar/core/runtime";
import { alertShortTime, formatAlertAge } from "../api";

describe("mobile alert time helpers (platform timezone & clock)", () => {
  afterEach(() => {
    setPlatformTimeZone(DEFAULT_PLATFORM_TIME_ZONE);
    resetServerClock();
  });

  it("computes alert elapsed duration in Asia/Shanghai regardless of host timezone", () => {
    setPlatformTimeZone("Asia/Shanghai");
    // 2026-12-27 03:56:46 UTC+8 == 2026-12-26T19:56:46Z (same instant as 2026-12-26 11:56:46 PST)
    const nowUtc = Date.parse("2026-12-26T19:56:46Z");
    expect(formatAlertAge("2026-12-27 03:56:00", nowUtc)).toBe("46秒");
    expect(formatAlertAge("2026-12-27 03:46:46", nowUtc)).toBe("10分钟");
    expect(formatAlertAge("2026-12-26 20:26:46", nowUtc)).toBe("7小时30分");
    expect(formatAlertAge("2026-12-25 03:56:46", nowUtc)).toBe("2天");
  });

  it("follows switched organization timezone (e.g. Asia/Tokyo, Australia/Sydney, America/Los_Angeles)", () => {
    const nowUtc = Date.parse("2026-12-26T19:56:46Z");

    setPlatformTimeZone("Asia/Tokyo"); // UTC+9 -> 2026-12-27 04:56:46
    expect(formatAlertAge("2026-12-27 04:41:46", nowUtc)).toBe("15分钟");

    setPlatformTimeZone("Australia/Sydney"); // AEDT UTC+11 in Dec -> 2026-12-27 06:56:46
    expect(formatAlertAge("2026-12-27 06:26:46", nowUtc)).toBe("30分钟");

    setPlatformTimeZone("America/Los_Angeles"); // PST UTC-8 -> 2026-12-26 11:56:46
    expect(formatAlertAge("2026-12-26 11:51:46", nowUtc)).toBe("5分钟");
  });

  it("uses synced server clock when nowMs is omitted", () => {
    syncPlatformTimeState({
      timeZone: "Asia/Shanghai",
      serverNow: Date.parse("2026-12-26T19:56:46Z"),
    });
    expect(formatAlertAge("2026-12-27 03:44:46")).toBe("12分钟");
  });

  it("handles .NET high-precision fractional seconds without falling back to local timezone", () => {
    setPlatformTimeZone("Asia/Shanghai");
    expect(formatAlertAge("2026-12-27 03:50:46.1234567", Date.parse("2026-12-26T19:56:46.000Z"))).toBe("5分钟");
    expect(formatAlertAge("2026-12-27 03:50:46.1234567", Date.parse("2026-12-26T19:56:46.200Z"))).toBe("6分钟");
  });

  it("formats short alert time against platform date rather than device local date", () => {
    setPlatformTimeZone("Asia/Shanghai");
    const nowUtc = Date.parse("2026-12-26T19:56:46Z"); // 2026-12-27 in Shanghai, 2026-12-26 in PST
    expect(alertShortTime("2026-12-27 03:45:00", nowUtc)).toBe("03:45");
    expect(alertShortTime("2026-12-26 23:45:00", nowUtc)).toBe("12-26 23:45");
  });
});

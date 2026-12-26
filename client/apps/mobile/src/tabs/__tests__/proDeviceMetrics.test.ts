import { describe, expect, it } from "vitest";
import type { LiveData } from "@radar/core/runtime";
import { deriveDeviceTelemetry } from "../proDeviceMetrics";

const NOW = 1_700_000_100_000;

describe("deriveDeviceTelemetry", () => {
  it("derives in-bed deep sleep with vitals", () => {
    const live: LiveData = {
      online: true,
      presence: 1,
      posture: 6,
      heartRate: 62,
      respiratoryRate: 14,
      sleepStatus: 2,
      vitalsAt: NOW - 3_000,
      updatedAt: NOW - 1_000,
    };
    const tm = deriveDeviceTelemetry({ isOnline: true }, live, NOW);
    expect(tm.online).toBe(true);
    expect(tm.stateCls).toBe("bed");
    expect(tm.badgeText).toBe("在床");
    expect(tm.heartRate).toBe(62);
    expect(tm.respiratoryRate).toBe(14);
    expect(tm.presence).toEqual({ kind: "present", label: "有人", targets: undefined });
    expect(tm.bed).toEqual({ kind: "in", label: "在床", duration: undefined });
    expect(tm.posture).toEqual({ label: "在床", alarm: false });
    expect(tm.sleep).toEqual({ kind: "deep", label: "深睡" });
  });

  it("highlights breath fast and awake sitting up in bed", () => {
    const live: LiveData = {
      online: true,
      presence: 1,
      posture: 9,
      heartRate: 94,
      respiratoryRate: 26,
      breathStatus: 2,
      sleepStatus: 3,
      vitalsAt: NOW - 2_000,
      updatedAt: NOW - 1_000,
    };
    const tm = deriveDeviceTelemetry({ isOnline: true }, live, NOW);
    expect(tm.badgeText).toBe("床上坐起");
    expect(tm.isBed).toBe(true);
    expect(tm.isAlarm).toBe(false);
    expect(tm.breathIssue).toEqual({ text: "呼吸偏快", level: "warn" });
    expect(tm.sleep).toEqual({ kind: "awake", label: "清醒" });
    expect(tm.posture).toEqual({ label: "床上坐起", alarm: false });
  });

  it("triggers alarm on breath pause", () => {
    const live: LiveData = {
      online: true,
      presence: 1,
      heartRate: 58,
      respiratoryRate: 4,
      breathStatus: 3,
      sleepStatus: 1,
      vitalsAt: NOW - 1_000,
      updatedAt: NOW - 1_000,
    };
    const tm = deriveDeviceTelemetry({ isOnline: true }, live, NOW);
    expect(tm.isAlarm).toBe(true);
    expect(tm.stateCls).toBe("alarm");
    expect(tm.badgeText).toBe("呼吸暂停");
    expect(tm.breathIssue).toEqual({ text: "呼吸暂停", level: "bad" });
    expect(tm.sleep).toEqual({ kind: "light", label: "浅睡" });
  });

  it("clears stale vitals and sleep stage when out of bed walking", () => {
    const live: LiveData = {
      online: true,
      presence: 1,
      targets: 2,
      posture: 1,
      heartRate: 68,
      respiratoryRate: 16,
      sleepStatus: 2,
      outOfBedMinutes: 18,
      vitalsAt: NOW - 120_000,
      updatedAt: NOW - 2_000,
    };
    const tm = deriveDeviceTelemetry({ isOnline: true }, live, NOW);
    expect(tm.isBed).toBe(false);
    expect(tm.stateCls).toBe("ok");
    expect(tm.heartRate).toBeUndefined();
    expect(tm.respiratoryRate).toBeUndefined();
    expect(tm.sleep).toEqual({});
    expect(tm.presence).toEqual({ kind: "present", label: "有人", targets: 2 });
    expect(tm.bed).toEqual({ kind: "out", label: "离床", duration: "18分" });
    expect(tm.posture).toEqual({ label: "行走", alarm: false });
  });

  it("handles suspected fall alarm", () => {
    const live: LiveData = {
      online: true,
      presence: 1,
      posture: 2,
      vitalsAt: NOW - 180_000,
      updatedAt: NOW - 1_000,
    };
    const tm = deriveDeviceTelemetry({ isOnline: true }, live, NOW);
    expect(tm.isAlarm).toBe(true);
    expect(tm.stateCls).toBe("alarm");
    expect(tm.badgeText).toBe("疑似跌倒");
    expect(tm.posture).toEqual({ label: "疑似跌倒", alarm: true });
    expect(tm.bed.kind).toBe("out");
    expect(tm.sleep).toEqual({});
  });

  it("handles empty room and offline fallback cleanly", () => {
    const emptyLive: LiveData = {
      online: true,
      presence: 0,
      updatedAt: NOW - 1_000,
    };
    const emptyTm = deriveDeviceTelemetry({ isOnline: true }, emptyLive, NOW);
    expect(emptyTm.stateCls).toBe("empty");
    expect(emptyTm.presence).toEqual({ kind: "empty", label: "无人", targets: undefined });
    expect(emptyTm.bed).toEqual({ kind: "out", label: "离床", duration: undefined });
    expect(emptyTm.posture).toEqual({ label: undefined, alarm: false });
    expect(emptyTm.sleep).toEqual({});

    const offlineTm = deriveDeviceTelemetry({ isOnline: false }, undefined, NOW);
    expect(offlineTm.online).toBe(false);
    expect(offlineTm.stateCls).toBe("offline");
    expect(offlineTm.presence.label).toBe("离线");
    expect(offlineTm.bed.label).toBe("—");
    expect(offlineTm.sleep).toEqual({});
  });
});

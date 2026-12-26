import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  getAll: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}));

vi.mock("@radar/core/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@radar/core/runtime")>();
  return {
    ...actual,
    api: apiMocks,
    session: {
      ...actual.session,
      get: () => ({ orgId: "org-1", orgName: "测试机构" }),
    },
    getOrgTree: vi.fn().mockResolvedValue([]),
  };
});

import {
  DEFAULT_TTS_TEMPLATE,
  ensureTtsVoiceMessage,
  renderTtsVoiceMessage,
  resolveTtsAlertName,
  TTS_MAX_LENGTH,
  TTS_PHONE,
} from "../api/alertType";
import { isUltraTtsType, supportsTts } from "../api/device";
import { ALERT_TYPE_IDS } from "../scenes/catalog";
import { collectTtsTargets, initialTasks, runAutoSetup, type SetupPlanInput, type TaskState } from "../setup/engine";
import { buildPresetConfig, SCENE_PRESETS } from "../setup/presets";

beforeEach(() => {
  apiMocks.get.mockReset();
  apiMocks.getAll.mockReset();
  apiMocks.getAll.mockImplementation((...args: unknown[]) => apiMocks.get(...args));
  apiMocks.post.mockReset();
  apiMocks.put.mockReset();
  apiMocks.del.mockReset();
});

describe("renderTtsVoiceMessage & resolveTtsAlertName", () => {
  it("renders standard platform format when template is omitted or blank", () => {
    expect(renderTtsVoiceMessage(undefined, "跌倒告警")).toBe("#DeviceName# 发生跌倒告警，请及时处理。");
    expect(renderTtsVoiceMessage("   ", "离床告警")).toBe("#DeviceName# 发生离床告警，请及时处理。");
    expect(renderTtsVoiceMessage(DEFAULT_TTS_TEMPLATE, "")).toBe("#DeviceName# 发生告警，请及时处理。");
  });

  it("renders custom templates with #AlertName# and platform variables", () => {
    const tpl = "#BuildingName##FloorName##RoomName# #MemberName# 发生#alertname#，请立即查看！";
    expect(renderTtsVoiceMessage(tpl, "跌倒告警")).toBe("#BuildingName##FloorName##RoomName# #MemberName# 发生跌倒告警，请立即查看！");
    expect(renderTtsVoiceMessage(tpl, "离床告警")).toBe("#BuildingName##FloorName##RoomName# #MemberName# 发生离床告警，请立即查看！");
  });

  it("preserves custom templates without #AlertName# and clamps to TTS_MAX_LENGTH", () => {
    expect(renderTtsVoiceMessage("#RoomName# 出现紧急情况，请速查看。", "跌倒告警")).toBe("#RoomName# 出现紧急情况，请速查看。");
    const longTpl = "A".repeat(TTS_MAX_LENGTH + 50);
    expect(renderTtsVoiceMessage(longTpl, "跌倒告警")).toHaveLength(TTS_MAX_LENGTH);
  });

  it("resolves alert name in priority order: platform list > built-in catalog > fallback > 告警", () => {
    const platformTypes = [{ id: ALERT_TYPE_IDS.fall, alertTypeName: "跌倒确认告警", alertTypeGroup: 1 }];
    expect(resolveTtsAlertName(ALERT_TYPE_IDS.fall, platformTypes, "跌倒")).toBe("跌倒确认告警");
    expect(resolveTtsAlertName(ALERT_TYPE_IDS.leaveBed, platformTypes, "自定义离床")).toBe("离床告警");
    expect(resolveTtsAlertName("custom-uuid", platformTypes, "特殊规则")).toBe("特殊规则");
    expect(resolveTtsAlertName("custom-uuid", platformTypes)).toBe("告警");
  });
});

describe("isUltraTtsType & supportsTts", () => {
  it("recognizes Ultra 12/13/15 as fallback TTS types", () => {
    expect(isUltraTtsType(12)).toBe(true);
    expect(isUltraTtsType(13)).toBe(true);
    expect(isUltraTtsType(15)).toBe(true);
    expect(isUltraTtsType(6)).toBe(false);
    expect(isUltraTtsType(undefined)).toBe(false);
  });

  it("checks property dictionary for tts-phone and falls back safely on error", async () => {
    apiMocks.get.mockImplementation(async (path: string, opts?: { params?: Record<string, unknown> }) => {
      if (path === "/api/device-type-property/list" && opts?.params?.deviceTypeCode === 15) {
        return { data: [{ propertyName: TTS_PHONE, title: "语音留言电话" }] };
      }
      if (path === "/api/device-type-property/property-groups") {
        return { data: [] };
      }
      throw new Error("network error");
    });

    expect(await supportsTts(15)).toBe(true);
    // Network failure falls back to known Ultra types (12/13/15)
    expect(await supportsTts(12)).toBe(true);
    expect(await supportsTts(99)).toBe(false);
  });
});

describe("collectTtsTargets & initialTasks", () => {
  it("collects compatible enabled alarm alertTypeIds for offline Ultra 13 without duplicates", () => {
    const cfg = buildPresetConfig({
      preset: "bedroom",
      roomWidthM: 3.6,
      roomLongM: 4.0,
      installType: 1,
      installDirection: 1,
      installHeight: 2.2,
      workingType: 15,
    });
    const alarms = SCENE_PRESETS.bedroom.alarms.map((item) => ({ item, enabled: item.defaultOn }));
    const targets = collectTtsTargets({
      alarms,
      deviceType: 13,
      workingType: 15,
      zones: cfg.ranges?.map((z, idx) => ({ index: z.index ?? idx, type: z.type, text: z.text, spaceType: z.spaceType })),
      hasZones: true,
      customScenes: [
        {
          sceneName: "重复跌倒",
          actions: [{ type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.fall }],
        },
        {
          sceneName: "房间滞留",
          actions: [{ type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.overstay }],
        },
      ],
    });

    const ids = targets.map((t) => t.alertTypeId);
    expect(ids).toEqual([ALERT_TYPE_IDS.fall, ALERT_TYPE_IDS.leaveBed, ALERT_TYPE_IDS.overstay]);
  });

  it("includes call task when enabling TTS or disabling previous TTS, omits for untouched none", () => {
    const base: SetupPlanInput = {
      orgId: "org-1",
      deviceMode: "existing",
      sn: "01513CDC7570C50D",
      deviceName: "302雷达",
      deviceType: 13,
      online: false,
      roomMode: "existing",
      roomId: "room-1",
      roomWidthM: 3.6,
      roomLongM: 4.0,
      createBedIfMissing: false,
      preset: "bedroom",
      installArea: SCENE_PRESETS.bedroom.installArea,
      alarms: [],
      call: { mode: "none" },
      member: { enabled: false, realName: "", phoneNumber: "" },
    };

    expect(initialTasks(base).some((t) => t.key === "call")).toBe(false);
    expect(initialTasks({ ...base, call: { mode: "tts", phone: "13800138000" } }).find((t) => t.key === "call")?.title).toBe(
      "配置语音留言电话与文案",
    );
    expect(initialTasks({ ...base, call: { mode: "none", disableTts: true } }).find((t) => t.key === "call")?.title).toBe(
      "关闭语音留言设置",
    );
  });
});

describe("ensureTtsVoiceMessage", () => {
  it("auto-fills platform-format message when org has no config yet", async () => {
    apiMocks.get.mockResolvedValueOnce({ data: null });
    apiMocks.put.mockResolvedValueOnce({ data: true });

    const res = await ensureTtsVoiceMessage(ALERT_TYPE_IDS.fall, { orgId: "org-1" }, { alertName: "跌倒告警" });
    expect(res).toEqual({
      alertTypeId: ALERT_TYPE_IDS.fall,
      alertName: "跌倒告警",
      content: "#DeviceName# 发生跌倒告警，请及时处理。",
      action: "enabled_with_generated",
    });
    expect(apiMocks.put).toHaveBeenCalledWith(
      "/api/alert-type/config",
      {
        alertTypeId: ALERT_TYPE_IDS.fall,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "#DeviceName# 发生跌倒告警，请及时处理。",
      },
      { org: undefined },
    );
  });

  it("repairs previously-enabled alert type whose content was left empty", async () => {
    apiMocks.get.mockResolvedValueOnce({
      data: {
        alertTypeId: ALERT_TYPE_IDS.leaveBed,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "   ",
        ttsVoiceMessageReceivers: ["legacy"],
        enableSettings: true,
      },
    });
    apiMocks.put.mockResolvedValueOnce({ data: true });

    const res = await ensureTtsVoiceMessage(ALERT_TYPE_IDS.leaveBed, { orgId: "org-1" }, { alertName: "离床告警" });
    expect(res.action).toBe("enabled_with_generated");
    expect(res.content).toBe("#DeviceName# 发生离床告警，请及时处理。");
    expect(apiMocks.put).toHaveBeenCalledWith(
      "/api/alert-type/config",
      {
        alertTypeId: ALERT_TYPE_IDS.leaveBed,
        enableSettings: true,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "#DeviceName# 发生离床告警，请及时处理。",
      },
      { org: undefined },
    );
  });

  it("preserves existing non-empty org content when no customTemplate is supplied", async () => {
    apiMocks.get.mockResolvedValueOnce({
      data: {
        alertTypeId: ALERT_TYPE_IDS.fall,
        enableTtsVoiceMessage: false,
        ttsVoiceMessageContent: "#RoomName##MemberName#摔倒了，请立即救助。",
      },
    });
    apiMocks.put.mockResolvedValueOnce({ data: true });

    const res = await ensureTtsVoiceMessage(ALERT_TYPE_IDS.fall, { orgId: "org-1" }, { alertName: "跌倒告警" });
    expect(res.action).toBe("enabled_kept_existing");
    expect(res.content).toBe("#RoomName##MemberName#摔倒了，请立即救助。");
    expect(apiMocks.put).toHaveBeenCalledWith(
      "/api/alert-type/config",
      {
        alertTypeId: ALERT_TYPE_IDS.fall,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "#RoomName##MemberName#摔倒了，请立即救助。",
      },
      { org: undefined },
    );
  });

  it("skips PUT when already enabled with non-empty content and no custom override", async () => {
    apiMocks.get.mockResolvedValueOnce({
      data: {
        alertTypeId: ALERT_TYPE_IDS.fall,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "#DeviceName# 发生跌倒告警，请及时处理。",
      },
    });

    const res = await ensureTtsVoiceMessage(ALERT_TYPE_IDS.fall, { orgId: "org-1" }, { alertName: "跌倒告警" });
    expect(res.action).toBe("already_ready");
    expect(apiMocks.put).not.toHaveBeenCalled();
  });

  it("writes rendered custom template when explicitly supplied and strips receivers", async () => {
    apiMocks.get.mockResolvedValueOnce({
      data: {
        alertTypeId: ALERT_TYPE_IDS.fall,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "旧文案",
        ttsVoiceMessageReceivers: ["x"],
      },
    });
    apiMocks.put.mockResolvedValueOnce({ data: true });

    const res = await ensureTtsVoiceMessage(ALERT_TYPE_IDS.fall, { orgId: "org-1" }, {
      alertName: "跌倒告警",
      customTemplate: "#BuildingName##RoomName# #DeviceName# 触发#AlertName#",
    });
    expect(res.action).toBe("enabled_with_custom");
    expect(res.content).toBe("#BuildingName##RoomName# #DeviceName# 触发跌倒告警");
    expect(apiMocks.put).toHaveBeenCalledWith(
      "/api/alert-type/config",
      {
        alertTypeId: ALERT_TYPE_IDS.fall,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "#BuildingName##RoomName# #DeviceName# 触发跌倒告警",
      },
      { org: undefined },
    );
  });
});

describe("runAutoSetup TTS flows (offline enable, warn on permission failure, saveOnly disable)", () => {
  function setupCommonPlatformMocks(opts: { storedTtsPhone?: string; alertTypePutError?: Error } = {}) {
    apiMocks.get.mockImplementation(async (path: string, req?: { params?: Record<string, unknown> }) => {
      if (path === "/api/building/pages") return { data: [{ id: "b1", buildingName: "1号楼" }] };
      if (path === "/api/floor/pages") return { data: [{ id: "f1", buildingId: "b1", floorName: "1楼", floorNumber: 1 }] };
      if (path === "/api/room/pages") return { data: [{ id: "r1", buildingId: "b1", floorId: "f1", roomName: "302", roomWidth: 3.6, roomLong: 4.0 }] };
      if (path === "/api/bed/pages") return { data: [{ id: "bed1", roomId: "r1", bedName: "1号床" }] };
      if (path === "/api/room/get-design-data") return { data: { roomStyle: { width: 360, height: 400 }, elements: [] } };
      if (path === "/api/device-property/property-schema-values") return { data: { values: {} } };
      if (path === "/api/device-property/raw-values") {
        return {
          data: opts.storedTtsPhone ? [{ propertyName: TTS_PHONE, stringValue: opts.storedTtsPhone }] : [],
        };
      }
      if (path === "/api/device-scene/scene") return { data: [] };
      if (path === "/api/alert-type/pages") {
        return {
          data: [
            { id: ALERT_TYPE_IDS.fall, alertTypeName: "跌倒告警", alertTypeGroup: 1 },
            { id: ALERT_TYPE_IDS.leaveBed, alertTypeName: "离床告警", alertTypeGroup: 1 },
          ],
        };
      }
      if (path === "/api/alert-type/config") {
        return { data: { alertTypeId: req?.params?.alertTypeId } };
      }
      if (path === "/api/device-type-property/list") {
        return { data: [{ propertyName: TTS_PHONE, title: "语音留言电话" }] };
      }
      if (path === "/api/device-type-property/property-groups") return { data: [] };
      return { data: [] };
    });

    apiMocks.post.mockResolvedValue({ data: -1 });
    apiMocks.put.mockImplementation(async (path: string) => {
      if (path === "/api/alert-type/config" && opts.alertTypePutError) {
        throw opts.alertTypePutError;
      }
      return { data: true };
    });
  }

  function makePlan(overrides: Partial<SetupPlanInput>): SetupPlanInput {
    const qlConfig = buildPresetConfig({
      preset: "bedroom",
      roomWidthM: 3.6,
      roomLongM: 4.0,
      installType: 1,
      installDirection: 1,
      installHeight: 2.2,
      workingType: 15,
    });
    return {
      orgId: "org-1",
      deviceMode: "existing",
      existingDevice: {
        id: "dev-13",
        sn: "01513CDC7570C50D",
        deviceName: "302雷达",
        deviceType: 13,
        orgId: "org-1",
        orgName: "测试机构",
        roomId: "r1",
        roomName: "302",
        isOnline: false,
        isDisabled: false,
      },
      sn: "01513CDC7570C50D",
      deviceName: "302雷达",
      deviceType: 13,
      online: false,
      roomMode: "existing",
      buildingId: "b1",
      floorId: "f1",
      roomId: "r1",
      roomWidthM: 3.6,
      roomLongM: 4.0,
      createBedIfMissing: true,
      preset: "bedroom",
      installArea: SCENE_PRESETS.bedroom.installArea,
      qlConfig,
      alarms: SCENE_PRESETS.bedroom.alarms.map((item) => ({ item, enabled: item.defaultOn })),
      call: { mode: "none" },
      member: { enabled: false, realName: "", phoneNumber: "" },
      ...overrides,
    };
  }

  it("writes tts-phone AND auto-fills platform TTS content even when Ultra 13 is offline", async () => {
    setupCommonPlatformMocks();
    let finalTasks: TaskState[] = [];
    await runAutoSetup(
      makePlan({ call: { mode: "tts", phone: "13800138000" } }),
      (t) => (finalTasks = t),
    );

    expect(apiMocks.post).toHaveBeenCalledWith("/api/device-property/write", {
      sn: "01513CDC7570C50D",
      properties: [{ propertyName: TTS_PHONE, value: "13800138000" }],
      saveOnly: true,
    });

    const alertPuts = apiMocks.put.mock.calls.filter(([path]) => path === "/api/alert-type/config");
    expect(alertPuts).toHaveLength(2);
    expect(alertPuts.map(([, body]) => body)).toEqual([
      {
        alertTypeId: ALERT_TYPE_IDS.fall,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "#DeviceName# 发生跌倒告警，请及时处理。",
      },
      {
        alertTypeId: ALERT_TYPE_IDS.leaveBed,
        enableTtsVoiceMessage: true,
        ttsVoiceMessageContent: "#DeviceName# 发生离床告警，请及时处理。",
      },
    ]);

    const callTask = finalTasks.find((t) => t.key === "call");
    expect(callTask?.status).toBe("ok");
    expect(callTask?.detail).toContain("自动补齐 2 项平台留言文案");
  });

  it("surfaces warn status if alert-type config fails due to permissions while tts-phone saved", async () => {
    setupCommonPlatformMocks({ alertTypePutError: new Error("无权限修改告警事件类型") });
    let finalTasks: TaskState[] = [];
    await runAutoSetup(
      makePlan({ call: { mode: "tts", phone: "13800138000" } }),
      (t) => (finalTasks = t),
    );

    const callTask = finalTasks.find((t) => t.key === "call");
    expect(callTask?.status).toBe("warn");
    expect(callTask?.detail).toContain("无权限修改告警事件类型");
  });

  it("clears device tts-phone with saveOnly=true and NEVER modifies org alert-type switches when mode is none", async () => {
    setupCommonPlatformMocks({ storedTtsPhone: "13800138000" });
    let finalTasks: TaskState[] = [];
    await runAutoSetup(
      makePlan({ call: { mode: "none", disableTts: true } }),
      (t) => (finalTasks = t),
    );

    expect(apiMocks.post).toHaveBeenCalledWith("/api/device-property/write", {
      sn: "01513CDC7570C50D",
      properties: [{ propertyName: TTS_PHONE, value: "" }],
      saveOnly: true,
    });
    expect(apiMocks.put.mock.calls.filter(([path]) => path === "/api/alert-type/config")).toHaveLength(0);

    const callTask = finalTasks.find((t) => t.key === "call");
    expect(callTask?.status).toBe("ok");
    expect(callTask?.detail).toContain("已清空本机语音留言电话");
  });

  it("auto-detects and clears existing tts-phone even when disableTts flag was omitted", async () => {
    setupCommonPlatformMocks({ storedTtsPhone: "13900139000" });
    let finalTasks: TaskState[] = [];
    await runAutoSetup(
      makePlan({ call: { mode: "none" } }),
      (t) => (finalTasks = t),
    );

    expect(apiMocks.post).toHaveBeenCalledWith("/api/device-property/write", {
      sn: "01513CDC7570C50D",
      properties: [{ propertyName: TTS_PHONE, value: "" }],
      saveOnly: true,
    });
    expect(apiMocks.put.mock.calls.filter(([path]) => path === "/api/alert-type/config")).toHaveLength(0);
    expect(finalTasks.find((t) => t.key === "call")?.status).toBe("ok");
  });

  it("does nothing for call step when mode is none and device never had tts-phone", async () => {
    setupCommonPlatformMocks({ storedTtsPhone: undefined });
    let finalTasks: TaskState[] = [];
    await runAutoSetup(
      makePlan({ call: { mode: "none" } }),
      (t) => (finalTasks = t),
    );

    const ttsWrites = apiMocks.post.mock.calls.filter(
      ([path, body]) =>
        path === "/api/device-property/write" &&
        Array.isArray((body as { properties?: { propertyName: string }[] })?.properties) &&
        (body as { properties: { propertyName: string }[] }).properties.some((p) => p.propertyName === TTS_PHONE),
    );
    expect(ttsWrites).toHaveLength(0);
    expect(apiMocks.put.mock.calls.filter(([path]) => path === "/api/alert-type/config")).toHaveLength(0);
    expect(finalTasks.some((t) => t.key === "call")).toBe(false);
  });
});

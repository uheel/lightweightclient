import { describe, expect, it } from "vitest";
import type { Radar } from "../api/device";
import type { RadarLayout, Scene } from "../api/scene";
import { ALERT_TYPE_IDS, getDeviceSceneProfile, isSceneSupported } from "../scenes/catalog";
import { durationOf, planDeviceSynthesized, removeScenes, upsertScene } from "../scenes/plan";
import {
  ALARM_RECIPES,
  MAX_SCENE_ACTIONS,
  adaptSceneToDevice,
  describeScene,
  isRecipeSupported,
  synthesizeRecipe,
  timeRangeOf,
  validateScene,
  type CustomAlarmPreset,
} from "../scenes/synthesizer";

describe("template-free alert synthesizer", () => {
  const testedTypes = [6, 13, 15, 12, 2, 1, 5];

  it("synthesizes every supported (recipe, deviceType) with zero validation errors", () => {
    for (const dt of testedTypes) {
      expect(isSceneSupported(dt)).toBe(true);
      for (const r of ALARM_RECIPES) {
        if (!isRecipeSupported(r.id, dt)) continue;
        const mins = r.stayDuration ? Math.min(r.stayDuration.defaultMin, dt === 13 ? 10 : r.stayDuration.defaultMin) : undefined;
        const scene = synthesizeRecipe(r.id, dt, {
          areaIndex: 0,
          minutes: mins,
          slaveId: r.needsSlave ? "FHKS_TEST01" : undefined,
        });
        const errs = validateScene(scene, dt).filter((i) => i.level === "error");
        expect(errs, `recipe=${r.id} dt=${dt}`).toEqual([]);
        expect(scene.isDisabled).toBe(false);
        expect(scene.duration).toBeUndefined();
      }
    }
  });

  it("fixes platform template bugs: 6-type heart_high uses heartHigh UUID and dynamic area index", () => {
    const hr6 = synthesizeRecipe("heart_high", 6);
    expect(hr6.actions?.[0]?.alertTypeId).toBe(ALERT_TYPE_IDS.heartHigh);

    const leave13 = synthesizeRecipe("leave_bed", 13, { areaIndex: 0 });
    expect(leave13.conditionType).toBe("conditions");
    const areaCond = leave13.conditions?.find((c) => c.property === "QL_event_area");
    expect(areaCond?.countTarget).toBe("0");

    // 6-type sedentary & toilet_sit emit real Event_auto_trig alerts (not audio-only)
    const sed6 = synthesizeRecipe("sedentary", 6, { areaIndex: 2, minutes: 20 });
    expect(sed6.conditionType).toBe("timeout");
    expect(sed6.timeout).toBe(1200);
    expect(sed6.actions?.some((a) => a.name === "Event_auto_trig" && a.alertTypeId === ALERT_TYPE_IDS.sedentary)).toBe(true);
  });

  it("handles leave_bed delay across 6 / 15 / 13 / 12 / 2 device types properly", () => {
    const s6 = synthesizeRecipe("leave_bed", 6, { areaIndex: 0, minutes: 10, callMaster: true });
    expect(s6.conditionType).toBe("timeout");
    expect(s6.timeout).toBe(600);
    expect(s6.interExpression).toContain('QL_event_area_ID_data,"==",0');
    expect(s6.exitExpression).toContain('QL_event_type_data,"==",3');
    expect(s6.actions?.some((a) => a.name === "Service_call_master")).toBe(true);
    expect(durationOf(s6)).toBe(10);

    const s15 = synthesizeRecipe("leave_bed", 15, { areaIndex: 1, minutes: 5, callMaster: true });
    expect(s15.conditionType).toBe("timeout");
    expect(s15.timeout).toBe(300);
    expect(s15.interExpression).toContain('QL_event_area_data,"==",1');
    expect(s15.actions?.some((a) => a.name === "Service_call_master")).toBe(true);

    // 13-type firmware rejects timeout -> stays immediate conditions & strips callMaster
    const s13 = synthesizeRecipe("leave_bed", 13, { areaIndex: 0, minutes: 10, callMaster: true });
    expect(s13.conditionType).toBe("conditions");
    expect(s13.actions?.every((a) => a.name === "Event_auto_trig")).toBe(true);

    // 12-type natively uses rs_outbed_duration
    const s12 = synthesizeRecipe("leave_bed", 12, { minutes: 15 });
    expect(s12.conditionType).toBe("conditions");
    expect(s12.conditions?.[0]).toMatchObject({ property: "rs_outbed_duration", operator: ">=", target: "15" });
    expect(durationOf(s12)).toBe(15);
  });

  it("supports room_stay and area_stay on 6 / 13 / 15 and enforces 13-type 10-minute cap", () => {
    const r6 = synthesizeRecipe("room_stay", 6, { minutes: 30 });
    expect(r6.conditionType).toBe("timeout");
    expect(r6.timeout).toBe(1800);

    const r13 = synthesizeRecipe("room_stay", 13, { minutes: 8 });
    expect(r13.conditionType).toBe("conditions");
    expect(r13.conditions?.[0]).toMatchObject({ property: "QL_target_number", range: "480", operator: "==", target: "480" });
    expect(durationOf(r13)).toBe(8);

    expect(() => synthesizeRecipe("room_stay", 13, { minutes: 15 })).toThrow(/10 分钟/);
  });

  it("attaches cross-midnight sys_time_split and extracts it via timeRangeOf", () => {
    const nightExit = synthesizeRecipe("room_exit", 6, { timeRange: "22:00-06:00" });
    expect(timeRangeOf(nightExit)).toBe("22:00-06:00");
    expect(describeScene(nightExit, { deviceType: 6 })).toContain("22:00-06:00");
  });

  it("enforces firmware validation guards and mutual exclusion", () => {
    // 13-type rejects timeout & >600 window
    const bad13Timeout: Scene = {
      sceneName: "超时测试",
      conditionType: "timeout",
      timeout: 300,
      interExpression: 'COUNT_2D(QL_event_area_data,"==",0,">=",1,0,5)',
      exitExpression: 'COUNT_2D(QL_target_event_data,"==",4,">=",1,0,3)',
      actions: [{ type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.overstay }],
    };
    expect(validateScene(bad13Timeout, 13).some((i) => i.level === "error")).toBe(true);

    // 6-type forbids duration & audio + callMaster together
    const bad6: Scene = {
      sceneName: "冲突测试",
      conditionType: "conditions",
      duration: 5,
      relation: "&",
      maskTime: 1,
      conditions: [{ property: "QL_fall_state", aggregation: "COUNT", range: "5", countOperator: "==", countTarget: "5", operator: ">=", target: "1" }],
      actions: [
        { type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.fall },
        { type: "method", name: "Service_call_master" },
        { type: "method", name: "Service_play_audiofile", voiceId: "v1", audioFileName: "v1.wav" },
      ],
    };
    const errs = validateScene(bad6, 6).filter((i) => i.level === "error").map((i) => i.text);
    expect(errs.some((t) => t.includes("duration"))).toBe(true);
    expect(errs.some((t) => t.includes("互斥"))).toBe(true);
    expect(errs.some((t) => t.includes(`最多配置 ${MAX_SCENE_ACTIONS} 个执行动作`))).toBe(true);

    // 13-type also rejects > 2 actions (e.g. 3 Event_auto_trig actions)
    const tooMany13: Scene = {
      sceneName: "动作超限测试",
      conditionType: "conditions",
      relation: "&",
      maskTime: 1,
      conditions: [{ property: "QL_target_posture", aggregation: "COUNT", range: "5", countOperator: "==", countTarget: "1", operator: ">=", target: "1" }],
      actions: [
        { type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.fall },
        { type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.fall },
        { type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.fall },
      ],
    };
    const errs13 = validateScene(tooMany13, 13).filter((i) => i.level === "error").map((i) => i.text);
    expect(errs13).toContain(`每条规则最多配置 ${MAX_SCENE_ACTIONS} 个执行动作（当前 3 个），请删除多余动作`);
    expect(validateScene({ ...tooMany13, actions: tooMany13.actions?.slice(0, MAX_SCENE_ACTIONS) }, 13).filter((i) => i.level === "error")).toEqual([]);

    // 15-type profile does not allow local audio
    expect(getDeviceSceneProfile(15).actions).not.toContain("Service_play_audiofile");
  });

  it("adapts custom 6-type scene to 13-type and 15-type automatically", () => {
    const custom6: Scene = {
      sceneName: "夜间离床定制",
      isDisabled: false,
      conditionType: "conditions",
      relation: "&",
      maskTime: 2,
      conditions: [
        { property: "QL_event_type", aggregation: "COUNT", range: "5", countOperator: "==", countTarget: "4", operator: ">=", target: "1" },
        { property: "QL_event_area_ID", aggregation: "COUNT", range: "5", countOperator: "==", countTarget: "0", operator: ">=", target: "1" },
        { property: "sys_time_split", operator: "==", target: ["23:00-05:30"] as unknown as string },
      ],
      actions: [
        { type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.nightLeaveBed },
        { type: "method", name: "Service_call_master" },
      ],
    };
    const layout: RadarLayout = {
      ranges: [
        { index: 0, type: 4, text: "门" },
        { index: 2, type: 5, text: "监护床" },
      ],
    };

    const for13 = adaptSceneToDevice(custom6, 13, { layout, areaRole: { kind: "bed" } });
    expect(for13.conditions?.[0]?.property).toBe("QL_target_event");
    expect(for13.conditions?.[1]).toMatchObject({ property: "QL_event_area", countTarget: "2" });
    expect(for13.actions).toHaveLength(1); // Service_call_master stripped for 13-type

    const for15 = adaptSceneToDevice(custom6, 15, { layout, areaRole: { kind: "bed" } });
    expect(for15.actions).toHaveLength(2); // Service_call_master kept for 15-type
  });

  it("plans template-free batch deployment across mixed device types", () => {
    const dev6: Radar = { id: "d6", sn: "SN6", deviceName: "卧室6", deviceType: 6, orgId: "o", orgName: "O", isOnline: true, isDisabled: false };
    const dev13: Radar = { id: "d13", sn: "SN13", deviceName: "卧室13", deviceType: 13, orgId: "o", orgName: "O", isOnline: true, isDisabled: false };
    const layout: RadarLayout = { ranges: [{ index: 0, type: 5, text: "监护床" }, { index: 1, type: 4, text: "门" }] };
    const customPreset: CustomAlarmPreset = {
      id: "cp1",
      name: "深夜起身",
      baseDeviceType: 6,
      scene: synthesizeRecipe("sit_up", 6, { sceneName: "深夜起身", timeRange: "00:00-05:00" }),
      updatedAt: 1,
    };

    const plan6 = planDeviceSynthesized({
      device: dev6,
      current: [],
      layout,
      overwrite: true,
      items: [
        { kind: "recipe", recipeId: "leave_bed", choice: "enable", params: { minutes: 10 } },
        { kind: "recipe", recipeId: "room_stay", choice: "enable", params: { minutes: 25 } },
        { kind: "custom", preset: customPreset, choice: "enable" },
      ],
    });
    expect(plan6.scenes).toHaveLength(3);
    expect(plan6.ops.every((o) => o.kind === "add")).toBe(true);

    const plan13 = planDeviceSynthesized({
      device: dev13,
      current: [],
      layout,
      overwrite: true,
      items: [
        { kind: "recipe", recipeId: "leave_bed", choice: "enable", params: { minutes: 10 } },
        { kind: "recipe", recipeId: "room_stay", choice: "enable", params: { minutes: 25 } },
        { kind: "custom", preset: customPreset, choice: "enable" },
      ],
    });
    expect(plan13.scenes).toHaveLength(3);
    // 13-type leave_bed -> immediate; room_stay -> capped at 10 min; custom -> remapped to QL_target_posture
    expect(plan13.scenes?.every((s) => s.conditionType === "conditions")).toBe(true);
    const stay13 = plan13.scenes?.find((s) => s.sceneName === "房间滞留告警");
    expect(durationOf(stay13!)).toBe(10);
    const custom13 = plan13.scenes?.find((s) => s.sceneName === "深夜起身");
    expect(custom13?.conditions?.[0]?.property).toBe("QL_target_posture");
  });

  it("upsertScene preserves existing id and removeScenes removes matching aliases", () => {
    const existing: Scene[] = [
      { id: "old-id", sceneName: "离床报警", isDisabled: false, conditionType: "conditions", conditions: [], actions: [] },
      { id: "keep-id", sceneName: "跌倒告警", isDisabled: false, conditionType: "conditions", conditions: [], actions: [] },
    ];
    const nextLeave = synthesizeRecipe("leave_bed", 6, { areaIndex: 0 });
    const updated = upsertScene(existing, nextLeave, ["离床告警", "离床报警"]);
    expect(updated).toHaveLength(2);
    expect(updated.find((s) => s.sceneName === "离床告警")?.id).toBe("old-id");

    const removed = removeScenes(updated, ["离床告警"]);
    expect(removed).toHaveLength(1);
    expect(removed[0]?.id).toBe("keep-id");
  });
});

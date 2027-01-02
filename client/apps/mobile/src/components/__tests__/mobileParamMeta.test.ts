import { describe, expect, it } from "vitest";
import type { PropertyDef, PropertySchema } from "@radar/setup/api/device";
import {
  categorizeProperties,
  descOfParam,
  fixFalldownConfig,
  fixParaSit,
  formatParamValue,
  isCommonParam,
  nameOfParam,
  readFalldownConfig,
  readParaSit,
  readParaTH,
  readRsArea,
  readSleepSlot,
  readSleepTime,
  readTimeRanges,
  readWakeWords,
  UNGROUPED_CODE,
  validateBreathHeartOrder,
  validateFalldownConfig,
  validateParamValue,
  validateRsArea,
  validateWakeWords,
  visibleBy,
  writeParaSit,
  writeParaTH,
  writeSleepSlot,
  writeSleepTime,
  writeTimeRanges,
  writeWakeWords,
} from "../mobileParamMeta";

function prop(overrides: Partial<PropertyDef> & Pick<PropertyDef, "propertyName" | "title">): PropertyDef {
  return {
    dataType: 1,
    displayType: 2,
    ...overrides,
  };
}

describe("mobileParamMeta", () => {
  it("resolves friendly Chinese names and descriptions", () => {
    const p = prop({ propertyName: "QL_radar_para_TH", title: "原始标题" });
    expect(nameOfParam(p)).toBe("呼吸心率告警");
    expect(descOfParam(p)).toContain("呼吸");

    const custom = prop({ propertyName: "custom_x", title: "自定义参数" });
    expect(nameOfParam(custom)).toBe("自定义参数");
    expect(descOfParam(custom)).toBeUndefined();
  });

  it("categorizes properties, excludes layout/call/built-in props, and marks read-only groups", () => {
    const schema: PropertySchema = {
      deviceTypeCode: 6,
      groups: [
        { stringCode: "basic", label: "基础配置" },
        { stringCode: "net", label: "网络配置" },
      ],
      properties: [
        prop({ propertyName: "device_onoff", title: "开关", propertyGroupStringCode: "basic", displayType: 5, sortOrder: 2 }),
        prop({ propertyName: "led_enable", title: "指示灯", propertyGroupStringCode: "basic", displayType: 5, sortOrder: 1 }),
        prop({ propertyName: "QL_radar_area", title: "区域", propertyGroupStringCode: "basic" }),
        prop({ propertyName: "talk_master_number", title: "紧急号码", propertyGroupStringCode: "basic" }),
        prop({ propertyName: "sys_builtin", title: "内置", propertyGroupStringCode: "basic", isBuiltIn: true }),
        prop({ propertyName: "net_ip", title: "IP", propertyGroupStringCode: "net", accessMode: 2 }),
        prop({ propertyName: "wifi_pwd", title: "密码", propertyGroupStringCode: "net", accessMode: 2 }),
        prop({ propertyName: "cond_hidden", title: "隐藏项", propertyGroupStringCode: "basic", fieldProps: { visibleExpression: "device_onoff===1" } }),
        prop({ propertyName: "extra_item", title: "未分组项", propertyGroupStringCode: "unknown_group" }),
      ],
      values: {},
    };

    const cats = categorizeProperties(schema, { device_onoff: 0 }, 6);
    expect(cats.map((c) => c.code)).toEqual(["basic", "net", UNGROUPED_CODE]);
    expect(cats[0]!.items.map((p) => p.propertyName)).toEqual(["led_enable", "device_onoff"]);
    expect(cats[0]!.allReadOnly).toBe(false);
    expect(cats[1]!.allReadOnly).toBe(true);
    expect(cats[2]!.label).toBe("其他设置");
    expect(isCommonParam(cats[0]!.items[0]!)).toBe(true);
    expect(isCommonParam(cats[1]!.items[0]!)).toBe(false);

    const catsVisible = categorizeProperties(schema, { device_onoff: 1 }, 6);
    expect(catsVisible[0]!.items.map((p) => p.propertyName)).toContain("cond_hidden");
  });

  it("evaluates compound visibility expressions", () => {
    expect(visibleBy("a===1 && b!==2", { a: 1, b: 3 })).toBe(true);
    expect(visibleBy("a===1 && b!==2", { a: 1, b: 2 })).toBe(false);
    expect(visibleBy("mode==='on' || level>=5", { mode: "off", level: 6 })).toBe(true);
    expect(visibleBy("mode==='on' || level>=5", { mode: "off", level: 2 })).toBe(false);
  });

  it("handles AIO para_TH 4-element and 7-element arrays without losing length", () => {
    const oldFw = readParaTH([25, 95, 7, 48]);
    expect(oldFw.length).toBe(4);
    expect(writeParaTH(oldFw.vals, oldFw.length)).toEqual([25, 95, 7, 48]);

    const newFw = readParaTH([24, 90, 8, 50, 1, 10, 20]);
    expect(newFw.length).toBe(7);
    expect(writeParaTH(newFw.vals, newFw.length)).toEqual([24, 90, 8, 50, 1, 10, 20]);

    expect(validateBreathHeartOrder([20, 90, 25, 50])).toContain("呼吸");
    expect(validateBreathHeartOrder([24, 80, 8, 85])).toContain("心率");
    expect(validateBreathHeartOrder([24, 90, 8, 50])).toBeUndefined();
  });

  it("handles falldown and sit posture bitmask coupling", () => {
    const fd = readFalldownConfig([6, 1, 0, 0, 8]);
    expect(validateFalldownConfig(fd)).toContain("姿态检测");
    const fixedFd = fixFalldownConfig(fd);
    expect(fixedFd[2]).toBe(1);
    expect(validateFalldownConfig(fixedFd)).toBeUndefined();

    const sit = readParaSit([1, 12]);
    expect(sit).toEqual([1, 1, 12]);
    expect(writeParaSit(fixParaSit([1, 0, 12]))).toEqual([3, 12]);
    expect(writeParaSit([0, 1, 12])).toEqual([2, 12]);
    expect(writeParaSit([0, 0, 12])).toEqual([0, 12]);
  });

  it("handles sleep strip area, sleep times, and time range formats", () => {
    const area = readRsArea([-80, 80, 40, 450]);
    expect(validateRsArea(area)).toBeUndefined();
    expect(validateRsArea([100, 50, 40, 450])).toContain("左边界");

    expect(readTimeRanges(["08:00-20:30"], false)).toEqual([[[8, 0], [20, 30]]]);
    expect(writeTimeRanges([[[8, 0], [20, 30]]], false)).toEqual(["08:00-20:30"]);

    expect(readTimeRanges([22, 0, 6, 30], true)).toEqual([[[22, 0], [6, 30]]]);
    expect(writeTimeRanges([[[22, 0], [6, 30]]], true)).toEqual([22, 0, 6, 30]);

    expect(readSleepTime(writeSleepTime(12, 15))).toEqual([12, 15]);
    expect(readSleepSlot(writeSleepSlot([18, 0], [11, 30]))).toEqual([[18, 0], [11, 30]]);
  });

  it("handles wake words unicode unescaping and min-one rule", () => {
    const decoded = readWakeWords([["\\u6551\\u547d", 0.2, 0.45]]);
    const saveWord = decoded.find((w) => w.word === "救命");
    expect(saveWord).toEqual({ word: "救命", sens: 0.2, th: 0.45, on: true });
    expect(writeWakeWords(decoded)).toEqual([["救命", 0.2, 0.45]]);
    expect(validateWakeWords(decoded.map((w) => ({ ...w, on: false })))).toBe("至少启用 1 个唤醒词");
  });

  it("formats read-only values, secrets, multi-selects, and timezone cleanly", () => {
    expect(formatParamValue(prop({ propertyName: "wifi_pwd", title: "密码" }), "secret123")).toBe("••••••");
    expect(formatParamValue(prop({ propertyName: "tz_offset", title: "时区" }), 480)).toContain("UTC+08:00");
    expect(
      formatParamValue(
        prop({
          propertyName: "QL_reporting_mode",
          title: "上报项",
          displayType: 7,
          fieldProps: {
            multiple: true,
            options: [
              { label: "体征", value: 1 },
              { label: "姿态", value: 2 },
            ],
          },
        }),
        [1, 2],
      ),
    ).toBe("体征、姿态");
    expect(
      formatParamValue(prop({ propertyName: "QL_radar_para_fall", title: "跌倒" }), 0),
    ).toBe("默认（60 秒）");
    expect(
      validateParamValue(prop({ propertyName: "QL_radar_para_fall", title: "跌倒" }), 300),
    ).toContain("0～2400");
  });
});

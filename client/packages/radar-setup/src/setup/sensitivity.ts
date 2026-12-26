/**
 * 跌倒告警与坐地告警三档灵敏度（低 / 中 / 高）配置与设备属性映射。
 *
 * 规则基于雷达设备属性中的疑似跌倒 / 疑似坐地判定时间（单位 10 秒）：
 * - 跌倒告警：低 60s（6）、中 30s（3，默认）、高 10s（1）
 * - 坐地告警：低 90s（9）、中 60s（6，默认）、高 30s（3）
 *
 * 设备属性对应关系：
 * - 6 型（AIO）：QL_radar_para_fall（单值 ×10s，0 表示默认 60s）、QL_radar_para_sit（[开关位, ×10s]，开坐地时开关位须置 3）
 * - 13 / 15 型（Ultra）：QL_falldown_config（[跌倒×10s, 坐地开关, 姿态开关, 床上坐起开关, 坐地×10s]，合并写入保留其他位）
 */

export type AlarmSensitivity = "low" | "medium" | "high";
export type SensitivityRecipeId = "fall" | "floor_sit";

export interface SensitivityOption {
  level: AlarmSensitivity;
  label: string;
  /** 判定时间（秒） */
  seconds: number;
  /** 写入设备属性的数值（单位 10 秒） */
  units10s: number;
}

export const DEFAULT_ALARM_SENSITIVITY: AlarmSensitivity = "medium";

export const ALARM_SENSITIVITY_OPTIONS: Record<SensitivityRecipeId, readonly SensitivityOption[]> = {
  fall: [
    { level: "low", label: "低", seconds: 60, units10s: 6 },
    { level: "medium", label: "中", seconds: 30, units10s: 3 },
    { level: "high", label: "高", seconds: 10, units10s: 1 },
  ],
  floor_sit: [
    { level: "low", label: "低", seconds: 90, units10s: 9 },
    { level: "medium", label: "中", seconds: 60, units10s: 6 },
    { level: "high", label: "高", seconds: 30, units10s: 3 },
  ],
};

const SENSITIVITY_DEVICE_TYPES = new Set([6, 13, 15]);

export function isSensitivityDeviceType(deviceType?: number): boolean {
  return deviceType !== undefined && SENSITIVITY_DEVICE_TYPES.has(deviceType);
}

export function isSensitivityRecipe(recipeId: string): recipeId is SensitivityRecipeId {
  return recipeId === "fall" || recipeId === "floor_sit";
}

/** 当前设备型号与告警配方是否支持三档灵敏度 */
export function supportsAlarmSensitivity(deviceType: number | undefined, recipeId: string): recipeId is SensitivityRecipeId {
  return isSensitivityDeviceType(deviceType) && isSensitivityRecipe(recipeId);
}

export function sensitivityOptionFor(recipeId: SensitivityRecipeId, level: AlarmSensitivity): SensitivityOption {
  const hit = ALARM_SENSITIVITY_OPTIONS[recipeId].find((o) => o.level === level);
  return hit ?? ALARM_SENSITIVITY_OPTIONS[recipeId][1]!;
}

export function matchSensitivityLevel(recipeId: SensitivityRecipeId, units10s: number): AlarmSensitivity | undefined {
  return ALARM_SENSITIVITY_OPTIONS[recipeId].find((o) => o.units10s === units10s)?.level;
}

function parseNum(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function parseArrayRaw(raw: unknown): unknown[] | undefined {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* 忽略非 JSON 字符串 */
    }
  }
  return undefined;
}

export interface ExtractedSensitivity {
  /** 精确匹配三档时的档位；非标准自定义值时为 undefined */
  level?: AlarmSensitivity;
  /** 设备当前记录的判定时间（秒） */
  seconds?: number;
}

/** 从平台存储属性中解析当前跌倒 / 坐地判定时间与对应灵敏度档位 */
export function extractSensitivityFromProperties(
  deviceType: number | undefined,
  stored: Record<string, { value?: unknown } | undefined>,
): Partial<Record<SensitivityRecipeId, ExtractedSensitivity>> {
  const out: Partial<Record<SensitivityRecipeId, ExtractedSensitivity>> = {};
  if (!isSensitivityDeviceType(deviceType)) return out;

  if (deviceType === 6) {
    const rawFall = parseNum(stored.QL_radar_para_fall?.value);
    if (rawFall !== undefined && rawFall >= 0) {
      // 6 型 QL_radar_para_fall = 0 表示使用默认 60 秒
      const units = rawFall === 0 ? 6 : rawFall;
      out.fall = { level: matchSensitivityLevel("fall", units), seconds: units * 10 };
    }
    const sitArr = parseArrayRaw(stored.QL_radar_para_sit?.value);
    const rawSit = sitArr ? parseNum(sitArr[1]) : undefined;
    if (rawSit !== undefined && rawSit > 0) {
      out.floor_sit = { level: matchSensitivityLevel("floor_sit", rawSit), seconds: rawSit * 10 };
    }
    return out;
  }

  // 13 / 15 型 Ultra
  const fdArr = parseArrayRaw(stored.QL_falldown_config?.value);
  if (fdArr) {
    const rawFall = parseNum(fdArr[0]);
    if (rawFall !== undefined && rawFall > 0) {
      out.fall = { level: matchSensitivityLevel("fall", rawFall), seconds: rawFall * 10 };
    }
    const rawSit = parseNum(fdArr[4]);
    if (rawSit !== undefined && rawSit > 0) {
      out.floor_sit = { level: matchSensitivityLevel("floor_sit", rawSit), seconds: rawSit * 10 };
    }
  }
  return out;
}

export interface SensitivityAlarmInput {
  item: { recipeId: string };
  enabled: boolean;
  sensitivity?: AlarmSensitivity;
}

/**
 * 按当前勾选的跌倒 / 坐地告警及所选档位，与设备已有存储属性合并生成需要写入的属性列表。
 * - 未勾选的告警不会覆写原属性，避免误关闭姿态检测或覆盖床上坐起等其他位；
 * - 开启坐地告警时自动保证硬件坐地开关与姿态检测开关均打开。
 */
export function buildSensitivityProperties(opts: {
  deviceType: number;
  alarms: SensitivityAlarmInput[];
  stored: Record<string, { value?: unknown } | undefined>;
}): { properties: { propertyName: string; value: unknown }[]; summary: string[] } {
  const { deviceType, alarms, stored } = opts;
  if (!isSensitivityDeviceType(deviceType)) return { properties: [], summary: [] };

  const fallSel = alarms.find((a) => a.enabled && a.item.recipeId === "fall");
  const sitSel = alarms.find((a) => a.enabled && a.item.recipeId === "floor_sit");
  const fallOpt = fallSel?.sensitivity ? sensitivityOptionFor("fall", fallSel.sensitivity) : undefined;
  const sitOpt = sitSel?.sensitivity ? sensitivityOptionFor("floor_sit", sitSel.sensitivity) : undefined;

  const properties: { propertyName: string; value: unknown }[] = [];
  const summary: string[] = [];

  if (deviceType === 6) {
    if (fallOpt) {
      properties.push({ propertyName: "QL_radar_para_fall", value: fallOpt.units10s });
      summary.push(`跌倒灵敏度 ${fallOpt.label}(${fallOpt.seconds}s)`);
    }
    if (sitSel) {
      const sitArr = parseArrayRaw(stored.QL_radar_para_sit?.value);
      const curMask = sitArr ? parseNum(sitArr[0]) : undefined;
      const curTime = sitArr ? parseNum(sitArr[1]) : undefined;
      if (sitOpt || curMask !== 3) {
        const nextTime = sitOpt ? sitOpt.units10s : curTime && curTime > 0 ? curTime : 6;
        properties.push({ propertyName: "QL_radar_para_sit", value: [3, nextTime] });
        summary.push(sitOpt ? `坐地灵敏度 ${sitOpt.label}(${sitOpt.seconds}s)` : "已开启坐地检测");
      }
    }
    return { properties, summary };
  }

  // 13 / 15 型 Ultra：合并 QL_falldown_config [跌倒×10s, 坐地开关, 姿态开关, 床上坐起开关, 坐地×10s]
  const fdArr = parseArrayRaw(stored.QL_falldown_config?.value);
  const curFall = (fdArr && parseNum(fdArr[0])) || 6;
  const curSitSw = fdArr ? (parseNum(fdArr[1]) ? 1 : 0) : 0;
  const curPosture = fdArr ? (parseNum(fdArr[2]) ? 1 : 0) : 1;
  const curSitUp = fdArr ? (parseNum(fdArr[3]) ? 1 : 0) : 0;
  const curSitTime = (fdArr && parseNum(fdArr[4])) || 6;

  const needSitWrite = !!sitSel && (!!sitOpt || curSitSw !== 1 || curPosture !== 1);
  if (fallOpt || needSitWrite) {
    const next = [curFall, curSitSw, curPosture, curSitUp, curSitTime];
    if (fallOpt) {
      next[0] = fallOpt.units10s;
      summary.push(`跌倒灵敏度 ${fallOpt.label}(${fallOpt.seconds}s)`);
    }
    if (sitSel) {
      next[1] = 1;
      next[2] = 1;
      if (sitOpt) {
        next[4] = sitOpt.units10s;
        summary.push(`坐地灵敏度 ${sitOpt.label}(${sitOpt.seconds}s)`);
      } else {
        summary.push("已开启坐地检测");
      }
    }
    if (next[1] || next[3]) next[2] = 1;
    properties.push({ propertyName: "QL_falldown_config", value: next });
  }

  return { properties, summary };
}

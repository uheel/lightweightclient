import { TTS_PHONE } from "@radar/setup/api/alertType";
import { getDeviceRawValue, isSlim, type Radar, type StoredProperty } from "@radar/setup/api/device";
import { getRadarCallConfig, type MasterOption } from "@radar/setup/api/master";
import { type Scene } from "@radar/setup/api/scene";
import { durationOf, maxMinutes } from "@radar/setup/scenes/plan";
import { ALARM_RECIPES, type AlarmRecipe } from "@radar/setup/scenes/synthesizer";
import type { AlarmSelection, CallSetupConfig } from "@radar/setup/setup/engine";
import { SCENE_PRESETS, type AlarmPresetItem, type ScenePresetKey } from "@radar/setup/setup/presets";
import {
  DEFAULT_ALARM_SENSITIVITY,
  extractSensitivityFromProperties,
  supportsAlarmSensitivity,
} from "@radar/setup/setup/sensitivity";

/** 从已有场景中还原延迟/滞留分钟数（复用 plan.durationOf）；已启用的离床场景若无超时条件则为立即告警（0 分钟） */
function extractSceneMinutes(scene: Scene, isLeaveDelay: boolean, fallback?: number): number | undefined {
  const parsed = durationOf(scene);
  if (parsed !== undefined) return parsed;
  if (isLeaveDelay) return 0;
  return fallback;
}

function recipeToPresetItem(r: AlarmRecipe): AlarmPresetItem {
  return {
    recipeId: r.id,
    label: r.name,
    names: [r.name, ...r.aliases],
    desc: r.desc,
    area:
      r.area?.kind === "bed"
        ? { kind: "bed" }
        : r.area?.kind === "space"
          ? { kind: "space", spaceType: r.area.spaceType, label: r.area.label }
          : undefined,
    duration: r.stayDuration?.defaultMin,
    leaveDelay: r.leaveDelay?.defaultMin,
    timeRange: r.defaultTimeRange,
    defaultOn: true,
  };
}

function hasCallMasterAction(scene: Scene): boolean {
  return !!scene.actions?.some((a) => a.name === "Service_call_master");
}

export interface ReconciledAlarms {
  alarms: AlarmSelection[];
  /** 不属于预设或内置配方的额外自定义场景名（仅展示，下发时自动保留） */
  otherSceneNames: string[];
  matchedCount: number;
}

/**
 * 把平台上读取到的现有场景反向映射到预设开关列表，
 * 同时把匹配内置配方的额外场景附加到列表中，其余纯自定义场景单独记录。
 */
export function reconcileAlarmsFromScenes(opts: {
  scenes: Scene[];
  preset: ScenePresetKey;
  activeType: number;
  storedProps?: Record<string, StoredProperty>;
}): ReconciledAlarms {
  const activeScenes = opts.scenes.filter((s) => !s.isDisabled && !!s.sceneName);
  const usedNames = new Set<string>();
  const presetItems = SCENE_PRESETS[opts.preset].alarms;
  const sensMap = opts.storedProps ? extractSensitivityFromProperties(opts.activeType, opts.storedProps) : {};
  let matchedCount = 0;

  const sensFields = (recipeId: string, active: boolean, fallback?: AlarmPresetItem["defaultSensitivity"]) => {
    if (!supportsAlarmSensitivity(opts.activeType, recipeId)) return {};
    const info = sensMap[recipeId];
    if (active) {
      return {
        sensitivity: info?.level ?? (info?.seconds === undefined ? (fallback ?? DEFAULT_ALARM_SENSITIVITY) : undefined),
        deviceSeconds: info?.seconds,
      };
    }
    return {
      sensitivity: info?.level ?? fallback ?? DEFAULT_ALARM_SENSITIVITY,
      deviceSeconds: info?.seconds,
    };
  };

  const alarms: AlarmSelection[] = presetItems.map((item) => {
    const names = new Set([item.label, ...(item.names ?? [])]);
    const hit = activeScenes.find((s) => names.has(s.sceneName));
    const defaultMin = item.leaveDelay ?? (item.duration ? Math.min(item.duration, maxMinutes(opts.activeType)) : undefined);
    if (!hit) {
      return {
        item,
        enabled: false,
        minutes: defaultMin,
        callMaster: false,
        timeRange: item.timeRange,
        ...sensFields(item.recipeId, false, item.defaultSensitivity),
      };
    }
    usedNames.add(hit.sceneName);
    matchedCount++;
    return {
      item,
      enabled: true,
      minutes: extractSceneMinutes(hit, item.leaveDelay !== undefined, defaultMin),
      callMaster: hasCallMasterAction(hit),
      timeRange: item.timeRange,
      ...sensFields(item.recipeId, true, item.defaultSensitivity),
    };
  });

  const existingIds = new Set(alarms.map((a) => a.item.recipeId));
  const otherSceneNames: string[] = [];

  for (const s of activeScenes) {
    if (usedNames.has(s.sceneName)) continue;
    const recipe = ALARM_RECIPES.find((r) => r.name === s.sceneName || r.aliases.includes(s.sceneName));
    if (recipe && !existingIds.has(recipe.id)) {
      const item = recipeToPresetItem(recipe);
      const defaultMin = item.leaveDelay ?? (item.duration ? Math.min(item.duration, maxMinutes(opts.activeType)) : undefined);
      existingIds.add(recipe.id);
      matchedCount++;
      alarms.push({
        item,
        enabled: true,
        minutes: extractSceneMinutes(s, item.leaveDelay !== undefined, defaultMin),
        callMaster: hasCallMasterAction(s),
        timeRange: item.timeRange,
        ...sensFields(item.recipeId, true, item.defaultSensitivity),
      });
    } else {
      otherSceneNames.push(s.sceneName);
    }
  }

  return { alarms, otherSceneNames, matchedCount };
}

/** 回读平台当前保存的通话 / 语音留言配置 */
export async function readExistingCallConfig(opts: {
  device: Pick<Radar, "id" | "orgId" | "deviceType">;
  callable: boolean;
  ttsSupported?: boolean;
  masters: MasterOption[];
}): Promise<CallSetupConfig> {
  if (!opts.callable) {
    if (opts.ttsSupported === false) return { mode: "none" };
    const raw = await getDeviceRawValue(opts.device.id, TTS_PHONE, { priority: "normal" }).catch(() => undefined);
    const phone = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
    return phone ? { mode: "tts", phone } : { mode: "none" };
  }

  const cfg = await getRadarCallConfig({ id: opts.device.id, orgId: opts.device.orgId }).catch(() => null);
  const masterId = cfg?.masterId ?? undefined;
  const masterNum =
    cfg?.call?.talk_master_number !== undefined && cfg.call.talk_master_number !== null
      ? String(cfg.call.talk_master_number).trim()
      : "";

  if (masterId) {
    const hit = opts.masters.find((m) => m.id === masterId);
    if (hit) return { mode: "master", master: hit };
  }
  if (masterNum && masterNum !== "0") {
    const hitBySip = opts.masters.find((m) => m.sipUserName && m.sipUserName === masterNum);
    if (hitBySip) return { mode: "master", master: hitBySip };
    // 若带出局前缀（如 0138...），展示时尽量去掉首位的单个 0 还原 11 位手机号
    const normalizedPhone = /^01[3-9]\d{9}$/.test(masterNum) ? masterNum.slice(1) : masterNum;
    return { mode: "phone", phone: normalizedPhone };
  }
  if (opts.ttsSupported && isSlim(opts.device.deviceType)) {
    const raw = await getDeviceRawValue(opts.device.id, TTS_PHONE, { priority: "normal" }).catch(() => undefined);
    const phone = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
    if (phone) return { mode: "tts", phone };
  }
  return { mode: "none" };
}

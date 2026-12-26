import { getAlertTypes, isOurAlertType, type AlertType } from "@radar/setup/api/alertType";
import type { Radar } from "@radar/setup/api/device";
import {
  fillVoiceIds,
  getDeviceScenes,
  getSceneIssueStatus,
  saveDeviceScenes,
  waitIssued,
  type Scene,
  type SceneAction,
} from "@radar/setup/api/scene";
import { DEFAULT_ALERT_TYPE_NAMES } from "@radar/setup/scenes/catalog";
import { callsMaster, durationOf, playsAudio } from "@radar/setup/scenes/plan";
import { getRecipe, timeRangeOf } from "@radar/setup/scenes/synthesizer";
import { fetchDeviceScenesCached, invalidateDeviceScenes } from "../cache/dataCache";

/**
 * 用户端单个设备的已配置告警读写与开关逻辑：
 * - 仅展示设备上已经配置的场景（未配置的告警用户端完全不可见）
 * - 关闭单条告警：不删除场景，仅把该场景的 actions 清空（[]）后下发，平台和设备保留该场景且不再触发告警
 * - 开启单条告警：优先从本机备份还原关闭前的完整 actions；若在其他手机关闭导致本地无备份，按场景名自动匹配还原 Event_auto_trig
 */

export interface ConfiguredAlarmItem {
  /** 稳定键：优先场景 id，其次场景名 */
  key: string;
  sceneId?: string;
  sceneName: string;
  /** actions 非空视为开启，actions 为空视为关闭 */
  enabled: boolean;
  /** 面向用户的简洁说明（如「离开 10 分钟后 · 22:00-06:00」），不暴露技术表达式 */
  hint?: string;
  scene: Scene;
}

const ACTION_BACKUP_PREFIX = "RC_MOB_SCENE_ACTIONS_V1:";

type ActionBackupMap = Record<string, SceneAction[]>;

function backupStorageKey(orgId: string, deviceId: string) {
  return `${ACTION_BACKUP_PREFIX}${orgId}|${deviceId}`;
}

function readActionBackup(orgId: string, deviceId: string): ActionBackupMap {
  try {
    const raw = localStorage.getItem(backupStorageKey(orgId, deviceId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as ActionBackupMap) : {};
  } catch {
    return {};
  }
}

function writeActionBackup(orgId: string, deviceId: string, map: ActionBackupMap) {
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(backupStorageKey(orgId, deviceId));
    } else {
      localStorage.setItem(backupStorageKey(orgId, deviceId), JSON.stringify(map));
    }
  } catch {
    /* 存储空间不足时忽略 */
  }
}

function saveActionsForScene(orgId: string, deviceId: string, scene: Scene, actions: SceneAction[]) {
  if (!actions.length) return;
  const map = readActionBackup(orgId, deviceId);
  const cloned = actions.map((a) => ({ ...a }));
  if (scene.id) map[`id:${scene.id}`] = cloned;
  map[`name:${scene.sceneName}`] = cloned;
  writeActionBackup(orgId, deviceId, map);
}

function getSavedActionsForScene(orgId: string, deviceId: string, scene: Scene): SceneAction[] | undefined {
  const map = readActionBackup(orgId, deviceId);
  const hit = (scene.id ? map[`id:${scene.id}`] : undefined) ?? map[`name:${scene.sceneName}`];
  return Array.isArray(hit) && hit.length > 0 ? hit.map((a) => ({ ...a })) : undefined;
}

function clearSavedActionsForScene(orgId: string, deviceId: string, scene: Scene) {
  const map = readActionBackup(orgId, deviceId);
  let changed = false;
  if (scene.id && `id:${scene.id}` in map) {
    delete map[`id:${scene.id}`];
    changed = true;
  }
  if (`name:${scene.sceneName}` in map) {
    delete map[`name:${scene.sceneName}`];
    changed = true;
  }
  if (changed) writeActionBackup(orgId, deviceId, map);
}

/** 面向用户的告警规则简明副标题（零技术术语） */
export function describeAlarmForUser(scene: Scene, enabled: boolean): string | undefined {
  const parts: string[] = [];
  const mins = durationOf(scene);
  if (mins !== undefined) {
    if (/离床/.test(scene.sceneName)) parts.push(`离床 ${mins} 分钟后`);
    else parts.push(`持续 ${mins} 分钟`);
  }
  const range = timeRangeOf(scene);
  if (range) parts.push(range);
  if (enabled) {
    if (callsMaster(scene)) parts.push("联动呼叫");
    else if (playsAudio(scene)) parts.push("语音播报");
  }
  return parts.length ? parts.join(" · ") : undefined;
}

export function sceneIsEnabled(scene: Scene): boolean {
  return !scene.isDisabled && Array.isArray(scene.actions) && scene.actions.length > 0;
}

function toAlarmItems(scenes: Scene[]): ConfiguredAlarmItem[] {
  return scenes
    .filter((s) => !s.isDisabled && !!s.sceneName?.trim())
    .map((s) => {
      const enabled = sceneIsEnabled(s);
      return {
        key: s.id || s.sceneName,
        sceneId: s.id,
        sceneName: s.sceneName,
        enabled,
        hint: describeAlarmForUser(s, enabled),
        scene: s,
      };
    });
}

/** 读取单台设备上已配置的告警列表（未配置的不展示） */
export async function loadDeviceAlarms(orgId: string, deviceId: string, force = false): Promise<ConfiguredAlarmItem[]> {
  const scenes = await fetchDeviceScenesCached(orgId, deviceId, force);
  // 若某条告警当前在平台已带有效动作，同步更新本地动作备份（方便后续无损还原）
  for (const s of scenes) {
    if (sceneIsEnabled(s) && s.actions?.length) {
      saveActionsForScene(orgId, deviceId, s, s.actions);
    }
  }
  return toAlarmItems(scenes);
}

let alertTypesCache: Promise<AlertType[]> | null = null;
function getAlertTypesOnce(): Promise<AlertType[]> {
  if (!alertTypesCache) {
    alertTypesCache = getAlertTypes().catch(() => {
      alertTypesCache = null;
      return [];
    });
  }
  return alertTypesCache;
}

/** 跨设备兜底：当本地没有动作备份时，按场景名称反推标准告警上报动作 Event_auto_trig */
async function inferFallbackActions(sceneName: string): Promise<SceneAction[] | undefined> {
  const clean = sceneName.trim();
  const recipe = getRecipe(clean);
  if (recipe?.defaultAlertTypeId) {
    return [{ type: "trigger", name: "Event_auto_trig", alertTypeId: recipe.defaultAlertTypeId }];
  }

  for (const [id, name] of Object.entries(DEFAULT_ALERT_TYPE_NAMES)) {
    if (name === clean || clean.includes(name) || name.includes(clean)) {
      return [{ type: "trigger", name: "Event_auto_trig", alertTypeId: id }];
    }
  }

  const allTypes = await getAlertTypesOnce();
  const exact =
    allTypes.find((t) => t.alertTypeName === clean && isOurAlertType(t)) ??
    allTypes.find((t) => t.alertTypeName === clean) ??
    allTypes.find((t) => (clean.includes(t.alertTypeName) || t.alertTypeName.includes(clean)) && isOurAlertType(t));
  if (exact) {
    return [{ type: "trigger", name: "Event_auto_trig", alertTypeId: exact.id }];
  }
  return undefined;
}

function sameScene(a: Scene, target: ConfiguredAlarmItem): boolean {
  if (target.sceneId && a.id) return a.id === target.sceneId;
  return a.sceneName === target.sceneName;
}

/**
 * 开启或关闭单台设备的某一条已配置告警：
 * - 关闭：保留场景本身，只清空该场景的 actions（[]）
 * - 开启：恢复备份的原 actions（或跨设备自动还原标准上报动作）
 */
export async function toggleDeviceAlarm({
  orgId,
  device,
  online,
  item,
  nextEnabled,
}: {
  orgId: string;
  device: Radar;
  online: boolean;
  item: ConfiguredAlarmItem;
  nextEnabled: boolean;
}): Promise<ConfiguredAlarmItem[]> {
  if (!online) {
    throw new Error("设备暂未连网，无法修改告警开关");
  }

  // 下发前实时读取一次最新平台列表，防止覆盖运维端刚变更的其他规则
  const current = await getDeviceScenes(device.id, { priority: "high" });
  const visible = current.filter((s) => !s.isDisabled);
  const idx = visible.findIndex((s) => sameScene(s, item));
  if (idx < 0) {
    invalidateDeviceScenes(orgId, device.id);
    throw new Error("该告警规则已不存在，请刷新后重试");
  }

  const targetScene = visible[idx]!;
  let actionsToSet: SceneAction[] = [];

  if (nextEnabled) {
    const restored = getSavedActionsForScene(orgId, device.id, targetScene) ?? (await inferFallbackActions(targetScene.sceneName));
    if (!restored?.length) {
      throw new Error("无法自动还原该自定义告警的执行动作，请在运维端重新启用");
    }
    actionsToSet = restored;
  } else {
    // 关闭前先保留一份现有动作，后续重新开启时无损恢复
    if (targetScene.actions?.length) {
      saveActionsForScene(orgId, device.id, targetScene, targetScene.actions);
    }
    actionsToSet = [];
  }

  const nextScenes: Scene[] = visible.map((s, i) => ({
    ...s,
    isDisabled: false,
    ...(i === idx ? { actions: actionsToSet } : {}),
  }));

  const before = (await getSceneIssueStatus(device.id).catch(() => ({ sceneIssueAt: undefined }))).sceneIssueAt;
  const filled = await fillVoiceIds(nextScenes, current, device.id);
  const seq = await saveDeviceScenes(device.sn, filled);
  const issued = await waitIssued({ id: device.id, sn: device.sn }, before, seq);
  if (issued.status !== "ok") {
    throw new Error(issued.text || "设备未应答，告警开关未生效");
  }

  if (nextEnabled) {
    clearSavedActionsForScene(orgId, device.id, targetScene);
  }
  invalidateDeviceScenes(orgId, device.id);
  const refreshed = await fetchDeviceScenesCached(orgId, device.id, true);
  return toAlarmItems(refreshed);
}

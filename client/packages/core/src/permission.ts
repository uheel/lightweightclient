import { md5 } from "js-md5";
import type { Session } from "./session";

/**
 * 平台的权限判断（与网页端 vendors.sdb 的 testPermission 一致）：
 * /sapi/permission/resources 返回的是 md5(`${orgId}:${userId}:${resKey}`) 列表，
 * resKey 是资源树里的菜单/操作编码，例如 MONITORING、ALERT_RADAR、SYSTEM_USER:add。
 * 超管（isSa）拥有全部权限。
 */
const cache = new WeakMap<string[], Set<string>>();

export function hasPermission(s: Session, resKey: string): boolean {
  if (s.isSa) return true;
  let set = cache.get(s.resources);
  if (!set) {
    set = new Set(s.resources);
    cache.set(s.resources, set);
  }
  return set.has(md5(`${s.orgId}:${s.userId}:${resKey}`));
}

export function hasAnyPermission(s: Session, resKeys: readonly string[]) {
  return resKeys.some((k) => hasPermission(s, k));
}

/** 机构管理员判定（与用户端 roles.ts 一致）：平台超管、机构管理员，或具备用户/角色管理权限 */
export function isOrgAdmin(s: Session | null | undefined): boolean {
  if (!s) return false;
  return s.isSa || s.isAdmin || hasAnyPermission(s, RES.orgAdmin);
}

/** 已从平台 /sapi/permission/resource-tree 核对过的资源编码（全部为末端菜单或操作码，不放父目录键以防越权误放行） */
export const RES = {
  /** 实时监测：房间全景、房间详情、床位全景、实时监护 */
  monitoring: ["MONITORING", "MONITORING_ROOM_PANORAMIC", "MONITORING_ROOM_VIEW", "MONITORING_BED_PANORAMIC", "MONITORING_MEMBER_PANORAMIC"],
  /** 告警记录 */
  alert: ["ALERT_RADAR", "ALERT_RADAR:view"],
  alertDelete: ["ALERT_RADAR:delete", "ALERT_RADAR:batchDelete"],
  /** 告警事件类型 */
  alertType: ["ALERT_TYPE", "ALERT_TYPE:view"],
  alertTypeUpdate: ["ALERT_TYPE:update"],
  /** 告警处理类型 */
  alertProcessType: ["ALERT_PROCESS_TYPE", "ALERT_PROCESS_TYPE:view"],
  /** 健康数据 */
  health: ["HEALTH", "HEALTH_RESPIRATORY_HEART_RATE", "COCKPIT_HEALTH_PORTRAIT"],
  /** 机构管理：用户、角色管理 */
  orgAdmin: ["SYSTEM_USER", "SYSTEM_ROLE"],
  /** 菜单定义与系统设置 */
  menuConfig: ["SYSTEM_MENU_CONFIG", "SYSTEM_MENU_CONFIG:view", "SYSTEM_MENU_CONFIG:update"],
  systemOrg: ["SYSTEM_MENU_SYSTEM:org"],
  systemTheme: ["SYSTEM_MENU_SYSTEM:theme"],
  /** 文件管理 */
  fileManager: ["SYSTEM_FILE_MANAGER"],
  /** 设备管理（雷达、护工手表、外设、主机、手表、戒指） */
  device: [
    "DEVICE_RADAR_MANAGE",
    "DEVICE_RADAR_MANAGE:view",
    "DEVICE_MONITOR_WATCH",
    "DEVICE_MONITOR_WATCH:view",
    "DEVICE_SLAVE",
    "DEVICE_SLAVE:view",
    "DEVICE_MASTER_MANAGE",
    "DEVICE_MASTER_MANAGE:view",
    "DEVICE_COLOFOO_WATCH",
    "DEVICE_COLOFOO_WATCH:view",
    "DEVICE_RING",
    "DEVICE_RING:view",
  ],
  radarAdd: ["DEVICE_RADAR_MANAGE:add"],
  radarUpdate: ["DEVICE_RADAR_MANAGE:update"],
  radarDelete: ["DEVICE_RADAR_MANAGE:delete"],
  radarConfig: ["DEVICE_RADAR_MANAGE:config", "DEVICE_RADAR_MANAGE:save-only", "DEVICE_RADAR_MANAGE:save-issue"],
  radarRead: ["DEVICE_RADAR_MANAGE:read", "DEVICE_RADAR_MANAGE:config"],
  radarScene: ["DEVICE_RADAR_MANAGE:scene-config"],
  radarToggle: ["DEVICE_RADAR_MANAGE:disable", "DEVICE_RADAR_MANAGE:enable"],
  radarSync: ["DEVICE_RADAR_MANAGE:sync"],
  radarLink: ["DEVICE_RADAR_MANAGE:link"],
  radarUnlink: ["DEVICE_RADAR_MANAGE:unlink"],
  watchAdd: ["DEVICE_MONITOR_WATCH:add"],
  watchUpdate: ["DEVICE_MONITOR_WATCH:update"],
  watchDelete: ["DEVICE_MONITOR_WATCH:delete"],
  watchCode: ["DEVICE_MONITOR_WATCH:code", "DEVICE_MONITOR_WATCH:view", "DEVICE_MONITOR_WATCH"],
  slaveAdd: ["DEVICE_SLAVE:add"],
  slaveUpdate: ["DEVICE_SLAVE:update"],
  slaveDelete: ["DEVICE_SLAVE:delete"],
  /** 批量场景告警（雷达场景设置） */
  scenes: ["DEVICE_RADAR_MANAGE", "DEVICE_RADAR_MANAGE:scene-config"],
  /** 空间与楼宇：楼栋、楼层、房间、床位、户型 */
  spaces: [
    "BASIC_INFO_BUILDING",
    "BASIC_INFO_BUILDING:view",
    "BASIC_INFO_FLOOR",
    "BASIC_INFO_FLOOR:view",
    "BASIC_INFO_ROOM",
    "BASIC_INFO_ROOM:view",
    "BASIC_INFO_BED",
    "BASIC_INFO_BED:view",
  ],
  /** 房间诊断（可看房间管理、房间详情或雷达管理） */
  rooms: [
    "BASIC_INFO_ROOM",
    "BASIC_INFO_ROOM:view",
    "MONITORING_ROOM_VIEW",
    "DEVICE_RADAR_MANAGE",
    "DEVICE_RADAR_MANAGE:view",
  ],
  /** 长者档案 */
  member: ["BASIC_INFO_MEMBER", "BASIC_INFO_MEMBER:view"],
  /** 护理人员与护理员组 */
  caregiver: [
    "BASIC_INFO_CAREGIVER",
    "BASIC_INFO_CAREGIVER:view",
    "BASIC_INFO_CAREGIVER_GROUP",
    "BASIC_INFO_CAREGIVER_GROUP:view",
  ],
  /** 步态分析 3 个终端模块 */
  gaitSensor: ["GAIT_SENSOR", "GAIT_SENSOR:view"],
  gaitUser: ["GAIT_MEMBER_USER", "GAIT_MEMBER_USER:view"],
  gaitRecord: ["GAIT_COLLECTION_RECORD", "GAIT_COLLECTION_RECORD:view"],
} as const;

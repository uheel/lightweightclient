import { formatPlatformDateTime } from "@radar/core";
import {
  DELIVERY_CONCLUSION_META,
  INTERFERENCE_RISK_OPTIONS,
  MOUNT_SURFACE_OPTIONS,
  NETWORK_TYPE_OPTIONS,
  POINT_PHOTO_CATEGORIES,
  POWER_CONDITION_OPTIONS,
  PROJECT_PHOTO_CATEGORIES,
  PROJECT_STAGE_META,
  SIGNAL_QUALITY_OPTIONS,
  SURVEY_CONCLUSION_META,
  SURVEY_PHOTO_CATEGORIES,
  SURVEY_SCENE_OPTIONS,
  type DeliveryConclusion,
  type DeliveryProject,
  type ProjectStage,
  type SurveyConclusion,
} from "@radar/setup/api/delivery";
import { INSTALL_DIR, INSTALL_TYPE } from "@radar/setup/api/device";
import type { Building, Floor } from "@radar/setup/api/space";
import { zonesOf, type QlConfig } from "@radar/setup/rooms/qinglan";

/** 项目管理与误录删除权限（机构管理员/超管，或具备雷达/房间更新权限） */
export const DELIVERY_MANAGE_PERM = {
  orgAdmin: true,
  anyOf: ["DEVICE_RADAR_MANAGE:update", "BASIC_INFO_ROOM:update"],
} as const;

const SCENE_MAP = new Map<string, string>(SURVEY_SCENE_OPTIONS.map((x) => [x.value, x.label]));
const SURFACE_MAP = new Map<string, string>(MOUNT_SURFACE_OPTIONS.map((x) => [x.value, x.label]));
const POWER_MAP = new Map<string, string>(POWER_CONDITION_OPTIONS.map((x) => [x.value, x.label]));
const NETWORK_MAP = new Map<string, string>(NETWORK_TYPE_OPTIONS.map((x) => [x.value, x.label]));
const SIGNAL_MAP = new Map<string, string>(SIGNAL_QUALITY_OPTIONS.map((x) => [x.value, x.label]));
const RISK_MAP = new Map<string, string>(INTERFERENCE_RISK_OPTIONS.map((x) => [x.key, x.label]));
const SURVEY_PHOTO_MAP = new Map<string, string>(SURVEY_PHOTO_CATEGORIES.map((x) => [x.key, x.label]));
const POINT_PHOTO_MAP = new Map<string, string>(POINT_PHOTO_CATEGORIES.map((x) => [x.key, x.label]));
const PROJECT_PHOTO_MAP = new Map<string, string>(PROJECT_PHOTO_CATEGORIES.map((x) => [x.key, x.label]));

export const sceneLabel = (v?: string) => (v ? SCENE_MAP.get(v) ?? v : "—");
export const mountSurfaceLabel = (v?: string) => (v ? SURFACE_MAP.get(v) ?? v : "—");
export const powerLabel = (v?: string) => (v ? POWER_MAP.get(v) ?? v : "—");
export const networkLabel = (v?: string) => (v ? NETWORK_MAP.get(v) ?? v : "—");
export const signalLabel = (v?: string) => (v ? SIGNAL_MAP.get(v) ?? v : "—");
export const riskLabel = (k: string) => RISK_MAP.get(k) ?? k;
export const mountTypeLabel = (v?: "top" | "side") => (v === "top" ? "顶装" : v === "side" ? "侧装" : "—");

export function photoCategoryLabel(kind: "survey" | "point" | "project", key?: string): string {
  if (!key) return "现场照片";
  const map = kind === "survey" ? SURVEY_PHOTO_MAP : kind === "point" ? POINT_PHOTO_MAP : PROJECT_PHOTO_MAP;
  return map.get(key) ?? key;
}

export function surveyConclusionTag(c: SurveyConclusion): { label: string; color: "success" | "warning" | "error" } {
  const m = SURVEY_CONCLUSION_META[c];
  return { label: m.label, color: m.cls === "ok" ? "success" : m.cls === "warn" ? "warning" : "error" };
}

export function deliveryConclusionTag(c: DeliveryConclusion): { label: string; color: "success" | "warning" | "error" } {
  const m = DELIVERY_CONCLUSION_META[c];
  return { label: m.label, color: m.cls === "ok" ? "success" : m.cls === "warn" ? "warning" : "error" };
}

export function projectStageTag(s: ProjectStage): { label: string; color: "processing" | "success" | "warning" } {
  const m = PROJECT_STAGE_META[s];
  return { label: m.label, color: m.cls === "ok" ? "success" : m.cls === "warn" ? "warning" : "processing" };
}

export function formatDateTime(iso?: string): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? formatPlatformDateTime(ms) : iso;
}

export function formatSyncClock(ms?: number): string {
  if (!ms) return "尚未同步";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatPlace(loc: { buildingName?: string; floorName?: string; roomName?: string; bedName?: string }): string {
  const parts = [loc.buildingName, loc.floorName, loc.roomName, loc.bedName].map((s) => s?.trim()).filter(Boolean) as string[];
  const dedup: string[] = [];
  for (const p of parts) {
    if (dedup[dedup.length - 1] !== p) dedup.push(p);
  }
  return dedup.join(" / ") || "—";
}

export function formatRoomDimensions(w?: number, l?: number, h?: number): string {
  const parts: string[] = [];
  if (w != null && l != null) parts.push(`${w}m × ${l}m`);
  else if (w != null) parts.push(`宽 ${w}m`);
  else if (l != null) parts.push(`长 ${l}m`);
  if (h != null) parts.push(`层高 ${h}m`);
  return parts.join(" · ") || "—";
}

export function formatMountLayout(cfg?: QlConfig): string {
  if (!cfg) return "—";
  const parts: string[] = [];
  if (cfg.installType === 0 || cfg.installType === 1) parts.push(INSTALL_TYPE[cfg.installType] ?? String(cfg.installType));
  if (cfg.installDirection) parts.push(`朝向 ${INSTALL_DIR[cfg.installDirection] ?? cfg.installDirection}`);
  if (cfg.installHeight) parts.push(`高度 ${cfg.installHeight}m`);
  const zones = zonesOf(cfg);
  if (zones.length) parts.push(`${zones.length} 个检测区`);
  return parts.join(" · ") || "已配置";
}

export function formatProjectScope(
  project: DeliveryProject,
  spaces?: { buildings: Building[]; floors: Floor[] },
): string {
  const hasFloors = !!(project.floorIds && project.floorIds.length > 0);
  const hasBuildings = !!(project.buildingIds && project.buildingIds.length > 0);
  if (!hasFloors && !hasBuildings) return "全机构范围";

  const bMap = new Map((spaces?.buildings ?? []).map((b) => [b.id, b.buildingName]));
  const fMap = new Map((spaces?.floors ?? []).map((f) => [f.id, f]));

  if (hasFloors) {
    const names = project.floorIds!.map((fid) => {
      const f = fMap.get(fid);
      if (!f) return fid;
      const bn = f.buildingId ? bMap.get(f.buildingId) : undefined;
      return bn ? `${bn} ${f.floorName}` : f.floorName;
    });
    return names.length <= 3 ? names.join("、") : `${names.slice(0, 3).join("、")} 等 ${names.length} 层`;
  }
  const bNames = project.buildingIds!.map((bid) => bMap.get(bid) ?? bid);
  return bNames.length <= 3 ? bNames.join("、") : `${bNames.slice(0, 3).join("、")} 等 ${bNames.length} 栋`;
}

export function sanitizeFileName(raw: string): string {
  return raw.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim() || "export";
}

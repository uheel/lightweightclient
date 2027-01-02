import { api, session, type RequestOptions } from "@radar/core/runtime";
import { evaluate, type Grade } from "../devices/angle";
import type { QlConfig } from "../rooms/qinglan";
import type { Radar } from "./device";
import { deleteOssFile } from "./oss";
import type { Room } from "./room";
import type { BedRow, Building, Floor } from "./space";

/**
 * 业务平台实施交付档案层（现场勘察记录 / 点位验收 / 项目总验收）。
 *
 * 持久化基于业务平台机构级通用设置（/sapi/setting, scope=2）与机构私有 OSS（/sapi/oss/*）：
 * - 索引键 `ops-client.delivery.index`：保存当前机构的项目列表与轻量摘要，支撑首屏单次读取；
 * - 分片详情键：按档案 ID 独立存储完整结构化内容与 32 位 OSS 文件 ID，降低并发写冲突。
 */

export const DELIVERY_SCHEMA_VERSION = 1;
const SCOPE_ORG = 2;

export const DELIVERY_INDEX_KEY = "ops-client.delivery.index";
export const surveyDetailKey = (id: string) => `ops-client.delivery.survey.${id}`;
export const pointDetailKey = (id: string) => `ops-client.delivery.point.${id}`;
export const projectAcceptanceKey = (projectId: string) => `ops-client.delivery.project.${projectId}.acceptance`;

export type DeliveryConclusion = "pass" | "conditional_pass" | "fail";
export type SurveyConclusion = "ready" | "conditional" | "blocked";
export type ProjectStage = "survey" | "installing" | "point_accepting" | "accepted";

export interface DeliveryCheckItem {
  key: string;
  label: string;
  category: string;
  required: boolean;
  passed: boolean;
  value: string;
  note: string;
}

export interface TaggedPhoto {
  id: string;
  fileId: string;
  category: string;
  caption?: string;
  width?: number;
  height?: number;
  takenAt: string;
}

export interface DeliveryProject {
  id: string;
  code: string;
  name: string;
  orgId: string;
  orgName: string;
  /** 空数组或未设置表示覆盖整个机构 */
  buildingIds?: string[];
  floorIds?: string[];
  stage: ProjectStage;
  contactName?: string;
  contactPhone?: string;
  address?: string;
  remarks?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

export type SurveySceneKey = "bedroom" | "bathroom" | "ward" | "corridor" | "living" | "other";
export type MountSurfaceKey = "concrete" | "gypsum" | "wood" | "aluminum" | "tile" | "other";
export type PowerConditionKey = "ready" | "needs_wiring" | "poe_or_dc" | "unknown";
export type NetworkTypeKey = "wifi_24g" | "4g" | "ethernet" | "weak";
export type SignalQualityKey = "good" | "fair" | "poor";

export interface FieldSurveyRecord {
  schemaVersion: number;
  id: string;
  recordNo: string;
  projectId: string;
  orgId: string;
  orgName: string;
  buildingId?: string;
  buildingName: string;
  floorId?: string;
  floorName?: string;
  roomId?: string;
  roomName: string;
  bedCount?: number;
  scenePreset: SurveySceneKey;
  roomWidthM?: number;
  roomLongM?: number;
  ceilingHeightM?: number;
  mountType: "top" | "side";
  recommendedMountHeightM?: number;
  mountSurface: MountSurfaceKey;
  powerCondition: PowerConditionKey;
  powerDistanceM?: number;
  networkType: NetworkTypeKey;
  wifiSsid?: string;
  signalQuality: SignalQualityKey;
  interferenceRisks: string[];
  checklist: DeliveryCheckItem[];
  conclusion: SurveyConclusion;
  rectificationNote?: string;
  remarks?: string;
  photos: TaggedPhoto[];
  surveyorName: string;
  surveyorSignatureFileId?: string;
  customerName?: string;
  customerSignatureFileId?: string;
  surveyedAt: string;
  updatedAt: string;
}

export interface FieldSurveySummary {
  id: string;
  recordNo: string;
  projectId: string;
  buildingId?: string;
  buildingName: string;
  floorId?: string;
  floorName?: string;
  roomId?: string;
  roomName: string;
  scenePreset: SurveySceneKey;
  mountType: "top" | "side";
  recommendedMountHeightM?: number;
  networkType: NetworkTypeKey;
  powerCondition: PowerConditionKey;
  interferenceCount: number;
  conclusion: SurveyConclusion;
  photoCount: number;
  coverPhotoFileId?: string;
  surveyorName: string;
  surveyedAt: string;
  updatedAt: string;
}

export interface PointAcceptanceRecord {
  schemaVersion: number;
  id: string;
  reportNo: string;
  projectId?: string;
  pointKey: string;
  linkedSurveyId?: string;
  orgId: string;
  orgName: string;
  buildingId?: string;
  buildingName?: string;
  floorId?: string;
  floorName?: string;
  roomId?: string;
  roomName?: string;
  bedName?: string;
  sn: string;
  deviceId?: string;
  deviceName?: string;
  deviceType?: number;
  firmwareVersion?: string;
  roomWidthM?: number;
  roomLongM?: number;
  radarLayoutConfig?: QlConfig;
  angle?: { x: number; y: number; z: number };
  angleDriftDeg?: number;
  anglePass?: boolean;
  onlineAtAccept?: boolean;
  rssi?: number;
  checklist: DeliveryCheckItem[];
  result: DeliveryConclusion;
  photos: TaggedPhoto[];
  installerName: string;
  installerSignatureFileId?: string;
  customerName?: string;
  customerSignatureFileId?: string;
  remarks?: string;
  acceptedAt: string;
  updatedAt: string;
}

export interface PointAcceptanceSummary {
  id: string;
  reportNo: string;
  projectId?: string;
  pointKey: string;
  sn: string;
  deviceName?: string;
  deviceType?: number;
  buildingId?: string;
  buildingName?: string;
  floorId?: string;
  floorName?: string;
  roomId?: string;
  roomName?: string;
  result: DeliveryConclusion;
  passed: boolean;
  anglePass?: boolean;
  photoCount: number;
  coverPhotoFileId?: string;
  installerName: string;
  customerName?: string;
  acceptedAt: string;
  updatedAt: string;
}

export interface ProjectPointSnapshotItem {
  pointKey: string;
  roomName: string;
  buildingName?: string;
  floorName?: string;
  sn?: string;
  deviceName?: string;
  accepted: boolean;
  reportNo?: string;
  result?: DeliveryConclusion;
  acceptedAt?: string;
}

export interface ProjectAcceptanceRecord {
  schemaVersion: number;
  id: string;
  reportNo: string;
  projectId: string;
  orgId: string;
  orgName: string;
  projectName: string;
  totalPoints: number;
  acceptedPoints: number;
  passedPoints: number;
  unacceptedPoints: number;
  surveyedCount: number;
  pointSnapshots: ProjectPointSnapshotItem[];
  checklist: DeliveryCheckItem[];
  result: DeliveryConclusion;
  photos: TaggedPhoto[];
  installerName: string;
  installerSignatureFileId?: string;
  customerOrg?: string;
  customerName: string;
  customerTitle?: string;
  customerSignatureFileId?: string;
  remarks?: string;
  acceptedAt: string;
  updatedAt: string;
}

export interface ProjectAcceptanceSummary {
  id: string;
  reportNo: string;
  projectId: string;
  result: DeliveryConclusion;
  passed: boolean;
  totalPoints: number;
  acceptedPoints: number;
  passedPoints: number;
  photoCount: number;
  coverPhotoFileId?: string;
  installerName: string;
  customerName: string;
  acceptedAt: string;
  updatedAt: string;
}

export interface DeliveryOrgIndex {
  schemaVersion: number;
  updatedAt: string;
  projects: DeliveryProject[];
  surveys: FieldSurveySummary[];
  pointAcceptances: PointAcceptanceSummary[];
  projectAcceptances: ProjectAcceptanceSummary[];
}

export interface DerivedProjectPoint {
  pointKey: string;
  roomId?: string;
  roomName: string;
  buildingId?: string;
  buildingName?: string;
  floorId?: string;
  floorName?: string;
  bedCount?: number;
  radar?: Radar;
  sn?: string;
  deviceName?: string;
  deviceType?: number;
  online: boolean;
  survey?: FieldSurveySummary;
  acceptance?: PointAcceptanceSummary;
  accepted: boolean;
}

export interface ProjectPointStats {
  totalPoints: number;
  acceptedPoints: number;
  passedPoints: number;
  unacceptedPoints: number;
  onlinePoints: number;
  surveyedCount: number;
  completionRate: number;
}

// ---------- 选项目录 ----------

export const SURVEY_SCENE_OPTIONS: ReadonlyArray<{ value: SurveySceneKey; label: string }> = [
  { value: "bedroom", label: "卧室/长者房" },
  { value: "bathroom", label: "卫生间/洗浴间" },
  { value: "ward", label: "多人病房/护理室" },
  { value: "living", label: "客厅/起居室" },
  { value: "corridor", label: "走廊/公共区" },
  { value: "other", label: "其他空间" },
];

export const MOUNT_SURFACE_OPTIONS: ReadonlyArray<{ value: MountSurfaceKey; label: string }> = [
  { value: "concrete", label: "混凝土/砖墙" },
  { value: "gypsum", label: "石膏板吊顶/隔墙" },
  { value: "aluminum", label: "铝扣板吊顶" },
  { value: "wood", label: "木质/饰面板" },
  { value: "tile", label: "瓷砖墙面" },
  { value: "other", label: "其他材质" },
];

export const POWER_CONDITION_OPTIONS: ReadonlyArray<{ value: PowerConditionKey; label: string }> = [
  { value: "ready", label: "点位附近已有电源" },
  { value: "needs_wiring", label: "需拉线/加装插座" },
  { value: "poe_or_dc", label: "弱电直流/集中供电" },
  { value: "unknown", label: "待现场电工确认" },
];

export const NETWORK_TYPE_OPTIONS: ReadonlyArray<{ value: NetworkTypeKey; label: string }> = [
  { value: "wifi_24g", label: "2.4GHz Wi-Fi" },
  { value: "4g", label: "4G 蜂窝网络" },
  { value: "ethernet", label: "有线/AP 扩展" },
  { value: "weak", label: "暂无稳定网络" },
];

export const SIGNAL_QUALITY_OPTIONS: ReadonlyArray<{ value: SignalQualityKey; label: string }> = [
  { value: "good", label: "良好" },
  { value: "fair", label: "一般" },
  { value: "poor", label: "较弱" },
];

export const INTERFERENCE_RISK_OPTIONS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "fan", label: "电风扇/吊扇" },
  { key: "ac_vent", label: "空调出风口" },
  { key: "curtain", label: "飘动窗帘" },
  { key: "glass_mirror", label: "大面积玻璃/镜面" },
  { key: "metal_partition", label: "金属隔断/护栏" },
  { key: "green_plant", label: "大型绿植" },
  { key: "water_steam", label: "淋浴水汽" },
  { key: "adjacent_wall", label: "轻质隔墙透穿" },
];

export const SURVEY_PHOTO_CATEGORIES: ReadonlyArray<{ key: string; label: string }> = [
  { key: "room_overview", label: "房间全景" },
  { key: "mount_spot", label: "拟装点位" },
  { key: "power_net", label: "电源/网络" },
  { key: "interference", label: "干扰源" },
  { key: "floorplan", label: "户型草图" },
  { key: "other", label: "其他" },
];

export const POINT_PHOTO_CATEGORIES: ReadonlyArray<{ key: string; label: string }> = [
  { key: "install_closeup", label: "安装近照" },
  { key: "room_panorama", label: "房间全景" },
  { key: "live_verify", label: "实时调试" },
  { key: "wiring_power", label: "走线供电" },
  { key: "other", label: "其他" },
];

export const PROJECT_PHOTO_CATEGORIES: ReadonlyArray<{ key: string; label: string }> = [
  { key: "signed_sheet", label: "签收单拍照" },
  { key: "site_overview", label: "项目现场" },
  { key: "training_handover", label: "培训交接" },
  { key: "other", label: "其他" },
];

export const SURVEY_CONCLUSION_META: Record<SurveyConclusion, { label: string; cls: "ok" | "warn" | "err" }> = {
  ready: { label: "可直接实施", cls: "ok" },
  conditional: { label: "需整改后实施", cls: "warn" },
  blocked: { label: "暂不具备条件", cls: "err" },
};

export const DELIVERY_CONCLUSION_META: Record<DeliveryConclusion, { label: string; cls: "ok" | "warn" | "err" }> = {
  pass: { label: "验收通过", cls: "ok" },
  conditional_pass: { label: "有条件通过", cls: "warn" },
  fail: { label: "未通过", cls: "err" },
};

export const PROJECT_STAGE_META: Record<ProjectStage, { label: string; cls: "primary" | "ok" | "warn" }> = {
  survey: { label: "现场勘察中", cls: "primary" },
  installing: { label: "安装实施中", cls: "primary" },
  point_accepting: { label: "点位验收中", cls: "warn" },
  accepted: { label: "已总验收", cls: "ok" },
};

// ---------- 默认清单模板 ----------

export function defaultSurveyChecklist(): DeliveryCheckItem[] {
  return [
    { key: "space_clearance", label: "安装面净空充足，无灯具/横梁遮挡探测视场", category: "space", required: true, passed: true, value: "符合", note: "" },
    { key: "power_path", label: "供电位置与走线路径明确，满足安全规范", category: "power", required: true, passed: true, value: "确认", note: "" },
    { key: "net_coverage", label: "现场 2.4GHz Wi-Fi 或 4G 信号经实测可用", category: "network", required: true, passed: true, value: "可用", note: "" },
    { key: "interference_checked", label: "已完成风扇、空调、窗帘、隔墙等干扰源排查", category: "env", required: true, passed: true, value: "已排查", note: "" },
    { key: "mount_fixation", label: "墙体/吊顶材质可可靠承重并固定支架", category: "hardware", required: true, passed: true, value: "可靠", note: "" },
  ];
}

export function defaultPointChecklist(opts?: {
  angleText?: string;
  anglePass?: boolean;
  hasLayout?: boolean;
  online?: boolean;
}): DeliveryCheckItem[] {
  return [
    {
      key: "net_online",
      label: "设备已完成入库配网，平台在线心跳正常",
      category: "network",
      required: true,
      passed: opts?.online !== false,
      value: opts?.online === false ? "待上线" : "在线正常",
      note: "",
    },
    {
      key: "mount_angle",
      label: "安装高度及三轴倾角核验达标（±2°）",
      category: "hardware",
      required: true,
      passed: opts?.anglePass !== false,
      value: opts?.angleText || "合格",
      note: "",
    },
    {
      key: "room_layout",
      label: "房间边界、监护床与干扰排除区已下发确认",
      category: "calibration",
      required: true,
      passed: opts?.hasLayout !== false,
      value: opts?.hasLayout === false ? "待核对" : "已生效",
      note: "",
    },
    {
      key: "live_verify",
      label: "实时平面图人员定位、姿态识别与告警联动验收通过",
      category: "functional",
      required: true,
      passed: true,
      value: "通过",
      note: "",
    },
    {
      key: "site_tidy",
      label: "支架紧固牢靠、线槽整齐美观、施工现场清理完成",
      category: "handover",
      required: false,
      passed: true,
      value: "合格",
      note: "",
    },
  ];
}

export function defaultProjectChecklist(): DeliveryCheckItem[] {
  return [
    { key: "all_devices_online", label: "项目范围内点位雷达安装完毕且在线稳定", category: "hardware", required: true, passed: true, value: "已完成", note: "" },
    { key: "zone_and_alarm_test", label: "典型房型区域标定与跌倒/离床等告警抽测通过", category: "functional", required: true, passed: true, value: "通过", note: "" },
    { key: "notify_chain", label: "管理主机、护工手表或移动端告警推送链路联调正常", category: "integration", required: true, passed: true, value: "正常", note: "" },
    { key: "archives_ready", label: "现场勘察记录与点位验收档案已归档齐全", category: "docs", required: true, passed: true, value: "齐全", note: "" },
    { key: "training_done", label: "客户/运维人员日常监护与告警处理培训交接完成", category: "handover", required: true, passed: true, value: "已完成", note: "" },
  ];
}

// ---------- 纯函数工具 ----------

export function emptyDeliveryIndex(): DeliveryOrgIndex {
  return {
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    updatedAt: new Date(0).toISOString(),
    projects: [],
    surveys: [],
    pointAcceptances: [],
    projectAcceptances: [],
  };
}

export function pointKeyForSn(sn: string): string {
  return `sn:${sn.trim().toLowerCase()}`;
}

export function pointKeyForRoom(roomId: string): string {
  return `room:${roomId.trim()}`;
}

export type PointAcceptanceBlockReason =
  | "unbound_device"
  | "disabled_device"
  | "unbound_room"
  | "not_installed";

export interface PointAcceptanceEligibility {
  allowed: boolean;
  reason?: PointAcceptanceBlockReason;
  shortLabel?: string;
  message?: string;
}

/**
 * 校验点位或雷达是否满足「点位拍照验收」前置条件：
 * 1. 点位必须已绑定雷达设备（具备有效 SN）；
 * 2. 雷达必须处于启用状态；
 * 3. 雷达必须已绑定房间（具备 roomId）；
 * 4. 雷达必须已完成安装上线（当前在线）。
 */
export function checkPointAcceptanceEligibility(input: {
  sn?: string;
  roomId?: string;
  isDisabled?: boolean;
  online?: boolean;
}): PointAcceptanceEligibility {
  if (!input.sn?.trim()) {
    return {
      allowed: false,
      reason: "unbound_device",
      shortLabel: "未绑定设备",
      message: "点位尚未绑定雷达设备，请先完成设备绑定与安装后再进行点位拍照验收",
    };
  }
  if (input.isDisabled) {
    return {
      allowed: false,
      reason: "disabled_device",
      shortLabel: "设备已停用",
      message: "当前雷达已停用，不允许进行点位拍照验收",
    };
  }
  if (!input.roomId?.trim()) {
    return {
      allowed: false,
      reason: "unbound_room",
      shortLabel: "未绑定房间",
      message: "雷达尚未绑定房间，请先完成房间绑定与安装后再进行点位拍照验收",
    };
  }
  if (!input.online) {
    return {
      allowed: false,
      reason: "not_installed",
      shortLabel: "未安装上线",
      message: "设备尚未安装上线（当前离线），请先通电配网并确认在线后再进行点位拍照验收",
    };
  }
  return { allowed: true };
}

export function generateRecordId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${ts}_${rnd}`;
}

export function generateArchiveNo(prefix: "PRJ" | "SRV" | "PT" | "PA", now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${y}${m}${d}-${suffix}`;
}

export function evaluateMountAngle(
  angle: { x: number; y: number; z: number } | undefined,
  installType: 0 | 1 = 1,
): { grade: Grade; pass: boolean; maxDriftDeg: number; summary: string } | undefined {
  if (!angle) return undefined;
  const ev = evaluate(angle, installType);
  const maxDriftDeg = Number(Math.max(...ev.axes.map((a) => Math.abs(a.dev))).toFixed(2));
  const pass = ev.grade !== "bad";
  return {
    grade: ev.grade,
    pass,
    maxDriftDeg,
    summary: `${ev.name}最大偏差 ${maxDriftDeg.toFixed(1)}°（${pass ? "±2° 达标" : "超出 ±2°"}）`,
  };
}

export function toSurveySummary(r: FieldSurveyRecord): FieldSurveySummary {
  return {
    id: r.id,
    recordNo: r.recordNo,
    projectId: r.projectId,
    buildingId: r.buildingId,
    buildingName: r.buildingName,
    floorId: r.floorId,
    floorName: r.floorName,
    roomId: r.roomId,
    roomName: r.roomName,
    scenePreset: r.scenePreset,
    mountType: r.mountType,
    recommendedMountHeightM: r.recommendedMountHeightM,
    networkType: r.networkType,
    powerCondition: r.powerCondition,
    interferenceCount: r.interferenceRisks.length,
    conclusion: r.conclusion,
    photoCount: r.photos.length,
    coverPhotoFileId: r.photos[0]?.fileId,
    surveyorName: r.surveyorName,
    surveyedAt: r.surveyedAt,
    updatedAt: r.updatedAt,
  };
}

export function toPointAcceptanceSummary(r: PointAcceptanceRecord): PointAcceptanceSummary {
  return {
    id: r.id,
    reportNo: r.reportNo,
    projectId: r.projectId,
    pointKey: r.pointKey,
    sn: r.sn,
    deviceName: r.deviceName,
    deviceType: r.deviceType,
    buildingId: r.buildingId,
    buildingName: r.buildingName,
    floorId: r.floorId,
    floorName: r.floorName,
    roomId: r.roomId,
    roomName: r.roomName,
    result: r.result,
    passed: r.result !== "fail",
    anglePass: r.anglePass,
    photoCount: r.photos.length,
    coverPhotoFileId: r.photos[0]?.fileId,
    installerName: r.installerName,
    customerName: r.customerName,
    acceptedAt: r.acceptedAt,
    updatedAt: r.updatedAt,
  };
}

export function toProjectAcceptanceSummary(r: ProjectAcceptanceRecord): ProjectAcceptanceSummary {
  return {
    id: r.id,
    reportNo: r.reportNo,
    projectId: r.projectId,
    result: r.result,
    passed: r.result !== "fail",
    totalPoints: r.totalPoints,
    acceptedPoints: r.acceptedPoints,
    passedPoints: r.passedPoints,
    photoCount: r.photos.length,
    coverPhotoFileId: r.photos[0]?.fileId,
    installerName: r.installerName,
    customerName: r.customerName,
    acceptedAt: r.acceptedAt,
    updatedAt: r.updatedAt,
  };
}

export interface DeliveryIndexMutation {
  upsertProject?: DeliveryProject;
  removeProjectId?: string;
  upsertSurvey?: FieldSurveySummary;
  removeSurveyId?: string;
  upsertPointAcceptance?: PointAcceptanceSummary;
  removePointAcceptanceId?: string;
  upsertProjectAcceptance?: ProjectAcceptanceSummary;
  removeProjectAcceptanceProjectId?: string;
  nowIso?: string;
}

function upsertById<T extends { id: string; updatedAt: string }>(list: T[], item: T): T[] {
  const rest = list.filter((x) => x.id !== item.id);
  return [item, ...rest].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** 并发安全的索引合并：基于最新拉取的索引应用单次增量变更 */
export function mergeDeliveryIndex(base: DeliveryOrgIndex, mutation: DeliveryIndexMutation): DeliveryOrgIndex {
  const nowIso = mutation.nowIso ?? new Date().toISOString();
  let projects = [...base.projects];
  let surveys = [...base.surveys];
  let pointAcceptances = [...base.pointAcceptances];
  let projectAcceptances = [...base.projectAcceptances];

  if (mutation.upsertProject) {
    projects = upsertById(projects, mutation.upsertProject);
  }
  if (mutation.removeProjectId) {
    const pid = mutation.removeProjectId;
    projects = projects.filter((p) => p.id !== pid);
    surveys = surveys.filter((s) => s.projectId !== pid);
    projectAcceptances = projectAcceptances.filter((a) => a.projectId !== pid);
  }
  if (mutation.upsertSurvey) {
    surveys = upsertById(surveys, mutation.upsertSurvey);
  }
  if (mutation.removeSurveyId) {
    surveys = surveys.filter((s) => s.id !== mutation.removeSurveyId);
  }
  if (mutation.upsertPointAcceptance) {
    // 同一 pointKey 保留最新一条有效摘要，同时兼容同 id 覆盖更新
    const next = mutation.upsertPointAcceptance;
    pointAcceptances = [
      next,
      ...pointAcceptances.filter((x) => x.id !== next.id && x.pointKey !== next.pointKey),
    ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  if (mutation.removePointAcceptanceId) {
    pointAcceptances = pointAcceptances.filter((x) => x.id !== mutation.removePointAcceptanceId);
  }
  if (mutation.upsertProjectAcceptance) {
    const next = mutation.upsertProjectAcceptance;
    projectAcceptances = [
      next,
      ...projectAcceptances.filter((x) => x.id !== next.id && x.projectId !== next.projectId),
    ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    // 同步推进项目阶段为已总验收
    projects = projects.map((p) =>
      p.id === next.projectId
        ? { ...p, stage: next.passed ? "accepted" : "point_accepting", updatedAt: nowIso }
        : p,
    );
  }
  if (mutation.removeProjectAcceptanceProjectId) {
    const pid = mutation.removeProjectAcceptanceProjectId;
    projectAcceptances = projectAcceptances.filter((a) => a.projectId !== pid);
    projects = projects.map((p) =>
      p.id === pid && p.stage === "accepted" ? { ...p, stage: "point_accepting", updatedAt: nowIso } : p,
    );
  }

  return {
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    updatedAt: nowIso,
    projects,
    surveys,
    pointAcceptances,
    projectAcceptances,
  };
}

/** 按楼栋/楼层范围匹配最具体的实施项目（用于从快配/设备详情发起点位验收时自动归属项目） */
export function matchProjectForLocation(
  projects: DeliveryProject[],
  loc: { buildingId?: string; floorId?: string },
): DeliveryProject | undefined {
  if (!projects.length) return undefined;
  const active = projects.filter((p) => p.stage !== "accepted");
  const pool = active.length ? active : projects;

  if (loc.floorId) {
    const byFloor = pool.find((p) => p.floorIds?.length && p.floorIds.includes(loc.floorId!));
    if (byFloor) return byFloor;
  }
  if (loc.buildingId) {
    const byBld = pool.find(
      (p) => (!p.floorIds || p.floorIds.length === 0) && p.buildingIds?.length && p.buildingIds.includes(loc.buildingId!),
    );
    if (byBld) return byBld;
  }
  const wholeOrg = pool.find(
    (p) => (!p.buildingIds || p.buildingIds.length === 0) && (!p.floorIds || p.floorIds.length === 0),
  );
  return wholeOrg ?? pool[0];
}

export function isLocationInProjectScope(
  project: DeliveryProject,
  loc: { buildingId?: string; floorId?: string },
): boolean {
  const hasFloors = !!(project.floorIds && project.floorIds.length > 0);
  const hasBuildings = !!(project.buildingIds && project.buildingIds.length > 0);
  if (!hasFloors && !hasBuildings) return true;
  if (hasFloors) {
    return !!(loc.floorId && project.floorIds!.includes(loc.floorId));
  }
  return !!(loc.buildingId && project.buildingIds!.includes(loc.buildingId));
}

export function findLatestPointAcceptanceBySn(
  index: DeliveryOrgIndex | undefined,
  sn: string,
): PointAcceptanceSummary | undefined {
  if (!index || !sn) return undefined;
  const key = pointKeyForSn(sn);
  const lower = sn.trim().toLowerCase();
  return index.pointAcceptances.find((a) => a.pointKey === key || a.sn.trim().toLowerCase() === lower);
}

/**
 * 聚合项目点位清单：
 * 1. 纳入项目楼栋/楼层范围内的全部有效雷达设备（按 SN 生成点位）；
 * 2. 纳入该项目已勘察但尚未装机的房间（按 roomId 生成点位，装机后自动合并到对应雷达点位）；
 * 3. 自动关联每条点位对应的最新勘察摘要与最新点位验收单。
 */
export function buildProjectPoints(
  project: DeliveryProject,
  spaces: { buildings: Building[]; floors: Floor[]; rooms: Room[]; beds: BedRow[] },
  radars: Radar[],
  index: DeliveryOrgIndex,
): { points: DerivedProjectPoint[]; stats: ProjectPointStats } {
  const roomMap = new Map(spaces.rooms.map((r) => [r.id, r]));
  const bedsByRoom = new Map<string, number>();
  for (const b of spaces.beds) {
    bedsByRoom.set(b.roomId, (bedsByRoom.get(b.roomId) ?? 0) + 1);
  }

  const projectSurveys = index.surveys.filter((s) => s.projectId === project.id);
  const surveyByRoom = new Map<string, FieldSurveySummary>();
  for (const s of projectSurveys) {
    if (s.roomId && !surveyByRoom.has(s.roomId)) {
      surveyByRoom.set(s.roomId, s);
    }
  }

  const accByPointKey = new Map<string, PointAcceptanceSummary>();
  const accBySn = new Map<string, PointAcceptanceSummary>();
  for (const a of index.pointAcceptances) {
    if (!accByPointKey.has(a.pointKey)) accByPointKey.set(a.pointKey, a);
    if (a.sn && !accBySn.has(a.sn.toLowerCase())) accBySn.set(a.sn.toLowerCase(), a);
  }

  const points: DerivedProjectPoint[] = [];
  const coveredRooms = new Set<string>();
  const isWholeOrg =
    (!project.buildingIds || project.buildingIds.length === 0) &&
    (!project.floorIds || project.floorIds.length === 0);

  for (const d of radars) {
    if (d.isDisabled) continue;
    const room = d.roomId ? roomMap.get(d.roomId) : undefined;
    const inScope = room
      ? isLocationInProjectScope(project, { buildingId: room.buildingId, floorId: room.floorId })
      : isWholeOrg;
    if (!inScope) continue;

    if (d.roomId) coveredRooms.add(d.roomId);
    const pKey = pointKeyForSn(d.sn);
    const acceptance = accByPointKey.get(pKey) ?? accBySn.get(d.sn.toLowerCase());
    const survey = d.roomId ? surveyByRoom.get(d.roomId) : undefined;
    points.push({
      pointKey: pKey,
      roomId: d.roomId,
      roomName: d.roomName || room?.roomName || d.deviceName || d.sn,
      buildingId: room?.buildingId,
      buildingName: room?.buildingName,
      floorId: room?.floorId,
      floorName: room?.floorName,
      bedCount: d.roomId ? bedsByRoom.get(d.roomId) ?? room?.bedCount : undefined,
      radar: d,
      sn: d.sn,
      deviceName: d.deviceName,
      deviceType: d.deviceType,
      online: !!d.isOnline,
      survey,
      acceptance,
      accepted: !!acceptance?.passed,
    });
  }

  // 补充已勘察但尚未装机绑定的点位
  for (const s of projectSurveys) {
    if (s.roomId && coveredRooms.has(s.roomId)) continue;
    const pKey = s.roomId ? pointKeyForRoom(s.roomId) : `survey:${s.id}`;
    if (points.some((p) => p.pointKey === pKey)) continue;
    const acceptance = accByPointKey.get(pKey);
    points.push({
      pointKey: pKey,
      roomId: s.roomId,
      roomName: s.roomName,
      buildingId: s.buildingId,
      buildingName: s.buildingName,
      floorId: s.floorId,
      floorName: s.floorName,
      bedCount: s.roomId ? bedsByRoom.get(s.roomId) : undefined,
      online: false,
      survey: s,
      acceptance,
      accepted: !!acceptance?.passed,
    });
  }

  points.sort((a, b) => {
    if (a.accepted !== b.accepted) return a.accepted ? 1 : -1;
    const pa = `${a.buildingName ?? ""}${a.floorName ?? ""}${a.roomName}`;
    const pb = `${b.buildingName ?? ""}${b.floorName ?? ""}${b.roomName}`;
    return pa.localeCompare(pb, "zh-CN");
  });

  const totalPoints = points.length;
  const acceptedPoints = points.filter((p) => !!p.acceptance).length;
  const passedPoints = points.filter((p) => p.accepted).length;
  const onlinePoints = points.filter((p) => p.online).length;
  const unacceptedPoints = Math.max(0, totalPoints - passedPoints);
  const completionRate = totalPoints > 0 ? Math.round((passedPoints / totalPoints) * 100) : 0;

  return {
    points,
    stats: {
      totalPoints,
      acceptedPoints,
      passedPoints,
      unacceptedPoints,
      onlinePoints,
      surveyedCount: projectSurveys.length,
      completionRate,
    },
  };
}

// ---------- 业务平台 /sapi/setting 读写 ----------

async function readSettingJson<T>(key: string, opts?: Pick<RequestOptions, "signal" | "priority">): Promise<T | undefined> {
  const raw = (await api.get<string>("/sapi/setting", { ...opts, params: { key, scope: SCOPE_ORG } })).data;
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

async function writeSettingJson(key: string, value: unknown): Promise<void> {
  await api.post(
    "/sapi/setting",
    { key, value: JSON.stringify(value), scope: SCOPE_ORG },
    { priority: "high" },
  );
}

async function deleteSettingKey(key: string): Promise<void> {
  await api.del("/sapi/setting", { params: { key, scope: SCOPE_ORG }, priority: "high" }).catch(() => {});
}

export async function getDeliveryIndex(opts?: Pick<RequestOptions, "signal" | "priority">): Promise<DeliveryOrgIndex> {
  const data = await readSettingJson<Partial<DeliveryOrgIndex>>(DELIVERY_INDEX_KEY, opts);
  if (!data) return emptyDeliveryIndex();
  return {
    schemaVersion: data.schemaVersion ?? DELIVERY_SCHEMA_VERSION,
    updatedAt: data.updatedAt ?? new Date(0).toISOString(),
    projects: Array.isArray(data.projects) ? data.projects : [],
    surveys: Array.isArray(data.surveys) ? data.surveys : [],
    pointAcceptances: Array.isArray(data.pointAcceptances) ? data.pointAcceptances : [],
    projectAcceptances: Array.isArray(data.projectAcceptances) ? data.projectAcceptances : [],
  };
}

async function commitIndexMutation(mutation: DeliveryIndexMutation): Promise<DeliveryOrgIndex> {
  const latest = await getDeliveryIndex({ priority: "high" });
  const merged = mergeDeliveryIndex(latest, mutation);
  await writeSettingJson(DELIVERY_INDEX_KEY, merged);
  return merged;
}

export async function saveDeliveryProject(
  input: Omit<DeliveryProject, "id" | "code" | "orgId" | "orgName" | "createdAt" | "createdBy" | "updatedAt" | "updatedBy"> & {
    id?: string;
    code?: string;
    createdAt?: string;
    createdBy?: string;
  },
): Promise<{ project: DeliveryProject; index: DeliveryOrgIndex }> {
  const cur = session.get();
  if (!cur) throw new Error("请先登录业务平台账号");
  const nowIso = new Date().toISOString();
  const actor = cur.realName || cur.nickName || cur.userName;
  const project: DeliveryProject = {
    ...input,
    id: input.id || generateRecordId("prj"),
    code: input.code || generateArchiveNo("PRJ"),
    orgId: cur.orgId,
    orgName: cur.orgName,
    createdAt: input.createdAt || nowIso,
    createdBy: input.createdBy || actor,
    updatedAt: nowIso,
    updatedBy: actor,
  };
  const index = await commitIndexMutation({ upsertProject: project, nowIso });
  return { project, index };
}

export function collectRecordOssFileIds(
  record?:
    | Pick<FieldSurveyRecord, "photos" | "surveyorSignatureFileId" | "customerSignatureFileId">
    | Pick<PointAcceptanceRecord, "photos" | "installerSignatureFileId" | "customerSignatureFileId">
    | Pick<ProjectAcceptanceRecord, "photos" | "installerSignatureFileId" | "customerSignatureFileId">,
): string[] {
  if (!record) return [];
  const ids = new Set<string>();
  for (const p of record.photos ?? []) {
    if (p.fileId) ids.add(p.fileId);
  }
  if ("surveyorSignatureFileId" in record && record.surveyorSignatureFileId) ids.add(record.surveyorSignatureFileId);
  if ("installerSignatureFileId" in record && record.installerSignatureFileId) ids.add(record.installerSignatureFileId);
  if (record.customerSignatureFileId) ids.add(record.customerSignatureFileId);
  return [...ids];
}

async function cleanOssFiles(fileIds: readonly string[]): Promise<void> {
  if (!fileIds.length) return;
  await Promise.allSettled(fileIds.map((fid) => deleteOssFile(fid)));
}

export async function deleteDeliveryProject(
  projectId: string,
  opts?: { cleanOss?: boolean },
): Promise<DeliveryOrgIndex> {
  const latest = await getDeliveryIndex({ priority: "high" });
  const surveyIds = latest.surveys.filter((s) => s.projectId === projectId).map((s) => s.id);
  const ossIds = new Set<string>();
  if (opts?.cleanOss) {
    const [pa, ...srvs] = await Promise.all([
      getProjectAcceptance(projectId).catch(() => undefined),
      ...surveyIds.map((sid) => getFieldSurvey(sid).catch(() => undefined)),
    ]);
    for (const fid of collectRecordOssFileIds(pa)) ossIds.add(fid);
    for (const s of srvs) {
      for (const fid of collectRecordOssFileIds(s)) ossIds.add(fid);
    }
  }
  await Promise.all([
    deleteSettingKey(projectAcceptanceKey(projectId)),
    ...surveyIds.map((sid) => deleteSettingKey(surveyDetailKey(sid))),
  ]);
  const index = await commitIndexMutation({ removeProjectId: projectId });
  if (opts?.cleanOss && ossIds.size) await cleanOssFiles([...ossIds]);
  return index;
}

export async function getFieldSurvey(id: string): Promise<FieldSurveyRecord | undefined> {
  return readSettingJson<FieldSurveyRecord>(surveyDetailKey(id), { priority: "high" });
}

export async function saveFieldSurvey(record: FieldSurveyRecord): Promise<{ record: FieldSurveyRecord; index: DeliveryOrgIndex }> {
  const nowIso = new Date().toISOString();
  const full: FieldSurveyRecord = {
    ...record,
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    updatedAt: nowIso,
  };
  await writeSettingJson(surveyDetailKey(full.id), full);
  const index = await commitIndexMutation({ upsertSurvey: toSurveySummary(full), nowIso });
  return { record: full, index };
}

export async function deleteFieldSurvey(
  id: string,
  opts?: { cleanOss?: boolean },
): Promise<DeliveryOrgIndex> {
  const fileIds = opts?.cleanOss ? collectRecordOssFileIds(await getFieldSurvey(id).catch(() => undefined)) : [];
  await deleteSettingKey(surveyDetailKey(id));
  const index = await commitIndexMutation({ removeSurveyId: id });
  if (fileIds.length) await cleanOssFiles(fileIds);
  return index;
}

export async function getPointAcceptance(id: string): Promise<PointAcceptanceRecord | undefined> {
  return readSettingJson<PointAcceptanceRecord>(pointDetailKey(id), { priority: "high" });
}

export async function savePointAcceptance(
  record: PointAcceptanceRecord,
): Promise<{ record: PointAcceptanceRecord; index: DeliveryOrgIndex }> {
  const nowIso = new Date().toISOString();
  const full: PointAcceptanceRecord = {
    ...record,
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    updatedAt: nowIso,
  };
  await writeSettingJson(pointDetailKey(full.id), full);
  const index = await commitIndexMutation({ upsertPointAcceptance: toPointAcceptanceSummary(full), nowIso });
  return { record: full, index };
}

export async function deletePointAcceptance(
  id: string,
  opts?: { cleanOss?: boolean },
): Promise<DeliveryOrgIndex> {
  const fileIds = opts?.cleanOss ? collectRecordOssFileIds(await getPointAcceptance(id).catch(() => undefined)) : [];
  await deleteSettingKey(pointDetailKey(id));
  const index = await commitIndexMutation({ removePointAcceptanceId: id });
  if (fileIds.length) await cleanOssFiles(fileIds);
  return index;
}

export async function getProjectAcceptance(projectId: string): Promise<ProjectAcceptanceRecord | undefined> {
  return readSettingJson<ProjectAcceptanceRecord>(projectAcceptanceKey(projectId), { priority: "high" });
}

export async function saveProjectAcceptance(
  record: ProjectAcceptanceRecord,
): Promise<{ record: ProjectAcceptanceRecord; index: DeliveryOrgIndex }> {
  const nowIso = new Date().toISOString();
  const full: ProjectAcceptanceRecord = {
    ...record,
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    updatedAt: nowIso,
  };
  await writeSettingJson(projectAcceptanceKey(full.projectId), full);
  const index = await commitIndexMutation({ upsertProjectAcceptance: toProjectAcceptanceSummary(full), nowIso });
  return { record: full, index };
}

export async function deleteProjectAcceptance(
  projectId: string,
  opts?: { cleanOss?: boolean },
): Promise<DeliveryOrgIndex> {
  const fileIds = opts?.cleanOss ? collectRecordOssFileIds(await getProjectAcceptance(projectId).catch(() => undefined)) : [];
  await deleteSettingKey(projectAcceptanceKey(projectId));
  const index = await commitIndexMutation({ removeProjectAcceptanceProjectId: projectId });
  if (fileIds.length) await cleanOssFiles(fileIds);
  return index;
}

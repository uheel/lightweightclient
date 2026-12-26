import { WORKING_TYPE, type StoredProperty } from "../api/device";
import type { LayoutRange, RadarLayout, Scene, SceneAction, SceneCondition } from "../api/scene";
import { parseArray } from "../rooms/qinglan";
import { readJson, STORAGE_KEYS, writeJson } from "../storage";
import {
  ACTION_META,
  ALERT_TYPE_IDS,
  DEFAULT_ALERT_TYPE_NAMES,
  findPropertyMeta,
  getDeviceSceneProfile,
  isSceneSupported,
  type DeviceSceneFamily,
  type SceneActionName,
} from "./catalog";

/**
 * 无模板告警场景合成器、自定义规则校验器与本机自定义告警库。
 *
 * 所有常用告警和自定义规则均直接按设备型号能力合成合规的 Scene JSON，不再依赖平台 /api/scene-template。
 */

export type RecipeCategory =
  | "跌倒与坐地"
  | "床位监护"
  | "滞留与久坐"
  | "进出与时段"
  | "体征异常"
  | "求助与外设";

export type AreaRole =
  | { kind: "bed" }
  | { kind: "space"; spaceType: number; label: string }
  | { kind: "any"; label: string };

export interface RecipeAudioOption {
  voiceId: string;
  audioFileName: string;
  audioType?: number;
  audioURL?: string;
  audioVol?: number;
}

export interface RecipeParams {
  /** 覆盖默认场景名 */
  sceneName?: string;
  /** 区域编号（0起）；涉及区域时必填 */
  areaIndex?: number;
  /** 停留时长或离床延迟（分钟）；离床告警传 0 或 undefined 表示立即告警 */
  minutes?: number;
  /** 数值阈值（如聚集人数、心率/呼吸阈值、音量阈值、语音关键词枚举值） */
  threshold?: number;
  /** 生效时间段（如 "22:00-06:00"，支持跨天；仅 conditions 模式生效） */
  timeRange?: string;
  /** 冷却间隔（分钟），默认取配方建议值 */
  maskTime?: number;
  /** 覆盖默认告警事件类型 UUID */
  alertTypeId?: string;
  /** 是否附加拨打紧急号码 / 管理主机 */
  callMaster?: boolean;
  /** 拨打指定备用号码（"1" | "2" | "3" 或号码） */
  callNumber?: string;
  /** 附加播放本地语音（仅支持音频的型号，且与 callMaster 互斥） */
  audio?: RecipeAudioOption;
  /** 蓝牙外设 SN（仅 Ultra 系列 bt 属性） */
  slaveId?: string;
  /** 是否去掉上报告警动作（默认 false，即始终上报平台告警） */
  skipAlert?: boolean;
}

export interface AlarmRecipe {
  id: string;
  name: string;
  /** 兼容历史场景/模板名称，便于识别设备上已有场景并平滑替换 */
  aliases: string[];
  category: RecipeCategory;
  desc: string;
  defaultAlertTypeId: string;
  /** 适用设备族群 */
  families: DeviceSceneFamily[];
  /** 涉及区域时的默认区域角色 */
  area?: AreaRole;
  /**
   * 仅对区域型雷达（6/13/14/15 型）生效：允许的设备工作模式列表
   * （3 人员跟踪，7 跌倒监测，11 呼吸睡眠，15 床位监护）；未设置表示不限模式。
   */
  allowedModes?: readonly number[];
  /**
   * 仅对区域型雷达（6/13/14/15 型）生效：即使条件中不显式带区域 ID（如床上坐起、心率/呼吸体征），
   * 固件也必须先划分监护床区域（type === 5）才能正常识别。
   */
  requiresBedZone?: boolean;
  /** 停留类时长配置（分钟） */
  stayDuration?: { defaultMin: number; min: number; label: string };
  /** 离床延迟类配置（分钟，0=立即） */
  leaveDelay?: { defaultMin: number; label: string };
  /** 数值/枚举阈值参数 */
  threshold?: {
    label: string;
    unit?: string;
    defaultVal: number;
    min?: number;
    max?: number;
    /** 若提供选项则渲染为下拉而非数字框 */
    options?: { value: number; label: string }[];
    /** 仅对这些设备族群显示阈值（例如 12 型心率用数值，6/13/15 型用设备内置阈值事件） */
    onlyFamilies?: DeviceSceneFamily[];
  };
  /** 默认生效时段（如异常时段出没默认 "00:00-05:30"） */
  defaultTimeRange?: string;
  /** 是否支持附加生效时段（conditions 模式） */
  supportsTimeRange?: boolean;
  /** 默认冷却间隔（分钟） */
  defaultMaskTime?: number;
  /** 需配合蓝牙外设 SN（Ultra bt） */
  needsSlave?: boolean;
  /** 推荐安装区域（可选提示，不强制阻塞） */
  hintInstallArea?: number;
}

/** 13 型单目标最多存 600 条记录（每秒 1 条 = 10 分钟） */
export const ULTRA13_RECORDS_PER_MINUTE = 60;
export const ULTRA13_MAX_RECORDS = 600;
export const ULTRA13_MAX_MINUTES = ULTRA13_MAX_RECORDS / ULTRA13_RECORDS_PER_MINUTE;

/** 单条告警规则允许配置的最大执行动作数 */
export const MAX_SCENE_ACTIONS = 2;

/** 支持超时延迟（离床 N 分钟未回）的设备型号 */
export function supportsLeaveDelay(deviceType?: number): boolean {
  const p = getDeviceSceneProfile(deviceType);
  return p.supportsTimeout || p.family === "rs_ultra";
}

/** 停留/滞留类告警允许设置的最大分钟数 */
export function maxDurationMinutes(deviceType?: number): number {
  const p = getDeviceSceneProfile(deviceType);
  if (p.maxCountWindow) return Math.floor(p.maxCountWindow / ULTRA13_RECORDS_PER_MINUTE);
  return 999;
}

// ---------- 内部构造辅助 ----------

const countCond = (
  property: string,
  countOperator: string,
  countTarget: string | number,
  operator: string,
  target: string | number,
  range: string | number,
): SceneCondition => ({
  property,
  aggregation: "COUNT",
  range: String(range),
  operator,
  target: String(target),
  countOperator,
  countTarget: String(countTarget),
});

const realCond = (
  property: string,
  operator: string,
  target: string | number,
  extra?: Partial<SceneCondition>,
): SceneCondition => ({
  property,
  aggregation: "REAL",
  operator,
  target: String(target),
  ...extra,
});

const plainCond = (property: string, operator: string, target: unknown): SceneCondition => ({
  property,
  operator,
  target: target as string,
});

const count2d = (
  prop: string,
  valOp: string,
  val: string | number,
  cntOp: string,
  cnt: string | number,
  range: string | number,
) => `COUNT_2D(${prop}_data,"${valOp}",${val},"${cntOp}",${cnt},0,${range})`;

const count1d = (
  prop: string,
  valOp: string,
  val: string | number,
  cntOp: string,
  cnt: string | number,
  range: string | number,
) => `COUNT(${prop}_data,"${valOp}",${val},0,${range})${cntOp}${cnt}`;

/** 规范化时间段字符串，接受 "22:00-06:00" 或 "22:00 - 06:00" */
export function normalizeTimeRange(raw?: string): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim().replace(/\s+/g, "");
  if (!s) return undefined;
  return /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(s) ? s : undefined;
}

function qlKeys(family: DeviceSceneFamily) {
  if (family === "ql_ultra") {
    return {
      posture: "QL_target_posture",
      event: "QL_target_event",
      area: "QL_event_area",
      qty: "QL_target_number",
      heartEvt: "QL_heart_event",
      breathEvt: "QL_breath_event",
      heartRate: "QL_heart_rate",
      breathRate: "QL_breath_rate",
      vital: "QL_vital_event",
      sleep: "QL_sleep_state",
    };
  }
  return {
    posture: "QL_fall_state",
    event: "QL_event_type",
    area: "QL_event_area_ID",
    qty: "QL_human_quantity",
    heartEvt: "QL_heart_event",
    breathEvt: "QL_respiratory_event",
    heartRate: "QL_heart_rate",
    breathRate: "QL_respiratory_rate",
    vital: "QL_vital_signs",
    sleep: "QL_sleep_event",
  };
}

function buildActions(deviceType: number | undefined, defaultAlertTypeId: string, params: RecipeParams): SceneAction[] {
  const profile = getDeviceSceneProfile(deviceType);
  const allowed = new Set<SceneActionName>(profile.actions);
  const actions: SceneAction[] = [];

  if (!params.skipAlert && allowed.has("Event_auto_trig")) {
    actions.push({
      type: "trigger",
      name: "Event_auto_trig",
      alertTypeId: params.alertTypeId || defaultAlertTypeId,
    });
  }

  const wantAudio = !!params.audio?.voiceId && allowed.has("Service_play_audiofile");
  const wantCallMaster = !!params.callMaster && allowed.has("Service_call_master") && !wantAudio;

  if (wantCallMaster) {
    actions.push({ type: "method", name: "Service_call_master" });
  }
  if (params.callNumber?.trim() && allowed.has("Service_call_number")) {
    actions.push({ type: "method", name: "Service_call_number", number: params.callNumber.trim() });
  }
  if (wantAudio && params.audio) {
    actions.push({
      type: "method",
      name: "Service_play_audiofile",
      voiceId: params.audio.voiceId,
      audioFileName: params.audio.audioFileName,
      audioType: params.audio.audioType ?? 1,
      ...(params.audio.audioURL ? { audioURL: params.audio.audioURL } : {}),
      audioVol: params.audio.audioVol ?? 70,
    });
  }

  // 保底至少有一个动作
  if (!actions.length) {
    actions.push({
      type: "trigger",
      name: "Event_auto_trig",
      alertTypeId: params.alertTypeId || defaultAlertTypeId,
    });
  }
  return actions;
}

// ---------- 25+ 内置无模板告警配方库 ----------

export const ALARM_RECIPES: AlarmRecipe[] = [
  // ===== 跌倒与坐地 =====
  {
    id: "fall",
    name: "跌倒告警",
    aliases: ["跌倒告警", "跌倒报警", "确认跌倒"],
    category: "跌倒与坐地",
    desc: "确认发生跌倒时立即告警",
    defaultAlertTypeId: ALERT_TYPE_IDS.fall,
    families: ["ql_aio", "ql_ultra", "legacy_fall"],
    allowedModes: [7, 15],
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "suspected_fall",
    name: "疑似跌倒",
    aliases: ["疑似跌倒", "疑似跌倒告警"],
    category: "跌倒与坐地",
    desc: "检测到疑似跌倒动作时尽快提醒",
    defaultAlertTypeId: ALERT_TYPE_IDS.suspectedFall,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [7, 15],
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "floor_sit",
    name: "坐地告警",
    aliases: ["坐地告警", "坐地确认"],
    category: "跌倒与坐地",
    desc: "确认坐在地面时触发告警",
    defaultAlertTypeId: ALERT_TYPE_IDS.floorSit,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [7, 15],
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "suspected_floor_sit",
    name: "疑似坐地",
    aliases: ["疑似坐地", "疑似坐地告警"],
    category: "跌倒与坐地",
    desc: "检测到疑似坐地姿态时提前提醒",
    defaultAlertTypeId: ALERT_TYPE_IDS.suspectedFloorSit,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [7, 15],
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },

  // ===== 床位监护 =====
  {
    id: "leave_bed",
    name: "离床告警",
    aliases: ["离床告警", "离床报警", "延迟离床报警", "离床延迟报警"],
    category: "床位监护",
    desc: "离开监护床；6/15/12 型可设离开多久未回才告警，立即模式支持限定时段",
    defaultAlertTypeId: ALERT_TYPE_IDS.leaveBed,
    families: ["ql_aio", "ql_ultra", "rs_ultra", "legacy_hr"],
    allowedModes: [11, 15],
    area: { kind: "bed" },
    leaveDelay: { defaultMin: 0, label: "离开多久未回（0=立即）" },
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "sit_up",
    name: "床上坐起告警",
    aliases: ["床上坐起告警", "床上坐起", "坐起告警"],
    category: "床位监护",
    desc: "在监护床上坐起时提醒防坠床，可选择敏感度或限定夜间时段",
    defaultAlertTypeId: ALERT_TYPE_IDS.sitUp,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [15],
    requiresBedZone: true,
    threshold: {
      label: "判定姿态",
      defaultVal: 9,
      options: [
        { value: 9, label: "床上坐起 (9，标准)" },
        { value: 10, label: "疑似床上坐起告警 (10)" },
        { value: 11, label: "确认床上坐起告警 (11，更严格)" },
      ],
    },
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "bed_in",
    name: "入床提醒",
    aliases: ["入床提醒", "上床提醒"],
    category: "床位监护",
    desc: "进入监护床区域时触发通知",
    defaultAlertTypeId: ALERT_TYPE_IDS.bedIn,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    allowedModes: [11, 15],
    area: { kind: "bed" },
    supportsTimeRange: true,
    defaultMaskTime: 5,
  },
  {
    id: "over_sleep",
    name: "过度睡眠",
    aliases: ["过度睡眠", "在床过久"],
    category: "床位监护",
    desc: "在监护床上持续卧床/在床超过设定时长时告警",
    defaultAlertTypeId: ALERT_TYPE_IDS.overSleep,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    allowedModes: [11, 15],
    area: { kind: "bed" },
    stayDuration: { defaultMin: 540, min: 10, label: "持续在床超过" },
    defaultMaskTime: 30,
  },

  // ===== 滞留与久坐 =====
  {
    id: "room_stay",
    name: "房间滞留告警",
    aliases: ["房间滞留告警", "房间滞留"],
    category: "滞留与久坐",
    desc: "在房间内（如卫生间）停留超过设定时间未离开",
    defaultAlertTypeId: ALERT_TYPE_IDS.overstay,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [3, 7, 15],
    stayDuration: { defaultMin: 30, min: 1, label: "房间停留超过" },
    defaultMaskTime: 5,
  },
  {
    id: "area_stay",
    name: "区域滞留告警",
    aliases: ["区域滞留告警", "区域滞留"],
    category: "滞留与久坐",
    desc: "在任意选定区域内停留超过设定时间未离开",
    defaultAlertTypeId: ALERT_TYPE_IDS.overstay,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [3, 7, 15],
    area: { kind: "any", label: "目标区域" },
    stayDuration: { defaultMin: 20, min: 1, label: "区域停留超过" },
    defaultMaskTime: 5,
  },
  {
    id: "sedentary",
    name: "久坐提醒",
    aliases: ["久坐提醒", "久坐告警"],
    category: "滞留与久坐",
    desc: "在选定区域持续保持坐姿超过设定时间",
    defaultAlertTypeId: ALERT_TYPE_IDS.sedentary,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [7, 15],
    area: { kind: "space", spaceType: 52, label: "沙发区域" },
    stayDuration: { defaultMin: 30, min: 1, label: "持续坐着超过" },
    defaultMaskTime: 10,
  },
  {
    id: "toilet_sit",
    name: "马桶久坐",
    aliases: ["马桶久坐", "如厕久坐"],
    category: "滞留与久坐",
    desc: "在马桶区停留超过设定时间，防范如厕晕厥或便秘风险",
    defaultAlertTypeId: ALERT_TYPE_IDS.toiletSit,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [3, 7, 15],
    area: { kind: "space", spaceType: 56, label: "马桶区域" },
    stayDuration: { defaultMin: 15, min: 1, label: "如厕超过" },
    defaultMaskTime: 5,
  },
  {
    id: "shower_long",
    name: "淋浴过久",
    aliases: ["淋浴过久", "洗浴过久"],
    category: "滞留与久坐",
    desc: "在淋浴区停留超过设定时间未离开",
    defaultAlertTypeId: ALERT_TYPE_IDS.showerLong,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [3, 7, 15],
    area: { kind: "space", spaceType: 57, label: "淋浴区域" },
    stayDuration: { defaultMin: 20, min: 1, label: "淋浴超过" },
    defaultMaskTime: 5,
  },

  // ===== 进出与时段 =====
  {
    id: "night_presence",
    name: "异常时段人员出没",
    aliases: ["异常时段人员出没", "非时段内人员异常"],
    category: "进出与时段",
    desc: "在指定管制/夜间时段检测到有人活动时立即告警（支持跨天）",
    defaultAlertTypeId: ALERT_TYPE_IDS.nightPresence,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    defaultTimeRange: "00:00-05:30",
    supportsTimeRange: true,
    defaultMaskTime: 5,
  },
  {
    id: "room_exit",
    name: "离开房间",
    aliases: ["离开房间", "夜间外出"],
    category: "进出与时段",
    desc: "检测到人员离开房间，可搭配夜间时段防认知症走失",
    defaultAlertTypeId: ALERT_TYPE_IDS.roomExit,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [3, 7, 15],
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "room_enter",
    name: "进入房间",
    aliases: ["进入房间", "进入卧室", "进入客厅", "进入卫生间"],
    category: "进出与时段",
    desc: "检测到人员进入房间时通知或联动播报",
    defaultAlertTypeId: ALERT_TYPE_IDS.roomEnter,
    families: ["ql_aio", "ql_ultra"],
    allowedModes: [3, 7, 15],
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "crowd",
    name: "人员聚集",
    aliases: ["人员聚集", "人数过多"],
    category: "进出与时段",
    desc: "房间内同时人数达到或超过设定上限时告警",
    defaultAlertTypeId: ALERT_TYPE_IDS.crowd,
    families: ["ql_aio", "ql_ultra", "legacy_exist"],
    allowedModes: [3, 7, 15],
    threshold: { label: "人数上限", unit: "人", defaultVal: 3, min: 2, max: 8 },
    supportsTimeRange: true,
    defaultMaskTime: 5,
  },
  {
    id: "nobody",
    name: "无人告警",
    aliases: ["无人告警", "房间无人"],
    category: "进出与时段",
    desc: "房间持续无人超过设定时间（或指定时段无人）时告警",
    defaultAlertTypeId: ALERT_TYPE_IDS.nobody,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    stayDuration: { defaultMin: 60, min: 1, label: "持续无人超过" },
    defaultMaskTime: 15,
  },

  // ===== 体征异常 =====
  {
    id: "heart_high",
    name: "心率过高",
    aliases: ["心率过高"],
    category: "体征异常",
    desc: "心率超出上限阈值（6/13/15 型按设备体征参数，12 型可自定义次数）",
    defaultAlertTypeId: ALERT_TYPE_IDS.heartHigh,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    allowedModes: [11, 15],
    requiresBedZone: true,
    threshold: { label: "心率上限", unit: "次/分", defaultVal: 100, min: 60, max: 180, onlyFamilies: ["rs_ultra"] },
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "heart_low",
    name: "心率过低",
    aliases: ["心率过低"],
    category: "体征异常",
    desc: "心率低于下限阈值（6/13/15 型按设备体征参数，12 型可自定义次数）",
    defaultAlertTypeId: ALERT_TYPE_IDS.heartLow,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    allowedModes: [11, 15],
    requiresBedZone: true,
    threshold: { label: "心率下限", unit: "次/分", defaultVal: 50, min: 30, max: 90, onlyFamilies: ["rs_ultra"] },
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "breath_high",
    name: "呼吸率过高",
    aliases: ["呼吸率过高", "呼吸过高"],
    category: "体征异常",
    desc: "呼吸频率超出上限阈值",
    defaultAlertTypeId: ALERT_TYPE_IDS.breathHigh,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    allowedModes: [11, 15],
    requiresBedZone: true,
    threshold: { label: "呼吸上限", unit: "次/分", defaultVal: 24, min: 15, max: 40, onlyFamilies: ["rs_ultra"] },
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "breath_low",
    name: "呼吸率过低",
    aliases: ["呼吸率过低", "呼吸过低"],
    category: "体征异常",
    desc: "呼吸频率低于下限阈值",
    defaultAlertTypeId: ALERT_TYPE_IDS.breathLow,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    allowedModes: [11, 15],
    requiresBedZone: true,
    threshold: { label: "呼吸下限", unit: "次/分", defaultVal: 8, min: 2, max: 15, onlyFamilies: ["rs_ultra"] },
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "apnea",
    name: "呼吸暂停",
    aliases: ["呼吸暂停"],
    category: "体征异常",
    desc: "检测到呼吸暂停事件或长时间无呼吸信号",
    defaultAlertTypeId: ALERT_TYPE_IDS.apnea,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    allowedModes: [11, 15],
    requiresBedZone: true,
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },
  {
    id: "vital_weak",
    name: "生命体征弱告警",
    aliases: ["生命体征弱告警", "生命体征弱"],
    category: "体征异常",
    desc: "持续检测不到稳定生命体征或疑似异常静默",
    defaultAlertTypeId: ALERT_TYPE_IDS.vitalWeak,
    families: ["ql_aio", "ql_ultra", "rs_ultra"],
    allowedModes: [11, 15],
    requiresBedZone: true,
    supportsTimeRange: true,
    defaultMaskTime: 1,
  },

  // ===== 求助与外设 =====
  {
    id: "voice_sos",
    name: "语音求助",
    aliases: ["语音识别", "语音求助"],
    category: "求助与外设",
    desc: "AIO 雷达离线语音唤醒识别触发告警或呼叫",
    defaultAlertTypeId: ALERT_TYPE_IDS.voiceSos,
    families: ["ql_aio"],
    threshold: {
      label: "识别词分组",
      defaultVal: 1,
      options: [
        { value: 1, label: "紧急求助（救命/别打我/救救我等）" },
        { value: 11, label: "呼叫儿子" },
        { value: 12, label: "呼叫女儿" },
        { value: 13, label: "呼叫护工" },
        { value: 14, label: "呼叫护士" },
      ],
    },
    defaultMaskTime: 1,
  },
  {
    id: "bt_sos",
    name: "蓝牙紧急按钮",
    aliases: ["蓝牙按钮", "紧急求助"],
    category: "求助与外设",
    desc: "触发绑定的蓝牙拉绳 / SOS 按钮时立即告警",
    defaultAlertTypeId: ALERT_TYPE_IDS.sos,
    families: ["ql_aio", "ql_ultra", "rs_ultra", "legacy_hr"],
    needsSlave: true,
    defaultMaskTime: 1,
  },
  {
    id: "key_sos",
    name: "设备按键求助",
    aliases: ["按钮紧急求助"],
    category: "求助与外设",
    desc: "按下雷达机身上的紧急求助按键时触发告警",
    defaultAlertTypeId: ALERT_TYPE_IDS.sos,
    families: ["ql_aio", "legacy_hr"],
    defaultMaskTime: 1,
  },
  {
    id: "loud_noise",
    name: "异常噪音告警",
    aliases: ["设备异常（声音过大）", "异常噪音告警"],
    category: "求助与外设",
    desc: "环境音量超过设定阈值（如呼喊、砸物声）时告警",
    defaultAlertTypeId: ALERT_TYPE_IDS.loudNoise,
    families: ["ql_aio"],
    threshold: { label: "音量阈值", defaultVal: 25000, min: 1000, max: 50000 },
    supportsTimeRange: true,
    defaultMaskTime: 2,
  },
];

export const RECIPE_BY_ID = new Map(ALARM_RECIPES.map((r) => [r.id, r]));

export function getRecipe(idOrName: string): AlarmRecipe | undefined {
  return (
    RECIPE_BY_ID.get(idOrName) ??
    ALARM_RECIPES.find((r) => r.name === idOrName || r.aliases.includes(idOrName))
  );
}

/** 指定型号是否支持该配方（含固件约束检查） */
export function isRecipeSupported(recipeId: string, deviceType?: number): boolean {
  if (!isSceneSupported(deviceType)) return false;
  const r = getRecipe(recipeId);
  if (!r) return false;
  const p = getDeviceSceneProfile(deviceType);
  if (!r.families.includes(p.family)) return false;
  // 13 型不收 timeout，且 600 条最长 10 分钟，过度睡眠（默认 9 小时）在 13 型上无意义
  if (r.id === "over_sleep" && deviceType === 13) return false;
  return true;
}

/** 列出指定设备型号支持的全部内置配方 */
export function recipesForDeviceType(deviceType?: number): AlarmRecipe[] {
  return ALARM_RECIPES.filter((r) => isRecipeSupported(r.id, deviceType));
}

/** 按配方区域要求在房间布局中寻找默认匹配的区域 */
export function matchAreaForRecipe(recipe: AlarmRecipe, ranges: LayoutRange[]): LayoutRange | undefined {
  const area = recipe.area;
  if (!area) return undefined;
  if (area.kind === "bed") return ranges.find((r) => r.type === 5);
  if (area.kind === "space") return ranges.find((r) => r.spaceType === area.spaceType);
  // kind === "any"：优先选感应区，否则第一个非干扰区
  return ranges.find((r) => r.type === 6) ?? ranges.find((r) => r.type !== 3);
}

/** 从平台存储属性（优先 QL_radar_config[10]，再看 QL_radar_working_type / QL_radar_design）或房间布置中解析工作模式 */
export function workingTypeFromStored(
  props?: Record<string, StoredProperty>,
  fallback?: number,
): number | undefined {
  if (props) {
    const cfgArr = parseArray(props.QL_radar_config?.value);
    if (cfgArr && cfgArr.length >= 11) {
      const m = Number(cfgArr[10]);
      if (Number.isFinite(m) && m > 0) return m;
    }
    const wtRaw = props.QL_radar_working_type?.value;
    if (wtRaw !== undefined && wtRaw !== null && wtRaw !== "") {
      const m = Number(wtRaw);
      if (Number.isFinite(m) && m > 0) return m;
    }
    const designRaw = props.QL_radar_design?.value;
    if (designRaw) {
      try {
        const obj = typeof designRaw === "string" ? (JSON.parse(designRaw) as { workingType?: unknown }) : (designRaw as { workingType?: unknown });
        const m = Number(obj?.workingType);
        if (Number.isFinite(m) && m > 0) return m;
      } catch {
        /* 忽略非法 JSON */
      }
    }
  }
  return typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0 ? fallback : undefined;
}

export interface RecipeCompatibilityContext {
  deviceType?: number;
  /** 设备工作模式（3 人员跟踪，7 跌倒监测，11 呼吸睡眠，15 床位监护）；仅区域型雷达生效 */
  workingType?: number;
  /**
   * 设备的区域列表；
   * 传 undefined 表示当前无具体设备布局上下文（例如批量编排阶段），跳过区域校验；
   * 传数组（含空数组 []）表示已知该设备的区域列表，严格校验区域前提。
   */
  zones?: LayoutRange[];
  /**
   * 区域校验模式：
   * - "auto"（默认，向导/移动端/批量）：按配方要求严格匹配（监护床 type===5、马桶/淋浴/沙发对应 spaceType、any 匹配任意非干扰区）
   * - "pickable"（运维端单设备页/自定义弹窗）：监护床仍严格要求 type===5；其余区域类只要有任意非干扰区即可手动选择
   */
  areaMode?: "auto" | "pickable";
}

export interface RecipeCompatibility {
  ok: boolean;
  /** 不可用完整提示（用于 Tooltip / 提示条） */
  reason?: string;
  /** 不可用简短标签（用于 Tag / Chip） */
  shortTag?: string;
  /** 不兼容原因归类 */
  kind?: "device" | "mode" | "zone";
  /** 若需自动绑定区域，返回匹配到的区域编号 */
  matchedArea?: number;
}

const modeLabel = (m: number) => WORKING_TYPE[m] ?? `模式 ${m}`;
const formatAllowedModes = (modes: readonly number[]) => modes.map(modeLabel).join("或");

/**
 * 统一校验某条告警配方在当前设备型号、工作模式与区域划分下是否可用（ops 与 mobile 共用）。
 */
export function checkRecipeCompatibility(
  recipeOrId: AlarmRecipe | string,
  ctx: RecipeCompatibilityContext,
): RecipeCompatibility {
  const recipe = typeof recipeOrId === "string" ? getRecipe(recipeOrId) : recipeOrId;
  if (!recipe) {
    return { ok: false, kind: "device", shortTag: "未知规则", reason: "未知的告警配方" };
  }
  if (!isRecipeSupported(recipe.id, ctx.deviceType)) {
    return { ok: false, kind: "device", shortTag: "该型号不支持", reason: "当前雷达型号不支持此告警" };
  }

  const profile = getDeviceSceneProfile(ctx.deviceType);
  if (!profile.supportsArea) {
    return { ok: true };
  }

  // 1. 校验设备工作模式
  if (ctx.workingType !== undefined && recipe.allowedModes?.length && !recipe.allowedModes.includes(ctx.workingType)) {
    const cur = modeLabel(ctx.workingType);
    const need = formatAllowedModes(recipe.allowedModes);
    return {
      ok: false,
      kind: "mode",
      shortTag: `需${need}模式`,
      reason: `当前设备为「${cur}」模式，不支持「${recipe.name}」（需切为「${need}」模式）`,
    };
  }

  // 2. 校验区域前提（仅当传入 zones 数组时）
  if (ctx.zones !== undefined) {
    const needsBed = recipe.area?.kind === "bed" || !!recipe.requiresBedZone;
    if (needsBed) {
      const bed = ctx.zones.find((z) => z.type === 5);
      if (!bed) {
        return {
          ok: false,
          kind: "zone",
          shortTag: "缺监护床区域",
          reason: ctx.zones.length
            ? `区域划分里没有监护床，「${recipe.name}」无法生效`
            : `安装设置里还没有区域划分（需添加监护床区域）`,
        };
      }
      return { ok: true, matchedArea: recipe.area?.kind === "bed" ? bed.index : undefined };
    }

    if (recipe.area) {
      if (!ctx.zones.length) {
        return { ok: false, kind: "zone", shortTag: "未划分区域", reason: "安装设置里还没有区域划分" };
      }
      if (ctx.areaMode === "pickable") {
        const anyPickable = ctx.zones.some((z) => z.type !== 3);
        if (!anyPickable) {
          return { ok: false, kind: "zone", shortTag: "无可选区域", reason: "区域划分里没有可选的非干扰区域" };
        }
        return { ok: true, matchedArea: matchAreaForRecipe(recipe, ctx.zones)?.index };
      }
      const matched = matchAreaForRecipe(recipe, ctx.zones);
      if (!matched) {
        const needLabel = recipe.area.kind === "space" ? recipe.area.label : "感应区域";
        return {
          ok: false,
          kind: "zone",
          shortTag: `缺${needLabel}`,
          reason: `区域划分里没有${needLabel}，「${recipe.name}」无法生效`,
        };
      }
      return { ok: true, matchedArea: matched.index };
    }
  }

  return { ok: true };
}

/** 生成配方的模式/区域前置要求简短描述（用于批量场景列表展示） */
export function describeRecipeRequirements(recipe: AlarmRecipe): string | undefined {
  const parts: string[] = [];
  if (recipe.allowedModes?.length && recipe.allowedModes.length <= 2) {
    parts.push(recipe.allowedModes.map(modeLabel).join("/"));
  }
  if (recipe.area?.kind === "bed" || recipe.requiresBedZone) {
    parts.push("监护床");
  } else if (recipe.area?.kind === "space") {
    parts.push(recipe.area.label);
  } else if (recipe.area?.kind === "any") {
    parts.push("感应区");
  }
  return parts.length ? parts.join(" · ") : undefined;
}

/**
 * 核心无模板合成函数：直接按设备型号与用户参数生成固件合法的 Scene JSON。
 * 不查询任何平台模板，自动处理 6/13/15/12/2/1/5 型属性差异与固件限制。
 */
export function synthesizeRecipe(
  recipeId: string,
  deviceType: number | undefined,
  params: RecipeParams = {},
): Scene {
  const recipe = getRecipe(recipeId);
  if (!recipe) throw new Error(`未知的告警配方：${recipeId}`);
  const profile = getDeviceSceneProfile(deviceType);
  if (!isRecipeSupported(recipe.id, deviceType)) {
    throw new Error(`型号 ${deviceType ?? "未知"} 不支持「${recipe.name}」`);
  }

  const family = profile.family;
  const k = qlKeys(family);
  const sceneName = params.sceneName?.trim() || recipe.name;
  const maskTime = Math.max(1, Math.round(params.maskTime ?? recipe.defaultMaskTime ?? 1));
  const timeRange = normalizeTimeRange(params.timeRange ?? recipe.defaultTimeRange);
  const actions = buildActions(deviceType, recipe.defaultAlertTypeId, params);

  const requireArea = (): number => {
    if (params.areaIndex === undefined || Number.isNaN(params.areaIndex)) {
      throw new Error(`「${sceneName}」需要指定目标区域编号`);
    }
    return params.areaIndex;
  };

  const withTimeConds = (conds: SceneCondition[], relation: "&" | "|" = "&"): Scene => ({
    sceneName,
    isDisabled: false,
    conditionType: "conditions",
    relation,
    maskTime,
    conditions: timeRange ? [...conds, plainCond("sys_time_split", "==", [timeRange])] : conds,
    actions,
  });

  const makeTimeout = (inter: string, exit: string, minutes: number): Scene => ({
    sceneName,
    isDisabled: false,
    conditionType: "timeout",
    timeout: Math.max(1, Math.round(minutes)) * 60,
    interExpression: inter,
    exitExpression: exit,
    maskTime,
    actions,
  });

  const check13Window = (minutes: number): number => {
    const m = Math.max(1, Math.round(minutes));
    const n = m * ULTRA13_RECORDS_PER_MINUTE;
    if (n > ULTRA13_MAX_RECORDS) {
      throw new Error(`13 型固件每人最多缓存 ${ULTRA13_MAX_RECORDS} 条记录，时长上限为 ${ULTRA13_MAX_MINUTES} 分钟`);
    }
    return n;
  };

  switch (recipe.id) {
    case "fall": {
      if (family === "legacy_fall") {
        return withTimeConds([countCond("radar_fall_state", "==", 1, ">=", 1, 5)]);
      }
      return withTimeConds([countCond(k.posture, "==", 5, ">=", 1, 6)]);
    }

    case "suspected_fall":
      return withTimeConds([countCond(k.posture, "==", 2, ">=", 1, 6)]);

    case "floor_sit":
      return withTimeConds([countCond(k.posture, "==", 8, ">=", 1, 5)]);

    case "suspected_floor_sit":
      return withTimeConds([countCond(k.posture, "==", 7, ">=", 1, 5)]);

    case "sit_up": {
      const postureVal = params.threshold ?? 9;
      return withTimeConds([countCond(k.posture, "==", postureVal, ">=", 1, 5)]);
    }

    case "leave_bed": {
      const delayMin = params.minutes && params.minutes > 0 ? Math.round(params.minutes) : 0;
      if (family === "rs_ultra") {
        if (delayMin > 0) {
          return withTimeConds([realCond("rs_outbed_duration", ">=", delayMin)]);
        }
        // 12 型立即离床：官方模板 #8（2~5 条有人 + 最新 1 条无人）
        return withTimeConds([
          countCond("rs_human_status", "==", 1, "==", 4, "2~5"),
          realCond("rs_human_status", "==", 0, { range: "1" }),
        ]);
      }
      if (family === "legacy_hr") {
        return withTimeConds([
          { property: "radar_human_exist", aggregation: "AVE", range: "4~14", operator: ">=", target: "1" },
          { property: "radar_human_exist", aggregation: "SUM", range: "3", operator: "==", target: "0" },
          { property: "radar_human_condition", aggregation: "CONS", range: "60", operator: "==", target: "2" },
          countCond("radar_body_motion", ">=", 20, ">=", 3, 120),
        ]);
      }
      const area = requireArea();
      if (delayMin > 0 && profile.supportsTimeout) {
        const inter = `${count2d(k.event, "==", 4, ">=", 1, 5)} and ${count2d(k.area, "==", area, ">=", 1, 5)}`;
        const exit = `${count2d(k.event, "==", 3, ">=", 1, 3)} and ${count2d(k.area, "==", area, ">=", 1, 3)}`;
        return makeTimeout(inter, exit, delayMin);
      }
      return withTimeConds([
        countCond(k.event, "==", 4, ">=", 1, 5),
        countCond(k.area, "==", area, ">=", 1, 5),
      ]);
    }

    case "bed_in": {
      if (family === "rs_ultra") {
        return withTimeConds([realCond("rs_inbed_duration", ">=", 1)]);
      }
      const area = requireArea();
      return withTimeConds([
        countCond(k.event, "==", 3, ">=", 1, 5),
        countCond(k.area, "==", area, ">=", 1, 5),
      ]);
    }

    case "over_sleep": {
      const mins = Math.max(1, Math.round(params.minutes ?? recipe.stayDuration!.defaultMin));
      if (family === "rs_ultra") {
        return withTimeConds([realCond("rs_inbed_duration", ">=", mins)]);
      }
      const area = requireArea();
      // 6/15 型：进入监护床且卧姿/睡眠，离开监护床则取消计时
      const inter = `${count2d(k.area, "==", area, ">=", 3, 5)} and ${count2d(k.posture, "==", 6, ">=", 1, 5)}`;
      const exit = `${count2d(k.event, "==", 4, ">=", 1, 3)} and ${count2d(k.area, "==", area, ">=", 1, 3)}`;
      return makeTimeout(inter, exit, mins);
    }

    case "room_stay": {
      const mins = Math.max(1, Math.round(params.minutes ?? recipe.stayDuration!.defaultMin));
      if (profile.supportsTimeout) {
        const inter = count1d(k.qty, ">=", 1, ">=", 3, 5);
        const exit = count1d(k.qty, "==", 0, ">=", 3, 5);
        return makeTimeout(inter, exit, mins);
      }
      // 13 型：连续 N×60 条房间人数 >= 1
      const n = check13Window(mins);
      return {
        ...withTimeConds([countCond(k.qty, ">=", 1, "==", n, n)]),
        maskTime: Math.max(maskTime, mins),
      };
    }

    case "area_stay":
    case "shower_long": {
      const area = requireArea();
      const mins = Math.max(1, Math.round(params.minutes ?? recipe.stayDuration!.defaultMin));
      if (profile.supportsTimeout) {
        const inter = count2d(k.area, "==", area, "==", 3, 3);
        const exit = `${count2d(k.event, "==", 4, ">=", 1, 3)} and ${count2d(k.area, "==", area, ">=", 1, 3)}`;
        return makeTimeout(inter, exit, mins);
      }
      const n = check13Window(mins);
      return {
        ...withTimeConds([countCond(k.area, "==", area, "==", n, n)]),
        maskTime: Math.max(maskTime, mins),
      };
    }

    case "sedentary":
    case "toilet_sit": {
      const area = requireArea();
      const mins = Math.max(1, Math.round(params.minutes ?? recipe.stayDuration!.defaultMin));
      if (profile.supportsTimeout) {
        const inter =
          recipe.id === "sedentary"
            ? `${count2d(k.area, "==", area, "==", 3, 3)} and ${count2d(k.posture, "==", 3, ">=", 1, 5)}`
            : count2d(k.area, "==", area, "==", 3, 3);
        const exit = `${count2d(k.event, "==", 4, ">=", 1, 3)} and ${count2d(k.area, "==", area, ">=", 1, 3)}`;
        return makeTimeout(inter, exit, mins);
      }
      // 13 型：区域 +（久坐加坐姿）连续 N×60 条全部满足（与历史实测约定一致）
      const n = check13Window(mins);
      const conds =
        recipe.id === "sedentary"
          ? [countCond(k.posture, "==", 3, "==", n, n), countCond(k.area, "==", area, "==", n, n)]
          : [countCond(k.area, "==", area, "==", n, n)];
      return {
        ...withTimeConds(conds),
        maskTime: Math.max(maskTime, mins),
      };
    }

    case "night_presence": {
      const tr = timeRange ?? "00:00-05:30";
      const presenceCond =
        family === "rs_ultra"
          ? countCond("rs_human_status", "==", 1, ">=", 3, 5)
          : countCond(k.qty, ">=", 1, ">=", 3, 5);
      return {
        sceneName,
        isDisabled: false,
        conditionType: "conditions",
        relation: "&",
        maskTime,
        conditions: [presenceCond, plainCond("sys_time_split", "==", [tr])],
        actions,
      };
    }

    case "room_exit":
      return withTimeConds([countCond(k.event, "==", 2, ">=", 1, 5)]);

    case "room_enter":
      return withTimeConds([countCond(k.event, "==", 1, ">=", 1, 5)]);

    case "crowd": {
      const limit = Math.max(2, Math.round(params.threshold ?? 3));
      if (family === "legacy_exist") {
        return withTimeConds([countCond("XJW_human_exist", ">=", limit, ">=", 3, 5)]);
      }
      const prop = family === "ql_aio" ? "QL_gather_people" : k.qty;
      return withTimeConds([countCond(prop, ">=", limit, ">=", 3, 5)]);
    }

    case "nobody": {
      const mins = Math.max(1, Math.round(params.minutes ?? recipe.stayDuration!.defaultMin));
      if (family === "rs_ultra") {
        return withTimeConds([realCond("rs_outbed_duration", ">=", mins)]);
      }
      if (profile.supportsTimeout) {
        const inter = count1d(k.qty, "==", 0, ">=", 3, 5);
        const exit = count1d(k.qty, ">=", 1, ">=", 1, 3);
        return makeTimeout(inter, exit, mins);
      }
      const n = check13Window(mins);
      return {
        ...withTimeConds([countCond(k.qty, "==", 0, "==", n, n)]),
        maskTime: Math.max(maskTime, mins),
      };
    }

    case "heart_high": {
      if (family === "rs_ultra") {
        const th = params.threshold ?? 100;
        return withTimeConds([countCond("rs_heart_rate", ">=", th, ">=", 3, 5)]);
      }
      return withTimeConds([countCond(k.heartEvt, "==", 2, ">=", 1, 5)]);
    }

    case "heart_low": {
      if (family === "rs_ultra") {
        const th = params.threshold ?? 50;
        return withTimeConds([
          countCond("rs_heart_rate", "<=", th, ">=", 3, 5),
          countCond("rs_heart_rate", ">", 0, ">=", 3, 5),
        ]);
      }
      return withTimeConds([countCond(k.heartEvt, "==", 1, ">=", 1, 5)]);
    }

    case "breath_high": {
      if (family === "rs_ultra") {
        const th = params.threshold ?? 24;
        return withTimeConds([countCond("rs_respiratory_rate", ">=", th, ">=", 3, 5)]);
      }
      return withTimeConds([countCond(k.breathEvt, "==", 2, ">=", 1, 5)]);
    }

    case "breath_low": {
      if (family === "rs_ultra") {
        const th = params.threshold ?? 8;
        return withTimeConds([
          countCond("rs_respiratory_rate", "<=", th, ">=", 3, 5),
          countCond("rs_respiratory_rate", ">", 0, ">=", 3, 5),
        ]);
      }
      return withTimeConds([countCond(k.breathEvt, "==", 1, ">=", 1, 5)]);
    }

    case "apnea": {
      if (family === "rs_ultra") {
        return withTimeConds([countCond("rs_vital_alarm", "==", 5, ">=", 1, 3)]);
      }
      return withTimeConds([countCond(k.breathEvt, "==", 3, ">=", 1, 5)]);
    }

    case "vital_weak": {
      if (family === "rs_ultra") {
        return withTimeConds([countCond("rs_vital_alarm", "==", 5, ">=", 1, 3)]);
      }
      return withTimeConds([countCond(k.vital, "==", 3, ">=", 1, 5)]);
    }

    case "voice_sos": {
      const code = params.threshold ?? 1;
      return withTimeConds([plainCond("Event_sr_data", "==", String(code))]);
    }

    case "bt_sos": {
      if (family === "ql_ultra" || family === "rs_ultra") {
        return withTimeConds([
          realCond("bt", "==", 1, params.slaveId?.trim() ? { slaveId: params.slaveId.trim() } : undefined),
        ]);
      }
      return withTimeConds([realCond("Event_bt_data", "==", 1)]);
    }

    case "key_sos":
      return withTimeConds([plainCond("Event_key_data", "==", "1")]);

    case "loud_noise": {
      const th = params.threshold ?? 25000;
      return withTimeConds([countCond("QL_receive_volume", ">=", th, ">=", 2, 5)]);
    }

    default:
      throw new Error(`未实现的配方：${recipe.id}`);
  }
}

// ---------- 跨型号适配自定义 Scene ----------

const AIO_TO_ULTRA: Record<string, string> = {
  QL_fall_state: "QL_target_posture",
  QL_event_type: "QL_target_event",
  QL_event_area_ID: "QL_event_area",
  QL_human_quantity: "QL_target_number",
  QL_respiratory_event: "QL_breath_event",
  QL_respiratory_rate: "QL_breath_rate",
  QL_vital_signs: "QL_vital_event",
  QL_sleep_event: "QL_sleep_state",
  QL_X: "QL_target_X",
  QL_Y: "QL_target_Y",
  Event_bt_data: "bt",
};

const ULTRA_TO_AIO: Record<string, string> = Object.fromEntries(
  Object.entries(AIO_TO_ULTRA).map(([a, u]) => [u, a]),
);

function mapPropName(prop: string, targetFamily: DeviceSceneFamily): string {
  if (targetFamily === "ql_ultra") return AIO_TO_ULTRA[prop] ?? prop;
  if (targetFamily === "ql_aio") return ULTRA_TO_AIO[prop] ?? prop;
  return prop;
}

function mapExprVars(expr: string, targetFamily: DeviceSceneFamily): string {
  const dict = targetFamily === "ql_ultra" ? AIO_TO_ULTRA : targetFamily === "ql_aio" ? ULTRA_TO_AIO : undefined;
  if (!dict) return expr;
  let out = expr;
  for (const [from, to] of Object.entries(dict)) {
    out = out.split(`${from}_data`).join(`${to}_data`);
  }
  return out;
}

const AREA_PROPS = new Set(["QL_event_area_ID", "QL_event_area"]);
const AREA_EXPR = /(QL_event_area(?:_ID)?_data\s*,\s*"==\s*"\s*,\s*)(\{\{area\}\}|-?\d+)/g;

/**
 * 将任意自定义 Scene 适配到目标设备型号（自动映射 6↔13/15 属性名、按区域角色填充真实区域编号、过滤不支持的动作）。
 * 无法适配时抛出带原因的 Error。
 */
export function adaptSceneToDevice(
  source: Scene,
  targetDeviceType: number | undefined,
  opts?: { layout?: RadarLayout; areaRole?: AreaRole; areaIndex?: number },
): Scene {
  const profile = getDeviceSceneProfile(targetDeviceType);
  const cType = source.conditionType ?? "conditions";
  if (cType === "timeout" && !profile.supportsTimeout) {
    throw new Error(`${profile.label}固件不支持延迟超时表达式（timeout）`);
  }
  if (cType === "expression" && !profile.supportsExpression) {
    throw new Error(`${profile.label}固件不支持条件表达式（expression）`);
  }

  let resolvedArea = opts?.areaIndex;
  if (resolvedArea === undefined && opts?.areaRole && opts.layout) {
    const fakeRecipe = { area: opts.areaRole } as AlarmRecipe;
    resolvedArea = matchAreaForRecipe(fakeRecipe, opts.layout.ranges)?.index;
  }

  const allowedPropKeys = new Set(profile.properties.map((p) => p.key));
  const allowedActions = new Set<string>(profile.actions);

  const next: Scene = {
    sceneName: source.sceneName,
    isDisabled: false,
    conditionType: cType,
    maskTime: Math.max(1, Math.round(Number(source.maskTime ?? 1))),
    ...(source.conditionName ? { conditionName: source.conditionName } : {}),
  };

  if (cType === "conditions") {
    next.relation = source.relation ?? "&";
    next.conditions = (source.conditions ?? []).map((c) => {
      const { id: _id, ...rest } = c;
      const mappedProp = rest.property ? mapPropName(rest.property, profile.family) : undefined;
      if (mappedProp && !allowedPropKeys.has(mappedProp)) {
        throw new Error(`${profile.label}不支持条件属性「${mappedProp}」`);
      }
      const nc: SceneCondition = { ...rest, ...(mappedProp ? { property: mappedProp } : {}) };
      if (mappedProp && AREA_PROPS.has(mappedProp) && resolvedArea !== undefined) {
        const field = nc.aggregation === "COUNT" ? "countTarget" : "target";
        nc[field] = String(resolvedArea);
      }
      // 检查 13 型窗口上限
      if (profile.maxCountWindow && nc.aggregation === "COUNT") {
        const rangeN = Number(nc.range);
        if (Number.isFinite(rangeN) && rangeN > profile.maxCountWindow) {
          throw new Error(`${profile.label}单条件窗口不能超过 ${profile.maxCountWindow} 条（当前 ${rangeN}）`);
        }
      }
      return nc;
    });
  } else if (cType === "expression") {
    let expr = mapExprVars(String(source.normalExpression ?? ""), profile.family);
    if (resolvedArea !== undefined) {
      expr = expr.replace(AREA_EXPR, `$1${resolvedArea}`).split("{{area}}").join(String(resolvedArea));
    }
    next.normalExpression = expr;
  } else if (cType === "timeout") {
    let inter = mapExprVars(String(source.interExpression ?? ""), profile.family);
    let exit = mapExprVars(String(source.exitExpression ?? ""), profile.family);
    if (resolvedArea !== undefined) {
      inter = inter.replace(AREA_EXPR, `$1${resolvedArea}`).split("{{area}}").join(String(resolvedArea));
      exit = exit.replace(AREA_EXPR, `$1${resolvedArea}`).split("{{area}}").join(String(resolvedArea));
    }
    next.timeout = Number(source.timeout ?? 60);
    next.interExpression = inter;
    next.exitExpression = exit;
  }

  const actions = (source.actions ?? [])
    .filter((a) => a.name && allowedActions.has(a.name))
    .map(({ id: _id, ...rest }) => rest);

  if (!actions.length) {
    throw new Error(`${profile.label}不支持该场景的任何动作`);
  }
  next.actions = actions;
  return next;
}

// ---------- 场景合法性校验 ----------

export interface ValidationIssue {
  level: "error" | "warn";
  text: string;
}

export interface SceneValidationContext {
  /** 设备当前工作模式（3 人员跟踪，7 跌倒监测，11 呼吸睡眠，15 床位监护） */
  workingType?: number;
  /** 设备当前区域划分；传 undefined 表示不校验区域 */
  zones?: LayoutRange[];
}

const POSTURE_PROPS = new Set(["QL_fall_state", "QL_target_posture"]);
const EVENT_PROPS = new Set(["QL_event_type", "QL_target_event"]);
const VITAL_PROPS = new Set([
  "QL_heart_event",
  "QL_respiratory_event",
  "QL_breath_event",
  "QL_heart_rate",
  "QL_respiratory_rate",
  "QL_breath_rate",
  "QL_vital_signs",
  "QL_vital_event",
  "QL_sleep_event",
  "QL_sleep_state",
]);

function collectSceneSignals(scene: Scene) {
  const postures = new Set<number>();
  const events = new Set<number>();
  const areaIds = new Set<number>();
  let usesVitals = false;
  let usesSupervisionState = false;

  const inspectExpr = (expr?: string) => {
    if (!expr) return;
    for (const m of expr.matchAll(/(?:QL_fall_state|QL_target_posture)_data\s*,\s*"=="\s*,\s*(\d+)/g)) {
      postures.add(Number(m[1]));
    }
    for (const m of expr.matchAll(/(?:QL_event_type|QL_target_event)_data\s*,\s*"=="\s*,\s*(\d+)/g)) {
      events.add(Number(m[1]));
    }
    for (const m of expr.matchAll(/QL_event_area(?:_ID)?_data\s*,\s*"=="\s*,\s*(-?\d+)/g)) {
      areaIds.add(Number(m[1]));
    }
    for (const vp of VITAL_PROPS) {
      if (expr.includes(`${vp}_data`)) usesVitals = true;
    }
    if (/QL_target_state_data\s*,\s*"=="\s*,\s*1\b/.test(expr)) usesSupervisionState = true;
  };

  for (const c of scene.conditions ?? []) {
    const prop = c.property;
    if (!prop) continue;
    const rawVal = c.aggregation === "COUNT" ? c.countTarget : c.target;
    const numVal = typeof rawVal === "string" || typeof rawVal === "number" ? Number(rawVal) : NaN;
    if (POSTURE_PROPS.has(prop) && Number.isFinite(numVal)) postures.add(numVal);
    if (EVENT_PROPS.has(prop) && Number.isFinite(numVal)) events.add(numVal);
    if (AREA_PROPS.has(prop) && Number.isFinite(numVal)) areaIds.add(numVal);
    if (VITAL_PROPS.has(prop)) usesVitals = true;
    if (prop === "QL_target_state" && numVal === 1) usesSupervisionState = true;
  }

  inspectExpr(scene.normalExpression as string | undefined);
  inspectExpr(scene.interExpression);
  inspectExpr(scene.exitExpression);

  return { postures, events, areaIds, usesVitals, usesSupervisionState };
}

/**
 * 校验任意场景在当前设备工作模式与区域划分下是否可正常触发（用于自定义规则、设备生效告警核查、批量下发与向导）。
 */
export function validateSceneContext(
  scene: Scene,
  deviceType?: number,
  ctx?: SceneValidationContext,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!ctx) return issues;
  const profile = getDeviceSceneProfile(deviceType);
  if (!profile.supportsArea) return issues;

  const { postures, events, areaIds, usesVitals, usesSupervisionState } = collectSceneSignals(scene);
  const wt = ctx.workingType;
  const zones = ctx.zones;
  const hasBed = zones ? zones.some((z) => z.type === 5) : true;
  const curMode = wt !== undefined ? modeLabel(wt) : undefined;

  const needsSitUp = postures.has(9) || postures.has(10) || postures.has(11);
  const needsFallPosture = postures.has(2) || postures.has(3) || postures.has(5) || postures.has(7) || postures.has(8);
  const needsBedCare = postures.has(6) || events.has(5) || events.has(6) || usesSupervisionState;

  if (needsSitUp) {
    if (wt !== undefined && wt !== 15) {
      issues.push({ level: "error", text: `规则包含「床上坐起」姿态，当前为「${curMode}」模式（需切为「床位监护」模式）` });
    } else if (zones !== undefined && !hasBed) {
      issues.push({ level: "error", text: "规则包含「床上坐起」姿态，但区域划分里没有监护床" });
    }
  }

  if (needsFallPosture && wt !== undefined && wt !== 7 && wt !== 15) {
    issues.push({ level: "error", text: `规则依赖跌倒/坐姿检测，当前为「${curMode}」模式（需切为「跌倒监测」或「床位监护」模式）` });
  }

  if (needsBedCare) {
    if (wt !== undefined && wt !== 11 && wt !== 15) {
      issues.push({ level: "error", text: `规则依赖床位监护状态，当前为「${curMode}」模式（需切为「床位监护」或「呼吸睡眠」模式）` });
    } else if (zones !== undefined && !hasBed) {
      issues.push({ level: "error", text: "规则依赖床位监护状态，但区域划分里没有监护床" });
    }
  }

  if (usesVitals) {
    if (wt !== undefined && wt !== 11 && wt !== 15) {
      issues.push({ level: "error", text: `规则包含呼吸/心率/睡眠体征，当前为「${curMode}」模式（需切为「床位监护」或「呼吸睡眠」模式）` });
    } else if (zones !== undefined && !hasBed) {
      issues.push({ level: "error", text: "规则包含呼吸/心率/睡眠体征，但区域划分里没有监护床" });
    }
  }

  if (zones !== undefined && areaIds.size > 0) {
    for (const id of areaIds) {
      const z = zones.find((x) => x.index === id);
      if (!z) {
        issues.push({ level: "error", text: `规则引用的区域 ${id} 在当前区域划分中不存在` });
      } else if (z.type === 5 && wt !== undefined && wt !== 11 && wt !== 15) {
        issues.push({ level: "error", text: `规则引用了监护床（区域 ${id}），但当前为「${curMode}」模式` });
      }
    }
  }

  // 若规则名本身能对应内置配方（例如离床告警、入床提醒、过度睡眠），补充核查其模式与监护床要求
  const matchedRecipe = getRecipe(scene.sceneName);
  if (matchedRecipe && !issues.length) {
    const compat = checkRecipeCompatibility(matchedRecipe, {
      deviceType,
      workingType: wt,
      zones,
      areaMode: "pickable",
    });
    if (!compat.ok && compat.reason && (compat.kind === "mode" || compat.kind === "zone")) {
      issues.push({ level: "error", text: compat.reason });
    }
  }

  return issues;
}

export function validateScene(scene: Scene, deviceType?: number, ctx?: SceneValidationContext): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const profile = getDeviceSceneProfile(deviceType);
  const cType = scene.conditionType ?? "conditions";

  if (!scene.sceneName?.trim()) {
    issues.push({ level: "error", text: "请填写场景名称" });
  }
  if (!scene.maskTime || Number(scene.maskTime) < 1) {
    issues.push({ level: "warn", text: "触发间隔建议至少 1 分钟，避免重复刷屏" });
  }
  if (scene.duration !== undefined && scene.duration !== null && !profile.supportsDurationField) {
    issues.push({ level: "error", text: "当前型号固件不接受 duration 字段（6 型带该字段会无应答），请改用延迟超时表达式或统计窗口" });
  }

  if (cType === "conditions") {
    const conds = scene.conditions ?? [];
    if (!conds.length) {
      issues.push({ level: "error", text: "至少需要添加 1 条触发条件" });
    }
    conds.forEach((c, idx) => {
      const prefix = `条件 ${idx + 1}`;
      if (!c.property) {
        issues.push({ level: "error", text: `${prefix}未选择属性` });
        return;
      }
      const meta = findPropertyMeta(c.property, deviceType);
      const inProfile = profile.properties.some((p) => p.key === c.property);
      if (!inProfile) {
        issues.push({ level: "warn", text: `${prefix}属性「${c.property}」不在当前型号字典中，请确认固件支持` });
      }
      if (c.property === "sys_time_split") {
        const val = Array.isArray(c.target) ? c.target[0] : c.target;
        if (!val || (c.operator === "==" && !normalizeTimeRange(String(val)))) {
          issues.push({ level: "error", text: `${prefix}时间段格式应为 HH:mm-HH:mm（例如 22:00-06:00）` });
        }
      } else if (c.aggregation === "COUNT") {
        if (c.countTarget === undefined || c.countTarget === "") {
          issues.push({ level: "error", text: `${prefix}未填写统计目标值` });
        }
        if (c.target === undefined || c.target === "") {
          issues.push({ level: "error", text: `${prefix}未填写满足次数门槛` });
        }
        const rangeStr = String(c.range ?? "").trim();
        if (!rangeStr) {
          issues.push({ level: "error", text: `${prefix}未填写记录窗口` });
        } else if (/^\d+$/.test(rangeStr)) {
          const n = Number(rangeStr);
          if (n < 2) {
            issues.push({
              level: "error",
              text: `${prefix}统计窗口至少为 2 条（填 ${rangeStr} 下发后会变成 start:0, end:0 空窗口，会导致设备持续误报）`,
            });
          } else if (profile.maxCountWindow && n > profile.maxCountWindow) {
            issues.push({
              level: "error",
              text: `${prefix}记录窗口 ${rangeStr} 超过 13 型上限 ${profile.maxCountWindow} 条（10 分钟）`,
            });
          }
        } else {
          const slice = /^(\d+)~(\d+)$/.exec(rangeStr);
          if (slice) {
            const s = Number(slice[1]);
            const e = Number(slice[2]);
            if (e <= s) {
              issues.push({ level: "error", text: `${prefix}记录窗口区间「${rangeStr}」无效，结束位置必须大于起始位置` });
            } else if (profile.maxCountWindow && e > profile.maxCountWindow) {
              issues.push({
                level: "error",
                text: `${prefix}记录窗口 ${rangeStr} 超过 13 型上限 ${profile.maxCountWindow} 条（10 分钟）`,
              });
            }
          }
        }
      } else if (c.target === undefined || c.target === "") {
        issues.push({ level: "error", text: `${prefix}未填写目标值` });
      }
      if (meta?.valueKind === "slave" && !c.slaveId) {
        issues.push({ level: "warn", text: `${prefix}蓝牙外设事件未指定外设 SN (slaveId)` });
      }
    });
  } else if (cType === "expression") {
    if (!profile.supportsExpression) {
      issues.push({ level: "error", text: `${profile.label}固件不支持条件表达式（下发会回 code 100），请改用「条件配置」` });
    }
    if (!String(scene.normalExpression ?? "").trim()) {
      issues.push({ level: "error", text: "请填写触发条件表达式" });
    }
  } else if (cType === "timeout") {
    if (!profile.supportsTimeout) {
      issues.push({ level: "error", text: `${profile.label}固件不支持延迟超时表达式（下发会回 code 100），请改用「条件配置」` });
    }
    if (!String(scene.interExpression ?? "").trim()) {
      issues.push({ level: "error", text: "请填写进入表达式" });
    }
    if (!String(scene.exitExpression ?? "").trim()) {
      issues.push({ level: "error", text: "请填写退出表达式" });
    }
    if (!scene.timeout || Number(scene.timeout) <= 0) {
      issues.push({ level: "error", text: "超时时间（秒）必须大于 0" });
    }
  }

  const actions = scene.actions ?? [];
  if (!actions.length) {
    issues.push({ level: "error", text: "至少需要配置 1 个执行动作" });
  } else if (actions.length > MAX_SCENE_ACTIONS) {
    issues.push({ level: "error", text: `每条规则最多配置 ${MAX_SCENE_ACTIONS} 个执行动作（当前 ${actions.length} 个），请删除多余动作` });
  }
  const allowedActions = new Set<string>(profile.actions);
  let hasCallMaster = false;
  let hasPlayAudio = false;
  actions.forEach((a, idx) => {
    const prefix = `动作 ${idx + 1}`;
    if (!a.name) {
      issues.push({ level: "error", text: `${prefix}未选择动作类型` });
      return;
    }
    if (!allowedActions.has(a.name)) {
      issues.push({ level: "error", text: `${prefix}（${ACTION_META[a.name as SceneActionName]?.label ?? a.name}）不被当前型号支持` });
    }
    if (a.name === "Event_auto_trig" && !a.alertTypeId) {
      issues.push({ level: "error", text: `${prefix}未选择告警事件类型` });
    }
    if (a.name === "Service_call_master") hasCallMaster = true;
    if (a.name === "Service_play_audiofile") {
      hasPlayAudio = true;
      if (!a.voiceId && !a.audioFileName) {
        issues.push({ level: "error", text: `${prefix}未选择本地音频文件` });
      }
    }
    if (a.name === "Service_call_number" && !String(a.number ?? "").trim()) {
      issues.push({ level: "error", text: `${prefix}未选择或填写呼叫号码` });
    }
  });
  if (hasCallMaster && hasPlayAudio) {
    issues.push({ level: "error", text: "平台规定「呼叫管理主机」与「播放本地音频」互斥，同一场景只能二选一" });
  }

  if (ctx) {
    issues.push(...validateSceneContext(scene, deviceType, ctx));
  }

  return issues;
}

// ---------- 自然语言规则解读 ----------

function formatValueLabel(
  property: string,
  val: unknown,
  deviceType?: number,
  zones?: LayoutRange[],
): string {
  const s = Array.isArray(val) ? val.join("、") : String(val ?? "");
  const meta = findPropertyMeta(property, deviceType);
  if (meta?.valueKind === "area") {
    const z = zones?.find((x) => String(x.index) === s);
    return z ? `区域${z.index}(${z.text || `类型${z.type}`})` : `区域${s}`;
  }
  const opt = meta?.enumOptions?.find((o) => o.value === s);
  if (opt) return opt.label.replace(/\s*\(\d+\)$/, "");
  return meta?.unit ? `${s}${meta.unit}` : s;
}

export function describeCondition(c: SceneCondition, opts?: { deviceType?: number; zones?: LayoutRange[] }): string {
  if (!c.property) return "未配置条件";
  const meta = findPropertyMeta(c.property, opts?.deviceType);
  const name = meta?.label ?? c.property;

  if (c.property === "sys_time_split") {
    const v = Array.isArray(c.target) ? c.target.join("、") : String(c.target ?? "");
    return c.operator === "==" ? `时段在 ${v}` : `时间 ${c.operator ?? "=="} ${v}`;
  }
  if (c.aggregation === "COUNT") {
    const valText = formatValueLabel(c.property, c.countTarget, opts?.deviceType, opts?.zones);
    const range = c.range ?? "1";
    const cnt = c.target ?? "1";
    if (c.operator === "==" && String(range) === String(cnt) && Number(range) >= 60) {
      return `连续 ${Math.round(Number(range) / 60)} 分钟 ${name}${c.countOperator ?? "=="}${valText}`;
    }
    return `近${range}条中 ${name}${c.countOperator ?? "=="}${valText} ${c.operator ?? ">="}${cnt}次`;
  }
  const valText = formatValueLabel(c.property, c.target, opts?.deviceType, opts?.zones);
  const aggPrefix = c.aggregation && c.aggregation !== "REAL" ? `${c.aggregation}(近${c.range ?? 1}条) ` : "";
  const slaveNote = c.slaveId ? `[外设 ${c.slaveId}]` : "";
  return `${aggPrefix}${name}${slaveNote} ${c.operator ?? "=="} ${valText}`;
}

export function describeAction(a: SceneAction, alertTypeNames?: Record<string, string>): string {
  if (a.name === "Event_auto_trig") {
    const id = String(a.alertTypeId ?? "");
    const label = alertTypeNames?.[id] ?? DEFAULT_ALERT_TYPE_NAMES[id] ?? (id ? `告警(${id.slice(0, 6)})` : "上报告警");
    return `上报「${label}」`;
  }
  if (a.name === "Service_call_master") return "拨打紧急号码";
  if (a.name === "Service_call_number") return `拨打备用号 ${a.number ?? ""}`;
  if (a.name === "Service_play_audiofile") return `播放语音${a.voiceName ? `「${a.voiceName}」` : ""}`;
  return String(a.name ?? "未知动作");
}

/** 将任意 Scene 翻译成简明中文摘要（用于列表展示与规则预览） */
export function describeScene(
  scene: Scene,
  opts?: { deviceType?: number; zones?: LayoutRange[]; alertTypeNames?: Record<string, string> },
): string {
  const cType = scene.conditionType ?? "conditions";
  let condPart = "";
  if (cType === "conditions") {
    const joiner = scene.relation === "|" ? " 或 " : " 且 ";
    condPart = (scene.conditions ?? []).map((c) => describeCondition(c, opts)).join(joiner) || "无条件";
  } else if (cType === "timeout") {
    const sec = Number(scene.timeout ?? 0);
    const durText = sec >= 60 && sec % 60 === 0 ? `${sec / 60} 分钟` : `${sec} 秒`;
    condPart = `满足进入条件并持续 ${durText} 未退出`;
  } else {
    condPart = `表达式：${String(scene.normalExpression ?? "").slice(0, 60)}`;
  }

  const actPart = (scene.actions ?? []).map((a) => describeAction(a, opts?.alertTypeNames)).join(" + ") || "无动作";
  const cool = scene.maskTime ? `（间隔 ${scene.maskTime} 分）` : "";
  return `${condPart} → ${actPart}${cool}`;
}

/** 从已有场景中提取生效时段（若有 sys_time_split == ["HH:mm-HH:mm"]） */
export function timeRangeOf(scene?: Scene): string | undefined {
  const c = scene?.conditions?.find((x) => x.property === "sys_time_split" && x.operator === "==");
  if (!c) return undefined;
  const raw = Array.isArray(c.target) ? c.target[0] : c.target;
  return normalizeTimeRange(typeof raw === "string" ? raw : undefined);
}

// ---------- 本机自定义告警方案库 ----------

export interface CustomAlarmPreset {
  id: string;
  name: string;
  desc?: string;
  baseDeviceType: number;
  /** 涉及区域时可选记住区域角色，便于批量下发自动匹配每台设备的对应区域 */
  areaRole?: AreaRole;
  scene: Scene;
  updatedAt: number;
}

export function loadCustomAlarms(): CustomAlarmPreset[] {
  return readJson<CustomAlarmPreset[]>(STORAGE_KEYS.customAlarms, []);
}

export function saveCustomAlarm(preset: CustomAlarmPreset): CustomAlarmPreset[] {
  const list = loadCustomAlarms();
  const idx = list.findIndex((x) => x.id === preset.id || x.name === preset.name);
  const next = idx >= 0 ? list.map((x, i) => (i === idx ? preset : x)) : [preset, ...list];
  writeJson(STORAGE_KEYS.customAlarms, next);
  return next;
}

export function deleteCustomAlarm(id: string): CustomAlarmPreset[] {
  const next = loadCustomAlarms().filter((x) => x.id !== id);
  writeJson(STORAGE_KEYS.customAlarms, next);
  return next;
}

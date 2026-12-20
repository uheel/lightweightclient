/**
 * rd.igoodlife.com 告警场景知识库与设备能力矩阵（见 docs/alert-scene-rules.md）。
 *
 * 完整内置各型号雷达的条件属性字典、枚举值、聚合方式、操作符、表达式函数库、动作能力与告警事件类型 ID，
 * 使客户端能够完全不依赖平台场景模板，自主合成和自由编排自定义告警。
 */

/** 平台核心告警事件类型 UUID（核对自 rd.igoodlife.com V3.7.76 /care/alert/type） */
export const ALERT_TYPE_IDS = {
  fall: "e141180a7d00450eace42c1edaa8dae4", // 跌倒告警 (1级, goodlife)
  suspectedFall: "d4b95322e0b842ada58c25d123528402", // 疑似跌倒 (1级, goodlife)
  leaveBed: "bcd0b61d0c144ce18929ef7ce701327a", // 离床告警 (2级, goodlife)
  leaveBedTimeout: "7cedc5587f2a4dc49b0e7f5245122662", // 离床过久 (2级)
  nightLeaveBed: "a3f6007c12fd4788bb10fee16ecdb3b9", // 夜间离床异常 (1级)
  sitUp: "011bd59332f84250976a72e423bf5e40", // 床上坐起 (1级, goodlife)
  suspectedSitUp: "03fdad1617d04f7f913ea6de252ec128", // 疑似床上坐起 (1级, goodlife)
  fallFromBed: "e3c1a3edc1784ba8bd763d9dc4df0a94", // 坠床告警 (1级)
  floorSit: "a3f7304ed58244baa8d3d9ae921e15b9", // 坐地确认 (1级, goodlife)
  floorSitAlert: "058b700a3f234cfd957343165a174349", // 坐地告警 (1级, goodlife)
  suspectedFloorSit: "474c17eb8a184d9ab0500755269cf46a", // 疑似坐地 (1级, goodlife)
  sedentary: "8e661285dd084a9d99214a10c5544fef", // 久坐告警 (1级)
  toiletSit: "467e000c93b94b6eb1c60e884ca1d68f", // 马桶久坐 (3级)
  showerLong: "a19bea60e335460196206de90a523271", // 淋浴过久 (3级)
  overstay: "ff7f4df294ad45a19ab40dd5e25d7852", // Overstay Alert / 滞留告警 (1级)
  heartHigh: "035cfeeef0a245cbac9f681e1d0e3fd1", // 心率过高 (1级, goodlife)
  heartLow: "32a4111e83b2420b87c01e30dd361322", // 心率过低 (1级, goodlife)
  breathHigh: "781f3a27de7f4e7fabb564b633c410e0", // 呼吸过高 (1级, goodlife)
  breathLow: "8603a8682f3640aaa2304f17c8df9056", // 呼吸过低 (1级, goodlife)
  apnea: "8b68d9ea68a74cb49eb6a5fe45041e2e", // 呼吸暂停 (1级, goodlife)
  vitalAbnormal: "bf5c0cbe82bf42dcb148c48373e0ad9b", // 呼吸心率异常 (2级, goodlife)
  vitalWeak: "1f757dde8a524171a7fa686b17914107", // 生命体征弱告警 (1级, goodlife)
  overSleep: "e1304dad0cba449f8671a92dc6d5bbd0", // 过度睡眠 (1级)
  bedIn: "321fdff0cfc54a60a0dbff1618396311", // 入床提醒 (3级)
  roomEnter: "c5d866edb87c402192c5ac9b10b50007", // 进入房间 (3级)
  roomExit: "7d38d400dd1042ad934c316c6c4d9f71", // 离开房间 (3级)
  areaLeave: "cea3de86454b475c9bc7b4aab10abfcd", // 离开区域告警 (2级)
  nobody: "17f70640099c429982ea55b5b03d2753", // 无人告警 (1级)
  crowd: "a5fb482df8a7415682f5c042e24ccb1a", // 人员聚集 (2级)
  nightPresence: "4c6bf47e5ba645a793e94e922762a216", // 异常时段人员出没 (1级)
  sos: "2d8a24b474a84006b2f76a8eed742996", // 紧急求助 (1级, goodlife)
  voiceSos: "8bdb867f3f574186a06357bbc8fb2abe", // 语音求助 (1级, goodlife)
  bathroomSos: "98fcc20973994b78869fa629c34788c1", // 卫生间紧急求助 (1级)
  loudNoise: "a4977e19941a43c2acaa0122197461e4", // 设备异常（声音过大） (2级)
  doorSensor: "9f639d3342ef490599db320bb48f528c", // 门磁告警 (2级)
  smoke: "ce080cfe2f604ebe99c51172cccde7e6", // 火灾告警 (1级)
  gas: "a90049b3e77f49b2bdf5c4356c06f6ff", // 燃气异常告警 (1级)
  water: "d42da082f7bc43209088d732c3621ff7", // 水浸告警 (1级)
} as const;

/** 告警类型 ID → 默认中文名称（离线或接口未返回时的兜底展示名） */
export const DEFAULT_ALERT_TYPE_NAMES: Record<string, string> = {
  [ALERT_TYPE_IDS.fall]: "跌倒告警",
  [ALERT_TYPE_IDS.suspectedFall]: "疑似跌倒",
  [ALERT_TYPE_IDS.leaveBed]: "离床告警",
  [ALERT_TYPE_IDS.leaveBedTimeout]: "离床过久",
  [ALERT_TYPE_IDS.nightLeaveBed]: "夜间离床异常",
  [ALERT_TYPE_IDS.sitUp]: "床上坐起",
  [ALERT_TYPE_IDS.suspectedSitUp]: "疑似床上坐起",
  [ALERT_TYPE_IDS.fallFromBed]: "坠床告警",
  [ALERT_TYPE_IDS.floorSit]: "坐地确认",
  [ALERT_TYPE_IDS.floorSitAlert]: "坐地告警",
  [ALERT_TYPE_IDS.suspectedFloorSit]: "疑似坐地",
  [ALERT_TYPE_IDS.sedentary]: "久坐告警",
  [ALERT_TYPE_IDS.toiletSit]: "马桶久坐",
  [ALERT_TYPE_IDS.showerLong]: "淋浴过久",
  [ALERT_TYPE_IDS.overstay]: "滞留告警",
  [ALERT_TYPE_IDS.heartHigh]: "心率过高",
  [ALERT_TYPE_IDS.heartLow]: "心率过低",
  [ALERT_TYPE_IDS.breathHigh]: "呼吸过高",
  [ALERT_TYPE_IDS.breathLow]: "呼吸过低",
  [ALERT_TYPE_IDS.apnea]: "呼吸暂停",
  [ALERT_TYPE_IDS.vitalAbnormal]: "呼吸心率异常",
  [ALERT_TYPE_IDS.vitalWeak]: "生命体征弱告警",
  [ALERT_TYPE_IDS.overSleep]: "过度睡眠",
  [ALERT_TYPE_IDS.bedIn]: "入床提醒",
  [ALERT_TYPE_IDS.roomEnter]: "进入房间",
  [ALERT_TYPE_IDS.roomExit]: "离开房间",
  [ALERT_TYPE_IDS.areaLeave]: "离开区域告警",
  [ALERT_TYPE_IDS.nobody]: "无人告警",
  [ALERT_TYPE_IDS.crowd]: "人员聚集",
  [ALERT_TYPE_IDS.nightPresence]: "异常时段人员出没",
  [ALERT_TYPE_IDS.sos]: "紧急求助",
  [ALERT_TYPE_IDS.voiceSos]: "语音求助",
  [ALERT_TYPE_IDS.bathroomSos]: "卫生间紧急求助",
  [ALERT_TYPE_IDS.loudNoise]: "设备异常（声音过大）",
  [ALERT_TYPE_IDS.doorSensor]: "门磁告警",
  [ALERT_TYPE_IDS.smoke]: "火灾告警",
  [ALERT_TYPE_IDS.gas]: "燃气异常告警",
  [ALERT_TYPE_IDS.water]: "水浸告警",
};

export type SceneActionName =
  | "Event_auto_trig"
  | "Service_call_master"
  | "Service_call_number"
  | "Service_play_audiofile";

export type DeviceSceneFamily =
  | "ql_aio" // 6 AIO / 14 移动爱家AIO
  | "ql_ultra" // 13 Ultra跌倒 / 15 Ultra Plus
  | "rs_ultra" // 12 Ultra呼吸睡眠 / 16 SRM呼吸睡眠
  | "legacy_hr" // 2 呼吸心率雷达
  | "legacy_fall" // 1 跌倒雷达
  | "legacy_exist"; // 5 人体存在雷达

export type PropertyValueKind = "enum" | "number" | "area" | "timeSplit" | "slave";

export type PropertyGroup =
  | "姿态与行为"
  | "区域与进出"
  | "体征与睡眠"
  | "时间与日程"
  | "语音与外设"
  | "坐标与信号";

export interface EnumOption {
  value: string;
  label: string;
}

export interface ScenePropertyMeta {
  key: string;
  label: string;
  group: PropertyGroup;
  description?: string;
  valueKind: PropertyValueKind;
  enumOptions?: EnumOption[];
  unit?: string;
  min?: number;
  max?: number;
  /** 是否使用聚合方式 + 记录窗口（sys_time_split / Event_key_data / Event_sr_data 不带聚合） */
  supportsAggregation: boolean;
  defaultAggregation: "COUNT" | "REAL" | "AVE" | "CONS" | "MAX" | "MIN" | "SUM" | "P2P" | "SD" | "none";
  defaultRange?: string;
  /** 是否为多目标二维子列表（表达式里需用 COUNT_2D / CONS_2D 等 2D 函数） */
  is2D?: boolean;
  /** 表达式中的变量名，默认为 `${key}_data` */
  exprVar?: string;
}

export interface DeviceSceneProfile {
  deviceType: number;
  family: DeviceSceneFamily;
  label: string;
  supportsConditions: boolean;
  supportsExpression: boolean;
  supportsTimeout: boolean;
  /** 平台场景编辑页的 duration 字段（6 型实测带了不应答，统一禁用） */
  supportsDurationField: boolean;
  /** 13 型单目标最多存 600 条记录（10 分钟） */
  maxCountWindow?: number;
  supportsArea: boolean;
  actions: SceneActionName[];
  properties: ScenePropertyMeta[];
}

// ---------- 公共枚举 ----------

export const POSTURE_OPTIONS: EnumOption[] = [
  { value: "1", label: "行走 (1)" },
  { value: "2", label: "疑似跌倒 (2)" },
  { value: "3", label: "坐 (3)" },
  { value: "4", label: "静止 (4)" },
  { value: "5", label: "跌倒确认 (5)" },
  { value: "6", label: "卧 / 在床 (6)" },
  { value: "7", label: "疑似坐地 (7)" },
  { value: "8", label: "确认坐地 (8)" },
  { value: "9", label: "床上坐起 (9)" },
  { value: "10", label: "疑似床上坐起 (10)" },
  { value: "11", label: "确认床上坐起 (11)" },
];

export const TARGET_EVENT_OPTIONS: EnumOption[] = [
  { value: "0", label: "无事件 (0)" },
  { value: "1", label: "进入房间 (1)" },
  { value: "2", label: "离开房间 (2)" },
  { value: "3", label: "进入区域 (3)" },
  { value: "4", label: "离开区域 (4)" },
  { value: "5", label: "进入监护状态 (5)" },
  { value: "6", label: "退出监护状态 (6)" },
];

export const HEART_EVENT_OPTIONS: EnumOption[] = [
  { value: "0", label: "心率正常 (0)" },
  { value: "1", label: "心率过低 (1)" },
  { value: "2", label: "心率过高 (2)" },
];

export const BREATH_EVENT_OPTIONS: EnumOption[] = [
  { value: "0", label: "呼吸正常 (0)" },
  { value: "1", label: "呼吸过低 (1)" },
  { value: "2", label: "呼吸过高 (2)" },
  { value: "3", label: "呼吸暂停 (3)" },
];

export const VITAL_EVENT_OPTIONS: EnumOption[] = [
  { value: "0", label: "生命状态正常 (0)" },
  { value: "3", label: "生命体征弱 / 疑似猝死 (3)" },
];

export const QL_SLEEP_OPTIONS: EnumOption[] = [
  { value: "0", label: "未定义 (0)" },
  { value: "1", label: "浅睡 (1)" },
  { value: "2", label: "深睡 (2)" },
  { value: "3", label: "清醒 (3)" },
];

export const VOICE_SR_OPTIONS: EnumOption[] = [
  { value: "1", label: "求助词（救命/别打我/救救我/有人抽烟/打死你）(1)" },
  { value: "11", label: "呼叫儿子 (11)" },
  { value: "12", label: "呼叫女儿 (12)" },
  { value: "13", label: "呼叫护工 (13)" },
  { value: "14", label: "呼叫护士 (14)" },
];

export const BT_EVENT_OPTIONS: EnumOption[] = [
  { value: "1", label: "紧急求助 / 蓝牙按钮触发 (1)" },
  { value: "11", label: "语音呼叫儿子 (11)" },
  { value: "12", label: "语音呼叫女儿 (12)" },
];

export const NB_BOND_OPTIONS: EnumOption[] = [
  { value: "1", label: "触发报警（烟雾 / 水浸 / 紧急按钮）(1)" },
  { value: "11", label: "状态触发（门磁 / 可燃气）(11)" },
];

export const WEEKDAY_OPTIONS: EnumOption[] = [
  { value: "1", label: "周一 (1)" },
  { value: "2", label: "周二 (2)" },
  { value: "3", label: "周三 (3)" },
  { value: "4", label: "周四 (4)" },
  { value: "5", label: "周五 (5)" },
  { value: "6", label: "周六 (6)" },
  { value: "7", label: "周日 (7)" },
];

// ---------- 聚合 / 比较符 / 关系 / 动作 ----------

export const AGGREGATION_OPTIONS = [
  { value: "COUNT", label: "统计 (COUNT)", desc: "统计最近 N 条记录中满足条件的条数" },
  { value: "REAL", label: "当前值 (REAL)", desc: "直接判断最新实时值" },
  { value: "AVE", label: "平均值 (AVE)", desc: "最近 N 条记录的均值" },
  { value: "MAX", label: "最大值 (MAX)", desc: "最近 N 条记录的最大值" },
  { value: "MIN", label: "最小值 (MIN)", desc: "最近 N 条记录的最小值" },
  { value: "SUM", label: "求和 (SUM)", desc: "最近 N 条记录的总和" },
  { value: "CONS", label: "最大连续窗口 (CONS)", desc: "最近 N 条记录中最大连续满足长度" },
  { value: "P2P", label: "峰峰值 (P2P)", desc: "最大值与最小值之差" },
  { value: "SD", label: "标准差 (SD)", desc: "数据离散程度" },
] as const;

export const OPERATOR_OPTIONS = [
  { value: "==", label: "等于 (==)" },
  { value: "!=", label: "不等于 (!=)" },
  { value: ">=", label: "大于等于 (>=)" },
  { value: ">", label: "大于 (>)" },
  { value: "<=", label: "小于等于 (<=)" },
  { value: "<", label: "小于 (<)" },
] as const;

export const RELATION_OPTIONS = [
  { value: "&", label: "全部满足 (且)" },
  { value: "|", label: "满足任意一个 (或)" },
] as const;

export const ACTION_META: Record<SceneActionName, { label: string; desc: string; type: "trigger" | "method" }> = {
  Event_auto_trig: { label: "上报告警事件", desc: "向平台产生告警记录并触发推送 / 护工手表 / 语音留言", type: "trigger" },
  Service_call_master: { label: "拨打紧急号码 / 管理主机", desc: "设备自动拨打通话配置里的紧急号码（与播放音频互斥）", type: "method" },
  Service_call_number: { label: "拨打指定备用号码", desc: "拨打设备配置的备用号码 1 / 2 / 3 或指定号码", type: "method" },
  Service_play_audiofile: { label: "播放设备本地语音", desc: "在雷达本地播报语音提醒（与呼叫管理主机互斥）", type: "method" },
};

// ---------- 表达式函数库 ----------

export interface ExprFunctionMeta {
  name: string;
  label: string;
  params: 3 | 5 | 7;
  signature: string;
  example: string;
  is2D?: boolean;
}

export const EXPR_FUNCTIONS: ExprFunctionMeta[] = [
  // 3 参
  { name: "MAX", label: "最大值", params: 3, signature: "MAX(arr, start=0, end=None)", example: "MAX(QL_human_quantity_data, 0, 10) > 0" },
  { name: "MIN", label: "最小值", params: 3, signature: "MIN(arr, start=0, end=None)", example: "MIN(QL_respiratory_rate_data, 0, 10) == 0" },
  { name: "AVE", label: "平均值", params: 3, signature: "AVE(arr, start=0, end=None)", example: "AVE(QL_heart_rate_data, 0, 10) > 100" },
  { name: "P2P", label: "峰峰值", params: 3, signature: "P2P(arr, start=0, end=None)", example: "P2P(QL_heart_rate_data, 0, 10) > 30" },
  { name: "SD", label: "标准差", params: 3, signature: "SD(arr, start=0, end=None)", example: "SD(QL_heart_rate_data, 0, 10) > 10" },
  { name: "REAL", label: "实时值", params: 3, signature: "REAL(arr, start=0, end=None)", example: "REAL(QL_human_quantity_data, 0, 1) >= 1" },
  { name: "SUM", label: "求和值", params: 3, signature: "SUM(arr, start=0, end=None)", example: "SUM(QL_human_quantity_data, 0, 5) == 0" },
  // 5 参
  { name: "CONS", label: "最大连续窗口", params: 5, signature: 'CONS(arr, "op", value, start, end)', example: 'CONS(QL_human_quantity_data, ">=", 1, 0, 10) >= 10' },
  { name: "COUNT", label: "统计值 (1D)", params: 5, signature: 'COUNT(arr, "op", value, start, end)', example: 'COUNT(QL_human_quantity_data, ">=", 1, 0, 5) >= 3' },
  { name: "MAX_2D", label: "最大值 (2D)", params: 5, signature: 'MAX_2D(arr, "op", value, start, end)', example: 'MAX_2D(QL_fall_state_data, "==", 5, 0, 5)', is2D: true },
  { name: "MIN_2D", label: "最小值 (2D)", params: 5, signature: 'MIN_2D(arr, "op", value, start, end)', example: 'MIN_2D(QL_fall_state_data, ">=", 1, 0, 5)', is2D: true },
  { name: "AVE_2D", label: "平均值 (2D)", params: 5, signature: 'AVE_2D(arr, "op", value, start, end)', example: 'AVE_2D(QL_X_data, ">", 0, 0, 5)', is2D: true },
  { name: "P2P_2D", label: "峰峰值 (2D)", params: 5, signature: 'P2P_2D(arr, "op", value, start, end)', example: 'P2P_2D(QL_X_data, ">", 10, 0, 10)', is2D: true },
  { name: "SD_2D", label: "标准差 (2D)", params: 5, signature: 'SD_2D(arr, "op", value, start, end)', example: 'SD_2D(QL_X_data, "<", 2, 0, 10)', is2D: true },
  { name: "REAL_2D", label: "实时值 (2D)", params: 5, signature: 'REAL_2D(arr, "op", value, start, end)', example: 'REAL_2D(QL_fall_state_data, "==", 5, 0, 1)', is2D: true },
  { name: "SUM_2D", label: "求和值 (2D)", params: 5, signature: 'SUM_2D(arr, "op", value, start, end)', example: 'SUM_2D(QL_fall_state_data, ">", 0, 0, 5)', is2D: true },
  // 7 参
  { name: "COUNT_2D", label: "统计值 (2D 多目标)", params: 7, signature: 'COUNT_2D(arr, "op", value, "count_op", count_value, start=0, end=None)', example: 'COUNT_2D(QL_fall_state_data, "==", 3, ">=", 1, 0, 5)', is2D: true },
  { name: "CONS_2D", label: "连续窗口 (2D 多目标)", params: 7, signature: 'CONS_2D(arr, "op", value, "count_op", count_value, start=0, end=None)', example: 'CONS_2D(QL_event_area_ID_data, "==", 0, ">=", 5, 0, 5)', is2D: true },
];

// ---------- 各型号条件属性元数据 ----------

const AIO_PROPERTIES: ScenePropertyMeta[] = [
  { key: "QL_fall_state", label: "人员姿态", group: "姿态与行为", valueKind: "enum", enumOptions: POSTURE_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", is2D: true, description: "1行走 2疑似跌倒 3坐 4静止 5跌倒确认 6卧 7疑似坐地 8确认坐地 9床上坐起 10疑似床上坐起 11确认床上坐起" },
  { key: "QL_event_type", label: "人员事件", group: "区域与进出", valueKind: "enum", enumOptions: TARGET_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", is2D: true, description: "0无 1进入房间 2离开房间 3进入区域 4离开区域 5进入监护状态 6退出监护状态" },
  { key: "QL_event_area_ID", label: "事件区域ID", group: "区域与进出", valueKind: "area", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", is2D: true, description: "进出区域事件对应的区域编号（0起）" },
  { key: "QL_human_quantity", label: "人员数量", group: "区域与进出", valueKind: "number", min: 0, max: 8, unit: "人", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "房间内实时人员数量（0~8）" },
  { key: "QL_gather_people", label: "人员聚集数量", group: "区域与进出", valueKind: "number", min: 1, max: 8, unit: "人", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "聚集在同一区域的人数" },
  { key: "QL_heart_event", label: "心率事件", group: "体征与睡眠", valueKind: "enum", enumOptions: HEART_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "过去1分钟心率状态（阈值由设备参数决定）" },
  { key: "QL_respiratory_event", label: "呼吸事件", group: "体征与睡眠", valueKind: "enum", enumOptions: BREATH_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "过去1分钟呼吸状态（含呼吸暂停）" },
  { key: "QL_heart_rate", label: "心率", group: "体征与睡眠", valueKind: "number", min: 0, max: 200, unit: "次/分", supportsAggregation: true, defaultAggregation: "AVE", defaultRange: "10" },
  { key: "QL_respiratory_rate", label: "呼吸率", group: "体征与睡眠", valueKind: "number", min: 0, max: 60, unit: "次/分", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "QL_vital_signs", label: "生命状态事件", group: "体征与睡眠", valueKind: "enum", enumOptions: VITAL_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "过去10分钟生命状态：0正常 3疑似猝死/生命体征弱" },
  { key: "QL_sleep_event", label: "入睡或清醒状态", group: "体征与睡眠", valueKind: "enum", enumOptions: QL_SLEEP_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "1浅睡 2深睡 3清醒" },
  { key: "sys_time_split", label: "时间范围", group: "时间与日程", valueKind: "timeSplit", supportsAggregation: false, defaultAggregation: "none", description: '支持跨天时段如 ==["22:00-06:00"]，或 >"15:00"' },
  { key: "sys_dayofweek", label: "星期", group: "时间与日程", valueKind: "enum", enumOptions: WEEKDAY_OPTIONS, supportsAggregation: false, defaultAggregation: "none" },
  { key: "sys_hour", label: "小时", group: "时间与日程", valueKind: "number", min: 0, max: 23, unit: "时", supportsAggregation: false, defaultAggregation: "none" },
  { key: "sys_minute", label: "分钟", group: "时间与日程", valueKind: "number", min: 0, max: 59, unit: "分", supportsAggregation: false, defaultAggregation: "none" },
  { key: "Event_sr_data", label: "离线语音识别", group: "语音与外设", valueKind: "enum", enumOptions: VOICE_SR_OPTIONS, supportsAggregation: false, defaultAggregation: "none", description: "1救命等 11呼叫儿子 12呼叫女儿 13呼叫护工 14呼叫护士" },
  { key: "Event_bt_data", label: "蓝牙外设事件", group: "语音与外设", valueKind: "enum", enumOptions: BT_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "REAL", description: "1紧急求助/按钮 11呼叫儿子 12呼叫女儿" },
  { key: "Event_key_data", label: "设备按键事件", group: "语音与外设", valueKind: "enum", enumOptions: [{ value: "1", label: "按下求助键 (1)" }], supportsAggregation: false, defaultAggregation: "none" },
  { key: "bond", label: "NB外设状态", group: "语音与外设", valueKind: "enum", enumOptions: NB_BOND_OPTIONS, supportsAggregation: true, defaultAggregation: "REAL", description: "1烟雾/水浸/NB按钮 11门磁/可燃气" },
  { key: "QL_receive_volume", label: "环境音量大小", group: "语音与外设", valueKind: "number", min: 1000, max: 50000, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "环境声音强度（1000~50000）" },
  { key: "QL_X", label: "人员坐标X", group: "坐标与信号", valueKind: "number", min: -127, max: 127, unit: "分米", supportsAggregation: true, defaultAggregation: "REAL", is2D: true },
  { key: "QL_Y", label: "人员坐标Y", group: "坐标与信号", valueKind: "number", min: -127, max: 127, unit: "分米", supportsAggregation: true, defaultAggregation: "REAL", is2D: true },
];

const ULTRA_FALL_PROPERTIES: ScenePropertyMeta[] = [
  { key: "QL_target_posture", label: "人员姿态", group: "姿态与行为", valueKind: "enum", enumOptions: POSTURE_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", is2D: true, description: "1行走 2疑似跌倒 3坐 4静止 5跌倒确认 6卧 7疑似坐地 8确认坐地 9床上坐起 10疑似床上坐起 11确认床上坐起" },
  { key: "QL_target_event", label: "人员事件", group: "区域与进出", valueKind: "enum", enumOptions: TARGET_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", is2D: true, description: "0无 1进入房间 2离开房间 3进入区域 4离开区域 5进入监护状态 6退出监护状态" },
  { key: "QL_event_area", label: "人员区域", group: "区域与进出", valueKind: "area", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", is2D: true, description: "进出区域事件对应的区域编号（0起）" },
  { key: "QL_target_number", label: "人员数量", group: "区域与进出", valueKind: "number", min: 0, max: 8, unit: "人", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "数值范围：0~8" },
  { key: "QL_target_state", label: "人员状态", group: "姿态与行为", valueKind: "enum", enumOptions: [{ value: "0", label: "可信任状态 (0)" }, { value: "1", label: "监护状态 (1)" }], supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "0可信任状态 1监护状态（单人且在监护床）" },
  { key: "QL_heart_event", label: "心率事件", group: "体征与睡眠", valueKind: "enum", enumOptions: HEART_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "QL_breath_event", label: "呼吸事件", group: "体征与睡眠", valueKind: "enum", enumOptions: BREATH_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "QL_heart_rate", label: "心率", group: "体征与睡眠", valueKind: "number", min: 0, max: 200, unit: "次/分", supportsAggregation: true, defaultAggregation: "AVE", defaultRange: "10" },
  { key: "QL_breath_rate", label: "呼吸率", group: "体征与睡眠", valueKind: "number", min: 0, max: 60, unit: "次/分", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "QL_vital_event", label: "生命体征事件", group: "体征与睡眠", valueKind: "enum", enumOptions: VITAL_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "0生命状态正常 3生命体征弱" },
  { key: "QL_sleep_state", label: "睡眠状态", group: "体征与睡眠", valueKind: "enum", enumOptions: QL_SLEEP_OPTIONS.slice(1), supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5", description: "1浅睡 2深睡 3清醒" },
  { key: "sys_time_split", label: "时间段", group: "时间与日程", valueKind: "timeSplit", supportsAggregation: false, defaultAggregation: "none", description: '支持跨天时段如 ==["22:00-06:00"]，或 >"15:00"' },
  { key: "bt", label: "蓝牙外设事件", group: "语音与外设", valueKind: "slave", enumOptions: [{ value: "1", label: "外设触发 (1)" }], supportsAggregation: true, defaultAggregation: "REAL", description: "需填写外设 SN (slaveId)" },
  { key: "QL_signal_stability", label: "信号稳定度", group: "坐标与信号", valueKind: "enum", enumOptions: [{ value: "1", label: "差 (1)" }, { value: "2", label: "一般 (2)" }, { value: "3", label: "良好 (3)" }], supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "QL_bh_sign", label: "呼吸心率标志位", group: "坐标与信号", valueKind: "enum", enumOptions: [{ value: "0", label: "实时呼吸心率 (0)" }, { value: "255", label: "1分钟统计结果 (255)" }], supportsAggregation: true, defaultAggregation: "REAL" },
  { key: "QL_target_X", label: "人员X坐标", group: "坐标与信号", valueKind: "number", min: -127, max: 127, unit: "分米", supportsAggregation: true, defaultAggregation: "REAL", is2D: true },
  { key: "QL_target_Y", label: "人员Y坐标", group: "坐标与信号", valueKind: "number", min: -127, max: 127, unit: "分米", supportsAggregation: true, defaultAggregation: "REAL", is2D: true },
  { key: "QL_target_Z", label: "人员Z坐标", group: "坐标与信号", valueKind: "number", min: -127, max: 127, unit: "厘米", supportsAggregation: true, defaultAggregation: "REAL", is2D: true },
  { key: "QL_target_id", label: "人员ID", group: "坐标与信号", valueKind: "number", min: 0, max: 7, supportsAggregation: true, defaultAggregation: "REAL" },
];

const ULTRA_SLEEP_PROPERTIES: ScenePropertyMeta[] = [
  { key: "rs_human_status", label: "人体存在状态", group: "姿态与行为", valueKind: "enum", enumOptions: [{ value: "0", label: "无人 (0)" }, { value: "1", label: "有人 (1)" }, { value: "2", label: "生命体征信号弱 (2)" }], supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "rs_move_status", label: "人体活动状态", group: "姿态与行为", valueKind: "enum", enumOptions: [{ value: "0", label: "无人 (0)" }, { value: "1", label: "静息 (1)" }, { value: "2", label: "安静 (2)" }, { value: "3", label: "动作 (3)" }, { value: "4", label: "持续动作 (4)" }], supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "rs_inbed_duration", label: "持续在床时长", group: "体征与睡眠", valueKind: "number", min: 1, max: 1440, unit: "分钟", supportsAggregation: true, defaultAggregation: "REAL", description: "单位：分钟" },
  { key: "rs_outbed_duration", label: "持续离床时长", group: "体征与睡眠", valueKind: "number", min: 1, max: 1440, unit: "分钟", supportsAggregation: true, defaultAggregation: "REAL", description: "单位：分钟" },
  { key: "rs_sleep_status", label: "实时睡眠状态", group: "体征与睡眠", valueKind: "enum", enumOptions: [{ value: "1", label: "清醒 (1)" }, { value: "2", label: "快速眼动 (2)" }, { value: "3", label: "浅睡 (3)" }, { value: "4", label: "深睡 (4)" }, { value: "7", label: "离床 (7)" }], supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "rs_heart_rate", label: "心率", group: "体征与睡眠", valueKind: "number", min: 0, max: 150, unit: "次/分", supportsAggregation: true, defaultAggregation: "AVE", defaultRange: "10" },
  { key: "rs_respiratory_rate", label: "呼吸率", group: "体征与睡眠", valueKind: "number", min: 0, max: 40, unit: "次/分", supportsAggregation: true, defaultAggregation: "AVE", defaultRange: "10" },
  { key: "rs_vital_alarm", label: "生命体征异常", group: "体征与睡眠", valueKind: "enum", enumOptions: [{ value: "0", label: "正常 (0)" }, { value: "5", label: "未检测到生命体征信号 (5)" }, { value: "12", label: "呼吸率过高 (12)" }, { value: "13", label: "呼吸率过低 (13)" }], supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "3" },
  { key: "rs_min_distance", label: "最近目标距离", group: "坐标与信号", valueKind: "number", min: 0, max: 800, unit: "cm", supportsAggregation: true, defaultAggregation: "REAL" },
  { key: "sys_time_split", label: "时间分割", group: "时间与日程", valueKind: "timeSplit", supportsAggregation: false, defaultAggregation: "none", description: '支持跨天时段如 ==["22:00-06:00"]' },
  { key: "sys_day", label: "日", group: "时间与日程", valueKind: "number", min: 1, max: 31, supportsAggregation: false, defaultAggregation: "none" },
  { key: "sys_dayofweek", label: "星期", group: "时间与日程", valueKind: "enum", enumOptions: WEEKDAY_OPTIONS, supportsAggregation: false, defaultAggregation: "none" },
  { key: "bt", label: "蓝牙外设事件", group: "语音与外设", valueKind: "slave", enumOptions: [{ value: "1", label: "外设触发 (1)" }], supportsAggregation: true, defaultAggregation: "REAL" },
];

const LEGACY_HR_PROPERTIES: ScenePropertyMeta[] = [
  { key: "radar_human_exist", label: "雷达人体存在", group: "姿态与行为", valueKind: "enum", enumOptions: [{ value: "0", label: "无人 (0)" }, { value: "1", label: "有人 (1)" }], supportsAggregation: true, defaultAggregation: "AVE", defaultRange: "10", exprVar: "radar_record_bodynum" },
  { key: "radar_human_condition", label: "雷达人体状态", group: "姿态与行为", valueKind: "enum", enumOptions: [{ value: "0", label: "无人 (0)" }, { value: "1", label: "静卧 (1)" }, { value: "2", label: "活跃/体动 (2)" }], supportsAggregation: true, defaultAggregation: "CONS", defaultRange: "60", exprVar: "radar_record_bodystate" },
  { key: "radar_body_motion", label: "雷达体动指数", group: "姿态与行为", valueKind: "number", min: 0, max: 100, supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "120", exprVar: "radar_record_bodymotion" },
  { key: "radar_heart_rate", label: "雷达心率", group: "体征与睡眠", valueKind: "number", min: 0, max: 180, unit: "次/分", supportsAggregation: true, defaultAggregation: "AVE", defaultRange: "10", exprVar: "radar_record_heartrate" },
  { key: "radar_breath_rate", label: "雷达呼吸率", group: "体征与睡眠", valueKind: "number", min: 0, max: 60, unit: "次/分", supportsAggregation: true, defaultAggregation: "AVE", defaultRange: "10", exprVar: "radar_record_respirationrate" },
  { key: "radar_breath_depth", label: "雷达呼吸深度", group: "体征与睡眠", valueKind: "number", min: 0, max: 100, supportsAggregation: true, defaultAggregation: "AVE", defaultRange: "10", exprVar: "radar_breath_depth_data" },
  { key: "radar_human_position", label: "雷达人体目标位置", group: "坐标与信号", valueKind: "number", supportsAggregation: true, defaultAggregation: "REAL", exprVar: "radar_record_bodyplace" },
  { key: "sys_time_split", label: "时间范围", group: "时间与日程", valueKind: "timeSplit", supportsAggregation: false, defaultAggregation: "none" },
  { key: "Event_bt_data", label: "蓝牙外设事件", group: "语音与外设", valueKind: "enum", enumOptions: BT_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "REAL" },
  { key: "Event_key_data", label: "设备按键事件", group: "语音与外设", valueKind: "enum", enumOptions: [{ value: "1", label: "按下求助键 (1)" }], supportsAggregation: false, defaultAggregation: "none" },
  { key: "bond", label: "NB外设状态", group: "语音与外设", valueKind: "enum", enumOptions: NB_BOND_OPTIONS, supportsAggregation: true, defaultAggregation: "REAL" },
];

const LEGACY_FALL_PROPERTIES: ScenePropertyMeta[] = [
  { key: "radar_fall_state", label: "雷达人体跌倒状态", group: "姿态与行为", valueKind: "enum", enumOptions: [{ value: "0", label: "正常 (0)" }, { value: "1", label: "跌倒 (1)" }], supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "radar_human_quantity", label: "雷达人体目标数目", group: "区域与进出", valueKind: "number", min: 0, max: 8, unit: "人", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "radar_active_state", label: "雷达动作状态", group: "姿态与行为", valueKind: "number", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "Event_bt_data", label: "蓝牙外设事件", group: "语音与外设", valueKind: "enum", enumOptions: BT_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "REAL" },
  { key: "Event_key_data", label: "设备按键事件", group: "语音与外设", valueKind: "enum", enumOptions: [{ value: "1", label: "按下求助键 (1)" }], supportsAggregation: false, defaultAggregation: "none" },
  { key: "bond", label: "NB外设状态", group: "语音与外设", valueKind: "enum", enumOptions: NB_BOND_OPTIONS, supportsAggregation: true, defaultAggregation: "REAL" },
];

const LEGACY_EXIST_PROPERTIES: ScenePropertyMeta[] = [
  { key: "XJW_human_exist", label: "雷达目标个数", group: "区域与进出", valueKind: "number", min: 0, max: 8, unit: "人", supportsAggregation: true, defaultAggregation: "COUNT", defaultRange: "5" },
  { key: "XJW_exist1_dis", label: "雷达目标距离", group: "坐标与信号", valueKind: "number", unit: "cm", supportsAggregation: true, defaultAggregation: "REAL" },
  { key: "XJW_exist1_spd", label: "雷达目标速度", group: "坐标与信号", valueKind: "number", supportsAggregation: true, defaultAggregation: "REAL" },
  { key: "XJW_exist1_ang", label: "雷达目标角度", group: "坐标与信号", valueKind: "number", supportsAggregation: true, defaultAggregation: "REAL" },
  { key: "Event_bt_data", label: "蓝牙外设事件", group: "语音与外设", valueKind: "enum", enumOptions: BT_EVENT_OPTIONS, supportsAggregation: true, defaultAggregation: "REAL" },
  { key: "Event_key_data", label: "设备按键事件", group: "语音与外设", valueKind: "enum", enumOptions: [{ value: "1", label: "按下求助键 (1)" }], supportsAggregation: false, defaultAggregation: "none" },
  { key: "bond", label: "NB外设状态", group: "语音与外设", valueKind: "enum", enumOptions: NB_BOND_OPTIONS, supportsAggregation: true, defaultAggregation: "REAL" },
];

// ---------- 设备类型画像表 ----------

const ALL_ACTIONS: SceneActionName[] = [
  "Event_auto_trig",
  "Service_call_master",
  "Service_call_number",
  "Service_play_audiofile",
];

const CALL_NO_AUDIO_ACTIONS: SceneActionName[] = [
  "Event_auto_trig",
  "Service_call_master",
  "Service_call_number",
];

const TRIGGER_ONLY_ACTIONS: SceneActionName[] = ["Event_auto_trig"];

const PROFILES: Record<number, DeviceSceneProfile> = {
  6: {
    deviceType: 6,
    family: "ql_aio",
    label: "AIO 生命健康一体化雷达",
    supportsConditions: true,
    supportsExpression: true,
    supportsTimeout: true,
    supportsDurationField: false, // 6型固件不认 duration 字段
    supportsArea: true,
    actions: ALL_ACTIONS,
    properties: AIO_PROPERTIES,
  },
  14: {
    deviceType: 14,
    family: "ql_aio",
    label: "移动爱家 AIO 雷达",
    supportsConditions: true,
    supportsExpression: true,
    supportsTimeout: true,
    supportsDurationField: false,
    supportsArea: true,
    actions: ALL_ACTIONS,
    properties: AIO_PROPERTIES,
  },
  13: {
    deviceType: 13,
    family: "ql_ultra",
    label: "Ultra 跌倒监测终端",
    supportsConditions: true,
    supportsExpression: false, // 13型固件回 code 100
    supportsTimeout: false, // 13型固件回 code 100
    supportsDurationField: false,
    maxCountWindow: 600, // 每秒1条，每人最多存600条（10分钟）
    supportsArea: true,
    actions: TRIGGER_ONLY_ACTIONS,
    properties: ULTRA_FALL_PROPERTIES,
  },
  15: {
    deviceType: 15,
    family: "ql_ultra",
    label: "Ultra Plus 跌倒通话终端",
    supportsConditions: true,
    supportsExpression: true,
    supportsTimeout: true,
    supportsDurationField: false,
    supportsArea: true,
    actions: CALL_NO_AUDIO_ACTIONS,
    properties: ULTRA_FALL_PROPERTIES,
  },
  12: {
    deviceType: 12,
    family: "rs_ultra",
    label: "Ultra 呼吸睡眠监测终端",
    supportsConditions: true,
    supportsExpression: false,
    supportsTimeout: false,
    supportsDurationField: false,
    supportsArea: false,
    actions: TRIGGER_ONLY_ACTIONS,
    properties: ULTRA_SLEEP_PROPERTIES,
  },
  16: {
    deviceType: 16,
    family: "rs_ultra",
    label: "SRM 呼吸睡眠终端",
    supportsConditions: true,
    supportsExpression: false,
    supportsTimeout: false,
    supportsDurationField: false,
    supportsArea: false,
    actions: TRIGGER_ONLY_ACTIONS,
    properties: ULTRA_SLEEP_PROPERTIES,
  },
  2: {
    deviceType: 2,
    family: "legacy_hr",
    label: "呼吸心率监测雷达",
    supportsConditions: true,
    supportsExpression: true,
    supportsTimeout: true,
    supportsDurationField: false,
    supportsArea: false,
    actions: ALL_ACTIONS,
    properties: LEGACY_HR_PROPERTIES,
  },
  1: {
    deviceType: 1,
    family: "legacy_fall",
    label: "跌倒检测雷达",
    supportsConditions: true,
    supportsExpression: true,
    supportsTimeout: true,
    supportsDurationField: false,
    supportsArea: false,
    actions: ALL_ACTIONS,
    properties: LEGACY_FALL_PROPERTIES,
  },
  5: {
    deviceType: 5,
    family: "legacy_exist",
    label: "人体存在监测雷达",
    supportsConditions: true,
    supportsExpression: true,
    supportsTimeout: true,
    supportsDurationField: false,
    supportsArea: false,
    actions: ALL_ACTIONS,
    properties: LEGACY_EXIST_PROPERTIES,
  },
};

export const SCENE_SUPPORTED_TYPES = new Set(Object.keys(PROFILES).map(Number));

export function isSceneSupported(deviceType?: number): boolean {
  return deviceType !== undefined && SCENE_SUPPORTED_TYPES.has(deviceType);
}

/** 获取指定设备型号的场景能力画像；未知型号默认按 AIO (6) 兜底 */
export function getDeviceSceneProfile(deviceType?: number): DeviceSceneProfile {
  return (deviceType !== undefined && PROFILES[deviceType]) || PROFILES[6]!;
}

/** 根据属性键查找元数据（优先查指定型号，找不到再跨全表找） */
export function findPropertyMeta(property: string, deviceType?: number): ScenePropertyMeta | undefined {
  const local = getDeviceSceneProfile(deviceType).properties.find((p) => p.key === property);
  if (local) return local;
  for (const p of Object.values(PROFILES)) {
    const hit = p.properties.find((x) => x.key === property);
    if (hit) return hit;
  }
  return undefined;
}

/** 获取属性在表达式里的变量名 */
export function exprVarOf(prop: ScenePropertyMeta): string {
  return prop.exprVar ?? `${prop.key}_data`;
}

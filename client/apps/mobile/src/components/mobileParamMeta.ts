import type { PropertyDef, PropertySchema } from "@radar/setup/api/device";

/**
 * 移动端设备参数元数据、分组归类、可见性计算与结构化编解码层。
 * 协议字段键仅在本模块边界内映射，界面展示统一使用中文名称与说明。
 */

export const UNGROUPED_CODE = "__other__";
export const SECRET_PROP_RE = /pass|pwd|token/i;

/** 区域与安装布局属性：统一在「编辑区域配置」可视化画布中调整，参数页隐藏 */
export const LAYOUT_EXCLUDED_PROPS = new Set([
  "QL_radar_config",
  "QL_radar_area",
  "QL_radar_design",
  "QL_radar_working_type",
  "QL_radar_para_config",
  "QL_radar_para_area",
]);

/** 通话与语音号码属性：由独立通话设置流程管理，避免多入口重复修改 */
export const CALL_EXCLUDED_PROPS = new Set([
  "talk_type_sel",
  "talk_master_number",
  "talk_call_number_bak",
  "talk_key1_number",
  "talk_key2_number",
  "talk_key3_number",
  "talk_local_maxtime",
  "talk_call_timeout",
  "call_record_EN",
  "call_record_url",
  "talk_call_num",
  "talk_auth_pass",
  "sip_account",
  "sip_password",
  "sip_server",
  "tts-phone",
]);

/** 高频常用可编辑参数集合 */
export const COMMON_PARAM_KEYS = new Set([
  "device_onoff",
  "led_enable",
  "working_times",
  "onoff",
  "talk_spk_vol",
  "talk_mic_vol",
  "tz_offset",
  "QL_radar_para_TH",
  "QL_health_config",
  "QL_radar_para_fall",
  "QL_radar_para_sit",
  "QL_falldown_config",
  "QL_reporting_mode",
  "QL_radar_install",
  "offlsr_enable",
  "offlsr_keywords",
  "offlsr_response_volume",
  "offlsr_cooldown",
  "rs_range_min",
  "rs_range_max",
  "rs_area",
  "rs_vital_th",
  "rs_respiratory_th",
  "rs_sleep_en",
  "rs_sleep_slot",
  "rs_sleep_time",
  "rs_report_nobody",
  "rs_report_freq",
]);

const COMMON_FALLBACK_RE =
  /working_type|fall|sit|para_th|breath|heart|sensit|detect|delay|leave|stay|bed|volume|led|light|alarm|report|install_height|angle/i;

export interface PropertyText {
  name?: string;
  desc?: string;
}

export const PROPERTY_TEXT: Record<string, PropertyText> = {
  // 基础
  device_onoff: { name: "雷达工作", desc: "关闭后停止监测，不再上报数据" },
  led_enable: { name: "指示灯", desc: "设备正面指示灯，夜间可关闭避免打扰" },
  talk_spk_vol: { name: "扬声器音量", desc: "通话与语音提示的音量" },
  talk_mic_vol: { name: "麦克风音量", desc: "通话时对方听到的音量" },
  working_times: { name: "工作时段", desc: "仅在这些时段监测和告警，留空表示全天" },
  onoff: { name: "工作时段", desc: "仅在这些时段监测和告警" },
  radar_databuff_num: { name: "数据缓存条数", desc: "设备本地最多缓存多少条雷达数据" },
  tz_offset: { name: "时区", desc: "设备记录时间用的时区，不会自动切换夏令时" },
  heart: { name: "心跳间隔", desc: "设备多久向平台汇报一次在线状态" },
  QL_radar_para_ver: { name: "雷达模组版本" },
  QL_radar_info: { name: "雷达固件信息" },
  version: { name: "设备软件版本" },
  radar_ver: { name: "雷达固件版本" },
  cpuid: { name: "主控芯片编号", desc: "报修时可能需要提供" },
  time: { name: "设备时间" },
  snoring_record_url: { name: "鼾声上传地址", desc: "鼾声录音上传的目标服务器地址" },
  "tts-phone": { name: "语音留言电话", desc: "发送语音留言使用的号码，仅保存在平台" },

  // 音频
  ringback: { name: "呼叫等待音", desc: "拨号等待接通时播放，请在电脑端上传" },
  autoanswer: { name: "自动接听提示音", desc: "自动接听时播放，请在电脑端上传" },
  noise: { name: "舒适音", desc: "定时播放的舒缓音频，请在电脑端上传" },
  noise_spk_vol: { name: "舒适音音量" },
  noise_on_time_span: { name: "舒适音播放时段", desc: "在这些时段播放舒适音" },
  noise_volume_time_span: { name: "噪音检测时段", desc: "在这些时段检测环境噪音" },
  mic_record_time_span: { name: "录音时段", desc: "在这些时段开启麦克风录音" },

  // 语音识别
  offlsr_enable: { name: "语音呼救", desc: "开启后喊出唤醒词即可触发呼救" },
  offlsr_keywords: { name: "唤醒词", desc: "选择可触发呼救的词与识别灵敏度" },
  offlsr_response_file: { name: "回应提示音", desc: "听到唤醒词后播放的提示音" },
  offlsr_response_audio: { name: "自定义提示音", desc: "请在电脑端上传自定义音频" },
  offlsr_response_volume: { name: "回应提示音音量" },
  offlsr_cooldown: { name: "两次唤醒最短间隔", desc: "避免同一句话重复触发呼救" },

  // 外设
  slave_config: { name: "蓝牙外设", desc: "绑定的蓝牙按钮、门磁等外设" },
  slave_id: { name: "蓝牙外设编号", desc: "绑定的蓝牙外设序列号" },
  slave_id_forwarding: { name: "外设事件转发", desc: "外设事件转发规则，仅保存在平台" },
  heiman_slave_ids: { name: "环境传感器", desc: "关联的烟感、水浸等传感器，仅保存在平台" },
  ble_name: { name: "蓝牙名称" },
  ble_mac: { name: "蓝牙地址" },
  ble_ver: { name: "蓝牙版本" },

  // 告警参数（AIO）
  QL_radar_para_TH: { name: "呼吸心率告警", desc: "呼吸、心率超出范围，或体征持续偏弱时告警" },
  QL_radar_para_sit: { name: "坐地检测", desc: "检测人员坐地并按时长触发告警" },
  QL_radar_para_fall: { name: "跌倒判定", desc: "倒地持续多久判定为跌倒" },

  // 告警参数（Ultra）
  QL_health_config: { name: "呼吸心率告警", desc: "呼吸、心率超出范围，或体征持续偏弱时告警" },
  QL_falldown_config: { name: "跌倒与坐地", desc: "跌倒、坐地、床上坐起的判定设置" },
  QL_reporting_mode: { name: "上报数据项", desc: "都不选时雷达不上报数据" },
  QL_radar_install: { name: "持续上报安装角度", desc: "关闭时仅在角度明显变化时上报" },
  QL_auto_boundary: { name: "自动测量房间边界", desc: "触发后约一分钟自动完成测量" },

  // 安装
  QL_radar_config: { name: "安装与监测范围", desc: "安装方式、高度与监测范围" },
  QL_radar_area: { name: "区域划分", desc: "床、门等监测区域位置" },

  // 睡眠条形雷达
  rs_range_min: { name: "最近监测距离", desc: "比该距离更近的目标不纳入监测" },
  rs_range_max: { name: "最远监测距离", desc: "比该距离更远的目标不纳入监测" },
  rs_area: { name: "监测范围", desc: "左右宽度与前后距离的监测边界" },
  rs_vital_th: { name: "体征异常灵敏度", desc: "越灵敏越早告警，也越容易误报" },
  rs_respiratory_th: { name: "呼吸异常灵敏度", desc: "越灵敏越早告警，也越容易误报" },
  rs_sleep_en: { name: "睡眠报告", desc: "开启后每天自动生成睡眠报告" },
  rs_sleep_slot: { name: "睡眠统计时段", desc: "每天统计睡眠数据的起止时间" },
  rs_sleep_time: { name: "报告生成时间", desc: "每天生成睡眠报告的时刻" },
  rs_report_nobody: { name: "没人时也上报", desc: "关闭后房间无人时不上报监测结果" },
  rs_report_freq: { name: "上报频率", desc: "监测结果的上报时间间隔" },

  // 网络与连接信息（只读）
  net_dhcp: { name: "自动获取 IP (DHCP)" },
  net_ip: { name: "IP 地址" },
  ip: { name: "IP 地址" },
  net_mask: { name: "子网掩码" },
  netmask: { name: "子网掩码" },
  net_gateway: { name: "网关" },
  gateway: { name: "网关" },
  net_dns: { name: "DNS" },
  dns: { name: "DNS" },
  wifi_dhcp: { name: "自动获取 IP (DHCP)" },
  net_rssi: { name: "信号强度" },
  iccid: { name: "SIM 卡号" },
  ccid: { name: "SIM 卡号" },
  imei: { name: "4G 模块编号" },
  wifi_ssid: { name: "Wi-Fi 名称" },
  wifi_pwd: { name: "Wi-Fi 密码" },
  mqtt_broke_address: { name: "服务器地址" },
  mqtt_broke_port: { name: "服务器端口" },
  mqtt_user_name: { name: "登录用户名" },
  mqtt_user_password: { name: "登录密码" },
  mqtt_keepalive: { name: "保活间隔" },
};

export const GROUP_TEXT: Record<string, string> = {
  基础配置: "开关、工作时段、音量等日常设置",
  基础设置: "开关、工作时段和设备信息",
  通话配置: "紧急呼叫与通话设置",
  音频配置: "提示音、舒适音和录音时段",
  语音识别: "喊出唤醒词即可触发呼救",
  雷达外设: "绑定的蓝牙按钮和传感器",
  蓝牙外设: "绑定的蓝牙按钮和传感器",
  参数设置: "呼吸心率、跌倒、坐地等告警判定",
  雷达属性: "告警判定与上报内容设置",
  安装设置: "安装方式、监测范围与区域参数",
  安装区域: "安装方式、监测范围与区域参数",
  网络配置: "设备当前网络信息（只读）",
  网络设置: "设备当前网络信息（只读）",
  MQTT: "设备连接的消息服务器信息（只读）",
};

const ULTRA_TYPES = new Set([13, 15]);
const SLIM_TYPE = 12;

export function nameOfParam(p: PropertyDef): string {
  return PROPERTY_TEXT[p.propertyName]?.name ?? p.title;
}

export function descOfParam(p: PropertyDef): string | undefined {
  return PROPERTY_TEXT[p.propertyName]?.desc;
}

export function isReadOnlyParam(p: PropertyDef): boolean {
  return p.accessMode === 2 || p.displayType === 1 || p.displayType === 8;
}

export function isReadableParam(p: PropertyDef): boolean {
  return !p.isPlatformOnly && p.accessMode !== 3;
}

export function isCommonParam(p: PropertyDef): boolean {
  if (isReadOnlyParam(p)) return false;
  if (COMMON_PARAM_KEYS.has(p.propertyName)) return true;
  return COMMON_FALLBACK_RE.test(p.propertyName) || COMMON_FALLBACK_RE.test(nameOfParam(p));
}

export function sameParamValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  } catch {
    return String(a) === String(b);
  }
}

export function toArray(v: unknown): unknown[] | undefined {
  let x = v;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x);
    } catch {
      return undefined;
    }
  }
  return Array.isArray(x) ? x : undefined;
}

export function toNum(x: unknown, def: number): number {
  const n = Number(x);
  return x === null || x === undefined || x === "" || !Number.isFinite(n) ? def : n;
}

export function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

export function formatDurationSec(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
  const h = Math.floor(m / 60);
  return `${h} 小时${m % 60 ? ` ${m % 60} 分` : ""}`;
}

/** 平台的显示条件表达式求值，支持 && / || 与常见比较运算 */
export function visibleBy(expr: string | undefined, ctx: Record<string, unknown>): boolean {
  if (!expr) return true;
  const term = (t: string) => {
    const m = t.trim().match(/^\(?\s*([\w.-]+)\s*(===|!==|==|!=|>=|<=|>|<)\s*(.+?)\s*\)?$/);
    if (!m) return true;
    const left = ctx[m[1]];
    let right: unknown = m[3];
    if (/^(["']).*\1$/.test(m[3])) right = m[3].slice(1, -1);
    else if (m[3] === "true" || m[3] === "false") right = m[3] === "true";
    else if (m[3] !== "" && !Number.isNaN(Number(m[3]))) right = Number(m[3]);
    switch (m[2]) {
      case "===":
      case "==":
        return String(left) === String(right);
      case "!==":
      case "!=":
        return String(left) !== String(right);
      case ">=":
        return Number(left) >= Number(right);
      case "<=":
        return Number(left) <= Number(right);
      case ">":
        return Number(left) > Number(right);
      default:
        return Number(left) < Number(right);
    }
  };
  return expr.split("||").some((or) => or.split("&&").every(term));
}

export interface PropertyCategory {
  code: string;
  label: string;
  desc?: string;
  items: PropertyDef[];
  allReadOnly: boolean;
}

export function categorizeProperties(
  schema: PropertySchema,
  ctx: Record<string, unknown>,
  _deviceType?: number,
): PropertyCategory[] {
  const knownGroupCodes = new Set(schema.groups.map((g) => g.stringCode));
  const filtered = schema.properties.filter((p) => {
    if (p.isBuiltIn) return false;
    if (LAYOUT_EXCLUDED_PROPS.has(p.propertyName)) return false;
    if (CALL_EXCLUDED_PROPS.has(p.propertyName)) return false;
    return visibleBy(p.fieldProps?.visibleExpression, ctx);
  });

  const bucketMap = new Map<string, PropertyDef[]>();
  for (const p of filtered) {
    const code =
      p.propertyGroupStringCode && knownGroupCodes.has(p.propertyGroupStringCode)
        ? p.propertyGroupStringCode
        : UNGROUPED_CODE;
    const list = bucketMap.get(code) ?? [];
    list.push(p);
    bucketMap.set(code, list);
  }

  const out: PropertyCategory[] = [];
  for (const g of schema.groups) {
    const list = bucketMap.get(g.stringCode);
    if (!list?.length) continue;
    list.sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
    out.push({
      code: g.stringCode,
      label: g.label,
      desc: GROUP_TEXT[g.label],
      items: list,
      allReadOnly: list.every(isReadOnlyParam),
    });
  }

  const ungrouped = bucketMap.get(UNGROUPED_CODE);
  if (ungrouped?.length) {
    ungrouped.sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
    out.push({
      code: UNGROUPED_CODE,
      label: "其他设置",
      desc: "未归类的设备参数",
      items: ungrouped,
      allReadOnly: ungrouped.every(isReadOnlyParam),
    });
  }

  return out;
}

// ---------- 时区选项 ----------

export const TZ_OPTIONS: [number, string][] = [
  [-720, "贝克岛、豪兰岛"],
  [-660, "美属萨摩亚、纽埃"],
  [-600, "美国夏威夷、法属波利尼西亚"],
  [-570, "法属波利尼西亚马克萨斯群岛"],
  [-540, "美国阿拉斯加"],
  [-480, "美国和加拿大西部"],
  [-420, "美国和加拿大山区"],
  [-360, "美国和加拿大中部、墨西哥"],
  [-300, "美国和加拿大东部、哥伦比亚、秘鲁"],
  [-240, "加拿大大西洋地区、委内瑞拉、玻利维亚"],
  [-210, "加拿大纽芬兰"],
  [-180, "巴西、阿根廷、乌拉圭、智利"],
  [-120, "巴西费尔南多迪诺罗尼亚群岛"],
  [-60, "葡萄牙亚速尔群岛、佛得角"],
  [0, "英国、葡萄牙、爱尔兰、冰岛"],
  [60, "法国、德国、意大利、西班牙、波兰"],
  [120, "芬兰、希腊、埃及、南非、以色列"],
  [180, "俄罗斯莫斯科、土耳其、沙特阿拉伯"],
  [210, "伊朗"],
  [240, "阿联酋、阿曼、格鲁吉亚"],
  [270, "阿富汗"],
  [300, "巴基斯坦、乌兹别克斯坦、哈萨克斯坦"],
  [330, "印度、斯里兰卡"],
  [345, "尼泊尔"],
  [360, "孟加拉国、不丹、吉尔吉斯斯坦"],
  [390, "缅甸"],
  [420, "泰国、越南、柬埔寨、印度尼西亚西部"],
  [480, "中国、新加坡、马来西亚、菲律宾"],
  [525, "澳大利亚尤克拉"],
  [540, "日本、韩国"],
  [570, "澳大利亚中部"],
  [600, "澳大利亚东部、关岛"],
  [630, "澳大利亚豪勋爵岛"],
  [660, "所罗门群岛、新喀里多尼亚"],
  [720, "新西兰、斐济"],
  [765, "新西兰查塔姆群岛"],
  [780, "萨摩亚、汤加"],
  [825, "新西兰查塔姆群岛夏令时"],
  [840, "基里巴斯莱恩群岛"],
];

export function formatUtcOffset(minutes: number): string {
  const sign = minutes >= 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  return `UTC${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

export function formatTzLabel(minutes: number): string {
  const desc = TZ_OPTIONS.find((t) => t[0] === minutes)?.[1];
  return desc ? `${formatUtcOffset(minutes)} · ${desc}` : formatUtcOffset(minutes);
}

// ---------- 时间段 / 睡眠时间编解码 ----------

export type TimeSlot = [[number, number], [number, number]];

export function readTimeRanges(v: unknown, flat: boolean): TimeSlot[] {
  const raw = toArray(v) ?? [];
  if (flat) {
    const nums = raw.map((x) => toNum(x, 0));
    const out: TimeSlot[] = [];
    for (let i = 0; i + 3 < nums.length; i += 4) {
      out.push([[nums[i], nums[i + 1]], [nums[i + 2], nums[i + 3]]]);
    }
    return out;
  }
  return raw
    .map((s) => String(s).match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => [[+m[1], +m[2]], [+m[3], +m[4]]] as TimeSlot);
}

export function writeTimeRanges(list: TimeSlot[], flat: boolean): (number | string)[] {
  if (flat) return list.flatMap(([a, b]) => [a[0], a[1], b[0], b[1]]);
  return list.map(([a, b]) => `${pad2(a[0])}:${pad2(a[1])}-${pad2(b[0])}:${pad2(b[1])}`);
}

export function formatTimeSlot([a, b]: TimeSlot): string {
  const overnight = b[0] * 60 + b[1] < a[0] * 60 + a[1];
  return `${pad2(a[0])}:${pad2(a[1])}～${pad2(b[0])}:${pad2(b[1])}${overnight ? "（次日）" : ""}`;
}

export function readSleepTime(v: unknown): [number, number] | null {
  const a = toArray(v);
  if (!a || a.length < 2) return null;
  return [toNum(a[0], 0), toNum(a[1], 0)];
}

export function writeSleepTime(hour: number, minute: number): [number, number, number] {
  return [Math.max(0, Math.min(23, Math.floor(hour))), Math.max(0, Math.min(59, Math.floor(minute))), 0];
}

export function readSleepSlot(v: unknown): TimeSlot | null {
  const a = (toArray(v) ?? []).map((x) => toNum(x, 0));
  if (a.length < 6) return null;
  return [[a[0], a[1]], [a[3], a[4]]];
}

export function writeSleepSlot(start: [number, number], end: [number, number]): [number, number, number, number, number, number] {
  return [start[0], start[1], 0, end[0], end[1], 0];
}

// ---------- 语音唤醒词编解码 ----------

export const PRESET_WAKE_WORDS: [string, number, number][] = [
  ["呼叫护工", 0.25, 0.35],
  ["呼叫护士", 0.25, 0.35],
  ["呼叫儿子", 0.25, 0.35],
  ["呼叫女儿", 0.25, 0.35],
  ["救命", 0.25, 0.4],
  ["别打我", 0.25, 0.35],
  ["救救我", 0.25, 0.35],
  ["有人抽烟", 0.25, 0.35],
  ["打死你", 0.25, 0.35],
  ["操你妈", 0.25, 0.35],
];

export interface WakeWordItem {
  word: string;
  sens: number;
  th: number;
  on: boolean;
}

export function unescapeWakeWord(w: string): string {
  const s = w.replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  return /^(u[0-9a-fA-F]{4})+$/.test(s)
    ? s.replace(/u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    : s;
}

export function readWakeWords(v: unknown): WakeWordItem[] {
  const raw = toArray(v);
  const got = new Map<string, [number, number]>();
  for (const r of raw ?? []) {
    const a = toArray(r);
    if (a && typeof a[0] === "string") {
      got.set(unescapeWakeWord(a[0]), [toNum(a[1], 0.25), toNum(a[2], 0.35)]);
    }
  }
  const list: WakeWordItem[] = PRESET_WAKE_WORDS.map(([word, s, t]) => {
    const g = got.get(word);
    return { word, sens: g ? g[0] : s, th: g ? g[1] : t, on: raw ? got.has(word) : true };
  });
  for (const [word, [s, t]] of got) {
    if (!PRESET_WAKE_WORDS.some((p) => p[0] === word)) {
      list.push({ word, sens: s, th: t, on: true });
    }
  }
  return list;
}

export function writeWakeWords(list: WakeWordItem[]): [string, number, number][] {
  return list.filter((w) => w.on).map((w) => [w.word, w.sens, w.th]);
}

export function validateWakeWords(list: WakeWordItem[]): string | undefined {
  return list.some((w) => w.on) ? undefined : "至少启用 1 个唤醒词";
}

// ---------- 外设列表解析（只读摘要展示） ----------

export interface LinkedDeviceItem {
  key: string;
  sn: string;
  name?: string;
  deviceType?: number;
}

export function readLinkedDevices(propName: string, v: unknown): LinkedDeviceItem[] {
  const arr = toArray(v) ?? [];
  if (propName === "slave_config") {
    return arr
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .filter((x) => Boolean(x.slave_ID))
      .map((x) => ({
        key: String(x.slave_ID),
        sn: String(x.slave_ID),
        deviceType: Number(x.slave_type) || undefined,
      }));
  }
  return arr
    .map((x): LinkedDeviceItem | undefined => {
      if (typeof x === "string") return x ? { key: x, sn: x, name: x } : undefined;
      if (!x || typeof x !== "object") return undefined;
      const o = x as Record<string, unknown>;
      const key = String(o.id ?? o.sn ?? "");
      if (!key) return undefined;
      return {
        key,
        sn: String(o.sn ?? o.imei ?? ""),
        name: o.deviceName ? String(o.deviceName) : undefined,
        deviceType: Number(o.deviceType) || undefined,
      };
    })
    .filter((x): x is LinkedDeviceItem => !!x);
}

// ---------- 复合参数编解码与校验 ----------

/** AIO 呼吸心率参数：兼容老固件 4 位与新固件 7 位 */
export function readParaTH(v: unknown): { vals: number[]; length: 4 | 7 } {
  const raw = toArray(v);
  const length: 4 | 7 = raw && raw.length === 4 ? 4 : 7;
  const defs = [24, 90, 8, 50, 0, 10, 5];
  const vals = defs.slice(0, length).map((def, i) => toNum(raw?.[i], def));
  return { vals, length };
}

export function writeParaTH(vals: number[], length: 4 | 7): number[] {
  return vals.slice(0, length);
}

export function validateBreathHeartOrder(vals: number[]): string | undefined {
  if (vals[2] > vals[0]) return "呼吸过低阈值不能大于呼吸过高阈值";
  if (vals[3] > vals[1]) return "心率过低阈值不能大于心率过高阈值";
  return undefined;
}

/** Ultra 呼吸心率参数：固定 6 位 */
export function readHealthConfig(v: unknown): number[] {
  const raw = toArray(v);
  const defs = [24, 90, 8, 50, 10, 5];
  return defs.map((def, i) => toNum(raw?.[i], def));
}

/** Ultra 跌倒与坐地参数：[fall10s, sitSwitch, postureSwitch, sitUpSwitch, sitTime10s] */
export function readFalldownConfig(v: unknown): number[] {
  const raw = toArray(v);
  const defs = [6, 0, 1, 0, 6];
  return defs.map((def, i) => toNum(raw?.[i], def));
}

export function fixFalldownConfig(vals: number[]): number[] {
  const next = [...vals];
  if (next[1] || next[3]) next[2] = 1;
  return next;
}

export function isFalldownPostureLocked(vals: number[]): boolean {
  return Boolean((vals[1] || vals[3]) && vals[2]);
}

export function validateFalldownConfig(vals: number[]): string | undefined {
  return (vals[1] || vals[3]) && !vals[2] ? "坐地告警或床上坐起打开时，姿态检测必须打开" : undefined;
}

/** AIO 坐地参数：原始为 [bitmask, sitTime10s]，bit0=坐地告警，bit1=姿态检测 */
export function readParaSit(v: unknown): [number, number, number] {
  const raw = toArray(v);
  const mask = toNum(raw?.[0], 0);
  const sit = mask & 1 ? 1 : 0;
  const posture = sit || mask & 2 ? 1 : 0;
  const time10s = toNum(raw?.[1], 10);
  return [sit, posture, time10s];
}

export function fixParaSit(vals: [number, number, number]): [number, number, number] {
  return vals[0] ? [1, 1, vals[2]] : vals;
}

export function writeParaSit(vals: [number, number, number]): [number, number] {
  const [sit, posture, time10s] = vals;
  return [sit ? 3 : posture ? 2 : 0, time10s];
}

/** 睡眠条形雷达监测范围：[X左cm, X右cm, Y近cm, Y远cm] */
export function readRsArea(v: unknown): [number, number, number, number] {
  const raw = toArray(v);
  const defs: [number, number, number, number] = [-50, 50, 50, 500];
  return [
    toNum(raw?.[0], defs[0]),
    toNum(raw?.[1], defs[1]),
    toNum(raw?.[2], defs[2]),
    toNum(raw?.[3], defs[3]),
  ];
}

export function validateRsArea(vals: [number, number, number, number]): string | undefined {
  if (vals[0] >= vals[1]) return "左边界需小于右边界";
  if (vals[2] >= vals[3]) return "近端距离需小于远端距离";
  return undefined;
}

/** 睡眠条形雷达上报间隔：[离线秒, 在线秒] */
export function readRsReportFreq(v: unknown): [number, number] {
  const raw = toArray(v);
  return [toNum(raw?.[0], 30), toNum(raw?.[1], 1)];
}

export type StructuredKind =
  | "para_th"
  | "health_config"
  | "falldown_config"
  | "para_sit"
  | "para_fall"
  | "rs_area"
  | "rs_report_freq"
  | "tz_offset"
  | "time_ranges"
  | "rs_sleep_time"
  | "rs_sleep_slot"
  | "wake_words"
  | "linked_devices"
  | "auto_boundary"
  | null;

export function detectStructuredKind(p: PropertyDef, deviceType?: number): StructuredKind {
  switch (p.propertyName) {
    case "QL_radar_para_TH":
      return "para_th";
    case "QL_radar_para_sit":
      return "para_sit";
    case "QL_radar_para_fall":
      return "para_fall";
    case "offlsr_keywords":
      return "wake_words";
    case "slave_config":
    case "heiman_slave_ids":
      return "linked_devices";
    case "tz_offset":
      return "tz_offset";
    case "QL_auto_boundary":
      return "auto_boundary";
  }
  if (deviceType !== undefined && ULTRA_TYPES.has(deviceType)) {
    if (p.propertyName === "QL_health_config") return "health_config";
    if (p.propertyName === "QL_falldown_config") return "falldown_config";
  }
  if (deviceType === SLIM_TYPE) {
    if (p.propertyName === "rs_area") return "rs_area";
    if (p.propertyName === "rs_report_freq") return "rs_report_freq";
    if (p.propertyName === "rs_sleep_time") return "rs_sleep_time";
    if (p.propertyName === "rs_sleep_slot") return "rs_sleep_slot";
  }
  if (p.displayType === 9) return "time_ranges";
  return null;
}

export function validateParamValue(p: PropertyDef, value: unknown, deviceType?: number): string | undefined {
  const kind = detectStructuredKind(p, deviceType);
  if (kind === "para_th") {
    return validateBreathHeartOrder(readParaTH(value).vals);
  }
  if (kind === "health_config") {
    return validateBreathHeartOrder(readHealthConfig(value));
  }
  if (kind === "falldown_config") {
    return validateFalldownConfig(readFalldownConfig(value));
  }
  if (kind === "rs_area") {
    return validateRsArea(readRsArea(value));
  }
  if (kind === "wake_words") {
    return validateWakeWords(readWakeWords(value));
  }
  if (kind === "para_fall") {
    const n = toNum(value, 0);
    if (n < 0 || n > 240) return "跌倒判定时长需在 0～2400 秒之间";
    return undefined;
  }
  if (kind === "para_sit" || kind === "rs_report_freq" || kind === "tz_offset" || kind === "time_ranges" || kind === "rs_sleep_time" || kind === "rs_sleep_slot" || kind === "linked_devices" || kind === "auto_boundary") {
    return undefined;
  }
  if (p.dataType >= 2 && p.dataType <= 6 && value !== undefined && value !== null && value !== "") {
    const n = Number(value);
    if (!Number.isFinite(n)) return "请输入有效数字";
    if (p.fieldProps?.min !== undefined && n < p.fieldProps.min) return `不能小于 ${p.fieldProps.min}`;
    if (p.fieldProps?.max !== undefined && n > p.fieldProps.max) return `不能大于 ${p.fieldProps.max}`;
  }
  return undefined;
}

export function formatParamValue(p: PropertyDef, value: unknown, deviceType?: number): string {
  if (SECRET_PROP_RE.test(p.propertyName) && value !== undefined && value !== null && value !== "") {
    return "••••••";
  }
  if (p.displayType === 8) {
    return value ? "已配置音频" : "未配置";
  }
  const kind = detectStructuredKind(p, deviceType);
  if (kind === "para_th") {
    const { vals, length } = readParaTH(value);
    const base = `呼吸 ${vals[2]}–${vals[0]} 次/分，心率 ${vals[3]}–${vals[1]} 次/分`;
    return length === 7 ? `${base}，持续测量${vals[4] ? "开" : "关"}` : base;
  }
  if (kind === "health_config") {
    const vals = readHealthConfig(value);
    return `呼吸 ${vals[2]}–${vals[0]} 次/分，心率 ${vals[3]}–${vals[1]} 次/分，弱体征 ${vals[4]} 分/灵敏度 ${vals[5]}`;
  }
  if (kind === "falldown_config") {
    const vals = readFalldownConfig(value);
    return `跌倒 ${formatDurationSec(vals[0] * 10)}，坐地${vals[1] ? `开(${formatDurationSec(vals[4] * 10)})` : "关"}，坐起${vals[3] ? "开" : "关"}`;
  }
  if (kind === "para_sit") {
    const [sit, posture, time10s] = readParaSit(value);
    return `坐地告警${sit ? `开(${formatDurationSec(time10s * 10)})` : "关"}，姿态检测${posture ? "开" : "关"}`;
  }
  if (kind === "para_fall") {
    const n = toNum(value, 0);
    return n === 0 ? "默认（60 秒）" : formatDurationSec(n * 10);
  }
  if (kind === "rs_area") {
    const [x1, x2, y1, y2] = readRsArea(value);
    return `左右 ${(x1 / 100).toFixed(1)}～${(x2 / 100).toFixed(1)} 米，远近 ${(y1 / 100).toFixed(1)}～${(y2 / 100).toFixed(1)} 米`;
  }
  if (kind === "rs_report_freq") {
    const [off, on] = readRsReportFreq(value);
    return `离线每 ${off} 秒，在线每 ${on} 秒`;
  }
  if (kind === "tz_offset") {
    return value === undefined || value === null || value === "" ? "—" : formatTzLabel(toNum(value, 0));
  }
  if (kind === "time_ranges") {
    const flat = p.fieldProps?.timeRangeFormat === "H,m";
    const list = readTimeRanges(value, flat);
    if (!list.length) return p.propertyName === "working_times" && !flat ? "全天" : "未设置";
    return list.map(formatTimeSlot).join("，");
  }
  if (kind === "rs_sleep_time") {
    const t = readSleepTime(value);
    return t ? `每天 ${pad2(t[0])}:${pad2(t[1])}` : "—";
  }
  if (kind === "rs_sleep_slot") {
    const s = readSleepSlot(value);
    return s ? formatTimeSlot(s) : "—";
  }
  if (kind === "wake_words") {
    const on = readWakeWords(value).filter((w) => w.on);
    return on.length ? `已启用 ${on.length} 个：${on.map((w) => w.word).join("、")}` : "未启用";
  }
  if (kind === "linked_devices") {
    const list = readLinkedDevices(p.propertyName, value);
    return list.length ? `${list.length} 个：${list.map((x) => x.name || x.sn).join("、")}` : "未绑定";
  }
  if (kind === "auto_boundary") {
    return Number(value) === 1 ? "待触发测量" : "未触发";
  }
  if (value === undefined || value === null || value === "") return "—";
  const fp = p.fieldProps ?? {};
  if (p.displayType === 7 && fp.multiple && Array.isArray(value)) {
    const labels = [...new Set(value)].map(
      (x) => fp.options?.find((o) => String(o.value) === String(x))?.label ?? String(x),
    );
    return labels.length ? labels.join("、") : "未选择";
  }
  if (p.displayType === 5 || p.dataType === 7) {
    const on = fp.openValue ?? (p.dataType === 7 ? true : 1);
    const off = fp.closeValue ?? (p.dataType === 7 ? false : 0);
    if (sameParamValue(value, on)) return "已开启";
    if (sameParamValue(value, off)) return "已关闭";
    return String(value);
  }
  if (p.displayType === 7 && fp.options?.length) {
    return fp.options.find((o) => String(o.value) === String(value))?.label ?? String(value);
  }
  if (typeof value === "object") {
    return Array.isArray(value) ? `共 ${value.length} 项配置` : "已配置";
  }
  return `${String(value)}${p.unit ? ` ${p.unit}` : ""}`;
}

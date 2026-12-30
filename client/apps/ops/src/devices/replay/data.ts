import {
  api,
  formatPlatformDate,
  formatPlatformDateTime,
  formatPlatformTime,
  parsePlatformTime,
  platformNow,
  session,
  utcToWallMs,
  wallMsToUtc,
  type PerfTimer,
} from "@radar/core";
import { getAllDeviceLogs, isSlim, type DeviceLog } from "../../api/device";
import { getRoomView } from "../../api/roomView";
import type { PlanElement } from "../../api/room";

/**
 * 姿态回放的数据层（移植自油猴脚本 room-posture-replay.user.js，算法保持一致）：
 * 任选时间段（可跨天，最多 7 天），合并轨迹点、姿态时间段和进出事件，按目标（设备 + userId）分组。
 */

/**
 * 相邻两点间隔在这个时长内视为同一段连续轨迹，回放时在两点之间按时间插值移动。
 * 平台轨迹回放按 2 秒断开；历史轨迹点约 1 秒一个，但常有几秒的缺口，按 2 秒断开时目标会在实心 / 半透明之间闪，缺口后一下跳过去。
 */
export const LINK_MS = 10_000;
/** 一段轨迹最后一个点之后，位置再保留这么久（淡出），超过且没有姿态就视为不在场 */
export const HOLD_MS = 3000;
export const STALE_MS = 10 * 60 * 1000; // 无轨迹但仍有姿态时，最多沿用 10 分钟内的最后位置
export const MAX_RANGE_DAYS = 7;
/** 平台告警在房间画面上的提示保持时长（ms） */
export const ALERT_SHOW_MS = 10_000;
/** 普通事件在事件列表里高亮为“当前正在发生”的窗口（ms） */
export const MARK_ACTIVE_MS = 5_000;

/**
 * 姿态配色：告警姿态用红 / 橙系，与客户端状态色一致。
 * 行走、坐、静止、在床是平常姿态；其他姿态都有对应的场景告警，开始时刻算一个事件（event）。注意"坐"（3）和"床上坐起"（9）是两个姿态。
 */
export const POSTURES: Record<number, { text: string; color: string; alarm?: boolean; event?: boolean }> = {
  1: { text: "行走", color: "#1F9D55" },
  2: { text: "疑似跌倒", color: "#E8590C", alarm: true, event: true },
  3: { text: "坐", color: "#D97706" },
  4: { text: "静止", color: "#9AA0B8" },
  5: { text: "跌倒确认", color: "#D93036", alarm: true, event: true },
  6: { text: "在床", color: "#3B4FD8" },
  7: { text: "疑似坐地", color: "#F08C00", alarm: true, event: true },
  8: { text: "确认坐地告警", color: "#B4232A", alarm: true, event: true },
  9: { text: "床上坐起", color: "#7048E8", event: true },
  10: { text: "疑似床上坐起告警", color: "#D6336C", alarm: true, event: true },
  11: { text: "确认床上坐起告警", color: "#A61E4D", alarm: true, event: true },
};

/** 雷达睡眠状态编码（与 liveData.ts、ql-respiratory-rate/pages 一致）：1 浅睡，2 深睡，3 清醒 */
export type SleepStatus = 1 | 2 | 3;

/** 在床时的睡眠状态细分配色：青色清醒 → 浅靛蓝浅睡 → 深靛蓝深睡，与行走(绿)/坐(橙)/坐起(紫)/告警(红)区分开，浅/深色主题下都清晰 */
export const SLEEP_STATES: Record<SleepStatus, { text: string; short: string; color: string }> = {
  3: { text: "在床·清醒", short: "清醒", color: "#0E95AC" },
  1: { text: "在床·浅睡", short: "浅睡", color: "#637EF7" },
  2: { text: "在床·深睡", short: "深睡", color: "#253494" },
};
export const SLEEP_ORDER: SleepStatus[] = [3, 1, 2];

export function stateDisplay(posture: number | null, sleep?: SleepStatus | null): { text: string; color: string; alarm?: boolean } | undefined {
  if (posture === 6 && sleep && SLEEP_STATES[sleep]) {
    return { text: SLEEP_STATES[sleep].text, color: SLEEP_STATES[sleep].color };
  }
  return posture != null ? POSTURES[posture] : undefined;
}

/**
 * 场景告警记录（事件分组）也算事件：离床告警不是姿态，只能从这里来；
 * 跌倒、坐地、坐起的姿态段有时缺失（2026-10-14 坐起测试有跌倒 / 坐地告警，同时段姿态时间线为空），也用告警补上。
 * 同一设备 1 分钟内已有同类姿态事件的告警不重复列出。
 */
const ALERT_COLOR = "#C2255C";
const ALERT_DEDUP_MS = 60_000;
const eventKind = (text: string) => ["跌倒", "坐地", "坐起"].find((k) => text.includes(k));

export const EVENTS: Record<number, { text: string; color: string }> = {
  1: { text: "进入房间", color: "#1F9D55" },
  2: { text: "离开房间", color: "#8A8FA8" },
  3: { text: "进入区域", color: "#3B4FD8" },
  4: { text: "离开区域", color: "#8C9BF5" },
  5: { text: "进入监护区", color: "#7048E8" },
  6: { text: "退出监护区", color: "#B197FC" },
};

export const TRACK_COLORS = ["#3B4FD8", "#1F9D55", "#D97706", "#7048E8", "#0C8599", "#D6336C", "#5C940D", "#556FF7"];

// ---------- 房间详情（平面图） ----------

export interface QingLan {
  container: { x: number; y: number; width?: number; height?: number };
  radar?: { x: number; y: number };
  bound?: { x: number; y: number; width: number; height: number };
  installType?: number;
  installDirection?: number;
  ranges?: { type: number; text?: string; x: number; y: number; width: number; height: number; fill?: string }[];
}

export interface RoomEl {
  type: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  opacity?: number;
  src?: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  cornerRadius?: number;
  text?: string;
  fontSize?: number;
  points?: number[];
  sn?: string;
  qingLanConfig?: QingLan;
  children?: RoomEl[];
}

export interface RoomDetail {
  roomId: string;
  roomName?: string;
  buildingName?: string;
  floorName?: string;
  background?: { width?: number; height?: number; fill?: string; stroke?: string; strokeWidth?: number; src?: string };
  elements?: RoomEl[];
  devices?: { sn: string; deviceName?: string; deviceType?: number; isOnline?: boolean }[];
  /** 房间布置里的元素（家具的 name 以这里为准），见 getRoomView */
  designElements?: PlanElement[];
}

export async function getRoomDetail(roomId: string) {
  return getRoomView<RoomDetail>(roomId);
}

// ---------- 工具 ----------

export const fmtDate = (ms: number) => formatPlatformDate(ms);
export const fmtTime = (ms: number) => formatPlatformTime(ms);
export const fmt = (ms: number) => formatPlatformDateTime(ms);
const parseTime = (s: string) => parsePlatformTime(s);
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** 第一个 key(item) >= v 的下标 */
export function lowerBound<T>(arr: T[], v: number, key?: (x: T) => number) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((key ? key(arr[mid]) : (arr[mid] as unknown as number)) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

async function runLimited<T>(tasks: (() => Promise<T>)[], limit: number, onProgress?: (done: number, total: number) => void) {
  const results: (T | Error)[] = new Array(tasks.length);
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < tasks.length) {
      const i = next++;
      try {
        results[i] = await tasks[i]();
      } catch (e) {
        results[i] = e instanceof Error ? e : new Error(String(e));
      }
      onProgress?.(++done, tasks.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

function splitRange(start: number, end: number, maxMs = 864e5) {
  const out: [number, number][] = [];
  for (let s = start; s < end; ) {
    let e = Math.min(end, s + maxMs);
    // 平台按墙钟字符串检查 24 小时上限：如果目标机构本身跨夏令时调快 1 小时，物理 24h 的墙钟跨度会变成 25h，这里按墙钟封顶
    if (utcToWallMs(e) - utcToWallMs(s) > maxMs) {
      const capped = wallMsToUtc(utcToWallMs(s) + maxMs);
      if (capped > s && capped < e) e = capped;
    }
    out.push([s, e]);
    s = e;
  }
  return out;
}

// ---------- 数据 ----------

/** 间隔在这个时长内的轨迹点算同一次上报 */
const BURST_MS = 300;

/**
 * 合并一次上报里的多个点（取平均位置和时间）。
 * Ultra 跌倒监测终端每 2 秒存两个相隔约 2 ms、位置差 10–30 cm 的点（2026-10-19 藕塘社区 11 房实测，几千对都是这样），
 * 不合并的话回放时每 2 秒瞬移一下再滑 2 秒，看着一顿一顿的；一体化终端约 1 秒一个点，不受影响
 */
function mergeBursts(pts: Track["points"]): Track["points"] {
  const out: Track["points"] = [];
  let group: Track["points"] = [];
  const flush = () => {
    if (!group.length) return;
    const n = group.length;
    out.push({
      t: Math.round(group.reduce((a, p) => a + p.t, 0) / n),
      x: group.reduce((a, p) => a + p.x, 0) / n,
      y: group.reduce((a, p) => a + p.y, 0) / n,
    });
    group = [];
  };
  for (const p of pts) {
    if (group.length && p.t - group[0].t > BURST_MS) flush();
    group.push(p);
  }
  flush();
  return out;
}

export interface PostureSeg {
  s: number;
  e: number;
  p: number;
  sleep?: SleepStatus;
}

export interface SleepSeg {
  s: number;
  e: number;
  status: SleepStatus;
}

export interface SleepLane {
  sn: string;
  label: string;
  segments: SleepSeg[];
}

export interface Track {
  key: string;
  sn: string;
  uid: number;
  points: { t: number; x: number; y: number }[];
  postures: PostureSeg[];
  /** 连续出现区间，用于时间轴底色 */
  runs: [number, number][];
  color: string;
  label: string;
}

export type MarkSource = "event" | "posture" | "alert";

export interface Mark {
  t: number;
  color: string;
  text: string;
  alarm: boolean;
  /** event = 进出房间/区域；posture = 姿态时间线；alert = 平台告警记录（不含目标编号，可能与瞬时姿态有延迟） */
  source: MarkSource;
  sn: string;
  /** source === "posture" 时对应的姿态编码，用于时间线按状态筛选 */
  posture?: number;
}

export interface ReplayData {
  tracks: Track[];
  /** 仅当某台设备的睡眠数据未被“在床”姿态覆盖（如 12 型无姿态雷达、或姿态缺失的入睡时段）时展示的独立睡眠泳道 */
  sleepLanes: SleepLane[];
  events: { t: number; sn: string; uid: number; type: number; range?: string }[];
  marks: Mark[];
  allTs: number[];
  converted: string[];
  warnings: string[];
}

/**
 * 一体化终端（6 型）上报的原始轨迹帧（Device.postevent 的 event_QL_rawdata，0x81 帧，有人时每个目标约 1 秒一帧）：
 * 第 4 字节目标数、第 5 字节目标编号、第 6 字节 0x58 = 没人、第 7 / 8 字节 x / y（有符号，分米，相对雷达）、第 19 字节姿态、第 20 字节人员事件、第 21 字节事件区域 ID（255 = 不在区域）。
 * 目标编号不等于历史轨迹点的 userId（平台自己跟踪编号：16:03～16:07 帧里只有 1 号目标，轨迹点一直是 userId 2），按位置对：帧 x × 10、−帧 y × 10（厘米）用 radarToRoom 换算后和轨迹点比。
 * 格式和实测见 docs/site-analysis.md"持续时间与久坐提醒"。
 */
export interface Frame {
  t: number;
  x: number;
  y: number;
  posture: number;
  event: number;
  area: number;
}
export interface DecodedLogBatch {
  frames: Frame[];
  /** 平台通信日志截断（2048 字符）或设备断网缓存批量补传覆盖的 deviceTime 区间 */
  backfillSpans: [number, number][];
}
const signed = (b: number) => (b << 24) >> 24;

function parseTrackParams(params: unknown, fallbackMs: number, out: Frame[]) {
  const tsSet = new Set<number>();
  let minTs = Infinity;
  let maxTs = -Infinity;
  for (const p of (Array.isArray(params) ? params : [params]) as { event_QL_rawdata?: unknown; Timestamp?: number }[]) {
    if (!p?.event_QL_rawdata || !Array.isArray(p.event_QL_rawdata)) continue;
    const t = p.Timestamp ? p.Timestamp * 1000 : fallbackMs;
    if (!Number.isFinite(t)) continue;
    let added = false;
    for (const f of p.event_QL_rawdata) {
      if (Array.isArray(f) && f.length >= 22 && f[3] === 0x81 && f[6] !== 0x58) {
        out.push({ t, x: signed(f[7]) * 10, y: -signed(f[8]) * 10, posture: f[19], event: f[20], area: f[21] });
        added = true;
      }
    }
    if (added) {
      tsSet.add(t);
      if (t < minTs) minTs = t;
      if (t > maxTs) maxTs = t;
    }
  }
  return { count: tsSet.size, minTs, maxTs };
}

export function decodeLogs(logs: DeviceLog[]): DecodedLogBatch {
  const out: Frame[] = [];
  const backfillSpans: [number, number][] = [];
  for (const l of logs) {
    const raw = l.rawData ?? "";
    const createdMs = parseTime(l.createdAt);
    let msg: { params?: unknown } | undefined;
    try {
      msg = JSON.parse(raw);
    } catch {
      if (!raw.includes("event_QL_rawdata")) continue;
      // 平台 device-log/pages 的 rawData 超过 2048 字符会被截断，尝试抢救截断点前的完整元素并记录补查区间
      let minTs = Infinity;
      for (const m of raw.matchAll(/"Timestamp"\s*:\s*(\d{10})\b/g)) {
        const ts = Number(m[1]) * 1000;
        if (Number.isFinite(ts) && ts < minTs) minTs = ts;
      }
      const cut = raw.lastIndexOf("},");
      if (cut > 0) {
        try {
          const partial = JSON.parse(raw.slice(0, cut + 1) + "]}") as { params?: unknown };
          const stats = parseTrackParams(partial.params, createdMs, out);
          if (stats.minTs < minTs) minTs = stats.minTs;
        } catch {
          // 截断位置不在对象边界时直接依赖 human-position/pages 补查
        }
      }
      if (Number.isFinite(createdMs)) {
        const s = Number.isFinite(minTs) ? Math.min(minTs, createdMs) - 2000 : createdMs - 30_000;
        backfillSpans.push([s, createdMs + 2000]);
      }
      continue;
    }
    const stats = parseTrackParams(msg?.params, createdMs, out);
    // 单条 Device.postevent 打包了多个不同秒的帧（断网缓存批量补传），记录补查区间以还原真实 deviceTime 轨迹点
    if (stats.count >= 2 && Number.isFinite(createdMs)) {
      backfillSpans.push([Math.min(stats.minTs, createdMs) - 2000, Math.max(stats.maxTs, createdMs) + 2000]);
    }
  }
  out.sort((a, b) => a.t - b.t);
  return { frames: out, backfillSpans };
}

/** 帧里同一目标同一姿态、间隔在这个时长内的算一段 */
const FRAME_GAP_MS = 3000;
/** 帧和轨迹点按时间配对的容差（轨迹接口以入库时间落点，通常滞后设备时间 1～2 秒） */
const FRAME_MATCH_MS = 1500;
const FRAME_MATCH_FWD_MS = 2500;
/** 平台姿态 / 事件时间线不可靠的时段：有 userId 从 2 起的轨迹 */
const FIRST_MISSED_UID = 2;

export interface RawHumanPosRow {
  deviceTime?: string;
  createdAt?: string;
  userId?: number | string;
  posture?: number | string;
  eventType?: number | string;
  rangeIndex?: number | string;
  rangeName?: string;
  x?: number | string;
  y?: number | string;
  z?: number | string;
}

type TrajPt = { x: number; y: number; timestamp: number; sn: string; userId: number };

type Res =
  | { kind: "traj"; data: TrajPt[] }
  | { kind: "posture"; sn: string; data: { segments?: { posture: number; userId: number; startAt: string; endAt: string }[] } }
  | { kind: "alarmPosture"; sn: string; byUid: Map<number, PostureSeg[]> }
  | { kind: "posBackfill"; sn: string; rows: RawHumanPosRow[] }
  | { kind: "event"; sn: string; data: { events?: { eventType: number; userId: number; occurredAt: string; rangeName?: string }[] } }
  | { kind: "alert"; data: { alertTypeName?: string; alertTypeColor?: string; sn?: string; createdAt: string }[] };

/**
 * 平台的姿态 / 事件时间线在多人时不可靠（2026-10-21 距离测试 …6711）：一条上报里有几个目标时只记第一个，坐着的人姿态、进区域事件全都没有；
 * 而且记在帧的目标编号下，和轨迹点的 userId 对不上。轨迹点倒是都有。所以出现 userId 2 起的轨迹的时段，姿态和进出事件全部改从设备原始帧解，
 * 每帧按时间 + 位置对到最近的轨迹点所在目标。这里拉这些时段的原始上报并解出帧。
 *
 * 6 型多人几乎全天都有，一台一天约 48 MB / 7.6 万条（每条上报都带帧，按 filter[rawData] 筛不掉任何一条），
 * 一次 getAll 把 100 多页同时发出去，6 个请求槽全被占住，这期间再查别的时间段要排队好几秒，而且没法取消（2026-10-27 藕塘 perf 日志）。
 * 所以按固定的 10 分钟格子拉：每格 3 页左右，同时只拉 2 格；有新查询（stale() 为真）就不再拉后面的格子；
 * 已经过去的格子解好的帧记在内存里，同一天再查（10 小时换 24 小时、重新打开）直接用
 */
const FRAME_WIN_MS = 10 * 60_000;
const frameCache = new Map<string, DecodedLogBatch>();
const posBackfillCache = new Map<string, RawHumanPosRow[]>();

/**
 * 设备原始心率呼吸记录（/api/device/ql-respiratory-rate/pages，约每 2 秒一条，字段含 sleepStatus）：
 * 1 浅睡，2 深睡，3 清醒，0 / 缺失 = 未定义。按 12 小时分片并行取，已结束的窗口缓存在内存里。
 */
const SLEEP_CHUNK_MS = 12 * 36e5;
const SLEEP_PAGE_SIZE = 5000;
const SLEEP_MAX_ROWS = 50_000;
/** 相邻有效睡眠读数间隔在此之内视为连续；翻身/体动偶尔缺几秒不断开，超过则断开 */
const SLEEP_GAP_MS = 30_000;
/** 连续段最后一条读数之后的尾延（原始记录约 2 秒一条） */
const SLEEP_TAIL_MS = 4_000;
/** 当某台设备存在这么多以上未被“在床”姿态覆盖的入睡时长（浅睡/深睡），或完全没有在床姿态时，显示独立睡眠泳道 */
const UNCOVERED_SLEEP_LANE_MS = 10 * 60_000;

export interface RawSleepRow {
  deviceTime?: string;
  createdAt?: string;
  heartRate?: number;
  respirationRate?: number;
  sleepStatus?: number | string | null;
}

type SleepMap = Map<string, SleepSeg[]>;

const sleepCache = new Map<string, SleepSeg[]>();
let cacheScope = "";
session.subscribe((s) => {
  const nextScope = s ? `${s.server}|${s.timeZone ?? ""}` : "";
  if (!s || (cacheScope && cacheScope !== nextScope)) {
    frameCache.clear();
    sleepCache.clear();
    posBackfillCache.clear();
  }
  cacheScope = nextScope;
});

function toSleepStatus(v: unknown): SleepStatus | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return n === 1 || n === 2 || n === 3 ? n : undefined;
}

/** 把原始心率呼吸记录整理成按时间排序、无重叠的睡眠状态段（1 浅睡 / 2 深睡 / 3 清醒） */
export function buildSleepSegs(rows: RawSleepRow[]): SleepSeg[] {
  const samples: { t: number; status: SleepStatus }[] = [];
  for (const row of rows) {
    const status = toSleepStatus(row.sleepStatus);
    if (!status) continue;
    // 带心率呼吸字段但两者均 <= 0 时说明未测到在床体征（空床噪声），跳过以免误报清醒
    const hasVitalFields = row.heartRate !== undefined || row.respirationRate !== undefined;
    const hr = typeof row.heartRate === "number" && row.heartRate > 0 ? row.heartRate : 0;
    const rr = typeof row.respirationRate === "number" && row.respirationRate > 0 ? row.respirationRate : 0;
    if (hasVitalFields && !hr && !rr) continue;
    const t = parseTime(row.deviceTime || row.createdAt || "");
    if (!Number.isFinite(t)) continue;
    samples.push({ t, status });
  }
  if (!samples.length) return [];
  samples.sort((a, b) => a.t - b.t);
  const segs: (SleepSeg & { lastT: number })[] = [];
  for (const x of samples) {
    const prev = segs[segs.length - 1];
    if (prev && x.t - prev.lastT <= SLEEP_GAP_MS) {
      if (prev.status === x.status) {
        prev.lastT = x.t;
        prev.e = Math.max(prev.e, x.t + SLEEP_TAIL_MS);
      } else if (x.t === prev.lastT) {
        // 同一毫秒重复样本，取最后一条
        if (prev.s === prev.lastT) prev.status = x.status;
        else {
          prev.e = Math.max(prev.s, x.t - 1);
          segs.push({ s: x.t, e: x.t + SLEEP_TAIL_MS, status: x.status, lastT: x.t });
        }
      } else {
        prev.e = Math.max(prev.s, x.t - 1);
        segs.push({ s: x.t, e: x.t + SLEEP_TAIL_MS, status: x.status, lastT: x.t });
      }
    } else {
      segs.push({ s: x.t, e: x.t + SLEEP_TAIL_MS, status: x.status, lastT: x.t });
    }
  }
  return segs.map(({ s, e, status }) => ({ s, e, status }));
}

/** 合并多个时间分片的睡眠段，消除分片边界缝隙或重叠 */
export function mergeSleepSegs(lists: SleepSeg[][]): SleepSeg[] {
  const flat = lists.flat().sort((a, b) => a.s - b.s || a.e - b.e);
  const out: SleepSeg[] = [];
  for (const seg of flat) {
    const prev = out[out.length - 1];
    if (!prev) {
      out.push({ ...seg });
    } else if (prev.status === seg.status && seg.s - prev.e <= SLEEP_GAP_MS) {
      prev.e = Math.max(prev.e, seg.e);
    } else {
      if (seg.s <= prev.e) prev.e = Math.max(prev.s, seg.s - 1);
      if (seg.e >= seg.s) out.push({ ...seg });
    }
  }
  return out;
}

async function loadSleep(sns: string[], start: number, end: number, stale: () => boolean): Promise<SleepMap> {
  const chunks = splitRange(start, end, SLEEP_CHUNK_MS);
  const bySn = new Map<string, SleepSeg[][]>();
  const jobs: (() => Promise<void>)[] = [];
  for (const sn of sns) {
    const list: SleepSeg[][] = [];
    bySn.set(sn, list);
    for (const [s, e] of chunks) {
      const key = `${sn}:${Math.floor(s / 1000)}:${Math.floor(e / 1000)}`;
      jobs.push(async () => {
        let segs = sleepCache.get(key);
        if (!segs) {
          if (stale()) return;
          try {
            const r = await api.getAll<RawSleepRow>("/api/device/ql-respiratory-rate/pages", {
              pageSize: SLEEP_PAGE_SIZE,
              max: SLEEP_MAX_ROWS,
              filter: { sn, deviceTime: `${fmt(s)},${fmt(Math.max(s, e - 1000))}` },
            });
            segs = buildSleepSegs(r.data ?? []);
          } catch {
            // 不支持体征或无权限的设备静默忽略，不影响轨迹与姿态回放
            return;
          }
          if (e < platformNow() - 60_000) {
            if (sleepCache.size > 200) sleepCache.clear();
            sleepCache.set(key, segs);
          }
        }
        if (segs.length) list.push(segs);
      });
    }
  }
  await runLimited(jobs, 2);
  const out: SleepMap = new Map();
  if (stale()) return out;
  for (const [sn, lists] of bySn) {
    const merged = mergeSleepSegs(lists);
    if (merged.length) out.set(sn, merged);
  }
  return out;
}

const hasAnySleep = (m?: SleepMap) => !!m && m.size > 0;

/**
 * 13 / 15 型（Ultra / slim）不发 Device.postevent 原始帧，无法走 loadFrames；
 * 而平台 posture-timeline / event-timeline 不传 userId 时只返回目标 1（见 docs/site-analysis.md），
 * 导致 13 / 15 型的目标 2、3… 姿态与事件全空。轨迹点带所有 userId，拿到轨迹后按实际出现的 userId（≠1）补查即可。
 */
const MAX_EXTRA_UIDS = 8;
async function loadSlimExtraTimelines(
  pts: { timestamp: number; sn: string; userId: number }[],
  slimSns: string[],
  chunks: [number, number][],
  stale: () => boolean,
): Promise<(Res | Error)[]> {
  if (!slimSns.length) return [];
  const slimSet = new Set(slimSns);
  const uidChunks = new Map<string, { sn: string; uid: number; chunkIdx: Set<number> }>();
  for (const p of pts) {
    if (p.userId === 1 || !slimSet.has(p.sn)) continue;
    const key = `${p.sn}:${p.userId}`;
    let rec = uidChunks.get(key);
    if (!rec) {
      rec = { sn: p.sn, uid: p.userId, chunkIdx: new Set() };
      uidChunks.set(key, rec);
    }
    for (let i = 0; i < chunks.length; i++) {
      if (p.timestamp >= chunks[i][0] - 5000 && p.timestamp <= chunks[i][1] + 5000) rec.chunkIdx.add(i);
    }
  }
  if (!uidChunks.size) return [];
  const perSn = new Map<string, number>();
  const get = async <T,>(path: string, params: Record<string, string>) => (await api.get<T>(path, { params })).data;
  const jobs: (() => Promise<Res>)[] = [];
  for (const { sn, uid, chunkIdx } of [...uidChunks.values()].sort((a, b) => a.uid - b.uid)) {
    const count = perSn.get(sn) ?? 0;
    if (count >= MAX_EXTRA_UIDS) continue;
    perSn.set(sn, count + 1);
    for (const i of chunkIdx) {
      const [s, e] = chunks[i];
      jobs.push(async () => {
        if (stale()) return { kind: "posture", sn, data: {} };
        const data = await get<Extract<Res, { kind: "posture" }>["data"]>("/api/device/human-position/posture-timeline", {
          sn,
          userId: String(uid),
          startAt: fmt(s),
          endAt: fmt(e),
        });
        return { kind: "posture", sn, data: data ?? {} };
      });
      jobs.push(async () => {
        if (stale()) return { kind: "event", sn, data: {} };
        const data = await get<Extract<Res, { kind: "event" }>["data"]>("/api/device/human-position/event-timeline", {
          sn,
          userId: String(uid),
          startAt: fmt(s),
          endAt: fmt(e),
        });
        return { kind: "event", sn, data: data ?? {} };
      });
    }
  }
  return runLimited(jobs, 4);
}

/**
 * 平台 posture-timeline 聚合接口会过滤掉极短/单条（1 秒）的告警姿态（2026-12-03 实测 3-304 …0F7D：
 * 设备数据 → 人体位置里有 5 条 1 秒的疑似坐地记录，但 posture-timeline 一条都没返回，导致回放画布只显示坐/行走，
 * 与平台告警记录对不上）。
 * 直接按告警姿态枚举从 /api/device/human-position/pages 补查（每类通常只有 0～几条），再精准切入对应目标的姿态段。
 */
const ALARM_POSTURE_CODES = Object.entries(POSTURES)
  .filter(([, def]) => def.alarm)
  .map(([k]) => Number(k));
const ALARM_POS_PAGE = 500;
const ALARM_POS_MAX_PAGES = 4;

export interface RawAlarmPosRow {
  deviceTime?: string;
  createdAt?: string;
  userId?: number | string;
  posture?: number | string;
}

/** 将 human-position/pages 返回的原始告警姿态样本按 (userId) 归并成无重叠姿态段 */
export function buildAlarmPostureSegs(rows: RawAlarmPosRow[]): Map<number, PostureSeg[]> {
  const byUid = new Map<number, { t: number; p: number }[]>();
  for (const row of rows) {
    const p = typeof row.posture === "number" ? row.posture : Number(row.posture);
    if (!POSTURES[p]?.alarm) continue;
    const t = parseTime(row.deviceTime || row.createdAt || "");
    if (!Number.isFinite(t)) continue;
    const uid = Number(row.userId) || 1;
    let list = byUid.get(uid);
    if (!list) byUid.set(uid, (list = []));
    list.push({ t, p });
  }
  const out = new Map<number, PostureSeg[]>();
  for (const [uid, list] of byUid) {
    list.sort((a, b) => a.t - b.t || a.p - b.p);
    const segs: (PostureSeg & { lastT: number })[] = [];
    for (const x of list) {
      const prev = segs[segs.length - 1];
      if (prev && prev.p === x.p && x.t - prev.lastT <= FRAME_GAP_MS) {
        prev.lastT = x.t;
        prev.e = Math.max(prev.e, x.t + 999);
      } else {
        if (prev && x.t <= prev.e) prev.e = Math.max(prev.s, x.t - 1);
        segs.push({ s: x.t, e: x.t + 999, p: x.p, lastT: x.t });
      }
    }
    out.set(
      uid,
      segs.map(({ s, e, p }) => ({ s, e, p })),
    );
  }
  return out;
}

/**
 * 将补查到的告警姿态段精准切入基础姿态时间线：
 * - 不覆盖基础时间线里已有的告警姿态（相同姿态自动合并）；
 * - 切开与之重叠的普通姿态段（坐 / 静止 / 行走等），保证输出严格有序且无重叠，二分查找不丢前后段。
 */
export function overlayAlarmPostures(base: PostureSeg[], extras: PostureSeg[]): PostureSeg[] {
  if (!extras.length) return base;
  const sortedBase = [...base].sort((a, b) => a.s - b.s);
  const baseAlarms = sortedBase.filter((s) => POSTURES[s.p]?.alarm);
  // 去掉已被基础告警段覆盖的子区间，避免不同告警姿态互相覆盖重叠
  const effectiveExtras: PostureSeg[] = [];
  for (const ex of extras) {
    let cursor = ex.s;
    for (const ba of baseAlarms) {
      if (ba.e < cursor) continue;
      if (ba.s > ex.e) break;
      if (ba.s > cursor) effectiveExtras.push({ s: cursor, e: ba.s - 1, p: ex.p });
      cursor = Math.max(cursor, ba.e + 1);
    }
    if (cursor <= ex.e) effectiveExtras.push({ s: cursor, e: ex.e, p: ex.p });
  }
  if (!effectiveExtras.length) return sortedBase;
  effectiveExtras.sort((a, b) => a.s - b.s);

  const combined: PostureSeg[] = [...baseAlarms];
  for (const seg of sortedBase) {
    if (POSTURES[seg.p]?.alarm) continue;
    let cursor = seg.s;
    let idx = Math.max(0, lowerBound(effectiveExtras, seg.s, (x) => x.e));
    for (; idx < effectiveExtras.length && effectiveExtras[idx].s <= seg.e; idx++) {
      const ex = effectiveExtras[idx];
      if (ex.s > cursor) combined.push({ ...seg, s: cursor, e: Math.min(seg.e, ex.s - 1) });
      cursor = Math.max(cursor, ex.e + 1);
    }
    if (cursor <= seg.e) combined.push({ ...seg, s: cursor, e: seg.e });
  }
  combined.push(...effectiveExtras);
  combined.sort((a, b) => a.s - b.s || a.e - b.e);
  const merged: PostureSeg[] = [];
  for (const seg of combined) {
    const prev = merged[merged.length - 1];
    if (prev && prev.p === seg.p && prev.sleep === seg.sleep && seg.s <= prev.e + 1) {
      prev.e = Math.max(prev.e, seg.e);
    } else {
      merged.push(seg);
    }
  }
  return merged;
}

async function loadAlarmPostures(sns: string[], start: number, end: number, stale: () => boolean): Promise<Extract<Res, { kind: "alarmPosture" }>[]> {
  if (!sns.length) return [];
  const rangeStr = `${fmt(start)},${fmt(end)}`;
  const rowsBySn = new Map<string, RawAlarmPosRow[]>();
  const jobs: (() => Promise<void>)[] = [];
  for (const sn of sns) {
    const bucket: RawAlarmPosRow[] = [];
    rowsBySn.set(sn, bucket);
    for (const code of ALARM_POSTURE_CODES) {
      jobs.push(async () => {
        if (stale()) return;
        try {
          const fetchPage = (current: number) =>
            api.get<RawAlarmPosRow[]>("/api/device/human-position/pages", {
              params: { current, pageSize: ALARM_POS_PAGE },
              filter: { sn, posture: code, deviceTime: rangeStr },
            });
          const first = await fetchPage(1);
          const rows = first.data ?? [];
          const matched = rows.filter((x) => Number(x.posture) === code);
          bucket.push(...matched);
          // 仅在后端确实按 posture 筛选生效且还有后续页时继续翻页，避免误拉全量位置表
          if (rows.length === matched.length && (first.total ?? 0) > ALARM_POS_PAGE) {
            const pages = Math.min(ALARM_POS_MAX_PAGES, Math.ceil((first.total ?? 0) / ALARM_POS_PAGE));
            for (let p = 2; p <= pages; p++) {
              if (stale()) return;
              const next = await fetchPage(p);
              for (const x of next.data ?? []) if (Number(x.posture) === code) bucket.push(x);
            }
          }
        } catch {
          // 无权或接口异常时静默降级，不影响其余回放数据
        }
      });
    }
  }
  await runLimited(jobs, 4);
  if (stale()) return [];
  const out: Extract<Res, { kind: "alarmPosture" }>[] = [];
  for (const [sn, rows] of rowsBySn) {
    if (!rows.length) continue;
    const byUid = buildAlarmPostureSegs(rows);
    if (byUid.size) out.push({ kind: "alarmPosture", sn, byUid });
  }
  return out;
}

/** 将有序时间戳按 gapMs 合并成连续覆盖区间 [s, e + tailMs] */
export function coveredSpans(timestamps: number[], gapMs = FRAME_GAP_MS, tailMs = 999): [number, number][] {
  if (!timestamps.length) return [];
  const sorted = [...timestamps].sort((a, b) => a - b);
  const out: [number, number][] = [];
  let s = sorted[0];
  let last = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const t = sorted[i];
    if (t - last <= gapMs) last = t;
    else {
      out.push([s, last + tailMs]);
      s = last = t;
    }
  }
  out.push([s, last + tailMs]);
  return out;
}

/** 仅替换 spans 覆盖范围内的姿态段（保留 spans 之外的原有姿态），保证输出严格有序且无重叠 */
export function splicePostures(base: PostureSeg[], replacement: PostureSeg[], spans: [number, number][]): PostureSeg[] {
  if (!spans.length) return base;
  const mergedSpans: [number, number][] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    const prev = mergedSpans[mergedSpans.length - 1];
    if (prev && a <= prev[1] + 1) prev[1] = Math.max(prev[1], b);
    else mergedSpans.push([a, b]);
  }
  const kept: PostureSeg[] = [];
  for (const seg of base) {
    let cursor = seg.s;
    for (const [a, b] of mergedSpans) {
      if (b < cursor) continue;
      if (a > seg.e) break;
      if (a > cursor) kept.push({ ...seg, s: cursor, e: Math.min(seg.e, a - 1) });
      cursor = Math.max(cursor, b + 1);
    }
    if (cursor <= seg.e) kept.push({ ...seg, s: cursor, e: seg.e });
  }
  const combined = [...kept, ...replacement].sort((a, b) => a.s - b.s || a.e - b.e);
  const out: PostureSeg[] = [];
  for (const seg of combined) {
    const prev = out[out.length - 1];
    if (prev && prev.p === seg.p && prev.sleep === seg.sleep && seg.s <= prev.e + 1) {
      prev.e = Math.max(prev.e, seg.e);
    } else if (prev && seg.s <= prev.e) {
      const nextS = prev.e + 1;
      if (nextS <= seg.e) out.push({ ...seg, s: nextS });
    } else {
      out.push({ ...seg });
    }
  }
  return out;
}

export interface BackfillWindow {
  sn: string;
  s: number;
  e: number;
  /** 优先级：0 断网批量补传 / 平台告警缺口，1 告警姿态缺口，2 普通姿态缺口 / 短空区间 */
  priority?: number;
}

const POS_BACKFILL_GAP_MS = 3500;
const POS_BACKFILL_BURST_WALK_GAP_MS = 2500;
const POS_BACKFILL_MAX_GAP_MS = 120_000;
const POS_BACKFILL_MAX_BURST_SPAN_MS = 5 * 60_000;
const POS_BACKFILL_SHORT_EMPTY_MS = 10 * 60_000;
const POS_BACKFILL_MERGE_MS = 5000;
const POS_BACKFILL_MAX_WINDOWS_PER_SN = 8;
const POS_BACKFILL_AUTO_WINDOWS_PER_SN = 4;
const POS_BACKFILL_MAX_TOTAL_MS_PER_SN = 10 * 60_000;
const POS_BACKFILL_PAGE_SIZE = 100;
const POS_BACKFILL_MAX_ROWS = 500;
const POS_BACKFILL_VIEWPORT_SPAN_MS = 5 * 60_000;
const POS_BACKFILL_VIEWPORT_BATCH_LIMIT = 3;

function mergeBackfillWindows(
  raw: BackfillWindow[],
  start: number,
  end: number,
  maxPerSn = POS_BACKFILL_MAX_WINDOWS_PER_SN,
  maxTotalMs = POS_BACKFILL_MAX_TOTAL_MS_PER_SN,
): BackfillWindow[] {
  const bySn = new Map<string, { s: number; e: number; priority: number }[]>();
  for (const w of raw) {
    const s = Math.max(start, Math.floor(w.s));
    const e = Math.min(end, Math.ceil(w.e));
    if (e <= s) continue;
    let list = bySn.get(w.sn);
    if (!list) bySn.set(w.sn, (list = []));
    list.push({ s, e, priority: w.priority ?? 2 });
  }
  const out: BackfillWindow[] = [];
  for (const [sn, list] of bySn) {
    list.sort((a, b) => a.s - b.s || a.e - b.e);
    const merged: { s: number; e: number; priority: number }[] = [];
    for (const item of list) {
      const prev = merged[merged.length - 1];
      if (prev && item.s <= prev.e + POS_BACKFILL_MERGE_MS) {
        prev.e = Math.max(prev.e, item.e);
        prev.priority = Math.min(prev.priority, item.priority);
      } else {
        merged.push({ ...item });
      }
    }
    // 优先保留高优先级且时间更近的告警/补传窗口（同优先级优先近期）
    const prioritized = [...merged].sort((a, b) => a.priority - b.priority || b.s - a.s);
    const picked: BackfillWindow[] = [];
    let totalMs = 0;
    for (const item of prioritized) {
      if (picked.length >= maxPerSn) break;
      const dur = item.e - item.s;
      if (totalMs + dur > maxTotalMs) continue;
      totalMs += dur;
      picked.push({ sn, s: item.s, e: item.e, priority: item.priority });
    }
    picked.sort((a, b) => a.s - b.s);
    out.push(...picked);
  }
  return out;
}

/**
 * 识别平台 trajectory-points 因按入库时间（createdAt）落点而出现断档或批量折叠的时段，
 * 以便按设备时间（deviceTime）从 /api/device/human-position/pages 精准补全。
 */
export function detectPosBackfillWindows(
  trajByChunk: TrajPt[][],
  sns: string[],
  start: number,
  end: number,
  typeOf: Record<string, number | undefined>,
  postureSegsBySn: Map<string, { s: number; e: number; alarm: boolean }[]>,
  alertsBySn: Map<string, number[]>,
  opts?: { maxPerSn?: number; maxTotalMs?: number },
): BackfillWindow[] {
  const candidates: BackfillWindow[] = [];
  const snSet = new Set(sns);

  // 先汇总每台设备合并后的轨迹时间轴（跨分片去重，用于计算缺口与回溯）
  const rawTsBySn = new Map<string, number[]>();
  for (const sn of sns) rawTsBySn.set(sn, []);
  for (const chunk of trajByChunk) {
    for (const p of chunk) {
      if (snSet.has(p.sn)) rawTsBySn.get(p.sn)!.push(p.timestamp);
    }
  }
  const mergedTsBySn = new Map<string, number[]>();
  for (const sn of sns) {
    const ts = rawTsBySn.get(sn)!.sort((a, b) => a - b);
    const collapsed: number[] = [];
    for (const t of ts) {
      if (!collapsed.length || t - collapsed[collapsed.length - 1] > BURST_MS) collapsed.push(t);
    }
    mergedTsBySn.set(sn, collapsed);
  }

  // 信号 1：单个轨迹分片响应内同一目标在 BURST_MS 内集中出现多条（断网缓存批量补传导致多秒折叠到同一入库时刻）
  for (const chunk of trajByChunk) {
    const byKey = new Map<string, { sn: string; ts: number[] }>();
    for (const p of chunk) {
      if (!snSet.has(p.sn)) continue;
      const key = `${p.sn}:${p.userId}`;
      let rec = byKey.get(key);
      if (!rec) byKey.set(key, (rec = { sn: p.sn, ts: [] }));
      rec.ts.push(p.timestamp);
    }
    for (const { sn, ts } of byKey.values()) {
      ts.sort((a, b) => a - b);
      const slim = isSlim(typeOf[sn]);
      const allSnTs = mergedTsBySn.get(sn) ?? [];
      let i = 0;
      while (i < ts.length) {
        let j = i + 1;
        while (j < ts.length && ts[j] - ts[i] <= BURST_MS) j++;
        const count = j - i;
        const t0 = ts[i];
        const t1 = ts[j - 1];
        if (count >= (slim ? 3 : 2)) {
          const idx = Math.max(0, lowerBound(allSnTs, t0 - BURST_MS) - 1);
          const prevGap = idx < allSnTs.length && allSnTs[idx] < t0 - BURST_MS ? t0 - allSnTs[idx] : Infinity;
          if (count >= 3 || prevGap > POS_BACKFILL_BURST_WALK_GAP_MS) {
            let gapStart = t0;
            let k = lowerBound(allSnTs, t0 - BURST_MS);
            let cur = t0;
            while (k > 0) {
              const prev = allSnTs[k - 1];
              if (cur - prev > POS_BACKFILL_BURST_WALK_GAP_MS && t0 - prev <= POS_BACKFILL_MAX_BURST_SPAN_MS) {
                gapStart = prev;
                cur = prev;
                k--;
              } else {
                break;
              }
            }
            const estStart = t0 - Math.min(POS_BACKFILL_MAX_BURST_SPAN_MS, count * 1500 + 3000);
            const winS = Math.max(t0 - POS_BACKFILL_MAX_BURST_SPAN_MS, Math.min(gapStart - 2000, estStart));
            candidates.push({ sn, s: winS, e: t1 + 2000, priority: 0 });
          }
        }
        i = j;
      }
    }
  }

  for (const sn of sns) {
    const allSnTs = mergedTsBySn.get(sn) ?? [];
    // 信号 2：平台告警落在轨迹缺口内或紧邻延迟孤立点前后存在大缺口
    for (const at of alertsBySn.get(sn) ?? []) {
      const idx = lowerBound(allSnTs, at);
      const prevT = idx > 0 ? allSnTs[idx - 1] : undefined;
      const nextT = idx < allSnTs.length ? allSnTs[idx] : undefined;
      const prevGap = prevT != null ? at - prevT : Infinity;
      const nextGap = nextT != null ? nextT - at : Infinity;
      let gapA = prevT ?? start;
      let gapB = nextT ?? end;
      // 若告警前刚巧落了一个单秒延迟点（如 12:33:53.961 对 12:33:54 告警），继续向前回溯到正常密集点
      if (prevT != null && idx >= 2 && prevT - allSnTs[idx - 2] > POS_BACKFILL_GAP_MS) {
        gapA = allSnTs[idx - 2];
      }
      if (nextT != null && idx + 1 < allSnTs.length && allSnTs[idx + 1] - nextT > POS_BACKFILL_GAP_MS) {
        gapB = allSnTs[idx + 1];
      }
      if ((prevGap > 2000 || nextGap > 2000) && gapB - gapA > POS_BACKFILL_GAP_MS) {
        candidates.push({
          sn,
          s: Math.max(gapA - 2000, at - 30_000),
          e: Math.min(gapB + 2000, at + 30_000),
          priority: 0,
        });
      }
    }

    // 信号 3：轨迹缺口内存在姿态或告警姿态（短中缺口 ≤ 2 分钟全补，告警姿态不受长缺口限制）
    const pSegs = postureSegsBySn.get(sn) ?? [];
    if (pSegs.length) {
      const gaps: [number, number][] = [];
      if (!allSnTs.length) {
        gaps.push([start, end]);
      } else {
        if (allSnTs[0] - start > POS_BACKFILL_GAP_MS) gaps.push([start, allSnTs[0]]);
        for (let i = 1; i < allSnTs.length; i++) {
          if (allSnTs[i] - allSnTs[i - 1] > POS_BACKFILL_GAP_MS) gaps.push([allSnTs[i - 1], allSnTs[i]]);
        }
        if (end - allSnTs[allSnTs.length - 1] > POS_BACKFILL_GAP_MS) gaps.push([allSnTs[allSnTs.length - 1], end]);
      }
      for (const [gapA, gapB] of gaps) {
        const gapDur = gapB - gapA;
        for (const seg of pSegs) {
          if (seg.e < gapA + 1500 || seg.s > gapB - 1500) continue;
          if (seg.alarm) {
            const s = Math.max(gapA - 2000, seg.s - 5000);
            const e = Math.min(gapB + 2000, Math.min(seg.e + 5000, s + POS_BACKFILL_MAX_GAP_MS));
            candidates.push({ sn, s, e, priority: 1 });
          } else if (gapDur <= POS_BACKFILL_MAX_GAP_MS) {
            candidates.push({ sn, s: gapA - 2000, e: gapB + 2000, priority: 2 });
            break;
          }
        }
      }
    }

    // 信号 4：短自定义区间（≤ 10 分钟）内轨迹点完全为空时，兜底查原始人体位置表（覆盖整段数据均在区间后补传的场景）
    if (!allSnTs.length && end - start <= POS_BACKFILL_SHORT_EMPTY_MS) {
      candidates.push({ sn, s: start, e: end, priority: 2 });
    }
  }

  return mergeBackfillWindows(candidates, start, end, opts?.maxPerSn, opts?.maxTotalMs);
}

const posBackfillKey = (w: Pick<BackfillWindow, "sn" | "s" | "e">) =>
  `${w.sn}:${Math.floor(w.s / 1000)}:${Math.floor(w.e / 1000)}`;

function takeCachedBackfill(windows: BackfillWindow[]): {
  cached: Extract<Res, { kind: "posBackfill" }>[];
  missing: BackfillWindow[];
} {
  const rowsBySn = new Map<string, RawHumanPosRow[]>();
  const missing: BackfillWindow[] = [];
  for (const w of windows) {
    const hit = posBackfillCache.get(posBackfillKey(w));
    if (hit) {
      if (hit.length) {
        let bucket = rowsBySn.get(w.sn);
        if (!bucket) rowsBySn.set(w.sn, (bucket = []));
        bucket.push(...hit);
      }
    } else {
      missing.push(w);
    }
  }
  const cached: Extract<Res, { kind: "posBackfill" }>[] = [];
  for (const [sn, rows] of rowsBySn) cached.push({ kind: "posBackfill", sn, rows });
  return { cached, missing };
}

async function loadHumanPositionBackfill(
  windows: BackfillWindow[],
  stale: () => boolean,
  reqPriority: "normal" | "low" = "low",
): Promise<Extract<Res, { kind: "posBackfill" }>[]> {
  if (!windows.length) return [];
  const rowsBySn = new Map<string, RawHumanPosRow[]>();
  const ordered = [...windows].sort((a, b) => (a.priority ?? 2) - (b.priority ?? 2) || b.s - a.s);
  const jobs = ordered.map((w) => async () => {
    const { sn, s, e } = w;
    const key = posBackfillKey(w);
    let rows = posBackfillCache.get(key);
    if (!rows) {
      if (stale()) return;
      try {
        const res = await api.getAll<RawHumanPosRow>("/api/device/human-position/pages", {
          pageSize: POS_BACKFILL_PAGE_SIZE,
          max: POS_BACKFILL_MAX_ROWS,
          priority: reqPriority,
          filter: { sn, deviceTime: `${fmt(s)},${fmt(e)}` },
        });
        rows = res.data ?? [];
      } catch {
        return;
      }
      if (e < platformNow() - 60_000) {
        if (posBackfillCache.size > 500) posBackfillCache.clear();
        posBackfillCache.set(key, rows);
      }
    }
    if (!rows.length) return;
    let bucket = rowsBySn.get(sn);
    if (!bucket) rowsBySn.set(sn, (bucket = []));
    bucket.push(...rows);
  });
  await runLimited(jobs, 2);
  if (stale()) return [];
  const out: Extract<Res, { kind: "posBackfill" }>[] = [];
  for (const [sn, rows] of rowsBySn) {
    if (rows.length) out.push({ kind: "posBackfill", sn, rows });
  }
  return out;
}

export type FrameSpanResult = { sn: string; frames: Frame[]; backfillSpans: [number, number][] } | Error;

async function loadFrames(pts: { timestamp: number; sn: string; userId: number }[], sns: string[], stale: () => boolean): Promise<FrameSpanResult[]> {
  const spans: { sn: string; a: number; b: number }[] = [];
  for (const sn of sns) {
    const ts = pts.filter((p) => p.sn === sn && p.userId >= FIRST_MISSED_UID).map((p) => p.timestamp).sort((a, b) => a - b);
    for (const t of ts) {
      const last = spans[spans.length - 1];
      if (last && last.sn === sn && t - last.b <= LINK_MS) last.b = t;
      else spans.push({ sn, a: t, b: t });
    }
  }
  const wins = new Map<string, { sn: string; s: number }>();
  for (const { sn, a, b } of spans)
    for (let s = Math.floor((a - 5000) / FRAME_WIN_MS) * FRAME_WIN_MS; s < b + 5000; s += FRAME_WIN_MS) wins.set(`${sn}:${s}`, { sn, s });
  const got = new Map<string, DecodedLogBatch | Error>();
  await runLimited(
    [...wins].map(([key, { sn, s }]) => async () => {
      let batch = frameCache.get(key);
      if (!batch) {
        if (stale()) return got.set(key, new Error("已取消"));
        try {
          const r = await getAllDeviceLogs({ sn, command: "Device.postevent", range: [fmt(s), fmt(s + FRAME_WIN_MS - 1000)], pageSize: 200, max: 3000 });
          batch = decodeLogs(r.list);
        } catch (e) {
          return got.set(key, e instanceof Error ? e : new Error(String(e)));
        }
        // 还没过完的格子以后还会有新数据，不记
        if (s + FRAME_WIN_MS < platformNow() - 60_000) {
          if (frameCache.size > 5000) frameCache.clear();
          frameCache.set(key, batch);
        }
      }
      got.set(key, batch);
    }),
    2,
  );
  if (stale()) return [];
  return spans.map(({ sn, a, b }) => {
    const frames: Frame[] = [];
    const backfillSpans: [number, number][] = [];
    for (let s = Math.floor((a - 5000) / FRAME_WIN_MS) * FRAME_WIN_MS; s < b + 5000; s += FRAME_WIN_MS) {
      const batch = got.get(`${sn}:${s}`);
      if (batch instanceof Error) return batch;
      for (const x of batch?.frames ?? []) if (x.t >= a - 5000 && x.t <= b + 5000) frames.push(x);
      for (const [bs, be] of batch?.backfillSpans ?? []) {
        if (be >= a - 5000 && bs <= b + 5000) backfillSpans.push([bs, be]);
      }
    }
    return { sn, frames, backfillSpans };
  });
}

function collectUncoveredFrameBackfillWindows(
  logs: FrameSpanResult[],
  covered: BackfillWindow[],
  start: number,
  end: number,
): BackfillWindow[] {
  const raw: BackfillWindow[] = [];
  for (const r of logs) {
    if (r instanceof Error) continue;
    for (const [s, e] of r.backfillSpans) {
      const cs = Math.max(start, s);
      const ce = Math.min(end, e);
      if (ce <= cs) continue;
      const alreadyCovered = covered.some((w) => w.sn === r.sn && w.s <= cs + 1000 && w.e >= ce - 1000);
      if (!alreadyCovered) raw.push({ sn: r.sn, s: cs, e: ce, priority: 0 });
    }
  }
  return mergeBackfillWindows(raw, start, end, Infinity, Infinity);
}

export interface ReplayPending {
  sleep?: boolean;
  frames?: boolean;
  backfill?: boolean;
}

export interface ReplayStage {
  data: ReplayData;
  pending: ReplayPending;
}

/**
 * 同一份查询正在加载时直接复用：打开回溯时自动查今天，开发模式下这个 effect 会跑两遍，
 * 两份一样的查询同时打平台，每个请求都慢一倍（2026-10-27 藕塘 perf 日志里每个请求都成对出现）
 */
export interface ReplayLoad {
  /** 平台时间线拼出来的首屏回放数据，先显示 */
  data: ReplayData;
  /** 仍在后台进行的补全任务（供界面提示） */
  pending: ReplayPending;
  /** 订阅后台分阶段补全及视口按需补查结果；返回取消订阅函数 */
  subscribe: (onStage: (stage: ReplayStage) => void) => () => void;
  /** 首轮后台补全（睡眠 / 多人帧 / 自动断档补查）完成后 resolve */
  done: Promise<void>;
  /** 按当前时间轴可见范围 [v0, v1] 按需补查尚未拉取的断档（含缩放后的可见缺口） */
  requestRange: (v0: number, v1: number) => void;
}

/** 正在加载的查询；stale 换成最后一个调用方的，多人帧要不要接着拉看它 */
const inflight = new Map<string, { p: Promise<ReplayLoad>; stale: { fn: () => boolean } }>();

export function loadReplayData(
  roomId: string,
  detail: RoomDetail,
  start: number,
  end: number,
  sns: string[],
  onProgress?: (done: number, total: number) => void,
  pt?: PerfTimer,
  /** 这次查询已经被新的查询取代（多人帧不再接着拉） */
  stale: () => boolean = () => false,
): Promise<ReplayLoad> {
  const key = JSON.stringify([roomId, Math.floor(start / 1000), Math.floor(end / 1000), sns]);
  const cur = inflight.get(key);
  if (cur) {
    cur.stale.fn = stale;
    return cur.p;
  }
  const entry = { stale: { fn: stale } } as { p: Promise<ReplayLoad>; stale: { fn: () => boolean } };
  entry.p = loadReplayDataOnce(roomId, detail, start, end, sns, onProgress, pt, () => entry.stale.fn()).finally(() => inflight.delete(key));
  inflight.set(key, entry);
  return entry.p;
}

async function loadReplayDataOnce(
  roomId: string,
  detail: RoomDetail,
  start: number,
  end: number,
  sns: string[],
  onProgress?: (done: number, total: number) => void,
  pt?: PerfTimer,
  stale: () => boolean = () => false,
): Promise<ReplayLoad> {
  const devices = (detail.devices ?? []).filter((d) => d.sn);
  // 姿态 / 事件接口单次不能超过 24 小时，按天拆开查
  const chunks = splitRange(start, end);
  const get = async <T,>(path: string, params: Record<string, string>) => (await api.get<T>(path, { params })).data;
  // 轨迹点按设备、每 6 小时拆开并发查：一次查整个房间一天，藕塘 5 台 24 小时是 32 MB / 43 万个点，
  // 平台处理 2.8 秒 + 下载 3 秒，比所有时间线都慢（2026-10-27 perf 日志）
  const trajChunks = splitRange(start, end, 6 * 36e5);
  const total = trajChunks.length * sns.length + chunks.length * sns.length * 2 + 1;
  let done = 0;
  const tick = <T,>(v: T) => (onProgress?.(++done, total), v);

  const tasks: (() => Promise<Res>)[] = [];
  for (const sn of sns) {
    for (const [s, e] of chunks) {
      tasks.push(() =>
        get<Extract<Res, { kind: "event" }>["data"]>("/api/device/human-position/event-timeline", { sn, startAt: fmt(s), endAt: fmt(e) }).then((data) => ({
          kind: "event",
          sn,
          data: data ?? {},
        })),
      );
      tasks.push(() =>
        get<Extract<Res, { kind: "posture" }>["data"]>("/api/device/human-position/posture-timeline", { sn, startAt: fmt(s), endAt: fmt(e) }).then((data) => ({
          kind: "posture",
          sn,
          data: data ?? {},
        })),
      );
    }
  }
  // 告警记录可以跨天查。平台不认 filter[sn]（试过 sn / deviceSn / sns 等都返回整个机构的），所以整段查一次，本地按设备筛
  tasks.push(() =>
    api
      .getAll<Extract<Res, { kind: "alert" }>["data"][number]>("/api/alert/pages", {
        pageSize: 200,
        max: 5000,
        filter: { alertTypeGroup: 2, createdAt: `${fmt(start)},${fmt(end)}` },
      })
      .then((res) => ({ kind: "alert", data: res.data ?? [] })),
  );
  // 时间线先发：请求槽（Rust GATE，6 个、先到先得）先给它们，轨迹分片排在后面。反过来的话时间线要在 20 个轨迹分片后面排 2 秒多队
  // （2026-10-27 藕塘 5 台 24 小时：时间线排队 2.3 秒，本身只要约 1 秒）
  const timelinesP = runLimited(tasks, tasks.length, () => tick(0));

  // 轨迹点先单独查：一回来就开始拉多人时段的原始帧，和上面的姿态 / 事件时间线同时进行。
  // 事件时间线是最慢的（2026-10-27 藕塘社区 10 小时一台 2.4～5.8 秒，都是平台处理时间），以前要等它查完才开始拉帧
  const trajChunksP = Promise.all(
    sns.flatMap((sn) =>
      trajChunks.map(([s, e]) => get<TrajPt[]>("/api/human-exists/trajectory-points", { roomId, startAt: fmt(s), endAt: fmt(e), deviceSns: sn }).then((d) => tick(d ?? []))),
    ),
  );
  const trajP = trajChunksP.then((rs) => rs.flat());
  // 原始帧只有 6 型这类上报 event_QL_rawdata 的设备能解；13 / 15 型（Ultra）走另一套报文，帧解不出来，
  // 以前照样下载（藕塘 10 小时一台 7～15 MB、3～6 秒）然后什么都没用上
  const typeOf = Object.fromEntries(devices.map((d) => [d.sn, d.deviceType]));
  const frameSns = sns.filter((sn) => !isSlim(typeOf[sn]));
  const slimSns = sns.filter((sn) => isSlim(typeOf[sn]));
  let framesDone = false;
  const framesP = trajP
    .then(
      (pts) => loadFrames(pts, frameSns, stale),
      () => [] as FrameSpanResult[],
    )
    .then((logs) => {
      framesDone = true;
      return logs;
    });
  // 13 / 15 型补查 userId ≥ 2 的姿态和事件时间线（平台默认只返回目标 1）
  const slimExtraP = trajP.then(
    (pts) => loadSlimExtraTimelines(pts, slimSns, chunks, stale),
    () => [] as (Res | Error)[],
  );
  // 从原始人体位置表补查短时告警姿态（posture-timeline 会丢弃单秒的疑似坐地 / 疑似跌倒等告警姿态）
  const alarmPosturesP = loadAlarmPostures(sns, start, end, stale).catch(() => [] as Extract<Res, { kind: "alarmPosture" }>[]);
  // 睡眠状态（清醒 / 浅睡 / 深睡）来自设备原始心率呼吸记录，与时间线并发拉取（并发度 2，不抢占时间线首波槽位）
  let sleepDone = false;
  let sleepMap: SleepMap | undefined;
  const sleepP = loadSleep(sns, start, end, stale).then((m) => {
    sleepDone = true;
    sleepMap = m;
    return m;
  });

  const [trajByChunk, baseResults, slimExtraResults, alarmPostureResults] = await Promise.all([trajChunksP, timelinesP, slimExtraP, alarmPosturesP]);
  const traj = trajByChunk.flat();
  const baseCombined = [...baseResults, ...slimExtraResults, ...alarmPostureResults];
  const postureSegsBySn = new Map<string, { s: number; e: number; alarm: boolean }[]>();
  const alertsBySn = new Map<string, number[]>();
  for (const r of baseCombined) {
    if (!r || r instanceof Error) continue;
    if (r.kind === "posture") {
      let list = postureSegsBySn.get(r.sn);
      if (!list) postureSegsBySn.set(r.sn, (list = []));
      for (const seg of r.data.segments ?? []) {
        const s = parseTime(seg.startAt);
        const e = parseTime(seg.endAt) + 999;
        if (Number.isFinite(s) && Number.isFinite(e)) list.push({ s, e, alarm: !!POSTURES[seg.posture]?.alarm });
      }
    } else if (r.kind === "alarmPosture") {
      let list = postureSegsBySn.get(r.sn);
      if (!list) postureSegsBySn.set(r.sn, (list = []));
      for (const segs of r.byUid.values()) {
        for (const seg of segs) list.push({ s: seg.s, e: seg.e, alarm: true });
      }
    } else if (r.kind === "alert") {
      for (const a of r.data) {
        if (!a.sn || !sns.includes(a.sn)) continue;
        const t = parseTime(a.createdAt);
        if (!Number.isFinite(t)) continue;
        let list = alertsBySn.get(a.sn);
        if (!list) alertsBySn.set(a.sn, (list = []));
        list.push(t);
      }
    }
  }
  // 保留全量候选补查窗口池供视口按需补查；首轮后台只自动拉取最高优先级且最近的少量窗口
  const allBackfillPool = detectPosBackfillWindows(trajByChunk, sns, start, end, typeOf, postureSegsBySn, alertsBySn, {
    maxPerSn: Infinity,
    maxTotalMs: Infinity,
  });
  const autoBackfillWindows = mergeBackfillWindows(allBackfillPool, start, end, POS_BACKFILL_AUTO_WINDOWS_PER_SN, POS_BACKFILL_MAX_TOTAL_MS_PER_SN);
  // 已命中的历史补查缓存直接用于首屏；未命中的窗口放到后台异步补全，不阻塞首屏渲染
  const { cached: cachedInitialBackfill } = takeCachedBackfill(allBackfillPool);
  const { missing: uncachedAutoBackfill } = takeCachedBackfill(autoBackfillWindows);
  const requestedSpans: BackfillWindow[] = [...allBackfillPool.filter((w) => posBackfillCache.has(posBackfillKey(w))), ...uncachedAutoBackfill];
  const isCoveredByRequested = (w: Pick<BackfillWindow, "sn" | "s" | "e">) =>
    requestedSpans.some((r) => r.sn === w.sn && r.s <= w.s + 1000 && r.e >= w.e - 1000);

  const results = [...baseCombined, ...cachedInitialBackfill];
  pt?.lap("fetch");
  pt?.info("requests", tasks.length + trajChunks.length * sns.length);
  const errors = results.filter((r): r is Error => r instanceof Error);
  results.push({ kind: "traj", data: traj });
  const input: BuildInput = { detail, sns, results, warnings: errors.map((e) => e.message) };
  let curSleep = sleepDone ? sleepMap : undefined;
  let curLogs: FrameSpanResult[] = [];
  const curBackfill: Extract<Res, { kind: "posBackfill" }>[] = [];
  let curData = build(input, curLogs, curSleep);
  pt?.lap("process");
  pt?.info("points", curData.allTs.length);
  pt?.info("tracks", curData.tracks.length);

  const hasMultiFrames = !framesDone && traj.some((p) => p.userId >= FIRST_MISSED_UID && frameSns.includes(p.sn));
  const pendingState: ReplayPending = {
    sleep: !sleepDone,
    frames: hasMultiFrames,
    backfill: uncachedAutoBackfill.length > 0,
  };
  const initialPending: ReplayPending = { ...pendingState };

  const listeners = new Set<(stage: ReplayStage) => void>();
  let latestStage: ReplayStage | null = null;
  let activeBackfillJobs = uncachedAutoBackfill.length > 0 ? 1 : 0;
  const syncBackfillPending = () => {
    pendingState.backfill = activeBackfillJobs > 0;
  };
  const emit = (rebuild: boolean) => {
    if (stale()) return;
    if (rebuild) {
      const mergedInput = curBackfill.length ? { ...input, results: [...input.results, ...curBackfill] } : input;
      curData = build(mergedInput, curLogs, curSleep);
    }
    latestStage = { data: curData, pending: { ...pendingState } };
    for (const fn of listeners) fn(latestStage);
  };

  let lastView: [number, number] | null = null;
  const runBackfillBatch = (windows: BackfillWindow[], reqPriority: "normal" | "low") => {
    if (!windows.length || stale()) return Promise.resolve();
    const { cached, missing } = takeCachedBackfill(windows);
    for (const w of windows) requestedSpans.push(w);
    if (cached.length) {
      curBackfill.push(...cached);
      emit(true);
    }
    if (!missing.length) return Promise.resolve();
    activeBackfillJobs++;
    syncBackfillPending();
    emit(false);
    return loadHumanPositionBackfill(missing, stale, reqPriority)
      .catch(() => [] as Extract<Res, { kind: "posBackfill" }>[])
      .then((rows) => {
        activeBackfillJobs = Math.max(0, activeBackfillJobs - 1);
        syncBackfillPending();
        if (stale()) return;
        const changed = rows.length > 0;
        if (changed) curBackfill.push(...rows);
        emit(changed);
      });
  };

  const requestRange = (v0: number, v1: number) => {
    lastView = [v0, v1];
    if (stale()) return;
    const pad = 5000;
    const fromPool = allBackfillPool.filter((w) => w.e >= v0 - pad && w.s <= v1 + pad && !isCoveredByRequested(w));
    const viewGaps: BackfillWindow[] = [];
    // 当用户缩放至 ≤ 5 分钟视图查看细节时，直接检查当前可见轨迹缺口并按需补查
    if (v1 - v0 <= POS_BACKFILL_VIEWPORT_SPAN_MS) {
      const lo = Math.max(start, v0 - pad);
      const hi = Math.min(end, v1 + pad);
      for (const sn of sns) {
        const ts: number[] = [];
        for (const tr of curData.tracks) {
          if (tr.sn !== sn) continue;
          for (const p of tr.points) if (p.t >= lo && p.t <= hi) ts.push(p.t);
        }
        ts.sort((a, b) => a - b);
        const collapsed: number[] = [];
        for (const t of ts) if (!collapsed.length || t - collapsed[collapsed.length - 1] > BURST_MS) collapsed.push(t);
        const gaps: [number, number][] = [];
        if (collapsed.length) {
          if (collapsed[0] - Math.max(start, v0) > POS_BACKFILL_GAP_MS) gaps.push([Math.max(start, v0), collapsed[0]]);
          for (let i = 1; i < collapsed.length; i++) {
            if (collapsed[i] - collapsed[i - 1] > POS_BACKFILL_GAP_MS) gaps.push([collapsed[i - 1], collapsed[i]]);
          }
          if (Math.min(end, v1) - collapsed[collapsed.length - 1] > POS_BACKFILL_GAP_MS) {
            gaps.push([collapsed[collapsed.length - 1], Math.min(end, v1)]);
          }
        } else if (v1 - v0 <= POS_BACKFILL_MAX_GAP_MS) {
          gaps.push([Math.max(start, v0), Math.min(end, v1)]);
        }
        for (const [ga, gb] of gaps) {
          if (gb - ga > POS_BACKFILL_MAX_GAP_MS) continue;
          const cand: BackfillWindow = { sn, s: Math.max(start, ga - 2000), e: Math.min(end, gb + 2000), priority: 0 };
          if (!isCoveredByRequested(cand)) viewGaps.push(cand);
        }
      }
    }
    const merged = mergeBackfillWindows([...fromPool, ...viewGaps], start, end, Infinity, Infinity).filter((w) => !isCoveredByRequested(w));
    if (!merged.length) return;
    const center = (v0 + v1) / 2;
    merged.sort((a, b) => (a.priority ?? 2) - (b.priority ?? 2) || Math.abs((a.s + a.e) / 2 - center) - Math.abs((b.s + b.e) / 2 - center));
    void runBackfillBatch(merged.slice(0, POS_BACKFILL_VIEWPORT_BATCH_LIMIT), "normal");
  };

  // 三个后台通道独立推进、先到先刷：睡眠状态、多人原始帧（并把截断报文补查区间加入候选池）、首批断档补查
  const bgJobs: Promise<void>[] = [];
  if (!sleepDone) {
    bgJobs.push(
      sleepP.then((m) => {
        pendingState.sleep = false;
        const changed = hasAnySleep(m);
        if (changed) curSleep = m;
        emit(changed);
      }),
    );
  }
  if (uncachedAutoBackfill.length) {
    bgJobs.push(
      loadHumanPositionBackfill(uncachedAutoBackfill, stale, "low")
        .catch(() => [] as Extract<Res, { kind: "posBackfill" }>[])
        .then((rows) => {
          activeBackfillJobs = Math.max(0, activeBackfillJobs - 1);
          syncBackfillPending();
          if (stale()) return;
          const changed = rows.length > 0;
          if (changed) curBackfill.push(...rows);
          emit(changed);
        }),
    );
  }
  if (hasMultiFrames || framesDone) {
    bgJobs.push(
      framesP.then(async (logs) => {
        pendingState.frames = false;
        if (stale()) return;
        const extraWins = collectUncoveredFrameBackfillWindows(logs, requestedSpans, start, end);
        for (const w of extraWins) allBackfillPool.push(w);
        const { cached: cachedExtra } = takeCachedBackfill(extraWins);
        if (cachedExtra.length) curBackfill.push(...cachedExtra);
        if (logs.length) curLogs = logs;
        emit(logs.length > 0 || cachedExtra.length > 0);
        if (lastView) {
          requestRange(lastView[0], lastView[1]);
        } else if (extraWins.length) {
          const autoExtra = mergeBackfillWindows(extraWins, start, end, 2, POS_BACKFILL_MAX_TOTAL_MS_PER_SN).filter((w) => !isCoveredByRequested(w));
          await runBackfillBatch(autoExtra, "low");
        }
      }),
    );
  }

  const doneP = Promise.all(bgJobs).then(() => {
    if (stale()) return;
    if (pendingState.sleep || pendingState.frames || (!activeBackfillJobs && pendingState.backfill)) {
      pendingState.sleep = false;
      pendingState.frames = false;
      syncBackfillPending();
      emit(false);
    }
  });

  const subscribe = (onStage: (stage: ReplayStage) => void) => {
    if (latestStage) onStage(latestStage);
    listeners.add(onStage);
    return () => {
      listeners.delete(onStage);
    };
  };

  return { data: curData, pending: initialPending, subscribe, done: doneP, requestRange };
}

export interface BuildInput {
  detail: RoomDetail;
  sns: string[];
  results: (Res | Error)[];
  warnings: string[];
}

interface ParsedBackfillRow {
  t: number;
  createdMs: number;
  uid: number;
  rx?: number;
  ry?: number;
  posture?: number;
  event?: number;
  range?: string;
}

/** 把拉回来的数据整理成回放数据；logs 是多人时段的原始上报（还没到时传空数组）。不改 input，可以重复调用 */
export function build(
  { detail, sns, results, warnings }: BuildInput,
  logs: FrameSpanResult[],
  sleepBySn?: SleepMap,
): ReplayData {
  const nameOf = Object.fromEntries((detail.devices ?? []).filter((d) => d.sn).map((d) => [d.sn, d.deviceName || d.sn]));
  const errors: Error[] = [];

  const trackMap = new Map<string, Omit<Track, "runs" | "color" | "label">>();
  const getTrack = (sn: string, uid: number) => {
    const key = `${sn}:${uid}`;
    let tr = trackMap.get(key);
    if (!tr) trackMap.set(key, (tr = { key, sn, uid, points: [], postures: [] }));
    return tr;
  };
  const seen = new Set<string>();
  const seenPosture = new Set<string>();
  const seenEvent = new Set<string>();
  const alarmExtras = new Map<string, PostureSeg[]>();
  const backfillBySn = new Map<string, RawHumanPosRow[]>();
  const events: ReplayData["events"] = [];
  const alerts: { t: number; sn: string; name: string; color?: string }[] = [];
  for (const r of results) {
    if (!r || r instanceof Error) continue;
    if (r.kind === "traj") {
      for (const p of r.data) {
        if (!sns.includes(p.sn)) continue;
        const k = `${p.sn}:${p.userId}:${p.timestamp}`;
        if (seen.has(k)) continue;
        seen.add(k);
        getTrack(p.sn, p.userId).points.push({ t: p.timestamp, x: p.x, y: p.y });
      }
    } else if (r.kind === "posture") {
      for (const seg of r.data.segments ?? []) {
        const s = parseTime(seg.startAt);
        const e = parseTime(seg.endAt) + 999;
        const pk = `${r.sn}:${seg.userId}:${s}:${e}:${seg.posture}`;
        if (seenPosture.has(pk)) continue;
        seenPosture.add(pk);
        getTrack(r.sn, seg.userId).postures.push({ s, e, p: seg.posture });
      }
    } else if (r.kind === "alarmPosture") {
      for (const [uid, segs] of r.byUid) {
        const tr = getTrack(r.sn, uid);
        const list = alarmExtras.get(tr.key) ?? [];
        list.push(...segs);
        alarmExtras.set(tr.key, list);
      }
    } else if (r.kind === "posBackfill") {
      if (!sns.includes(r.sn)) continue;
      let list = backfillBySn.get(r.sn);
      if (!list) backfillBySn.set(r.sn, (list = []));
      list.push(...r.rows);
    } else if (r.kind === "alert") {
      for (const a of r.data) {
        if (a.sn && sns.includes(a.sn)) alerts.push({ t: parseTime(a.createdAt), sn: a.sn, name: a.alertTypeName || "告警", color: a.alertTypeColor });
      }
    } else {
      for (const ev of r.data.events ?? []) {
        const t = parseTime(ev.occurredAt);
        const ek = `${r.sn}:${ev.userId}:${t}:${ev.eventType}:${ev.rangeName ?? ""}`;
        if (seenEvent.has(ek)) continue;
        seenEvent.add(ek);
        events.push({ t, sn: r.sn, uid: ev.userId, type: ev.eventType, range: ev.rangeName });
      }
    }
  }
  for (const [key, segs] of alarmExtras) {
    const tr = trackMap.get(key);
    if (tr) tr.postures = overlayAlarmPostures(tr.postures, segs);
  }

  const qcBySn: Record<string, QingLan> = {};
  for (const el of detail.elements ?? []) if (el.sn && el.qingLanConfig?.container) qcBySn[el.sn] = el.qingLanConfig;

  // 坐标系：多数设备的历史点已是房间坐标；有的是相对雷达的坐标，需要按安装配置换算。
  // 每台设备分别试两种解释，落在这台雷达探测范围（布置里的 container，房间坐标）内的点多的那种即为正确的坐标系。
  // 不能按整个房间算：户型图是整套公寓时，换算后以雷达为轴翻过去的点也还在房间里，会选错
  // （2026-10-27 SWASTIK ENTERPRISES 的 Bathroom：直接画 1335 个点里 1332 个在房间内、3 个略出左墙，换算后翻到雷达下方的卧室里却 1335 个都在，结果方向反了）。
  // 布置里没有探测范围尺寸时退回按房间算。
  // 顶装朝左 / 朝右时平台的点少交换了 x、y（见 swapAxes），错的点也都在探测范围内，所以这种设备改按监测边界比，分不出来时按交换算
  const bg = detail.background ?? {};
  const converted: string[] = [];
  for (const sn of sns) {
    const qc = qcBySn[sn];
    const pts = [...trackMap.values()].filter((tr) => tr.sn === sn).flatMap((tr) => tr.points);
    if (!qc || !pts.length) continue;
    const c = qc.container;
    const sideways = qc.installType === 0 && (qc.installDirection === 2 || qc.installDirection === 4);
    const bd = sideways ? qc.bound : undefined;
    const area = bd
      ? { x0: bd.x, y0: bd.y, x1: bd.x + bd.width, y1: bd.y + bd.height }
      : c.width && c.height
        ? { x0: c.x, y0: c.y, x1: c.x + c.width, y1: c.y + c.height }
        : { x0: 0, y0: 0, x1: bg.width ?? 0, y1: bg.height ?? 0 };
    const inRoom = (x: number, y: number) => x >= area.x0 - 30 && y >= area.y0 - 30 && x <= area.x1 + 30 && y <= area.y1 + 30;
    let rawIn = 0;
    let xfIn = 0;
    let swapIn = 0;
    for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 2000))) {
      if (inRoom(pts[i].x, pts[i].y)) rawIn++;
      const [X, Y] = radarToRoom(qc, pts[i].x, pts[i].y);
      if (inRoom(X, Y)) xfIn++;
      if (sideways && inRoom(...swapAxes(qc, pts[i].x, pts[i].y))) swapIn++;
    }
    if (sideways && swapIn >= rawIn && swapIn >= xfIn) {
      for (const p of pts) [p.x, p.y] = swapAxes(qc, p.x, p.y);
      converted.push(nameOf[sn] || sn);
    } else if (xfIn > rawIn) {
      for (const p of pts) [p.x, p.y] = radarToRoom(qc, p.x, p.y);
      converted.push(nameOf[sn] || sn);
    }
  }

  // 解析原始人体位置补全数据（deviceTime 基准），先把真实轨迹点补进 trackMap，再供后续多人帧配对
  const parsedBackfillBySn = new Map<string, Map<number, ParsedBackfillRow[]>>();
  for (const [sn, rawRows] of backfillBySn) {
    const qc = qcBySn[sn];
    const ranges = qc?.ranges;
    const rawByUid = new Map<number, ParsedBackfillRow[]>();
    const createdSecCount = new Map<string, number>();
    let minDevT = Infinity;
    let maxDevT = -Infinity;
    for (const row of rawRows) {
      if (!row.deviceTime) continue;
      const t = parseTime(row.deviceTime);
      if (!Number.isFinite(t)) continue;
      const createdMs = row.createdAt ? parseTime(row.createdAt) : NaN;
      const uid = Number(row.userId) || 1;
      const rawX = row.x !== undefined && row.x !== null && row.x !== "" ? Number(row.x) : NaN;
      const rawY = row.y !== undefined && row.y !== null && row.y !== "" ? Number(row.y) : NaN;
      let rx: number | undefined;
      let ry: number | undefined;
      if (qc && Number.isFinite(rawX) && Number.isFinite(rawY)) {
        [rx, ry] = radarToRoom(qc, rawX, -rawY);
      }
      const pCode = row.posture !== undefined && row.posture !== null && row.posture !== "" ? Number(row.posture) : NaN;
      const eCode = row.eventType !== undefined && row.eventType !== null && row.eventType !== "" ? Number(row.eventType) : NaN;
      const rIdx = row.rangeIndex !== undefined && row.rangeIndex !== null && row.rangeIndex !== "" ? Number(row.rangeIndex) : NaN;
      const range =
        row.rangeName ||
        (Number.isFinite(rIdx) && rIdx !== 255 ? (ranges?.[rIdx]?.text ?? `区域 ${rIdx}`) : undefined);
      let list = rawByUid.get(uid);
      if (!list) rawByUid.set(uid, (list = []));
      list.push({
        t,
        createdMs,
        uid,
        rx,
        ry,
        posture: POSTURES[pCode] ? pCode : undefined,
        event: EVENTS[eCode] ? eCode : undefined,
        range,
      });
      if (t < minDevT) minDevT = t;
      if (t > maxDevT) maxDevT = t;
      if (Number.isFinite(createdMs)) {
        const ck = `${uid}:${Math.floor(createdMs / 1000)}`;
        createdSecCount.set(ck, (createdSecCount.get(ck) ?? 0) + 1);
      }
    }
    if (!rawByUid.size) continue;

    // 确认补全行的 userId 与现有轨迹的映射关系（优先直连同号；仅在同号附近无轨迹点且邻近轨道贴合时按位置映射）
    const existingOfSn = [...trackMap.values()].filter((tr) => tr.sn === sn && tr.points.length > 0);
    const uidMap = new Map<number, number>();
    const claimed = new Set<number>();
    const sortedUids = [...rawByUid.keys()].sort((a, b) => a - b);
    for (const uid of sortedUids) {
      const same = trackMap.get(`${sn}:${uid}`);
      if (!existingOfSn.length || (same && same.points.some((p) => p.t >= minDevT - 15_000 && p.t <= maxDevT + 15_000))) {
        uidMap.set(uid, uid);
        claimed.add(uid);
      }
    }
    for (const uid of sortedUids) {
      if (uidMap.has(uid)) continue;
      const rows = rawByUid.get(uid)!.filter((r) => r.rx !== undefined && r.ry !== undefined).sort((a, b) => a.t - b.t);
      let best: { uid: number; d: number } | undefined;
      if (rows.length) {
        const anchors = rows.length > 1 ? [rows[0], rows[rows.length - 1]] : [rows[0]];
        for (const tr of existingOfSn) {
          if (claimed.has(tr.uid)) continue;
          let minD = Infinity;
          for (const anc of anchors) {
            for (const p of tr.points) {
              if (Math.abs(p.t - anc.t) <= 15_000) {
                const d = Math.hypot(p.x - anc.rx!, p.y - anc.ry!);
                if (d < minD) minD = d;
              }
            }
          }
          if (minD <= 100 && (!best || minD < best.d)) best = { uid: tr.uid, d: minD };
        }
      }
      const mapped = best ? best.uid : uid;
      uidMap.set(uid, mapped);
      claimed.add(mapped);
    }

    const mappedByUid = new Map<number, ParsedBackfillRow[]>();
    for (const [origUid, rows] of rawByUid) {
      const targetUid = uidMap.get(origUid) ?? origUid;
      let bucket = mappedByUid.get(targetUid);
      if (!bucket) mappedByUid.set(targetUid, (bucket = []));
      bucket.push(...rows);

      // 识别因断网延迟或批量补传而被挤到错误入库时刻的旧轨迹点（以非批量行的中位延迟为基准，避免设备时钟固定偏移误判）
      const singleDelays = rows
        .filter((r) => Number.isFinite(r.createdMs) && (createdSecCount.get(`${origUid}:${Math.floor(r.createdMs / 1000)}`) ?? 0) === 1)
        .map((r) => r.createdMs - r.t)
        .sort((a, b) => a - b);
      const baseDelay = singleDelays.length ? Math.max(0, singleDelays[singleDelays.length >> 1]) : 1000;
      const staleCreatedSecs = new Set<number>();
      for (const r of rows) {
        if (!Number.isFinite(r.createdMs)) continue;
        const cSec = Math.floor(r.createdMs / 1000);
        if (r.createdMs - r.t >= baseDelay + 2000 || (createdSecCount.get(`${origUid}:${cSec}`) ?? 0) >= 2) {
          staleCreatedSecs.add(cSec);
        }
      }

      const withCoords = rows.filter((r) => r.rx !== undefined && r.ry !== undefined).sort((a, b) => a.t - b.t);
      if (!withCoords.length) continue;
      // 同一毫秒若有多条，取平均坐标
      const dedupPts: { t: number; x: number; y: number }[] = [];
      for (let i = 0; i < withCoords.length; ) {
        let j = i + 1;
        let sx = withCoords[i].rx!;
        let sy = withCoords[i].ry!;
        while (j < withCoords.length && withCoords[j].t === withCoords[i].t) {
          sx += withCoords[j].rx!;
          sy += withCoords[j].ry!;
          j++;
        }
        const n = j - i;
        dedupPts.push({ t: withCoords[i].t, x: sx / n, y: sy / n });
        i = j;
      }
      const ptSpans = coveredSpans(dedupPts.map((p) => p.t), FRAME_GAP_MS, 500);
      const tr = getTrack(sn, targetUid);
      tr.points = tr.points.filter((p) => {
        if (staleCreatedSecs.has(Math.floor(p.t / 1000))) return false;
        return !ptSpans.some(([a, b]) => p.t >= a && p.t <= b);
      });
      tr.points.push(...dedupPts);
    }
    parsedBackfillBySn.set(sn, mappedByUid);
  }

  {
    for (const r of logs) {
      if (r instanceof Error) {
        errors.push(new Error(`多人时目标 2 起的姿态没补上：${r.message}`));
        continue;
      }
      const { frames } = r;
      if (!frames.length) continue;
      const ranges = qcBySn[r.sn]?.ranges;
      // 轨迹点上面已换算成房间坐标，帧也换算后再比
      const tracksOfSn = [...trackMap.values()].filter((tr) => tr.sn === r.sn);
      const sorted = tracksOfSn.map((tr) => ({ tr, pts: [...tr.points].sort((p, q) => p.t - q.t) }));
      const qc = qcBySn[r.sn];
      const owner = (f: Frame) => {
        const [fx, fy] = qc ? radarToRoom(qc, f.x, f.y) : [f.x, f.y];
        let best: { tr: (typeof sorted)[number]["tr"]; d: number } | undefined;
        for (const { tr, pts } of sorted) {
          for (let i = lowerBound(pts, f.t - FRAME_MATCH_MS, (p) => p.t); i < pts.length && pts[i].t <= f.t + FRAME_MATCH_FWD_MS; i++) {
            const d = Math.hypot(pts[i].x - fx, pts[i].y - fy);
            if (!best || d < best.d) best = { tr, d };
          }
        }
        if (best) return { tr: best.tr, fx, fy, near: true };
        // 轨迹点因断网延迟出现短缺口时，回退到 ±LINK_MS 内最近邻目标（距离 ≤ 120 cm）
        for (const { tr, pts } of sorted) {
          for (let i = lowerBound(pts, f.t - LINK_MS, (p) => p.t); i < pts.length && pts[i].t <= f.t + LINK_MS; i++) {
            const d = Math.hypot(pts[i].x - fx, pts[i].y - fy);
            if (d <= 120 && (!best || d < best.d)) best = { tr, d };
          }
        }
        return best ? { tr: best.tr, fx, fy, near: false } : undefined;
      };
      const matched: { f: Frame; tr: (typeof sorted)[number]["tr"] }[] = [];
      for (const f of frames) {
        const m = owner(f);
        if (!m) continue;
        matched.push({ f, tr: m.tr });
        // 仅当轨迹点在该时刻前后缺失且具备雷达安装配置时，直接用原始帧坐标补齐该秒轨迹点
        if (!m.near && qc) m.tr.points.push({ t: f.t, x: m.fx, y: m.fy });
      }
      if (!matched.length) continue;
      // 仅在帧逐秒连续覆盖的区间内（间隔 ≤ 1.5s）替换平台姿态与事件，缺秒不清空平台原有记录
      const spans = coveredSpans(matched.map((m) => m.f.t), 1500);
      for (let i = events.length - 1; i >= 0; i--) {
        if (events[i].sn === r.sn && spans.some(([a, b]) => events[i].t >= a && events[i].t <= b)) events.splice(i, 1);
      }
      const open = new Map<string, { s: number; e: number; p: number; lastT: number }>();
      const builtByKey = new Map<string, PostureSeg[]>();
      for (const { f, tr } of matched) {
        const seg = open.get(tr.key);
        if (seg && seg.p === f.posture && f.t - seg.lastT <= FRAME_GAP_MS) {
          seg.lastT = f.t;
          seg.e = Math.max(seg.e, f.t + 999);
        } else if (f.posture) {
          if (seg && f.t <= seg.e) seg.e = Math.max(seg.s, f.t - 1);
          const next = { s: f.t, e: f.t + 999, p: f.posture, lastT: f.t };
          let list = builtByKey.get(tr.key);
          if (!list) builtByKey.set(tr.key, (list = []));
          list.push(next);
          open.set(tr.key, next);
        }
        if (EVENTS[f.event]) {
          events.push({
            t: f.t,
            sn: r.sn,
            uid: tr.uid,
            type: f.event,
            range: f.area === 255 ? undefined : (ranges?.[f.area]?.text ?? `区域 ${f.area}`),
          });
        }
      }
      for (const tr of tracksOfSn) {
        const made = (builtByKey.get(tr.key) ?? []).map(({ s, e, p }) => ({ s, e, p }));
        tr.postures = splicePostures(tr.postures, made, spans);
      }
    }
  }

  // 把原始人体位置补全的姿态与进出事件切入对应目标（覆盖截断或延迟缺口，保留区间外原有分段）
  for (const [sn, mappedByUid] of parsedBackfillBySn) {
    for (const [uid, rows] of mappedByUid) {
      const tr = getTrack(sn, uid);
      const postureRows = rows.filter((r) => r.posture !== undefined).sort((a, b) => a.t - b.t || a.posture! - b.posture!);
      if (postureRows.length) {
        const segs: (PostureSeg & { lastT: number })[] = [];
        for (const r of postureRows) {
          const p = r.posture!;
          const prev = segs[segs.length - 1];
          if (prev && prev.p === p && r.t - prev.lastT <= FRAME_GAP_MS) {
            prev.lastT = r.t;
            prev.e = Math.max(prev.e, r.t + 999);
          } else {
            if (prev && r.t <= prev.e) prev.e = Math.max(prev.s, r.t - 1);
            segs.push({ s: r.t, e: r.t + 999, p, lastT: r.t });
          }
        }
        const bfSegs = segs.map(({ s, e, p }) => ({ s, e, p }));
        const bfSpans = coveredSpans(postureRows.map((r) => r.t), FRAME_GAP_MS);
        tr.postures = splicePostures(tr.postures, bfSegs, bfSpans);
      }
      for (const r of rows) {
        if (r.event === undefined) continue;
        const dup = events.some((ev) => ev.sn === sn && ev.uid === uid && ev.type === r.event && Math.abs(ev.t - r.t) <= 1500);
        if (!dup) events.push({ t: r.t, sn, uid, type: r.event, range: r.range });
      }
    }
  }

  const multiDevice = sns.length > 1;
  const tracks: Track[] = [...trackMap.values()]
    .sort((a, b) => (a.sn === b.sn ? a.uid - b.uid : a.sn < b.sn ? -1 : 1))
    .map((tr, i) => {
      tr.points = mergeBursts(tr.points.sort((a, b) => a.t - b.t));
      tr.postures.sort((a, b) => a.s - b.s);
      const runs: [number, number][] = [];
      for (const p of tr.points) {
        const last = runs[runs.length - 1];
        if (last && p.t - last[1] <= LINK_MS) last[1] = p.t;
        else runs.push([p.t, p.t]);
      }
      return {
        ...tr,
        runs,
        color: TRACK_COLORS[i % TRACK_COLORS.length],
        label: multiDevice ? `${nameOf[tr.sn] || tr.sn} · 目标${tr.uid}` : `目标${tr.uid}`,
      };
    });
  const labelOf = Object.fromEntries(tracks.map((tr) => [tr.key, tr.label]));
  const sleepLanes = sleepBySn?.size ? applySleepToTracks(tracks, sleepBySn, qcBySn, nameOf, multiDevice) : [];
  events.sort((a, b) => a.t - b.t);

  const marks: Mark[] = [];
  for (const ev of events) {
    const def = EVENTS[ev.type] ?? { text: `事件${ev.type}`, color: "#8A8FA8" };
    const who = labelOf[`${ev.sn}:${ev.uid}`] ?? (multiDevice ? `${nameOf[ev.sn]} · 目标${ev.uid}` : `目标${ev.uid}`);
    marks.push({ t: ev.t, color: def.color, text: `${who} ${def.text}${ev.range ? " · " + ev.range : ""}`, alarm: false, source: "event", sn: ev.sn });
  }
  const postureEvents: { t: number; sn: string; kind?: string }[] = [];
  for (const tr of tracks) {
    tr.postures.forEach((seg, i) => {
      const def = POSTURES[seg.p];
      // 同一姿态被切成相邻的几段时只算一次
      const prev = tr.postures[i - 1];
      if (!def?.event || (prev && prev.p === seg.p && seg.s - prev.e <= 2000)) return;
      marks.push({ t: seg.s, color: def.color, text: `${tr.label} ${def.text}`, alarm: !!def.alarm, source: "posture", sn: tr.sn, posture: seg.p });
      postureEvents.push({ t: seg.s, sn: tr.sn, kind: eventKind(def.text) });
    });
  }
  for (const a of alerts) {
    const kind = eventKind(a.name);
    if (kind && postureEvents.some((e) => e.sn === a.sn && e.kind === kind && Math.abs(e.t - a.t) <= ALERT_DEDUP_MS)) continue;
    const color = a.color && /^#[0-9a-f]{3,8}$/i.test(a.color) ? a.color : ALERT_COLOR;
    marks.push({ t: a.t, color, text: `${multiDevice ? (nameOf[a.sn] || a.sn) + " " : ""}${a.name}`, alarm: true, source: "alert", sn: a.sn });
  }
  marks.sort((a, b) => a.t - b.t);

  const allTs: number[] = [];
  for (const tr of tracks) for (const p of tr.points) allTs.push(p.t);
  allTs.sort((a, b) => a - b);

  return { tracks, sleepLanes, events, marks, allTs, converted, warnings: [...warnings, ...errors.map((e) => e.message)] };
}

interface BedRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function bedRectOf(qc?: QingLan): BedRect | undefined {
  const rg = qc?.ranges?.find((r) => r.type === 5);
  if (!qc?.container || !rg) return undefined;
  const x0 = qc.container.x + rg.x;
  const y0 = qc.container.y + rg.y;
  return { x0, y0, x1: x0 + rg.width, y1: y0 + rg.height };
}

function distToRect(x: number, y: number, r: BedRect) {
  const dx = x < r.x0 ? r.x0 - x : x > r.x1 ? x - r.x1 : 0;
  const dy = y < r.y0 ? r.y0 - y : y > r.y1 ? y - r.y1 : 0;
  return Math.hypot(dx, dy);
}

function distToBedInSpan(pts: Track["points"], a: number, b: number, bedRect: BedRect): number {
  if (!pts.length) return Infinity;
  const i0 = lowerBound(pts, a, (p) => p.t);
  const i1 = lowerBound(pts, b + 1, (p) => p.t);
  if (i1 > i0) {
    const step = Math.max(1, Math.floor((i1 - i0) / 8));
    let sum = 0;
    let n = 0;
    for (let i = i0; i < i1; i += step) {
      sum += distToRect(pts[i].x, pts[i].y, bedRect);
      n++;
    }
    return sum / n;
  }
  const before = i0 > 0 ? pts[i0 - 1] : undefined;
  const after = i0 < pts.length ? pts[i0] : undefined;
  const pick = before && after ? (a - before.t <= after.t - b ? before : after) : (before ?? after);
  return pick ? distToRect(pick.x, pick.y, bedRect) : Infinity;
}

/**
 * 将设备级睡眠状态（1 浅睡 / 2 深睡 / 3 清醒）叠加到同设备“在床”（posture=6）的目标姿态段上：
 * - 同一时刻仅 1 个目标在床时直接归属该目标；
 * - 同一设备同时有多个目标在床时，归属离监护床（ranges type=5）最近的那个目标；
 * - 其余姿态（静止、行走、坐、床上坐起、告警等）保持原样，不误标到床外目标；
 * - 若设备完全没有在床姿态（如 12 型纯呼吸睡眠雷达）或有大量未被在床覆盖的入睡段（浅睡/深睡 ≥ 10 分钟），额外返回独立睡眠泳道。
 */
export function applySleepToTracks(
  tracks: Track[],
  sleepBySn: SleepMap,
  qcBySn: Record<string, QingLan>,
  nameOf: Record<string, string>,
  multiDevice: boolean,
): SleepLane[] {
  const lanes: SleepLane[] = [];
  for (const [sn, sleepSegs] of sleepBySn) {
    if (!sleepSegs.length) continue;
    const tracksOfSn = tracks.filter((tr) => tr.sn === sn);
    const inBedSegs: { tr: Track; seg: PostureSeg }[] = [];
    for (const tr of tracksOfSn) {
      for (const seg of tr.postures) {
        if (seg.p === 6) inBedSegs.push({ tr, seg });
      }
    }
    if (!inBedSegs.length) {
      lanes.push({ sn, label: multiDevice ? `${nameOf[sn] || sn} · 睡眠` : "睡眠", segments: sleepSegs });
      continue;
    }

    const bedRect = bedRectOf(qcBySn[sn]);
    const assigned = new Map<string, SleepSeg[]>();
    let coveredInBedMs = 0;
    let uncoveredAsleepMs = 0;

    for (const sl of sleepSegs) {
      const ov = inBedSegs.filter(({ seg }) => seg.s <= sl.e && seg.e >= sl.s);
      if (!ov.length) {
        if (sl.status === 1 || sl.status === 2) uncoveredAsleepMs += sl.e - sl.s + 1;
        continue;
      }
      const cutSet = new Set<number>([sl.s, sl.e + 1]);
      for (const { seg } of ov) {
        cutSet.add(clamp(seg.s, sl.s, sl.e + 1));
        cutSet.add(clamp(seg.e + 1, sl.s, sl.e + 1));
      }
      const cuts = [...cutSet].sort((a, b) => a - b);
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k];
        const b = cuts[k + 1] - 1;
        if (b < a) continue;
        const activeTracks = new Map<string, Track>();
        for (const { tr, seg } of ov) {
          if (seg.s <= a && seg.e >= b) activeTracks.set(tr.key, tr);
        }
        if (!activeTracks.size) {
          if (sl.status === 1 || sl.status === 2) uncoveredAsleepMs += b - a + 1;
          continue;
        }
        const candidates = [...activeTracks.values()];
        let owner = candidates[0];
        if (candidates.length > 1 && bedRect) {
          let bestDist = Infinity;
          for (const tr of candidates) {
            const d = distToBedInSpan(tr.points, a, b, bedRect);
            if (d < bestDist) {
              bestDist = d;
              owner = tr;
            }
          }
        }
        let list = assigned.get(owner.key);
        if (!list) assigned.set(owner.key, (list = []));
        const last = list[list.length - 1];
        if (last && last.status === sl.status && a <= last.e + 1) last.e = Math.max(last.e, b);
        else list.push({ s: a, e: b, status: sl.status });
        coveredInBedMs += b - a + 1;
      }
    }

    for (const tr of tracksOfSn) {
      const list = assigned.get(tr.key);
      if (!list?.length) continue;
      const next: PostureSeg[] = [];
      const pushSeg = (seg: PostureSeg) => {
        const prev = next[next.length - 1];
        if (prev && prev.p === 6 && seg.p === 6 && prev.sleep === seg.sleep && seg.s <= prev.e + 1) {
          prev.e = Math.max(prev.e, seg.e);
        } else {
          next.push(seg);
        }
      };
      for (const seg of tr.postures) {
        if (seg.p !== 6) {
          pushSeg(seg);
          continue;
        }
        let cursor = seg.s;
        let idx = Math.max(0, lowerBound(list, seg.s, (x) => x.e));
        for (; idx < list.length && list[idx].s <= seg.e; idx++) {
          const a = list[idx];
          const lo = Math.max(cursor, a.s);
          const hi = Math.min(seg.e, a.e);
          if (hi < lo) continue;
          if (lo > cursor) pushSeg({ s: cursor, e: lo - 1, p: 6 });
          pushSeg({ s: lo, e: hi, p: 6, sleep: a.status });
          cursor = hi + 1;
        }
        if (cursor <= seg.e) pushSeg({ s: cursor, e: seg.e, p: 6 });
      }
      tr.postures = next;
    }

    if (coveredInBedMs === 0 || uncoveredAsleepMs >= UNCOVERED_SLEEP_LANE_MS) {
      lanes.push({ sn, label: multiDevice ? `${nameOf[sn] || sn} · 睡眠` : "睡眠", segments: sleepSegs });
    }
  }
  return lanes;
}

/**
 * 雷达坐标（cm）→ 房间坐标。与平台实时页面的换算一致（RoomViewPage 模块 1922），
 * 但历史接口的 y 轴与实时数据方向相反，需先取反。已用实时显示位置逐点核对过（侧装 / 方向右）。
 */
export function radarToRoom(qc: QingLan, x: number, y: number): [number, number] {
  const cx = (qc.radar?.x ?? 0) + qc.container.x;
  const cy = (qc.radar?.y ?? 0) + qc.container.y;
  const yr = -y;
  const dir = qc.installDirection;
  let X = cx;
  let Y = cy;
  if (qc.installType === 0) {
    // 顶装
    if (dir === 1) [X, Y] = [cx + x, cy - yr];
    else if (dir === 3) [X, Y] = [cx - x, cy + yr];
    else if (dir === 2) [X, Y] = [cx + yr, cy + x];
    else if (dir === 4) [X, Y] = [cx - yr, cy - x];
  } else {
    // 侧装
    if (dir === 1) [X, Y] = [cx - x, cy + yr];
    else if (dir === 3) [X, Y] = [cx + x, cy - yr];
    else if (dir === 2) [X, Y] = [cx - yr, cy - x];
    else if (dir === 4) [X, Y] = [cx + yr, cy + x];
  }
  return [X, Y];
}

/**
 * 顶装朝左 / 朝右的历史点改正：平台算的是 雷达位置 + (x, y)（朝右）或 雷达位置 + (−x, −y)（朝左），少交换了 x、y，
 * 实时页面的换算是 雷达位置 + (y, x)、雷达位置 + (−y, −x)。所以相对雷达的偏移交换一下就对了（2026-11-02 邻聚万家演示间实测，人被画到墙外、跌倒画到床上）。
 */
export function swapAxes(qc: QingLan, x: number, y: number): [number, number] {
  const cx = (qc.radar?.x ?? 0) + qc.container.x;
  const cy = (qc.radar?.y ?? 0) + qc.container.y;
  return [cx + (y - cy), cy + (x - cx)];
}

export function postureSegAt(tr: Track, t: number): PostureSeg | null {
  const i = lowerBound(tr.postures, t + 1, (s) => s.s) - 1;
  return i >= 0 && t <= tr.postures[i].e ? tr.postures[i] : null;
}

export function postureAt(tr: Track, t: number) {
  return postureSegAt(tr, t)?.p ?? null;
}

export function sleepAt(segs: SleepSeg[], t: number): SleepStatus | null {
  const i = lowerBound(segs, t + 1, (s) => s.s) - 1;
  return i >= 0 && t <= segs[i].e ? segs[i].status : null;
}

/** 某时刻 t 正处于提示窗口内的平台告警（source === "alert"，触发后 ALERT_SHOW_MS 内） */
export function activeAlertsAt(marks: Mark[], t: number): Mark[] {
  const from = lowerBound(marks, t - ALERT_SHOW_MS, (m) => m.t);
  const to = lowerBound(marks, t + 1, (m) => m.t);
  const out: Mark[] = [];
  for (let i = from; i < to; i++) {
    const m = marks[i];
    if (m.source === "alert" && m.alarm && t >= m.t && t <= m.t + ALERT_SHOW_MS) out.push(m);
  }
  return out;
}

/**
 * 事件列表在时刻 t 的定位：
 * - scrollIdx：最后一条已发生的事件（用于保持列表滚动到当前进度）；
 * - activeIdx：真正处于当前时刻窗口内（告警 ALERT_SHOW_MS、普通事件 MARK_ACTIVE_MS）的事件，避免几分钟前的旧事件一直高亮。
 */
export function markFocusAt(marks: Mark[], t: number): { scrollIdx: number; activeIdx: number } {
  const scrollIdx = lowerBound(marks, t + 1, (m) => m.t) - 1;
  if (scrollIdx < 0) return { scrollIdx: -1, activeIdx: -1 };
  const m = marks[scrollIdx];
  const win = m.alarm ? ALERT_SHOW_MS : MARK_ACTIVE_MS;
  return { scrollIdx, activeIdx: t - m.t <= win ? scrollIdx : -1 };
}

export interface TrackState {
  posture: number | null;
  sleep: SleepStatus | null;
  x: number | null;
  y: number | null;
  stale: boolean;
  /** 不透明度：段末保留期间逐渐淡出 */
  alpha: number;
}

type Pt = Track["points"][number];
/** 两点是否属于同一段连续轨迹（之间可以插值） */
export const linked = (a: Pt | undefined, b: Pt | undefined) => !!a && !!b && b.t > a.t && b.t - a.t <= LINK_MS;

/** 点 i 处的速度（cm/ms），只用与它相连的邻点 */
function velocity(pts: Pt[], i: number): [number, number] {
  const p = pts[i - 1];
  const c = pts[i];
  const n = pts[i + 1];
  const lp = linked(p, c);
  const ln = linked(c, n);
  const a = lp ? p : c;
  const b = ln ? n : c;
  if (a === b) return [0, 0];
  return [(b.x - a.x) / (b.t - a.t), (b.y - a.y) / (b.t - a.t)];
}

/** 相连的两点 i、i+1 之间按时间插值（三次 Hermite，经过每个点且速度连续，转弯不会一顿一顿） */
export function interpAt(pts: Pt[], i: number, t: number): [number, number] {
  const a = pts[i];
  const b = pts[i + 1];
  const h = b.t - a.t;
  const s = clamp((t - a.t) / h, 0, 1);
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  const [vax, vay] = velocity(pts, i);
  const [vbx, vby] = velocity(pts, i + 1);
  return [h00 * a.x + h10 * h * vax + h01 * b.x + h11 * h * vbx, h00 * a.y + h10 * h * vay + h01 * b.y + h11 * h * vby];
}

/**
 * 某时刻的位置：相邻两点间隔在 LINK_MS 以内时按时间插值；
 * 段末最后一个点之后保留 HOLD_MS 并淡出；再往后有姿态时沿用最近位置（标记为 stale），否则视为不在场。
 */
export function trackStateAt(tr: Track, t: number): TrackState | null {
  const pts = tr.points;
  const seg = postureSegAt(tr, t);
  const posture = seg?.p ?? null;
  const sleep = seg?.sleep ?? null;
  const i = lowerBound(pts, t + 1, (p) => p.t) - 1;
  if (i < 0) return posture ? { posture, sleep, x: null, y: null, stale: true, alpha: 1 } : null;
  const a = pts[i];
  if (linked(a, pts[i + 1])) {
    const [x, y] = interpAt(pts, i, t);
    return { posture, sleep, x, y, stale: false, alpha: 1 };
  }
  const age = t - a.t;
  if (age <= HOLD_MS) return { posture, sleep, x: a.x, y: a.y, stale: false, alpha: posture ? 1 : 1 - (0.8 * age) / HOLD_MS };
  if (posture && age < STALE_MS) return { posture, sleep, x: a.x, y: a.y, stale: true, alpha: 1 };
  return posture ? { posture, sleep, x: null, y: null, stale: true, alpha: 1 } : null;
}

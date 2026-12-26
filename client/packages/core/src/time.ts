import dayjs, { type Dayjs } from "dayjs";
import utc from "dayjs/plugin/utc";
import customParseFormat from "dayjs/plugin/customParseFormat";

dayjs.extend(utc);
dayjs.extend(customParseFormat);

/**
 * 平台的真实时钟与真实时区（两端共用，不依赖本机系统时间和本机时区）：
 *
 * 1. 真实时钟（UTC 毫秒）：
 *    从每次 HTTP 响应头的标准 Date（RFC 7231，GMT/UTC）锚定服务器时间，之后用单调时钟
 *    performance.now() 推进。即使电脑系统时钟调错、或者休眠唤醒后偏移，只要有请求响应就会自动校准。
 * 2. 真实时区：
 *    登录与切换机构时从平台读取当前机构生效时区（effectiveTimeZoneId，见 GET /sapi/org?id=），
 *    同时兼容 IANA（Asia/Shanghai）、Windows（China Standard Time）、固定偏移（+08:00 / UTC+8 / 480）。
 *    平台未返回时默认回退到 Asia/Shanghai（UTC+8），绝不回退到电脑本地时区。
 * 3. 时间约定：
 *    - 内部计算统一使用真实 UTC 毫秒（与 trajectory-points 的 timestamp、设备上报 Timestamp 同一基准）；
 *    - 平台接口的无时区字符串（YYYY-MM-DD HH:mm:ss）入参用 formatPlatformDateTime、出参用 parsePlatformTime；
 *    - 日期选择器（PlatformDatePicker）与日历运算使用 UTC 墙钟 Dayjs（platformWall / wallToUtc），
 *      永远不触碰本机时区和本机夏令时。
 */

export const DEFAULT_PLATFORM_TIME_ZONE = "Asia/Shanghai";

/** .NET / Windows TimeZoneInfo.Id → IANA 时区 ID（常用全球时区，键统一小写匹配） */
const WINDOWS_TO_IANA: Record<string, string> = {
  "utc": "UTC",
  "coordinated universal time": "UTC",
  "gmt standard time": "Europe/London",
  "greenwich standard time": "Atlantic/Reykjavik",
  "w. europe standard time": "Europe/Berlin",
  "central europe standard time": "Europe/Budapest",
  "romance standard time": "Europe/Paris",
  "central european standard time": "Europe/Warsaw",
  "gtb standard time": "Europe/Bucharest",
  "e. europe standard time": "Europe/Chisinau",
  "fle standard time": "Europe/Kiev",
  "turkey standard time": "Europe/Istanbul",
  "israel standard time": "Asia/Jerusalem",
  "egypt standard time": "Africa/Cairo",
  "south africa standard time": "Africa/Johannesburg",
  "russian standard time": "Europe/Moscow",
  "arab standard time": "Asia/Riyadh",
  "arabic standard time": "Asia/Baghdad",
  "iran standard time": "Asia/Tehran",
  "arabian standard time": "Asia/Dubai",
  "azerbaijan standard time": "Asia/Baku",
  "georgian standard time": "Asia/Tbilisi",
  "afghanistan standard time": "Asia/Kabul",
  "pakistan standard time": "Asia/Karachi",
  "west asia standard time": "Asia/Tashkent",
  "india standard time": "Asia/Kolkata",
  "sri lanka standard time": "Asia/Colombo",
  "nepal standard time": "Asia/Kathmandu",
  "central asia standard time": "Asia/Almaty",
  "bangladesh standard time": "Asia/Dhaka",
  "myanmar standard time": "Asia/Yangon",
  "se asia standard time": "Asia/Bangkok",
  "china standard time": "Asia/Shanghai",
  "singapore standard time": "Asia/Singapore",
  "taipei standard time": "Asia/Taipei",
  "w. australia standard time": "Australia/Perth",
  "tokyo standard time": "Asia/Tokyo",
  "korea standard time": "Asia/Seoul",
  "cen. australia standard time": "Australia/Adelaide",
  "aus central standard time": "Australia/Darwin",
  "e. australia standard time": "Australia/Brisbane",
  "aus eastern standard time": "Australia/Sydney",
  "tasmania standard time": "Australia/Hobart",
  "west pacific standard time": "Pacific/Port_Moresby",
  "new zealand standard time": "Pacific/Auckland",
  "fiji standard time": "Pacific/Fiji",
  "tonga standard time": "Pacific/Tongatapu",
  "samoa standard time": "Pacific/Apia",
  "hawaiian standard time": "Pacific/Honolulu",
  "alaskan standard time": "America/Anchorage",
  "pacific standard time": "America/Los_Angeles",
  "pacific standard time (mexico)": "America/Tijuana",
  "mountain standard time": "America/Denver",
  "us mountain standard time": "America/Phoenix",
  "central standard time": "America/Chicago",
  "central standard time (mexico)": "America/Mexico_City",
  "canada central standard time": "America/Regina",
  "central america standard time": "America/Guatemala",
  "eastern standard time": "America/New_York",
  "us eastern standard time": "America/Indianapolis",
  "sa pacific standard time": "America/Bogota",
  "atlantic standard time": "America/Halifax",
  "venezuela standard time": "America/Caracas",
  "sa western standard time": "America/La_Paz",
  "pacific sa standard time": "America/Santiago",
  "newfoundland standard time": "America/St_Johns",
  "e. south america standard time": "America/Sao_Paulo",
  "argentina standard time": "America/Buenos_Aires",
  "montevideo standard time": "America/Montevideo",
  "greenland standard time": "America/Godthab",
  "azores standard time": "Atlantic/Azores",
  "cape verde standard time": "Atlantic/Cape_Verde",
};

type TzSpec = { kind: "iana"; id: string } | { kind: "offset"; minutes: number; label: string };

const pad2 = (n: number) => String(n).padStart(2, "0");

function formatOffsetLabel(minutes: number) {
  const sign = minutes >= 0 ? "+" : "-";
  const abs = Math.abs(Math.round(minutes));
  return `UTC${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function getDtf(iana: string): Intl.DateTimeFormat {
  let f = dtfCache.get(iana);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: iana,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    });
    dtfCache.set(iana, f);
  }
  return f;
}

function isValidIana(id: string): boolean {
  try {
    getDtf(id);
    return true;
  } catch {
    return false;
  }
}

function parseTzSpec(raw: unknown): TzSpec | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const minutes = Math.abs(raw) <= 16 ? Math.round(raw * 60) : Math.round(raw);
    if (minutes >= -14 * 60 && minutes <= 14 * 60) {
      return { kind: "offset", minutes, label: formatOffsetLabel(minutes) };
    }
    return undefined;
  }
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  if (!s) return undefined;

  const lower = s.toLowerCase();
  if (lower === "utc" || lower === "gmt" || lower === "z" || lower === "etc/utc" || lower === "etc/gmt") {
    return { kind: "iana", id: "UTC" };
  }

  const mapped = WINDOWS_TO_IANA[lower];
  if (mapped && isValidIana(mapped)) {
    return { kind: "iana", id: mapped };
  }

  // 固定偏移：+08:00 / +8 / UTC+8 / UTC+08:00 / GMT-05:30 / +0530
  const m = /^(?:(?:utc|gmt)\s*)?([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i.exec(s);
  if (m) {
    const sign = m[1] === "-" ? -1 : 1;
    const h = Number(m[2]);
    const min = m[3] ? Number(m[3]) : 0;
    const minutes = sign * (h * 60 + min);
    if (h <= 14 && min < 60 && minutes >= -14 * 60 && minutes <= 14 * 60) {
      return { kind: "offset", minutes, label: formatOffsetLabel(minutes) };
    }
  }

  // 纯数字字符串（如 "480"）
  if (/^[+-]?\d+$/.test(s)) {
    return parseTzSpec(Number(s));
  }

  // 标准 IANA 时区 ID（如 Asia/Shanghai、Asia/Kolkata、America/New_York）
  if (isValidIana(s)) {
    return { kind: "iana", id: s };
  }
  return undefined;
}

/** 规范化任意平台返回的时区值；无法识别返回 undefined（绝不退回本机时区） */
export function normalizeTimeZone(raw?: unknown): string | undefined {
  const spec = parseTzSpec(raw);
  if (!spec) return undefined;
  return spec.kind === "iana" ? spec.id : spec.label;
}

/** 从平台登录响应或机构详情对象里提取时区字段 */
export function extractTimeZone(obj: unknown): string | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const r = obj as Record<string, unknown>;
  for (const k of ["effectiveTimeZoneId", "timeZoneId", "timezoneId", "timeZone", "timezone", "timeZoneOffset", "tzOffset"]) {
    const tz = normalizeTimeZone(r[k]);
    if (tz) return tz;
  }
  return undefined;
}

let currentSpec: TzSpec = parseTzSpec(DEFAULT_PLATFORM_TIME_ZONE)!;
const tzListeners = new Set<(tz: string) => void>();

export function getPlatformTimeZone(): string {
  return currentSpec.kind === "iana" ? currentSpec.id : currentSpec.label;
}

/** 切换当前生效的平台时区；传入空或无法识别时回退到默认平台时区（Asia/Shanghai），绝不使用本机时区 */
export function setPlatformTimeZone(raw?: unknown) {
  const next = parseTzSpec(raw) ?? parseTzSpec(DEFAULT_PLATFORM_TIME_ZONE)!;
  const prevLabel = getPlatformTimeZone();
  const nextLabel = next.kind === "iana" ? next.id : next.label;
  currentSpec = next;
  if (nextLabel !== prevLabel) {
    for (const f of tzListeners) f(nextLabel);
  }
}

export function onPlatformTimeZone(listener: (tz: string) => void) {
  tzListeners.add(listener);
  return () => void tzListeners.delete(listener);
}

// ---------- 平台真实 UTC 时钟（HTTP Date + 单调时钟 performance.now()） ----------

interface ClockAnchor {
  serverMs: number;
  perfMs: number;
}

let clockAnchor: ClockAnchor | null = null;

/**
 * 用 HTTP 响应头的 Date（RFC 7231，UTC）校准平台时钟。
 * Date 头粒度是整秒（向下截断），+500ms 取区间中点，再补偿响应头生成到当前时刻的耗时。
 * 首次收到即锚定；之后仅在较快响应或偏差 > 3 秒（如电脑休眠唤醒后）时更新，避免慢查询抖动。
 */
export function syncServerClock(dateHeader?: string | null, rttMs = 0, afterHeaderMs?: number) {
  if (!dateHeader) return;
  const parsed = Date.parse(dateHeader);
  if (!Number.isFinite(parsed)) return;
  const perfNow = performance.now();
  const transit = afterHeaderMs !== undefined && Number.isFinite(afterHeaderMs) ? Math.max(0, afterHeaderMs) : Math.max(0, rttMs / 2);
  const estServerMs = parsed + 500 + transit;
  if (!clockAnchor) {
    clockAnchor = { serverMs: estServerMs, perfMs: perfNow };
    return;
  }
  const cur = clockAnchor.serverMs + (perfNow - clockAnchor.perfMs);
  if (rttMs < 2500 || Math.abs(estServerMs - cur) > 3000) {
    clockAnchor = { serverMs: estServerMs, perfMs: perfNow };
  }
}

/** 供独立窗口（如告警弹窗）直接同步主窗口推过来的时区与服务器 UTC 时钟 */
export function syncPlatformTimeState(state: { timeZone?: string; serverNow?: number }) {
  if (state.timeZone) setPlatformTimeZone(state.timeZone);
  if (typeof state.serverNow === "number" && Number.isFinite(state.serverNow)) {
    clockAnchor = { serverMs: state.serverNow, perfMs: performance.now() };
  }
}

export function resetServerClock() {
  clockAnchor = null;
}

export function isServerClockSynced(): boolean {
  return clockAnchor !== null;
}

/**
 * 当前平台真实 UTC 毫秒时间戳。
 * 已与服务器同步后完全由服务器时钟 + 单调时钟 performance.now() 推算，不受本机修改时间 / 时区影响；
 * 仅在应用刚打开、尚未收到任何一次服务器响应前暂时回退到 Date.now()。
 */
export function platformNow(): number {
  if (clockAnchor) return Math.round(clockAnchor.serverMs + (performance.now() - clockAnchor.perfMs));
  return Date.now();
}

// ---------- 平台时区与 UTC 毫秒双向换算 ----------

export interface PlatformParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  ms: number;
  /** 0 = 星期日，1 = 星期一，…，6 = 星期六 */
  weekday: number;
}

const WEEKDAY_MAP: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** 把真实 UTC 毫秒拆成平台时区的年月日时分秒与星期 */
export function platformParts(utcMs = platformNow()): PlatformParts {
  const safe = Number.isFinite(utcMs) ? utcMs : 0;
  const ms = ((Math.trunc(safe) % 1000) + 1000) % 1000;
  if (currentSpec.kind === "offset") {
    const d = new Date(safe + currentSpec.minutes * 60_000);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      ms,
      weekday: d.getUTCDay(),
    };
  }
  const parts = getDtf(currentSpec.id).formatToParts(new Date(safe));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value);
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "second") second = Number(p.value);
    else if (p.type === "weekday") weekday = WEEKDAY_MAP[p.value] ?? 0;
  }
  if (hour === 24) hour = 0;
  return { year, month, day, hour, minute, second, ms, weekday };
}

/** 某真实 UTC 毫秒时刻，平台时区相对 UTC 的偏移（分钟，例如 UTC+8 为 +480，UTC-8 为 -480） */
export function getPlatformOffsetMinutes(utcMs = platformNow()): number {
  if (currentSpec.kind === "offset") return currentSpec.minutes;
  const secMs = Math.floor(utcMs / 1000) * 1000;
  const p = platformParts(secMs);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - secMs) / 60_000);
}

/** 把平台墙钟年月日时分秒毫秒转为真实 UTC 毫秒（不触碰本机时区；海外夏令时双步收敛） */
export function wallPartsToUtc(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): number {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (currentSpec.kind === "offset") return wallAsUtc - currentSpec.minutes * 60_000;
  const off1 = getPlatformOffsetMinutes(wallAsUtc);
  let utcMs = wallAsUtc - off1 * 60_000;
  const off2 = getPlatformOffsetMinutes(utcMs);
  if (off2 !== off1) utcMs = wallAsUtc - off2 * 60_000;
  return utcMs;
}

/** 真实 UTC 毫秒 → 平台墙钟对应的伪 UTC 毫秒（用于跨天切片 / 刻度步进） */
export function utcToWallMs(utcMs: number): number {
  const p = platformParts(utcMs);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, p.ms);
}

/** 平台墙钟伪 UTC 毫秒 → 真实 UTC 毫秒 */
export function wallMsToUtc(wallMs: number): number {
  const d = new Date(wallMs);
  return wallPartsToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

const WALL_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d+))?)?)?$/;

/**
 * 把平台返回的时间解析成真实 UTC 毫秒：
 * - 数字：原样返回（< 1e12 的秒级由调用方按字段语义乘 1000，这里不擅自放大）
 * - 带时区后缀的字符串（Z / +08:00 / -0500）：直接按规范解析
 * - 无时区字符串（YYYY-MM-DD[ HH:mm[:ss[.SSS]]]）：严格按当前平台真实时区解析，绝不用本机时区
 */
export function parsePlatformTime(input?: string | number | null): number {
  if (input === undefined || input === null || input === "") return NaN;
  if (typeof input === "number") return input;
  const s = String(input).trim();
  if (!s) return NaN;
  if (/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(s)) return Date.parse(s.replace(" ", "T"));
  const m = WALL_RE.exec(s);
  if (m) {
    const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, "0")) : 0;
    return wallPartsToUtc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), ms);
  }
  return Date.parse(s);
}

/** YYYY-MM-DD HH:mm:ss（平台接口入参和界面完整时间统一格式） */
export function formatPlatformDateTime(utcMs: number): string {
  const p = platformParts(utcMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

/** YYYY-MM-DD */
export function formatPlatformDate(utcMs = platformNow()): string {
  const p = platformParts(utcMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** HH:mm:ss */
export function formatPlatformTime(utcMs: number): string {
  const p = platformParts(utcMs);
  return `${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

/** HH:mm */
export function formatPlatformHM(utcMs: number): string {
  const p = platformParts(utcMs);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** MM-DD HH:mm */
export function formatPlatformMDHM(utcMs: number): string {
  const p = platformParts(utcMs);
  return `${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** MM-DD HH:mm:ss */
export function formatPlatformMDHMS(utcMs: number): string {
  const p = platformParts(utcMs);
  return `${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

/** 平台时区某天（相对 utcMs 偏移 deltaDays 天）的 00:00:00.000 对应的真实 UTC 毫秒 */
export function platformStartOfDay(utcMs = platformNow(), deltaDays = 0): number {
  const p = platformParts(utcMs);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + deltaDays));
  return wallPartsToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, 0, 0, 0);
}

/** 平台时区某天（相对 utcMs 偏移 deltaDays 天）的 23:59:59.999 对应的真实 UTC 毫秒 */
export function platformEndOfDay(utcMs = platformNow(), deltaDays = 0): number {
  const p = platformParts(utcMs);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + deltaDays));
  return wallPartsToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 23, 59, 59, 999);
}

/** 平台时区当月 1 日 00:00:00.000 对应的真实 UTC 毫秒 */
export function platformStartOfMonth(utcMs = platformNow()): number {
  const p = platformParts(utcMs);
  return wallPartsToUtc(p.year, p.month, 1, 0, 0, 0, 0);
}

// ---------- 与 Dayjs / PlatformDatePicker 衔接（纯 UTC 墙钟，完全不碰本机时区和夏令时） ----------

/** 把真实 UTC 毫秒（默认平台当前时间）转成平台墙钟 Dayjs（内部为 UTC 模式，不经过本机时区） */
export function platformWall(utcMs = platformNow()): Dayjs {
  return dayjs.utc(utcToWallMs(utcMs));
}

/** 把平台日期 / 日期时间字符串（YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss）转成平台墙钟 Dayjs */
export function wallFromString(str: string): Dayjs {
  const s = str.trim();
  const m = WALL_RE.exec(s);
  if (m) {
    const ms = m[7] ? Number(m[7].padEnd(3, "0")) : 0;
    return dayjs.utc(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), ms));
  }
  const utcMs = parsePlatformTime(s);
  return Number.isFinite(utcMs) ? platformWall(utcMs) : dayjs.utc(NaN);
}

/** 把 PlatformDatePicker / platformWall 产生的墙钟 Dayjs 转回真实 UTC 毫秒 */
export function wallToUtc(d: Dayjs): number {
  return wallPartsToUtc(d.year(), d.month() + 1, d.date(), d.hour(), d.minute(), d.second(), d.millisecond());
}

/**
 * 生成 [v0, v1] 内对齐到平台时区整点 / 整分 / 整秒的刻度（返回真实 UTC 毫秒数组）。
 * - stepMs < 1 小时：按平台偏移对齐后按物理步长推进（跨夏令时回拨不重复、不漏点）
 * - stepMs >= 1 小时：按平台墙钟步进再映回 UTC（始终对齐平台 00:00、06:00、12:00 等整点）
 */
export function platformTicks(v0: number, v1: number, stepMs: number): number[] {
  if (!(v1 >= v0) || !(stepMs > 0)) return [];
  const out: number[] = [];
  if (stepMs < 3_600_000) {
    const offMs = getPlatformOffsetMinutes(v0) * 60_000;
    for (let t = Math.ceil((v0 + offMs) / stepMs) * stepMs - offMs; t <= v1; t += stepMs) {
      if (t >= v0) out.push(t);
    }
    return out;
  }
  const w0 = utcToWallMs(v0);
  const w1 = utcToWallMs(v1);
  let prev = -Infinity;
  for (let w = Math.ceil(w0 / stepMs) * stepMs; w <= w1; w += stepMs) {
    const t = wallMsToUtc(w);
    if (t >= v0 && t <= v1 && t > prev) {
      out.push(t);
      prev = t;
    }
  }
  return out;
}

/** 中文相对时间（严格基于平台真实时钟，替代依赖本机时钟的 dayjs.fromNow） */
export function formatPlatformAgo(target: string | number | undefined | null, nowUtcMs = platformNow()): string {
  if (target === undefined || target === null || target === "") return "—";
  const t = typeof target === "number" ? target : parsePlatformTime(target);
  if (!Number.isFinite(t)) return String(target);
  const diffSec = Math.round((nowUtcMs - t) / 1000);
  if (diffSec < 0) {
    const abs = -diffSec;
    if (abs < 45) return "刚刚";
    if (abs < 3600) return `${Math.round(abs / 60)} 分钟后`;
    if (abs < 86400) return `${Math.round(abs / 3600)} 小时后`;
    return `${Math.round(abs / 86400)} 天后`;
  }
  if (diffSec < 45) return "几秒前";
  if (diffSec < 90) return "1 分钟前";
  const min = Math.round(diffSec / 60);
  if (min < 45) return `${min} 分钟前`;
  if (min < 90) return "1 小时前";
  const hr = Math.round(diffSec / 3600);
  if (hr < 22) return `${hr} 小时前`;
  if (hr < 36) return "1 天前";
  const day = Math.round(diffSec / 86400);
  if (day < 26) return `${day} 天前`;
  if (day < 46) return "1 个月前";
  const mon = Math.round(day / 30);
  if (mon < 11) return `${mon} 个月前`;
  const yr = Math.round(day / 365);
  return yr <= 1 ? "1 年前" : `${yr} 年前`;
}

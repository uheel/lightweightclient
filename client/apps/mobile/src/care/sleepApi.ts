import { api, formatPlatformDate, formatPlatformHM } from "@radar/core/runtime";
import type { CareMember } from "../cache/dataCache";
import { bedPriority } from "./roomModel";

export type SleepStageKey = "deep" | "light" | "rem" | "awake" | "leave";

export const SLEEP_STAGES: { key: SleepStageKey; label: string; color: string }[] = [
  { key: "deep", label: "深睡", color: "#386085" },
  { key: "light", label: "浅睡", color: "#6E9BC5" },
  { key: "rem", label: "眼动", color: "#8C75B8" },
  { key: "awake", label: "清醒", color: "#E0A44B" },
  { key: "leave", label: "离床", color: "#D95358" },
];

const PLATFORM_STAGE: Record<number, SleepStageKey | "latency"> = {
  1: "deep",
  2: "light",
  3: "awake",
  4: "leave",
  5: "rem",
  6: "latency",
};

/** 设备类型 → 睡眠报告来源（6 AIO→1，12 Ultra→3，13 UltraFall→5，15 Ultra Plus→6） */
const SOURCE_BY_DEVICE_TYPE: Record<number, number> = { 6: 1, 12: 3, 13: 5, 15: 6 };
const RADAR_SOURCES = new Set([1, 3, 5, 6]);

interface SleepSegment {
  status: number;
  startTime: number;
  endTime: number;
}

interface RawSleepReport {
  reportDate?: string;
  sleepScore?: number;
  sleepScoreText?: string;
  fallAsleepTime?: string;
  wakeUpTime?: string;
  sleepSummary?: {
    totalSleepMinutes?: number;
    totalNightSleepMinutes?: number;
    deepSleepMinutes?: number;
    lightSleepMinutes?: number;
    remSleepMinutes?: number;
    awakeMinutes?: number;
    outOfBedMinutes?: number;
  };
  metrics?: {
    leaveBedCount?: number;
    avgHeartRate?: number;
    avgBreathingRate?: number;
    sleepEfficiency?: number;
  };
  sleepDetails?: SleepSegment[];
}

export interface MobileSleepSummary {
  reportDate: string;
  sleepScore?: number;
  levelText: string;
  levelTone: "ok" | "info" | "warn" | "alarm" | "muted";
  totalMinutes?: number;
  totalText: string;
  fallAsleep: string;
  wakeUp: string;
  leaveBedCount?: number;
  avgHeartRate?: number;
  avgBreathingRate?: number;
  stages: { key: SleepStageKey; label: string; color: string; minutes: number; pct: number }[];
}

const CACHE_TTL_MS = 10 * 60_000;
const sleepCache = new Map<string, { at: number; data: MobileSleepSummary | null }>();
const sleepInflight = new Map<string, Promise<MobileSleepSummary | null>>();

export function formatMinutesText(m?: number): string {
  if (m === undefined || m === null || !Number.isFinite(m) || m <= 0) return "—";
  const v = Math.round(m);
  const h = Math.floor(v / 60);
  const min = v % 60;
  return h ? `${h}时${String(min).padStart(2, "0")}分` : `${v}分钟`;
}

function hm(t?: string): string {
  return t && t.length >= 16 ? t.slice(11, 16) : "—";
}

function scoreMeta(score?: number): { text: string; tone: MobileSleepSummary["levelTone"] } {
  if (score === undefined || score <= 0) return { text: "昨夜记录", tone: "muted" };
  if (score >= 80) return { text: "睡得不错", tone: "ok" };
  if (score >= 70) return { text: "睡眠一般", tone: "info" };
  if (score >= 60) return { text: "睡眠偏低", tone: "warn" };
  return { text: "需要关注", tone: "alarm" };
}

function normalizeReport(raw: RawSleepReport, fallbackDate: string): MobileSleepSummary | null {
  const segs = raw.sleepDetails ?? [];
  const total = raw.sleepSummary?.totalNightSleepMinutes ?? raw.sleepSummary?.totalSleepMinutes;
  if (!segs.length && !total) return null;

  const mins: Record<SleepStageKey, number> = { deep: 0, light: 0, rem: 0, awake: 0, leave: 0 };
  if (segs.length) {
    for (const s of segs) {
      const k = PLATFORM_STAGE[s.status];
      if (k && k !== "latency") {
        mins[k] += Math.max(0, s.endTime - s.startTime) / 60_000;
      }
    }
  } else {
    mins.deep = raw.sleepSummary?.deepSleepMinutes ?? 0;
    mins.light = raw.sleepSummary?.lightSleepMinutes ?? 0;
    mins.rem = raw.sleepSummary?.remSleepMinutes ?? 0;
    mins.awake = raw.sleepSummary?.awakeMinutes ?? 0;
    mins.leave = raw.sleepSummary?.outOfBedMinutes ?? 0;
  }

  const stageTotal = Object.values(mins).reduce((a, b) => a + b, 0);
  const stages = SLEEP_STAGES.map((st) => ({
    ...st,
    minutes: Math.round(mins[st.key]),
    pct: stageTotal > 0 ? Math.round((mins[st.key] / stageTotal) * 1000) / 10 : 0,
  })).filter((x) => x.minutes > 0);

  const sorted = [...segs].sort((a, b) => a.startTime - b.startTime);
  const asleep = sorted.filter((s) => {
    const k = PLATFORM_STAGE[s.status];
    return k === "deep" || k === "light" || k === "rem";
  });

  const fallAsleep = raw.fallAsleepTime
    ? hm(raw.fallAsleepTime)
    : asleep.length
      ? formatPlatformHM(asleep[0]!.startTime)
      : "—";
  const wakeUp = raw.wakeUpTime
    ? hm(raw.wakeUpTime)
    : asleep.length
      ? formatPlatformHM(asleep[asleep.length - 1]!.endTime)
      : "—";
  const leaveBedCount =
    raw.metrics?.leaveBedCount ??
    (segs.length ? segs.filter((s) => PLATFORM_STAGE[s.status] === "leave").length : undefined);

  const sleepScore = raw.sleepScore && raw.sleepScore > 0 ? Math.round(raw.sleepScore) : undefined;
  const lv = scoreMeta(sleepScore);
  const computedTotal = total ?? (mins.deep + mins.light + mins.rem > 0 ? mins.deep + mins.light + mins.rem : undefined);

  return {
    reportDate: raw.reportDate ?? fallbackDate,
    sleepScore,
    levelText: lv.text,
    levelTone: lv.tone,
    totalMinutes: computedTotal,
    totalText: formatMinutesText(computedTotal),
    fallAsleep,
    wakeUp,
    leaveBedCount,
    avgHeartRate: raw.metrics?.avgHeartRate ? Math.round(raw.metrics.avgHeartRate) : undefined,
    avgBreathingRate: raw.metrics?.avgBreathingRate ? Math.round(raw.metrics.avgBreathingRate) : undefined,
    stages,
  };
}

function sourcesOfMember(member: CareMember): number[] {
  const ordered = [...(member.devices ?? [])].sort(
    (a, b) => bedPriority(a) - bedPriority(b) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
  );
  const out = new Set<number>();
  for (const d of ordered) {
    if (d.deviceType !== undefined && SOURCE_BY_DEVICE_TYPE[d.deviceType]) {
      out.add(SOURCE_BY_DEVICE_TYPE[d.deviceType]!);
    }
  }
  return [...out];
}

async function fetchSleepSummary(member: CareMember, date: string): Promise<MobileSleepSummary | null> {
  for (const source of sourcesOfMember(member)) {
    try {
      const r = await api.get<RawSleepReport | null>("/api/health/sleep-report", {
        priority: "low",
        params: { memberId: member.memberId, date, source, windowMinutes: RADAR_SOURCES.has(source) ? 1 : undefined },
      });
      if (r.data) {
        const parsed = normalizeReport(r.data, date);
        if (parsed) return parsed;
      }
    } catch {
      /* 尝试下一个来源 */
    }
  }
  try {
    const r = await api.get<{
      sleepReport?: {
        totalSleepMinutes?: number;
        totalNightSleepMinutes?: number;
        deepSleepMinutes?: number;
        lightSleepMinutes?: number;
        remSleepMinutes?: number;
        awakeMinutes?: number;
        outOfBedMinutes?: number;
        fallAsleepTime?: string;
        wakeUpTime?: string;
        leaveBedCount?: number;
        avgHeartRate?: number;
        avgBreathingRate?: number;
        sleepDetails?: SleepSegment[];
      };
    }>("/api/health/portrait-report", {
      priority: "low",
      params: { memberId: member.memberId, date },
    });
    const sr = r.data?.sleepReport;
    if (sr) {
      return normalizeReport(
        {
          reportDate: date,
          fallAsleepTime: sr.fallAsleepTime,
          wakeUpTime: sr.wakeUpTime,
          sleepSummary: sr,
          metrics: {
            leaveBedCount: sr.leaveBedCount,
            avgHeartRate: sr.avgHeartRate,
            avgBreathingRate: sr.avgBreathingRate,
          },
          sleepDetails: sr.sleepDetails,
        },
        date,
      );
    }
  } catch {
    /* 兜底失败返回空 */
  }
  return null;
}

export function peekMemberSleepSummary(orgId: string, memberId: string, date = formatPlatformDate()): MobileSleepSummary | null | undefined {
  const hit = sleepCache.get(`${orgId}|${memberId}|${date}`);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  return undefined;
}

export function getMemberSleepSummary(
  orgId: string,
  member: CareMember,
  force = false,
  date = formatPlatformDate(),
): Promise<MobileSleepSummary | null> {
  const key = `${orgId}|${member.memberId}|${date}`;
  if (!force) {
    const hit = sleepCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return Promise.resolve(hit.data);
  }
  const running = sleepInflight.get(key);
  if (running) return running;
  const p = fetchSleepSummary(member, date)
    .then((data) => {
      sleepCache.set(key, { at: Date.now(), data });
      return data;
    })
    .finally(() => {
      sleepInflight.delete(key);
    });
  sleepInflight.set(key, p);
  return p;
}

export function clearSleepSummaryCache() {
  sleepCache.clear();
  sleepInflight.clear();
}

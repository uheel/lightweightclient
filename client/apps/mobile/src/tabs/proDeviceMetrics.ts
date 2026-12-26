import {
  ALARM_POSTURES,
  BED_POSTURES,
  freshVitals,
  LIVE_STALE_MS,
  POSTURE,
  type LiveData,
} from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";

export type DeviceStateCls = "alarm" | "bed" | "ok" | "empty" | "online" | "offline";
export type SleepStageKind = "deep" | "light" | "awake";

export interface DeviceTelemetry {
  online: boolean;
  stateCls: DeviceStateCls;
  badgeText: string;
  isAlarm: boolean;
  isBed: boolean;
  isActive: boolean;
  priority: number;
  /** 实时心率 (bpm)，60s 无新体征自动清空 */
  heartRate?: number;
  /** 实时呼吸 (rpm)，60s 无新体征自动清空 */
  respiratoryRate?: number;
  /** 呼吸/生命体征异常提示：呼吸暂停(bad) / 呼吸偏快 / 呼吸偏慢 / 体征弱(warn) */
  breathIssue?: { text: string; level: "bad" | "warn" };
  /** 有人 / 无人 / 信号弱 / 离线 / 未上报 */
  presence: {
    kind: "present" | "empty" | "weak" | "offline" | "unknown";
    label: string;
    targets?: number;
  };
  /** 在床 / 离床（可附离床时长） / 未知 */
  bed: {
    kind: "in" | "out" | "unknown";
    label: string;
    duration?: string;
  };
  /** 人员姿态（跌倒、床上坐起、在床、行走、坐、静止等） */
  posture: {
    label?: string;
    alarm: boolean;
  };
  /** 睡眠状态：仅在床时展示（1 浅睡 / 2 深睡 / 3 清醒），离床或离线不残留历史值 */
  sleep: {
    kind?: SleepStageKind;
    label?: string;
  };
}

const SLEEP_MAP: Record<number, { kind: SleepStageKind; label: string }> = {
  1: { kind: "light", label: "浅睡" },
  2: { kind: "deep", label: "深睡" },
  3: { kind: "awake", label: "清醒" },
};

function hasReportedVitals(live?: LiveData): boolean {
  return !!live && (live.vitalsAt !== undefined || live.sleepStatus !== undefined || live.breathStatus !== undefined);
}

export function formatShortDuration(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms < 60_000) return undefined;
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}分`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours >= 24) return `${Math.floor(hours / 24)}天`;
  return rem > 0 ? `${hours}时${rem}分` : `${hours}小时`;
}

/**
 * 推导运维端单台雷达的完整实时状态与 6 项遥测维度：
 * 呼吸、心率、有人/无人、在床/离床、人员姿态、清醒/深睡/浅睡。
 */
export function deriveDeviceTelemetry(
  radar: Pick<Radar, "isOnline">,
  live: LiveData | undefined,
  now: number,
): DeviceTelemetry {
  const online = live?.online ?? radar.isOnline;
  const liveFresh = !!live && online && Math.max(now, live.updatedAt) - live.updatedAt <= LIVE_STALE_MS;

  if (!online) {
    return {
      online: false,
      stateCls: "offline",
      badgeText: "离线",
      isAlarm: false,
      isBed: false,
      isActive: false,
      priority: 5,
      presence: { kind: "offline", label: "离线" },
      bed: { kind: "unknown", label: "—" },
      posture: { alarm: false },
      sleep: {},
    };
  }

  const vitals = freshVitals(live, now);
  const hasFall = !!live?.fall;
  const isAlarmPosture = live?.posture !== undefined && ALARM_POSTURES.has(live.posture);
  const isBreathPause = vitals.active && live?.breathStatus === 3;
  const isAlarm = hasFall || isAlarmPosture || isBreathPause;

  const isBed =
    vitals.active || (live?.posture !== undefined && BED_POSTURES.has(live.posture));

  const breathIssue: DeviceTelemetry["breathIssue"] = vitals.active
    ? live?.breathStatus === 3
      ? { text: "呼吸暂停", level: "bad" }
      : live?.lifeStatus === 3
        ? { text: "体征弱", level: "warn" }
        : live?.breathStatus === 2
          ? { text: "呼吸偏快", level: "warn" }
          : live?.breathStatus === 1
            ? { text: "呼吸偏慢", level: "warn" }
            : undefined
    : undefined;

  // 1. 有人 / 无人
  const targets = live?.targets !== undefined && live.targets > 0 ? live.targets : undefined;
  let presence: DeviceTelemetry["presence"];
  if (live?.presence === 2 && !vitals.active && !isBed && !isAlarm) {
    presence = { kind: "weak", label: "信号弱" };
  } else if (
    live?.presence === 1 ||
    vitals.active ||
    isBed ||
    isAlarm ||
    (targets !== undefined && targets > 0)
  ) {
    presence = { kind: "present", label: "有人", targets };
  } else if (live?.presence === 0) {
    presence = { kind: "empty", label: "无人" };
  } else {
    presence = { kind: "unknown", label: "—" };
  }

  // 2. 在床 / 离床
  let bed: DeviceTelemetry["bed"];
  const t = live ? Math.max(now, live.updatedAt) : now;
  if (isBed) {
    const inDur =
      live?.inBedMinutes !== undefined && live.inBedMinutes > 0
        ? formatShortDuration(live.inBedMinutes * 60_000)
        : undefined;
    bed = { kind: "in", label: "在床", duration: inDur };
  } else if (
    liveFresh &&
    (live?.presence === 0 ||
      live?.posture !== undefined ||
      hasFall ||
      hasReportedVitals(live) ||
      (live?.outOfBedMinutes !== undefined && live.outOfBedMinutes > 0))
  ) {
    const awayMs =
      live?.outOfBedMinutes !== undefined && live.outOfBedMinutes > 0
        ? live.outOfBedMinutes * 60_000
        : live?.vitalsAt !== undefined
          ? t - live.vitalsAt
          : undefined;
    bed = {
      kind: "out",
      label: "离床",
      duration: awayMs !== undefined ? formatShortDuration(awayMs) : undefined,
    };
  } else {
    bed = { kind: "unknown", label: "—" };
  }

  // 3. 人员姿态
  let postureLabel: string | undefined;
  if (hasFall && !isAlarmPosture) {
    postureLabel = "跌倒";
  } else if (live?.posture !== undefined && (presence.kind !== "empty" || isAlarmPosture || isBed)) {
    postureLabel = POSTURE[live.posture];
  } else if (isBed) {
    postureLabel = "在床";
  }
  const posture: DeviceTelemetry["posture"] = {
    label: postureLabel,
    alarm: hasFall || isAlarmPosture,
  };

  // 4. 睡眠状态（仅在床时展示，避免离床/无人残留历史睡眠状态）
  const sleepEntry = isBed && live?.sleepStatus !== undefined ? SLEEP_MAP[live.sleepStatus] : undefined;
  const sleep: DeviceTelemetry["sleep"] = sleepEntry ? { ...sleepEntry } : {};

  // 5. 聚合主状态与排序权重
  const isActive = isAlarm || isBed || presence.kind === "present";
  const stateCls: DeviceStateCls = isAlarm
    ? "alarm"
    : isBed
      ? "bed"
      : presence.kind === "present"
        ? "ok"
        : presence.kind === "empty"
          ? "empty"
          : "online";

  const badgeText = isAlarm
    ? isBreathPause
      ? "呼吸暂停"
      : postureLabel ?? "告警"
    : isBed
      ? live?.posture === 9
        ? "床上坐起"
        : "在床"
      : presence.kind === "present"
        ? postureLabel ?? "有人"
        : presence.kind === "empty"
          ? "无人"
          : presence.kind === "weak"
            ? "信号弱"
            : "在线";

  const priority = isAlarm
    ? 0
    : isBed
      ? 1
      : presence.kind === "present"
        ? 2
        : presence.kind === "empty"
          ? 4
          : 3;

  return {
    online: true,
    stateCls,
    badgeText,
    isAlarm,
    isBed,
    isActive,
    priority,
    heartRate: vitals.heartRate,
    respiratoryRate: vitals.respiratoryRate,
    breathIssue,
    presence,
    bed,
    posture,
    sleep,
  };
}

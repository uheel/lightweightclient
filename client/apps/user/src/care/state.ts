import { ALARM_POSTURES, LIVE_STALE_MS, parsePlatformTime, POSTURE } from "@radar/core";
import type { CareAlert, Member } from "./api";
import type { MemberLive } from "./devices";

/**
 * 把设备的实时数据翻译成护理人员看得懂的一句话状态。
 * 用户端不出现"设备 / 离线 / SN"这类词：设备离线说成"暂停监测"。
 */
export type CareTone = "alert" | "warn" | "bed" | "active" | "idle" | "unknown";

export interface CareState {
  text: string;
  tone: CareTone;
  /** 次要说明，例如区域、"已持续 12 分钟" */
  detail?: string;
}

/** 超过这个时间没有任何数据，就认为状态未知（与运维端判断设备离线用同一个值） */
const STALE_MS = LIVE_STALE_MS;
/** 最近这么久内测到过心率或呼吸，就算在床（设备约每 2 秒报一次，偶尔会断几十秒） */
const IN_BED_MS = 60 * 1000;

/** live 是几台设备合成后的一份（care/devices.ts mergeLive）；where 是人现在在哪台设备那边（卫生间等），只有几台设备装在不同地方时才有 */
export function careState(member: Member, live: MemberLive | undefined, alert: CareAlert | undefined, now: number): CareState {
  if (alert) return { text: alert.alertTypeName, tone: "alert", detail: sinceText(alert.createdAt, now) };

  const anyOnline = member.devices?.some((d) => d.isOnline);
  if (!live || now - live.updatedAt > STALE_MS) {
    if (live?.online === false || (!live && member.devices?.length && !anyOnline)) {
      return { text: "暂停监测", tone: "unknown", detail: "暂时收不到这位长者的数据" };
    }
    return { text: "等待数据", tone: "unknown" };
  }
  if (live.online === false) return { text: "暂停监测", tone: "unknown", detail: "暂时收不到这位长者的数据" };

  // 不显示区域名：设备报的是最近一次进入的区域（例如从门进来后一直报"门"），不是当前位置，见 LiveData.areaName
  const at = live.where ? `在${live.where}` : undefined;
  if (live.posture !== undefined && ALARM_POSTURES.has(live.posture)) {
    return { text: POSTURE[live.posture], tone: "alert", detail: at };
  }
  if (live.fall) return { text: "疑似跌倒", tone: "alert", detail: at };
  if (live.lifeStatus === 3) return { text: "生命体征弱", tone: "warn", detail: "请留意" };
  if (live.breathStatus === 3) return { text: "呼吸暂停", tone: "alert" };

  // 在床：最近 1 分钟内测到过心率或呼吸（人在床上设备一定测得到，离开后就没有；不看姿态，翻身、坐起时姿态常报成坐 / 静止）
  const t = Math.max(now, live.updatedAt);
  const inBed = live.vitalsAt !== undefined && t - live.vitalsAt <= IN_BED_MS;
  // 房间里不止一个人时提示一下（姿态取的是在床上那个人，见 parseDeviceData）
  const others = (live.targets ?? 0) > 1 ? `房间内 ${live.targets} 人` : undefined;
  if (inBed) {
    // 睡着只看设备的睡眠状态（1 浅睡，2 深睡）；醒着再按姿态说清楚在床上做什么
    if (live.sleepStatus === 1 || live.sleepStatus === 2)
      return { text: "在床睡觉", tone: "bed", detail: [live.sleepStatus === 2 ? "深睡" : "浅睡", others].filter(Boolean).join(" · ") };
    const p = live.posture;
    const text =
      p === 9 ? "床上坐起" : p === 3 ? "在床坐着" : p === 0 || p === 4 ? "在床静止" : p === 6 ? "在床躺着" : p === 1 ? "在床活动" : "在床";
    return { text, tone: "bed", detail: [live.sleepStatus === 3 ? "醒着" : undefined, others].filter(Boolean).join(" · ") || undefined };
  }
  // 能测心率呼吸的设备、最近没测到：不在床上
  const vitalsDevice = live.vitalsAt !== undefined || live.sleepStatus !== undefined;

  if (live.posture !== undefined && live.presence !== 0) {
    const p = live.posture;
    // 只有轨迹、没有心率呼吸的设备，才用姿态判断在床
    if (!vitalsDevice && (p === 6 || p === 9)) return { text: p === 9 ? "床上坐起" : "在床", tone: "bed" };
    if (p === 1) return { text: "走动中", tone: "active", detail: at };
    if (p === 3) return { text: "坐着", tone: "active", detail: at };
    return { text: at ? "静止" : "房间内静止", tone: "active", detail: at };
  }

  if (vitalsDevice) {
    const m = live.outOfBedMinutes;
    if (m !== undefined && m >= 15) return { text: "离床", tone: "warn", detail: `已 ${durationText(m)}` };
    if (live.presence === 1) return { text: "离床", tone: "idle", detail: at ?? "在房间内" };
    return { text: "离床", tone: "idle", detail: m ? `已 ${durationText(m)}` : undefined };
  }

  if (live.presence === 0) return { text: "不在房间", tone: "idle" };
  if (live.presence === 2) return { text: "信号弱", tone: "warn", detail: "请留意" };
  if (live.presence === 1) return { text: at ? at : "在房间", tone: "active" };
  return { text: "等待数据", tone: "unknown" };
}

export function durationText(minutes: number) {
  if (minutes < 60) return `${Math.round(minutes)} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

export function sinceText(time: string, now: number) {
  const t = parsePlatformTime(time);
  if (Number.isNaN(t)) return time;
  const min = Math.max(0, (now - t) / 60000);
  if (min < 1) return "刚刚";
  if (min < 60 * 24) return `${durationText(min)}前`;
  return time.slice(5, 16);
}

export const TONE_STYLE: Record<CareTone, { color: string; bg: string; border: string }> = {
  alert: { color: "#B4232A", bg: "#FDECEC", border: "#F3B5B8" },
  warn: { color: "#9A5B00", bg: "#FFF4E0", border: "#F0D29A" },
  bed: { color: "#3B4FD8", bg: "#EEF1FF", border: "#E8EAF2" },
  active: { color: "#17794A", bg: "#E8F6EE", border: "#E8EAF2" },
  idle: { color: "#5B6078", bg: "#F1F2F7", border: "#E8EAF2" },
  unknown: { color: "#8A8FA8", bg: "#F6F7FB", border: "#E8EAF2" },
};

export function alertLocation(a: CareAlert) {
  return [a.buildingName, a.floorName, a.roomName].filter(Boolean).join(" · ");
}

/** 告警的一句话描述：谁 · 在哪 */
export function alertWhere(a: CareAlert) {
  const who = a.members?.map((m) => m.realName).join("、");
  return [who, alertLocation(a)].filter(Boolean).join(" · ") || "位置未配置";
}

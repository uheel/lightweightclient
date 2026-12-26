import { ALARM_POSTURES, BED_POSTURES, freshVitals, LIVE_STALE_MS, POSTURE, type LiveData } from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import type { Room } from "@radar/setup/api/room";
import { isUrgentAlert, type MobileAlert } from "../alerts/api";
import type { CareMember } from "../cache/dataCache";

export type RoomBadgeKind = "alarm" | "bed" | "ok" | "online" | "empty" | "offline";

export interface CareRoomDevice {
  radar: Radar;
  /** 友好区域/设备标签（多设备房间显示如「卧室」「卫生间」） */
  areaLabel: string;
  qlWorkingType?: number;
  live?: LiveData;
  online: boolean;
}

export interface CareRoom {
  /** 房间 ID（未绑房间时以 unbound:<deviceId> 兜底） */
  id: string;
  roomId?: string;
  roomName: string;
  buildingName?: string;
  floorName?: string;
  placeText: string;
  room?: Room;
  devices: CareRoomDevice[];
  members: CareMember[];
  /** 房间聚合后的实时状态 */
  online: boolean;
  onlineCount: number;
  isAlarm: boolean;
  isBed: boolean;
  presence?: number;
  posture?: number;
  targets?: number;
  /** 多设备房间且区域名不同时，展示人当前所在区域 */
  where?: string;
  vitals: { heartRate?: number; respiratoryRate?: number; active: boolean };
  badgeText: string;
  badgeCls: RoomBadgeKind;
  summary: string;
  /** 排序权重：0 异常/紧急告警 < 1 在床 < 2 有人活动 < 3 在线守护 < 4 房间无人 < 5 未连网 */
  priority: number;
  pendingAlerts: MobileAlert[];
  urgentAlertCount: number;
  recentAlerts: MobileAlert[];
}

const IN_BED_MS = 60_000;
const ALARM_HOLD_MS = 60_000;

/** 越小越偏向卧室/看床雷达：床位监护(15)/呼吸睡眠(11)/Ultra呼吸睡眠(12)排前，跌倒(7/13)排后 */
export function bedPriority(d: { deviceType?: number; qlWorkingType?: number }): number {
  if (d.qlWorkingType === 15 || d.qlWorkingType === 11 || d.deviceType === 12) return 0;
  if (d.qlWorkingType === 7 || d.deviceType === 13) return 2;
  return 1;
}

const hasVitalsFields = (l: LiveData) =>
  l.vitalsAt !== undefined || l.sleepStatus !== undefined || l.breathStatus !== undefined;

function mergeRoomLive(devices: CareRoomDevice[], now: number): {
  online: boolean;
  onlineCount: number;
  live?: LiveData;
  where?: string;
} {
  const onlineList = devices.filter((x) => x.online);
  const onlineCount = onlineList.length;
  const withLive = devices.filter((x): x is CareRoomDevice & { live: LiveData } => !!x.live);
  if (!withLive.length) {
    return { online: onlineCount > 0, onlineCount };
  }
  if (withLive.length === 1) {
    const only = withLive[0]!;
    return { online: onlineCount > 0, onlineCount, live: only.live };
  }

  const t = (l: LiveData) => Math.max(now, l.updatedAt);
  const fresh = withLive.filter(({ live }) => t(live) - live.updatedAt <= LIVE_STALE_MS && live.online !== false);
  const updatedAt = Math.max(...withLive.map(({ live }) => live.updatedAt));
  const base: LiveData = { updatedAt, online: onlineCount > 0 };
  if (!fresh.length) {
    return { online: onlineCount > 0, onlineCount, live: base };
  }

  // 1. 体征：优先取最近测到有效心率/呼吸的那台；否则取最偏向看床的那台
  const withVitals = fresh.filter(({ live }) => hasVitalsFields(live));
  const measured = withVitals
    .filter(({ live }) => live.vitalsAt !== undefined)
    .sort((a, b) => b.live.vitalsAt! - a.live.vitalsAt!);
  const vitalsOf =
    measured[0] ??
    [...withVitals].sort(
      (a, b) =>
        bedPriority({ deviceType: a.radar.deviceType, qlWorkingType: a.qlWorkingType }) -
        bedPriority({ deviceType: b.radar.deviceType, qlWorkingType: b.qlWorkingType }),
    )[0];

  if (vitalsOf) {
    const l = vitalsOf.live;
    Object.assign(base, {
      heartRate: l.heartRate,
      respiratoryRate: l.respiratoryRate,
      breathStatus: l.breathStatus,
      lifeStatus: l.lifeStatus,
      sleepStatus: l.sleepStatus,
      vitalsAt: l.vitalsAt,
      inBedMinutes: l.inBedMinutes,
      outOfBedMinutes: l.outOfBedMinutes,
    });
  }

  // 2. 人在哪：告警姿态 > 在床（最近60秒有体征）> 最近报「有人」的那台
  const present = fresh.filter(({ live }) => live.presence !== 0 && live.seenAt !== undefined);
  const alarmDev = present
    .filter(
      ({ live }) =>
        (live.fall || (live.posture !== undefined && ALARM_POSTURES.has(live.posture))) &&
        t(live) - (live.seenAt ?? 0) <= ALARM_HOLD_MS,
    )
    .sort((a, b) => (b.live.seenAt ?? 0) - (a.live.seenAt ?? 0))[0];
  const inBedDev =
    vitalsOf && vitalsOf.live.vitalsAt !== undefined && t(vitalsOf.live) - vitalsOf.live.vitalsAt <= IN_BED_MS
      ? vitalsOf
      : undefined;
  const activeDev = alarmDev ?? inBedDev ?? [...present].sort((a, b) => (b.live.seenAt ?? 0) - (a.live.seenAt ?? 0))[0];

  let where: string | undefined;
  if (activeDev) {
    const l = activeDev.live;
    Object.assign(base, {
      presence: l.presence ?? 1,
      posture: l.posture,
      targets: l.targets,
      areaName: l.areaName,
      fall: l.fall,
      seenAt: l.seenAt,
    });
    const uniqueAreas = new Set(devices.map((d) => d.areaLabel).filter(Boolean));
    if (uniqueAreas.size > 1 && activeDev.areaLabel) {
      where = activeDev.areaLabel;
    }
  } else if (fresh.some(({ live }) => live.presence === 0)) {
    base.presence = 0;
  }

  return { online: onlineCount > 0, onlineCount, live: base, where };
}

function alertMatchesRoom(a: MobileAlert, roomId: string | undefined, roomName: string, deviceNames: string[]): boolean {
  if (roomId && a.roomId && a.roomId === roomId) return true;
  if (a.roomName && roomName && a.roomName === roomName) return true;
  if (a.roomName && deviceNames.some((n) => n === a.roomName)) return true;
  return false;
}

export function buildCareRooms({
  radars,
  rooms,
  members,
  liveMap,
  pendingAlerts,
  recentAlerts,
  now,
}: {
  radars: Radar[];
  rooms: Room[];
  members: CareMember[];
  liveMap: Record<string, LiveData>;
  pendingAlerts: MobileAlert[];
  recentAlerts: MobileAlert[];
  now: number;
}): CareRoom[] {
  const roomById = new Map(rooms.map((r) => [r.id, r]));

  // 按 deviceId / sn 反查长者与设备附加元信息（安装区域名、工作模式）
  const memberBySn = new Map<string, CareMember[]>();
  const devMetaBySn = new Map<string, { rangeName?: string; qlWorkingType?: number }>();
  for (const m of members) {
    for (const d of m.devices ?? []) {
      if (!d.sn) continue;
      const list = memberBySn.get(d.sn) ?? [];
      if (!list.some((x) => x.memberId === m.memberId)) list.push(m);
      memberBySn.set(d.sn, list);
      if (!devMetaBySn.has(d.sn)) {
        devMetaBySn.set(d.sn, { rangeName: d.rangeName, qlWorkingType: d.qlWorkingType });
      }
    }
  }

  // 将有效雷达按房间归组
  const groups = new Map<string, { roomId?: string; radars: Radar[] }>();
  for (const d of radars) {
    if (d.isDisabled) continue;
    const key = d.roomId || `unbound:${d.id}`;
    const g = groups.get(key) ?? { roomId: d.roomId, radars: [] };
    g.radars.push(d);
    groups.set(key, g);
  }

  const out: CareRoom[] = [];
  for (const [id, g] of groups) {
    const room = g.roomId ? roomById.get(g.roomId) : undefined;
    const roomName = room?.roomName || g.radars[0]?.roomName || g.radars[0]?.deviceName || "未命名房间";
    const buildingName = room?.buildingName;
    const floorName = room?.floorName;
    const placeText = [buildingName, floorName].filter(Boolean).join(" · ");

    const devices: CareRoomDevice[] = g.radars
      .map((r) => {
        const meta = devMetaBySn.get(r.sn);
        const live = liveMap[r.sn];
        const online = live?.online ?? r.isOnline;
        const areaLabel = meta?.rangeName || r.deviceName || `雷达 …${r.sn.slice(-4)}`;
        return {
          radar: r,
          areaLabel,
          qlWorkingType: meta?.qlWorkingType,
          live,
          online,
        };
      })
      .sort(
        (a, b) =>
          bedPriority({ deviceType: a.radar.deviceType, qlWorkingType: a.qlWorkingType }) -
            bedPriority({ deviceType: b.radar.deviceType, qlWorkingType: b.qlWorkingType }) ||
          a.areaLabel.localeCompare(b.areaLabel, "zh-CN", { numeric: true }),
      );

    // 汇总入住长者（优先 member-panoramic，兜底雷达上的 realName/memberId）
    const roomMembers: CareMember[] = [];
    const seenMember = new Set<string>();
    for (const dev of devices) {
      for (const m of memberBySn.get(dev.radar.sn) ?? []) {
        if (!seenMember.has(m.memberId)) {
          seenMember.add(m.memberId);
          roomMembers.push(m);
        }
      }
    }
    if (!roomMembers.length) {
      for (const dev of devices) {
        if (dev.radar.memberId && dev.radar.realName && !seenMember.has(dev.radar.memberId)) {
          seenMember.add(dev.radar.memberId);
          roomMembers.push({
            memberId: dev.radar.memberId,
            realName: dev.radar.realName,
            devices: [{ deviceId: dev.radar.id, sn: dev.radar.sn, deviceType: dev.radar.deviceType }],
          });
        }
      }
    }

    const merged = mergeRoomLive(devices, now);
    const live = merged.live;
    const vitals = merged.online ? freshVitals(live, now) : { active: false };
    const isAlarmPosture =
      merged.online && (!!live?.fall || (live?.posture !== undefined && ALARM_POSTURES.has(live.posture)));
    const isBed = merged.online && (vitals.active || (live?.posture !== undefined && BED_POSTURES.has(live.posture)));

    const devNames = devices.map((x) => x.radar.deviceName).filter(Boolean);
    const roomPending = pendingAlerts.filter((a) => alertMatchesRoom(a, g.roomId, roomName, devNames));
    const roomRecent = recentAlerts.filter((a) => alertMatchesRoom(a, g.roomId, roomName, devNames));
    const urgentAlertCount = roomPending.filter(isUrgentAlert).length;
    const isAlarm = isAlarmPosture || urgentAlertCount > 0;

    let badgeText = "守护中";
    let badgeCls: RoomBadgeKind = "online";
    let summary = "设备在线守护中，状态正常";
    let priority = 3;

    if (!merged.online) {
      badgeText = "未连网";
      badgeCls = "offline";
      summary = "房间设备暂未连网，请检查电源或网络";
      priority = 5;
    } else if (isAlarmPosture) {
      badgeText = live?.posture !== undefined ? POSTURE[live.posture] ?? "需要关注" : "异常提醒";
      badgeCls = "alarm";
      summary = merged.where
        ? `在${merged.where}检测到异常姿态，请尽快确认`
        : "检测到异常姿态提醒，请尽快确认房间情况";
      priority = 0;
    } else if (urgentAlertCount > 0) {
      badgeText = roomPending.find(isUrgentAlert)?.alertTypeName || "紧急提醒";
      badgeCls = "alarm";
      summary = `有 ${urgentAlertCount} 条紧急提醒待处理`;
      priority = 0;
    } else if (isBed) {
      badgeText = live?.posture === 9 ? "床上坐起" : "在床安睡";
      badgeCls = "bed";
      summary =
        vitals.heartRate || vitals.respiratoryRate
          ? "心率与呼吸监测平稳，一切安稳"
          : "当前正在床上休息，状态平稳";
      priority = 1;
    } else if (live?.presence === 1) {
      badgeText = live.posture !== undefined ? POSTURE[live.posture] ?? "有人活动" : "有人活动";
      badgeCls = "ok";
      summary = merged.where ? `当前在${merged.where}正常活动` : "检测到房间内有人正常活动";
      priority = 2;
    } else if (live?.presence === 0) {
      badgeText = "房间无人";
      badgeCls = "empty";
      summary = "设备在线守护中，当前房间无人";
      priority = 4;
    } else if (roomPending.length > 0) {
      badgeText = "待处理";
      badgeCls = "alarm";
      summary = `有 ${roomPending.length} 条提醒待确认`;
      priority = 0;
    }

    out.push({
      id,
      roomId: g.roomId,
      roomName,
      buildingName,
      floorName,
      placeText,
      room,
      devices,
      members: roomMembers,
      online: merged.online,
      onlineCount: merged.onlineCount,
      isAlarm,
      isBed,
      presence: live?.presence,
      posture: live?.posture,
      targets: live?.targets,
      where: merged.where,
      vitals,
      badgeText,
      badgeCls,
      summary,
      priority,
      pendingAlerts: roomPending,
      urgentAlertCount,
      recentAlerts: roomRecent,
    });
  }

  return out.sort(
    (a, b) =>
      a.priority - b.priority ||
      (a.room?.buildingSortOrder ?? 0) - (b.room?.buildingSortOrder ?? 0) ||
      (a.room?.floorNumber ?? 0) - (b.room?.floorNumber ?? 0) ||
      (a.room?.sortOrder ?? 0) - (b.room?.sortOrder ?? 0) ||
      a.roomName.localeCompare(b.roomName, "zh-CN", { numeric: true }),
  );
}

/** 根据告警反查目标房间 */
export function findRoomForAlert(rooms: CareRoom[], alert: MobileAlert): CareRoom | undefined {
  return (
    (alert.roomId && rooms.find((r) => r.roomId === alert.roomId)) ||
    (alert.roomName && rooms.find((r) => r.roomName === alert.roomName)) ||
    (alert.roomName &&
      rooms.find(
        (r) =>
          r.roomName.includes(alert.roomName!) ||
          r.devices.some((d) => d.radar.deviceName?.includes(alert.roomName!)),
      )) ||
    undefined
  );
}

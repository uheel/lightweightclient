import {
  api,
  formatPlatformDate,
  formatPlatformHM,
  formatPlatformMDHM,
  parsePlatformTime,
  platformNow,
} from "@radar/core/runtime";

/** 手机端联动告警模型（与平台 /api/alert/pages 及桌面关怀端保持字段一致） */
export interface MobileAlert {
  id: string;
  alertTypeName: string;
  alertTypeColor?: string;
  /** 1 未处理，2 已处理 */
  alertStatus: number;
  alertTypeGroup?: number;
  buildingName?: string;
  floorName?: string;
  roomName?: string;
  roomId?: string;
  createdAt: string;
  processAt?: string;
  alertProcessTypeName?: string;
  processingResults?: string;
  processByUserName?: string;
  members?: { memberId: string; realName: string; age?: number; gender?: number }[];
}

export interface ProcessTypeOption {
  label: string;
  value: string;
}

/** 仅订阅需要人关注的联动/场景告警：1 场景、2 事件、4 紧急求助（排除 3 离线 / 5 安装姿态以免淹没真告警） */
const ALERT_GROUPS = [1, 2, 4];

const URGENT_RE = /跌倒|求助|SOS|呼吸|心率异常|水浸|烟感|燃气|滞留/i;

export function isUrgentAlert(a: Pick<MobileAlert, "alertTypeName" | "alertTypeGroup">): boolean {
  if (a.alertTypeGroup === 4) return true;
  return URGENT_RE.test(a.alertTypeName || "");
}

export function alertLocationText(a: Pick<MobileAlert, "buildingName" | "floorName" | "roomName">): string {
  return [a.buildingName, a.floorName, a.roomName].filter(Boolean).join(" · ") || "未配置房间";
}

export function alertShortTime(ts?: string, nowMs = platformNow()): string {
  if (!ts) return "";
  // "YYYY-MM-DD HH:mm:ss" -> "HH:mm"（非当天带 MM-DD，严格按当前机构平台时区判定当天）
  const parsed = parsePlatformTime(ts);
  if (Number.isFinite(parsed)) {
    return formatPlatformDate(parsed) === formatPlatformDate(nowMs)
      ? formatPlatformHM(parsed)
      : formatPlatformMDHM(parsed);
  }
  const today = formatPlatformDate(nowMs);
  if (ts.startsWith(today) && ts.length >= 16) return ts.slice(11, 16);
  if (ts.length >= 16) return ts.slice(5, 16);
  return ts;
}

export function formatAlertAge(ts?: string, nowMs = platformNow()): string {
  if (!ts) return "";
  const parsed = parsePlatformTime(ts);
  if (!Number.isFinite(parsed)) return "";
  const sec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (sec < 60) return `${sec}秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}小时${min % 60 ? `${min % 60}分` : ""}`;
  return `${Math.floor(hr / 24)}天`;
}

/** 拉取待处理联动告警（1 场景 / 2 事件 / 4 紧急求助） */
export async function getPendingAlerts(limit = 30): Promise<{ list: MobileAlert[]; total: number }> {
  const results = await Promise.all(
    ALERT_GROUPS.map((g) =>
      api.get<MobileAlert[]>("/api/alert/pages", {
        priority: "low",
        params: { current: 1, pageSize: limit },
        filter: { alertTypeGroup: g, alertStatus: 1 },
      }),
    ),
  );
  const total = results.reduce((n, r) => n + (r.total ?? 0), 0);
  const list = results
    .flatMap((r, idx) => (r.data ?? []).map((x) => ({ ...x, alertTypeGroup: x.alertTypeGroup ?? ALERT_GROUPS[idx] })))
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .slice(0, limit);
  return { list, total };
}

/** 拉取近期告警记录（含已处理，用于方案 D 时间线展示） */
export async function getRecentAlerts(limit = 20): Promise<MobileAlert[]> {
  const results = await Promise.all(
    ALERT_GROUPS.map((g) =>
      api.get<MobileAlert[]>("/api/alert/pages", {
        priority: "normal",
        params: { current: 1, pageSize: Math.max(10, Math.ceil(limit / 2)) },
        filter: { alertTypeGroup: g },
      }),
    ),
  );
  return results
    .flatMap((r, idx) => (r.data ?? []).map((x) => ({ ...x, alertTypeGroup: x.alertTypeGroup ?? ALERT_GROUPS[idx] })))
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .slice(0, limit);
}

/** 机构自定义的告警处理类型（有效告警 / 误报 / 家属走动等） */
export async function getProcessTypes(): Promise<ProcessTypeOption[]> {
  return (await api.get<ProcessTypeOption[]>("/api/alert-process-type/options")).data ?? [];
}

/** 提交告警处理结果（写回平台，alertStatus 置为 2） */
export async function processAlert(id: string, alertProcessTypeId: string, processingResults: string): Promise<void> {
  await api.put("/api/alert/process", { id, alertProcessTypeId, processingResults });
}

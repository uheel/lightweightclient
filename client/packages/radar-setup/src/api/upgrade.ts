import { api } from "@radar/core/runtime";
import type { CallOptions } from "./roomView";

/** 业务平台设备升级包（GET /api/device-upgrade/pages） */
export interface UpgradePackage {
  id: string;
  upgradeName: string;
  deviceType: number;
  version: string;
  upgradeType: number;
  fileName?: string;
  fileMd5?: string;
  fileSize?: number;
  createdAt?: string;
  createdBy?: string;
}

/** 单台设备在指定升级包下的下发与执行状态（GET /api/device-upgrade/device-pages） */
export interface UpgradeDeviceStatus {
  id: string;
  sn: string;
  deviceName?: string;
  deviceType?: number;
  isOnline?: boolean;
  version?: string;
  firmwareVersion?: string;
  /** 1 下发中 / 等待, 2 成功, 3 失败, 4 超时 */
  issueStatus?: number;
  issueAt?: string;
  finishedAt?: string;
  errorMessage?: string;
}

export interface UpgradeIssueResult {
  successCount: number;
  errorCount: number;
}

export const UPGRADE_TYPE_LABEL: Record<number, string> = {
  1: "镜像 (.img)",
  2: "应用 (.gz)",
  3: "脚本 (.py)",
  4: "固件 (.bin)",
  5: "蓝牙 V2 (.bin)",
  9: "蓝牙 V3 (.bin)",
};

export const ISSUE_STATUS_META: Record<number, { text: string; tone: "info" | "ok" | "err" | "warn" }> = {
  1: { text: "下发中", tone: "info" },
  2: { text: "成功", tone: "ok" },
  3: { text: "失败", tone: "err" },
  4: { text: "超时", tone: "warn" },
};

/** 6/7 为步态传感器升级包，8 为护工手表 APK，均不属于雷达 OTA */
const NON_RADAR_UPGRADE_TYPES = new Set([6, 7, 8]);

export function isRadarUpgradePackage(pkg: Pick<UpgradePackage, "upgradeType">): boolean {
  return !NON_RADAR_UPGRADE_TYPES.has(pkg.upgradeType);
}

/** 判断本地时间是否处于康养夜间静默窗口（默认 22:00–07:00） */
export function isWithinQuietHours(now = new Date(), startHour = 22, endHour = 7): boolean {
  const h = now.getHours();
  if (startHour <= endHour) return h >= startHour && h < endHour;
  return h >= startHour || h < endHour;
}

/** 获取指定雷达型号的业务平台原生升级包列表（按创建时间倒序） */
export async function getUpgradePackages(deviceType?: number, opts?: CallOptions): Promise<UpgradePackage[]> {
  const res = await api.get<UpgradePackage[]>("/api/device-upgrade/pages", {
    ...opts,
    params: { current: 1, pageSize: 200 },
    filter: deviceType !== undefined ? { deviceType } : undefined,
  });
  return (res.data ?? []).filter((pkg) => {
    if (!isRadarUpgradePackage(pkg)) return false;
    if (deviceType !== undefined && pkg.deviceType !== deviceType) return false;
    return true;
  });
}

/** 查询指定升级包下的设备升级状态 */
export async function getUpgradeDeviceStatuses(
  deviceType: number,
  upgradeId: string,
  opts?: CallOptions,
): Promise<UpgradeDeviceStatus[]> {
  const res = await api.get<UpgradeDeviceStatus[]>("/api/device-upgrade/device-pages", {
    ...opts,
    params: { current: 1, pageSize: 500, deviceType, upgradeId },
  });
  return res.data ?? [];
}

/** 调用业务平台原生接口向一台或多台设备触发 OTA 升级 */
export async function issueDeviceUpgrade(
  upgradeId: string,
  deviceIds: string[],
  forceIssue = false,
  opts?: CallOptions,
): Promise<UpgradeIssueResult> {
  const cleanIds = deviceIds.map((x) => x.trim()).filter(Boolean);
  if (!cleanIds.length) throw new Error("请选择至少一台目标设备");
  const res = await api.put<UpgradeIssueResult>(
    "/api/device-upgrade/issue",
    {
      upgradeId,
      deviceId: cleanIds.join(","),
      forceIssue,
    },
    opts,
  );
  return res.data ?? { successCount: 0, errorCount: 0 };
}

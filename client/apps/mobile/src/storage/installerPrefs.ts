import type { ScenePresetKey } from "@radar/setup/setup/presets";

const KEY = "RC_MOBILE_INSTALLER_PREFS";

export interface CachedBtInfo {
  btName?: string;
  btMac?: string;
  deviceType?: number;
  updatedAt: number;
}

export type AppRoleMode = "simple" | "pro";
export type AppThemeMode = "system" | "light" | "dark";

export interface InstallerPrefs {
  /** 首次打开选择的身份模式：simple = 普通用户/家属/护理人员，pro = 安装/运维工程师 */
  roleMode?: AppRoleMode;
  /** 外观模式：跟随系统 / 浅色（岩石蓝灰） / 深色（夜间模式） */
  themeMode: AppThemeMode;
  /** 上次使用的楼栋/楼层（连续装机免重复选） */
  buildingId?: string;
  floorId?: string;
  /** 上次使用的场景预设与装法 */
  preset: ScenePresetKey;
  deviceType: number;
  installType: 0 | 1;
  /** 上次选用的呼叫方式与管理主机 */
  callMode: "none" | "master" | "phone" | "tts";
  callMasterId?: string;
  /** 角度调入 ±2° 绿圈时手机震动提醒 */
  hapticOnAngleOk: boolean;
  /** 角度调入 ±2° 绿圈时播放轻提示音 */
  soundOnAngleOk: boolean;
  /** 「继续配下一台」时自动拉起扫码 */
  autoScanNext: boolean;
  /** 已扫码设备的蓝牙信息缓存（二期原生 BLE 配网直连用） */
  btCache: Record<string, CachedBtInfo>;
}

const DEFAULT_PREFS: InstallerPrefs = {
  themeMode: "system",
  preset: "bedroom",
  deviceType: 6,
  installType: 1,
  callMode: "none",
  hapticOnAngleOk: true,
  soundOnAngleOk: true,
  autoScanNext: true,
  btCache: {},
};

export function loadInstallerPrefs(): InstallerPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<InstallerPrefs>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      btCache: parsed.btCache && typeof parsed.btCache === "object" ? parsed.btCache : {},
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveInstallerPrefs(patch: Partial<InstallerPrefs>): InstallerPrefs {
  const next: InstallerPrefs = { ...loadInstallerPrefs(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* 忽略 */
  }
  return next;
}

export function cacheDeviceBtInfo(sn: string, info: { btName?: string; btMac?: string; deviceType?: number }) {
  if (!sn || (!info.btName && !info.btMac)) return;
  const cur = loadInstallerPrefs();
  const btCache = { ...cur.btCache };
  btCache[sn] = {
    btName: info.btName ?? btCache[sn]?.btName,
    btMac: info.btMac ?? btCache[sn]?.btMac,
    deviceType: info.deviceType ?? btCache[sn]?.deviceType,
    updatedAt: Date.now(),
  };
  // 最多保留最近 60 台
  const entries = Object.entries(btCache)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, 60);
  saveInstallerPrefs({ btCache: Object.fromEntries(entries) });
}

export function setRoleMode(mode: AppRoleMode) {
  return saveInstallerPrefs({ roleMode: mode });
}

export function setThemeMode(mode: AppThemeMode) {
  return saveInstallerPrefs({ themeMode: mode });
}

export function clearInstallerMemory() {
  const cur = loadInstallerPrefs();
  return saveInstallerPrefs({
    buildingId: undefined,
    floorId: undefined,
    callMode: "none",
    callMasterId: undefined,
    preset: "bedroom",
    installType: 1,
    deviceType: cur.deviceType,
  });
}

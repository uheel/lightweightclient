import type {
  EapMethod,
  MqttPresetId,
  Phase2Method,
  WifiSecurityType,
} from "@radar/setup/provisioning";
import type { ScenePresetKey } from "@radar/setup/setup/presets";

const KEY = "RC_MOBILE_INSTALLER_PREFS";

export interface CachedBtInfo {
  btName?: string;
  btMac?: string;
  deviceType?: number;
  updatedAt: number;
}

export interface SavedWifiProfile {
  ssid: string;
  password: string;
  security: WifiSecurityType;
  dhcpEnabled: boolean;
  localIp?: string;
  localNetmask?: string;
  localGateway?: string;
  localDns?: string;
  eapMethod?: EapMethod;
  phase2Method?: Phase2Method;
  identity?: string;
  anonymousIdentity?: string;
  updatedAt: number;
}

export interface SavedMqttPrefs {
  presetId: MqttPresetId;
  server?: string;
  port?: number;
  keepAlive?: number;
  username?: string;
  password?: string;
}

export type AppRoleMode = "simple" | "pro";
export type AppThemeMode = "system" | "light" | "dark";
export type UserHomeViewMode = "card" | "list";
export type ProDevicesLayout = "single" | "double";

export interface InstallerPrefs {
  /** 首次打开选择的身份模式：simple = 普通用户/家属/护理人员，pro = 安装/运维工程师 */
  roleMode?: AppRoleMode;
  /** 外观模式：跟随系统 / 浅色（岩石蓝灰） / 深色（夜间模式） */
  themeMode: AppThemeMode;
  /** 用户端首页展示方式：card = 单房卡片滑动，list = 房间列表 */
  userHomeView: UserHomeViewMode;
  /** 运维端设备列表布局：double = 双列网格（默认），single = 单列详细体征卡 */
  proDevicesLayout: ProDevicesLayout;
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
  /** 已扫码设备的蓝牙信息缓存（原生 BLE 配网直连用） */
  btCache: Record<string, CachedBtInfo>;
  /** 历史使用过的 Wi-Fi 配网配置（连续装机免重复输入，最多保留 8 条） */
  wifiProfiles: SavedWifiProfile[];
  /** 上次使用的 MQTT 服务器配置 */
  mqttPrefs?: SavedMqttPrefs;
}

const DEFAULT_PREFS: InstallerPrefs = {
  themeMode: "system",
  userHomeView: "card",
  proDevicesLayout: "double",
  preset: "bedroom",
  deviceType: 6,
  installType: 1,
  callMode: "none",
  hapticOnAngleOk: true,
  soundOnAngleOk: true,
  autoScanNext: true,
  btCache: {},
  wifiProfiles: [],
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
      wifiProfiles: Array.isArray(parsed.wifiProfiles) ? parsed.wifiProfiles : [],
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

export function getCachedBtInfo(sn?: string): CachedBtInfo | undefined {
  if (!sn) return undefined;
  const cur = loadInstallerPrefs();
  const exact = cur.btCache[sn];
  if (exact) return exact;
  const lower = sn.toLowerCase();
  const hit = Object.entries(cur.btCache).find(([k]) => k.toLowerCase() === lower);
  return hit?.[1];
}

export function saveWifiProfile(profile: Omit<SavedWifiProfile, "updatedAt">): InstallerPrefs {
  const ssid = profile.ssid.trim();
  if (!ssid) return loadInstallerPrefs();
  const cur = loadInstallerPrefs();
  const rest = cur.wifiProfiles.filter((p) => p.ssid !== ssid);
  const next: SavedWifiProfile[] = [{ ...profile, ssid, updatedAt: Date.now() }, ...rest].slice(0, 8);
  return saveInstallerPrefs({ wifiProfiles: next });
}

export function removeWifiProfile(ssid: string): InstallerPrefs {
  const cur = loadInstallerPrefs();
  return saveInstallerPrefs({ wifiProfiles: cur.wifiProfiles.filter((p) => p.ssid !== ssid) });
}

export function saveMqttPrefs(mqttPrefs: SavedMqttPrefs): InstallerPrefs {
  return saveInstallerPrefs({ mqttPrefs });
}

export function setRoleMode(mode: AppRoleMode) {
  return saveInstallerPrefs({ roleMode: mode });
}

export function setThemeMode(mode: AppThemeMode) {
  return saveInstallerPrefs({ themeMode: mode });
}

export function setUserHomeView(mode: UserHomeViewMode) {
  return saveInstallerPrefs({ userHomeView: mode });
}

export function setProDevicesLayout(layout: ProDevicesLayout) {
  return saveInstallerPrefs({ proDevicesLayout: layout });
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

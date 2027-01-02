/**
 * 雷达蓝牙 BLE 配网协议与适配契约（兼容 fhk-netgo / netconfig 硬件协议）。
 *
 * 协议要点（已与官方配网 App 实机协议逐字节对齐）：
 * - GATT Service UUID: 0000ff00-0000-1000-8000-00805f9b34fb
 * - Notify Characteristic UUID: 0000ff01-0000-1000-8000-00805f9b34fb
 * - Write Characteristic UUID:  0000ff02-0000-1000-8000-00805f9b34fb
 * - 连接后先协商 MTU = 512，再发现服务并订阅 Notify；
 * - 配置按单字段 UTF-8 JSON 逐包通过 WriteWithoutResponse 下发：
 *   WIFI_SSID (含中文时转 UTF-8 \xXX 十六进制) -> WIFI_PWD -> MQTT_* ->
 *   Local_DHCP_EN [-> Local_IP/netmask/gateway/DNS] [-> WPA2-企业 EAP 参数] -> Net_config_Done: 1；
 * - 每包写入后等待设备通过 Notify 原样回显对应 JSON（超时 10s，包间间隔 300ms，总超时 60s）。
 */

export const FHK_BLE_SERVICE_UUID = "0000ff00-0000-1000-8000-00805f9b34fb";
export const FHK_BLE_NOTIFY_UUID = "0000ff01-0000-1000-8000-00805f9b34fb";
export const FHK_BLE_WRITE_UUID = "0000ff02-0000-1000-8000-00805f9b34fb";
export const FHK_BLE_MTU = 512;
export const FHK_BLE_NAME_PREFIX = "FHK_";

export const FHK_CONNECT_TIMEOUT_MS = 15_000;
export const FHK_PACKET_TIMEOUT_MS = 10_000;
export const FHK_PACKET_INTERVAL_MS = 300;
export const FHK_TOTAL_TIMEOUT_MS = 60_000;

export const WIFI_PASSWORD_MIN_LENGTH = 8;
export const WIFI_PASSWORD_MAX_BYTES = 63;

export type WifiSecurityType = "WPA2-个人" | "WPA2-企业";
export type WifiApSecurityHint = "open" | "wpa2" | "wpa3_only" | "enterprise" | "wep" | "unknown";
export type EapMethod = "PEAP" | "TTLS" | "TLS" | "MD5";
export type Phase2Method = "" | "auth=MSCHAPV2" | "auth=GTC" | "auth=PAP" | "auth=CHAP";

export const WIFI_SECURITY_OPTIONS: readonly WifiSecurityType[] = ["WPA2-个人", "WPA2-企业"];
export const EAP_METHOD_OPTIONS: readonly EapMethod[] = ["PEAP", "TTLS", "TLS", "MD5"];
export const PHASE2_METHOD_OPTIONS: readonly Phase2Method[] = [
  "",
  "auth=MSCHAPV2",
  "auth=GTC",
  "auth=PAP",
  "auth=CHAP",
];

export interface BleProvisioningTarget {
  sn: string;
  deviceType?: number;
  btName?: string;
  btMac?: string;
}

export interface StaticIpConfig {
  ip: string;
  netmask: string;
  gateway: string;
  dns: string;
}

export interface EnterpriseWifiConfig {
  eapMethod: EapMethod;
  phase2Method: Phase2Method;
  identity: string;
  anonymousIdentity?: string;
  eapPassword?: string;
}

export type MqttPresetId = "official" | "preprod" | "test" | "custom";

export interface MqttProvisioningConfig {
  presetId?: MqttPresetId;
  name?: string;
  server: string;
  port: number;
  keepAlive?: number;
  username?: string;
  password?: string;
  /** 是否为内置官方配置（界面与日志脱敏，不展示明文账号密码） */
  isBuiltIn?: boolean;
}

export interface WifiCredentials {
  ssid: string;
  password: string;
  security?: WifiSecurityType;
  dhcpEnabled?: boolean;
  staticIp?: StaticIpConfig;
  enterprise?: EnterpriseWifiConfig;
  mqtt?: MqttProvisioningConfig;
}

export type ProvisioningStage =
  | "scanning_ble"
  | "connecting_ble"
  | "sending_wifi"
  | "waiting_network"
  | "done"
  | "error";

export interface ProvisioningPacket {
  key: string;
  label: string;
  /** 实际下发的 UTF-8 JSON 字符串 */
  text: string;
  /** 脱敏后的展示/日志文本 */
  maskedText: string;
  bytes: Uint8Array;
}

export interface ProvisioningProgressEvent {
  stage: ProvisioningStage;
  detail?: string;
  packetIndex?: number;
  packetTotal?: number;
  packetKey?: string;
  packetStatus?: "pending" | "success" | "error";
  rawLine?: string;
}

export type ProvisioningFailureCode =
  | "missing_target"
  | "invalid_params"
  | "ble_unsupported"
  | "ble_permission_denied"
  | "ble_off"
  | "location_off"
  | "ble_scan_failed"
  | "ble_not_found"
  | "ble_connect_timeout"
  | "ble_gatt_133"
  | "ble_gatt_error"
  | "ble_service_missing"
  | "ble_disconnected"
  | "packet_timeout"
  | "total_timeout"
  | "firmware_error"
  | "unknown";

export interface ProvisioningResult {
  ok: boolean;
  message?: string;
  packetCount?: number;
  cancelled?: boolean;
  failureCode?: ProvisioningFailureCode;
  failedPacketKey?: string;
  gattStatus?: number;
  /** 最后一个包 Net_config_Done 发出后雷达极速重启断开蓝牙 */
  rebootDisconnect?: boolean;
  /** 设备在 Notify 通道返回的非回显原始报文（用于排查或未来固件错误码解析） */
  unmatchedReplies?: string[];
}

export interface NearbyBleDevice {
  /** Android 下为冒号分隔 MAC 地址，iOS 下为外设 UUID */
  id: string;
  name?: string;
  mac?: string;
  rssi?: number;
  matchesService?: boolean;
}

export interface NearbyWifiNetwork {
  ssid: string;
  level?: number;
  frequency?: number;
  /** 仅存在 5GHz 频段（无同名 2.4GHz AP） */
  is5G?: boolean;
  /** 附近是否扫到同名 2.4GHz AP */
  has24G?: boolean;
  /** 附近是否扫到同名 5GHz AP */
  has5G?: boolean;
  capabilities?: string;
  securityHint?: WifiApSecurityHint;
}

export interface BleAdapterStatus {
  supported: boolean;
  bluetoothEnabled: boolean;
  permissionsGranted: boolean;
  /** Android 系统定位服务开关状态（Android 11 及以下 BLE 扫描及所有版本 Wi-Fi 扫描均依赖） */
  locationEnabled?: boolean;
  androidSdk?: number;
}

export interface TcpProbeResult {
  reachable: boolean;
  latencyMs?: number;
  errorType?: "dns" | "timeout" | "refused" | "network" | "local_network_permission";
  error?: string;
}

export interface LocalNetworkPermissionStatus {
  granted: boolean;
  required: boolean;
  androidSdk?: number;
}

export interface ProvisioningAdapter {
  readonly id: string;
  readonly name: string;
  isSupported(): Promise<boolean>;
  getStatus?(): Promise<BleAdapterStatus>;
  requestPermissions?(): Promise<boolean>;
  getLocalNetworkPermissionStatus?(): Promise<LocalNetworkPermissionStatus>;
  requestLocalNetworkPermission?(): Promise<LocalNetworkPermissionStatus>;
  openBluetoothSettings?(): Promise<void>;
  openLocationSettings?(): Promise<void>;
  openAppSettings?(): Promise<void>;
  scanNearbyDevices?(
    onDevice: (device: NearbyBleDevice) => void,
    options?: { timeoutMs?: number; namePrefix?: string; showAll?: boolean; onStopped?: () => void },
  ): Promise<() => Promise<void>>;
  scanNearbyWifi?(options?: { silent?: boolean }): Promise<NearbyWifiNetwork[]>;
  probeTcp?(host: string, port: number, timeoutMs?: number): Promise<TcpProbeResult>;
  checkDeviceAdvertising?(
    target: { mac?: string; name?: string },
    timeoutMs?: number,
  ): Promise<{ found: boolean; rssi?: number }>;
  scanAndProvision(
    target: BleProvisioningTarget,
    wifi: WifiCredentials,
    onStage?: (stage: ProvisioningStage, detail?: string, progress?: ProvisioningProgressEvent) => void,
    options?: { signal?: AbortSignal },
  ): Promise<ProvisioningResult>;
}

// ==================== 内置官方 MQTT 配置（与 netconfig 官方 App 一致） ====================

const BUILT_IN_XOR_KEY = "fhk-netconfig";
const BUILT_IN_OFFICIAL_ENC = {
  server: "CxkfWUAMEwwACgoAAQNGCEID",
  port: "V1BTHg==",
  username: "AAAAABwEEAId",
  password: "ATwqfjYjM1UWCDckMRMk",
  keepAlive: "UFg=",
} as const;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8");

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToUtf8(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes);
}

function utf8ToBytes(text: string): Uint8Array {
  return UTF8_ENCODER.encode(text);
}

function decodeBuiltInField(b64: string): string {
  const key = utf8ToBytes(BUILT_IN_XOR_KEY);
  const raw = base64ToBytes(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw[i]! ^ key[i % key.length]!;
  }
  return bytesToUtf8(out);
}

/** 获取官方内置生产环境 MQTT 配置（mqtt.igoodlife.com:1883） */
export function getBuiltInOfficialMqtt(): MqttProvisioningConfig {
  const port = Number(decodeBuiltInField(BUILT_IN_OFFICIAL_ENC.port));
  const keepAlive = Number(decodeBuiltInField(BUILT_IN_OFFICIAL_ENC.keepAlive));
  return {
    presetId: "official",
    name: "固德来官方（生产）",
    server: decodeBuiltInField(BUILT_IN_OFFICIAL_ENC.server),
    port: Number.isFinite(port) && port > 0 ? port : 1883,
    keepAlive: Number.isFinite(keepAlive) && keepAlive > 0 ? keepAlive : 60,
    username: decodeBuiltInField(BUILT_IN_OFFICIAL_ENC.username),
    password: decodeBuiltInField(BUILT_IN_OFFICIAL_ENC.password),
    isBuiltIn: true,
  };
}

export interface MqttPresetOption {
  id: MqttPresetId;
  label: string;
  description: string;
  server: string;
  port: number;
  keepAlive: number;
  isBuiltIn?: boolean;
}

export const MQTT_PRESET_OPTIONS: readonly MqttPresetOption[] = [
  {
    id: "official",
    label: "固德来官方",
    description: "生产云平台内置配置（mqtt.igoodlife.com）",
    server: "mqtt.igoodlife.com",
    port: 1883,
    keepAlive: 60,
    isBuiltIn: true,
  },
  {
    id: "preprod",
    label: "准生产环境",
    description: "preprod-mqtt.igoodlife.com:1883",
    server: "preprod-mqtt.igoodlife.com",
    port: 1883,
    keepAlive: 60,
  },
  {
    id: "test",
    label: "测试环境",
    description: "mqtt.xm430.com:1883",
    server: "mqtt.xm430.com",
    port: 1883,
    keepAlive: 60,
  },
  {
    id: "custom",
    label: "自定义 / 内网",
    description: "私有化部署或自定义 MQTT 服务器",
    server: "",
    port: 1883,
    keepAlive: 60,
  },
];

/** 根据当前登录的平台服务器地址自动推断默认 MQTT 配置 */
export function inferDefaultMqttConfig(platformServerUrl?: string): MqttProvisioningConfig {
  const raw = (platformServerUrl ?? "").trim().toLowerCase();
  if (!raw || raw.includes("rd.igoodlife.com") || raw.includes("global.igoodlife.com")) {
    return getBuiltInOfficialMqtt();
  }
  if (raw.includes("preprod.igoodlife.com")) {
    return {
      presetId: "preprod",
      name: "准生产环境",
      server: "preprod-mqtt.igoodlife.com",
      port: 1883,
      keepAlive: 60,
      username: "",
      password: "",
    };
  }
  if (raw.includes("xm430.com")) {
    return {
      presetId: "test",
      name: "测试环境",
      server: "mqtt.xm430.com",
      port: 1883,
      keepAlive: 60,
      username: "",
      password: "",
    };
  }
  // 私有化内网服务器：提取主机名作为建议 MQTT 地址，保留用户名密码由现场按需填写
  let host = "";
  try {
    host = new URL(platformServerUrl!).hostname;
  } catch {
    host = "";
  }
  return {
    presetId: "custom",
    name: host ? `内网 (${host})` : "自定义服务器",
    server: host,
    port: 1883,
    keepAlive: 60,
    username: "",
    password: "",
  };
}

// ==================== 协议编码 / 解码 / 校验 ====================

const CHINESE_RE = /[\u4e00-\u9fff]/;

/** 检测字符串是否包含中文字符（与官方配网 App 保持一致） */
export function includeChinese(text: string): boolean {
  return CHINESE_RE.test(text);
}

/**
 * 含中文的 Wi-Fi SSID 转为 UTF-8 字节的 `\xXX` 十六进制转义序列。
 * 与官方配网 App `chineseToHex` (`unescape(encodeURI(s))` 逐字节转 `\x<hex>`) 完全一致。
 */
export function encodeChineseSsidToHex(ssid: string): string {
  const bytes = utf8ToBytes(ssid);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += "\\x" + bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/** 从蓝牙广播名（如 FHK_E98A3F95163C）提取冒号分隔的 12 位 MAC 地址 */
export function extractMacFromBleName(name?: string): string | undefined {
  if (!name) return undefined;
  const m = /[0-9A-Fa-f]{12}/.exec(name);
  if (!m) return undefined;
  return m[0].toUpperCase().match(/.{2}/g)!.join(":");
}

const PACKET_LABELS: Record<string, string> = {
  WIFI_SSID: "设置 Wi-Fi 名称",
  WIFI_PWD: "设置 Wi-Fi 密码",
  MQTT_addr: "设置 MQTT 服务器",
  MQTT_port: "设置 MQTT 端口",
  MQTT_keep_alive: "设置 MQTT 保活",
  MQTT_username: "设置 MQTT 账号",
  MQTT_passwd: "设置 MQTT 密码",
  Local_DHCP_EN: "设置 IP 获取方式",
  Local_IP: "设置设备静态 IP",
  Local_netmask: "设置子网掩码",
  Local_gateway: "设置默认网关",
  Local_DNS: "设置首选 DNS",
  eap_method: "设置企业 EAP 方法",
  phase2_method: "设置二阶段认证",
  identity: "设置企业账号",
  anonymous_identity: "设置匿名身份",
  Net_config_Done: "保存并重启联网",
};

const MQTT_KEYS = new Set(["MQTT_addr", "MQTT_port", "MQTT_keep_alive", "MQTT_username", "MQTT_passwd"]);

/** 解析 Android ScanResult.capabilities 字符串，推断热点安全加密类型 */
export function parseWifiCapabilities(capabilities?: string): WifiApSecurityHint {
  const raw = (capabilities ?? "").trim();
  if (!raw) return "unknown";
  const upper = raw.toUpperCase();
  if (upper.includes("EAP")) return "enterprise";
  if (upper.includes("PSK") || upper.includes("WPA2") || /\[WPA[-+]/.test(upper)) return "wpa2";
  if (upper.includes("SAE") || upper.includes("WPA3")) return "wpa3_only";
  if (upper.includes("WEP")) return "wep";
  if (upper.includes("ESS") || upper.includes("IBSS") || upper.includes("OWE")) return "open";
  return "unknown";
}

export interface WifiPasswordValidation {
  valid: boolean;
  /** 是否为开放式免密 Wi-Fi（留空） */
  isOpen: boolean;
  normalized: string;
  length: number;
  byteLength: number;
  error?: string;
}

/**
 * 校验 Wi-Fi 密码：
 * - 允许留空（适配开放式免密 Wi-Fi，不强制必填）；
 * - 若输入了内容，禁止纯空格；
 * - 个人 Wi-Fi（WPA2-个人）非空时强制 >= 8 位且 <= 63 字节；
 * - 企业 Wi-Fi（WPA2-企业）不做 8 位下限限制。
 */
export function validateWifiPassword(
  password: string,
  security: WifiSecurityType = "WPA2-个人",
): WifiPasswordValidation {
  const raw = password ?? "";
  if (raw.length === 0) {
    return { valid: true, isOpen: true, normalized: "", length: 0, byteLength: 0 };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      valid: false,
      isOpen: false,
      normalized: "",
      length: raw.length,
      byteLength: utf8ToBytes(raw).length,
      error:
        security === "WPA2-企业"
          ? "企业认证密码不能仅包含空格；如无需密码请留空"
          : "Wi-Fi 密码不能仅包含空格；开放式 Wi-Fi 请直接留空",
    };
  }
  const byteLength = utf8ToBytes(trimmed).length;
  if (security !== "WPA2-企业") {
    if (trimmed.length < WIFI_PASSWORD_MIN_LENGTH) {
      return {
        valid: false,
        isOpen: false,
        normalized: trimmed,
        length: trimmed.length,
        byteLength,
        error: `Wi-Fi 密码至少需要 ${WIFI_PASSWORD_MIN_LENGTH} 位（当前 ${trimmed.length} 位）；开放式 Wi-Fi 请留空`,
      };
    }
    if (byteLength > WIFI_PASSWORD_MAX_BYTES) {
      return {
        valid: false,
        isOpen: false,
        normalized: trimmed,
        length: trimmed.length,
        byteLength,
        error: `Wi-Fi 密码长度不能超过 ${WIFI_PASSWORD_MAX_BYTES} 位（当前 ${byteLength} 字节）`,
      };
    }
  }
  return { valid: true, isOpen: false, normalized: trimmed, length: trimmed.length, byteLength };
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** 基础 IPv4 格式校验 */
export function isValidIpv4(ip: string): boolean {
  const m = IPV4_RE.exec(ip.trim());
  if (!m) return false;
  return [m[1], m[2], m[3], m[4]].every((seg) => {
    const n = Number(seg);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function ipv4ToUint32(ip: string): number {
  const parts = ip.trim().split(".").map(Number);
  return (((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0);
}

/** 校验两个 IPv4 地址在指定子网掩码下是否属于同一网段 */
export function areIpsInSameSubnet(ipA: string, ipB: string, netmask: string): boolean {
  if (!isValidIpv4(ipA) || !isValidIpv4(ipB) || !isValidIpv4(netmask)) return false;
  const mask = ipv4ToUint32(netmask);
  return ((ipv4ToUint32(ipA) & mask) >>> 0) === ((ipv4ToUint32(ipB) & mask) >>> 0);
}

/** 格式化单包进度文案（自动对密码和内置 MQTT 凭据脱敏） */
export function formatPacketSummary(key: string, text: string, maskMqtt = false): string {
  const base = PACKET_LABELS[key] ?? `写入 ${key}`;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const val = parsed[key];
    if (key === "WIFI_PWD" && (val === "" || val === undefined || val === null)) {
      return "设置 Wi-Fi 密码（开放网络 / 无密码）";
    }
    if (val === undefined || val === null || val === "") return base;
    if (key.includes("PWD") || key.includes("passwd")) return base;
    if (maskMqtt && MQTT_KEYS.has(key)) return `${base}（内置官方）`;
    if (key === "Local_DHCP_EN") return Number(val) === 1 ? "设置自动获取 IP (DHCP)" : "设置静态 IP";
    if (key === "Net_config_Done") return base;
    return `${base}：${String(val)}`;
  } catch {
    return base;
  }
}

function maskPacketText(key: string, text: string, maskMqtt: boolean): string {
  if (key === "WIFI_PWD") {
    try {
      const parsed = JSON.parse(text) as { WIFI_PWD?: string };
      if (!parsed.WIFI_PWD) return '{"WIFI_PWD":""}';
    } catch {
      /* 忽略 */
    }
    return '{"WIFI_PWD":"******"}';
  }
  if (key === "MQTT_passwd") return '{"MQTT_passwd":"******"}';
  if (maskMqtt && MQTT_KEYS.has(key)) return JSON.stringify({ [key]: "<内置配置>" });
  return text;
}

function makePacket(key: string, payload: Record<string, string | number>, maskMqtt: boolean): ProvisioningPacket {
  const text = JSON.stringify(payload);
  return {
    key,
    label: formatPacketSummary(key, text, maskMqtt),
    text,
    maskedText: maskPacketText(key, text, maskMqtt),
    bytes: utf8ToBytes(text),
  };
}

/**
 * 构建 FHK 蓝牙配网数据包序列（逐字节对齐 fhk-netgo / netconfig；扩展支持开放式免密 Wi-Fi）。
 */
export function createFhkProvisioningPackets(wifi: WifiCredentials): ProvisioningPacket[] {
  const ssid = wifi.ssid.trim();
  if (!ssid) throw new Error("Wi-Fi 名称 (SSID) 不能为空");

  const security: WifiSecurityType = wifi.security ?? "WPA2-个人";
  const isEnterprise = security === "WPA2-企业";
  const rawPwd = isEnterprise ? (wifi.enterprise?.eapPassword ?? wifi.password ?? "") : (wifi.password ?? "");
  const pwdCheck = validateWifiPassword(rawPwd, security);
  if (!pwdCheck.valid) {
    throw new Error(pwdCheck.error || "Wi-Fi 密码格式不正确");
  }
  const password = pwdCheck.normalized;

  const mqtt = wifi.mqtt ?? getBuiltInOfficialMqtt();
  const mqttServer = mqtt.server.trim();
  if (!mqttServer) throw new Error("MQTT 服务器地址不能为空");

  const mqttPort = Number(mqtt.port);
  if (!Number.isInteger(mqttPort) || mqttPort < 1 || mqttPort > 65535) {
    throw new Error("MQTT 端口需为 1–65535 之间的整数");
  }
  const mqttKeepAlive = Number(mqtt.keepAlive ?? 60);
  const keepAlive = Number.isFinite(mqttKeepAlive) && mqttKeepAlive > 0 ? Math.round(mqttKeepAlive) : 60;
  const dhcpEnabled = wifi.dhcpEnabled !== false;
  const maskMqtt = !!mqtt.isBuiltIn;

  const encodedSsid = includeChinese(ssid) ? encodeChineseSsidToHex(ssid) : ssid;

  const entries: Array<[string, Record<string, string | number>]> = [
    ["WIFI_SSID", { WIFI_SSID: encodedSsid }],
    ["WIFI_PWD", { WIFI_PWD: password }],
    ["MQTT_addr", { MQTT_addr: mqttServer }],
    ["MQTT_port", { MQTT_port: mqttPort }],
    ["MQTT_keep_alive", { MQTT_keep_alive: keepAlive }],
    ["MQTT_username", { MQTT_username: mqtt.username ?? "" }],
    ["MQTT_passwd", { MQTT_passwd: mqtt.password ?? "" }],
    ["Local_DHCP_EN", { Local_DHCP_EN: dhcpEnabled ? 1 : 0 }],
  ];

  if (!dhcpEnabled) {
    const ip = (wifi.staticIp?.ip ?? "").trim();
    const netmask = (wifi.staticIp?.netmask ?? "").trim();
    const gateway = (wifi.staticIp?.gateway ?? "").trim();
    const dns = (wifi.staticIp?.dns ?? "").trim();
    if (!ip || !netmask || !gateway) {
      throw new Error("关闭 DHCP 时请填写完整的静态 IP、子网掩码与默认网关");
    }
    if (!isValidIpv4(ip) || !isValidIpv4(netmask) || !isValidIpv4(gateway) || (dns && !isValidIpv4(dns))) {
      throw new Error("静态 IP、子网掩码、网关或 DNS 格式不正确（需为 IPv4，如 192.168.1.50）");
    }
    entries.push(
      ["Local_IP", { Local_IP: ip }],
      ["Local_netmask", { Local_netmask: netmask }],
      ["Local_gateway", { Local_gateway: gateway }],
      ["Local_DNS", { Local_DNS: dns || gateway }],
    );
  }

  if (isEnterprise) {
    const eapMethod = wifi.enterprise?.eapMethod ?? "PEAP";
    const phase2Method = wifi.enterprise?.phase2Method ?? "";
    const identity = (wifi.enterprise?.identity ?? "").trim();
    const anonymousIdentity = (wifi.enterprise?.anonymousIdentity ?? "").trim();
    if (!identity) {
      throw new Error("WPA2-企业模式请填写企业认证账号 (Identity)");
    }
    entries.push(
      ["eap_method", { eap_method: eapMethod }],
      ["phase2_method", { phase2_method: phase2Method }],
      ["identity", { identity }],
      ["anonymous_identity", { anonymous_identity: anonymousIdentity }],
    );
  }

  entries.push(["Net_config_Done", { Net_config_Done: 1 }]);

  return entries.map(([key, payload]) => makePacket(key, payload, maskMqtt));
}

/** 解码设备通过 Notify 返回的回显字节流（去除末尾 \0 并 trim） */
export function decodeProvisioningReply(bytes: Uint8Array): string {
  return bytesToUtf8(bytes).replace(/\0+$/g, "").trim();
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isDeepEqualValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => isDeepEqualValue(v, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && isDeepEqualValue(a[k], b[k]));
  }
  return a === b;
}

/** 校验设备 Notify 回显是否与已发送 JSON 包匹配 */
export function isProvisioningReplyMatched(replyText: string, expectedText: string): boolean {
  try {
    return isDeepEqualValue(JSON.parse(replyText), JSON.parse(expectedText));
  } catch {
    return replyText.trim() === expectedText.trim();
  }
}

// ==================== 协议状态机执行器（与原生传输解耦，便于单测） ====================

export interface BleGattTransport {
  connect(params: {
    deviceId?: string;
    deviceName?: string;
    serviceUuid: string;
    writeUuid: string;
    notifyUuid: string;
    mtu: number;
    timeoutMs: number;
  }): Promise<void>;
  write(bytes: Uint8Array, withoutResponse?: boolean): Promise<void>;
  onNotification(listener: (bytes: Uint8Array) => void): () => void;
  onDisconnected(listener: (info: { isManual?: boolean; error?: string; status?: number }) => void): () => void;
  disconnect(): Promise<void>;
}

export interface RunProvisioningOptions {
  signal?: AbortSignal;
  packetTimeoutMs?: number;
  packetIntervalMs?: number;
  totalTimeoutMs?: number;
  connectTimeoutMs?: number;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("已取消配网"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("已取消配网"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** 尝试从蓝牙报错文本中提取 Android GATT 状态码 */
export function extractGattStatus(message?: string): number | undefined {
  if (!message) return undefined;
  const m = /(?:gatt[_\s]*status|status)\s*[=:]\s*(\d+)/i.exec(message);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : undefined;
}

/** 尝试从设备非回显 Notify 文本中识别未来新版固件可能回传的状态/错误说明 */
export function extractFirmwareNotice(replyText: string): string | undefined {
  const trimmed = replyText.trim();
  if (!trimmed) return undefined;
  try {
    const obj = JSON.parse(trimmed) as unknown;
    if (isPlainObject(obj)) {
      const errKeys = ["error", "err", "errMsg", "err_msg", "errCode", "err_code", "fail", "fail_reason", "wifi_status", "net_status", "mqtt_status", "status"];
      for (const k of errKeys) {
        if (k in obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== "" && obj[k] !== 0 && obj[k] !== "ok" && obj[k] !== "success") {
          return `${k}: ${String(obj[k])}`;
        }
      }
    }
  } catch {
    if (/err|fail|wrong|invalid|denied|timeout/i.test(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
}

function classifyConnectErrorCode(msg: string, gattStatus?: number): ProvisioningFailureCode {
  if (gattStatus === 133 || /status\s*=\s*133/i.test(msg)) return "ble_gatt_133";
  if (/定位|location/i.test(msg)) return "location_off";
  if (/权限|permission|authorized/i.test(msg)) return "ble_permission_denied";
  if (/蓝牙未开启|powered off|bluetooth.*off/i.test(msg)) return "ble_off";
  if (/0xFF00|未找到配网蓝牙服务|未找到可写或通知特征值/i.test(msg)) return "ble_service_missing";
  if (/未扫描到|未找到|not found/i.test(msg)) return "ble_not_found";
  if (/超时|timeout|timed out/i.test(msg)) return "ble_connect_timeout";
  if (gattStatus !== undefined || /gatt/i.test(msg)) return "ble_gatt_error";
  if (/扫描.*失败|scan.*fail/i.test(msg)) return "ble_scan_failed";
  return "unknown";
}

/**
 * 执行完整 FHK BLE 配网流程：连接 -> 协商 MTU & 订阅通知 -> 逐包写入并等待回显确认 -> 断开。
 */
export async function runFhkBleProvisioning(
  transport: BleGattTransport,
  target: BleProvisioningTarget,
  wifi: WifiCredentials,
  onEvent?: (ev: ProvisioningProgressEvent) => void,
  options?: RunProvisioningOptions,
): Promise<ProvisioningResult> {
  const signal = options?.signal;
  const packetTimeoutMs = options?.packetTimeoutMs ?? FHK_PACKET_TIMEOUT_MS;
  const packetIntervalMs = options?.packetIntervalMs ?? FHK_PACKET_INTERVAL_MS;
  const totalTimeoutMs = options?.totalTimeoutMs ?? FHK_TOTAL_TIMEOUT_MS;
  const connectTimeoutMs = options?.connectTimeoutMs ?? FHK_CONNECT_TIMEOUT_MS;

  const deviceId = target.btMac?.trim() || undefined;
  const deviceName = target.btName?.trim() || undefined;
  if (!deviceId && !deviceName) {
    const msg = "缺少设备蓝牙地址或名称，请先扫码或扫描附近蓝牙设备";
    onEvent?.({ stage: "error", detail: msg });
    return { ok: false, message: msg, failureCode: "missing_target" };
  }

  let packets: ProvisioningPacket[];
  try {
    packets = createFhkProvisioningPackets(wifi);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    onEvent?.({ stage: "error", detail: msg });
    return { ok: false, message: msg, failureCode: "invalid_params" };
  }

  let disconnectedUnexpectedly = false;
  let disconnectStatus: number | undefined;
  let disconnectHandler: ((status?: number) => void) | null = null;
  let failedPacketKey: string | undefined;
  let failureCode: ProvisioningFailureCode | undefined;
  let gattStatus: number | undefined;
  const unmatchedReplies: string[] = [];

  const offDisconnect = transport.onDisconnected(({ isManual, status }) => {
    if (!isManual) {
      disconnectedUnexpectedly = true;
      disconnectStatus = status;
      disconnectHandler?.(status);
    }
  });

  const onAbortDisconnect = () => {
    void transport.disconnect().catch(() => {});
  };
  signal?.addEventListener("abort", onAbortDisconnect, { once: true });

  try {
    if (signal?.aborted) {
      return { ok: false, cancelled: true, message: "已取消配网" };
    }

    onEvent?.({
      stage: "connecting_ble",
      detail: `正在连接雷达蓝牙 ${deviceName || deviceId}…`,
      packetIndex: 0,
      packetTotal: packets.length,
    });

    try {
      await transport.connect({
        deviceId,
        deviceName,
        serviceUuid: FHK_BLE_SERVICE_UUID,
        writeUuid: FHK_BLE_WRITE_UUID,
        notifyUuid: FHK_BLE_NOTIFY_UUID,
        mtu: FHK_BLE_MTU,
        timeoutMs: connectTimeoutMs,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      gattStatus = extractGattStatus(msg);
      failureCode = classifyConnectErrorCode(msg, gattStatus);
      throw new Error(msg);
    }

    if (signal?.aborted) {
      return { ok: false, cancelled: true, message: "已取消配网" };
    }

    const startedAt = Date.now();
    let rebootDisconnect = false;

    for (let i = 0; i < packets.length; i++) {
      if (signal?.aborted) {
        return { ok: false, cancelled: true, message: "已取消配网" };
      }
      if (disconnectedUnexpectedly) {
        failedPacketKey = packets[i]!.key;
        failureCode = "ble_disconnected";
        gattStatus = disconnectStatus;
        throw new Error("蓝牙连接意外中断，请确认设备仍在配网模式后重试");
      }
      if (Date.now() - startedAt > totalTimeoutMs) {
        failedPacketKey = packets[i]!.key;
        failureCode = "total_timeout";
        throw new Error("配网总流程超时（60秒），请重新开始");
      }

      const pkt = packets[i]!;
      const isFinalDonePacket = pkt.key === "Net_config_Done";
      onEvent?.({
        stage: "sending_wifi",
        detail: `${pkt.label} (${i + 1}/${packets.length})`,
        packetIndex: i + 1,
        packetTotal: packets.length,
        packetKey: pkt.key,
        packetStatus: "pending",
        rawLine: `发送 ${pkt.maskedText}`,
      });

      const outcome = await new Promise<{ ok: boolean; rebootDisconnect?: boolean }>((resolve, reject) => {
        let settled = false;
        let writeDispatched = false;
        let offNotify: (() => void) | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const finish = (val: { ok: boolean; rebootDisconnect?: boolean }, err?: Error) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          offNotify?.();
          disconnectHandler = null;
          signal?.removeEventListener("abort", onAbort);
          if (err) reject(err);
          else resolve(val);
        };

        const onAbort = () => finish({ ok: false }, new Error("已取消配网"));
        signal?.addEventListener("abort", onAbort, { once: true });
        disconnectHandler = (status) => {
          // 部分固件收到 Net_config_Done 后立即断连重启来不及发回显，视为已生效重启
          if (isFinalDonePacket && writeDispatched) {
            finish({ ok: true, rebootDisconnect: true });
            return;
          }
          failedPacketKey = pkt.key;
          failureCode = "ble_disconnected";
          gattStatus = status;
          finish({ ok: false }, new Error("蓝牙连接意外中断，请确认设备仍在配网模式后重试"));
        };

        offNotify = transport.onNotification((bytes) => {
          const reply = decodeProvisioningReply(bytes);
          if (!reply) return;
          if (isProvisioningReplyMatched(reply, pkt.text)) {
            finish({ ok: true });
          } else if (unmatchedReplies.length < 12) {
            unmatchedReplies.push(reply);
          }
        });

        timer = setTimeout(() => {
          finish({ ok: false });
        }, packetTimeoutMs);

        writeDispatched = true;
        transport.write(pkt.bytes, true).catch((err) => {
          // 若是最后一个包在系统回调前就被对端极速重启断开，也按重启处理
          if (isFinalDonePacket && disconnectedUnexpectedly) {
            finish({ ok: true, rebootDisconnect: true });
            return;
          }
          failedPacketKey = pkt.key;
          const m = err instanceof Error ? err.message : String(err);
          gattStatus = extractGattStatus(m);
          failureCode = gattStatus !== undefined ? "ble_gatt_error" : "unknown";
          finish({ ok: false }, err instanceof Error ? err : new Error(m));
        });
      });

      if (!outcome.ok) {
        failedPacketKey = pkt.key;
        failureCode = "packet_timeout";
        onEvent?.({
          stage: "error",
          detail: `设备未确认「${pkt.label}」，请确认雷达蓝灯仍在闪烁后重试`,
          packetIndex: i + 1,
          packetTotal: packets.length,
          packetKey: pkt.key,
          packetStatus: "error",
        });
        throw new Error(`设备未确认「${pkt.label}」（10秒无应答），请确认设备处于配网模式后重试`);
      }

      if (outcome.rebootDisconnect) {
        rebootDisconnect = true;
      }

      onEvent?.({
        stage: "sending_wifi",
        detail: outcome.rebootDisconnect
          ? `${pkt.label} 已下发，雷达正在重启 (${i + 1}/${packets.length})`
          : `${pkt.label} 已确认 (${i + 1}/${packets.length})`,
        packetIndex: i + 1,
        packetTotal: packets.length,
        packetKey: pkt.key,
        packetStatus: "success",
      });

      if (i < packets.length - 1) {
        await sleep(packetIntervalMs, signal);
      }
    }

    const doneMsg = rebootDisconnect
      ? "保存指令已下发，雷达已断开蓝牙并重启连接 Wi-Fi（约 30～60 秒）…"
      : "配置已全部写入，雷达正在重启并连接 Wi-Fi（约 30～60 秒）…";

    onEvent?.({
      stage: "waiting_network",
      detail: doneMsg,
      packetIndex: packets.length,
      packetTotal: packets.length,
    });

    return {
      ok: true,
      packetCount: packets.length,
      rebootDisconnect,
      unmatchedReplies: unmatchedReplies.length ? unmatchedReplies : undefined,
      message: doneMsg,
    };
  } catch (e) {
    if (signal?.aborted) {
      return { ok: false, cancelled: true, message: "已取消配网" };
    }
    const msg = e instanceof Error ? e.message : String(e);
    onEvent?.({ stage: "error", detail: msg });
    return {
      ok: false,
      message: msg,
      failureCode: failureCode ?? classifyConnectErrorCode(msg, gattStatus),
      failedPacketKey,
      gattStatus,
      unmatchedReplies: unmatchedReplies.length ? unmatchedReplies : undefined,
    };
  } finally {
    signal?.removeEventListener("abort", onAbortDisconnect);
    offDisconnect();
    await transport.disconnect().catch(() => {});
  }
}

// ==================== 配网前预检 & 全链路失败原因诊断引擎 ====================

export type DiagnosticSeverity = "high" | "medium" | "low";

export type DiagnosticQuickFix =
  | "edit_wifi"
  | "edit_password"
  | "pick_wifi"
  | "edit_mqtt"
  | "edit_ip"
  | "open_ble_scan"
  | "open_bt_settings"
  | "open_location_settings"
  | "request_local_network"
  | "retry";

export interface ProvisioningDiagnosticItem {
  code: string;
  severity: DiagnosticSeverity;
  title: string;
  reason: string;
  suggestion: string;
  quickFix?: DiagnosticQuickFix;
  quickFixLabel?: string;
}

export interface BleFailureDiagnosis {
  code: ProvisioningFailureCode;
  title: string;
  detail: string;
  suggestions: string[];
  quickFix?: DiagnosticQuickFix;
  quickFixLabel?: string;
}

function getEffectiveWifiPassword(wifi: WifiCredentials): string {
  const isEnterprise = (wifi.security ?? "WPA2-个人") === "WPA2-企业";
  const raw = isEnterprise ? (wifi.enterprise?.eapPassword ?? wifi.password ?? "") : (wifi.password ?? "");
  return raw.trim();
}

function isMqttMismatchedWithPlatform(mqtt?: MqttProvisioningConfig, platformServerUrl?: string): { mismatched: boolean; expectedServer?: string } {
  if (!mqtt?.server?.trim() || !platformServerUrl?.trim()) return { mismatched: false };
  const inferred = inferDefaultMqttConfig(platformServerUrl);
  const expected = inferred.server.trim().toLowerCase();
  const actual = mqtt.server.trim().toLowerCase();
  if (!expected || actual === expected) return { mismatched: false };
  return { mismatched: true, expectedServer: inferred.server };
}

/**
 * 下发前环境预检：利用附近 Wi-Fi 扫描指纹、静态 IP 校验和当前平台服务器信息，
 * 在蓝牙写入之前提前提醒高风险配网问题（均为提示项，不阻断用户手动确认后尝试）。
 */
export function checkProvisioningPreflight(input: {
  wifi: WifiCredentials;
  matchedAp?: NearbyWifiNetwork;
  wifiScanCount?: number;
  platformServerUrl?: string;
}): ProvisioningDiagnosticItem[] {
  const items: ProvisioningDiagnosticItem[] = [];
  const { wifi, matchedAp, wifiScanCount, platformServerUrl } = input;
  const ssid = wifi.ssid.trim();
  if (!ssid) return items;

  const security: WifiSecurityType = wifi.security ?? "WPA2-个人";
  const pwd = getEffectiveWifiPassword(wifi);
  const secHint = matchedAp?.securityHint ?? parseWifiCapabilities(matchedAp?.capabilities);

  if (matchedAp) {
    const only5G = matchedAp.is5G || (matchedAp.has5G && matchedAp.has24G === false);
    if (only5G) {
      items.push({
        code: "wifi_5g_only",
        severity: "high",
        title: "目标 Wi-Fi 仅为 5GHz 频段",
        reason: `附近扫描显示「${ssid}」仅广播 5GHz 信号，雷达硬件仅支持 2.4GHz Wi-Fi，下发后大概率无法连网。`,
        suggestion: "请在附近 Wi-Fi 中更换 2.4GHz 热点，或在路由器后台开启 2.4GHz 频段。",
        quickFix: "pick_wifi",
        quickFixLabel: "重选 2.4G Wi-Fi",
      });
    } else if (matchedAp.has24G && matchedAp.has5G) {
      items.push({
        code: "wifi_dual_band",
        severity: "low",
        title: "检测到 2.4G/5G 双频合一热点",
        reason: `「${ssid}」同时存在 2.4GHz 与 5GHz 频段，个别路由器双频引导可能影响雷达稳定性。`,
        suggestion: "通常可直接配网；若后续连网超时，建议路由器拆分独立 2.4GHz 名称。",
      });
    }

    if (secHint === "wpa3_only") {
      items.push({
        code: "wifi_wpa3_only",
        severity: "high",
        title: "目标 Wi-Fi 为纯 WPA3 加密",
        reason: `扫描显示「${ssid}」仅启用 WPA3-SAE，雷达无线模组通常仅兼容 WPA2-个人加密。`,
        suggestion: "建议将路由器加密模式调整为「WPA2-PSK」或「WPA2/WPA3 混合模式」。",
        quickFix: "pick_wifi",
        quickFixLabel: "更换 Wi-Fi",
      });
    } else if (secHint === "enterprise" && security !== "WPA2-企业") {
      items.push({
        code: "wifi_security_mismatch",
        severity: "high",
        title: "热点为企业 802.1X 认证",
        reason: `「${ssid}」需要企业认证（EAP），当前选中的是「个人 Wi-Fi」。`,
        suggestion: "请切换到「企业 Wi-Fi」并填写企业账号（Identity）与认证方法。",
        quickFix: "edit_wifi",
        quickFixLabel: "切换企业 Wi-Fi",
      });
    } else if (secHint === "open" && pwd.length > 0 && security === "WPA2-个人") {
      items.push({
        code: "encrypted_pwd_mismatch_open",
        severity: "high",
        title: "开放式 Wi-Fi 无需填写密码",
        reason: `附近扫描显示「${ssid}」为免密开放热点，但当前填写了密码，可能导致雷达认证失败。`,
        suggestion: "请清空 Wi-Fi 密码后再下发。",
        quickFix: "edit_password",
        quickFixLabel: "清空密码",
      });
    } else if ((secHint === "wpa2" || secHint === "wep") && pwd.length === 0 && security === "WPA2-个人") {
      items.push({
        code: "open_pwd_mismatch_encrypted",
        severity: "high",
        title: "该热点已加密，但密码为空",
        reason: `附近扫描显示「${ssid}」启用了无线加密，留空密码大概率会被路由器拒绝连接。`,
        suggestion: "请核对现场 Wi-Fi 是否需要密码（8 位以上）并补填。",
        quickFix: "edit_password",
        quickFixLabel: "去填写密码",
      });
    }

    if (typeof matchedAp.level === "number" && matchedAp.level <= -78) {
      items.push({
        code: "wifi_weak_signal",
        severity: "medium",
        title: `现场 Wi-Fi 信号偏弱 (${matchedAp.level} dBm)`,
        reason: `当前位置测得「${ssid}」信号较弱，雷达装在墙面/顶棚后更容易掉线或连网超时。`,
        suggestion: "建议选择信号更强的 2.4GHz 热点，或在房间附近增设中继/AP。",
      });
    }
  } else if (wifiScanCount && wifiScanCount > 0) {
    items.push({
      code: "wifi_not_found_nearby",
      severity: "medium",
      title: "附近未扫描到该 Wi-Fi 名称",
      reason: `手机刚扫描到 ${wifiScanCount} 个热点，但未发现「${ssid}」。可能是拼写/大小写差异、隐藏热点或信号超出覆盖范围。`,
      suggestion: "请核对 Wi-Fi 名称大小写，或点击「选附近 Wi-Fi」直接点选。",
      quickFix: "pick_wifi",
      quickFixLabel: "选附近 Wi-Fi",
    });
  }

  if (wifi.dhcpEnabled === false && wifi.staticIp) {
    const { ip, netmask, gateway } = wifi.staticIp;
    if (ip && netmask && gateway && isValidIpv4(ip) && isValidIpv4(netmask) && isValidIpv4(gateway)) {
      if (!areIpsInSameSubnet(ip, gateway, netmask)) {
        items.push({
          code: "static_ip_subnet_mismatch",
          severity: "high",
          title: "静态 IP 与网关不在同一网段",
          reason: `设备 IP (${ip}) 与默认网关 (${gateway}) 在子网掩码 (${netmask}) 下不互通，雷达将无法访问外网或 MQTT 服务器。`,
          suggestion: "请展开「服务器与 IP 设置」核对静态 IP、掩码和网关。",
          quickFix: "edit_ip",
          quickFixLabel: "核对静态 IP",
        });
      }
    }
  }

  const mqttCheck = isMqttMismatchedWithPlatform(wifi.mqtt, platformServerUrl);
  if (mqttCheck.mismatched) {
    items.push({
      code: "mqtt_platform_mismatch",
      severity: "medium",
      title: "MQTT 服务器与当前登录平台不一致",
      reason: `当前配网 MQTT 为 ${wifi.mqtt?.server}，但当前登录平台默认对应 ${mqttCheck.expectedServer}；设备即使连网成功，在本平台也不会显示在线。`,
      suggestion: "如非刻意跨环境部署，请展开「服务器与 IP 设置」核对 MQTT 环境。",
      quickFix: "edit_mqtt",
      quickFixLabel: "检查 MQTT 设置",
    });
  }

  return items;
}

/**
 * 阶段 1–2（BLE 扫描、建连、逐包写入）失败诊断：输出精确原因与可操作排查建议。
 */
export function diagnoseBleFailure(input: {
  message?: string;
  failureCode?: ProvisioningFailureCode;
  failedPacketKey?: string;
  gattStatus?: number;
  wifi?: WifiCredentials;
  bleStatus?: BleAdapterStatus;
  unmatchedReplies?: string[];
}): BleFailureDiagnosis {
  const msg = input.message || "蓝牙配网未完成";
  const gattStatus = input.gattStatus ?? extractGattStatus(msg);
  const code: ProvisioningFailureCode =
    input.failureCode && input.failureCode !== "unknown"
      ? input.failureCode
      : classifyConnectErrorCode(msg, gattStatus);

  const fwNotice = (input.unmatchedReplies ?? []).map(extractFirmwareNotice).find(Boolean);
  if (fwNotice) {
    return {
      code: "firmware_error",
      title: "雷达设备返回了异常应答",
      detail: `设备回传信息：${fwNotice}`,
      suggestions: [
        "请核对 Wi-Fi 名称、密码及高级网络参数是否符合固件要求",
        "如多次出现相同错误，请截图并反馈设备型号与固件版本",
      ],
      quickFix: "edit_wifi",
      quickFixLabel: "检查配网参数",
    };
  }

  if (code === "ble_off" || input.bleStatus?.bluetoothEnabled === false) {
    return {
      code: "ble_off",
      title: "手机蓝牙未开启",
      detail: "需要开启手机蓝牙才能连接雷达并下发 Wi-Fi 参数。",
      suggestions: ["点击下方按钮打开系统蓝牙开关后返回重试"],
      quickFix: "open_bt_settings",
      quickFixLabel: "打开蓝牙设置",
    };
  }

  if (code === "location_off" || (input.bleStatus?.androidSdk !== undefined && input.bleStatus.androidSdk <= 30 && input.bleStatus.locationEnabled === false)) {
    return {
      code: "location_off",
      title: "系统定位开关未打开",
      detail: "当前 Android 版本要求开启系统“位置信息 / GPS”开关才能扫描和连接 BLE 蓝牙设备。",
      suggestions: ["打开手机下拉快捷栏或系统设置中的「位置信息」开关后重试"],
      quickFix: "open_location_settings",
      quickFixLabel: "打开定位设置",
    };
  }

  if (code === "ble_permission_denied") {
    return {
      code: "ble_permission_denied",
      title: "未授予蓝牙 / 附近设备权限",
      detail: msg,
      suggestions: ["请在弹窗或系统应用权限中允许「附近设备 / 蓝牙」与「位置信息」权限后重试"],
      quickFix: "retry",
      quickFixLabel: "重新授权并下发",
    };
  }

  if (code === "ble_gatt_133") {
    return {
      code: "ble_gatt_133",
      title: "Android 蓝牙底层连接冲突 (GATT 133)",
      detail: "系统蓝牙协议栈连接失败（已自动重试仍未成功），通常由蓝牙缓存异常、设备被其他手机占用或距离过远引起。",
      suggestions: [
        "确认没有另一台手机或微信小程序正在连接这台雷达",
        "将手机靠近雷达 1 米内，关闭并重新开启手机蓝牙后再试",
        "如仍失败，请给雷达断电重启并长按重置键 3 秒至蓝灯闪烁",
      ],
      quickFix: "open_bt_settings",
      quickFixLabel: "开关手机蓝牙",
    };
  }

  if (code === "ble_not_found" || code === "ble_connect_timeout") {
    return {
      code,
      title: "连接雷达蓝牙超时（未响应）",
      detail: "手机未能连接到目标雷达蓝牙，设备可能未处于配网模式、已重启或距离过远。",
      suggestions: [
        "确认雷达已通电，且蓝色指示灯正在闪烁（长按机身重置键 3 秒进入配网模式）",
        "将手机靠近雷达 1~2 米内，避免墙体或金属遮挡",
        "如之前通过二维码带入了旧地址，可点「重扫附近蓝牙」确认设备是否在广播",
      ],
      quickFix: "open_ble_scan",
      quickFixLabel: "重扫附近蓝牙",
    };
  }

  if (code === "ble_service_missing") {
    return {
      code,
      title: "所选蓝牙设备不支持雷达配网协议",
      detail: "已连上蓝牙但未发现 0xFF00 配网服务，可能选错了附近其他蓝牙设备。",
      suggestions: ["请点击「重扫附近蓝牙」，选择名称以 FHK_ 开头的目标雷达"],
      quickFix: "open_ble_scan",
      quickFixLabel: "重选蓝牙设备",
    };
  }

  if (code === "packet_timeout") {
    const key = input.failedPacketKey;
    const label = key ? (PACKET_LABELS[key] ?? key) : "配网参数";
    const isOpenPwdTimeout = key === "WIFI_PWD" && input.wifi && getEffectiveWifiPassword(input.wifi) === "";
    const isChineseSsidTimeout = key === "WIFI_SSID" && input.wifi && includeChinese(input.wifi.ssid);
    const suggestions: string[] = [];
    if (isOpenPwdTimeout) {
      suggestions.push("本次密码留空按开放式 Wi-Fi 下发，若多次卡在「设置 Wi-Fi 密码」，该雷达固件可能暂不支持空密码，请反馈固件版本确认");
    }
    if (isChineseSsidTimeout) {
      suggestions.push("当前 Wi-Fi 名称含中文，若多次卡在「设置 Wi-Fi 名称」，可尝试连接纯英文/数字名称的 2.4G 热点");
    }
    suggestions.push("确认雷达蓝灯仍在闪烁（未中途自动退出配网模式）");
    suggestions.push("将手机靠近雷达并重试下发；若反复超时可给雷达断电重启");
    return {
      code,
      title: `设备未确认「${label}」`,
      detail: `蓝牙已连接，但在下发「${label}」后 10 秒内未收到雷达回显确认。`,
      suggestions,
      quickFix: isOpenPwdTimeout ? "edit_password" : "retry",
      quickFixLabel: isOpenPwdTimeout ? "检查 Wi-Fi 密码" : "重新连接下发",
    };
  }

  if (code === "ble_disconnected" || code === "ble_gatt_error") {
    const statusHint =
      gattStatus === 8
        ? "（信号超时断开，status=8）"
        : gattStatus === 19
          ? "（设备端主动断开，status=19）"
          : gattStatus === 22
            ? "（手机端中断连接，status=22）"
            : gattStatus !== undefined
              ? `（GATT status=${gattStatus}）`
              : "";
    const stepHint = input.failedPacketKey ? `在执行「${PACKET_LABELS[input.failedPacketKey] ?? input.failedPacketKey}」时` : "配网过程中";
    return {
      code,
      title: `蓝牙连接意外中断${statusHint}`,
      detail: `${stepHint}蓝牙链路断开，配置尚未全部写入完成。`,
      suggestions: [
        "确认雷达电源供电稳定，且蓝灯仍在闪烁配网状态",
        "保持手机在雷达 1~2 米内，避免其他手机同时连接",
        "点击「重新连接下发」重试",
      ],
      quickFix: "retry",
      quickFixLabel: "重新连接下发",
    };
  }

  return {
    code,
    title: "蓝牙配网未完成",
    detail: msg,
    suggestions: [
      "确认雷达已通电且蓝灯闪烁处于配网模式",
      "核对 Wi-Fi 与服务器参数后重新连接下发",
    ],
    quickFix: "retry",
    quickFixLabel: "重新连接下发",
  };
}

/**
 * 阶段 3（配置已通过蓝牙写入，但等待超时仍未上线）多信号根因诊断。
 * 结合 Wi-Fi 扫描指纹、MQTT TCP 实测、蓝牙广播回退探测、平台建档状态与参数特征，
 * 输出按命中置信度（high > medium > low）排序的适配原因提醒。
 */
export function diagnoseNetworkConnectFailure(input: {
  wifi: WifiCredentials;
  matchedAp?: NearbyWifiNetwork;
  wifiScanCount?: number;
  platformServerUrl?: string;
  mqttProbe?: TcpProbeResult;
  bleReappeared?: boolean;
  bleProbeDone?: boolean;
  sn?: string;
  snRegisteredInOrg?: boolean;
  unmatchedReplies?: string[];
}): ProvisioningDiagnosticItem[] {
  const causes: ProvisioningDiagnosticItem[] = [];
  const {
    wifi,
    matchedAp,
    wifiScanCount,
    platformServerUrl,
    mqttProbe,
    bleReappeared,
    bleProbeDone,
    sn,
    snRegisteredInOrg,
    unmatchedReplies,
  } = input;

  const ssid = wifi.ssid.trim();
  const security: WifiSecurityType = wifi.security ?? "WPA2-个人";
  const pwd = getEffectiveWifiPassword(wifi);
  const secHint = matchedAp?.securityHint ?? parseWifiCapabilities(matchedAp?.capabilities);

  // 0. 固件若通过 Notify 回传了明确异常文本，优先级最高
  const fwNotice = (unmatchedReplies ?? []).map(extractFirmwareNotice).find(Boolean);
  if (fwNotice) {
    causes.push({
      code: "firmware_error",
      severity: "high",
      title: "设备返回异常状态",
      reason: `配网期间收到设备附加报文：${fwNotice}。`,
      suggestion: "请核对 Wi-Fi 密码与服务器参数后重新下发。",
      quickFix: "edit_wifi",
      quickFixLabel: "修改配网参数",
    });
  }

  // 1. 纯 5GHz 热点
  if (matchedAp && (matchedAp.is5G || (matchedAp.has5G && matchedAp.has24G === false))) {
    causes.push({
      code: "wifi_5g_only",
      severity: "high",
      title: "Wi-Fi 仅为 5GHz（雷达不支持）",
      reason: `附近扫描显示「${ssid}」仅存在 5GHz 频段，雷达无线模组仅支持 2.4GHz Wi-Fi。`,
      suggestion: "请更换为 2.4GHz Wi-Fi 热点重新配网。",
      quickFix: "pick_wifi",
      quickFixLabel: "重选 2.4G Wi-Fi",
    });
  }

  // 2. 加密方式与密码留空/填写不匹配
  if (matchedAp && security === "WPA2-个人") {
    if ((secHint === "wpa2" || secHint === "wep") && pwd.length === 0) {
      causes.push({
        code: "open_pwd_mismatch_encrypted",
        severity: "high",
        title: "加密 Wi-Fi 未填写密码",
        reason: `扫描检测到「${ssid}」已开启无线加密，但本次未填写密码，雷达会被路由器拒绝认证。`,
        suggestion: "请补充填写该 Wi-Fi 的正确密码（8 位以上）后重新下发。",
        quickFix: "edit_password",
        quickFixLabel: "去填写密码",
      });
    } else if (secHint === "open" && pwd.length > 0) {
      causes.push({
        code: "encrypted_pwd_mismatch_open",
        severity: "high",
        title: "开放式 Wi-Fi 误填了密码",
        reason: `扫描检测到「${ssid}」为免密开放热点，但本次下发了密码，设备可能因加密不匹配无法关联。`,
        suggestion: "请清空 Wi-Fi 密码后重新下发。",
        quickFix: "edit_password",
        quickFixLabel: "清空密码重试",
      });
    }
  }

  // 3. 纯 WPA3 或 企业认证类型不匹配
  if (secHint === "wpa3_only") {
    causes.push({
      code: "wifi_wpa3_only",
      severity: "high",
      title: "路由器仅启用 WPA3 加密",
      reason: `「${ssid}」为纯 WPA3-SAE 加密，雷达模组一般仅支持 WPA2-PSK。`,
      suggestion: "请把路由器加密方式改为 WPA2-PSK 或 WPA2/WPA3 混合模式后重试。",
      quickFix: "pick_wifi",
      quickFixLabel: "更换 Wi-Fi",
    });
  } else if (secHint === "enterprise" && security !== "WPA2-企业") {
    causes.push({
      code: "wifi_security_mismatch",
      severity: "high",
      title: "Wi-Fi 为企业 802.1X 认证",
      reason: `「${ssid}」需要企业 EAP 账号认证，但本次按普通「个人 Wi-Fi」下发。`,
      suggestion: "请切换为「企业 Wi-Fi」并补全 EAP 方法、账号与密码后重试。",
      quickFix: "edit_wifi",
      quickFixLabel: "切换企业 Wi-Fi",
    });
  }

  // 4. MQTT 与当前登录平台不一致
  const mqttCheck = isMqttMismatchedWithPlatform(wifi.mqtt, platformServerUrl);
  if (mqttCheck.mismatched) {
    causes.push({
      code: "mqtt_platform_mismatch",
      severity: "high",
      title: "MQTT 服务器与当前登录平台不匹配",
      reason: `设备配网指向 ${wifi.mqtt?.server}，但当前 App 登录平台对应 ${mqttCheck.expectedServer}，因此设备即使已连网也不会在本平台显示上线。`,
      suggestion: "请将 MQTT 切换为与当前登录平台一致的环境并重新下发。",
      quickFix: "edit_mqtt",
      quickFixLabel: "检查 MQTT 设置",
    });
  }

  // 5. 手机侧原生 TCP 实测 MQTT 端口不通
  if (mqttProbe && !mqttProbe.reachable) {
    if (mqttProbe.errorType === "local_network_permission") {
      causes.push({
        code: "local_network_permission_required",
        severity: "high",
        title: "Android 17 尚未授予本地网络访问权限",
        reason: `当前 MQTT 地址（${wifi.mqtt?.server || ""}:${wifi.mqtt?.port || 1883}）位于局域网，Android 17 要求显式授予「附近设备 / 本地网络」权限后，手机才能探测内网端口。`,
        suggestion: "请点击下方按钮授予本地网络权限后重新诊断，或在系统应用权限中开启「附近设备」。",
        quickFix: "request_local_network",
        quickFixLabel: "授予本地网络权限",
      });
    } else {
      const errDesc =
        mqttProbe.errorType === "dns"
          ? "域名 DNS 解析失败"
          : mqttProbe.errorType === "refused"
            ? "服务器拒绝连接（端口未开放或服务未启动）"
            : mqttProbe.errorType === "timeout"
              ? "连接超时（可能被防火墙拦截或路由不可达）"
              : mqttProbe.error || "网络不可达";
      causes.push({
        code: "mqtt_unreachable",
        severity: "high",
        title: `MQTT 服务器端口无法连通 (${wifi.mqtt?.server || ""}:${wifi.mqtt?.port || 1883})`,
        reason: `手机侧实测探测该 MQTT 地址失败：${errDesc}。若现场 Wi-Fi 防火墙限制了 ${wifi.mqtt?.port || 1883} 端口，雷达也将无法上线。`,
        suggestion: "请核对 MQTT 地址、端口及现场网络是否放行 1883 端口（或确认内网 MQTT 服务已启动）。",
        quickFix: "edit_mqtt",
        quickFixLabel: "检查 MQTT 设置",
      });
    }
  }

  // 6. 静态 IP 子网不一致
  if (wifi.dhcpEnabled === false && wifi.staticIp) {
    const { ip, netmask, gateway } = wifi.staticIp;
    if (ip && netmask && gateway && !areIpsInSameSubnet(ip, gateway, netmask)) {
      causes.push({
        code: "static_ip_subnet_mismatch",
        severity: "high",
        title: "静态 IP 与网关不在同一网段",
        reason: `配置的静态 IP (${ip}) 与网关 (${gateway}) / 掩码 (${netmask}) 不匹配，设备无法路由出网。`,
        suggestion: "请修改静态 IP 参数或开启 DHCP 自动获取 IP。",
        quickFix: "edit_ip",
        quickFixLabel: "修改 IP 设置",
      });
    }
  }

  // 7. 设备 SN 尚未在当前机构建档
  if (sn && snRegisteredInOrg === false) {
    causes.push({
      code: "sn_not_registered",
      severity: "high",
      title: "该设备尚未登记到当前机构",
      reason: `SN (${sn}) 当前不在本机构设备列表中，平台可能无法推送其在线状态（设备本身可能已经成功联网）。`,
      suggestion: "请观察雷达指示灯：若蓝灯已停止闪烁/正常点亮，可直接返回点击「保存到平台」登记设备。",
    });
  }

  // 8. 蓝牙回退重现（强证据：雷达没连上并退回了配网广播）
  if (bleReappeared) {
    causes.push({
      code: "ble_reappeared_still_offline",
      severity: "medium",
      title: "检测到雷达重新发出蓝牙配网广播",
      reason: "下发重启后仍扫描到该雷达的蓝牙配网信号，说明设备未能成功连入 Wi-Fi 或已自动退回待配网状态。",
      suggestion: "当前无需再长按重置键，核对 Wi-Fi 密码（最常见错误）或更换热点后可直接点击「修改参数重试」。",
      quickFix: "edit_password",
      quickFixLabel: "核对 Wi-Fi 密码",
    });
  }

  // 9. 附近未扫描到该 SSID
  if (!matchedAp && wifiScanCount && wifiScanCount > 0) {
    causes.push({
      code: "wifi_not_found_nearby",
      severity: "medium",
      title: "现场附近未扫描到该 Wi-Fi",
      reason: `手机扫描附近 ${wifiScanCount} 个热点中未找到「${ssid}」，可能存在名称拼写/大小写错误、隐藏 SSID 或路由器距离太远。`,
      suggestion: "请确认 Wi-Fi 名称完全一致，或直接从「选附近 Wi-Fi」列表点选。",
      quickFix: "pick_wifi",
      quickFixLabel: "选附近 Wi-Fi",
    });
  }

  // 10. 2.4G 信号过弱
  if (matchedAp && typeof matchedAp.level === "number" && matchedAp.level <= -78) {
    causes.push({
      code: "wifi_weak_signal",
      severity: "medium",
      title: `2.4GHz Wi-Fi 信号过弱 (${matchedAp.level} dBm)`,
      reason: `现场「${ssid}」信号偏弱，雷达在墙面/顶棚安装位置可能无法稳定完成 DHCP 与 MQTT 握手。`,
      suggestion: "建议先在靠近路由器处验证连网，或在安装房间加装 2.4G AP/中继。",
    });
  }

  // 11. 双频合一干扰
  if (matchedAp && matchedAp.has24G && matchedAp.has5G) {
    causes.push({
      code: "wifi_dual_band",
      severity: "medium",
      title: "目标 Wi-Fi 为 2.4G/5G 双频合一",
      reason: "部分企业/家用双频合一路由器会主动引导设备切往 5GHz，导致仅支持 2.4G 的雷达反复关联失败。",
      suggestion: "建议在路由器中关闭双频合一，或连接独立的 2.4GHz 热点名称。",
      quickFix: "pick_wifi",
      quickFixLabel: "更换 2.4G 热点",
    });
  }

  // 12. 中文 SSID 兼容提示
  if (includeChinese(ssid)) {
    causes.push({
      code: "wifi_chinese_ssid",
      severity: "medium",
      title: "Wi-Fi 名称包含中文字符",
      reason: `虽然已按协议对「${ssid}」做 UTF-8 编码下发，但部分路由器或早期雷达固件对中文 SSID 兼容性较差。`,
      suggestion: "建议改连纯英文/数字命名的 2.4GHz Wi-Fi 热点进行测试。",
      quickFix: "pick_wifi",
      quickFixLabel: "更换英文名热点",
    });
  }

  // 13. 开放式 Wi-Fi 门户认证或固件空密码限制
  if (pwd.length === 0) {
    causes.push({
      code: "open_wifi_portal_or_firmware",
      severity: "medium",
      title: "开放式 Wi-Fi 可能存在网页认证或固件限制",
      reason: "本次按免密开放网络下发：医院/酒店/养老院的公共开放 Wi-Fi 通常需要浏览器网页认证（Portal），雷达无法完成弹窗登录；另外部分早期固件可能不接受空密码。",
      suggestion: "请确认该开放 Wi-Fi 无需网页认证即可直接上网，或切换为独立加密的 2.4GHz 运维专用 Wi-Fi。",
      quickFix: "edit_wifi",
      quickFixLabel: "更换或补填密码",
    });
  }

  // 14. 静态 IP 冲突/网关不可达提示（子网本身正确时作为中低风险备选）
  if (wifi.dhcpEnabled === false && !causes.some((c) => c.code === "static_ip_subnet_mismatch")) {
    causes.push({
      code: "static_ip_conflict_hint",
      severity: "low",
      title: "请核对静态 IP 是否冲突或受限",
      reason: `当前使用了静态 IP (${wifi.staticIp?.ip || ""})，若该 IP 已被局域网其他设备占用、或 DNS 无法解析 MQTT 域名，雷达将无法上线。`,
      suggestion: "可尝试临时开启 DHCP 自动获取 IP 测试，或核对静态 IP/DNS 配置。",
      quickFix: "edit_ip",
      quickFixLabel: "检查静态 IP",
    });
  }

  // 15. 兜底核心原因：当 Wi-Fi 环境与 MQTT 探测均无明显异常时，最常见就是密码输错 / 路由白名单 / Portal
  const hasHighCause = causes.some((c) => c.severity === "high");
  if (!hasHighCause && pwd.length > 0) {
    causes.push({
      code: "wifi_password_wrong_or_acl",
      severity: bleReappeared ? "high" : "medium",
      title: "最常见原因：Wi-Fi 密码填写错误或路由器拦截",
      reason:
        mqttProbe?.reachable
          ? "已验证附近 Wi-Fi 频段与 MQTT 服务器端口均正常，而蓝牙下发过程不会校验路由器密码，因此最常见原因是 Wi-Fi 密码输入有误（注意大小写与特殊字符），或路由器开启了 MAC 白名单 / 网页认证。"
          : "蓝牙下发过程无法校验路由器密码是否正确；若密码有误、路由器开启 MAC 白名单/客户端隔离或需要网页认证，设备将无法上线。",
      suggestion: "请点击密码框右侧眼睛图标核对每一位字符后重新下发，并确认路由器未限制新设备接入。",
      quickFix: "edit_password",
      quickFixLabel: "核对并修改密码",
    });
  }

  // 16. 若蓝牙已消失且超时未上线，补充指示灯与重置提示
  if (bleProbeDone && !bleReappeared) {
    causes.push({
      code: "ble_silent_reset_hint",
      severity: "low",
      title: "雷达当前未广播蓝牙配网信号",
      reason: "设备已退出配网模式，可能仍在尝试重连 Wi-Fi/MQTT，或已连上网络但平台心跳存在延迟。",
      suggestion: "请查看雷达指示灯：若仍需重新配网，请长按雷达重置键 3 秒待蓝灯再次闪烁后再点重试。",
    });
  }

  const weight: Record<DiagnosticSeverity, number> = { high: 0, medium: 1, low: 2 };
  return causes.sort((a, b) => weight[a.severity] - weight[b.severity]);
}

export const MINI_PROGRAM_PROVISIONING_INFO = {
  title: "雷达配网",
  subtitle: "支持 App 内一键蓝牙配网，或微信扫码配网，连网后自动检测上线",
  steps: [
    "给雷达接通电源，等待蓝色指示灯闪烁进入待配网状态",
    "用微信扫描下方小程序码，选择对应设备并输入现场 2.4GHz Wi-Fi",
    "配网后约 30～60 秒雷达自动联网（4G / 网线款插上通电即上线）",
  ],
} as const;

let registeredBleAdapter: ProvisioningAdapter | null = null;

export function registerBleProvisioningAdapter(adapter: ProvisioningAdapter | null) {
  registeredBleAdapter = adapter;
}

export function getBleProvisioningAdapter(): ProvisioningAdapter | null {
  return registeredBleAdapter;
}

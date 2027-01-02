/**
 * 雷达机身二维码解析器与 SN 网络版本识别器。
 * 支持真实硬件标签的两种 JSON 格式，并兼容 URL 参数、键值对与纯 SN 文本兜底；
 * 同时提取蓝牙名与 MAC 地址（规范化为 XX:XX:XX:XX:XX:XX），供原生 BLE 配网直连使用；
 * 并按 FHK API 规则通过 SN 长度与指定位字符区分 Wi-Fi / 4G 版本：
 * - 20 位（标准版）：从左往右第 6 位（index 5），`0` = Wi-Fi，`1` = 4G
 * - 16 位（Ultra 版）：从左往右第 4 位（index 3），`1` = Wi-Fi，`2` = 4G
 */

export type RadarQrFormat = "aio_json" | "ultra_json" | "url" | "kv" | "plain";

export type BleQrFormat = RadarQrFormat | "bt_json" | "ble_name" | "ble_mac";

export type RadarNetworkType = "wifi" | "4g" | "unknown";

export type RadarHardwareSeries = "standard" | "ultra" | "unknown";

export interface RadarSnInfo {
  networkType: RadarNetworkType;
  series: RadarHardwareSeries;
  /** 按 SN 规则自动推断的默认设备型号（20 位标准版 → 6；16 位 0151/0152 → 13），未能确定时为空 */
  inferredDeviceType?: number;
}

export interface ParsedRadarQr {
  sn: string;
  /** 根据二维码格式/SN 规则推断的设备型号（6 = AIO，13 = UltraFall），未能确定时为空 */
  inferredDeviceType?: number;
  /** 根据 SN 长度与指定位字符识别的联网版本（Wi-Fi / 4G / 未知） */
  networkType: RadarNetworkType;
  /** 根据 SN 长度识别的硬件系列（标准版 / Ultra 版 / 未知） */
  hardwareSeries: RadarHardwareSeries;
  /** 蓝牙广播名称 */
  btName?: string;
  /** 规范化后的蓝牙 MAC 地址 XX:XX:XX:XX:XX:XX */
  btMac?: string;
  format: RadarQrFormat;
  raw: string;
}

export interface ParsedBleQr {
  sn?: string;
  btName?: string;
  btMac?: string;
  inferredDeviceType?: number;
  networkType: RadarNetworkType;
  hardwareSeries: RadarHardwareSeries;
  format: BleQrFormat;
  raw: string;
}

/** 真实机身二维码示例（供单元测试与浏览器开发态模拟扫码使用，覆盖标准版/Ultra 版的 Wi-Fi 与 4G） */
export const SAMPLE_RADAR_QRS = {
  aio6: '{"radar_DID":"0001000560dc81091515","BT_name":"FHK_E98A3F95163C","BT_DID":"E9:8A:3F:95:16:3C"}',
  aio6_4g: '{"radar_DID":"0001010560dc81091516"}',
  ultra13: '{"id":"01513CDC7570C50D","bt":"3CDC7570C50E"}',
  ultra13_4g: '{"id":"01523CDC7570C50F"}',
} as const;

/**
 * 按 FHK API 规则通过 SN 长度和指定位置的字符区分 4G / Wi-Fi 及默认设备型号：
 * - 20 位（标准版）：第 6 位（index 5）为 `0` → Wi-Fi，`1` → 4G；默认型号 6 (AIO)
 * - 16 位（Ultra 版）：第 4 位（index 3）为 `1` → Wi-Fi，`2` → 4G；`0151`/`0152` 开头默认型号 13 (UltraFall)
 */
export function classifyRadarSn(sn?: string): RadarSnInfo {
  const s = (sn ?? "").trim();
  if (s.length === 20) {
    const flag = s[5];
    const networkType: RadarNetworkType = flag === "0" ? "wifi" : flag === "1" ? "4g" : "unknown";
    return { networkType, series: "standard", inferredDeviceType: 6 };
  }
  if (s.length === 16) {
    const flag = s[3];
    const networkType: RadarNetworkType = flag === "1" ? "wifi" : flag === "2" ? "4g" : "unknown";
    const inferredDeviceType = s.startsWith("0151") || s.startsWith("0152") ? 13 : undefined;
    return { networkType, series: "ultra", inferredDeviceType };
  }
  return { networkType: "unknown", series: "unknown", inferredDeviceType: undefined };
}

export function networkTypeLabel(nt: RadarNetworkType): string {
  if (nt === "wifi") return "Wi-Fi 版";
  if (nt === "4g") return "4G 版";
  return "未知版本";
}

export function hardwareSeriesLabel(series: RadarHardwareSeries): string {
  if (series === "standard") return "标准版";
  if (series === "ultra") return "Ultra 版";
  return "其他系列";
}

/** 把 12 位十六进制 MAC 或带分隔符的 MAC 规范化为 XX:XX:XX:XX:XX:XX */
export function normalizeBtMac(input?: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const hex = input.trim().replace(/[:-]/g, "").toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(hex)) return undefined;
  return hex.match(/.{2}/g)!.join(":");
}

const cleanSn = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s.length >= 4 && !/\s/.test(s) ? s : undefined;
};

const cleanBtName = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s.length > 0 ? s : undefined;
};

function extractBtFromObj(obj: Record<string, unknown>): { btName?: string; btMac?: string } {
  const btName = cleanBtName(obj.BT_name ?? obj.bt_name ?? obj.btName ?? obj.ble_name ?? obj.bleName);
  const btMac = normalizeBtMac(
    obj.BT_DID ?? obj.bt_did ?? obj.bt ?? obj.btMac ?? obj.bt_mac ?? obj.ble_mac ?? obj.bleMac ?? obj.mac,
  );
  return { btName, btMac };
}

function extractBtFromUrl(u: URL): { btName?: string; btMac?: string } {
  const btName = cleanBtName(
    u.searchParams.get("BT_name") ??
      u.searchParams.get("bt_name") ??
      u.searchParams.get("btName") ??
      u.searchParams.get("ble_name") ??
      undefined,
  );
  const btMac = normalizeBtMac(
    u.searchParams.get("BT_DID") ??
      u.searchParams.get("bt_did") ??
      u.searchParams.get("bt") ??
      u.searchParams.get("mac") ??
      u.searchParams.get("ble_mac") ??
      undefined,
  );
  return { btName, btMac };
}

function extractBtFromKv(raw: string): { btName?: string; btMac?: string } {
  const nameMatch = /(?:^|[\s,;|])(?:BT_name|bt_name|btName|ble_name)\s*[:=]\s*([A-Za-z0-9_-]{3,64})(?:$|[\s,;|])/.exec(
    raw,
  );
  const macMatch = /(?:^|[\s,;|])(?:BT_DID|bt_did|bt|mac|ble_mac)\s*[:=]\s*([0-9A-Fa-f:-]{12,17})(?:$|[\s,;|])/.exec(
    raw,
  );
  return {
    btName: nameMatch?.[1]?.trim(),
    btMac: macMatch?.[1] ? normalizeBtMac(macMatch[1]) : undefined,
  };
}

/** 解析雷达机身条码 / 二维码原始文本 */
export function parseRadarQr(rawInput: string): ParsedRadarQr | null {
  const raw = rawInput.trim();
  if (!raw) return null;

  // 1. JSON 格式（AIO radar_DID / Ultra id）
  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      if (obj && typeof obj === "object") {
        const bt = extractBtFromObj(obj);
        // 示例 1：AIO 6 型 {"radar_DID":"...","BT_name":"...","BT_DID":"..."}
        const radarDid = cleanSn(obj.radar_DID);
        if (radarDid) {
          const snInfo = classifyRadarSn(radarDid);
          return {
            sn: radarDid,
            inferredDeviceType: snInfo.inferredDeviceType ?? 6,
            networkType: snInfo.networkType,
            hardwareSeries: snInfo.series,
            btName: bt.btName,
            btMac: bt.btMac,
            format: "aio_json",
            raw,
          };
        }
        // 示例 2：Ultra 13 型 {"id":"01513CDC7570C50D","bt":"3CDC7570C50E"}
        const idSn = cleanSn(obj.id ?? obj.sn ?? obj.SN ?? obj.did);
        if (idSn) {
          const snInfo = classifyRadarSn(idSn);
          return {
            sn: idSn,
            inferredDeviceType: snInfo.inferredDeviceType,
            networkType: snInfo.networkType,
            hardwareSeries: snInfo.series,
            btName: bt.btName,
            btMac: bt.btMac,
            format: "ultra_json",
            raw,
          };
        }
      }
    } catch {
      /* 不是合法 JSON，继续尝试其他格式 */
    }
  }

  // 2. URL 参数格式（例如 https://.../device?sn=xxx）
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const val =
        u.searchParams.get("sn") ??
        u.searchParams.get("SN") ??
        u.searchParams.get("radar_DID") ??
        u.searchParams.get("did") ??
        u.searchParams.get("id");
      const sn = cleanSn(val);
      if (sn) {
        const snInfo = classifyRadarSn(sn);
        const bt = extractBtFromUrl(u);
        return {
          sn,
          inferredDeviceType: snInfo.inferredDeviceType,
          networkType: snInfo.networkType,
          hardwareSeries: snInfo.series,
          btName: bt.btName,
          btMac: bt.btMac,
          format: "url",
          raw,
        };
      }
    } catch {
      /* 忽略 URL 解析失败 */
    }
    return null;
  }

  // 3. 键值对格式（例如 "SN:01513CDC7570C50D" 或 "radar_DID=..."）
  const kvMatch = /(?:^|[\s,;|])(?:radar_DID|SN|sn|DID|did|ID|id)\s*[:=]\s*([A-Za-z0-9_-]{4,64})(?:$|[\s,;|])/.exec(raw);
  if (kvMatch?.[1]) {
    const sn = kvMatch[1].trim();
    const snInfo = classifyRadarSn(sn);
    const bt = extractBtFromKv(raw);
    return {
      sn,
      inferredDeviceType: snInfo.inferredDeviceType,
      networkType: snInfo.networkType,
      hardwareSeries: snInfo.series,
      btName: bt.btName,
      btMac: bt.btMac,
      format: "kv",
      raw,
    };
  }

  // 4. 纯 SN 字符串兜底（至少 6 位字母/数字/短横线/下划线，不含空白）
  if (/^[A-Za-z0-9_-]{6,64}$/.test(raw)) {
    const snInfo = classifyRadarSn(raw);
    return {
      sn: raw,
      inferredDeviceType: snInfo.inferredDeviceType,
      networkType: snInfo.networkType,
      hardwareSeries: snInfo.series,
      format: "plain",
      raw,
    };
  }

  return null;
}

/** 解析用于蓝牙配网的扫码内容（兼容完整雷达码、纯 MAC、FHK_ 广播名及仅含蓝牙字段的 JSON/URL/KV） */
export function parseBleTargetQr(rawInput: string): ParsedBleQr | null {
  const raw = rawInput.trim();
  if (!raw) return null;

  // 1. 纯 MAC 地址（12 位十六进制，可带冒号或短横线，不会与 16/20 位 SN 冲突）
  const pureMac = normalizeBtMac(raw);
  if (pureMac) {
    return {
      btMac: pureMac,
      networkType: "unknown",
      hardwareSeries: "unknown",
      format: "ble_mac",
      raw,
    };
  }

  // 2. 纯 BLE 广播名称（如 FHK_E98A3F95163C）
  if (/^FHK_[A-Za-z0-9_-]{4,32}$/i.test(raw)) {
    const suffix = /([0-9A-Fa-f]{12})$/.exec(raw);
    return {
      btName: raw,
      btMac: suffix ? normalizeBtMac(suffix[1]) : undefined,
      networkType: "unknown",
      hardwareSeries: "unknown",
      format: "ble_name",
      raw,
    };
  }

  // 3. 完整雷达机身码
  const full = parseRadarQr(raw);
  if (full) {
    return {
      sn: full.sn,
      btName: full.btName,
      btMac: full.btMac,
      inferredDeviceType: full.inferredDeviceType,
      networkType: full.networkType,
      hardwareSeries: full.hardwareSeries,
      format: full.format,
      raw,
    };
  }

  // 4. 仅含蓝牙字段的 JSON
  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      if (obj && typeof obj === "object") {
        const bt = extractBtFromObj(obj);
        if (bt.btName || bt.btMac) {
          return {
            btName: bt.btName,
            btMac: bt.btMac,
            networkType: "unknown",
            hardwareSeries: "unknown",
            format: "bt_json",
            raw,
          };
        }
      }
    } catch {
      /* 忽略非法 JSON */
    }
  }

  // 5. 仅含蓝牙字段的 URL
  if (/^https?:\/\//i.test(raw)) {
    try {
      const bt = extractBtFromUrl(new URL(raw));
      if (bt.btName || bt.btMac) {
        return {
          btName: bt.btName,
          btMac: bt.btMac,
          networkType: "unknown",
          hardwareSeries: "unknown",
          format: "url",
          raw,
        };
      }
    } catch {
      /* 忽略 URL 解析失败 */
    }
    return null;
  }

  // 6. 仅含蓝牙字段的键值对
  const kvBt = extractBtFromKv(raw);
  if (kvBt.btName || kvBt.btMac) {
    return {
      btName: kvBt.btName,
      btMac: kvBt.btMac,
      networkType: "unknown",
      hardwareSeries: "unknown",
      format: "kv",
      raw,
    };
  }

  return null;
}

/**
 * 雷达机身二维码解析器。
 * 支持真实硬件标签的两种 JSON 格式，并兼容 URL 参数、键值对与纯 SN 文本兜底；
 * 同时提取蓝牙名与 MAC 地址（规范化为 XX:XX:XX:XX:XX:XX），供二期原生 BLE 配网直连使用。
 */

export type RadarQrFormat = "aio_json" | "ultra_json" | "url" | "kv" | "plain";

export interface ParsedRadarQr {
  sn: string;
  /** 根据二维码格式/前缀推断的设备型号（6 = AIO，13 = UltraFall），未能确定时为空 */
  inferredDeviceType?: number;
  /** 蓝牙广播名称（预留二期 BLE 配网） */
  btName?: string;
  /** 规范化后的蓝牙 MAC 地址 XX:XX:XX:XX:XX:XX（预留二期 BLE 配网） */
  btMac?: string;
  format: RadarQrFormat;
  raw: string;
}

/** 真实机身二维码示例（供单元测试与浏览器开发态模拟扫码使用） */
export const SAMPLE_RADAR_QRS = {
  aio6: '{"radar_DID":"0001000560dc81091515","BT_name":"FHK_E98A3F95163C","BT_DID":"E9:8A:3F:95:16:3C"}',
  ultra13: '{"id":"01513CDC7570C50D","bt":"3CDC7570C50E"}',
} as const;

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

/** 解析雷达机身条码 / 二维码原始文本 */
export function parseRadarQr(rawInput: string): ParsedRadarQr | null {
  const raw = rawInput.trim();
  if (!raw) return null;

  // 1. JSON 格式（AIO radar_DID / Ultra id）
  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      if (obj && typeof obj === "object") {
        // 示例 1：AIO 6 型 {"radar_DID":"...","BT_name":"...","BT_DID":"..."}
        const radarDid = cleanSn(obj.radar_DID);
        if (radarDid) {
          return {
            sn: radarDid,
            inferredDeviceType: 6,
            btName: typeof obj.BT_name === "string" && obj.BT_name.trim() ? obj.BT_name.trim() : undefined,
            btMac: normalizeBtMac(obj.BT_DID ?? obj.bt_did ?? obj.bt),
            format: "aio_json",
            raw,
          };
        }
        // 示例 2：Ultra 13 型 {"id":"01513CDC7570C50D","bt":"3CDC7570C50E"}
        const idSn = cleanSn(obj.id ?? obj.sn ?? obj.SN ?? obj.did);
        if (idSn) {
          const inferredDeviceType = idSn.startsWith("0151") ? 13 : undefined;
          return {
            sn: idSn,
            inferredDeviceType,
            btName: typeof obj.btName === "string" && obj.btName.trim() ? obj.btName.trim() : undefined,
            btMac: normalizeBtMac(obj.bt ?? obj.BT_DID ?? obj.mac),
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
        return {
          sn,
          inferredDeviceType: sn.startsWith("0151") ? 13 : undefined,
          btMac: normalizeBtMac(u.searchParams.get("bt") ?? u.searchParams.get("mac") ?? undefined),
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
    return {
      sn,
      inferredDeviceType: sn.startsWith("0151") ? 13 : undefined,
      format: "kv",
      raw,
    };
  }

  // 4. 纯 SN 字符串兜底（至少 6 位字母/数字/短横线/下划线，不含空白）
  if (/^[A-Za-z0-9_-]{6,64}$/.test(raw)) {
    return {
      sn: raw,
      inferredDeviceType: raw.startsWith("0151") ? 13 : undefined,
      format: "plain",
      raw,
    };
  }

  return null;
}

/**
 * 运维端统一本机存储层（全部收口至 `ops:*` 命名空间）与一次性静默迁移。
 *
 * 模块首次加载时自动执行幂等迁移：将历史遗留键（`ops.*`、`RC_MONITOR_*`）无损复制到新的 `ops:*` 键，
 * 写入成功后清理旧键以节省配额；若新键已存在则不覆盖。
 */

const SCHEMA_VERSION_KEY = "ops:schema-version";
const CURRENT_VERSION = 1;

export const STORAGE_KEYS = {
  customNames: "ops:custom-names",
  alertPopup: "ops:alert-popup",
  brand: "ops:brand",
  monitorZones: "ops:monitor-zones",
  monitorScheme: "ops:monitor-scheme",
  trustedLinkOrigins: "ops:trusted-link-origins",
  devListWidth: "ops:dev-list-width",
  deliveryListWidth: "ops:delivery-list-width",
  devCat: "ops:dev-cat",
  angleWindow: "ops:angle-window",
  exprHistory: "ops:expr-history",
  propGroup: "ops:prop-group",
  replayOptions: "ops:replay-options",
  customAlarms: "ops:custom-alarms",
  guidePos: "ops:guide:pos",
  guide: (orgId: string) => `ops:guide:${orgId}`,
  slimAngle: (sn: string) => `ops:slim-angle:v2:${sn}`,
} as const;

const LEGACY_MIGRATIONS: readonly [from: string, to: string][] = [
  ["ops.customNames", STORAGE_KEYS.customNames],
  ["ops.alertPopup", STORAGE_KEYS.alertPopup],
  ["ops.brand", STORAGE_KEYS.brand],
  ["RC_MONITOR_ZONES", STORAGE_KEYS.monitorZones],
  ["RC_MONITOR_SCHEME", STORAGE_KEYS.monitorScheme],
];

let migrated = false;

/** 一次性幂等静默迁移（模块加载时自动执行） */
export function ensureStorageMigrated() {
  if (migrated) return;
  migrated = true;
  try {
    const ver = Number(localStorage.getItem(SCHEMA_VERSION_KEY) ?? "0");
    if (ver >= CURRENT_VERSION) return;
    let allCopied = true;
    for (const [from, to] of LEGACY_MIGRATIONS) {
      const legacy = localStorage.getItem(from);
      if (legacy === null) continue;
      if (localStorage.getItem(to) === null) {
        try {
          localStorage.setItem(to, legacy);
          localStorage.removeItem(from);
        } catch {
          // 配额不足等异常：保留旧键不丢失
          allCopied = false;
        }
      } else {
        try {
          localStorage.removeItem(from);
        } catch {
          /* ignore */
        }
      }
    }
    if (allCopied) {
      localStorage.setItem(SCHEMA_VERSION_KEY, String(CURRENT_VERSION));
    }
  } catch {
    /* 禁用存储或隐私模式下忽略 */
  }
}

// 保证任意模块在顶层初始化读取前已完成迁移
ensureStorageMigrated();

export function readString(key: string): string | null {
  ensureStorageMigrated();
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeString(key: string, value: string): void {
  ensureStorageMigrated();
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 存不了也照样生效到关窗 */
  }
}

export function readNumber(key: string): number | null {
  const raw = readString(key);
  if (raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function readJson<T>(key: string, fallback: T): T {
  const raw = readString(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  writeString(key, JSON.stringify(value));
}

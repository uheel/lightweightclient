import { formatPlatformHM } from "@radar/core";
import type { PropertyDef, PropertySchema, StoredProperty } from "../../api/device";
import { structuredFor, type ZoneMeta } from "../propertyEditors";
import { PROPERTY_TEXT } from "../propertyInfo";

export const TIMEOUT_MS = 30_000;
/** 设备应答"正忙"：刚应用完上一条设置时会拒绝新的设置 */
export { BUSY, BUSY_RETRY_MS } from "@radar/setup/devices/busy";
export const UNGROUPED = "__ungrouped";

/**
 * 只存平台、跟着"按房间布置下发"一起写的属性，不单独显示：
 * QL_radar_design 是平台网页端房间设计的整份画布 JSON（读取区域时用来还原画布，告警配置取区域名字），
 * QL_radar_working_type 是工作模式的副本（设备实际用 QL_radar_config 最后一位）
 */
export const LAYOUT_ONLY_PROPS = new Set(["QL_radar_design", "QL_radar_working_type"]);

/** 通话相关的属性：都在"通话"页改（CallTab），设备属性里不显示 */
export const CALL_PROPS = new Set([
  "talk_type_sel",
  "talk_master_number",
  "talk_call_number_bak",
  "talk_key1_number",
  "talk_key2_number",
  "talk_key3_number",
  "talk_local_maxtime",
  "talk_call_timeout",
  "call_record_EN",
  "call_record_url",
  "sip_account",
  "sip_password",
  "sip_server",
]);

export const SECRET = /pass|pwd|token/i;

export type Command = "get-property" | "set-property";

/** 从设备读到（或下发成功）的值 */
export interface DeviceValue {
  value: unknown;
  at: number;
  how: "read" | "write";
  /** 读取前的平台记录（平台会把读到的值存成新的平台记录，所以要在读取前留一份来比较） */
  before?: unknown;
}

export type Delivery =
  | { status: "pending" }
  | { status: "ok"; at: number }
  | { status: "error" | "timeout"; at: number; error?: string };

export const readOnly = (p: PropertyDef) => p.accessMode === 2 || p.displayType === 1 || p.displayType === 8;
/** 能从设备读：不是平台属性，也不是只写 */
export const readable = (p: PropertyDef) => !p.isPlatformOnly && p.accessMode !== 3;
export const nameOf = (p: PropertyDef) => PROPERTY_TEXT[p.propertyName]?.name ?? p.title;
export const descOf = (p: PropertyDef) => PROPERTY_TEXT[p.propertyName]?.desc;
export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** 平台的显示条件，例如 `talk_type_sel===1`、`offlsr_response_file==="x.wav"`，支持 && 和 || */
export function visibleBy(expr: string | undefined, ctx: Record<string, unknown>) {
  if (!expr) return true;
  const term = (t: string) => {
    const m = t.trim().match(/^\(?\s*([\w.-]+)\s*(===|!==|==|!=|>=|<=|>|<)\s*(.+?)\s*\)?$/);
    if (!m) return true;
    const left = ctx[m[1]];
    let right: unknown = m[3];
    if (/^(["']).*\1$/.test(m[3])) right = m[3].slice(1, -1);
    else if (m[3] === "true" || m[3] === "false") right = m[3] === "true";
    else if (m[3] !== "" && !Number.isNaN(Number(m[3]))) right = Number(m[3]);
    switch (m[2]) {
      case "===":
      case "==":
        return String(left) === String(right);
      case "!==":
      case "!=":
        return String(left) !== String(right);
      case ">=":
        return Number(left) >= Number(right);
      case "<=":
        return Number(left) <= Number(right);
      case ">":
        return Number(left) > Number(right);
      default:
        return Number(left) < Number(right);
    }
  };
  return expr.split("||").some((or) => or.split("&&").every(term));
}

export function format(p: PropertyDef, v: unknown, typeCode?: number): string {
  if (SECRET.test(p.propertyName) && v !== undefined && v !== null && v !== "") return "••••••";
  const st = structuredFor(p, typeCode);
  if (st) return st.summary(v);
  if (v === undefined || v === null || v === "") return "—";
  const fp = p.fieldProps ?? {};
  if (p.displayType === 7 && fp.multiple && Array.isArray(v))
    return [...new Set(v)].map((x) => fp.options?.find((o) => String(o.value) === String(x))?.label ?? String(x)).join("、") || "—";
  if (p.displayType === 5) return same(v, fp.openValue ?? 1) ? "开" : same(v, fp.closeValue ?? 0) ? "关" : String(v);
  if (p.displayType === 7) return fp.options?.find((o) => String(o.value) === String(v))?.label ?? String(v);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v) + (p.unit ? ` ${p.unit}` : "");
}

export function sameNames(a: Record<number, ZoneMeta>, b?: Record<number, ZoneMeta>) {
  const norm = (m?: Record<number, ZoneMeta>) =>
    JSON.stringify(
      Object.entries(m ?? {})
        .map(([k, v]) => [Number(k), v.text?.trim() || "", v.spaceType ?? null])
        .sort((x, y) => (x[0] as number) - (y[0] as number)),
    );
  return norm(a) === norm(b);
}

export function groupsOf(s: PropertySchema) {
  const used = new Set(s.properties.map((p) => p.propertyGroupStringCode ?? UNGROUPED));
  const list = s.groups.filter((g) => used.has(g.stringCode)).map((g) => ({ value: g.stringCode, label: g.label }));
  if (used.has(UNGROUPED) || s.properties.some((p) => p.propertyGroupStringCode && !s.groups.some((g) => g.stringCode === p.propertyGroupStringCode)))
    list.push({ value: UNGROUPED, label: "其他" });
  return list;
}

/** 每行的一句状态：只说最要紧的那件事，平台记录的下发时间放在悬停提示里 */
export function rowState(o: {
  modified: boolean;
  error?: string;
  dev?: DeviceValue;
  stored?: StoredProperty;
  delivery?: Delivery;
  missing: boolean;
  differs: string | false;
}) {
  const { modified, error, dev, stored, delivery, missing, differs } = o;
  if (error) return { cls: "err", text: error };
  if (delivery?.status === "pending") return { cls: "busy", text: "正在等设备确认…" };
  if (delivery?.status === "error") return { cls: "err", text: `下发失败：${delivery.error ?? ""}` };
  if (delivery?.status === "timeout") return { cls: "err", text: "设备没有确认，可以到通信日志里查看" };
  if (delivery?.status === "ok") return { cls: "ok", text: `${formatPlatformHM(delivery.at)} 已下发到设备` };
  if (modified) return { cls: "mod", text: "已修改，还没下发" };
  if (missing) return { cls: "muted", text: "设备没有返回这一项，可能是固件不支持" };
  if (differs) return { cls: "warn", text: differs };
  if (dev) return { cls: "ok", text: "设备上的当前值" };
  if (stored?.deliveryStatus === 3) return { cls: "err", text: `上次下发失败${stored.deliveryError ? `：${stored.deliveryError}` : ""}` };
  return undefined;
}

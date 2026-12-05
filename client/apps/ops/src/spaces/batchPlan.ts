import { bedLabel, defaultFloorPrefix, expandNames, type BedStyle } from "./names";

/**
 * 批量加房间的规则计算（纯逻辑，不依赖界面）：
 * - 支持多规格分组（不同床位数、尺寸、布置、或公共区域）
 * - 支持两种生成方式：按规则编号（前后缀、起止号、补零、单双号、跳 4、排除指定号）和自由输入（范围或列表）
 * - 统一查重：楼层已有、跨组重名、手动排除、名称/床位名超长（平台限制 ≤32）
 */

export type RoomMode = "rule" | "text";
export type Parity = "all" | "odd" | "even";
export type Skip4 = "none" | "tail" | "any";
export type PadDigits = 0 | 2 | 3;

export const MAX_PER_GROUP = 200;
const MAX_SCAN = 2000;
const MAX_NAME_LEN = 32;

export interface RoomGroupSpec {
  id: string;
  /** 分组备注（可选，如"单人间""双人间"） */
  label: string;
  mode: RoomMode;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
  /** 编号最少位数：0 不补零，2 补成 01，3 补成 001 */
  pad: PadDigits;
  parity: Parity;
  skip4: Skip4;
  /** 排除指定编号或房号（逗号/空格分隔，支持范围如 7, 13-15 或 307） */
  exclude: string;
  /** 自由输入文本（如 "301-310, 312 活动室" 或每行一个） */
  names: string;
  /** 自由输入时的可选统一前后缀（与规则模式的楼层前缀分开，避免写 301-310 时叠成 3301） */
  textPrefix: string;
  textSuffix: string;
  /** 预览区点击单独排除的房号 */
  manualSkip: string[];
  beds: number;
  bedStyle: BedStyle;
  width: number;
  long: number;
  copyFrom?: string;
}

export type SkipReason = "existing" | "dup-group" | "manual" | "too-long" | "bed-too-long";

export interface PlannedItem {
  groupId: string;
  groupIndex: number;
  name: string;
  skip?: SkipReason;
  skipText?: string;
  beds: string[];
  width: number;
  long: number;
  copyFrom?: string;
}

export interface GroupPlan {
  groupId: string;
  items: PlannedItem[];
  /** 被跳 4 / 排除规则跳过的房号（用于核对规则是否生效） */
  ruleSkipped: string[];
  truncated: boolean;
  warning?: string;
  todoCount: number;
  bedCount: number;
}

export interface BatchPlan {
  groups: GroupPlan[];
  todo: PlannedItem[];
  totalBeds: number;
  skipCounts: Record<SkipReason, number>;
}

let seqId = 1;
export function nextGroupId() {
  return `g${seqId++}`;
}

/** 识别楼层已有房号的规律（前缀 + 序号 + 后缀），新开批量建房时自动顺延起始号 */
function detectFloorPattern(floorNumber: number | undefined, existingNames: string[]) {
  const prefix = defaultFloorPrefix(floorNumber);
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d{2,})(\\D*)$`);
  let maxSeq = 0;
  let pad: PadDigits = 2;
  const suffixCount = new Map<string, number>();
  for (const name of existingNames) {
    const m = name.match(re);
    if (!m) continue;
    const seqStr = m[1]!;
    const n = Number(seqStr);
    if (!Number.isFinite(n) || n <= 0 || n >= 900) continue;
    if (n > maxSeq) {
      maxSeq = n;
      pad = seqStr.length >= 3 ? 3 : 2;
    }
    const suf = m[2] ?? "";
    suffixCount.set(suf, (suffixCount.get(suf) ?? 0) + 1);
  }
  let suffix = "";
  let best = 0;
  for (const [k, v] of suffixCount) {
    if (v > best) {
      best = v;
      suffix = k;
    }
  }
  const start = maxSeq > 0 ? maxSeq + 1 : 1;
  return { prefix, suffix, start, end: start + 9, pad };
}

/** 新建默认分组：按楼层号预填前缀，若楼层已有按规律编号的房间则自动顺延 */
export function createDefaultGroup(floorNumber?: number, existingNames: string[] = []): RoomGroupSpec {
  const p = detectFloorPattern(floorNumber, existingNames);
  return {
    id: nextGroupId(),
    label: "",
    mode: "rule",
    prefix: p.prefix,
    suffix: p.suffix,
    start: p.start,
    end: p.end,
    pad: p.pad,
    parity: "all",
    skip4: "none",
    exclude: "",
    names: "",
    textPrefix: "",
    textSuffix: "",
    manualSkip: [],
    beds: 1,
    bedStyle: "num",
    width: 4,
    long: 4,
  };
}

/** 基于上一个分组新增下一分组：自动推算不重叠的号段（单双号互换，或顺延起始号） */
export function createNextGroup(prev: RoomGroupSpec, copyLayout = false): RoomGroupSpec {
  const base: RoomGroupSpec = {
    ...prev,
    id: nextGroupId(),
    label: "",
    exclude: "",
    manualSkip: [],
    copyFrom: copyLayout ? prev.copyFrom : undefined,
  };
  if (prev.mode === "rule") {
    if (prev.parity === "odd") return { ...base, parity: "even" };
    if (prev.parity === "even") return { ...base, parity: "odd" };
    const span = Math.max(1, Math.min(20, prev.end >= prev.start ? prev.end - prev.start + 1 : 10));
    const start = Math.max(0, prev.end + 1);
    return { ...base, start, end: start + span - 1, parity: "all" };
  }
  return { ...base, names: "" };
}

/** 切到另一楼层时，自动把与原楼层号对应的前缀或百位号段切换到新楼层 */
export function shiftGroupForFloor(group: RoomGroupSpec, fromFloorNumber?: number, toFloorNumber?: number): RoomGroupSpec {
  const next: RoomGroupSpec = { ...group, manualSkip: [] };
  if (fromFloorNumber === toFloorNumber) return next;
  const oldP = defaultFloorPrefix(fromFloorNumber);
  const newP = defaultFloorPrefix(toFloorNumber);
  if (group.prefix && group.prefix.endsWith(oldP)) {
    const head = group.prefix.slice(0, group.prefix.length - oldP.length);
    if (!head || !/\d$/.test(head)) {
      next.prefix = head + newP;
      return next;
    }
  }
  if (
    group.mode === "rule" &&
    !group.prefix &&
    fromFloorNumber &&
    fromFloorNumber > 0 &&
    toFloorNumber &&
    toFloorNumber > 0 &&
    Math.floor(group.start / 100) === fromFloorNumber &&
    Math.floor(group.end / 100) === fromFloorNumber
  ) {
    const delta = (toFloorNumber - fromFloorNumber) * 100;
    next.start = group.start + delta;
    next.end = group.end + delta;
  }
  return next;
}

function matchesSkip4(n: number, skip4: Skip4): boolean {
  if (skip4 === "none") return false;
  const abs = Math.abs(n);
  if (skip4 === "tail") return abs % 10 === 4;
  return String(abs).includes("4");
}

function matchesParity(n: number, parity: Parity): boolean {
  if (parity === "all") return true;
  const odd = Math.abs(n) % 2 === 1;
  return parity === "odd" ? odd : !odd;
}

function parseExcludes(input: string) {
  const nums = new Set<number>();
  const names = new Set<string>();
  for (const tok of input.split(/[,，、;；\s]+/).filter(Boolean)) {
    const pureRange = tok.match(/^(\d+)[-~～](\d+)$/);
    if (pureRange) {
      const a = Number(pureRange[1]);
      const b = Number(pureRange[2]);
      if (b >= a && b - a < MAX_PER_GROUP) {
        const pad = pureRange[1]!.startsWith("0") ? pureRange[1]!.length : 0;
        for (let n = a; n <= b; n++) {
          nums.add(n);
          names.add(String(n));
          if (pad) names.add(String(n).padStart(pad, "0"));
        }
        continue;
      }
    }
    const expanded = expandNames(tok, MAX_PER_GROUP);
    for (const item of expanded) {
      names.add(item);
      if (/^\d+$/.test(item)) nums.add(Number(item));
    }
  }
  return { nums, names };
}

interface RawGen {
  names: string[];
  ruleSkipped: string[];
  truncated: boolean;
  warning?: string;
}

function generateRuleNames(g: RoomGroupSpec): RawGen {
  const start = Number.isFinite(g.start) ? Math.trunc(g.start) : 0;
  const end = Number.isFinite(g.end) ? Math.trunc(g.end) : -1;
  if (start > end) {
    return { names: [], ruleSkipped: [], truncated: false, warning: "起始编号不能大于结束编号" };
  }
  const ex = parseExcludes(g.exclude);
  const names: string[] = [];
  const seen = new Set<string>();
  const ruleSkipped: string[] = [];
  let truncated = false;
  let scanned = 0;
  let allSkippedBy4 = true;

  for (let n = start; n <= end; n++) {
    if (scanned >= MAX_SCAN || names.length >= MAX_PER_GROUP) {
      truncated = true;
      break;
    }
    scanned++;
    if (!matchesParity(n, g.parity)) continue;
    const numStr = g.pad > 0 ? String(n).padStart(g.pad, "0") : String(n);
    const core = `${g.prefix}${numStr}`.trim();
    const full = `${g.prefix}${numStr}${g.suffix}`.trim();
    if (!full) continue;

    const skipBy4 = matchesSkip4(n, g.skip4);
    const skipByEx = ex.nums.has(n) || ex.names.has(String(n)) || ex.names.has(numStr) || ex.names.has(core) || ex.names.has(full);
    if (skipBy4 || skipByEx) {
      ruleSkipped.push(full);
      if (!skipBy4) allSkippedBy4 = false;
      continue;
    }
    allSkippedBy4 = false;
    if (!seen.has(full)) {
      seen.add(full);
      names.push(full);
    }
  }

  let warning: string | undefined;
  if (truncated) {
    warning = `单组最多生成 ${MAX_PER_GROUP} 间，超出部分已截断`;
  } else if (g.skip4 === "any" && !g.prefix.trim() && names.length === 0 && ruleSkipped.length > 0 && allSkippedBy4) {
    warning = "当前前缀为空且编号本身都含 4，如需保留 4 楼房号请把 4 填到前缀，或改选「跳尾号 4」";
  }

  return { names, ruleSkipped, truncated, warning };
}

function generateTextNames(g: RoomGroupSpec): RawGen {
  const tokens = g.names.split(/[,，、;；\s]+/).filter(Boolean);
  const ex = parseExcludes(g.exclude);
  const names: string[] = [];
  const seen = new Set<string>();
  const ruleSkipped: string[] = [];
  let truncated = false;
  let allSkippedBy4 = true;

  for (const tok of tokens) {
    if (names.length >= MAX_PER_GROUP) {
      truncated = true;
      break;
    }
    const m = tok.match(/^(.*?)(\d+)[-~～](\d+)(\D*)$/);
    const a = m ? Number(m[2]) : NaN;
    const b = m ? Number(m[3]) : NaN;
    if (m && b >= a) {
      const pad = m[2]!.startsWith("0") ? m[2]!.length : 0;
      let scanned = 0;
      for (let n = a; n <= b; n++) {
        if (scanned >= MAX_SCAN || names.length >= MAX_PER_GROUP) {
          truncated = true;
          break;
        }
        scanned++;
        const numStr = String(n).padStart(pad, "0");
        const raw = `${m[1]}${numStr}${m[4]}`;
        const full = `${g.textPrefix}${raw}${g.textSuffix}`.trim();
        if (!full) continue;
        const skipBy4 = matchesSkip4(n, g.skip4);
        const skipByEx = ex.nums.has(n) || ex.names.has(raw) || ex.names.has(full);
        if (skipBy4 || skipByEx) {
          ruleSkipped.push(full);
          if (!skipBy4) allSkippedBy4 = false;
          continue;
        }
        allSkippedBy4 = false;
        if (!seen.has(full)) {
          seen.add(full);
          names.push(full);
        }
      }
      continue;
    }

    const full = `${g.textPrefix}${tok}${g.textSuffix}`.trim();
    if (!full) continue;
    const pureNum = /^\d+$/.test(tok) ? Number(tok) : undefined;
    const skipBy4 = pureNum !== undefined && matchesSkip4(pureNum, g.skip4);
    const skipByEx = (pureNum !== undefined && ex.nums.has(pureNum)) || ex.names.has(tok) || ex.names.has(full);
    if (skipBy4 || skipByEx) {
      ruleSkipped.push(full);
      if (!skipBy4) allSkippedBy4 = false;
      continue;
    }
    allSkippedBy4 = false;
    if (!seen.has(full)) {
      seen.add(full);
      names.push(full);
    }
  }

  let warning: string | undefined;
  if (truncated) {
    warning = `单组最多生成 ${MAX_PER_GROUP} 间，超出部分已截断`;
  } else if (g.skip4 === "any" && names.length === 0 && ruleSkipped.length > 0 && allSkippedBy4) {
    warning = "所填房号全部含 4，已被「跳含 4」过滤；如需保留 4 楼房号请改选「跳尾号 4」";
  }

  return { names, ruleSkipped, truncated, warning };
}

/** 计算多规格分组的完整创建计划（含已有房间查重、跨组重名、手动排除、长度检查） */
export function buildBatchPlan(groups: RoomGroupSpec[], existingNames: Set<string>): BatchPlan {
  const claimedBy = new Map<string, number>();
  const skipCounts: Record<SkipReason, number> = {
    existing: 0,
    "dup-group": 0,
    manual: 0,
    "too-long": 0,
    "bed-too-long": 0,
  };
  const groupPlans: GroupPlan[] = [];
  const todo: PlannedItem[] = [];
  let totalBeds = 0;

  groups.forEach((g, groupIndex) => {
    const raw = g.mode === "rule" ? generateRuleNames(g) : generateTextNames(g);
    const manualSet = new Set(g.manualSkip);
    const items: PlannedItem[] = [];
    let todoCount = 0;
    let bedCount = 0;

    for (const name of raw.names) {
      const beds = Array.from({ length: g.beds }, (_, k) => bedLabel(name, k + 1, g.bedStyle));
      let skip: SkipReason | undefined;
      let skipText: string | undefined;

      if (existingNames.has(name)) {
        skip = "existing";
        skipText = "这层已经有了，跳过";
      } else if (manualSet.has(name)) {
        skip = "manual";
        skipText = "已手动排除（点击恢复）";
      } else if (name.length > MAX_NAME_LEN) {
        skip = "too-long";
        skipText = `房间名超过 ${MAX_NAME_LEN} 个字`;
      } else if (beds.some((b) => b.length > MAX_NAME_LEN)) {
        skip = "bed-too-long";
        skipText = `床位名超过 ${MAX_NAME_LEN} 个字（房间名太长）`;
      } else if (claimedBy.has(name)) {
        skip = "dup-group";
        skipText = `与第 ${claimedBy.get(name)! + 1} 组重名，跳过`;
      }

      const item: PlannedItem = {
        groupId: g.id,
        groupIndex,
        name,
        skip,
        skipText,
        beds,
        width: g.width,
        long: g.long,
        copyFrom: g.copyFrom,
      };
      items.push(item);

      if (skip) {
        skipCounts[skip]++;
      } else {
        claimedBy.set(name, groupIndex);
        todo.push(item);
        todoCount++;
        bedCount += beds.length;
        totalBeds += beds.length;
      }
    }

    groupPlans.push({
      groupId: g.id,
      items,
      ruleSkipped: raw.ruleSkipped,
      truncated: raw.truncated,
      warning: raw.warning,
      todoCount,
      bedCount,
    });
  });

  return { groups: groupPlans, todo, totalBeds, skipCounts };
}

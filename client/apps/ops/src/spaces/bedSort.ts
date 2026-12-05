import type { Room } from "../api/room";
import type { BedRow, Building, Floor } from "../api/space";
import type { SpaceIndex } from "./model";
import { byName } from "./names";

/**
 * 平台「实时监护」(/care/monitoring/member-panoramic) 的排序与快速重排算法（纯逻辑，不依赖界面）。
 *
 * 实测规则（2026-12-01 在测试机构「李虎」+ 真实机构「藕塘社区」核对）：
 * 1. 实时监护前端不对列表排序，完全按后端 /api/room/member-panoramic 的返回顺序渲染。
 * 2. 后端排序优先级：focusLevel 降序 → bedNumber（床位号）数字升序（跨楼栋/楼层/房间全局生效）→ bed.sortOrder 升序。
 *    room.sortOrder 和 building.sortOrder 对实时监护页面无效。
 * 3. 实时监护卡片在 bedNumber > 0 时显示 `{bedNumber}床`（覆盖 bedName）；
 *    bedNumber === 0 会触发平台前端 React JSX 渲染 bug（卡片名称后多出一个 "0"），且 0 同样受同楼层唯一性约束。
 * 4. 平台后端强制同楼层 bedNumber 唯一（"当前楼层床位号【n】已存在"），但接受大号临时值（如 900001+）。
 *    因此批量重排床位号采用两阶段写入：阶段 1 把会冲突的旧床位号挪到本楼层互不冲突的高位临时号，阶段 2 写入目标床位号与 sortOrder。
 */

export type SortScope =
  | { kind: "all" }
  | { kind: "building"; buildingId: string }
  | { kind: "floor"; buildingId: string; floorId: string };

export type SortPreset = "natural-asc" | "natural-desc" | "room-only" | "platform";

export type NumberMode = "seq" | "room" | "manual";

export interface SortableBed {
  bed: BedRow;
  room: Room;
  floor?: Floor;
  building?: Building;
  floorId: string;
  buildingId: string;
  place: string;
  occupied: boolean;
}

export interface BedDraft {
  item: SortableBed;
  /** 目标床位号；undefined 表示保持空（仅在原床位号本就为空且手动模式下出现） */
  targetBedNumber?: number;
  /** 目标排序值（从 1 起） */
  targetSortOrder: number;
  /** 按房号编码时房间名不含数字或撞号而顺延的标记 */
  fallback?: boolean;
}

export interface RoomGroup {
  room: Room;
  floor?: Floor;
  building?: Building;
  place: string;
  beds: SortableBed[];
}

export interface SortDiagnostics {
  /** 未填床位号（null / undefined）的床位数 */
  unnumbered: number;
  /** 床位号为 0 的床位数（平台实时监护卡片会多显示一个 "0"） */
  zeroNumbered: number;
  /** 跨楼层重复的正床位号（全机构实时监护视图下会穿插在一起） */
  crossFloorDuplicates: number[];
  /** 当前平台顺序下同一间房的床位被打散的房间数 */
  splitRooms: number;
}

export interface ValidationIssue {
  bedId: string;
  message: string;
}

export interface ValidationResult {
  errors: ValidationIssue[];
  /** 非阻断提示（例如仅排单个楼层时与其他楼层重号） */
  warnings: string[];
}

export interface BedWriteOp {
  bedId: string;
  floorId: string;
  bedName: string;
  roomName: string;
  bedNumber?: number;
  sortOrder: number;
}

export interface WritePlan {
  /** 阶段 1：避让同楼层冲突，将需要让位的床位先挪到安全的高位临时号 */
  phase1: BedWriteOp[];
  /** 阶段 2：写入所有发生变化的床位的目标床位号和排序值 */
  phase2: BedWriteOp[];
  /** 需要更新的床位总数（即 phase2.length） */
  changedCount: number;
}

const isOccupied = (b: BedRow) => b.bedStatus === 2 || !!b.realName;

/** 按平台实时监护的当前先后顺序比较两张床（不考虑 focusLevel） */
export function comparePlatformOrder(a: SortableBed, b: SortableBed): number {
  const an = a.bed.bedNumber;
  const bn = b.bed.bedNumber;
  // 未填（null/undefined）与 0 在 SQL 升序中排在正整数前面；null 排最前
  const aRank = an === undefined || an === null ? -1 : an;
  const bRank = bn === undefined || bn === null ? -1 : bn;
  return (
    aRank - bRank ||
    (a.bed.sortOrder ?? 0) - (b.bed.sortOrder ?? 0) ||
    byName(a.room.roomName, b.room.roomName) ||
    byName(a.bed.bedName, b.bed.bedName)
  );
}

/** 按指定快捷规则比较两张床 */
export function sortBedsByPreset(list: SortableBed[], preset: SortPreset): SortableBed[] {
  const copy = [...list];
  if (preset === "platform") return copy.sort(comparePlatformOrder);
  if (preset === "room-only") {
    return copy.sort(
      (a, b) =>
        byName(a.room.roomName, b.room.roomName) ||
        (a.building?.sortOrder ?? 0) - (b.building?.sortOrder ?? 0) ||
        (a.floor?.floorNumber ?? 0) - (b.floor?.floorNumber ?? 0) ||
        byName(a.bed.bedName, b.bed.bedName),
    );
  }
  const floorDir = preset === "natural-desc" ? -1 : 1;
  return copy.sort(
    (a, b) =>
      (a.building?.sortOrder ?? 0) - (b.building?.sortOrder ?? 0) ||
      byName(a.building?.buildingName ?? "", b.building?.buildingName ?? "") ||
      ((a.floor?.floorNumber ?? 0) - (b.floor?.floorNumber ?? 0)) * floorDir ||
      byName(a.floor?.floorName ?? "", b.floor?.floorName ?? "") * floorDir ||
      byName(a.room.roomName, b.room.roomName) ||
      byName(a.bed.bedName, b.bed.bedName),
  );
}

/** 构造范围内的床位列表（自动补全房间、楼层、楼栋信息） */
export function collectScopeBeds(ix: SpaceIndex, allBeds: BedRow[], scope: SortScope): SortableBed[] {
  const multiBuilding = ix.buildings.length > 1;
  const out: SortableBed[] = [];
  for (const bed of allBeds) {
    const room = ix.room.get(bed.roomId);
    if (!room) continue;
    const floorId = bed.floorId ?? room.floorId ?? "";
    const floor = floorId ? ix.floor.get(floorId) : undefined;
    const buildingId = bed.buildingId ?? room.buildingId ?? floor?.buildingId ?? "";
    const building = buildingId ? ix.building.get(buildingId) : undefined;

    if (scope.kind === "building" && buildingId !== scope.buildingId) continue;
    if (scope.kind === "floor" && floorId !== scope.floorId) continue;

    const place = [multiBuilding && scope.kind === "all" ? building?.buildingName : undefined, scope.kind !== "floor" ? floor?.floorName : undefined]
      .filter(Boolean)
      .join(" › ");

    out.push({ bed, room, floor, building, floorId, buildingId, place, occupied: isOccupied(bed) });
  }
  return out;
}

/** 诊断当前范围内（及全机构跨楼层）可能影响实时监护排序和显示的问题 */
export function analyzeCurrentOrder(scopeBeds: SortableBed[], allBeds: BedRow[], ix: SpaceIndex): SortDiagnostics {
  let unnumbered = 0;
  let zeroNumbered = 0;
  for (const x of scopeBeds) {
    if (x.bed.bedNumber === undefined || x.bed.bedNumber === null) unnumbered++;
    else if (x.bed.bedNumber === 0) zeroNumbered++;
  }

  // 检查全机构跨楼层重号（正床位号出现在 2 个及以上楼层）
  const floorsByNum = new Map<number, Set<string>>();
  for (const b of allBeds) {
    if (b.bedNumber === undefined || b.bedNumber === null || b.bedNumber <= 0) continue;
    const fid = b.floorId ?? ix.room.get(b.roomId)?.floorId ?? "";
    const s = floorsByNum.get(b.bedNumber) ?? new Set<string>();
    s.add(fid);
    floorsByNum.set(b.bedNumber, s);
  }
  const scopeNums = new Set(scopeBeds.map((x) => x.bed.bedNumber).filter((n): n is number => n !== undefined && n !== null && n > 0));
  const crossFloorDuplicates = [...floorsByNum.entries()]
    .filter(([n, fls]) => fls.size > 1 && scopeNums.has(n))
    .map(([n]) => n)
    .sort((a, b) => a - b);

  // 检查按平台当前顺序排列时，是否有同一间房的床位被打散
  const plat = sortBedsByPreset(scopeBeds, "platform");
  const seenRooms = new Set<string>();
  const splitRoomIds = new Set<string>();
  let prevRoom: string | undefined;
  for (const x of plat) {
    if (x.room.id !== prevRoom) {
      if (seenRooms.has(x.room.id)) splitRoomIds.add(x.room.id);
      seenRooms.add(x.room.id);
      prevRoom = x.room.id;
    }
  }

  return { unnumbered, zeroNumbered, crossFloorDuplicates, splitRooms: splitRoomIds.size };
}

/** 为单楼层 / 单楼栋推荐一个尽量不与其他楼层撞号的起始床位号 */
export function suggestStartNumber(scope: SortScope, scopeBeds: SortableBed[], allBeds: BedRow[], ix: SpaceIndex): number {
  if (scope.kind === "all") return 1;
  const scopeIds = new Set(scopeBeds.map((x) => x.bed.id));
  const otherNums = new Set<number>();
  let maxOther = 0;
  for (const b of allBeds) {
    if (scopeIds.has(b.id)) continue;
    if (b.bedNumber !== undefined && b.bedNumber !== null && b.bedNumber > 0) {
      otherNums.add(b.bedNumber);
      if (b.bedNumber > maxOther) maxOther = b.bedNumber;
    }
  }
  if (otherNums.size === 0) return 1;

  // 单楼层且楼层号为正数时，优先按楼层百位段（如 3 层 → 301 起），只要不与其他楼层撞号
  if (scope.kind === "floor") {
    const fn = ix.floor.get(scope.floorId)?.floorNumber;
    if (fn && fn > 0 && scopeBeds.length <= 99) {
      const base = fn * 100 + 1;
      let ok = true;
      for (let i = 0; i < scopeBeds.length; i++) {
        if (otherNums.has(base + i)) {
          ok = false;
          break;
        }
      }
      if (ok) return base;
    }
  }
  return maxOther + 1;
}

/** 按房间分组（保留房间首次出现的先后顺序，以及房内床位的相对顺序） */
export function groupBedsByRoom(beds: SortableBed[]): RoomGroup[] {
  const map = new Map<string, RoomGroup>();
  const groups: RoomGroup[] = [];
  for (const item of beds) {
    let g = map.get(item.room.id);
    if (!g) {
      g = { room: item.room, floor: item.floor, building: item.building, place: item.place, beds: [] };
      map.set(item.room.id, g);
      groups.push(g);
    }
    g.beds.push(item);
  }
  return groups;
}

/** 将整间房（连同其所有床位）移动到另一间房的位置 */
export function moveRoomBlock(beds: SortableBed[], fromRoomId: string, toRoomId: string): SortableBed[] {
  if (fromRoomId === toRoomId) return beds;
  const groups = groupBedsByRoom(beds);
  const from = groups.findIndex((g) => g.room.id === fromRoomId);
  const to = groups.findIndex((g) => g.room.id === toRoomId);
  if (from < 0 || to < 0) return beds;
  const [picked] = groups.splice(from, 1);
  groups.splice(to, 0, picked!);
  return groups.flatMap((g) => g.beds);
}

/** 按步长移动整间房（delta = -1 上移，+1 下移，-Infinity 置顶，+Infinity 置底） */
export function stepRoomBlock(beds: SortableBed[], roomId: string, delta: number): SortableBed[] {
  const groups = groupBedsByRoom(beds);
  const from = groups.findIndex((g) => g.room.id === roomId);
  if (from < 0) return beds;
  const to = delta === -Infinity ? 0 : delta === Infinity ? groups.length - 1 : Math.max(0, Math.min(groups.length - 1, from + delta));
  if (to === from) return beds;
  const [picked] = groups.splice(from, 1);
  groups.splice(to, 0, picked!);
  return groups.flatMap((g) => g.beds);
}

/** 调整同一房间内某张床的先后位置 */
export function stepBedInRoom(beds: SortableBed[], roomId: string, bedId: string, delta: number): SortableBed[] {
  const groups = groupBedsByRoom(beds);
  const g = groups.find((x) => x.room.id === roomId);
  if (!g) return beds;
  const from = g.beds.findIndex((x) => x.bed.id === bedId);
  if (from < 0) return beds;
  const to = Math.max(0, Math.min(g.beds.length - 1, from + delta));
  if (to === from) return beds;
  const [picked] = g.beds.splice(from, 1);
  g.beds.splice(to, 0, picked!);
  return groups.flatMap((x) => x.beds);
}

/** 拖动单张床到另一张床的位置 */
export function moveSingleBed(beds: SortableBed[], fromBedId: string, toBedId: string): SortableBed[] {
  if (fromBedId === toBedId) return beds;
  const next = [...beds];
  const from = next.findIndex((x) => x.bed.id === fromBedId);
  const to = next.findIndex((x) => x.bed.id === toBedId);
  if (from < 0 || to < 0) return beds;
  const [picked] = next.splice(from, 1);
  next.splice(to, 0, picked!);
  return next;
}

/** 按步长移动单张床 */
export function stepSingleBed(beds: SortableBed[], bedId: string, delta: number): SortableBed[] {
  const next = [...beds];
  const from = next.findIndex((x) => x.bed.id === bedId);
  if (from < 0) return beds;
  const to = delta === -Infinity ? 0 : delta === Infinity ? next.length - 1 : Math.max(0, Math.min(next.length - 1, from + delta));
  if (to === from) return beds;
  const [picked] = next.splice(from, 1);
  next.splice(to, 0, picked!);
  return next;
}

/** 从房间名里提取数字房号（如 "301"、"301室"、"A301"、"201房间" → 301 / 201） */
export function extractRoomNumber(roomName: string): number | undefined {
  const trimmed = roomName.trim();
  const lead = trimmed.match(/^[A-Za-z]?-?(\d{1,5})(?:\D|$)/);
  const m = lead ?? trimmed.match(/(\d{1,5})/);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** 根据排序后的床位列表与编号模式，计算每张床的目标 bedNumber 和 sortOrder */
export function computeDrafts(
  orderedBeds: SortableBed[],
  opts: {
    mode: NumberMode;
    start: number;
    step: number;
    /** 手动微调覆盖值（bedId → 目标床位号） */
    manualOverrides?: Record<string, number | undefined>;
  },
): BedDraft[] {
  const start = Math.max(1, Math.trunc(opts.start || 1));
  const step = Math.max(1, Math.trunc(opts.step || 1));
  const overrides = opts.manualOverrides ?? {};

  if (opts.mode === "seq") {
    return orderedBeds.map((item, idx) => ({
      item,
      targetBedNumber: item.bed.id in overrides ? overrides[item.bed.id] : start + idx * step,
      targetSortOrder: idx + 1,
    }));
  }

  if (opts.mode === "manual") {
    return orderedBeds.map((item) => {
      const cur = item.bed.bedNumber;
      const base = cur !== undefined && cur !== null ? cur : undefined;
      return {
        item,
        targetBedNumber: item.bed.id in overrides ? overrides[item.bed.id] : base,
        targetSortOrder: item.bed.sortOrder ?? 0,
      };
    });
  }

  // mode === "room"：按房号编码。统一乘数保证跨房间大小严格单调（避免 201 排在 1021 前面）
  const roomCounts = new Map<string, number>();
  for (const x of orderedBeds) roomCounts.set(x.room.id, (roomCounts.get(x.room.id) ?? 0) + 1);
  const maxPerRoom = Math.max(1, ...roomCounts.values());
  const mult = maxPerRoom <= 1 ? 1 : maxPerRoom <= 9 ? 10 : 100;

  const used = new Set<number>();
  const bedIndexInRoom = new Map<string, number>();
  let lastAssigned = 0;

  return orderedBeds.map((item, idx) => {
    const roomIdx = (bedIndexInRoom.get(item.room.id) ?? 0) + 1;
    bedIndexInRoom.set(item.room.id, roomIdx);

    if (item.bed.id in overrides) {
      const val = overrides[item.bed.id];
      if (val !== undefined && val > 0) {
        used.add(val);
        lastAssigned = Math.max(lastAssigned, val);
      }
      return { item, targetBedNumber: val, targetSortOrder: idx + 1 };
    }

    const rNum = extractRoomNumber(item.room.roomName);
    const candidate = rNum !== undefined ? (mult === 1 ? rNum : rNum * mult + roomIdx) : undefined;
    if (candidate !== undefined && candidate > 0 && !used.has(candidate)) {
      used.add(candidate);
      lastAssigned = Math.max(lastAssigned, candidate);
      return { item, targetBedNumber: candidate, targetSortOrder: idx + 1 };
    }

    // 无法提取房号或重号：顺延到下一个未占用的正整数
    let next = Math.max(1, lastAssigned + 1);
    while (used.has(next)) next++;
    used.add(next);
    lastAssigned = next;
    return { item, targetBedNumber: next, targetSortOrder: idx + 1, fallback: true };
  });
}

/** 校验目标床位号是否合法、是否触发同楼层冲突，并检查跨楼层重号提醒 */
export function validateDrafts(drafts: BedDraft[], allOrgBeds: BedRow[], ix: SpaceIndex): ValidationResult {
  const errors: ValidationIssue[] = [];
  const draftById = new Map(drafts.map((d) => [d.item.bed.id, d]));

  // 按楼层检查同楼层唯一性（同时包含本楼层未在 drafts 里的床位）
  const floorNums = new Map<string, Map<number, string[]>>();
  const touchedFloors = new Set(drafts.map((d) => d.item.floorId));

  const recordFloorNum = (floorId: string, num: number, bedId: string) => {
    let m = floorNums.get(floorId);
    if (!m) {
      m = new Map();
      floorNums.set(floorId, m);
    }
    const list = m.get(num);
    if (list) list.push(bedId);
    else m.set(num, [bedId]);
  };

  for (const d of drafts) {
    const cur = d.item.bed.bedNumber;
    const tgt = d.targetBedNumber;
    const curHas = cur !== undefined && cur !== null;
    if (tgt === undefined || tgt === null) {
      if (curHas) {
        errors.push({ bedId: d.item.bed.id, message: "平台不支持清空已有床位号，请填 ≥ 1 的整数" });
      }
      continue;
    }
    if (!Number.isInteger(tgt) || tgt < 1) {
      errors.push({ bedId: d.item.bed.id, message: tgt === 0 ? "床位号不能为 0（实时监护卡片会多显示一个 0）" : "床位号必须为 ≥ 1 的整数" });
      continue;
    }
    recordFloorNum(d.item.floorId, tgt, d.item.bed.id);
  }

  for (const b of allOrgBeds) {
    if (draftById.has(b.id)) continue;
    const fid = b.floorId ?? ix.room.get(b.roomId)?.floorId ?? "";
    if (!touchedFloors.has(fid)) continue;
    if (b.bedNumber !== undefined && b.bedNumber !== null) {
      recordFloorNum(fid, b.bedNumber, b.id);
    }
  }

  for (const [, byNum] of floorNums) {
    for (const [num, ids] of byNum) {
      if (ids.length > 1) {
        for (const id of ids) {
          if (draftById.has(id)) {
            errors.push({ bedId: id, message: `同楼层床位号 ${num} 重复` });
          }
        }
      }
    }
  }

  // 非阻断提示：目标结果中是否存在跨楼层重号
  const warnings: string[] = [];
  const floorsByTarget = new Map<number, Set<string>>();
  for (const b of allOrgBeds) {
    const d = draftById.get(b.id);
    const num = d ? d.targetBedNumber : b.bedNumber;
    if (num === undefined || num === null || num <= 0) continue;
    const fid = d ? d.item.floorId : (b.floorId ?? ix.room.get(b.roomId)?.floorId ?? "");
    const set = floorsByTarget.get(num) ?? new Set<string>();
    set.add(fid);
    floorsByTarget.set(num, set);
  }
  const crossDups = [...floorsByTarget.entries()]
    .filter(([, fls]) => fls.size > 1)
    .map(([n]) => n)
    .sort((a, b) => a - b);
  if (crossDups.length > 0) {
    const sample = crossDups.slice(0, 6).join("、");
    warnings.push(
      `保存后仍有 ${crossDups.length} 个床位号与其他楼层重复（如 ${sample}${crossDups.length > 6 ? " 等" : ""}），全机构「实时监护」下不同楼层会穿插显示。如需全局顺序请将范围切换为「全机构」或调大起始号。`,
    );
  }

  return { errors, warnings };
}

/**
 * 构造两阶段无冲突写入计划：
 * - 对每个楼层，找出所有 bedNumber 发生变化的床位 S，收集它们的目标床位号集合 targetNums。
 * - 阶段 1（避让）：只需挪动 S 中「当前床位号正好落在 targetNums 里」的床位，赋以本楼层完全未占用的高位临时号（>= 900001）。
 *   阶段 1 完成后，本楼层当前所有床位号与 targetNums 交集必为空，阶段 2 可安全并发写入而绝不撞号。
 * - 若没有任何当前号与目标号重叠，阶段 1 为空（每张床仅需 1 次 PUT）。
 */
export function buildWritePlan(drafts: BedDraft[], allOrgBeds: BedRow[], ix: SpaceIndex): WritePlan {
  const phase1: BedWriteOp[] = [];
  const phase2: BedWriteOp[] = [];

  // 按楼层整理当前全量床位（用来算安全的临时号基数）
  const maxNumByFloor = new Map<string, number>();
  for (const b of allOrgBeds) {
    const fid = b.floorId ?? ix.room.get(b.roomId)?.floorId ?? "";
    const n = b.bedNumber ?? 0;
    if (n > (maxNumByFloor.get(fid) ?? 0)) maxNumByFloor.set(fid, n);
  }

  const draftsByFloor = new Map<string, BedDraft[]>();
  for (const d of drafts) {
    const arr = draftsByFloor.get(d.item.floorId);
    if (arr) arr.push(d);
    else draftsByFloor.set(d.item.floorId, [d]);
  }

  for (const [floorId, floorDrafts] of draftsByFloor) {
    const numChanging: BedDraft[] = [];
    const targetNums = new Set<number>();
    let maxTarget = 0;

    for (const d of floorDrafts) {
      const curNum = d.item.bed.bedNumber;
      const curSort = d.item.bed.sortOrder ?? 0;
      const numChanged = d.targetBedNumber !== curNum;
      const sortChanged = d.targetSortOrder !== curSort;

      if (!numChanged && !sortChanged) continue;

      if (numChanged && d.targetBedNumber !== undefined) {
        numChanging.push(d);
        targetNums.add(d.targetBedNumber);
        if (d.targetBedNumber > maxTarget) maxTarget = d.targetBedNumber;
      }

      phase2.push({
        bedId: d.item.bed.id,
        floorId,
        bedName: d.item.bed.bedName,
        roomName: d.item.room.roomName,
        bedNumber: d.targetBedNumber,
        sortOrder: d.targetSortOrder,
      });
    }

    const needPark = numChanging.filter((d) => {
      const cur = d.item.bed.bedNumber;
      return cur !== undefined && cur !== null && targetNums.has(cur);
    });

    if (needPark.length > 0) {
      const tempBase = Math.max(900_000, (maxNumByFloor.get(floorId) ?? 0) + 1000, maxTarget + 1000);
      needPark.forEach((d, i) => {
        phase1.push({
          bedId: d.item.bed.id,
          floorId,
          bedName: d.item.bed.bedName,
          roomName: d.item.room.roomName,
          bedNumber: tempBase + i + 1,
          sortOrder: d.item.bed.sortOrder ?? 0,
        });
      });
    }
  }

  return { phase1, phase2, changedCount: phase2.length };
}

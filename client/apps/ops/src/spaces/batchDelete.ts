import type { Room } from "../api/room";
import type { BedRow, Building, Floor } from "../api/space";
import type { SpaceIndex } from "./model";

/**
 * 批量删除房间 / 床位的纯逻辑（不依赖界面）：
 * - 严格禁止删除有长者入住的房间或床位（平台删除是级联且不可恢复的，会连入住记录一起删掉）。
 * - 执行删除前必须用平台最新床位列表做二次校验，防止页面打开后其他端新办理入住导致误删。
 */

export type DeleteMode = "rooms" | "beds";

export type DeleteScope =
  | { kind: "all" }
  | { kind: "building"; buildingId: string }
  | { kind: "floor"; buildingId: string; floorId: string }
  | { kind: "room"; buildingId: string; floorId: string; roomId: string };

export interface RoomCandidate {
  room: Room;
  building?: Building;
  floor?: Floor;
  place: string;
  beds: BedRow[];
  occupied: BedRow[];
  radarCount: number;
  bedDeviceCount: number;
  /** 只要房间内有任意一张床已入住，就不可删除 */
  canDelete: boolean;
}

export interface BedCandidate {
  bed: BedRow;
  room: Room;
  building?: Building;
  floor?: Floor;
  place: string;
  occupied: boolean;
  deviceCount: number;
  /** 已入住的床位不可删除 */
  canDelete: boolean;
}

export interface BedRoomCluster {
  room: Room;
  place: string;
  beds: BedCandidate[];
  deletableBeds: BedCandidate[];
  occupiedCount: number;
}

export interface DeleteImpact {
  rooms: number;
  beds: number;
  radars: number;
  bedDevices: number;
}

export interface LiveCheckResult<T> {
  /** 核对最新入住状态后仍可安全删除的项目 */
  safe: T[];
  /** 打开弹窗后新有长者入住，自动拦截跳过 */
  blocked: { item: T; residents: string[] }[];
  /** 平台上已不存在的项目（已被别人删掉） */
  gone: T[];
}

export const isBedOccupied = (b: Pick<BedRow, "bedStatus" | "realName">) => b.bedStatus === 2 || !!b.realName;

/** 收集范围内的所有房间，并判定是否可删、统计连带床位与设备 */
export function collectRoomCandidates(ix: SpaceIndex, scope: DeleteScope): RoomCandidate[] {
  const multiBuilding = ix.buildings.length > 1;
  const out: RoomCandidate[] = [];

  const pushRoom = (room: Room, building?: Building, floor?: Floor) => {
    const beds = ix.bedsOf.get(room.id) ?? [];
    const occupied = beds.filter(isBedOccupied);
    const radarCount = ix.radarsOf.get(room.id)?.length ?? 0;
    const bedDeviceCount = beds.reduce((n, b) => n + (b.deviceCount ?? 0), 0);
    const place = [
      multiBuilding && scope.kind === "all" ? building?.buildingName : undefined,
      scope.kind !== "floor" && scope.kind !== "room" ? floor?.floorName : undefined,
    ]
      .filter(Boolean)
      .join(" › ");
    out.push({
      room,
      building,
      floor,
      place,
      beds,
      occupied,
      radarCount,
      bedDeviceCount,
      canDelete: occupied.length === 0,
    });
  };

  if (scope.kind === "room") {
    const r = ix.room.get(scope.roomId);
    if (r) pushRoom(r, ix.building.get(scope.buildingId), ix.floor.get(scope.floorId));
    return out;
  }

  const buildings = scope.kind === "all" ? ix.buildings : [ix.building.get(scope.buildingId)].filter((b): b is Building => !!b);
  for (const b of buildings) {
    const floors =
      scope.kind === "floor"
        ? [ix.floor.get(scope.floorId)].filter((f): f is Floor => !!f)
        : ix.floorsOf.get(b.id) ?? [];
    for (const f of floors) {
      for (const r of ix.roomsOf.get(f.id) ?? []) {
        pushRoom(r, b, f);
      }
    }
  }
  return out;
}

/** 收集范围内的所有床位，并判定是否可删（有入住的床不可删，同房间的空床仍可删） */
export function collectBedCandidates(ix: SpaceIndex, scope: DeleteScope): BedCandidate[] {
  const rooms = collectRoomCandidates(ix, scope);
  const out: BedCandidate[] = [];
  for (const rc of rooms) {
    for (const bed of rc.beds) {
      const occupied = isBedOccupied(bed);
      out.push({
        bed,
        room: rc.room,
        building: rc.building,
        floor: rc.floor,
        place: rc.place,
        occupied,
        deviceCount: bed.deviceCount ?? 0,
        canDelete: !occupied,
      });
    }
  }
  return out;
}

/** 将床位候选按房间分组，便于单间房一键全选空床 */
export function groupBedCandidates(beds: BedCandidate[]): BedRoomCluster[] {
  const map = new Map<string, BedRoomCluster>();
  const clusters: BedRoomCluster[] = [];
  for (const bc of beds) {
    let c = map.get(bc.room.id);
    if (!c) {
      c = { room: bc.room, place: bc.place, beds: [], deletableBeds: [], occupiedCount: 0 };
      map.set(bc.room.id, c);
      clusters.push(c);
    }
    c.beds.push(bc);
    if (bc.canDelete) c.deletableBeds.push(bc);
    else c.occupiedCount++;
  }
  return clusters;
}

/** 计算选中项删除时的连带影响范围 */
export function computeRoomDeleteImpact(selected: RoomCandidate[]): DeleteImpact {
  return {
    rooms: selected.length,
    beds: selected.reduce((n, r) => n + r.beds.length, 0),
    radars: selected.reduce((n, r) => n + r.radarCount, 0),
    bedDevices: selected.reduce((n, r) => n + r.bedDeviceCount, 0),
  };
}

export function computeBedDeleteImpact(selected: BedCandidate[]): DeleteImpact {
  return {
    rooms: 0,
    beds: selected.length,
    radars: 0,
    bedDevices: selected.reduce((n, b) => n + b.deviceCount, 0),
  };
}

/** 删除房间前的实时入住二次核对：只要最新床位数据中该房间任意床位有长者入住，自动拦截跳过 */
export function verifyRoomsBeforeDelete(selected: RoomCandidate[], latestBeds: BedRow[], latestRoomIds?: Set<string>): LiveCheckResult<RoomCandidate> {
  const occByRoom = new Map<string, string[]>();
  for (const b of latestBeds) {
    if (!isBedOccupied(b)) continue;
    const arr = occByRoom.get(b.roomId);
    const who = b.realName || "已入住长者";
    if (arr) arr.push(who);
    else occByRoom.set(b.roomId, [who]);
  }

  const safe: RoomCandidate[] = [];
  const blocked: { item: RoomCandidate; residents: string[] }[] = [];
  const gone: RoomCandidate[] = [];

  for (const item of selected) {
    if (latestRoomIds && !latestRoomIds.has(item.room.id)) {
      gone.push(item);
      continue;
    }
    const residents = occByRoom.get(item.room.id);
    if (residents && residents.length > 0) {
      blocked.push({ item, residents });
      continue;
    }
    safe.push(item);
  }
  return { safe, blocked, gone };
}

/** 删除床位前的实时入住二次核对：只要最新床位数据中该床已入住则拦截，若床已不存在则跳过 */
export function verifyBedsBeforeDelete(selected: BedCandidate[], latestBeds: BedRow[]): LiveCheckResult<BedCandidate> {
  const byId = new Map(latestBeds.map((b) => [b.id, b]));
  const safe: BedCandidate[] = [];
  const blocked: { item: BedCandidate; residents: string[] }[] = [];
  const gone: BedCandidate[] = [];

  for (const item of selected) {
    const cur = byId.get(item.bed.id);
    if (!cur) {
      gone.push(item);
      continue;
    }
    if (isBedOccupied(cur)) {
      blocked.push({ item, residents: [cur.realName || "已入住长者"] });
      continue;
    }
    safe.push({ ...item, bed: cur });
  }
  return { safe, blocked, gone };
}

import { api } from "@radar/core/runtime";
import { getDeliveryIndex, type DeliveryOrgIndex } from "@radar/setup/api/delivery";
import { clearOssFolderCache } from "@radar/setup/api/oss";
import { getMasters, type Master } from "@radar/setup/api/master";
import { getRadars, getRadarTypes, type Radar } from "@radar/setup/api/device";
import { getRoomDesign, getRooms, type Room, type RoomDesign } from "@radar/setup/api/room";
import { getDeviceScenes, type Scene } from "@radar/setup/api/scene";
import { getSpaces, type BedRow, type Building, type Floor } from "@radar/setup/api/space";

export interface CareMemberDevice {
  deviceId: string;
  sn: string;
  deviceType?: number;
  deviceName?: string;
  isOnline?: boolean;
  rangeName?: string;
  qlWorkingType?: number;
  sortOrder?: number;
}

export interface CareMember {
  memberId: string;
  realName: string;
  age?: number;
  /** 1 男，2 女 */
  gender?: number;
  bedName?: string;
  focusLevel?: number;
  devices?: CareMemberDevice[];
}

export interface SpaceSnapshot {
  buildings: Building[];
  floors: Floor[];
  rooms: Room[];
  beds: BedRow[];
}

interface CacheEntry<T> {
  data: T;
  at: number;
}

const mem = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();
const PERSIST_PREFIX = "RC_MOB_CACHE_V1:";
const MAX_MEM_ENTRIES = 80;

function setMemEntry<T>(key: string, entry: CacheEntry<T>) {
  if (mem.has(key)) mem.delete(key);
  mem.set(key, entry);
  while (mem.size > MAX_MEM_ENTRIES) {
    const oldestKey = mem.keys().next().value;
    if (oldestKey === undefined) break;
    mem.delete(oldestKey);
  }
}

const TTL = {
  radars: 15_000,
  rooms: 60_000,
  members: 60_000,
  spaces: 60_000,
  radarTypes: 10 * 60_000,
  masters: 5 * 60_000,
  roomDesign: 60_000,
  deviceScenes: 30_000,
  deliveryIndex: 30_000,
};

function readPersisted<T>(key: string): CacheEntry<T> | undefined {
  try {
    const raw = localStorage.getItem(PERSIST_PREFIX + key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.at !== "number" || parsed.data === undefined) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function writePersisted<T>(key: string, entry: CacheEntry<T>) {
  try {
    localStorage.setItem(PERSIST_PREFIX + key, JSON.stringify(entry));
  } catch {
    /* 存储空间不足时静默忽略 */
  }
}

/** 同步读取内存或本地持久化缓存，用于首帧 0ms 秒开 */
export function peekCache<T>(key: string, persist = false): T | undefined {
  const m = mem.get(key) as CacheEntry<T> | undefined;
  if (m) return m.data;
  if (persist) {
    const p = readPersisted<T>(key);
    if (p) {
      setMemEntry(key, p);
      return p.data;
    }
  }
  return undefined;
}

/** 带 TTL 缓存与并发去重的通用读取器 */
async function loadCached<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  opts?: { force?: boolean; persist?: boolean },
): Promise<T> {
  const now = Date.now();
  if (!opts?.force) {
    const existing = (mem.get(key) as CacheEntry<T> | undefined) ?? (opts?.persist ? readPersisted<T>(key) : undefined);
    if (existing) {
      setMemEntry(key, existing);
      if (now - existing.at < ttlMs) return existing.data;
    }
  }
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;

  const p = fetcher()
    .then((data) => {
      const entry: CacheEntry<T> = { data, at: Date.now() };
      setMemEntry(key, entry);
      if (opts?.persist) writePersisted(key, entry);
      return data;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, p);
  return p;
}

const k = (orgId: string, name: string) => `${orgId}|${name}`;

export function peekRadars(orgId: string) {
  return peekCache<Radar[]>(k(orgId, "radars"), true);
}

export function fetchRadarsCached(orgId: string, force = false) {
  return loadCached(
    k(orgId, "radars"),
    TTL.radars,
    () => getRadars({ priority: "high" }),
    { force, persist: true },
  );
}

export function peekRooms(orgId: string) {
  return peekCache<Room[]>(k(orgId, "rooms"), true);
}

export function fetchRoomsCached(orgId: string, force = false) {
  return loadCached(
    k(orgId, "rooms"),
    TTL.rooms,
    () => getRooms({ priority: "normal" }),
    { force, persist: true },
  );
}

export function peekSpaces(orgId: string) {
  return peekCache<SpaceSnapshot>(k(orgId, "spaces"), true);
}

export function fetchSpacesCached(orgId: string, force = false) {
  return loadCached(
    k(orgId, "spaces"),
    TTL.spaces,
    async () => {
      const sp = await getSpaces({ priority: "normal" });
      // 同步回填 rooms 缓存，避免列表页再查一次
      const roomEntry: CacheEntry<Room[]> = { data: sp.rooms, at: Date.now() };
      setMemEntry(k(orgId, "rooms"), roomEntry);
      writePersisted(k(orgId, "rooms"), roomEntry);
      return sp;
    },
    { force, persist: true },
  );
}

export function fetchRadarTypesCached(orgId: string, force = false) {
  return loadCached(
    k(orgId, "radarTypes"),
    TTL.radarTypes,
    () => getRadarTypes(),
    { force, persist: true },
  );
}

export function fetchMastersCached(orgId: string, force = false) {
  return loadCached<Master[]>(
    k(orgId, "masters"),
    TTL.masters,
    () => getMasters(),
    { force, persist: false },
  );
}

export function peekMembers(orgId: string) {
  return peekCache<CareMember[]>(k(orgId, "members"), true);
}

export function fetchMembersCached(orgId: string, force = false) {
  return loadCached<CareMember[]>(
    k(orgId, "members"),
    TTL.members,
    async () =>
      (
        await api.get<CareMember[]>("/api/room/member-panoramic", {
          priority: "normal",
          params: { pageSize: 500, pageIndex: 0 },
        })
      ).data ?? [],
    { force, persist: true },
  );
}

export function fetchDeviceScenesCached(orgId: string, deviceId: string, force = false) {
  return loadCached<Scene[]>(
    k(orgId, `scenes|${deviceId}`),
    TTL.deviceScenes,
    () => getDeviceScenes(deviceId, { priority: "normal" }),
    { force, persist: false },
  );
}

export function invalidateDeviceScenes(orgId: string, deviceId: string) {
  mem.delete(k(orgId, `scenes|${deviceId}`));
}

export function fetchRoomDesignCached(orgId: string, roomId: string, force = false) {
  return loadCached<RoomDesign | undefined>(
    k(orgId, `design|${roomId}`),
    TTL.roomDesign,
    () => getRoomDesign(roomId, { priority: "high" }),
    { force, persist: false },
  );
}

export function peekDeliveryIndex(orgId: string) {
  return peekCache<DeliveryOrgIndex>(k(orgId, "deliveryIndex"), true);
}

export function fetchDeliveryIndexCached(orgId: string, force = false) {
  return loadCached<DeliveryOrgIndex>(
    k(orgId, "deliveryIndex"),
    TTL.deliveryIndex,
    () => getDeliveryIndex({ priority: "normal" }),
    { force, persist: true },
  );
}

export function invalidateDeliveryIndex(orgId: string) {
  mem.delete(k(orgId, "deliveryIndex"));
  try {
    localStorage.removeItem(PERSIST_PREFIX + k(orgId, "deliveryIndex"));
  } catch {
    /* 忽略 */
  }
}

/** 写操作（建房/配网/保存布置）后失效相关缓存 */
export function invalidateOrgData(orgId: string, roomId?: string) {
  mem.delete(k(orgId, "radars"));
  mem.delete(k(orgId, "rooms"));
  mem.delete(k(orgId, "spaces"));
  if (roomId) mem.delete(k(orgId, `design|${roomId}`));
}

/** 退出登录时清理全部缓存 */
export function clearMobileCache() {
  mem.clear();
  inflight.clear();
  clearOssFolderCache();
  try {
    const rm: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(PERSIST_PREFIX)) rm.push(key);
    }
    rm.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* 忽略 */
  }
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App } from "antd";
import { perfTimer } from "@radar/core";
import { getClientAssets, setBuildingImage, type ClientAssets } from "../api/clientAssets";
import { bindBedDevice, getRadars, getRoomDevices, unbindBedKeepRoom, type RoomDevice } from "../api/device";
import { compressImage, deleteFile, IMAGE_ACCEPT, uploadFile } from "../api/files";
import type { Room } from "../api/room";
import {
  createBed,
  createBuilding,
  deleteBed,
  deleteBuilding,
  deleteFloor,
  deleteRoom,
  getSpaces,
  renameBed,
  renameBuilding,
  renameRoom,
  setRoomSize,
  updateBed,
  updateFloor,
  type BedRow,
  type Building,
  type Floor,
} from "../api/space";
import BuildingsView from "../spaces/BuildingsView";
import BuildingView from "../spaces/BuildingView";
import FloorView from "../spaces/FloorView";
import RoomPanel from "../spaces/RoomPanel";
import type { SortScope } from "../spaces/bedSort";
import {
  AddBuildingDialog,
  AddFloorsDialog,
  AddRoomsDialog,
  BatchDeleteDialog,
  BedCheckInDialog,
  BedSortDialog,
  DeleteDialog,
  type BatchDeleteTarget,
} from "../spaces/dialogs";
import { indexSpaces, roomsOfBuilding, roomsOfFloor, tallyRooms, without, type Spaces, type Tally } from "../spaces/model";
import { nextBedName } from "../spaces/names";
import { useGuide, useGuideFocus } from "../guide/GuideContext";
import { flashSpot } from "../guide/flash";
import { syncAfter } from "../members/deviceSync";
import { useRefreshOn, type Topic } from "../workspace/dataChange";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const EMPTY: Spaces = { buildings: [], floors: [], rooms: [], beds: [], radars: [] };
/** 雷达台数、床位上的长者和设备会被设备管理、长者页改 */
const REFRESH_ON: Topic[] = ["device", "space", "member"];

type Sel = { kind: "building" | "floor"; id: string };
type DeleteTarget = { title: string; name: string; tally: Tally; askName: boolean; run: () => Promise<void> };

/**
 * 楼宇：楼栋 / 楼层 / 房间 / 床位的基础资料。逐级进入：楼栋卡片 → 点进楼栋是楼层卡片 → 点进楼层是房间格子，点房间在右侧改名、改尺寸、管床位。
 * 顶部面包屑回到上一级。
 * 没有户型：房间挂在机构的共用空白户型上，批量建房时可以照着一间已有的房间布置。
 * 进页面一次取回楼栋、楼层、房间、床位和雷达，之后分组、统计、删除前的影响范围都在本地算；改名、删除只改本地数据，新建后静默刷新一次。
 */
export default function SpacesPage() {
  const { message } = App.useApp();
  const [data, setData] = useState<Spaces>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState<Sel>();
  const [roomId, setRoomId] = useState<string>();
  const [addingBuilding, setAddingBuilding] = useState(false);
  const [floorsFor, setFloorsFor] = useState<Building>();
  const [roomsFor, setRoomsFor] = useState<{ building: Building; floor: Floor }>();
  const [del, setDel] = useState<DeleteTarget>();
  const [checkInBed, setCheckInBed] = useState<BedRow>();
  const [sortScope, setSortScope] = useState<SortScope>();
  const [batchDel, setBatchDel] = useState<BatchDeleteTarget>();
  /** 选中房间里的设备和它们绑的床位（只有床位绑定要单独取） */
  const [roomDevices, setRoomDevices] = useState<{ roomId: string; list: RoomDevice[] }>();
  /** 楼栋 id → 图片文件 id（客户端自己存的，平台楼栋上没有图片字段） */
  const [images, setImages] = useState<Record<string, string>>({});
  /** 正在上传图片的楼栋 */
  const [uploading, setUploading] = useState<string>();
  const seq = useRef(0);
  const guide = useGuide();
  const guideRefresh = useRef(guide?.refresh);
  guideRefresh.current = guide?.refresh;

  const load = useCallback(
    async (quiet = false, checkGuide = quiet) => {
      const my = ++seq.current;
      if (!quiet) setLoading(true);
      const pt = perfTimer("楼宇");
      try {
        // 楼栋图取不到不影响页面，退回示意图
        const [s, radars, assets] = await Promise.all([getSpaces(), getRadars(), getClientAssets().catch((): ClientAssets => ({}))]);
        if (my !== seq.current) return;
        setData({ ...s, radars });
        setImages(assets.buildings ?? {});
        // 新建之后的静默刷新：快速开始清单跟着重新检查
        if (checkGuide) guideRefresh.current?.(true);
        pt.info("rooms", s.rooms.length);
        pt.info("beds", s.beds.length);
        pt.endAfterPaint();
      } catch (e) {
        message.error(`加载失败：${errText(e)}`);
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [message],
  );

  useEffect(() => {
    load();
  }, [load]);

  const ix = useMemo(() => indexSpaces(data), [data]);

  // 进去的楼栋 / 楼层没了（刷新后被别人删掉）：回到楼栋列表
  useEffect(() => {
    if (loading || !sel) return;
    if (!(sel.kind === "floor" ? ix.floor.has(sel.id) : ix.building.has(sel.id))) setSel(undefined);
  }, [ix, sel, loading]);

  useEffect(() => {
    if (roomId && !ix.room.has(roomId)) setRoomId(undefined);
  }, [ix, roomId]);

  // 从快速开始清单跳过来：选中那间房所在的楼层并打开房间（页面可能还在加载，等数据到了再选）；要看床位时闪一下床位
  const [focusRoom, setFocusRoom] = useState<{ id: string; beds: boolean }>();
  useGuideFocus("spaces", (f) => f.id && setFocusRoom({ id: f.id, beds: f.spot === "beds" }));
  useEffect(() => {
    const r = focusRoom ? ix.room.get(focusRoom.id) : undefined;
    if (!r) return;
    setFocusRoom(undefined);
    if (r.floorId) setSel({ kind: "floor", id: r.floorId });
    setRoomId(r.id);
    if (focusRoom!.beds) flashSpot([`[data-spot="beds"][data-room="${r.id}"]`]);
  }, [focusRoom, ix]);

  const curFloor = sel?.kind === "floor" ? ix.floor.get(sel.id) : undefined;
  const curBuilding = sel ? (sel.kind === "building" ? ix.building.get(sel.id) : curFloor && ix.building.get(curFloor.buildingId)) : undefined;
  const curRoom = roomId ? ix.room.get(roomId) : undefined;

  const loadRoomDevices = useCallback(
    (id: string) =>
      getRoomDevices(id).then(
        (list) => setRoomDevices({ roomId: id, list }),
        () => setRoomDevices({ roomId: id, list: [] }),
      ),
    [],
  );
  useEffect(() => {
    if (roomId) loadRoomDevices(roomId);
  }, [roomId, loadRoomDevices]);

  // 别的页面改了数据：切回来时静默重取，选中的楼层、房间不变（快速开始清单自己会重查）
  useRefreshOn(REFRESH_ON, () => {
    load(true, false);
    if (roomId) loadRoomDevices(roomId);
  });

  function pick(s: Sel | undefined) {
    setSel(s);
    setRoomId(undefined);
  }

  /** 平台写操作：失败时提示并抛出（原地编辑框据此留在编辑状态） */
  async function act<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      message.error(`${what}失败：${errText(e)}`);
      throw e;
    }
  }

  // ---------- 楼栋 ----------

  async function addBuilding(name: string) {
    const id = await act("新建楼栋", () => createBuilding(name));
    const b: Building = { id, buildingName: name };
    setData((d) => ({ ...d, buildings: [...d.buildings, b] }));
    setAddingBuilding(false);
    pick({ kind: "building", id });
    // 新楼栋紧接着加楼层
    setFloorsFor(b);
  }

  const onRenameBuilding = (b: Building) => async (name: string) => {
    await act("改名", () => renameBuilding(b.id, name));
    setData((d) => ({
      ...d,
      buildings: d.buildings.map((x) => (x.id === b.id ? { ...x, buildingName: name } : x)),
      rooms: d.rooms.map((r) => (r.buildingId === b.id ? { ...r, buildingName: name } : r)),
    }));
  };

  function askDeleteBuilding(b: Building) {
    const floors = ix.floorsOf.get(b.id) ?? [];
    setDel({
      title: `删除楼栋"${b.buildingName}"`,
      name: b.buildingName,
      tally: tallyRooms(ix, roomsOfBuilding(ix, b.id), floors.length),
      askName: floors.length > 0,
      run: async () => {
        await deleteBuilding(b);
        pick(undefined);
        setData((d) => without(d, { buildings: [b.id] }));
        if (images[b.id]) removeImage(b, true);
      },
    });
  }

  /** 选一张图压缩后上传，改对应关系，再删掉换下来的旧文件 */
  function pickImage(b: Building) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_ACCEPT;
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setUploading(b.id);
      try {
        const id = await uploadFile(await compressImage(file), `楼栋-${b.buildingName}.webp`);
        const { next, old } = await setBuildingImage(b.id, id);
        setImages(next.buildings ?? {});
        if (old) deleteFile(old);
      } catch (e) {
        message.error(`上传图片失败：${errText(e)}`);
      } finally {
        setUploading(undefined);
      }
    };
    input.click();
  }

  async function removeImage(b: Building, quiet = false) {
    try {
      const { next, old } = await setBuildingImage(b.id, undefined);
      setImages(next.buildings ?? {});
      if (old) deleteFile(old);
    } catch (e) {
      if (!quiet) message.error(`去掉图片失败：${errText(e)}`);
    }
  }

  // ---------- 楼层 ----------

  const onRenameFloor = (f: Floor) => async (name: string) => {
    await act("改名", () => updateFloor(f.id, { floorName: name }));
    setData((d) => ({
      ...d,
      floors: d.floors.map((x) => (x.id === f.id ? { ...x, floorName: name } : x)),
      rooms: d.rooms.map((r) => (r.floorId === f.id ? { ...r, floorName: name } : r)),
    }));
  };

  async function setFloorNumber(f: Floor, n: number) {
    if (n === f.floorNumber) return;
    try {
      await act("改楼层号", () => updateFloor(f.id, { floorNumber: n }));
      setData((d) => ({ ...d, floors: d.floors.map((x) => (x.id === f.id ? { ...x, floorNumber: n } : x)) }));
    } catch {
      // 已提示
    }
  }

  function askDeleteFloor(f: Floor) {
    const rooms = roomsOfFloor(ix, f.id);
    setDel({
      title: `删除楼层"${ix.building.get(f.buildingId)?.buildingName ?? ""} › ${f.floorName}"`,
      name: f.floorName,
      tally: tallyRooms(ix, rooms),
      askName: rooms.length > 0,
      run: async () => {
        await deleteFloor(f);
        pick({ kind: "building", id: f.buildingId });
        setData((d) => without(d, { floors: [f.id] }));
      },
    });
  }

  // ---------- 房间 ----------

  const roomLabel = useCallback((r: Room) => [r.buildingName, r.floorName, r.roomName].filter(Boolean).join(" › "), []);

  /** 房间改名时，带着旧房号前缀的床位（101-1床）跟着改成新房号 */
  async function onRenameRoom(r: Room, name: string) {
    await act("改名", () => renameRoom(r.id, name));
    setData((d) => ({ ...d, rooms: d.rooms.map((x) => (x.id === r.id ? { ...x, roomName: name } : x)) }));
    const prefix = `${r.roomName}-`;
    const beds = (ix.bedsOf.get(r.id) ?? []).filter((b) => b.bedName.startsWith(prefix));
    const renamed = new Map<string, string>();
    await Promise.all(
      beds.map((b) => {
        const n = name + b.bedName.slice(r.roomName.length);
        return renameBed(b.id, n).then(() => renamed.set(b.id, n), () => {});
      }),
    );
    if (renamed.size) setData((d) => ({ ...d, beds: d.beds.map((x) => (renamed.has(x.id) ? { ...x, bedName: renamed.get(x.id)! } : x)) }));
    if (renamed.size < beds.length) message.warning(`有 ${beds.length - renamed.size} 张床位没跟着改名，可以在床位上双击再改`);
  }

  async function onResize(r: Room, w: number, l: number) {
    await act("改尺寸", () => setRoomSize(r.id, w, l));
    setData((d) => ({ ...d, rooms: d.rooms.map((x) => (x.id === r.id ? { ...x, roomWidth: w, roomLong: l } : x)) }));
    message.success("尺寸已保存");
  }

  function askDeleteRoom(r: Room) {
    setDel({
      title: `删除房间"${roomLabel(r)}"`,
      name: r.roomName,
      // 房间本身不算在"一起删除"里
      tally: { ...tallyRooms(ix, [r]), rooms: 0 },
      askName: false,
      run: async () => {
        await deleteRoom(r);
        setData((d) => without(d, { rooms: [r.id] }));
      },
    });
  }

  // ---------- 床位 ----------

  async function onAddBed(r: Room) {
    const name = nextBedName(r.roomName, (ix.bedsOf.get(r.id) ?? []).map((b) => b.bedName));
    const id = await act("加床位", () => createBed(r.id, name));
    setData((d) => ({ ...d, beds: [...d.beds, { id, bedName: name, roomId: r.id, floorId: r.floorId, buildingId: r.buildingId, bedStatus: 1, sortOrder: 0 }] }));
  }

  async function onRenameBed(b: BedRow, name: string) {
    await act("改名", () => renameBed(b.id, name));
    setData((d) => ({ ...d, beds: d.beds.map((x) => (x.id === b.id ? { ...x, bedName: name } : x)) }));
  }

  async function onSetBedNumber(b: BedRow, bedNumber: number) {
    await act("改床位号", () => updateBed(b.id, { bedNumber }));
    setData((d) => ({ ...d, beds: d.beds.map((x) => (x.id === b.id ? { ...x, bedNumber } : x)) }));
  }

  async function onBindBedDevice(r: Room, b: BedRow, deviceId: string) {
    await act("绑设备", () => bindBedDevice(b.id, deviceId));
    setData((d) => ({ ...d, beds: d.beds.map((x) => (x.id === b.id ? { ...x, deviceCount: (x.deviceCount ?? 0) + 1 } : x)) }));
    await loadRoomDevices(r.id);
    await syncAfter(message, { roomIds: [r.id] });
  }

  /** 平台解绑床位会连房间绑定一起清掉，解绑后再绑回本房间 */
  async function onUnbindBedDevice(r: Room, b: BedRow, dev: RoomDevice) {
    await act("解绑", () => unbindBedKeepRoom(b.id, r.id, dev.deviceId));
    setData((d) => ({ ...d, beds: d.beds.map((x) => (x.id === b.id ? { ...x, deviceCount: Math.max(0, (x.deviceCount ?? 1) - 1) } : x)) }));
    await loadRoomDevices(r.id);
    await syncAfter(message, { roomIds: [r.id] });
  }

  async function onDeleteBed(b: BedRow) {
    await act("删除床位", () => deleteBed(b));
    setData((d) => without(d, { beds: [b.id] }));
  }

  // ---------- 渲染 ----------

  const allBeds = data.beds.length;
  const floorTally = (f: Floor) => tallyRooms(ix, roomsOfFloor(ix, f.id));

  const buildingTally = (b: Building) => tallyRooms(ix, roomsOfBuilding(ix, b.id), ix.floorsOf.get(b.id)?.length ?? 0);
  const toList = () => pick(undefined);

  const floorsOf = useCallback((id: string) => ix.floorsOf.get(id) ?? [], [ix]);
  const existingOf = useCallback((id: string) => roomsOfFloor(ix, id), [ix]);

  /** 从楼栋列表或楼层列表直接打开批量加房间：优先挑第一个空楼层 */
  function openBatchRooms(b?: Building) {
    const pickFloor = (building: Building) => {
      const fls = floorsOf(building.id);
      if (!fls.length) return undefined;
      return fls.find((f) => existingOf(f.id).length === 0) ?? fls[fls.length - 1];
    };
    if (b) {
      const floor = pickFloor(b);
      if (floor) setRoomsFor({ building: b, floor });
      return;
    }
    const candidates = ix.buildings.filter((x) => floorsOf(x.id).length > 0);
    if (!candidates.length) return;
    const withEmpty = candidates.find((x) => floorsOf(x.id).some((f) => existingOf(f.id).length === 0)) ?? candidates[0]!;
    const floor = pickFloor(withEmpty);
    if (floor) setRoomsFor({ building: withEmpty, floor });
  }

  const hasAnyFloor = data.floors.length > 0;

  return (
    <div className="space-page">
      <section className="space-main">
        {curFloor && curBuilding ? (
          <FloorView
            key={curFloor.id}
            building={curBuilding}
            floor={curFloor}
            rooms={roomsOfFloor(ix, curFloor.id)}
            bedsOf={(id) => ix.bedsOf.get(id) ?? []}
            radarsOf={(id) => ix.radarsOf.get(id)?.length ?? 0}
            tally={floorTally(curFloor)}
            selRoom={roomId}
            onPickRoom={(id) => setRoomId((cur) => (cur === id ? undefined : id))}
            onPickList={toList}
            onPickBuilding={() => pick({ kind: "building", id: curBuilding.id })}
            onRename={onRenameFloor(curFloor)}
            onNumber={(n) => setFloorNumber(curFloor, n)}
            onAddRooms={() => setRoomsFor({ building: curBuilding, floor: curFloor })}
            onSortBeds={floorTally(curFloor).beds > 0 ? () => setSortScope({ kind: "floor", buildingId: curBuilding.id, floorId: curFloor.id }) : undefined}
            onBatchDelete={floorTally(curFloor).rooms > 0 ? () => setBatchDel({ mode: "rooms", scope: { kind: "floor", buildingId: curBuilding.id, floorId: curFloor.id } }) : undefined}
            onDelete={() => askDeleteFloor(curFloor)}
            panel={
              curRoom && (
                <RoomPanel
                  room={curRoom}
                  place={`${curBuilding.buildingName} › ${curFloor.floorName}`}
                  beds={ix.bedsOf.get(curRoom.id) ?? []}
                  radars={ix.radarsOf.get(curRoom.id) ?? []}
                  roomDevices={roomDevices?.roomId === curRoom.id ? roomDevices.list : undefined}
                  onCheckIn={setCheckInBed}
                  onBindBedDevice={(b, id) => onBindBedDevice(curRoom, b, id)}
                  onUnbindBedDevice={(b, dev) => onUnbindBedDevice(curRoom, b, dev)}
                  onClose={() => setRoomId(undefined)}
                  onRename={(n) => onRenameRoom(curRoom, n)}
                  onResize={(w, l) => onResize(curRoom, w, l)}
                  onAddBed={() => onAddBed(curRoom)}
                  onRenameBed={onRenameBed}
                  onSetBedNumber={onSetBedNumber}
                  onDeleteBed={onDeleteBed}
                  onBatchDeleteBeds={() => setBatchDel({ mode: "beds", scope: { kind: "room", buildingId: curBuilding.id, floorId: curFloor.id, roomId: curRoom.id } })}
                  onDelete={() => askDeleteRoom(curRoom)}
                />
              )
            }
          />
        ) : curBuilding ? (
          <BuildingView
            key={curBuilding.id}
            building={curBuilding}
            floors={ix.floorsOf.get(curBuilding.id) ?? []}
            floorTally={floorTally}
            onPickList={toList}
            onPickFloor={(id) => pick({ kind: "floor", id })}
            onRename={onRenameBuilding(curBuilding)}
            onAddFloors={() => setFloorsFor(curBuilding)}
            onAddRooms={() => openBatchRooms(curBuilding)}
            onSortBeds={buildingTally(curBuilding).beds > 0 ? () => setSortScope({ kind: "building", buildingId: curBuilding.id }) : undefined}
            onBatchDelete={buildingTally(curBuilding).rooms > 0 ? () => setBatchDel({ mode: "rooms", scope: { kind: "building", buildingId: curBuilding.id } }) : undefined}
            onDelete={() => askDeleteBuilding(curBuilding)}
          />
        ) : (
          <BuildingsView
            buildings={ix.buildings}
            loading={loading}
            total={{ rooms: data.rooms.length, beds: allBeds }}
            tally={buildingTally}
            onPick={(id) => pick({ kind: "building", id })}
            onAdd={() => setAddingBuilding(true)}
            onAddRooms={hasAnyFloor ? () => openBatchRooms() : undefined}
            onSortBeds={allBeds > 0 ? () => setSortScope({ kind: "all" }) : undefined}
            onBatchDelete={data.rooms.length > 0 ? () => setBatchDel({ mode: "rooms", scope: { kind: "all" } }) : undefined}
            onRefresh={() => load()}
            onDelete={askDeleteBuilding}
            images={images}
            uploading={uploading}
            onPickImage={pickImage}
            onRemoveImage={removeImage}
          />
        )}
      </section>

      <AddBuildingDialog open={addingBuilding} names={data.buildings.map((b) => b.buildingName)} onClose={() => setAddingBuilding(false)} onCreate={addBuilding} />
      <AddFloorsDialog
        building={floorsFor}
        floors={floorsFor ? ix.floorsOf.get(floorsFor.id) ?? [] : []}
        onClose={() => setFloorsFor(undefined)}
        onDone={() => {
          const b = floorsFor;
          setFloorsFor(undefined);
          if (b) pick({ kind: "building", id: b.id });
          load(true);
        }}
      />
      <AddRoomsDialog
        target={roomsFor}
        buildings={ix.buildings}
        floorsOf={floorsOf}
        existingOf={existingOf}
        rooms={data.rooms}
        roomLabel={roomLabel}
        onChangeTarget={(next) => {
          setRoomsFor(next);
          if (sel?.kind === "floor") pick({ kind: "floor", id: next.floor.id });
        }}
        onClose={() => setRoomsFor(undefined)}
        onDone={() => load(true)}
      />
      <BedCheckInDialog
        bed={checkInBed}
        place={curRoom ? roomLabel(curRoom) : ""}
        onClose={() => setCheckInBed(undefined)}
        onDone={(name) => {
          const b = checkInBed;
          setCheckInBed(undefined);
          if (b) setData((d) => ({ ...d, beds: d.beds.map((x) => (x.id === b.id ? { ...x, bedStatus: 2, realName: name } : x)) }));
        }}
      />
      <BedSortDialog
        open={!!sortScope}
        initialScope={sortScope ?? { kind: "all" }}
        ix={ix}
        allBeds={data.beds}
        onClose={() => setSortScope(undefined)}
        onDone={() => load(true, false)}
      />
      <BatchDeleteDialog target={batchDel} ix={ix} onClose={() => setBatchDel(undefined)} onDone={() => load(true)} />
      <DeleteDialog
        target={del}
        onCancel={() => setDel(undefined)}
        onConfirm={async () => {
          if (!del) return;
          try {
            await del.run();
            message.success("已删除");
            setDel(undefined);
          } catch (e) {
            message.error(`删除失败：${errText(e)}`);
          }
        }}
      />
    </div>
  );
}

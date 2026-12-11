import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Empty, Input, Progress, Select, Spin } from "antd";
import { FileSearchOutlined, PlayCircleOutlined, ReloadOutlined, SearchOutlined, StopOutlined } from "@ant-design/icons";
import { isAbortError, perfTimer } from "@radar/core";
import { getDeviceTypeMap, getRadars, getStoredProperties, writeDeviceProperties, type Radar, type StoredProperty } from "../api/device";
import { getRoomDesign, getRooms, radarElements, readFromDevice, saveRoomDesign, type Room, type RoomDesign } from "../api/room";
import { getDeviceScenes, type Scene } from "../api/scene";
import { checkRoom, ZONE_TYPES, type Level, type RadarReport, type RoomReport } from "../rooms/check";
import RoomDetail, { IssueItem, LEVEL_TEXT, type DeviceRead } from "../rooms/RoomDetail";
import { pool } from "../scenes/plan";
import { placeInLayout, setSlotArea, slotSource } from "../rooms/radarSlot";
import { areaText, type InstallArea } from "../rooms/installArea";
import { useGuideFocus } from "../guide/GuideContext";
import { ModuleName } from "../workspace/ModuleName";
import { MasterDetailLayout } from "../workspace/MasterDetailLayout";
import { useRefreshOn, type Topic } from "../workspace/dataChange";

type Filter = "all" | "radar" | "problem";

interface RoomEntry {
  report: RoomReport;
  /** 是否已经取回房间布置并完成检查（大机构按需检查时，未检查的房间不会误报“布置里没有雷达”） */
  checked: boolean;
}

const FILTERS: { key: Filter; label: string; test: (e: RoomEntry) => boolean }[] = [
  { key: "all", label: "全部", test: () => true },
  { key: "radar", label: "有雷达", test: (e) => e.report.radars.length > 0 },
  { key: "problem", label: "有问题", test: (e) => e.checked && (e.report.level === "error" || e.report.level === "warn") },
];

/** 房间数不超过该阈值时进页自动全量体检；大机构首屏秒开，点击单间即时体检或手动按楼栋/全院体检 */
const AUTO_SCAN_MAX = 60;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const byName = (a?: string, b?: string) => (a ?? "").localeCompare(b ?? "", "zh-CN", { numeric: true });
const roomOrder = (a: Room, b: Room) =>
  (a.buildingSortOrder ?? 0) - (b.buildingSortOrder ?? 0) ||
  byName(a.buildingName, b.buildingName) ||
  (a.floorNumber ?? 0) - (b.floorNumber ?? 0) ||
  byName(a.floorName, b.floorName) ||
  (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
  byName(a.roomName, b.roomName);

type DesignState = { design?: RoomDesign; error?: string };
type ScanState = { scope: string; done: number; total: number };

/** 诊断结果取决于房间、绑定、布置和写到设备上的配置 */
const REFRESH_ON: Topic[] = ["device", "space", "design", "config"];

/**
 * 房间诊断：左侧房间列表（虚拟滚动 + 诊断状态），右侧诊断总览或单间平面图与配置比对。
 * - 首屏仅拉房间与雷达 2 个列表，大机构（200~500 间房）秒开；
 * - 小机构（≤ 60 间）自动后台体检；中大型机构支持单间点击即时体检、按楼栋体检和全院体检（低优先级 + 可随时取消）。
 */
export default function RoomsPage() {
  const { message } = App.useApp();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [devices, setDevices] = useState<Radar[]>([]);
  const [types, setTypes] = useState<Map<number, string>>(new Map());
  const [designs, setDesigns] = useState<Map<string, DesignState>>(new Map());
  const [values, setValues] = useState<Map<string, Record<string, StoredProperty>>>(new Map());
  const [scenes, setScenes] = useState<Map<string, Scene[]>>(new Map());
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState<ScanState>();
  const [roomLoading, setRoomLoading] = useState<string>();
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [selId, setSelId] = useState<string>();
  /** 右侧显示诊断结果（全部问题）还是单个房间 */
  const [showReport, setShowReport] = useState(true);
  const [reads, setReads] = useState<Record<string, DeviceRead>>({});
  /** 正在重排区域编号的房间 */
  const [fixing, setFixing] = useState<string>();
  const [scrollTarget, setScrollTarget] = useState<{ key: string; seq: number }>();
  const loadSeq = useRef(0);
  const scanAbort = useRef<AbortController | null>(null);
  const roomsRef = useRef<Room[]>([]);
  const devicesRef = useRef<Radar[]>([]);
  roomsRef.current = rooms;
  devicesRef.current = devices;

  useEffect(
    () => () => {
      scanAbort.current?.abort();
    },
    [],
  );

  const stopScan = useCallback(() => {
    scanAbort.current?.abort();
    scanAbort.current = null;
    setScanning(undefined);
  }, []);

  /** 取一批设备的平台记录和场景 */
  const loadDeviceData = useCallback(async (list: Radar[], opts?: { signal?: AbortSignal; priority?: "low" | "normal"; onStep?: () => void }) => {
    if (!list.length) return;
    const reqOpts = opts?.signal || opts?.priority ? { signal: opts.signal, priority: opts.priority } : undefined;
    const v = new Map<string, Record<string, StoredProperty>>();
    const s = new Map<string, Scene[]>();
    await pool(
      list,
      opts?.priority === "low" ? 4 : 6,
      async (d) => {
        const [vals, sc] = await Promise.all([
          getStoredProperties(d.sn, reqOpts).catch(() => ({})),
          getDeviceScenes(d.id, reqOpts).catch(() => []),
        ]);
        if (opts?.signal?.aborted) return;
        v.set(d.sn, vals);
        s.set(d.id, sc);
        opts?.onStep?.();
      },
      opts?.signal,
    );
    if (opts?.signal?.aborted && !v.size) return;
    if (v.size) setValues((m) => new Map([...m, ...v]));
    if (s.size) setScenes((m) => new Map([...m, ...s]));
  }, []);

  /** 批量体检指定房间（低优先级 + 可取消 + 边检边刷出结果） */
  const scanRooms = useCallback(
    async (targetRooms: Room[], allDevices: Radar[], scope: string) => {
      if (!targetRooms.length) return;
      scanAbort.current?.abort();
      const ac = new AbortController();
      scanAbort.current = ac;
      const low = { priority: "low" as const, signal: ac.signal };

      const targetIds = new Set(targetRooms.map((r) => r.id));
      const zoned = allDevices.filter((x) => x.roomId && targetIds.has(x.roomId) && (x.deviceType === undefined || ZONE_TYPES.has(x.deviceType)));
      const total = targetRooms.length + zoned.length;
      let done = 0;
      setScanning({ scope, done: 0, total });

      const pendingDesigns = new Map<string, DesignState>();
      const pendingVals = new Map<string, Record<string, StoredProperty>>();
      const pendingScenes = new Map<string, Scene[]>();
      const flush = () => {
        if (pendingDesigns.size) {
          const batch = new Map(pendingDesigns);
          pendingDesigns.clear();
          setDesigns((m) => new Map([...m, ...batch]));
        }
        if (pendingVals.size) {
          const batch = new Map(pendingVals);
          pendingVals.clear();
          setValues((m) => new Map([...m, ...batch]));
        }
        if (pendingScenes.size) {
          const batch = new Map(pendingScenes);
          pendingScenes.clear();
          setScenes((m) => new Map([...m, ...batch]));
        }
      };
      const tick = () => {
        if (ac.signal.aborted) return;
        done++;
        setScanning({ scope, done, total });
        if (done % 6 === 0) flush();
      };

      const allLayouts: DesignState[] = [];
      try {
        await Promise.all([
          pool(
            targetRooms,
            4,
            async (r) => {
              try {
                const design = await getRoomDesign(r.id, low);
                if (ac.signal.aborted) return;
                const st = { design };
                pendingDesigns.set(r.id, st);
                allLayouts.push(st);
              } catch (e) {
                if (ac.signal.aborted || isAbortError(e)) return;
                const st = { error: errText(e) };
                pendingDesigns.set(r.id, st);
              }
              tick();
            },
            ac.signal,
          ),
          pool(
            zoned,
            4,
            async (d) => {
              const [vals, sc] = await Promise.all([
                getStoredProperties(d.sn, low).catch(() => ({})),
                getDeviceScenes(d.id, low).catch(() => []),
              ]);
              if (ac.signal.aborted) return;
              pendingVals.set(d.sn, vals);
              pendingScenes.set(d.id, sc);
              tick();
            },
            ac.signal,
          ),
        ]);
        flush();
        if (ac.signal.aborted) return;
        // 布置里有、但没绑房间的雷达：补取记录和场景（不挡界面）
        const have = new Set(zoned.map((x) => x.sn));
        const inLayouts = new Set(allLayouts.flatMap((x) => radarElements(x.design).map((e) => e.sn)));
        const extra = allDevices.filter((x) => !have.has(x.sn) && inLayouts.has(x.sn));
        if (extra.length) await loadDeviceData(extra, { signal: ac.signal, priority: "low" });
      } finally {
        flush();
        if (scanAbort.current === ac) {
          scanAbort.current = null;
          setScanning(undefined);
        }
      }
    },
    [loadDeviceData],
  );

  /** 加载房间与雷达列表；小机构自动体检，大机构秒开等待按需或手动触发 */
  const load = useCallback(
    async (quiet = false, forceScan = false) => {
      const seq = ++loadSeq.current;
      scanAbort.current?.abort();
      scanAbort.current = null;
      setScanning(undefined);
      if (!quiet) {
        setLoading(true);
        setReads({});
      }
      const pt = perfTimer("房间诊断");
      try {
        const [r, d] = await Promise.all([getRooms(), getRadars()]);
        if (seq !== loadSeq.current) return;
        pt.lap("rooms+devices");
        setRooms(r);
        setDevices(d);
        setDesigns(new Map());
        setValues(new Map());
        setScenes(new Map());
        pt.info("rooms", r.length);
        pt.info("devices", d.length);
        pt.endAfterPaint();
        if (forceScan || r.length <= AUTO_SCAN_MAX) {
          void scanRooms(r, d, "全院");
        }
      } catch (e) {
        message.error(`加载失败：${errText(e)}`);
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [message, scanRooms],
  );

  useEffect(() => {
    load();
    getDeviceTypeMap().then(setTypes, () => {});
  }, [load]);

  useRefreshOn(REFRESH_ON, () => load(true));

  const typeName = useCallback((t?: number) => (t === undefined ? "未知型号" : types.get(t) ?? `型号 ${t}`), [types]);

  /** 按楼栋分组供大机构“按楼栋体检”使用 */
  const buildings = useMemo(() => {
    const m = new Map<string, { key: string; name: string; rooms: Room[] }>();
    for (const r of [...rooms].sort(roomOrder)) {
      const key = r.buildingId ?? r.buildingName ?? "__none__";
      const name = r.buildingName || "未分楼栋";
      const cur = m.get(key);
      if (cur) cur.rooms.push(r);
      else m.set(key, { key, name, rooms: [r] });
    }
    return [...m.values()];
  }, [rooms]);

  const entries = useMemo(() => {
    const layoutRooms = new Map<string, Room[]>();
    for (const room of rooms)
      for (const e of radarElements(designs.get(room.id)?.design)) if (e.sn) layoutRooms.set(e.sn, [...(layoutRooms.get(e.sn) ?? []), room]);
    const devsByRoom = new Map<string, Radar[]>();
    for (const d of devices) if (d.roomId) devsByRoom.set(d.roomId, [...(devsByRoom.get(d.roomId) ?? []), d]);

    const m = new Map<string, RoomEntry>();
    for (const room of [...rooms].sort(roomOrder)) {
      const ds = designs.get(room.id);
      if (ds) {
        m.set(room.id, {
          checked: true,
          report: checkRoom({ room, design: ds.design, designError: ds.error, devices, values, scenes, layoutRooms }),
        });
      } else {
        // 尚未体检：只列出绑定雷达用于筛选，不做缺布置误判
        const bound = (devsByRoom.get(room.id) ?? []).map<RadarReport>((d) => ({ sn: d.sn, device: d, issues: [], level: "none" }));
        m.set(room.id, {
          checked: false,
          report: { room, radars: bound, issues: [], level: "none" },
        });
      }
    }
    return m;
  }, [rooms, designs, devices, values, scenes]);

  const allEntries = useMemo(() => [...entries.values()], [entries]);
  const checkedCount = useMemo(() => allEntries.filter((e) => e.checked).length, [allEntries]);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.key, allEntries.filter(f.test).length])) as Record<Filter, number>, [allEntries]);

  const shown = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const test = FILTERS.find((f) => f.key === filter)!.test;
    return allEntries.filter(
      (e) =>
        test(e) &&
        (!kw ||
          [e.report.room.roomName, e.report.room.buildingName, e.report.room.floorName, ...e.report.radars.flatMap((x) => [x.sn, x.device?.deviceName, x.area?.name])].some((v) =>
            v?.toLowerCase().includes(kw),
          )),
    );
  }, [allEntries, filter, q]);

  const selEntry = selId ? entries.get(selId) : undefined;
  const sel = selEntry?.report;

  /** 点开还没体检过的房间：立即以普通优先级按需诊断该房间（不等待全院体检） */
  useEffect(() => {
    if (!selId || loading || designs.has(selId)) return;
    let alive = true;
    setRoomLoading(selId);
    const boundDevs = devices.filter((d) => d.roomId === selId);
    Promise.all([
      getRoomDesign(selId),
      loadDeviceData(boundDevs.filter((d) => !values.has(d.sn) || !scenes.has(d.id))),
    ])
      .then(async ([design]) => {
        if (!alive) return;
        setDesigns((m) => new Map(m).set(selId, { design }));
        const sns = new Set(radarElements(design).map((e) => e.sn));
        const extra = devices.filter((d) => sns.has(d.sn) && !values.has(d.sn));
        if (extra.length) await loadDeviceData(extra);
      })
      .catch((e) => {
        if (alive) setDesigns((m) => new Map(m).set(selId, { error: errText(e) }));
      })
      .finally(() => {
        if (alive) setRoomLoading((cur) => (cur === selId ? undefined : cur));
      });
    return () => {
      alive = false;
    };
  }, [selId, loading, designs, devices, values, scenes, loadDeviceData]);

  function pick(id: string) {
    setSelId(id);
    setShowReport(false);
    setScrollTarget((s) => ({ key: id, seq: (s?.seq ?? 0) + 1 }));
  }

  // 从快速开始或 Ctrl+K 跳过来：打开指定房间或触发全院体检
  useGuideFocus("rooms", (f) => {
    if (f.id) pick(f.id);
    else if (f.action === "diagnose") {
      setShowReport(true);
      if (roomsRef.current.length) void scanRooms(roomsRef.current, devicesRef.current, "全院");
      else void load(false, true);
    }
  });

  async function readDevice(r: RadarReport) {
    const sn = r.sn;
    setReads((m) => ({ ...m, [sn]: { ...m[sn], loading: true, error: undefined } }));
    try {
      const data = await readFromDevice(sn, ["QL_radar_config", "QL_radar_area"]);
      setReads((m) => ({ ...m, [sn]: { at: Date.now(), config: data.QL_radar_config ?? data.QL_radar_para_config, area: data.QL_radar_area ?? data.QL_radar_para_area } }));
      getStoredProperties(sn).then((v) => setValues((m) => new Map(m).set(sn, v)), () => {});
    } catch (e) {
      setReads((m) => ({ ...m, [sn]: { at: undefined, error: `读取失败：${errText(e)}` } }));
    }
  }

  /** 重排区域编号：重新取布置再保存（保存时 index 改成位置），设备上的数组不变，不用下发 */
  async function renumber(roomId: string) {
    setFixing(roomId);
    try {
      const design = await getRoomDesign(roomId);
      if (!design) throw new Error("房间布置读不到");
      await saveRoomDesign(roomId, { roomStyle: design.roomStyle, elements: design.elements });
      const fresh = await getRoomDesign(roomId);
      setDesigns((m) => new Map(m).set(roomId, { design: fresh }));
      await Promise.all(
        radarElements(fresh)
          .filter((e) => e.sn && e.qingLanConfig && devices.some((d) => d.sn === e.sn))
          .map((e) => writeDeviceProperties(e.sn!, [{ propertyName: "QL_radar_design", value: e.qingLanConfig }], true).catch(() => {})),
      );
      message.success("区域编号已重排，平台画布和设备上的编号现在一致");
    } catch (e) {
      message.error(`重排失败：${errText(e)}`);
    } finally {
      setFixing(undefined);
    }
  }

  /** 绑在房间、布置里没有的雷达：按空位置 → 户型 → 空白默认放进布置 */
  async function addSlot(roomId: string, d: Radar) {
    setFixing(roomId);
    try {
      const src = await slotSource(d, roomId);
      await placeInLayout(d, roomId, src);
      const fresh = await getRoomDesign(roomId);
      setDesigns((m) => new Map(m).set(roomId, { design: fresh }));
      message.success(src.kind === "blank" ? "已放进布置（空白配置），到设备属性 › 安装区域画区域并下发" : "已放进布置，到设备属性 › 安装区域点“按房间布置下发”发到设备上");
    } catch (e) {
      message.error(`放进布置失败：${errText(e)}`);
    } finally {
      setFixing(undefined);
    }
  }

  /** 改雷达的安装区域：只保存布置（设备上没有这一项） */
  async function setArea(roomId: string, r: RadarReport, a: InstallArea | null) {
    try {
      if (!(await setSlotArea(roomId, r.sn, a))) throw new Error("布置里已经没有这台雷达了，请刷新");
      const fresh = await getRoomDesign(roomId);
      setDesigns((m) => new Map(m).set(roomId, { design: fresh }));
      message.success(a ? `${r.device?.deviceName || r.sn} 装在${areaText(a)}` : "已清除安装区域");
    } catch (e) {
      message.error(`保存安装区域失败：${errText(e)}`);
    }
  }

  const levelDot = (l: Level) => (l === "error" ? "bad" : l === "warn" ? "warn" : l === "ok" ? "good" : "none");

  return (
    <MasterDetailLayout
      storageKey="ops:room-list-width"
      defaultWidth={320}
      listClassName="room-list"
      title={<ModuleName k="rooms" />}
      subtitle={`${rooms.length} 间 · ${counts.problem} 间有问题`}
      actions={<Button type="text" size="small" icon={<ReloadOutlined />} onClick={() => load()} title="刷新列表" />}
      controls={
        <>
          <Input allowClear prefix={<SearchOutlined style={{ color: "var(--rc-text-muted)" }} />} placeholder="房间 / 楼栋 / 楼层 / 设备" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg">
            {FILTERS.map((f) => (
              <button key={f.key} className={f.key === filter ? "on" : ""} onClick={() => setFilter(f.key)}>
                {f.label} <b>{counts[f.key]}</b>
              </button>
            ))}
          </div>
        </>
      }
      beforeList={
        <button className={`room-report-entry${showReport ? " on" : ""}`} onClick={() => setShowReport(true)}>
          <FileSearchOutlined /> 诊断结果
          <span className="grow" />
          {scanning ? (
            <span className="muted small">
              检查中 {scanning.done}/{scanning.total}
            </span>
          ) : checkedCount < rooms.length ? (
            <span className="muted small">
              已检 {checkedCount}/{rooms.length}
            </span>
          ) : (
            <b>{counts.problem}</b>
          )}
        </button>
      }
      listAriaLabel="房间"
      loading={loading && !rooms.length}
      empty={shown.length === 0}
      emptyDescription="没有符合条件的房间"
      scrollToKey={scrollTarget}
      navKeys={shown.map((e) => e.report.room.id)}
      selectedKey={showReport ? undefined : selId}
      onSelectKey={pick}
      footer={`显示 ${shown.length} / ${rooms.length} · 已体检 ${checkedCount} 间 · ↑↓ 切换`}
      virtual={{
        items: shown,
        getKey: (e) => e.report.room.id,
        renderItem: (e) => {
          const r = e.report;
          const n = r.radars.reduce((k, x) => k + x.issues.length, 0) + r.issues.length;
          return (
            <div
              key={r.room.id}
              data-id={r.room.id}
              role="option"
              aria-selected={!showReport && r.room.id === selId}
              className={`dev-row${!showReport && r.room.id === selId ? " on" : ""}`}
              onClick={() => pick(r.room.id)}
            >
              <i className={`lvl ${e.checked ? levelDot(r.level) : "none"}`} />
              <span className="dev-row-main">
                <b>{r.room.roomName}</b>
                <small>
                  {[r.room.buildingName, r.room.floorName].filter(Boolean).join(" · ")}
                  {r.radars.length > 0 && ` · ${r.radars.length} 台雷达`}
                  {r.radars.length > 1 && r.radars.some((x) => x.area) && `（${[...new Set(r.radars.map((x) => areaText(x.area) ?? "未设区域"))].join("、")}）`}
                </small>
              </span>
              {!e.checked ? (
                <span className="dev-row-last off">未体检</span>
              ) : r.level === "error" || r.level === "warn" ? (
                <span className={`dev-row-last room-n ${r.level}`}>{n} 个问题</span>
              ) : r.level === "ok" ? (
                <span className="dev-row-last off">正常</span>
              ) : null}
            </div>
          );
        },
      }}
      detail={
        showReport ? (
          <Report
            entries={allEntries}
            buildings={buildings}
            loading={loading}
            scanning={scanning}
            onScanAll={() => scanRooms(rooms, devices, "全院")}
            onScanBuilding={(key) => {
              const b = buildings.find((x) => x.key === key);
              if (b) void scanRooms(b.rooms, devices, b.name);
            }}
            onStopScan={stopScan}
            onPick={pick}
          />
        ) : sel ? (
          selEntry?.checked ? (
            <RoomDetail
              key={sel.room.id}
              report={sel}
              typeName={typeName}
              reads={reads}
              onRead={readDevice}
              onFix={(i, r) => (i.fix === "add-slot" ? r.device && addSlot(sel.room.id, r.device) : renumber(sel.room.id))}
              fixing={fixing === sel.room.id}
              onArea={(r, a) => setArea(sel.room.id, r, a)}
              onDecor={(d) => setDesigns((m) => new Map(m).set(sel.room.id, { design: d }))}
            />
          ) : (
            <div style={{ padding: 80, textAlign: "center" }}>
              <Spin tip={roomLoading === sel.room.id ? `正在诊断 ${sel.room.roomName}…` : "加载房间布置…"} />
            </div>
          )
        ) : (
          <Empty style={{ marginTop: 120 }} description="选择左侧的房间" />
        )
      }
    />
  );
}

/** 诊断结果：机构里所有已体检房间的问题，点一条跳到那个房间；大机构支持按楼栋 / 全院体检与随时停止 */
function Report({
  entries,
  buildings,
  loading,
  scanning,
  onScanAll,
  onScanBuilding,
  onStopScan,
  onPick,
}: {
  entries: RoomEntry[];
  buildings: { key: string; name: string; rooms: Room[] }[];
  loading: boolean;
  scanning?: ScanState;
  onScanAll: () => void;
  onScanBuilding: (key: string) => void;
  onStopScan: () => void;
  onPick: (id: string) => void;
}) {
  const checked = entries.filter((e) => e.checked).map((e) => e.report);
  const bad = checked.filter((r) => r.level === "error" || r.level === "warn");
  const withRadar = entries.filter((e) => e.report.radars.length > 0);
  const radars = checked.flatMap((r) => r.radars);
  const n = (l: Level) => radars.filter((x) => x.level === l).length;
  const sum = (l: "error" | "warn") =>
    checked.reduce((k, r) => k + r.issues.filter((i) => i.level === l).length + r.radars.reduce((j, x) => j + x.issues.filter((i) => i.level === l).length, 0), 0);

  return (
    <div className="detail room-detail">
      <div className="detail-head">
        <div className="detail-title">
          <h1>诊断结果</h1>
          <span className="muted small">
            已体检 {checked.length} / {entries.length} 间
          </span>
          <span className="grow" />
          {scanning ? (
            <Button size="small" danger icon={<StopOutlined />} onClick={onStopScan}>
              停止体检
            </Button>
          ) : (
            <>
              {buildings.length > 1 && (
                <Select
                  size="small"
                  style={{ width: 176 }}
                  placeholder="按楼栋体检"
                  value={null}
                  onChange={onScanBuilding}
                  options={buildings.map((b) => ({ value: b.key, label: `${b.name}（${b.rooms.length} 间）` }))}
                />
              )}
              <Button type="primary" size="small" icon={<PlayCircleOutlined />} disabled={!entries.length} onClick={onScanAll}>
                {checked.length < entries.length ? `全院体检（${entries.length} 间）` : "重新全院体检"}
              </Button>
            </>
          )}
        </div>
        <div className="detail-sub room-sub">
          <span>房间布置、区域、平台记录和场景里的区域引用都在本地核对；设备上实际生效的值请进房间点「读设备核对」</span>
        </div>
      </div>
      {scanning && (
        <div className="ops-card">
          正在体检（{scanning.scope}）：读取房间布置、平台记录与设备场景 {scanning.done} / {scanning.total}
          <Progress percent={Math.round((scanning.done / Math.max(1, scanning.total)) * 100)} size="small" showInfo={false} />
        </div>
      )}
      <div className="kpis">
        <div>
          <small>有雷达的房间</small>
          <b>{withRadar.length}</b>
        </div>
        <div>
          <small>已检雷达：正常 / 注意 / 问题</small>
          <b>
            {n("ok")} / {n("warn")} / {n("error")}
          </b>
        </div>
        <div>
          <small>问题</small>
          <b className="err-text">{sum("error")}</b>
        </div>
        <div>
          <small>提醒</small>
          <b>{sum("warn")}</b>
        </div>
      </div>
      {!loading && !scanning && checked.length < entries.length && entries.length > AUTO_SCAN_MAX && (
        <div className="ops-card muted small">
          当前机构共 {entries.length} 间房，为避免首屏并发请求过多，已开启按需体检：点击左侧任意房间可即时诊断，也可点右上角按楼栋或全院批量体检。
        </div>
      )}
      {!loading && !scanning && checked.length > 0 && !bad.length && <Empty style={{ marginTop: 40 }} description="已体检的房间没有发现问题" />}
      {bad.map((r) => (
        <div key={r.room.id} className="ops-card report-room" onClick={() => onPick(r.room.id)} role="button">
          <h2>
            <span>{r.room.roomName}</span>
            <small className="muted">{[r.room.buildingName, r.room.floorName].filter(Boolean).join(" · ")}</small>
            <span className="grow" />
            <span className={`grade ${r.level === "error" ? "bad" : "warn"}`}>{LEVEL_TEXT[r.level]}</span>
          </h2>
          <ul className="issues">
            {r.issues.map((i, k) => (
              <IssueItem key={`r${k}`} i={i} />
            ))}
            {r.radars.flatMap((x, idx) => x.issues.map((i, k) => <IssueItem key={`${idx}-${k}`} i={i} who={x.device?.deviceName || x.sn || "未绑设备"} />))}
          </ul>
        </div>
      ))}
    </div>
  );
}

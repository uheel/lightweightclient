import { useEffect, useMemo, useState } from "react";
import {
  Bath,
  BedDouble,
  Bell,
  ChevronLeft,
  ChevronRight,
  Compass,
  Grid2x2,
  Keyboard,
  List,
  QrCode,
  Sofa,
  Wifi,
  Zap,
} from "lucide-react";
import { deviceLink, isAbortError, platformNow, type Session } from "@radar/core/runtime";
import {
  createRadar,
  getDeviceReport,
  getRadars,
  getRadarTypes,
  supportsCall,
  type DeviceReport,
  type Radar,
} from "@radar/setup/api/device";
import { getMasters, type MasterOption } from "@radar/setup/api/master";
import { getRoomDesign, radarElements, roomSize, type Room } from "@radar/setup/api/room";
import { getSceneTemplates, type SceneTemplate } from "@radar/setup/api/scene";
import { getSpaces, type BedRow, type Building, type Floor } from "@radar/setup/api/space";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import type { ParsedRadarQr } from "@radar/setup/qr";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import { installAreaOf } from "@radar/setup/rooms/installArea";
import { mountOf, validate, zonesOf, type QlConfig } from "@radar/setup/rooms/qinglan";
import { maxMinutes } from "@radar/setup/scenes/plan";
import {
  initialTasks,
  runAutoSetup,
  type AlarmSelection,
  type CallSetupConfig,
  type MemberSetupConfig,
  type SetupRunResult,
  type TaskState,
} from "@radar/setup/setup/engine";
import {
  buildPresetConfig,
  enforceFixedSupervision,
  inferPreset,
  SCENE_PRESET_LIST,
  SCENE_PRESETS,
  type ScenePresetKey,
} from "@radar/setup/setup/presets";
import { isNativeMobile, nativeScanBarcode, setBackButtonHandler } from "../native/bridge";
import { cacheDeviceBtInfo, loadInstallerPrefs, saveInstallerPrefs } from "../storage/installerPrefs";
import { AdvancedOptionsContent } from "../components/AdvancedOptionsSheet";
import { BottomSheet } from "../components/BottomSheet";
import { MobileAngleCalibrator } from "../components/MobileAngleCalibrator";
import { MockScannerSheet } from "../components/MockScannerSheet";
import { ProvisioningSheet } from "../components/ProvisioningSheet";
import { SetupExecutionView } from "../components/SetupExecutionView";
import { useToast } from "../components/Toast";
import { TouchRoomCanvas } from "../components/TouchRoomCanvas";

const SIDE_WALLS = [
  { value: 1 as const, label: "上墙" },
  { value: 2 as const, label: "右墙" },
  { value: 3 as const, label: "下墙" },
  { value: 4 as const, label: "左墙" },
];
const TOP_DIRS = [
  { value: 1 as const, label: "朝上" },
  { value: 2 as const, label: "朝右" },
  { value: 3 as const, label: "朝下" },
  { value: 4 as const, label: "朝左" },
];
const MOBILE_RE = /^1[3-9]\d{9}$/;

type Mode = "home" | "form" | "exec";

export function QuickSetupTab({
  s,
  externalDevice,
  onClearExternal,
  onRefreshTrigger,
}: {
  s: Session;
  externalDevice?: Radar | null;
  onClearExternal?: () => void;
  onRefreshTrigger?: () => void;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("home");

  // 机构字典与空间数据
  const [radarTypes, setRadarTypes] = useState<{ value: number; label: string }[]>([]);
  const [existingRadars, setExistingRadars] = useState<Radar[]>([]);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [beds, setBeds] = useState<BedRow[]>([]);
  const [masters, setMasters] = useState<MasterOption[]>([]);
  const [templates, setTemplates] = useState<SceneTemplate[]>([]);
  const [prefsVersion, setPrefsVersion] = useState(0);

  // 设备与房间状态
  const [deviceMode, setDeviceMode] = useState<"new" | "existing">("new");
  const [activeDevice, setActiveDevice] = useState<Radar>();
  const [sn, setSn] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [deviceType, setDeviceType] = useState<number>(() => loadInstallerPrefs().deviceType);
  const [typeInferred, setTypeInferred] = useState(false);
  const [btInfo, setBtInfo] = useState<{ btName?: string; btMac?: string }>({});

  const [roomMode, setRoomMode] = useState<"new" | "existing">("new");
  const [buildingId, setBuildingId] = useState<string>();
  const [floorId, setFloorId] = useState<string>();
  const [roomId, setRoomId] = useState<string>();
  const [newBuildingName, setNewBuildingName] = useState("1号楼");
  const [newFloorName, setNewFloorName] = useState("1楼");
  const [newRoomName, setNewRoomName] = useState("");

  // 在线检测
  const [onlineState, setOnlineState] = useState<{ online: boolean; rssi?: number; fw?: string }>({ online: false });
  const [skipOffline, setSkipOffline] = useState(false);

  // 场景、尺寸与区域布局
  const [preset, setPreset] = useState<ScenePresetKey>(() => loadInstallerPrefs().preset);
  const [roomWidthM, setRoomWidthM] = useState(3.6);
  const [roomLongM, setRoomLongM] = useState(4.0);
  const [installType, setInstallType] = useState<0 | 1>(() => loadInstallerPrefs().installType);
  const [installDirection, setInstallDirection] = useState<1 | 2 | 3 | 4>(1);
  const [installHeight, setInstallHeight] = useState(2.2);
  const [qlConfig, setQlConfig] = useState<QlConfig>(() =>
    buildPresetConfig({ preset: "bedroom", roomWidthM: 3.6, roomLongM: 4.0, installType: 1, installDirection: 1, installHeight: 2.2 }),
  );

  // 告警、通话、长者
  const [alarms, setAlarms] = useState<AlarmSelection[]>([]);
  const [callable, setCallable] = useState(false);
  const [callCfg, setCallCfg] = useState<CallSetupConfig>({ mode: "none" });
  const [memberCfg, setMemberCfg] = useState<MemberSetupConfig>({ enabled: false, realName: "", phoneNumber: "" });
  const [angleGrade, setAngleGrade] = useState<"ok" | "warn" | "bad" | "none">("none");

  // 弹层状态
  const [mockScanOpen, setMockScanOpen] = useState(false);
  const [pickDevOpen, setPickDevOpen] = useState(false);
  const [devKeyword, setDevKeyword] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualSn, setManualSn] = useState("");
  const [provOpen, setProvOpen] = useState(false);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [angleOpen, setAngleOpen] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);

  // 执行状态
  const [submitting, setSubmitting] = useState(false);
  const [running, setRunning] = useState(false);
  const [tasks, setTasks] = useState<TaskState[]>([]);
  const [result, setResult] = useState<SetupRunResult>();
  const [fatalError, setFatalError] = useState<string>();

  const activeSn = (activeDevice?.sn || sn).trim();
  const activeType = activeDevice?.deviceType ?? deviceType;
  const hasZones = ZONE_TYPES.has(activeType);

  const liveMap = useLiveMap(mode === "form" && activeSn ? [activeSn] : []);
  const live = activeSn ? liveMap[activeSn] : undefined;

  useEffect(() => {
    if (live) setOnlineState((cur) => ({ ...cur, online: true }));
  }, [live?.updatedAt]);

  // 加载机构基础数据
  async function loadOrgData() {
    const [rTypes, rList, sp, mList, tList] = await Promise.all([
      getRadarTypes().catch(() => []),
      getRadars().catch(() => []),
      getSpaces().catch(() => ({ buildings: [] as Building[], floors: [] as Floor[], rooms: [] as Room[], beds: [] as BedRow[] })),
      getMasters().catch(() => []),
      getSceneTemplates().catch(() => []),
    ]);
    setRadarTypes(rTypes);
    setExistingRadars(rList.filter((d) => !d.isDisabled));
    setBuildings(sp.buildings);
    setFloors(sp.floors);
    setRooms(sp.rooms);
    setBeds(sp.beds);
    const ms: MasterOption[] = mList
      .filter((m) => !m.isDisabled)
      .map((m) => ({
        id: m.id,
        deviceName: m.deviceName,
        sn: m.sn,
        ipAddress: m.ipAddress,
        sipUserName: m.sipUserName,
        sipServer: m.sipServer,
        covers: false,
      }));
    setMasters(ms);
    setTemplates(tList);

    const prefs = loadInstallerPrefs();
    const hitB = sp.buildings.find((b) => b.id === prefs.buildingId) ?? sp.buildings[0];
    if (hitB) {
      setBuildingId(hitB.id);
      const hitF =
        sp.floors.find((f) => f.buildingId === hitB.id && f.id === prefs.floorId) ??
        sp.floors.find((f) => f.buildingId === hitB.id);
      setFloorId(hitF?.id);
    } else {
      setBuildingId(undefined);
      setFloorId(undefined);
    }
    if (prefs.callMode === "master" && prefs.callMasterId) {
      const m = ms.find((x) => x.id === prefs.callMasterId);
      if (m) setCallCfg({ mode: "master", master: m });
    }
  }

  useEffect(() => {
    void loadOrgData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.orgId]);

  // 处理来自「设备」Tab 的跳转重配
  useEffect(() => {
    if (!externalDevice) return;
    openExistingDevice(externalDevice);
    onClearExternal?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalDevice?.id]);

  // Android 返回键：先关弹层，再退回快配首页
  useEffect(() => {
    setBackButtonHandler(() => {
      if (canvasOpen) return setCanvasOpen(false), true;
      if (angleOpen) return setAngleOpen(false), true;
      if (advOpen) return setAdvOpen(false), true;
      if (provOpen) return setProvOpen(false), true;
      if (pickDevOpen) return setPickDevOpen(false), true;
      if (manualOpen) return setManualOpen(false), true;
      if (mockScanOpen) return setMockScanOpen(false), true;
      if (mode === "form") return setMode("home"), true;
      return false;
    });
    return () => setBackButtonHandler(null);
  }, [canvasOpen, angleOpen, advOpen, provOpen, pickDevOpen, manualOpen, mockScanOpen, mode]);

  // 型号变化时检查通话能力并重置告警推荐
  useEffect(() => {
    let alive = true;
    supportsCall(activeType).then(
      (ok) => {
        if (!alive) return;
        setCallable(ok);
        setCallCfg((cur) => {
          if (!ok && (cur.mode === "master" || cur.mode === "phone")) return { mode: "none" };
          if (ok && cur.mode === "tts") return { mode: "none" };
          return cur;
        });
      },
      () => alive && setCallable(false),
    );
    return () => {
      alive = false;
    };
  }, [activeType]);

  useEffect(() => {
    const p = SCENE_PRESETS[preset];
    setAlarms(
      p.alarms.map((item) => ({
        item,
        enabled: item.defaultOn,
        minutes: item.leaveDelay ?? (item.duration ? Math.min(item.duration, maxMinutes(activeType)) : undefined),
        callMaster: item.defaultCall,
      })),
    );
  }, [preset, activeType]);

  // 表单页每 4 秒轮询设备在线状态
  useEffect(() => {
    if (mode !== "form" || !activeSn) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const [rep, list] = await Promise.all([
          getDeviceReport(activeSn, activeType, undefined, { signal: ac.signal, priority: "high" }).catch(() => ({} as DeviceReport)),
          getRadars({ signal: ac.signal, priority: "low" }).catch(() => []),
        ]);
        if (ac.signal.aborted) return;
        const dev = list.find((x) => x.sn.toLowerCase() === activeSn.toLowerCase());
        const link = deviceLink({ live, lastReportAt: rep.lastReportAt, platformOnline: dev?.isOnline, now: platformNow() });
        setOnlineState({
          online: link.online,
          rssi: rep.rssi ?? dev?.rssi,
          fw: rep.angle?.fw ?? dev?.firmwareVersion,
        });
        if (dev && !activeDevice) setActiveDevice(dev);
      } catch (e) {
        if (ac.signal.aborted || isAbortError(e)) return;
      }
      if (!ac.signal.aborted) timer = setTimeout(check, 4000);
    };
    void check();
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, activeSn, activeType]);

  function applyPreset(pKey: ScenePresetKey, keepSize = false, overrideMount?: 0 | 1) {
    const p = SCENE_PRESETS[pKey];
    const w = keepSize ? roomWidthM : p.roomWidth;
    const l = keepSize ? roomLongM : p.roomLong;
    const mt = overrideMount ?? p.installType;
    const h = mt === 1 ? (pKey === "living" ? 2.4 : 2.2) : 2.5;
    setPreset(pKey);
    if (!keepSize) {
      setRoomWidthM(w);
      setRoomLongM(l);
    }
    setInstallType(mt);
    setInstallDirection(1);
    setInstallHeight(h);
    setQlConfig(buildPresetConfig({ preset: pKey, roomWidthM: w, roomLongM: l, installType: mt, installDirection: 1, installHeight: h }));
  }

  function rebuildLayout(next: Partial<{ w: number; l: number; mt: 0 | 1; dir: 1 | 2 | 3 | 4 }>) {
    const w = next.w ?? roomWidthM;
    const l = next.l ?? roomLongM;
    const mt = next.mt ?? installType;
    const dir = next.dir ?? installDirection;
    setQlConfig(buildPresetConfig({ preset, roomWidthM: w, roomLongM: l, installType: mt, installDirection: dir, installHeight }));
  }

  async function hydrateFromRoom(rId: string, radarSn?: string, room?: Room) {
    try {
      const design = await getRoomDesign(rId);
      const sz = roomSize(design, room);
      const wM = Math.max(1.5, Math.min(10, Number((sz.width / 100).toFixed(1))));
      const lM = Math.max(1.5, Math.min(10, Number((sz.height / 100).toFixed(1))));
      setRoomWidthM(wM);
      setRoomLongM(lM);
      const el = radarElements(design).find((e) => (radarSn && e.sn?.toLowerCase() === radarSn.toLowerCase()) || !!e.qingLanConfig);
      if (el?.qingLanConfig) {
        const cfg = el.qingLanConfig;
        const p = inferPreset(cfg, installAreaOf(el)?.type);
        setPreset(p);
        const mt: 0 | 1 = mountOf(cfg) === 0 ? 0 : 1;
        const dir = (cfg.installDirection && cfg.installDirection >= 1 && cfg.installDirection <= 4 ? cfg.installDirection : 1) as 1 | 2 | 3 | 4;
        const h = cfg.installHeight && cfg.installHeight > 0 ? cfg.installHeight : SCENE_PRESETS[p].installHeight;
        setInstallType(mt);
        setInstallDirection(dir);
        setInstallHeight(h);
        if ((cfg.ranges ?? []).length > 0) {
          setQlConfig(enforceFixedSupervision(cfg));
        } else {
          setQlConfig(buildPresetConfig({ preset: p, roomWidthM: wM, roomLongM: lM, installType: mt, installDirection: dir, installHeight: h }));
        }
      } else {
        setQlConfig(buildPresetConfig({ preset, roomWidthM: wM, roomLongM: lM, installType, installDirection, installHeight }));
      }
    } catch {
      /* 读取房间布置失败则保留当前预设 */
    }
  }

  function applyScannedQr(parsed: ParsedRadarQr) {
    setMockScanOpen(false);
    setManualOpen(false);
    setResult(undefined);
    setFatalError(undefined);
    setTasks([]);
    setSkipOffline(false);
    setAngleGrade("none");
    setMemberCfg({ enabled: false, realName: "", phoneNumber: "" });
    setBtInfo({ btName: parsed.btName, btMac: parsed.btMac });
    cacheDeviceBtInfo(parsed.sn, { btName: parsed.btName, btMac: parsed.btMac, deviceType: parsed.inferredDeviceType });
    setPrefsVersion((v) => v + 1);

    // 若本机构已有此 SN，直接回填已有设备信息
    const exist = existingRadars.find((d) => d.sn.toLowerCase() === parsed.sn.toLowerCase());
    if (exist) {
      openExistingDevice(exist);
      toast(`已识别到机构已有雷达「${exist.deviceName || exist.sn}」`, "ok");
      return;
    }

    const prefs = loadInstallerPrefs();
    const dt = parsed.inferredDeviceType ?? prefs.deviceType ?? 6;
    setDeviceMode("new");
    setActiveDevice(undefined);
    setSn(parsed.sn);
    setDeviceName("");
    setDeviceType(dt);
    setTypeInferred(parsed.inferredDeviceType !== undefined);
    setOnlineState({ online: false });
    setRoomMode("new");
    setRoomId(undefined);
    setNewRoomName("");
    applyPreset(prefs.preset, false, prefs.installType);
    setMode("form");
    if (parsed.inferredDeviceType) {
      toast(`已自动识别为 ${parsed.inferredDeviceType === 6 ? "6 型 AIO" : "13 型 UltraFall"}`, "ok");
    }
  }

  function openExistingDevice(d: Radar) {
    setDeviceMode("existing");
    setActiveDevice(d);
    setSn(d.sn);
    setDeviceName(d.deviceName || d.sn);
    setDeviceType(d.deviceType ?? 6);
    setTypeInferred(false);
    setOnlineState({ online: !!d.isOnline, rssi: d.rssi, fw: d.firmwareVersion });
    setSkipOffline(false);
    setResult(undefined);
    setFatalError(undefined);
    setTasks([]);
    setAngleGrade("none");
    setMemberCfg({ enabled: false, realName: "", phoneNumber: "" });
    if (d.roomId) {
      const r = rooms.find((x) => x.id === d.roomId);
      setRoomMode("existing");
      setBuildingId(r?.buildingId ?? buildingId);
      setFloorId(r?.floorId ?? floorId);
      setRoomId(d.roomId);
      void hydrateFromRoom(d.roomId, d.sn, r);
    } else {
      setRoomMode("new");
      setRoomId(undefined);
      setNewRoomName("");
      applyPreset(loadInstallerPrefs().preset, false, loadInstallerPrefs().installType);
    }
    setMode("form");
  }

  async function triggerScan() {
    if (!isNativeMobile()) {
      setMockScanOpen(true);
      return;
    }
    try {
      const parsed = await nativeScanBarcode();
      if (parsed) {
        applyScannedQr(parsed);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "扫码已取消或未授予相机权限", "warn");
    }
  }

  const visibleFloors = useMemo(() => floors.filter((f) => f.buildingId === buildingId), [floors, buildingId]);
  const visibleRooms = useMemo(
    () => rooms.filter((r) => (!buildingId || r.buildingId === buildingId) && (!floorId || r.floorId === floorId)),
    [rooms, buildingId, floorId],
  );
  const existingResident = useMemo(
    () => (roomMode === "existing" && roomId ? beds.find((b) => b.roomId === roomId && b.realName)?.realName : undefined),
    [beds, roomMode, roomId],
  );
  const zoneErrors = useMemo(() => (hasZones ? validate(qlConfig).filter((i) => i.level === "error") : []), [hasZones, qlConfig]);

  async function handleExecute() {
    if (!activeSn) return toast("请输入或扫描雷达 SN", "warn");
    if (roomMode === "new" && !newRoomName.trim()) return toast("请输入房间名称（如 302）", "warn");
    if (roomMode === "existing" && !roomId) return toast("请选择已有房间或切到一键新房", "warn");
    if (zoneErrors.length) return toast(`区域有误：${zoneErrors[0].text}`, "warn");
    if (callCfg.mode === "master" && !callCfg.master) return toast("请在「告警与通话」中选择管理主机", "warn");
    if ((callCfg.mode === "phone" || callCfg.mode === "tts") && !MOBILE_RE.test((callCfg.phone ?? "").trim())) {
      return toast("请在「告警与通话」中填写 11 位手机号", "warn");
    }
    if (memberCfg.enabled && (!memberCfg.realName.trim() || !MOBILE_RE.test(memberCfg.phoneNumber.trim()))) {
      return toast("请补全长者姓名与 11 位手机号，或关闭入住", "warn");
    }

    // 保存现场记忆偏好，方便下一台连续装机
    saveInstallerPrefs({
      buildingId,
      floorId,
      preset,
      deviceType: activeType,
      installType,
      callMode: callCfg.mode,
      callMasterId: callCfg.master?.id,
    });
    setPrefsVersion((v) => v + 1);

    setSubmitting(true);
    let dev = activeDevice;
    // 若是全新未登记设备且在线检测前还没注册，这里先登记再下发
    if (deviceMode === "new" && !dev) {
      const targetName = deviceName.trim() || `${(roomMode === "new" ? newRoomName.trim() : rooms.find((r) => r.id === roomId)?.roomName) || activeSn.slice(-4)}雷达`;
      try {
        const createdId = await createRadar({
          sn: activeSn,
          deviceName: targetName,
          deviceType: activeType,
          ...(roomMode === "existing" && roomId ? { buildingId, floorId, roomId } : {}),
        });
        const list = await getRadars().catch(() => []);
        dev = list.find((x) => x.sn.toLowerCase() === activeSn.toLowerCase()) ?? {
          id: typeof createdId === "string" ? createdId : "",
          sn: activeSn,
          deviceName: targetName,
          deviceType: activeType,
          orgId: s.orgId,
          orgName: s.orgName,
          isOnline: onlineState.online,
          isDisabled: false,
        };
        setActiveDevice(dev);
        setDeviceMode("existing");
      } catch (e) {
        setSubmitting(false);
        return toast(`登记设备失败：${e instanceof Error ? e.message : String(e)}`, "err");
      }
    }
    setSubmitting(false);
    setMode("exec");
    await runPipeline(dev);
  }

  async function runPipeline(devOverride?: Radar) {
    const dev = devOverride ?? activeDevice;
    const plan = {
      orgId: s.orgId,
      deviceMode: dev ? ("existing" as const) : deviceMode,
      existingDevice: dev,
      sn: activeSn,
      deviceName: deviceName.trim() || dev?.deviceName || `${newRoomName.trim() || activeSn.slice(-4)}雷达`,
      deviceType: activeType,
      online: onlineState.online,
      roomMode,
      buildingId,
      floorId,
      roomId,
      newBuildingName,
      newFloorName,
      newRoomName,
      roomWidthM,
      roomLongM,
      createBedIfMissing: SCENE_PRESETS[preset].defaultCreateBed || memberCfg.enabled,
      preset,
      installArea: SCENE_PRESETS[preset].installArea,
      qlConfig: hasZones ? qlConfig : undefined,
      alarms,
      call: callCfg,
      member: memberCfg,
    };

    setRunning(true);
    setFatalError(undefined);
    setResult(undefined);
    setTasks(initialTasks(plan));
    try {
      const res = await runAutoSetup(plan, (next) => setTasks(next));
      setResult(res);
      if (res.roomId) {
        setRoomMode("existing");
        setRoomId(res.roomId);
        if (res.buildingId) setBuildingId(res.buildingId);
        if (res.floorId) setFloorId(res.floorId);
      }
      if (res.deviceId && !activeDevice) {
        setDeviceMode("existing");
        setActiveDevice({
          id: res.deviceId,
          sn: res.sn,
          deviceName: res.deviceName,
          deviceType: res.deviceType,
          orgId: s.orgId,
          orgName: s.orgName,
          roomId: res.roomId,
          roomName: res.roomName,
          isOnline: onlineState.online,
          isDisabled: false,
        });
      }
      onRefreshTrigger?.();
      void loadOrgData();
    } catch (e) {
      setFatalError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  function handleNextRadar() {
    const prefs = loadInstallerPrefs();
    setActiveDevice(undefined);
    setDeviceMode("new");
    setSn("");
    setDeviceName("");
    setNewRoomName("");
    setRoomId(undefined);
    setRoomMode("new");
    setResult(undefined);
    setFatalError(undefined);
    setTasks([]);
    setMode("home");
    if (prefs.autoScanNext) {
      void triggerScan();
    }
  }

  const prefs = useMemo(() => loadInstallerPrefs(), [prefsVersion]);
  const rememberedBuilding = buildings.find((b) => b.id === (buildingId ?? prefs.buildingId))?.buildingName;
  const rememberedFloor = floors.find((f) => f.id === (floorId ?? prefs.floorId))?.floorName;
  const rememberedMaster = masters.find((m) => m.id === (callCfg.master?.id ?? prefs.callMasterId))?.deviceName;
  const enabledAlarmCount = alarms.filter((a) => a.enabled).length;

  const filteredDevs = existingRadars.filter((d) => {
    const q = devKeyword.trim().toLowerCase();
    if (!q) return true;
    return d.sn.toLowerCase().includes(q) || (d.deviceName ?? "").toLowerCase().includes(q) || (d.roomName ?? "").toLowerCase().includes(q);
  });

  // ==================== 执行与验收视图 ====================
  if (mode === "exec") {
    return (
      <SetupExecutionView
        sn={activeSn}
        roomWidthM={roomWidthM}
        roomLongM={roomLongM}
        qlConfig={hasZones ? qlConfig : undefined}
        running={running}
        tasks={tasks}
        result={result}
        fatalError={fatalError}
        onRetry={() => void runPipeline()}
        onNextRadar={handleNextRadar}
        onDone={() => setMode("home")}
      />
    );
  }

  // ==================== 快配首页（扫码英雄入口） ====================
  if (mode === "home") {
    return (
      <div className="m-scroll">
        <div className="m-hero-card">
          <h2>扫码一键配雷达</h2>
          <p>自动识别 SN 与型号，带出常用楼栋与预设，最快 15 秒完成建房、区域下发与验收。</p>
          <button type="button" className="m-scan-cta" onClick={() => void triggerScan()}>
            <QrCode size={22} /> 扫码一键配雷达
          </button>
          <div className="m-hero-sub">
            <button type="button" onClick={() => setPickDevOpen(true)}>
              <List size={15} /> 选已有雷达 ({existingRadars.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setManualSn("");
                setManualOpen(true);
              }}
            >
              <Keyboard size={15} /> 手动输 SN
            </button>
          </div>
        </div>

        {/* 记住的现场默认偏好 */}
        <div className="m-memory-strip">
          <span className="small muted">当前默认记忆：</span>
          <span className="m-chip primary">{SCENE_PRESETS[prefs.preset].title}</span>
          <span className="m-chip">{prefs.installType === 1 ? "侧装" : "顶装"}</span>
          {rememberedBuilding && <span className="m-chip">{rememberedBuilding}{rememberedFloor ? ` / ${rememberedFloor}` : ""}</span>}
          {rememberedMaster && <span className="m-chip ok">主机 {rememberedMaster}</span>}
        </div>

        {/* 快速操作提示 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>现场快配 3 步走</h3>
          </div>
          <div className="m-list-item">
            <span className="m-chip primary">1</span>
            <div style={{ flex: 1 }}>
              <b style={{ fontSize: 13 }}>扫机身标签二维码</b>
              <div className="small muted">支持 AIO（radar_DID）与 Ultra（0151…）格式，自动存蓝牙 MAC</div>
            </div>
          </div>
          <div className="m-list-item">
            <span className="m-chip primary">2</span>
            <div style={{ flex: 1 }}>
              <b style={{ fontSize: 13 }}>填房号 + 选场景预设</b>
              <div className="small muted">默认沿用上次楼栋和装法；需要时点开微调画布、倾角或告警</div>
            </div>
          </div>
          <div className="m-list-item" style={{ borderBottom: "none" }}>
            <span className="m-chip primary">3</span>
            <div style={{ flex: 1 }}>
              <b style={{ fontSize: 13 }}>一键下发 + 走动验收</b>
              <div className="small muted">自动处理 4 属性合并下发与 code 103 重试，完后平面图实时看点位</div>
            </div>
          </div>
        </div>

        {/* 弹层：模拟扫码 / 选已有设备 / 手输 SN */}
        <MockScannerSheet open={mockScanOpen} onClose={() => setMockScanOpen(false)} onResult={applyScannedQr} />

        <BottomSheet open={pickDevOpen} title="选择已有雷达" onClose={() => setPickDevOpen(false)}>
          <input
            className="m-input"
            style={{ marginBottom: 10 }}
            value={devKeyword}
            onChange={(e) => setDevKeyword(e.target.value)}
            placeholder="搜索名称、SN 或房间号"
          />
          {filteredDevs.length === 0 ? (
            <div className="small muted" style={{ textAlign: "center", padding: 20 }}>暂无匹配设备</div>
          ) : (
            filteredDevs.map((d) => (
              <div
                key={d.id}
                className="m-dev-card"
                onClick={() => {
                  setPickDevOpen(false);
                  openExistingDevice(d);
                }}
              >
                <div className="m-dev-top">
                  <div className="m-dev-name">
                    <span className={`m-status-dot${d.isOnline ? " online" : ""}`} />
                    <span>{d.deviceName || d.sn}</span>
                  </div>
                  <span className={`m-chip ${d.isOnline ? "ok" : ""}`}>{d.isOnline ? "在线" : "离线"}</span>
                </div>
                <div className="m-dev-meta">
                  <span className="mono">{d.sn}</span>
                  <span>{d.roomName || "未绑房间"}</span>
                </div>
              </div>
            ))
          )}
        </BottomSheet>

        <BottomSheet open={manualOpen} title="手动输入 SN" onClose={() => setManualOpen(false)}>
          <div className="m-field">
            <div className="m-label">设备序列号（SN）或二维码文本</div>
            <input
              className="m-input mono"
              value={manualSn}
              onChange={(e) => setManualSn(e.target.value)}
              placeholder="如 01513CDC7570C50D"
              autoFocus
            />
          </div>
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-block"
            onClick={() => {
              const p = parseQuickInput(manualSn);
              if (!p) return toast("请输入有效的 SN（至少 6 位字符）", "warn");
              applyScannedQr(p);
            }}
          >
            确定并配置
          </button>
        </BottomSheet>
      </div>
    );
  }

  // ==================== 极速单页快配卡 ====================
  return (
    <>
      <div className="m-scroll has-sticky">
        <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" style={{ paddingLeft: 2 }} onClick={() => setMode("home")}>
            <ChevronLeft size={18} /> 返回
          </button>
          <button
            type="button"
            className={`m-chip ${onlineState.online ? "ok" : "warn"}`}
            style={{ border: "none", cursor: "pointer", padding: "5px 10px" }}
            onClick={() => setProvOpen(true)}
          >
            <Wifi size={12} /> {onlineState.online ? "在线" : skipOffline ? "已选离线预配" : "未上线 · 点此配网"}
          </button>
        </div>

        {/* 1. 设备信息条 */}
        <div className="m-card">
          <div className="m-card-head" style={{ marginBottom: 8 }}>
            <span className="mono" style={{ fontSize: 13, fontWeight: 700, wordBreak: "break-all" }}>
              {activeSn}
            </span>
            {typeInferred && <span className="m-chip ok">已自动识别</span>}
          </div>
          <div className="m-grid-2">
            <div className="m-field" style={{ marginBottom: 0 }}>
              <div className="m-label">雷达型号</div>
              <select
                className="m-select"
                style={{ height: 40, fontSize: 13 }}
                value={activeType}
                disabled={deviceMode === "existing" && !!activeDevice}
                onChange={(e) => {
                  setDeviceType(Number(e.target.value));
                  setTypeInferred(false);
                }}
              >
                {(radarTypes.length
                  ? radarTypes
                  : [
                      { value: 6, label: "AIO Care Terminal (6)" },
                      { value: 13, label: "FallSense Terminal (13)" },
                      { value: 15, label: "FallSense Calling Terminal (15)" },
                    ]
                ).map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="m-field" style={{ marginBottom: 0 }}>
              <div className="m-label">设备名称（可留空）</div>
              <input
                className="m-input"
                style={{ height: 40, fontSize: 13 }}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="留空按房号生成"
              />
            </div>
          </div>
        </div>

        {/* 2. 房间位置 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>安装房间</h3>
            <div className="m-seg" style={{ width: 156 }}>
              <button
                type="button"
                className={`m-seg-btn${roomMode === "new" ? " active" : ""}`}
                style={{ height: 28, fontSize: 12 }}
                onClick={() => setRoomMode("new")}
              >
                一键新房
              </button>
              <button
                type="button"
                className={`m-seg-btn${roomMode === "existing" ? " active" : ""}`}
                style={{ height: 28, fontSize: 12 }}
                disabled={!rooms.length}
                onClick={() => setRoomMode("existing")}
              >
                已有房
              </button>
            </div>
          </div>

          {roomMode === "new" ? (
            <>
              <div className="m-grid-2" style={{ marginBottom: 10 }}>
                <div>
                  <div className="m-label">楼栋</div>
                  {buildings.length ? (
                    <select
                      className="m-select"
                      style={{ height: 40, fontSize: 13 }}
                      value={buildingId ?? ""}
                      onChange={(e) => {
                        const bid = e.target.value || undefined;
                        setBuildingId(bid);
                        setFloorId(floors.find((f) => f.buildingId === bid)?.id);
                      }}
                    >
                      <option value="">新建 {newBuildingName}</option>
                      {buildings.map((b) => (
                        <option key={b.id} value={b.id}>{b.buildingName}</option>
                      ))}
                    </select>
                  ) : (
                    <input className="m-input" style={{ height: 40, fontSize: 13 }} value={newBuildingName} onChange={(e) => setNewBuildingName(e.target.value)} />
                  )}
                </div>
                <div>
                  <div className="m-label">楼层</div>
                  {buildingId && visibleFloors.length ? (
                    <select
                      className="m-select"
                      style={{ height: 40, fontSize: 13 }}
                      value={floorId ?? ""}
                      onChange={(e) => setFloorId(e.target.value || undefined)}
                    >
                      <option value="">新建 {newFloorName}</option>
                      {visibleFloors.map((f) => (
                        <option key={f.id} value={f.id}>{f.floorName}</option>
                      ))}
                    </select>
                  ) : (
                    <input className="m-input" style={{ height: 40, fontSize: 13 }} value={newFloorName} onChange={(e) => setNewFloorName(e.target.value)} />
                  )}
                </div>
              </div>
              <div className="m-field">
                <div className="m-label">新房间号 / 名称 *</div>
                <input
                  className="m-input"
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  placeholder="例如 302 或 张大爷卧室"
                />
              </div>
            </>
          ) : (
            <div className="m-field">
              <div className="m-label">选择已有房间 *</div>
              <select
                className="m-select"
                value={roomId ?? ""}
                onChange={(e) => {
                  const id = e.target.value;
                  setRoomId(id);
                  if (id) void hydrateFromRoom(id, activeSn, rooms.find((r) => r.id === id));
                }}
              >
                <option value="">请选择房间</option>
                {visibleRooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.roomName}
                    {r.buildingName ? ` · ${r.buildingName}` : ""}
                    {r.floorName ? `/${r.floorName}` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* 3. 场景预设与安装方式 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>场景与装法</h3>
            <span className="small muted">{roomWidthM.toFixed(1)}×{roomLongM.toFixed(1)} m</span>
          </div>

          <div className="m-grid-3" style={{ marginBottom: 12 }}>
            {SCENE_PRESET_LIST.map((p) => {
              const Icon = p.key === "bedroom" ? BedDouble : p.key === "bathroom" ? Bath : Sofa;
              return (
                <button
                  key={p.key}
                  type="button"
                  className={`m-preset-card${preset === p.key ? " active" : ""}`}
                  onClick={() => applyPreset(p.key, roomMode === "existing")}
                >
                  <Icon size={20} />
                  <b>{p.key === "living" ? "客厅" : p.title}</b>
                  <small>{p.installType === 1 ? "侧装推荐" : "顶装推荐"}</small>
                </button>
              );
            })}
          </div>

          <div className="m-seg" style={{ marginBottom: 10 }}>
            <button
              type="button"
              className={`m-seg-btn${installType === 1 ? " active" : ""}`}
              onClick={() => {
                setInstallType(1);
                setInstallHeight(2.2);
                rebuildLayout({ mt: 1 });
              }}
            >
              侧装（装墙上）
            </button>
            <button
              type="button"
              className={`m-seg-btn${installType === 0 ? " active" : ""}`}
              onClick={() => {
                setInstallType(0);
                setInstallHeight(2.6);
                rebuildLayout({ mt: 0 });
              }}
            >
              顶装（装天花板）
            </button>
          </div>

          <div className="m-label">{installType === 1 ? "装在哪面墙" : "雷达正面朝向"}</div>
          <div className="m-grid-4" style={{ marginBottom: 12 }}>
            {(installType === 1 ? SIDE_WALLS : TOP_DIRS).map((d) => (
              <button
                key={d.value}
                type="button"
                className={`m-dir-btn${installDirection === d.value ? " active" : ""}`}
                onClick={() => {
                  setInstallDirection(d.value);
                  rebuildLayout({ dir: d.value });
                }}
              >
                {d.label}
              </button>
            ))}
          </div>

          <div className="m-grid-3">
            <div className="m-stepper">
              <div className="m-stepper-label">房宽(m)</div>
              <div className="m-stepper-box">
                <button type="button" onClick={() => { const v = Math.max(1.5, +(roomWidthM - 0.2).toFixed(1)); setRoomWidthM(v); rebuildLayout({ w: v }); }}>−</button>
                <span>{roomWidthM.toFixed(1)}</span>
                <button type="button" onClick={() => { const v = Math.min(10, +(roomWidthM + 0.2).toFixed(1)); setRoomWidthM(v); rebuildLayout({ w: v }); }}>+</button>
              </div>
            </div>
            <div className="m-stepper">
              <div className="m-stepper-label">房长(m)</div>
              <div className="m-stepper-box">
                <button type="button" onClick={() => { const v = Math.max(1.5, +(roomLongM - 0.2).toFixed(1)); setRoomLongM(v); rebuildLayout({ l: v }); }}>−</button>
                <span>{roomLongM.toFixed(1)}</span>
                <button type="button" onClick={() => { const v = Math.min(10, +(roomLongM + 0.2).toFixed(1)); setRoomLongM(v); rebuildLayout({ l: v }); }}>+</button>
              </div>
            </div>
            <div className="m-stepper">
              <div className="m-stepper-label">装高(m)</div>
              <div className="m-stepper-box">
                <button type="button" onClick={() => { const v = Math.max(1.5, +(installHeight - 0.1).toFixed(1)); setInstallHeight(v); setQlConfig((c) => ({ ...c, installHeight: v })); }}>−</button>
                <span>{installHeight.toFixed(1)}</span>
                <button type="button" onClick={() => { const v = Math.min(4.5, +(installHeight + 0.1).toFixed(1)); setInstallHeight(v); setQlConfig((c) => ({ ...c, installHeight: v })); }}>+</button>
              </div>
            </div>
          </div>
        </div>

        {/* 4. 按需展开微调抽屉 */}
        <div className="m-card" style={{ padding: "8px 14px" }}>
          {hasZones && (
            <button type="button" className="m-acc-row" onClick={() => setCanvasOpen(true)}>
              <div className="m-acc-main">
                <span className="m-acc-icon"><Grid2x2 size={18} /></span>
                <div className="m-acc-text">
                  <b>区域画布微调</b>
                  <small>
                    {zoneErrors.length ? `有错误：${zoneErrors[0].text}` : `已预设 ${zonesOf(qlConfig).length} 个区域 · 校验通过`}
                  </small>
                </div>
              </div>
              <ChevronRight size={18} color="#8A8FA8" />
            </button>
          )}
          <button type="button" className="m-acc-row" onClick={() => setAngleOpen(true)}>
            <div className="m-acc-main">
              <span className="m-acc-icon"><Compass size={18} /></span>
              <div className="m-acc-text">
                <b>实时角度校准</b>
                <small>
                  {!onlineState.online
                    ? "设备上线后可实时校准（±2° 震动提醒）"
                    : angleGrade === "ok"
                      ? "安装角度已达标（±2° 内）"
                      : angleGrade === "bad"
                        ? "角度超限，点击查看微调指引"
                        : "点击查看倾角与气泡水平仪"}
                </small>
              </div>
            </div>
            <ChevronRight size={18} color="#8A8FA8" />
          </button>
          <button type="button" className="m-acc-row" onClick={() => setAdvOpen(true)}>
            <div className="m-acc-main">
              <span className="m-acc-icon"><Bell size={18} /></span>
              <div className="m-acc-text">
                <b>告警、通话与长者入住</b>
                <small>
                  {enabledAlarmCount} 项告警
                  {callCfg.mode === "master" ? " · 呼叫主机" : callCfg.mode === "phone" ? " · 拨手机号" : callCfg.mode === "tts" ? " · 语音留言" : ""}
                  {memberCfg.enabled ? " · 顺便入住" : ""}
                </small>
              </div>
            </div>
            <ChevronRight size={18} color="#8A8FA8" />
          </button>
        </div>
      </div>

      {/* 吸底主按钮 */}
      <div className="m-sticky-cta">
        <button
          type="button"
          className="m-btn m-btn-primary m-btn-lg m-btn-block"
          disabled={submitting || zoneErrors.length > 0}
          onClick={() => void handleExecute()}
        >
          <Zap size={18} /> {submitting ? "正在登记设备…" : onlineState.online ? "一键配置并下发" : "保存到平台（上线后补发）"}
        </button>
      </div>

      {/* 底部抽屉集合 */}
      <ProvisioningSheet
        open={provOpen}
        onClose={() => setProvOpen(false)}
        sn={activeSn}
        online={onlineState.online}
        btName={btInfo.btName}
        btMac={btInfo.btMac}
        skipOffline={skipOffline}
        onToggleSkipOffline={setSkipOffline}
      />

      <BottomSheet open={canvasOpen} title="触屏微调监测区域" onClose={() => setCanvasOpen(false)}>
        <TouchRoomCanvas
          roomWidthM={roomWidthM}
          roomLongM={roomLongM}
          config={qlConfig}
          onChange={setQlConfig}
          onReset={() => rebuildLayout({})}
        />
        <button type="button" className="m-btn m-btn-primary m-btn-block" style={{ marginTop: 12 }} onClick={() => setCanvasOpen(false)}>
          完成微调
        </button>
      </BottomSheet>

      <BottomSheet open={angleOpen} title="实时安装角度校准" onClose={() => setAngleOpen(false)}>
        <MobileAngleCalibrator
          sn={activeSn}
          deviceType={activeType}
          installType={installType}
          online={onlineState.online}
          onGrade={setAngleGrade}
        />
      </BottomSheet>

      <BottomSheet open={advOpen} title="告警、通话与长者入住" onClose={() => setAdvOpen(false)}>
        <AdvancedOptionsContent
          preset={preset}
          activeType={activeType}
          templates={templates}
          alarms={alarms}
          onAlarmsChange={setAlarms}
          callable={callable}
          masters={masters}
          callCfg={callCfg}
          onCallCfgChange={setCallCfg}
          memberCfg={memberCfg}
          onMemberCfgChange={setMemberCfg}
          existingResident={existingResident}
        />
        <button type="button" className="m-btn m-btn-primary m-btn-block" style={{ marginTop: 12 }} onClick={() => setAdvOpen(false)}>
          确定
        </button>
      </BottomSheet>
    </>
  );
}

import { parseRadarQr } from "@radar/setup/qr";
function parseQuickInput(v: string) {
  return parseRadarQr(v);
}

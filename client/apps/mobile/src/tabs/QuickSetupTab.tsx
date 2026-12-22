import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bath,
  BedDouble,
  Bell,
  ChevronDown,
  ChevronRight,
  Compass,
  Grid2x2,
  Keyboard,
  List,
  QrCode,
  Sofa,
  Zap,
} from "lucide-react";
import { deviceLink, isAbortError, platformNow, type RealtimeState, type Session } from "@radar/core/runtime";
import {
  createRadar,
  getDeviceReport,
  getRadars,
  supportsCall,
  type DeviceReport,
  type Radar,
} from "@radar/setup/api/device";
import type { MasterOption } from "@radar/setup/api/master";
import { radarElements, roomSize, type Room } from "@radar/setup/api/room";
import type { BedRow, Building, Floor } from "@radar/setup/api/space";
import {
  fetchMastersCached,
  fetchRadarsCached,
  fetchRadarTypesCached,
  fetchRoomDesignCached,
  fetchSpacesCached,
  invalidateOrgData,
} from "../cache/dataCache";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import type { ParsedRadarQr } from "@radar/setup/qr";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import { installAreaOf } from "@radar/setup/rooms/installArea";
import { modeOf, mountOf, validate, zonesOf, type QlConfig } from "@radar/setup/rooms/qinglan";
import { maxMinutes } from "@radar/setup/scenes/plan";
import { checkRecipeCompatibility } from "@radar/setup/scenes/synthesizer";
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
import { getDeviceScenes, type LayoutRange } from "@radar/setup/api/scene";
import { readExistingCallConfig, reconcileAlarmsFromScenes } from "../setup/readExistingConfig";
import { checkOutRoomResident, replaceRoomResident } from "../setup/residentActions";
import { AdvancedOptionsContent } from "../components/AdvancedOptionsSheet";
import { BottomSheet } from "../components/BottomSheet";
import { MobileAngleCalibrator } from "../components/MobileAngleCalibrator";
import { MockScannerSheet } from "../components/MockScannerSheet";
import { SelectField } from "../components/OptionPickerSheet";
import { ProvisioningSheet } from "../components/ProvisioningSheet";
import { ProStageCanvas } from "../components/ProStageCanvas";
import { RoomPickerSheet } from "../components/RoomPickerSheet";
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
  orgName,
  userInitial,
  rtState,
  autoScan,
  onAutoScanConsumed,
  onOpenProfile,
  onDockVisibleChange,
  externalDevice,
  onClearExternal,
  onRefreshTrigger,
}: {
  s: Session;
  orgName: string;
  userInitial: string;
  rtState: RealtimeState;
  autoScan?: boolean;
  onAutoScanConsumed?: () => void;
  onOpenProfile: () => void;
  onDockVisibleChange?: (visible: boolean) => void;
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
  const [workingType, setWorkingType] = useState<7 | 15>(() =>
    SCENE_PRESETS[loadInstallerPrefs().preset].workingType === 7 ? 7 : 15,
  );
  const [roomWidthM, setRoomWidthM] = useState(3.6);
  const [roomLongM, setRoomLongM] = useState(4.0);
  const [installType, setInstallType] = useState<0 | 1>(() => loadInstallerPrefs().installType);
  const [installDirection, setInstallDirection] = useState<1 | 2 | 3 | 4>(1);
  const [installHeight, setInstallHeight] = useState(2.2);
  const [qlConfig, setQlConfig] = useState<QlConfig>(() =>
    buildPresetConfig({
      preset: "bedroom",
      roomWidthM: 3.6,
      roomLongM: 4.0,
      installType: 1,
      installDirection: 1,
      installHeight: 2.2,
      workingType: 15,
    }),
  );

  // 告警、通话、长者
  const [alarms, setAlarms] = useState<AlarmSelection[]>([]);
  const [removeDisabledAlarms, setRemoveDisabledAlarms] = useState(false);
  const [configSyncStatus, setConfigSyncStatus] = useState<"idle" | "loading" | "synced">("idle");
  const [otherSceneNames, setOtherSceneNames] = useState<string[]>([]);
  const readSeqRef = useRef(0);
  const syncedDeviceIdRef = useRef<string | null>(null);
  const loadedScenesRef = useRef<Awaited<ReturnType<typeof getDeviceScenes>> | null>(null);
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
  const [roomPickerOpen, setRoomPickerOpen] = useState(false);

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
    onDockVisibleChange?.(mode === "home");
    return () => onDockVisibleChange?.(true);
  }, [mode, onDockVisibleChange]);

  const autoScanFiredRef = useRef(false);
  useEffect(() => {
    if (!autoScan) {
      autoScanFiredRef.current = false;
      return;
    }
    if (autoScanFiredRef.current) return;
    autoScanFiredRef.current = true;
    onAutoScanConsumed?.();
    setMode("home");
    void triggerScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScan]);

  useEffect(() => {
    if (live) setOnlineState((cur) => ({ ...cur, online: true }));
  }, [live?.updatedAt]);

  // 加载机构基础数据（走共享缓存与并发去重，切页秒开不重复请求）
  async function loadOrgData(force = false) {
    const [rTypes, rList, sp, mList] = await Promise.all([
      fetchRadarTypesCached(s.orgId, force).catch(() => []),
      fetchRadarsCached(s.orgId, force).catch(() => []),
      fetchSpacesCached(s.orgId, force).catch(() => ({ buildings: [] as Building[], floors: [] as Floor[], rooms: [] as Room[], beds: [] as BedRow[] })),
      fetchMastersCached(s.orgId, force).catch(() => []),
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
      if (roomPickerOpen) return setRoomPickerOpen(false), true;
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
  }, [roomPickerOpen, canvasOpen, angleOpen, advOpen, provOpen, pickDevOpen, manualOpen, mockScanOpen, mode]);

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
    // 已有设备已回显出平台当前告警时，随 preset 切换重新对齐真实场景而不是重置为预设默认
    if (deviceMode === "existing" && activeDevice?.id && syncedDeviceIdRef.current === activeDevice.id) {
      if (loadedScenesRef.current) {
        const reconciled = reconcileAlarmsFromScenes({
          scenes: loadedScenesRef.current,
          preset,
          activeType,
        });
        setAlarms(reconciled.alarms);
        setOtherSceneNames(reconciled.otherSceneNames);
      }
      return;
    }
    const p = SCENE_PRESETS[preset];
    setAlarms(
      p.alarms.map((item) => {
        const compat = checkRecipeCompatibility(item.recipeId, {
          deviceType: activeType,
          workingType: hasZones ? workingType : undefined,
          areaMode: "auto",
        });
        return {
          item,
          enabled: compat.ok ? item.defaultOn : false,
          minutes: item.leaveDelay ?? (item.duration ? Math.min(item.duration, maxMinutes(activeType)) : undefined),
          callMaster: item.defaultCall,
        };
      }),
    );
  }, [preset, activeType, workingType, hasZones, deviceMode, activeDevice?.id]);

  // 进入已有设备页面时，自动回读设备上当前已配置的告警与通话/留言信息
  useEffect(() => {
    if (mode !== "form" || deviceMode !== "existing" || !activeDevice?.id) {
      if (deviceMode !== "existing") {
        setConfigSyncStatus("idle");
        setOtherSceneNames([]);
        syncedDeviceIdRef.current = null;
    loadedScenesRef.current = null;
      }
      return;
    }
    const seq = ++readSeqRef.current;
    const dev = activeDevice;
    const devType = dev.deviceType ?? activeType;
    setConfigSyncStatus("loading");
    setOtherSceneNames([]);

    void (async () => {
      try {
        const canCall = await supportsCall(devType).catch(() => false);
        const [scenes, curCall] = await Promise.all([
          getDeviceScenes(dev.id, { priority: "normal" }).catch(() => null),
          readExistingCallConfig({ device: dev, callable: canCall, masters }).catch(() => null),
        ]);
        if (seq !== readSeqRef.current) return;
        if (scenes) {
          loadedScenesRef.current = scenes;
          const reconciled = reconcileAlarmsFromScenes({ scenes, preset, activeType: devType });
          syncedDeviceIdRef.current = dev.id;
          setAlarms(reconciled.alarms);
          setOtherSceneNames(reconciled.otherSceneNames);
        }
        if (curCall) {
          setCallCfg(curCall);
        }
        setConfigSyncStatus("synced");
      } catch {
        if (seq === readSeqRef.current) setConfigSyncStatus("idle");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, deviceMode, activeDevice?.id, masters.length]);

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
    const wt: 7 | 15 = p.workingType === 7 ? 7 : 15;
    const h = mt === 1 ? (pKey === "living" ? 2.4 : 2.2) : 2.5;
    setPreset(pKey);
    setWorkingType(wt);
    if (!keepSize) {
      setRoomWidthM(w);
      setRoomLongM(l);
    }
    setInstallType(mt);
    setInstallDirection(1);
    setInstallHeight(h);
    setQlConfig(buildPresetConfig({ preset: pKey, roomWidthM: w, roomLongM: l, installType: mt, installDirection: 1, installHeight: h, workingType: wt }));
  }

  function rebuildLayout(next: Partial<{ w: number; l: number; mt: 0 | 1; dir: 1 | 2 | 3 | 4; wt: 7 | 15 }>) {
    const w = next.w ?? roomWidthM;
    const l = next.l ?? roomLongM;
    const mt = next.mt ?? installType;
    const dir = next.dir ?? installDirection;
    const wt = next.wt ?? workingType;
    setQlConfig(buildPresetConfig({ preset, roomWidthM: w, roomLongM: l, installType: mt, installDirection: dir, installHeight, workingType: wt }));
  }

  async function hydrateFromRoom(rId: string, radarSn?: string, room?: Room) {
    try {
      const design = await fetchRoomDesignCached(s.orgId, rId);
      const sz = roomSize(design, room);
      const wM = Math.max(1.5, Math.min(10, Number((sz.width / 100).toFixed(1))));
      const lM = Math.max(1.5, Math.min(10, Number((sz.height / 100).toFixed(1))));
      setRoomWidthM(wM);
      setRoomLongM(lM);
      const el = radarElements(design).find((e) => (radarSn && e.sn?.toLowerCase() === radarSn.toLowerCase()) || !!e.qingLanConfig);
      if (el?.qingLanConfig) {
        const cfg = el.qingLanConfig;
        const p = inferPreset(cfg, installAreaOf(el)?.type);
        const wt: 7 | 15 = cfg.workingType === 7 ? 7 : 15;
        setPreset(p);
        setWorkingType(wt);
        const mt: 0 | 1 = mountOf(cfg) === 0 ? 0 : 1;
        const dir = (cfg.installDirection && cfg.installDirection >= 1 && cfg.installDirection <= 4 ? cfg.installDirection : 1) as 1 | 2 | 3 | 4;
        const h = cfg.installHeight && cfg.installHeight > 0 ? cfg.installHeight : SCENE_PRESETS[p].installHeight;
        setInstallType(mt);
        setInstallDirection(dir);
        setInstallHeight(h);
        if ((cfg.ranges ?? []).length > 0) {
          setQlConfig(enforceFixedSupervision(cfg));
        } else {
          setQlConfig(buildPresetConfig({ preset: p, roomWidthM: wM, roomLongM: lM, installType: mt, installDirection: dir, installHeight: h, workingType: wt }));
        }
      } else {
        setQlConfig(buildPresetConfig({ preset, roomWidthM: wM, roomLongM: lM, installType, installDirection, installHeight, workingType }));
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
    syncedDeviceIdRef.current = null;
    loadedScenesRef.current = null;
    setConfigSyncStatus("idle");
    setOtherSceneNames([]);
    setRemoveDisabledAlarms(false);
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
    syncedDeviceIdRef.current = null;
    loadedScenesRef.current = null;
    setConfigSyncStatus("loading");
    setOtherSceneNames([]);
    setRemoveDisabledAlarms(false);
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
  const selectedRoom = useMemo(() => (roomId ? rooms.find((r) => r.id === roomId) : undefined), [rooms, roomId]);
  const existingBed = useMemo(
    () => (roomMode === "existing" && roomId ? beds.find((b) => b.roomId === roomId && b.realName) : undefined),
    [beds, roomMode, roomId],
  );
  const existingResident = useMemo(
    () => existingBed?.realName || (deviceMode === "existing" ? activeDevice?.realName || undefined : undefined),
    [existingBed, deviceMode, activeDevice?.realName],
  );

  async function handleCheckOutResident(opts: { reason: number; description?: string }) {
    if (!existingBed) throw new Error("未找到已入住的床位记录，请刷新后重试");
    const res = await checkOutRoomResident({
      bed: existingBed,
      radars: existingRadars,
      currentDevice: activeDevice,
      reason: opts.reason,
      description: opts.description,
    });
    setBeds((prev) => prev.map((b) => (b.id === existingBed.id ? { ...b, bedStatus: 1, realName: undefined } : b)));
    setActiveDevice((prev) => (prev ? { ...prev, realName: undefined, memberId: undefined } : prev));
    invalidateOrgData(s.orgId, existingBed.roomId);
    onRefreshTrigger?.();
    toast(`已办理「${res.realName}」退住并解绑本房雷达`, "ok");
  }

  async function handleReplaceResident(opts: {
    reason: number;
    description?: string;
    newName: string;
    newPhone: string;
  }) {
    if (!existingBed) throw new Error("未找到已入住的床位记录，请刷新后重试");
    const res = await replaceRoomResident({
      bed: existingBed,
      radars: existingRadars,
      currentDevice: activeDevice,
      reason: opts.reason,
      description: opts.description,
      newName: opts.newName,
      newPhone: opts.newPhone,
    });
    setBeds((prev) => prev.map((b) => (b.id === existingBed.id ? { ...b, bedStatus: 2, realName: res.newName } : b)));
    setActiveDevice((prev) => (prev ? { ...prev, realName: res.newName, memberId: res.newMemberId } : prev));
    invalidateOrgData(s.orgId, existingBed.roomId);
    onRefreshTrigger?.();
    toast(`已将「${res.oldName}」更换为「${res.newName}」`, "ok");
  }
  const zoneErrors = useMemo(() => (hasZones ? validate(qlConfig).filter((i) => i.level === "error") : []), [hasZones, qlConfig]);

  async function handleExecute() {
    if (!activeSn) return toast("请输入或扫描雷达 SN", "warn");
    if (roomMode === "new") {
      if (!buildingId && !newBuildingName.trim()) return toast("请输入新楼栋名称", "warn");
      if (!floorId && !newFloorName.trim()) return toast("请输入新楼层名称", "warn");
      if (!newRoomName.trim()) return toast("请输入房间名称（如 302）", "warn");
    }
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
        const list = await fetchRadarsCached(s.orgId, true).catch(() => []);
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
      createBedIfMissing: workingType === 15 || memberCfg.enabled,
      preset,
      installArea: SCENE_PRESETS[preset].installArea,
      qlConfig: hasZones ? qlConfig : undefined,
      alarms,
      removeDisabledAlarms: deviceMode === "existing" ? removeDisabledAlarms : false,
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
      invalidateOrgData(s.orgId, res.roomId);
      onRefreshTrigger?.();
      void loadOrgData(true);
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
    setActiveDevice(undefined);
    syncedDeviceIdRef.current = null;
    loadedScenesRef.current = null;
    setConfigSyncStatus("idle");
    setOtherSceneNames([]);
    setRemoveDisabledAlarms(false);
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
  const wizardZones = useMemo<LayoutRange[] | undefined>(
    () => (hasZones ? zonesOf(qlConfig).map((z) => ({ index: z.index, type: z.type, text: z.text, spaceType: z.spaceType })) : undefined),
    [hasZones, qlConfig],
  );
  const effectiveWorkingType = hasZones ? modeOf(qlConfig) : undefined;
  const enabledAlarmCount = alarms.filter(
    (a) =>
      a.enabled &&
      checkRecipeCompatibility(a.item.recipeId, {
        deviceType: activeType,
        workingType: effectiveWorkingType,
        zones: wizardZones,
        areaMode: "auto",
      }).ok,
  ).length;
  const incompatEnabledCount = alarms.filter(
    (a) =>
      a.enabled &&
      !checkRecipeCompatibility(a.item.recipeId, {
        deviceType: activeType,
        workingType: effectiveWorkingType,
        zones: wizardZones,
        areaMode: "auto",
      }).ok,
  ).length;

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

  // ==================== 运维快配首页（暗色取景器入口） ====================
  if (mode === "home") {
    const rtOk = rtState === "connected";
    const rtWarn = rtState === "connecting" || rtState === "reconnecting";
    const quickRecent = existingRadars.slice(0, 4);
    return (
      <div className="m-scroll m-pro-home">
        <div className="m-pro-bar">
          <div>
            <b>雷达快配</b>
            <span className="m-pro-bar-sub">
              <i className={`m-rt-dot${rtOk ? " ok" : rtWarn ? " warn" : ""}`} />
              {orgName} · {rtOk ? "实时已连" : rtWarn ? "连接中" : "未连接"}
            </span>
          </div>
          <button type="button" className="m-avatar-btn" onClick={onOpenProfile} aria-label="工作台设置">
            {userInitial}
          </button>
        </div>

        <div className="m-pro-scan-stage">
          <div className="m-pro-reticle">
            <QrCode size={42} strokeWidth={1.6} />
          </div>
          <h2>扫码配置雷达</h2>
          <p>支持 AIO 与 Ultra 雷达，自动识别型号</p>
          <button type="button" className="m-pro-scan-cta" onClick={() => void triggerScan()}>
            <QrCode size={20} /> 扫一扫添加雷达
          </button>
          <div className="m-pro-scan-links">
            <button type="button" onClick={() => setPickDevOpen(true)}>
              <List size={14} /> 已有雷达 ({existingRadars.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setManualSn("");
                setManualOpen(true);
              }}
            >
              <Keyboard size={14} /> 手动输 SN
            </button>
          </div>
        </div>

        <div className="m-memory-strip">
          <span className="small muted">默认记忆：</span>
          <span className="m-chip primary">{SCENE_PRESETS[prefs.preset].title}</span>
          <span className="m-chip">{prefs.installType === 1 ? "侧装" : "顶装"}</span>
          {rememberedBuilding && <span className="m-chip">{rememberedBuilding}{rememberedFloor ? ` / ${rememberedFloor}` : ""}</span>}
          {rememberedMaster && <span className="m-chip ok">主机 {rememberedMaster}</span>}
        </div>

        {quickRecent.length > 0 && (
          <div style={{ marginTop: 6 }}>
            <div className="m-pro-sec-label">最近设备</div>
            <div className="m-pro-quick-grid">
              {quickRecent.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="m-pro-quick-tile"
                  onClick={() => openExistingDevice(d)}
                >
                  <div className="m-row" style={{ justifyContent: "space-between", width: "100%" }}>
                    <span className={`m-status-dot${d.isOnline ? " online" : ""}`} />
                    <span className="mono small muted">…{d.sn.slice(-4)}</span>
                  </div>
                  <b>{d.roomName || d.deviceName || "未命名"}</b>
                  <small>{d.isOnline ? "在线" : "离线"}</small>
                </button>
              ))}
            </div>
          </div>
        )}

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

  // ==================== 实景分屏舞台：上常驻暗色画布 + 下精简托盘 ====================
  return (
    <div className="m-split-wrap">
      <ProStageCanvas
        sn={activeSn}
        deviceType={activeType}
        deviceId={activeDevice?.id}
        roomId={roomId ?? activeDevice?.roomId}
        online={onlineState.online}
        skipOffline={skipOffline}
        roomWidthM={roomWidthM}
        roomLongM={roomLongM}
        installType={installType}
        installHeight={installHeight}
        qlConfig={qlConfig}
        hasZones={hasZones}
        onBack={() => setMode("home")}
        onOpenProvisioning={() => setProvOpen(true)}
        onOpenFullCanvas={() => setCanvasOpen(true)}
        onAngleGrade={setAngleGrade}
      />

      <div className="m-tray">
        <div className="m-tray-scroll">
          {/* 1. 目标房间 */}
          <div className="m-tray-sec">
            <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <span className="m-tray-title">目标房间</span>
              <div className="m-seg" style={{ width: 148 }}>
                <button
                  type="button"
                  className={`m-seg-btn${roomMode === "new" ? " active" : ""}`}
                  style={{ height: 26, fontSize: 12 }}
                  onClick={() => setRoomMode("new")}
                >
                  一键新房
                </button>
                <button
                  type="button"
                  className={`m-seg-btn${roomMode === "existing" ? " active" : ""}`}
                  style={{ height: 26, fontSize: 12 }}
                  disabled={!rooms.length}
                  onClick={() => setRoomMode("existing")}
                >
                  已有房
                </button>
              </div>
            </div>

            {roomMode === "new" ? (
              <>
                <div className="m-grid-2" style={{ marginBottom: 8 }}>
                  <div>
                    <div className="m-label">楼栋</div>
                    {buildings.length ? (
                      <SelectField
                        title="选择或新建楼栋"
                        compact
                        value={buildingId ?? ""}
                        placeholder={newBuildingName.trim() ? `新建：${newBuildingName.trim()}` : "新建楼栋"}
                        options={buildings.map((b) => ({ value: b.id, label: b.buildingName }))}
                        allowCreate={{
                          label: "新楼栋名称",
                          placeholder: "搜索已有楼栋，或输入新楼栋名",
                          onCreate: (name) => {
                            setBuildingId(undefined);
                            setFloorId(undefined);
                            setNewBuildingName(name);
                          },
                        }}
                        onChange={(v) => {
                          const bid = v || undefined;
                          setBuildingId(bid);
                          setFloorId(floors.find((f) => f.buildingId === bid)?.id);
                        }}
                      />
                    ) : (
                      <input
                        className="m-input"
                        style={{ height: 38, fontSize: 13 }}
                        value={newBuildingName}
                        onChange={(e) => setNewBuildingName(e.target.value)}
                        placeholder="如 1号楼"
                      />
                    )}
                  </div>
                  <div>
                    <div className="m-label">楼层</div>
                    {buildingId && visibleFloors.length ? (
                      <SelectField
                        title="选择或新建楼层"
                        compact
                        value={floorId ?? ""}
                        placeholder={newFloorName.trim() ? `新建：${newFloorName.trim()}` : "新建楼层"}
                        options={visibleFloors.map((f) => ({ value: f.id, label: f.floorName }))}
                        allowCreate={{
                          label: "新楼层名称",
                          placeholder: "搜索已有楼层，或输入新楼层名",
                          onCreate: (name) => {
                            setFloorId(undefined);
                            setNewFloorName(name);
                          },
                        }}
                        onChange={(v) => setFloorId(v || undefined)}
                      />
                    ) : (
                      <input
                        className="m-input"
                        style={{ height: 38, fontSize: 13 }}
                        value={newFloorName}
                        onChange={(e) => setNewFloorName(e.target.value)}
                        placeholder="如 1楼"
                      />
                    )}
                  </div>
                </div>

                {buildings.length > 0 && !buildingId && (
                  <div className="m-field" style={{ marginBottom: 8 }}>
                    <div className="m-label">新楼栋名称 *</div>
                    <input
                      className="m-input"
                      style={{ height: 38, fontSize: 13 }}
                      value={newBuildingName}
                      onChange={(e) => setNewBuildingName(e.target.value)}
                      placeholder="输入新楼栋名称，如 2号楼 / 东配楼"
                    />
                  </div>
                )}

                {buildingId && visibleFloors.length > 0 && !floorId && (
                  <div className="m-field" style={{ marginBottom: 8 }}>
                    <div className="m-label">新楼层名称 *</div>
                    <input
                      className="m-input"
                      style={{ height: 38, fontSize: 13 }}
                      value={newFloorName}
                      onChange={(e) => setNewFloorName(e.target.value)}
                      placeholder="输入新楼层名称，如 3楼 / B1"
                    />
                  </div>
                )}

                <input
                  className="m-input"
                  style={{ height: 40, fontSize: 14 }}
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  placeholder="新房间号 / 名称 *，如 302 或 张大爷卧室"
                />
              </>
            ) : (
              <button
                type="button"
                className="m-select-btn"
                style={{ height: "auto", minHeight: 44, padding: "8px 10px 8px 12px" }}
                onClick={() => setRoomPickerOpen(true)}
              >
                <div className="m-picker-row-main">
                  {selectedRoom ? (
                    <>
                      <div className="m-picker-row-title" style={{ fontWeight: 600 }}>{selectedRoom.roomName}</div>
                      {(selectedRoom.buildingName || selectedRoom.floorName) && (
                        <div className="m-picker-row-sub">
                          {[selectedRoom.buildingName, selectedRoom.floorName].filter(Boolean).join(" · ")}
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="m-select-btn-placeholder">点击搜索或选择房间（共 {rooms.length} 间）</span>
                  )}
                </div>
                <ChevronDown size={17} color="#64748B" style={{ flexShrink: 0 }} />
              </button>
            )}
          </div>

          {/* 2. 联动控制托盘：工作模式 & 安装方式 + 场景预设 */}
          <div className="m-tray-sec">
            <div className="m-grid-2" style={{ marginBottom: 8 }}>
              <button
                type="button"
                className="m-tray-tile"
                onClick={() => {
                  const next = workingType === 15 ? 7 : 15;
                  setWorkingType(next);
                  rebuildLayout({ wt: next });
                }}
              >
                <small>工作模式（点切换）</small>
                <b>{workingType === 15 ? "床位监护 (15)" : "跌倒检测 (7)"}</b>
              </button>
              <button
                type="button"
                className="m-tray-tile"
                onClick={() => {
                  const next = installType === 1 ? 0 : 1;
                  setInstallType(next);
                  setInstallHeight(next === 1 ? 2.2 : 2.6);
                  rebuildLayout({ mt: next });
                }}
              >
                <small>安装方式（点切换）</small>
                <b>{installType === 1 ? "侧装 · 挂墙上" : "顶装 · 吸顶"}</b>
              </button>
            </div>

            <div className="m-grid-3" style={{ marginBottom: 10 }}>
              {SCENE_PRESET_LIST.map((p) => {
                const Icon = p.key === "bedroom" ? BedDouble : p.key === "bathroom" ? Bath : Sofa;
                return (
                  <button
                    key={p.key}
                    type="button"
                    className={`m-preset-card${preset === p.key ? " active" : ""}`}
                    style={{ padding: "8px 4px" }}
                    onClick={() => applyPreset(p.key, roomMode === "existing")}
                  >
                    <Icon size={17} />
                    <b>{p.key === "living" ? "客厅" : p.title}</b>
                  </button>
                );
              })}
            </div>

            <div className="m-label">{installType === 1 ? "装在哪面墙" : "雷达正面朝向"}</div>
            <div className="m-grid-4" style={{ marginBottom: 10 }}>
              {(installType === 1 ? SIDE_WALLS : TOP_DIRS).map((d) => (
                <button
                  key={d.value}
                  type="button"
                  className={`m-dir-btn${installDirection === d.value ? " active" : ""}`}
                  style={{ height: 34 }}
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

          {/* 3. 设备型号与名称 */}
          <div className="m-tray-sec">
            <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
              <span className="m-tray-title">设备信息</span>
              {typeInferred && <span className="m-chip ok">已自动识别型号</span>}
            </div>
            <div className="m-grid-2">
              <SelectField
                title="选择雷达型号"
                compact
                value={String(activeType)}
                disabled={deviceMode === "existing" && !!activeDevice}
                options={(radarTypes.length
                  ? radarTypes
                  : [
                      { value: 6, label: "AIO Care Terminal (6)" },
                      { value: 13, label: "FallSense Terminal (13)" },
                      { value: 15, label: "FallSense Calling Terminal (15)" },
                    ]
                ).map((t) => ({ value: String(t.value), label: t.label }))}
                onChange={(v) => {
                  setDeviceType(Number(v));
                  setTypeInferred(false);
                }}
              />
              <input
                className="m-input"
                style={{ height: 38, fontSize: 13 }}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="设备名（留空按房号）"
              />
            </div>
          </div>

          {/* 4. 进阶工具入口 */}
          <div className="m-tray-sec" style={{ borderBottom: "none", paddingBottom: 14 }}>
            <div className="m-tray-links">
              {hasZones && (
                <button type="button" className="m-acc-row" onClick={() => setCanvasOpen(true)}>
                  <div className="m-acc-main">
                    <span className="m-acc-icon"><Grid2x2 size={16} /></span>
                    <div className="m-acc-text">
                      <b>全屏区域画布</b>
                      <small>{zoneErrors.length ? `有错误：${zoneErrors[0].text}` : `${zonesOf(qlConfig).length} 个区域 · 通过`}</small>
                    </div>
                  </div>
                  <ChevronRight size={17} color="#64748B" />
                </button>
              )}
              <button type="button" className="m-acc-row" onClick={() => setAngleOpen(true)}>
                <div className="m-acc-main">
                  <span className="m-acc-icon"><Compass size={16} /></span>
                  <div className="m-acc-text">
                    <b>详细角度校准面板</b>
                    <small>
                      {angleGrade === "ok" ? "已达标（±2° 内）" : angleGrade === "bad" ? "角度超限，点击查看指引" : "三轴数值与 70s 实时监听"}
                    </small>
                  </div>
                </div>
                <ChevronRight size={17} color="#64748B" />
              </button>
              <button type="button" className="m-acc-row" onClick={() => setAdvOpen(true)}>
                <div className="m-acc-main">
                  <span className="m-acc-icon"><Bell size={16} /></span>
                  <div className="m-acc-text">
                    <b>告警、通话与长者入住</b>
                    <small>
                      {configSyncStatus === "loading" ? "正在读取设备配置…" : `${enabledAlarmCount} 项告警`}
                      {incompatEnabledCount > 0 ? ` · ${incompatEnabledCount}项不兼容` : ""}
                      {otherSceneNames.length > 0 ? `+${otherSceneNames.length}自定义` : ""}
                      {callCfg.mode === "master"
                        ? ` · 呼叫${callCfg.master?.deviceName ? `「${callCfg.master.deviceName}」` : "主机"}`
                        : callCfg.mode === "phone" && callCfg.phone
                          ? ` · 拨 …${callCfg.phone.slice(-4)}`
                          : callCfg.mode === "tts" && callCfg.phone
                            ? ` · 留言 …${callCfg.phone.slice(-4)}`
                            : ""}
                      {memberCfg.enabled && memberCfg.realName.trim()
                        ? ` · 入住 ${memberCfg.realName.trim()}`
                        : existingResident
                          ? ` · 已住 ${existingResident}`
                          : ""}
                    </small>
                  </div>
                </div>
                <ChevronRight size={17} color="#64748B" />
              </button>
            </div>
          </div>
        </div>

        {/* 固定下发条 */}
        <div className="m-tray-cta">
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-lg m-btn-block"
            disabled={submitting || zoneErrors.length > 0}
            onClick={() => void handleExecute()}
          >
            <Zap size={17} /> {submitting ? "正在登记设备…" : onlineState.online ? "一键配置并下发到雷达" : "保存到平台（上线后补发）"}
          </button>
        </div>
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

      <RoomPickerSheet
        open={roomPickerOpen}
        onClose={() => setRoomPickerOpen(false)}
        buildings={buildings}
        floors={floors}
        rooms={rooms}
        selectedRoomId={roomId}
        initialBuildingId={buildingId}
        onSelect={(r) => {
          setRoomId(r.id);
          if (r.buildingId) setBuildingId(r.buildingId);
          if (r.floorId) setFloorId(r.floorId);
          void hydrateFromRoom(r.id, activeSn, r);
        }}
        onSwitchToNew={(suggested) => {
          setRoomMode("new");
          if (suggested) setNewRoomName(suggested);
        }}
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
          deviceId={activeDevice?.id}
          roomId={roomId ?? activeDevice?.roomId}
          installType={installType}
          online={onlineState.online}
          onGrade={setAngleGrade}
        />
      </BottomSheet>

      <BottomSheet open={advOpen} title="告警、通话与长者入住" onClose={() => setAdvOpen(false)}>
        <AdvancedOptionsContent
          preset={preset}
          activeType={activeType}
          workingType={effectiveWorkingType}
          zones={wizardZones}
          alarms={alarms}
          onAlarmsChange={setAlarms}
          removeDisabledAlarms={deviceMode === "existing" ? removeDisabledAlarms : undefined}
          onRemoveDisabledAlarmsChange={deviceMode === "existing" ? setRemoveDisabledAlarms : undefined}
          configSyncStatus={deviceMode === "existing" ? configSyncStatus : "idle"}
          otherSceneNames={deviceMode === "existing" ? otherSceneNames : undefined}
          callable={callable}
          masters={masters}
          callCfg={callCfg}
          onCallCfgChange={setCallCfg}
          memberCfg={memberCfg}
          onMemberCfgChange={setMemberCfg}
          existingResident={existingResident}
          existingBedName={existingBed?.bedName}
          onCheckOutResident={existingBed ? handleCheckOutResident : undefined}
          onReplaceResident={existingBed ? handleReplaceResident : undefined}
        />
        <button type="button" className="m-btn m-btn-primary m-btn-block" style={{ marginTop: 12 }} onClick={() => setAdvOpen(false)}>
          确定
        </button>
      </BottomSheet>
    </div>
  );
}

import { parseRadarQr } from "@radar/setup/qr";
function parseQuickInput(v: string) {
  return parseRadarQr(v);
}

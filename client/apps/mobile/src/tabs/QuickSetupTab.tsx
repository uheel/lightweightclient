import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Bath,
  BedDouble,
  Bell,
  Bluetooth,
  ChevronDown,
  ChevronRight,
  Compass,
  Grid2x2,
  Keyboard,
  List,
  Loader2,
  QrCode,
  RefreshCw,
  Signal,
  Sofa,
  Wifi,
  Zap,
} from "lucide-react";
import { deviceLink, isAbortError, platformNow, type RealtimeState, type Session } from "@radar/core/runtime";
import {
  createRadar,
  findRadarBySn,
  getDeviceReport,
  getRadars,
  getStoredProperties,
  isSlim,
  isUltraTtsType,
  supportsCall,
  supportsTts,
  type DeviceReport,
  type Radar,
  type StoredProperty,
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
import { classifyRadarSn, networkTypeLabel, parseRadarQr, type ParsedRadarQr } from "@radar/setup/qr";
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
import { DEFAULT_ALARM_SENSITIVITY, supportsAlarmSensitivity } from "@radar/setup/setup/sensitivity";
import { hapticSuccess, isNativeMobile, nativeScanBarcode } from "../native/bridge";
import { BACK_PRIORITY } from "../native/predictiveBack";
import { cacheDeviceBtInfo, getCachedBtInfo, loadInstallerPrefs, saveInstallerPrefs } from "../storage/installerPrefs";
import { getDeviceScenes, type LayoutRange } from "@radar/setup/api/scene";
import { readExistingCallConfig, reconcileAlarmsFromScenes } from "../setup/readExistingConfig";
import { checkOutRoomResident, replaceRoomResident } from "../setup/residentActions";
import { AddDeviceSheet } from "../components/AddDeviceSheet";
import { AdvancedOptionsContent } from "../components/AdvancedOptionsSheet";
import { BottomSheet } from "../components/BottomSheet";
import { MobileAngleCalibrator } from "../components/MobileAngleCalibrator";
import { MockScannerSheet } from "../components/MockScannerSheet";
import { OpsWorkOrderRmaSheet } from "../components/OpsWorkOrderRmaSheet";
import { SelectField } from "../components/OptionPickerSheet";
import {
  PredictiveBackSurface,
  type PredictiveBackSurfaceHandle,
} from "../components/PredictiveBackSurface";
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
  active = true,
  orgName,
  canSwitchOrg = false,
  onOpenOrgPicker,
  userInitial,
  rtState,
  autoScan,
  onAutoScanConsumed,
  onOpenProfile,
  onDockVisibleChange,
  externalDevice,
  externalOrigin = false,
  externalUnderlayRef,
  externalScrimRef,
  onClearExternal,
  onReturnToOrigin,
  onClearOrigin,
  onRefreshTrigger,
}: {
  s: Session;
  active?: boolean;
  orgName: string;
  canSwitchOrg?: boolean;
  onOpenOrgPicker?: () => void;
  userInitial: string;
  rtState: RealtimeState;
  autoScan?: boolean;
  onAutoScanConsumed?: () => void;
  onOpenProfile: () => void;
  onDockVisibleChange?: (visible: boolean) => void;
  externalDevice?: Radar | null;
  externalOrigin?: boolean;
  externalUnderlayRef?: RefObject<HTMLElement | null>;
  externalScrimRef?: RefObject<HTMLDivElement | null>;
  onClearExternal?: () => void;
  onReturnToOrigin?: () => void;
  onClearOrigin?: () => void;
  onRefreshTrigger?: () => void;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("home");
  const homeUnderlayRef = useRef<HTMLDivElement>(null);
  const underlayScrimRef = useRef<HTMLDivElement>(null);
  const formSurfaceRef = useRef<PredictiveBackSurfaceHandle>(null);
  const execSurfaceRef = useRef<PredictiveBackSurfaceHandle>(null);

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
  const loadedPropsRef = useRef<Record<string, StoredProperty> | null>(null);
  const [callable, setCallable] = useState(false);
  const [ttsSupported, setTtsSupported] = useState<boolean>(() => isUltraTtsType(loadInstallerPrefs().deviceType));
  const [hadExistingTts, setHadExistingTts] = useState(false);
  const [callCfg, setCallCfg] = useState<CallSetupConfig>({ mode: "none" });
  const [memberCfg, setMemberCfg] = useState<MemberSetupConfig>({ enabled: false, realName: "", phoneNumber: "" });
  const [angleGrade, setAngleGrade] = useState<"ok" | "warn" | "bad" | "none">("none");

  // 弹层状态
  const [mockScanOpen, setMockScanOpen] = useState(false);
  const [pendingAddQr, setPendingAddQr] = useState<ParsedRadarQr | null>(null);
  const [lookingUpSn, setLookingUpSn] = useState(false);
  const [isFreshlyAdded, setIsFreshlyAdded] = useState(false);
  const [provJustAdded, setProvJustAdded] = useState(false);
  const lookupSeqRef = useRef(0);
  const [pickDevOpen, setPickDevOpen] = useState(false);
  const [devKeyword, setDevKeyword] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualSn, setManualSn] = useState("");
  const [provOpen, setProvOpen] = useState(false);
  const [standaloneProvOpen, setStandaloneProvOpen] = useState(false);
  const [quickRmaOpen, setQuickRmaOpen] = useState(false);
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
  const activeSnInfo = useMemo(() => classifyRadarSn(activeSn), [activeSn]);
  const activeNetworkType = activeSnInfo.networkType;
  const hasZones = ZONE_TYPES.has(activeType);

  const liveMap = useLiveMap(mode === "form" && activeSn ? [activeSn] : []);
  const live = activeSn ? liveMap[activeSn] : undefined;

  const fromExternal = !!externalOrigin;
  const activeUnderlayRef = fromExternal ? externalUnderlayRef : homeUnderlayRef;
  const activeScrimRef = fromExternal ? externalScrimRef : underlayScrimRef;
  const hasActiveUnderlay = !fromExternal || !!externalUnderlayRef;

  function handleExitSubmode() {
    setMode("home");
    if (fromExternal && onReturnToOrigin) {
      onReturnToOrigin();
    }
  }

  // 处理来自「设备」Tab 的跳转重配：置于底栏显隐 effect 之前并同步执行，避免闪现快配首页
  useLayoutEffect(() => {
    if (!externalDevice) return;
    openExistingDevice(externalDevice);
    onClearExternal?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalDevice?.id]);

  useLayoutEffect(() => {
    if (!active) return;
    onDockVisibleChange?.(mode === "home");
    return () => onDockVisibleChange?.(true);
  }, [active, mode, onDockVisibleChange]);

  const autoScanFiredRef = useRef(false);
  useEffect(() => {
    if (!autoScan) {
      autoScanFiredRef.current = false;
      return;
    }
    if (autoScanFiredRef.current) return;
    autoScanFiredRef.current = true;
    onAutoScanConsumed?.();
    onClearOrigin?.();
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

  // 型号变化时检查通话 / TTS 能力并重置不兼容选项
  useEffect(() => {
    let alive = true;
    Promise.all([
      supportsCall(activeType).catch(() => false),
      supportsTts(activeType).catch(() => isUltraTtsType(activeType)),
    ]).then(([canCall, canTts]) => {
      if (!alive) return;
      setCallable(canCall);
      setTtsSupported(canTts);
      setCallCfg((cur) => {
        if (!canCall && (cur.mode === "master" || cur.mode === "phone")) return { mode: "none" };
        if (cur.mode === "tts" && (!canTts || (canCall && !isSlim(activeType)))) return { mode: "none" };
        return cur;
      });
    });
    return () => {
      alive = false;
    };
  }, [activeType]);

  useEffect(() => {
    // 已有设备已回显出平台当前告警时，随 preset 切换重新对齐真实场景而不是重置为预设默认
    if (deviceMode === "existing" && !isFreshlyAdded && activeDevice?.id && syncedDeviceIdRef.current === activeDevice.id) {
      if (loadedScenesRef.current) {
        const reconciled = reconcileAlarmsFromScenes({
          scenes: loadedScenesRef.current,
          preset,
          activeType,
          storedProps: loadedPropsRef.current ?? undefined,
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
          sensitivity: supportsAlarmSensitivity(activeType, item.recipeId)
            ? (item.defaultSensitivity ?? DEFAULT_ALARM_SENSITIVITY)
            : undefined,
        };
      }),
    );
  }, [preset, activeType, workingType, hasZones, deviceMode, isFreshlyAdded, activeDevice?.id]);

  // 进入已有设备页面时，自动回读设备上当前已配置的告警与通话/留言信息（刚新增入库的设备跳过，保留预设默认告警与记忆主机）
  useEffect(() => {
    if (mode !== "form" || deviceMode !== "existing" || isFreshlyAdded || !activeDevice?.id) {
      if (deviceMode !== "existing" || isFreshlyAdded) {
        setConfigSyncStatus("idle");
        setOtherSceneNames([]);
        syncedDeviceIdRef.current = null;
        loadedScenesRef.current = null;
        loadedPropsRef.current = null;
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
        const [canCall, canTts] = await Promise.all([
          supportsCall(devType).catch(() => false),
          supportsTts(devType).catch(() => isUltraTtsType(devType)),
        ]);
        const [scenes, curCall, storedProps] = await Promise.all([
          getDeviceScenes(dev.id, { priority: "normal" }).catch(() => null),
          readExistingCallConfig({ device: dev, callable: canCall, ttsSupported: canTts, masters }).catch(() => null),
          getStoredProperties(dev.sn, { priority: "normal" }).catch(() => null),
        ]);
        if (seq !== readSeqRef.current) return;
        loadedPropsRef.current = storedProps;
        if (scenes) {
          loadedScenesRef.current = scenes;
          const reconciled = reconcileAlarmsFromScenes({
            scenes,
            preset,
            activeType: devType,
            storedProps: storedProps ?? undefined,
          });
          syncedDeviceIdRef.current = dev.id;
          setAlarms(reconciled.alarms);
          setOtherSceneNames(reconciled.otherSceneNames);
        }
        if (curCall) {
          setCallCfg(curCall);
          setHadExistingTts(curCall.mode === "tts");
        }
        setConfigSyncStatus("synced");
      } catch {
        if (seq === readSeqRef.current) setConfigSyncStatus("idle");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, deviceMode, isFreshlyAdded, activeDevice?.id, masters.length]);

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

  async function applyScannedQr(parsed: ParsedRadarQr) {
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

    // 1. 先查本地已缓存列表，命中直接进入雷达配置页
    const exist = existingRadars.find((d) => d.sn.toLowerCase() === parsed.sn.toLowerCase());
    if (exist) {
      onClearOrigin?.();
      openExistingDevice(exist, { freshlyAdded: false });
      toast(`已识别到机构已有雷达「${exist.deviceName || exist.sn}」，直接进入配置`, "ok");
      return;
    }

    // 2. 本地未命中时向平台实时精确查重，避免刚登录缓存未就绪或他人刚添加导致误判
    const seq = ++lookupSeqRef.current;
    setLookingUpSn(true);
    try {
      const remoteHit = await findRadarBySn(parsed.sn, { priority: "high", timeoutMs: 8000 }).catch(() => undefined);
      if (seq !== lookupSeqRef.current) return;
      if (remoteHit) {
        if (remoteHit.isDisabled) {
          toast(`设备 ${parsed.sn} 已在当前机构但处于停用状态，请在平台启用后再操作`, "warn");
          return;
        }
        setExistingRadars((prev) =>
          prev.some((x) => x.sn.toLowerCase() === remoteHit.sn.toLowerCase()) ? prev : [remoteHit, ...prev],
        );
        invalidateOrgData(s.orgId);
        onClearOrigin?.();
        openExistingDevice(remoteHit, { freshlyAdded: false });
        toast(`已识别到机构已有雷达「${remoteHit.deviceName || remoteHit.sn}」，直接进入配置`, "ok");
        return;
      }
      // 3. 当前机构不存在 → 弹出轻量「添加新设备」确认抽屉，先完成建档入库
      setPendingAddQr(parsed);
    } finally {
      if (seq === lookupSeqRef.current) setLookingUpSn(false);
    }
  }

  function handleDeviceAdded(created: Radar, parsed: ParsedRadarQr) {
    setPendingAddQr(null);
    hapticSuccess(true);
    if (created.deviceType) {
      saveInstallerPrefs({ deviceType: created.deviceType });
      setPrefsVersion((v) => v + 1);
    }
    setExistingRadars((prev) =>
      prev.some((x) => x.sn.toLowerCase() === created.sn.toLowerCase()) ? prev : [created, ...prev],
    );
    invalidateOrgData(s.orgId);
    onRefreshTrigger?.();
    void loadOrgData(true);

    openExistingDevice(created, {
      freshlyAdded: true,
      btOverride: parsed.btName || parsed.btMac ? { btName: parsed.btName, btMac: parsed.btMac } : undefined,
    });

    if (parsed.networkType === "wifi") {
      setProvJustAdded(true);
      setProvOpen(true);
      toast(`设备「${created.deviceName || created.sn}」已添加（Wi-Fi 版），请先完成蓝牙配网`, "ok");
    } else if (parsed.networkType === "4g") {
      setProvJustAdded(false);
      toast(`设备「${created.deviceName || created.sn}」已添加（4G 版），通电后将自动上线`, "ok");
    } else {
      setProvJustAdded(false);
      toast(`设备「${created.deviceName || created.sn}」已添加，已进入雷达配置`, "ok");
    }
  }

  function openExistingDevice(
    d: Radar,
    opts?: { freshlyAdded?: boolean; btOverride?: { btName?: string; btMac?: string } },
  ) {
    const freshlyAdded = !!opts?.freshlyAdded;
    syncedDeviceIdRef.current = null;
    loadedScenesRef.current = null;
    loadedPropsRef.current = null;
    setIsFreshlyAdded(freshlyAdded);
    setConfigSyncStatus(freshlyAdded ? "idle" : "loading");
    setOtherSceneNames([]);
    setRemoveDisabledAlarms(false);
    setHadExistingTts(false);
    setDeviceMode("existing");
    setActiveDevice(d);
    setSn(d.sn);
    setDeviceName(d.deviceName || d.sn);
    setDeviceType(d.deviceType ?? 6);
    setTypeInferred(false);
    const cachedBt = getCachedBtInfo(d.sn);
    setBtInfo({
      btName: opts?.btOverride?.btName ?? cachedBt?.btName,
      btMac: opts?.btOverride?.btMac ?? cachedBt?.btMac,
    });
    setOnlineState({ online: !!d.isOnline, rssi: d.rssi, fw: d.firmwareVersion });
    setSkipOffline(false);
    setResult(undefined);
    setFatalError(undefined);
    setTasks([]);
    setAngleGrade("none");
    setMemberCfg({ enabled: false, realName: "", phoneNumber: "" });
    if (freshlyAdded) {
      const prefs = loadInstallerPrefs();
      if (prefs.callMode === "master" && prefs.callMasterId) {
        const m = masters.find((x) => x.id === prefs.callMasterId);
        setCallCfg(m ? { mode: "master", master: m } : { mode: "none" });
      } else {
        setCallCfg({ mode: "none" });
      }
    }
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
        void applyScannedQr(parsed);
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
    const effectiveCall: CallSetupConfig = {
      ...callCfg,
      ...(callCfg.mode === "none" && hadExistingTts ? { disableTts: true } : {}),
    };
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
      removeDisabledAlarms: deviceMode === "existing" && !isFreshlyAdded ? removeDisabledAlarms : false,
      call: effectiveCall,
      member: memberCfg,
    };

    setRunning(true);
    setFatalError(undefined);
    setResult(undefined);
    let latestTasks = initialTasks(plan);
    setTasks(latestTasks);
    try {
      const res = await runAutoSetup(plan, (next) => {
        latestTasks = next;
        setTasks(next);
      });
      setResult(res);
      const callTask = latestTasks.find((t) => t.key === "call");
      if (effectiveCall.mode === "tts" && (callTask?.status === "ok" || callTask?.status === "warn")) {
        setHadExistingTts(true);
      } else if (effectiveCall.mode === "none" && callTask?.status === "ok") {
        setHadExistingTts(false);
      }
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
    onClearOrigin?.();
    const prefs = loadInstallerPrefs();
    setActiveDevice(undefined);
    setDeviceMode("new");
    setIsFreshlyAdded(false);
    setProvJustAdded(false);
    setPendingAddQr(null);
    syncedDeviceIdRef.current = null;
    loadedScenesRef.current = null;
    setConfigSyncStatus("idle");
    setOtherSceneNames([]);
    setRemoveDisabledAlarms(false);
    setHadExistingTts(false);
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

  const rtOk = rtState === "connected";
  const rtWarn = rtState === "connecting" || rtState === "reconnecting";
  const quickRecent = existingRadars.slice(0, 4);

  return (
    <div className="m-pb-stack">
      {/* 底层常驻快配首页：进入表单/执行页时保留在底层，预见性返回时双层联动透出目标页，杜绝卸载重建闪烁 */}
      <div
        ref={homeUnderlayRef}
        className="m-scroll m-pro-home"
        aria-hidden={fromExternal || mode !== "home"}
        style={fromExternal ? { display: "none" } : mode !== "home" ? { pointerEvents: "none" } : undefined}
      >
        <div className="m-pro-bar">
          <div style={{ minWidth: 0 }}>
            <b>设备快配</b>
            <span className="m-pro-bar-sub">
              <i className={`m-rt-dot${rtOk ? " ok" : rtWarn ? " warn" : ""}`} />
              {canSwitchOrg && onOpenOrgPicker ? (
                <button
                  type="button"
                  className="m-org-trigger pro"
                  onClick={onOpenOrgPicker}
                  aria-label={`当前机构 ${orgName}，点击搜索切换`}
                >
                  <span>{orgName}</span>
                  <ChevronDown size={12} />
                </button>
              ) : (
                <span>{orgName}</span>
              )}
              <span>· {rtOk ? "实时已连" : rtWarn ? "连接中" : "未连接"}</span>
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
          <h2>扫码添加设备</h2>
          <p>新设备先入库（Wi-Fi 自动配网，4G 直达配置）；已有设备直接配置</p>
          <button
            type="button"
            className="m-pro-scan-cta"
            disabled={lookingUpSn}
            onClick={() => void triggerScan()}
          >
            {lookingUpSn ? (
              <>
                <Loader2 size={20} className="spin" /> 正在核验设备…
              </>
            ) : (
              <>
                <QrCode size={20} /> 扫一扫添加设备
              </>
            )}
          </button>
          <div className="m-pro-scan-links">
            <button type="button" onClick={() => setStandaloneProvOpen(true)}>
              <Bluetooth size={14} /> 蓝牙配网
            </button>
            <button type="button" onClick={() => setQuickRmaOpen(true)}>
              <RefreshCw size={14} /> 一键换机
            </button>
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
                  onClick={() => {
                    onClearOrigin?.();
                    openExistingDevice(d);
                  }}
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
      </div>

      {/* 首页弹层集合 */}
      <MockScannerSheet open={mockScanOpen} onClose={() => setMockScanOpen(false)} onResult={(p) => void applyScannedQr(p)} />

      <AddDeviceSheet
        open={!!pendingAddQr}
        parsed={pendingAddQr}
        orgId={s.orgId}
        orgName={orgName}
        radarTypes={radarTypes}
        onClose={() => setPendingAddQr(null)}
        onCreated={handleDeviceAdded}
        onFoundExisting={(d) => {
          setPendingAddQr(null);
          setExistingRadars((prev) =>
            prev.some((x) => x.sn.toLowerCase() === d.sn.toLowerCase()) ? prev : [d, ...prev],
          );
          openExistingDevice(d, { freshlyAdded: false });
        }}
      />

      <ProvisioningSheet
        open={standaloneProvOpen}
        onClose={() => setStandaloneProvOpen(false)}
        serverUrl={s.server}
      />

      <OpsWorkOrderRmaSheet
        open={quickRmaOpen}
        onClose={() => setQuickRmaOpen(false)}
        onCompleted={() => {
          invalidateOrgData(s.orgId);
          onRefreshTrigger?.();
          void loadOrgData(true);
        }}
      />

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
                onClearOrigin?.();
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
          disabled={lookingUpSn}
          onClick={() => {
            const p = parseRadarQr(manualSn);
            if (!p) return toast("请输入有效的 SN（至少 6 位字符）", "warn");
            void applyScannedQr(p);
          }}
        >
          下一步
        </button>
      </BottomSheet>

      {/* 夹在快配首页（含底栏）与前景配置/执行页之间的双层动态压暗遮罩 */}
      {mode !== "home" && !fromExternal && <div ref={underlayScrimRef} className="m-pb-underlay-scrim" aria-hidden="true" />}

      {/* 执行与验收覆盖层 */}
      {mode === "exec" && (
        <PredictiveBackSurface
          enabled={active}
          priority={BACK_PRIORITY.SUBVIEW}
          canDismiss={!running}
          hasUnderlay={hasActiveUnderlay}
          underlayRef={activeUnderlayRef}
          scrimRef={activeScrimRef}
          surfaceRef={execSurfaceRef}
          onBack={handleExitSubmode}
          onBlocked={() => toast("正在执行一键配置，请稍候完成", "info")}
          className="m-pb-fill m-pb-overlay"
        >
          <SetupExecutionView
            sn={activeSn}
            deviceName={deviceName || activeDevice?.deviceName}
            deviceType={activeType}
            firmwareVersion={onlineState.fw || activeDevice?.firmwareVersion}
            buildingId={roomMode === "new" ? buildingId : selectedRoom?.buildingId}
            buildingName={rememberedBuilding || (roomMode === "new" ? newBuildingName : selectedRoom?.buildingName)}
            floorId={roomMode === "new" ? floorId : selectedRoom?.floorId}
            floorName={rememberedFloor || (roomMode === "new" ? newFloorName : selectedRoom?.floorName)}
            roomWidthM={roomWidthM}
            roomLongM={roomLongM}
            qlConfig={hasZones ? qlConfig : undefined}
            online={onlineState.online}
            rssi={onlineState.rssi ?? activeDevice?.rssi}
            running={running}
            tasks={tasks}
            result={result}
            fatalError={fatalError}
            onRetry={() => void runPipeline()}
            onNextRadar={handleNextRadar}
            doneLabel={fromExternal ? "返回上页" : "返回首页"}
            onDone={() => (execSurfaceRef.current ? execSurfaceRef.current.triggerBack() : handleExitSubmode())}
          />
        </PredictiveBackSurface>
      )}

      {/* 实景分屏舞台覆盖层：上常驻暗色画布 + 下精简托盘 */}
      {mode === "form" && (
        <PredictiveBackSurface
          enabled={active}
          priority={BACK_PRIORITY.SUBVIEW}
          hasUnderlay={hasActiveUnderlay}
          underlayRef={activeUnderlayRef}
          scrimRef={activeScrimRef}
          surfaceRef={formSurfaceRef}
          onBack={handleExitSubmode}
          className="m-split-wrap m-pb-overlay"
        >
      <ProStageCanvas
        sn={activeSn}
        deviceType={activeType}
        deviceId={activeDevice?.id}
        roomId={roomId ?? activeDevice?.roomId}
        networkType={activeNetworkType}
        online={onlineState.online}
        skipOffline={skipOffline}
        roomWidthM={roomWidthM}
        roomLongM={roomLongM}
        installType={installType}
        installHeight={installHeight}
        qlConfig={qlConfig}
        hasZones={hasZones}
        onBack={() => (formSurfaceRef.current ? formSurfaceRef.current.triggerBack() : handleExitSubmode())}
        onOpenProvisioning={() => {
          setProvJustAdded(false);
          setProvOpen(true);
        }}
        onOpenFullCanvas={() => setCanvasOpen(true)}
        onAngleGrade={setAngleGrade}
      />

      <div className="m-tray">
        <div className="m-tray-scroll">
          {!onlineState.online && !skipOffline && (
            activeNetworkType === "4g" ? (
              <div className="m-4g-offline-card">
                <div className="m-row" style={{ gap: 9, minWidth: 0, alignItems: "flex-start" }}>
                  <Signal size={17} style={{ flexShrink: 0, marginTop: 2, color: "var(--rc-online-fg)" }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <b style={{ fontSize: 13.5, display: "block" }}>4G 版雷达 · 通电后自动上线</b>
                    <small className="muted" style={{ display: "block", marginTop: 2 }}>
                      无需 Wi-Fi 配网，请确认供电与 4G 信号正常（每 4 秒自动检测）；也可先配置并保存到平台
                    </small>
                  </div>
                </div>
                <div className="m-4g-offline-actions">
                  <button
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm"
                    style={{ height: 28, padding: "0 8px", fontSize: 12, color: "var(--rc-text-secondary)" }}
                    onClick={() => {
                      setProvJustAdded(false);
                      setProvOpen(true);
                    }}
                  >
                    <Bluetooth size={13} /> 蓝牙高级配置（改服务器）
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="m-ble-offline-cta"
                onClick={() => {
                  setProvJustAdded(false);
                  setProvOpen(true);
                }}
              >
                <div className="m-row" style={{ gap: 9, minWidth: 0 }}>
                  <Bluetooth size={17} style={{ flexShrink: 0 }} />
                  <div style={{ minWidth: 0 }}>
                    <b style={{ fontSize: 13.5, display: "block" }}>设备尚未联网？点此蓝牙一键配网</b>
                    <small style={{ opacity: 0.85, display: "block" }}>
                      {btInfo.btMac || btInfo.btName
                        ? `已获取蓝牙 ${btInfo.btName || btInfo.btMac}，点击输入现场 Wi-Fi 下发`
                        : "支持 App 内蓝牙直连雷达配网"}
                    </small>
                  </div>
                </div>
                <ChevronRight size={17} style={{ flexShrink: 0 }} />
              </button>
            )
          )}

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
              <div className="m-row" style={{ gap: 6 }}>
                {activeNetworkType !== "unknown" && (
                  <span className={`m-chip ${activeNetworkType === "4g" ? "ok" : "primary"}`}>
                    {activeNetworkType === "4g" ? <Signal size={11} /> : <Wifi size={11} />}
                    {networkTypeLabel(activeNetworkType)}
                  </span>
                )}
                {typeInferred && <span className="m-chip ok">已自动识别型号</span>}
              </div>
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
                            : callCfg.mode === "none" && hadExistingTts
                              ? " · 将清空留言电话"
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
        onClose={() => {
          setProvOpen(false);
          setProvJustAdded(false);
        }}
        sn={activeSn}
        deviceType={activeType}
        online={onlineState.online}
        btName={btInfo.btName}
        btMac={btInfo.btMac}
        onBtTargetChange={(info) => {
          setBtInfo(info);
          setPrefsVersion((v) => v + 1);
        }}
        skipOffline={skipOffline}
        onToggleSkipOffline={setSkipOffline}
        serverUrl={s.server}
        snRegistered={deviceMode === "existing" || !!activeDevice}
        justAdded={provJustAdded}
        onOnlineDetected={() => setOnlineState((cur) => ({ ...cur, online: true }))}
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
          removeDisabledAlarms={deviceMode === "existing" && !isFreshlyAdded ? removeDisabledAlarms : undefined}
          onRemoveDisabledAlarmsChange={deviceMode === "existing" && !isFreshlyAdded ? setRemoveDisabledAlarms : undefined}
          configSyncStatus={deviceMode === "existing" && !isFreshlyAdded ? configSyncStatus : "idle"}
          otherSceneNames={deviceMode === "existing" && !isFreshlyAdded ? otherSceneNames : undefined}
          callable={callable}
          ttsSupported={ttsSupported}
          hadExistingTts={hadExistingTts}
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
    </PredictiveBackSurface>
      )}
    </div>
  );
}

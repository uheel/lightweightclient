import { useEffect, useMemo, useState } from "react";
import { Alert, App, Button, Checkbox, Image, Input, InputNumber, Modal, Progress, Radio, Segmented, Select, Space, Steps, Switch, Tag, Tooltip } from "antd";
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  ExclamationCircleFilled,
  FundProjectionScreenOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RocketOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  WifiOutlined,
} from "@ant-design/icons";
import { deviceLink, isAbortError, platformNow, POSTURE, type Session } from "@radar/core";
import {
  createRadar,
  getDeviceReport,
  getRadars,
  getRadarTypes,
  getStoredProperties,
  isSlim,
  isUltraTtsType,
  supportsCall,
  supportsTts,
  WORKING_TYPE,
  type DeviceReport,
  type Radar,
} from "../api/device";
import { DEFAULT_TTS_TEMPLATE, getAlertTypes, TTS_PHONE, type AlertType } from "../api/alertType";
import { getMasters, type MasterOption } from "../api/master";
import { getRoomDesign, radarElements, roomSize, type Room } from "../api/room";
import type { LayoutRange, Scene } from "../api/scene";
import { getSpaces, type BedRow, type Building, type Floor } from "../api/space";
import SceneBuilderModal from "../devices/SceneBuilderModal";
import { useLiveMap } from "../devices/useLiveMap";
import { ZONE_TYPES } from "../rooms/check";
import { installAreaOf } from "../rooms/installArea";
import { modeOf, mountOf, validate, zonesOf, type QlConfig } from "../rooms/qinglan";
import { maxMinutes } from "../scenes/plan";
import { checkRecipeCompatibility, describeScene, supportsLeaveDelay, validateSceneContext } from "../scenes/synthesizer";
import AngleCalibrator from "./AngleCalibrator";
import {
  initialTasks,
  runAutoSetup,
  type AlarmSelection,
  type CallSetupConfig,
  type MemberSetupConfig,
  type SetupRunResult,
  type TaskState,
} from "./engine";
import MiniRoomCanvas from "./MiniRoomCanvas";
import { buildPresetConfig, enforceFixedSupervision, inferPreset, SCENE_PRESET_LIST, SCENE_PRESETS, type ScenePresetKey } from "./presets";
import {
  ALARM_SENSITIVITY_OPTIONS,
  DEFAULT_ALARM_SENSITIVITY,
  extractSensitivityFromProperties,
  supportsAlarmSensitivity,
  type AlarmSensitivity,
} from "./sensitivity";
import provisioningQr from "./assets/provisioning-qr.jpg";
import "./setup.css";

/**
 * 一键自动配置向导（5 步）：
 * 1. 设备接入与房间位置（从 0 添加新雷达 / 选已有雷达 + 选已有房间 / 一键自动建房）
 * 2. 通电配网与上线检测（手机 App/小程序 Wi-Fi 配网引导 + 4G/网线说明 + 自动轮询检测上线）
 * 3. 场景模板、区域微调与安装角度校准（卧室/卫生间/客厅预设 + 极简画布微调 + 实时角度校准）
 * 4. 告警套餐、紧急通话与长者入住（自动按型号匹配模板 + 云对讲 SIP / 13 型语音留言 + 可选长者入住）
 * 5. 一键全自动执行与实时验收（逐项执行 + 实时状态验证 + 直达实时监控）
 */

const STEP_ITEMS = [
  { title: "设备与房间" },
  { title: "配网与上线" },
  { title: "模板与角度" },
  { title: "告警与入住" },
  { title: "一键配置" },
];

const SIDE_WALLS = [
  { value: 1 as const, label: "上墙（往下看）" },
  { value: 2 as const, label: "右墙（往左看）" },
  { value: 3 as const, label: "下墙（往上看）" },
  { value: 4 as const, label: "左墙（往右看）" },
];

const TOP_DIRS = [
  { value: 1 as const, label: "朝上" },
  { value: 2 as const, label: "朝右" },
  { value: 3 as const, label: "朝下" },
  { value: 4 as const, label: "朝左" },
];

const MOBILE_RE = /^1[3-9]\d{9}$/;

export interface RadarSetupWizardProps {
  open: boolean;
  s: Session;
  /** 从设备详情点进来时传入已有雷达；为空时从 0 开始 */
  initialDevice?: Radar;
  onClose: () => void;
  /** 配完后直达该房间的实时监控 */
  onOpenMonitor?: (roomId: string) => void;
  /** 配完后跳到设备管理选中该设备 */
  onOpenDevice?: (deviceId: string) => void;
  /** 数据变更后通知外部刷新（快速开始清单、设备列表等） */
  onCompleted?: () => void;
}

export default function RadarSetupWizard({
  open,
  s,
  initialDevice,
  onClose,
  onOpenMonitor,
  onOpenDevice,
  onCompleted,
}: RadarSetupWizardProps) {
  const { message } = App.useApp();
  const [step, setStep] = useState(0);

  // 基础字典与机构数据
  const [loadingInit, setLoadingInit] = useState(false);
  const [radarTypes, setRadarTypes] = useState<{ value: number; label: string }[]>([]);
  const [existingRadars, setExistingRadars] = useState<Radar[]>([]);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [beds, setBeds] = useState<BedRow[]>([]);
  const [masters, setMasters] = useState<MasterOption[]>([]);
  const [alertTypes, setAlertTypes] = useState<AlertType[]>([]);
  const [customScenes, setCustomScenes] = useState<Scene[]>([]);
  const [customBuilderOpen, setCustomBuilderOpen] = useState(false);

  // Step 1: 设备与房间
  const [deviceMode, setDeviceMode] = useState<"new" | "existing">("new");
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>();
  const [registeredDevice, setRegisteredDevice] = useState<Radar>();
  const [deviceType, setDeviceType] = useState<number>(6);
  const [sn, setSn] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [registering, setRegistering] = useState(false);

  const [roomMode, setRoomMode] = useState<"existing" | "new">("new");
  const [buildingId, setBuildingId] = useState<string>();
  const [floorId, setFloorId] = useState<string>();
  const [roomId, setRoomId] = useState<string>();
  const [newBuildingName, setNewBuildingName] = useState("1号楼");
  const [newFloorName, setNewFloorName] = useState("1楼");
  const [newRoomName, setNewRoomName] = useState("");
  const [buildingSearch, setBuildingSearch] = useState("");
  const [floorSearch, setFloorSearch] = useState("");

  // Step 2: 在线检测
  const [onlineState, setOnlineState] = useState<{ online: boolean; rssi?: number; fw?: string; ip?: string; lastAt?: number }>({ online: false });
  const [checkingNet, setCheckingNet] = useState(false);
  const [skipOffline, setSkipOffline] = useState(false);

  // Step 3: 场景模板与布局
  const [preset, setPreset] = useState<ScenePresetKey>("bedroom");
  const [roomWidthM, setRoomWidthM] = useState(3.6);
  const [roomLongM, setRoomLongM] = useState(4.0);
  const [installType, setInstallType] = useState<0 | 1>(1);
  const [installDirection, setInstallDirection] = useState<1 | 2 | 3 | 4>(1);
  const [installHeight, setInstallHeight] = useState(2.2);
  const [qlConfig, setQlConfig] = useState<QlConfig>(() =>
    buildPresetConfig({ preset: "bedroom", roomWidthM: 3.6, roomLongM: 4.0, installType: 1, installDirection: 1, installHeight: 2.2 }),
  );
  const [layoutCustomLoaded, setLayoutCustomLoaded] = useState(false);

  // Step 4: 告警、通话、长者
  const [alarms, setAlarms] = useState<AlarmSelection[]>([]);
  const [callable, setCallable] = useState(false);
  const [ttsSupported, setTtsSupported] = useState(false);
  const [hadExistingTts, setHadExistingTts] = useState(false);
  const [callCfg, setCallCfg] = useState<CallSetupConfig>({ mode: "none" });
  const [memberCfg, setMemberCfg] = useState<MemberSetupConfig>({ enabled: false, realName: "", phoneNumber: "" });

  // Step 5: 执行流水线与结果
  const [running, setRunning] = useState(false);
  const [tasks, setTasks] = useState<TaskState[]>([]);
  const [result, setResult] = useState<SetupRunResult>();
  const [fatalError, setFatalError] = useState<string>();

  const activeDevice = useMemo(() => {
    if (registeredDevice) return registeredDevice;
    if (deviceMode === "existing") return existingRadars.find((d) => d.id === selectedDeviceId) ?? initialDevice;
    return undefined;
  }, [registeredDevice, deviceMode, existingRadars, selectedDeviceId, initialDevice]);

  const activeSn = (activeDevice?.sn || sn).trim();
  const activeType = activeDevice?.deviceType ?? deviceType;
  const hasZones = ZONE_TYPES.has(activeType);

  // 订阅当前设备的实时 SignalR 数据（用于 Step 2 秒级上线检测 + Step 5 实时验收）
  const liveMap = useLiveMap(open && activeSn ? [activeSn] : []);
  const live = activeSn ? liveMap[activeSn] : undefined;

  // 当实时数据到达时立即标记设备在线
  useEffect(() => {
    if (!live) return;
    setOnlineState((cur) => ({ ...cur, online: true, lastAt: live.updatedAt }));
  }, [live?.updatedAt]);

  // 型号变化时检查是否支持通话 / TTS
  useEffect(() => {
    if (!open) return;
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
  }, [open, activeType]);

  // 场景预设切换时重置告警勾选清单
  useEffect(() => {
    const p = SCENE_PRESETS[preset];
    setAlarms(
      p.alarms.map((item) => ({
        item,
        enabled: item.defaultOn,
        minutes: item.leaveDelay ?? (item.duration ? Math.min(item.duration, maxMinutes(activeType)) : undefined),
        callMaster: item.defaultCall,
        sensitivity: supportsAlarmSensitivity(activeType, item.recipeId)
          ? (item.defaultSensitivity ?? DEFAULT_ALARM_SENSITIVITY)
          : undefined,
      })),
    );
  }, [preset, activeType]);

  // 已有设备回显平台保存的跌倒/坐地灵敏度判定时间与 TTS 语音留言电话
  useEffect(() => {
    if (!open || deviceMode !== "existing" || !activeDevice?.sn) {
      setHadExistingTts(false);
      return;
    }
    let alive = true;
    getStoredProperties(activeDevice.sn)
      .then((stored) => {
        if (!alive) return;
        const rawPhone = stored[TTS_PHONE]?.value;
        const ttsPhone = typeof rawPhone === "string" || typeof rawPhone === "number" ? String(rawPhone).trim() : "";
        setHadExistingTts(!!ttsPhone);
        if (ttsPhone && !callable && ttsSupported) {
          setCallCfg((cur) => (cur.mode === "none" ? { mode: "tts", phone: ttsPhone } : cur));
        }
        const sensMap = extractSensitivityFromProperties(activeType, stored);
        if (!Object.keys(sensMap).length) return;
        setAlarms((list) =>
          list.map((a) => {
            if (!supportsAlarmSensitivity(activeType, a.item.recipeId)) return a;
            const info = sensMap[a.item.recipeId];
            if (!info) return a;
            return {
              ...a,
              sensitivity: info.level ?? (a.enabled ? undefined : (a.sensitivity ?? DEFAULT_ALARM_SENSITIVITY)),
              deviceSeconds: info.seconds,
            };
          }),
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, deviceMode, activeDevice?.sn, activeType, preset, callable, ttsSupported]);

  // 初始化加载机构数据
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoadingInit(true);
    setResult(undefined);
    setFatalError(undefined);
    setTasks([]);
    setSkipOffline(false);
    setLayoutCustomLoaded(false);

    (async () => {
      try {
        const [rTypes, rList, sp, mList, aTypes] = await Promise.all([
          getRadarTypes().catch(() => []),
          getRadars().catch(() => []),
          getSpaces().catch(() => ({ buildings: [] as Building[], floors: [] as Floor[], rooms: [] as Room[], beds: [] as BedRow[] })),
          getMasters().catch(() => []),
          getAlertTypes().catch(() => [] as AlertType[]),
        ]);
        if (!alive) return;
        setRadarTypes(rTypes);
        setExistingRadars(rList.filter((d) => !d.isDisabled));
        setBuildings(sp.buildings);
        setFloors(sp.floors);
        setRooms(sp.rooms);
        setBeds(sp.beds);
        setMasters(
          mList
            .filter((m) => !m.isDisabled)
            .map((m) => ({
              id: m.id,
              deviceName: m.deviceName,
              sn: m.sn,
              ipAddress: m.ipAddress,
              sipUserName: m.sipUserName,
              sipServer: m.sipServer,
              covers: false,
            })),
        );
        setAlertTypes(aTypes);
        setCustomScenes([]);

        // 根据入口模式预填状态
        if (initialDevice) {
          setDeviceMode("existing");
          setSelectedDeviceId(initialDevice.id);
          setRegisteredDevice(initialDevice);
          setSn(initialDevice.sn);
          setDeviceName(initialDevice.deviceName || initialDevice.sn);
          setDeviceType(initialDevice.deviceType ?? 6);
          setOnlineState({ online: !!initialDevice.isOnline, rssi: initialDevice.rssi, fw: initialDevice.firmwareVersion });
          if (initialDevice.roomId) {
            const r = sp.rooms.find((x) => x.id === initialDevice.roomId);
            setRoomMode("existing");
            setBuildingId(r?.buildingId);
            setFloorId(r?.floorId);
            setRoomId(initialDevice.roomId);
            setNewBuildingName("");
            setNewFloorName("");
            setNewRoomName("");
            await hydrateFromRoom(initialDevice.roomId, initialDevice.sn, r);
          } else {
            setRoomMode(sp.rooms.length ? "existing" : "new");
            if (sp.buildings.length) {
              setBuildingId(sp.buildings[0]!.id);
              const firstF = sp.floors.find((f) => f.buildingId === sp.buildings[0]!.id);
              setFloorId(firstF?.id);
              setNewBuildingName("");
              setNewFloorName(firstF ? "" : "1楼");
            } else {
              setBuildingId(undefined);
              setFloorId(undefined);
              setNewBuildingName("1号楼");
              setNewFloorName("1楼");
            }
            setNewRoomName("");
          }
          setBuildingSearch("");
          setFloorSearch("");
          // 已有设备：已在线且已选房间 → 直达 Step 3（模板与角度）；未在线 → 停在 Step 2 检测上线；没房间 → 停在 Step 1 选房间
          setStep(!initialDevice.roomId ? 0 : initialDevice.isOnline ? 2 : 1);
        } else {
          setDeviceMode("new");
          setSelectedDeviceId(undefined);
          setRegisteredDevice(undefined);
          setSn("");
          setDeviceName("");
          const defaultT = rTypes.find((t) => t.value === 6)?.value ?? rTypes.find((t) => t.value === 13)?.value ?? rTypes[0]?.value ?? 6;
          setDeviceType(defaultT);
          setOnlineState({ online: false });
          // 有楼栋时预选第一栋第一层，默认「一键新建房间」让新用户直接输入房间号就行
          if (sp.buildings.length) {
            setBuildingId(sp.buildings[0]!.id);
            const firstF = sp.floors.find((f) => f.buildingId === sp.buildings[0]!.id);
            setFloorId(firstF?.id);
            setNewBuildingName("");
            setNewFloorName(firstF ? "" : "1楼");
          } else {
            setBuildingId(undefined);
            setFloorId(undefined);
            setNewBuildingName("1号楼");
            setNewFloorName("1楼");
          }
          setRoomId(undefined);
          setRoomMode("new");
          setNewRoomName("");
          setBuildingSearch("");
          setFloorSearch("");
          applyPreset("bedroom");
          setCallCfg({ mode: "none" });
          setMemberCfg({ enabled: false, realName: "", phoneNumber: "" });
          setStep(0);
        }
      } finally {
        if (alive) setLoadingInit(false);
      }
    })();

    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialDevice?.id]);

  /** 若所选房间已有布置，自动回填房间尺寸、安装方式与现有区域 */
  async function hydrateFromRoom(rId: string, radarSn?: string, room?: Room) {
    try {
      const design = await getRoomDesign(rId);
      const sz = roomSize(design, room);
      const wM = Math.max(1.5, Math.min(10, Number((sz.width / 100).toFixed(1))));
      const lM = Math.max(1.5, Math.min(10, Number((sz.height / 100).toFixed(1))));
      setRoomWidthM(wM);
      setRoomLongM(lM);
      const el = radarElements(design).find((e) => (radarSn && e.sn === radarSn) || !!e.qingLanConfig);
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
          setLayoutCustomLoaded(true);
          return;
        }
        setQlConfig(buildPresetConfig({ preset: p, roomWidthM: wM, roomLongM: lM, installType: mt, installDirection: dir, installHeight: h }));
        setLayoutCustomLoaded(false);
      } else {
        setQlConfig(buildPresetConfig({ preset, roomWidthM: wM, roomLongM: lM, installType, installDirection, installHeight }));
        setLayoutCustomLoaded(false);
      }
    } catch {
      /* 读不到房间设计时沿用默认模板 */
    }
  }

  /** 应用场景预设（联动默认房间尺寸、安装方式与区域） */
  function applyPreset(pKey: ScenePresetKey, keepRoomSize = false) {
    const p = SCENE_PRESETS[pKey];
    const w = keepRoomSize ? roomWidthM : p.roomWidth;
    const l = keepRoomSize ? roomLongM : p.roomLong;
    setPreset(pKey);
    if (!keepRoomSize) {
      setRoomWidthM(w);
      setRoomLongM(l);
    }
    setInstallType(p.installType);
    setInstallDirection(1);
    setInstallHeight(p.installHeight);
    setQlConfig(buildPresetConfig({ preset: pKey, roomWidthM: w, roomLongM: l, installType: p.installType, installDirection: 1, installHeight: p.installHeight }));
    setLayoutCustomLoaded(false);
  }

  /** 改房间尺寸、安装方式、朝向、高度时重算区域预览 */
  function rebuildLayout(next: Partial<{ preset: ScenePresetKey; w: number; l: number; mt: 0 | 1; dir: 1 | 2 | 3 | 4; h: number }>) {
    const p = next.preset ?? preset;
    const w = next.w ?? roomWidthM;
    const l = next.l ?? roomLongM;
    const mt = next.mt ?? installType;
    const dir = next.dir ?? installDirection;
    const h = next.h ?? installHeight;
    setQlConfig(buildPresetConfig({ preset: p, roomWidthM: w, roomLongM: l, installType: mt, installDirection: dir, installHeight: h }));
    setLayoutCustomLoaded(false);
  }

  // Step 2：自动轮询检测设备是否上线
  useEffect(() => {
    if (!open || step !== 1 || !activeSn) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>;

    const check = async () => {
      setCheckingNet(true);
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
          ip: rep.angle?.ip,
          lastAt: link.at,
        });
        if (dev) setRegisteredDevice(dev);
      } catch (e) {
        if (ac.signal.aborted || isAbortError(e)) return;
      } finally {
        if (!ac.signal.aborted) setCheckingNet(false);
      }
      if (!ac.signal.aborted) timer = setTimeout(check, 4000);
    };
    check();
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step, activeSn, activeType]);

  // 过滤楼层、房间与当前房间已有床位/长者
  const visibleFloors = useMemo(() => floors.filter((f) => f.buildingId === buildingId), [floors, buildingId]);
  const visibleRooms = useMemo(() => rooms.filter((r) => (!buildingId || r.buildingId === buildingId) && (!floorId || r.floorId === floorId)), [rooms, buildingId, floorId]);
  const selectedBuildingName = useMemo(() => buildings.find((b) => b.id === buildingId)?.buildingName, [buildings, buildingId]);
  const existingBedsInRoom = useMemo(() => (roomMode === "existing" && roomId ? beds.filter((b) => b.roomId === roomId) : []), [beds, roomMode, roomId]);
  const existingResident = existingBedsInRoom.find((b) => b.realName)?.realName;
  const wizardZones: LayoutRange[] = useMemo(
    () => (hasZones ? zonesOf(qlConfig).map((z) => ({ index: z.index, type: z.type, text: z.text, spaceType: z.spaceType })) : []),
    [hasZones, qlConfig],
  );
  const wizardWorkingType = hasZones ? modeOf(qlConfig) : undefined;
  const wizardHasBed = wizardZones.some((z) => z.type === 5);

  function enterNewBuilding(prefill?: string) {
    setBuildingId(undefined);
    setFloorId(undefined);
    if (prefill !== undefined) setNewBuildingName(prefill);
    setBuildingSearch("");
    setFloorSearch("");
  }

  function selectExistingBuilding(id?: string) {
    const nextId = id ?? buildings[0]?.id;
    setBuildingId(nextId);
    const firstF = nextId ? floors.find((x) => x.buildingId === nextId) : undefined;
    setFloorId(firstF?.id);
    if (!firstF && !newFloorName.trim()) setNewFloorName("1楼");
    setBuildingSearch("");
    setFloorSearch("");
  }

  function enterNewFloor(prefill?: string) {
    setFloorId(undefined);
    if (prefill !== undefined) setNewFloorName(prefill);
    setFloorSearch("");
  }

  function selectExistingFloor(id?: string) {
    const nextId = id ?? visibleFloors[0]?.id;
    setFloorId(nextId);
    setFloorSearch("");
  }

  // Step 1 → Step 2：校验并登记新设备（这样 Step 2 才能立刻收到该 SN 的 SignalR 上线推送）
  async function handleStep1Next() {
    if (deviceMode === "new") {
      const cleanSn = sn.trim();
      if (!cleanSn) return message.warning("请输入雷达序列号（SN）");
      if (!deviceType) return message.warning("请选择雷达型号");
      const dup = existingRadars.find((d) => d.sn.toLowerCase() === cleanSn.toLowerCase());
      if (dup && !registeredDevice) {
        // 如果 SN 已在本机构中，友好切换为直接配置这台设备
        setDeviceMode("existing");
        setSelectedDeviceId(dup.id);
        setRegisteredDevice(dup);
        setDeviceName(dup.deviceName || dup.sn);
        setDeviceType(dup.deviceType ?? deviceType);
        setOnlineState({ online: !!dup.isOnline, rssi: dup.rssi, fw: dup.firmwareVersion });
        message.info(`本机构已有该 SN（${dup.deviceName || dup.sn}），已自动切换为直接配置它`);
      }
    } else {
      if (!activeDevice) return message.warning("请选择要配置的雷达设备");
    }

    if (roomMode === "existing") {
      if (!roomId) return message.warning("请选择雷达所在的房间，或切到「一键新建房间」");
    } else {
      if (!buildingId && !newBuildingName.trim()) return message.warning("请输入新楼栋名称（例如 1号楼）");
      if (!floorId && !newFloorName.trim()) return message.warning("请输入新楼层名称（例如 1楼）");
      if (!newRoomName.trim()) return message.warning("请输入新房间名称（例如 101）");
    }

    // 如果是全新设备且尚未登记到平台，现在先登记，方便 Step 2 实时检测上线与 Step 3 校准角度
    if (deviceMode === "new" && !registeredDevice) {
      const cleanSn = sn.trim();
      const targetRoomName = roomMode === "existing" ? rooms.find((r) => r.id === roomId)?.roomName : newRoomName.trim();
      const finalName = deviceName.trim() || `${targetRoomName || cleanSn.slice(-4)}雷达`;
      setDeviceName(finalName);
      setRegistering(true);
      try {
        const createdId = await createRadar({
          sn: cleanSn,
          deviceName: finalName,
          deviceType,
          ...(roomMode === "existing" && roomId ? { buildingId, floorId, roomId } : {}),
        });
        const list = await getRadars().catch(() => []);
        const found = list.find((d) => d.sn.toLowerCase() === cleanSn.toLowerCase());
        const dev: Radar = found ?? {
          id: typeof createdId === "string" ? createdId : "",
          sn: cleanSn,
          deviceName: finalName,
          deviceType,
          orgId: s.orgId,
          orgName: s.orgName,
          roomId: roomMode === "existing" ? roomId : undefined,
          isOnline: false,
          isDisabled: false,
        };
        setRegisteredDevice(dev);
        setExistingRadars((prev) => (prev.some((x) => x.sn === dev.sn) ? prev : [dev, ...prev]));
        setOnlineState({ online: !!dev.isOnline, rssi: dev.rssi, fw: dev.firmwareVersion });
        message.success("雷达已登记到平台，开始检测设备联网状态");
      } catch (e) {
        message.error(`登记雷达失败：${e instanceof Error ? e.message : String(e)}`);
        return;
      } finally {
        setRegistering(false);
      }
    }

    // 若选了已有房间，加载它的现有尺寸与布置
    if (roomMode === "existing" && roomId && !layoutCustomLoaded) {
      await hydrateFromRoom(roomId, activeSn, rooms.find((r) => r.id === roomId));
    }

    // 如果已知设备已经在线，直接跳到 Step 3 或让用户在 Step 2 一眼确认
    setStep(onlineState.online ? 2 : 1);
  }

  // Step 3 → Step 4 校验
  function handleStep3Next() {
    if (hasZones) {
      const errs = validate(qlConfig).filter((i) => i.level === "error");
      if (errs.length) {
        message.warning(`区域布置还有问题：${errs[0]!.text}，请微调后再继续`);
        return;
      }
    }
    setStep(3);
  }

  // Step 4 → Step 5：校验并启动全自动执行引擎
  async function handleStartExecute() {
    if (callCfg.mode === "master" && !callCfg.master) {
      return message.warning("请选择要呼叫的管理主机，或将紧急呼叫设为「暂不配置」");
    }
    if ((callCfg.mode === "phone" || callCfg.mode === "tts") && !MOBILE_RE.test((callCfg.phone ?? "").trim())) {
      return message.warning("请输入正确的 11 位手机号码");
    }
    if (memberCfg.enabled) {
      if (!memberCfg.realName.trim()) return message.warning("请输入长者姓名，或关闭「顺便办理入住」");
      if (!MOBILE_RE.test(memberCfg.phoneNumber.trim())) return message.warning("请输入正确的 11 位长者手机号");
    }

    setStep(4);
    await executePipeline();
  }

  async function executePipeline() {
    const dev = activeDevice;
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
      newBuildingName: newBuildingName.trim(),
      newFloorName: newFloorName.trim(),
      newRoomName: newRoomName.trim(),
      roomWidthM,
      roomLongM,
      createBedIfMissing: SCENE_PRESETS[preset].defaultCreateBed || memberCfg.enabled,
      preset,
      installArea: SCENE_PRESETS[preset].installArea,
      qlConfig: hasZones ? qlConfig : undefined,
      alarms,
      customScenes,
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
      // 执行后锁定已建/已绑的房间与设备，点「重试失败项」时直接复用，不重复建房
      if (res.roomId) {
        setRoomMode("existing");
        setRoomId(res.roomId);
        if (res.buildingId) setBuildingId(res.buildingId);
        if (res.floorId) setFloorId(res.floorId);
      }
      if (res.deviceId && !registeredDevice) {
        setDeviceMode("existing");
        setSelectedDeviceId(res.deviceId);
        setRegisteredDevice({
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
      onCompleted?.();
    } catch (e) {
      setFatalError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  /** 继续配置下一台雷达：保留楼栋、楼层与通话选择，清空 SN 和房间号 */
  function startNextRadar() {
    setDeviceMode("new");
    setHadExistingTts(false);
    setSelectedDeviceId(undefined);
    setRegisteredDevice(undefined);
    setSn("");
    setDeviceName("");
    setOnlineState({ online: false });
    setSkipOffline(false);
    setRoomMode("new");
    setRoomId(undefined);
    setNewBuildingName("");
    setNewFloorName("");
    setNewRoomName("");
    setBuildingSearch("");
    setFloorSearch("");
    setMemberCfg({ enabled: false, realName: "", phoneNumber: "" });
    setResult(undefined);
    setFatalError(undefined);
    setTasks([]);
    setLayoutCustomLoaded(false);
    applyPreset(preset);
    setStep(0);
    // 刷新一下刚建好的楼宇和雷达列表
    Promise.all([getRadars(), getSpaces()]).then(([rList, sp]) => {
      setExistingRadars(rList.filter((d) => !d.isDisabled));
      setBuildings(sp.buildings);
      setFloors(sp.floors);
      setRooms(sp.rooms);
      setBeds(sp.beds);
    }, () => {});
  }

  const doneCount = tasks.filter((t) => t.status === "ok" || t.status === "warn" || t.status === "skip").length;
  const progressPct = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;

  return (
    <Modal
      className="setup-modal"
      open={open}
      onCancel={() => !running && onClose()}
      footer={null}
      width={920}
      centered
      maskClosable={!running}
      closable={!running}
      destroyOnHidden
    >
      <div className="setup-shell">
        <div className="setup-header">
          <div className="setup-header-title">
            <span className="setup-header-badge">
              <RocketOutlined />
            </span>
            <div>
              <h2>雷达一键自动配置向导</h2>
              <p>只需填写几个关键信息，自动完成建房、配网检测、区域下发、告警启用与长者入住</p>
            </div>
          </div>
          {activeSn && (
            <Tag color={onlineState.online ? "success" : "default"} className="mono">
              {activeSn} · {onlineState.online ? "在线" : "未上线"}
            </Tag>
          )}
        </div>

        <div className="setup-steps-bar">
          <Steps
            size="small"
            current={step}
            items={STEP_ITEMS}
            onChange={(next) => {
              // 允许在执行前自由回退修改，禁止跳到未就绪的后续步骤
              if (!running && next < step && step < 4) setStep(next);
            }}
          />
        </div>

        <div className="setup-body">
          {/* ============ STEP 0: 设备与房间 ============ */}
          {step === 0 && (
            <>
              <div className="setup-card">
                <div className="setup-card-title">
                  <span>1. 选择或添加雷达设备</span>
                  <Segmented
                    size="small"
                    value={deviceMode}
                    disabled={!!registeredDevice && !!initialDevice}
                    onChange={(v) => {
                      setDeviceMode(v as "new" | "existing");
                      setRegisteredDevice(undefined);
                    }}
                    options={[
                      { value: "new", label: "添加新雷达（从 0 开始）" },
                      { value: "existing", label: `配置已有雷达（${existingRadars.length}）` },
                    ]}
                  />
                </div>

                {deviceMode === "new" ? (
                  <div className="setup-grid-3">
                    <div className="setup-field">
                      <label>
                        雷达型号<em>*</em>
                      </label>
                      <Select
                        loading={loadingInit}
                        value={deviceType}
                        onChange={setDeviceType}
                        options={radarTypes}
                        placeholder="选择雷达型号"
                      />
                    </div>
                    <div className="setup-field">
                      <label>
                        设备序列号（SN）<em>*</em>
                      </label>
                      <Input
                        className="mono"
                        value={sn}
                        onChange={(e) => setSn(e.target.value)}
                        placeholder="机身标签上的 SN"
                        allowClear
                      />
                    </div>
                    <div className="setup-field">
                      <label>设备名称（留空自动生成）</label>
                      <Input
                        value={deviceName}
                        onChange={(e) => setDeviceName(e.target.value)}
                        placeholder="如 101室 卧室雷达"
                        maxLength={32}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="setup-field">
                    <label>
                      选择要配置的雷达<em>*</em>
                    </label>
                    <Select
                      showSearch
                      optionFilterProp="label"
                      value={selectedDeviceId}
                      placeholder="按名称、SN 或房间搜索雷达"
                      onChange={(id) => {
                        setSelectedDeviceId(id);
                        const d = existingRadars.find((x) => x.id === id);
                        setRegisteredDevice(d);
                        if (d) {
                          setSn(d.sn);
                          setDeviceName(d.deviceName || d.sn);
                          setDeviceType(d.deviceType ?? 6);
                          setOnlineState({ online: !!d.isOnline, rssi: d.rssi, fw: d.firmwareVersion });
                          if (d.roomId) {
                            const r = rooms.find((x) => x.id === d.roomId);
                            setRoomMode("existing");
                            setBuildingId(r?.buildingId);
                            setFloorId(r?.floorId);
                            setRoomId(d.roomId);
                          }
                        }
                      }}
                      options={existingRadars.map((d) => ({
                        value: d.id,
                        label: `${d.deviceName || d.sn}（${d.sn}）${d.roomName ? ` · ${d.roomName}` : " · 未绑房间"}${d.isOnline ? " · 在线" : " · 离线"}`,
                      }))}
                    />
                  </div>
                )}
              </div>

              <div className="setup-card">
                <div className="setup-card-title">
                  <span>2. 这台雷达装在哪个房间？</span>
                  <Segmented
                    size="small"
                    value={roomMode}
                    onChange={(v) => {
                      const next = v as "existing" | "new";
                      setRoomMode(next);
                      if (next === "new" && !buildingId && !newBuildingName.trim() && buildings.length > 0) {
                        selectExistingBuilding(buildings[0]!.id);
                      }
                    }}
                    options={[
                      { value: "new", label: "一键新建房间" },
                      { value: "existing", label: `选已有房间（${rooms.length}）`, disabled: !rooms.length },
                    ]}
                  />
                </div>

                {roomMode === "new" ? (
                  <>
                    <div className="setup-grid-3">
                      <div className="setup-field">
                        <div className="setup-field-label-row">
                          <label>
                            所属楼栋{!buildingId && <em>*</em>}
                          </label>
                          {buildings.length > 0 && (
                            <button
                              type="button"
                              className="setup-field-link"
                              onClick={() => (buildingId ? enterNewBuilding() : selectExistingBuilding())}
                            >
                              {buildingId ? "+ 新建楼栋" : "选已有"}
                            </button>
                          )}
                        </div>
                        {buildings.length > 0 && buildingId ? (
                          <Select
                            showSearch
                            optionFilterProp="label"
                            allowClear
                            value={buildingId}
                            searchValue={buildingSearch}
                            onSearch={setBuildingSearch}
                            placeholder="选择已有楼栋，或点此新建"
                            onChange={(v) => {
                              if (v) selectExistingBuilding(v);
                              else enterNewBuilding();
                            }}
                            options={buildings.map((b) => ({ value: b.id, label: b.buildingName }))}
                            popupRender={(menu) => (
                              <>
                                {menu}
                                <div className="setup-select-create">
                                  <Button
                                    type="text"
                                    size="small"
                                    block
                                    icon={<PlusOutlined />}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => enterNewBuilding(buildingSearch.trim() || undefined)}
                                  >
                                    {buildingSearch.trim() ? `新建楼栋「${buildingSearch.trim()}」` : "新建楼栋（手动输入）"}
                                  </Button>
                                </div>
                              </>
                            )}
                          />
                        ) : (
                          <Input
                            value={newBuildingName}
                            onChange={(e) => setNewBuildingName(e.target.value)}
                            placeholder="输入新楼栋名称，如 2号楼 / 东配楼"
                            maxLength={32}
                            allowClear
                          />
                        )}
                      </div>
                      <div className="setup-field">
                        <div className="setup-field-label-row">
                          <label>
                            所属楼层{!floorId && <em>*</em>}
                          </label>
                          {buildingId && visibleFloors.length > 0 && (
                            <button
                              type="button"
                              className="setup-field-link"
                              onClick={() => (floorId ? enterNewFloor() : selectExistingFloor())}
                            >
                              {floorId ? "+ 新建楼层" : "选已有"}
                            </button>
                          )}
                        </div>
                        {buildingId && visibleFloors.length > 0 && floorId ? (
                          <Select
                            showSearch
                            optionFilterProp="label"
                            allowClear
                            value={floorId}
                            searchValue={floorSearch}
                            onSearch={setFloorSearch}
                            placeholder="选择已有楼层，或点此新建"
                            onChange={(v) => {
                              if (v) selectExistingFloor(v);
                              else enterNewFloor();
                            }}
                            options={visibleFloors.map((f) => ({ value: f.id, label: f.floorName }))}
                            popupRender={(menu) => (
                              <>
                                {menu}
                                <div className="setup-select-create">
                                  <Button
                                    type="text"
                                    size="small"
                                    block
                                    icon={<PlusOutlined />}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => enterNewFloor(floorSearch.trim() || undefined)}
                                  >
                                    {floorSearch.trim() ? `新建楼层「${floorSearch.trim()}」` : "新建楼层（手动输入）"}
                                  </Button>
                                </div>
                              </>
                            )}
                          />
                        ) : (
                          <Input
                            value={newFloorName}
                            onChange={(e) => setNewFloorName(e.target.value)}
                            placeholder="输入新楼层名称，如 1楼 / 3层 / B1"
                            maxLength={32}
                            allowClear
                          />
                        )}
                      </div>
                      <div className="setup-field">
                        <div className="setup-field-label-row">
                          <label>
                            新房间名称<em>*</em>
                          </label>
                        </div>
                        <Input
                          value={newRoomName}
                          onChange={(e) => setNewRoomName(e.target.value)}
                          placeholder="例如 101 或 张大爷卧室"
                          maxLength={32}
                        />
                      </div>
                    </div>
                    <div className="setup-hint">
                      {!buildingId
                        ? `确认后将自动新建楼栋「${newBuildingName.trim() || "待填写"}」、楼层「${newFloorName.trim() || "待填写"}」和房间，并为卧室自动创建 1 号床（同名楼栋/楼层会自动复用）。`
                        : !floorId
                          ? `确认后将在「${selectedBuildingName ?? "所选楼栋"}」下自动新建楼层「${newFloorName.trim() || "待填写"}」和房间，并为卧室自动创建 1 号床（同名楼层会自动复用）。`
                          : "没有提前建楼栋、楼层、户型或床位也没关系：可点上方「+ 新建楼栋 / 新建楼层」手动自定义，确认后向导会自动补建并为卧室创建 1 号床。"}
                    </div>
                  </>
                ) : (
                  <div className="setup-grid-3">
                    <div className="setup-field">
                      <label>楼栋</label>
                      <Select
                        allowClear
                        value={buildingId}
                        placeholder="全部楼栋"
                        onChange={(v) => {
                          setBuildingId(v);
                          setFloorId(undefined);
                          setRoomId(undefined);
                        }}
                        options={buildings.map((b) => ({ value: b.id, label: b.buildingName }))}
                      />
                    </div>
                    <div className="setup-field">
                      <label>楼层</label>
                      <Select
                        allowClear
                        value={floorId}
                        placeholder="全部楼层"
                        disabled={!buildingId}
                        onChange={(v) => {
                          setFloorId(v);
                          setRoomId(undefined);
                        }}
                        options={visibleFloors.map((f) => ({ value: f.id, label: f.floorName }))}
                      />
                    </div>
                    <div className="setup-field">
                      <label>
                        选择房间<em>*</em>
                      </label>
                      <Select
                        showSearch
                        optionFilterProp="label"
                        value={roomId}
                        placeholder="搜索或选择房间"
                        onChange={(id) => {
                          setRoomId(id);
                          setLayoutCustomLoaded(false);
                        }}
                        options={visibleRooms.map((r) => ({
                          value: r.id,
                          label: `${r.roomName}${r.buildingName ? ` · ${r.buildingName}` : ""}${r.floorName ? `/${r.floorName}` : ""}`,
                        }))}
                      />
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ============ STEP 1: 通电配网与上线检测 ============ */}
          {step === 1 && (
            <>
              <div className={`setup-net-hero ${onlineState.online ? "online" : "waiting"}`}>
                <div className="setup-net-icon">
                  {onlineState.online ? <CheckCircleFilled /> : <WifiOutlined />}
                </div>
                <div className="setup-net-info">
                  <b>
                    {onlineState.online
                      ? `设备已成功上线！（SN: ${activeSn}）`
                      : `正在等待设备联网上线…（SN: ${activeSn}）`}
                  </b>
                  <span>
                    {onlineState.online
                      ? [
                          onlineState.rssi !== undefined ? `信号 ${onlineState.rssi} dBm` : undefined,
                          onlineState.fw ? `固件 ${onlineState.fw}` : undefined,
                          onlineState.ip ? `IP ${onlineState.ip}` : undefined,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "实时心跳与推送通道已连通，可以进入下一步"
                      : "请按下方步骤给雷达通电并配网，程序每 4 秒自动检测，连上平台后会自动变绿"}
                  </span>
                </div>
                {!onlineState.online && (
                  <Tag icon={checkingNet ? <LoadingOutlined /> : <ReloadOutlined />} color="processing">
                    自动检测中
                  </Tag>
                )}
              </div>

              <div className="setup-net-grid">
                <div className="setup-net-steps">
                  <div className="setup-net-step">
                    <span className="setup-net-step-num">1</span>
                    <div>
                      <b>接通电源</b>
                      <p>把雷达按标准高度固定在墙面或天花板并通电，等待指示灯闪烁进入待配网状态。</p>
                    </div>
                  </div>
                  <div className="setup-net-step">
                    <span className="setup-net-step-num">2</span>
                    <div>
                      <b>微信扫码打开配网小程序</b>
                      <p>用手机微信扫描右侧小程序码，搜索并选择当前雷达（或扫机身码），输入现场 <b>2.4GHz Wi-Fi</b> 名称和密码完成配网。</p>
                    </div>
                  </div>
                  <div className="setup-net-step">
                    <span className="setup-net-step-num">3</span>
                    <div>
                      <b>等待自动上线</b>
                      <p>配网完成后约 30～60 秒雷达自动连上平台，上方状态条会自动变绿。若为 <b>4G / 网线款</b>，插卡或插网线通电即自动上线。</p>
                    </div>
                  </div>
                </div>

                <div className="setup-net-qr">
                  <Image
                    src={provisioningQr}
                    alt="雷达配网微信小程序码"
                    width={176}
                    preview={{ mask: "点击放大扫码" }}
                  />
                  <span className="setup-net-qr-cap">打开微信扫一扫进入配网小程序</span>
                </div>
              </div>

              {!onlineState.online && (
                <Alert
                  type="info"
                  showIcon
                  message="雷达暂不在身边或还没通电？"
                  description={
                    <Space direction="vertical" size={4}>
                      <span>你可以先勾选下方选项跳过联网检测，提前完成房间布局、长者档案等平台配置；等雷达现场通电上线后，再一键补发区域与告警即可。</span>
                      <Checkbox checked={skipOffline} onChange={(e) => setSkipOffline(e.target.checked)}>
                        跳过联网检测，先在平台预配置（上线后再补发）
                      </Checkbox>
                    </Space>
                  }
                />
              )}
            </>
          )}

          {/* ============ STEP 2: 场景模板、区域微调与角度校准 ============ */}
          {step === 2 && (
            <>
              <div className="setup-presets">
                {SCENE_PRESET_LIST.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    className={`setup-preset-btn${preset === p.key ? " on" : ""}`}
                    onClick={() => applyPreset(p.key, roomMode === "existing")}
                  >
                    <b>{p.title}</b>
                    <small>{p.subtitle}</small>
                  </button>
                ))}
              </div>

              {hasZones ? (
                <div className="setup-layout-split">
                  <div className="setup-layout-left">
                    <div className="setup-card">
                      <div className="setup-card-title">
                        <span>安装参数</span>
                        <small>改完右侧实时更新</small>
                      </div>
                      <Space direction="vertical" size={12} style={{ width: "100%" }}>
                        <div className="setup-field">
                          <label>安装方式</label>
                          <Radio.Group
                            block
                            optionType="button"
                            buttonStyle="solid"
                            value={installType}
                            onChange={(e) => {
                              const mt = e.target.value as 0 | 1;
                              const h = mt === 1 ? 2.2 : 2.6;
                              setInstallType(mt);
                              setInstallHeight(h);
                              rebuildLayout({ mt, h });
                            }}
                            options={[
                              { value: 1, label: "侧装（装在墙上）" },
                              { value: 0, label: "顶装（装天花板）" },
                            ]}
                          />
                        </div>

                        <div className="setup-field">
                          <label>{installType === 1 ? "雷达装在哪面墙" : "雷达正面朝向"}</label>
                          <Select
                            value={installDirection}
                            options={installType === 1 ? SIDE_WALLS : TOP_DIRS}
                            onChange={(dir) => {
                              setInstallDirection(dir);
                              rebuildLayout({ dir });
                            }}
                          />
                        </div>

                        <div className="setup-grid-2">
                          <div className="setup-field">
                            <label>房间宽（米）</label>
                            <InputNumber
                              min={1.5}
                              max={10}
                              step={0.1}
                              value={roomWidthM}
                              style={{ width: "100%" }}
                              onChange={(v) => {
                                if (typeof v === "number" && v >= 1.5) {
                                  setRoomWidthM(v);
                                  rebuildLayout({ w: v });
                                }
                              }}
                            />
                          </div>
                          <div className="setup-field">
                            <label>房间长（米）</label>
                            <InputNumber
                              min={1.5}
                              max={10}
                              step={0.1}
                              value={roomLongM}
                              style={{ width: "100%" }}
                              onChange={(v) => {
                                if (typeof v === "number" && v >= 1.5) {
                                  setRoomLongM(v);
                                  rebuildLayout({ l: v });
                                }
                              }}
                            />
                          </div>
                        </div>

                        <div className="setup-field">
                          <label>安装高度（米）</label>
                          <InputNumber
                            min={1.5}
                            max={4.5}
                            step={0.1}
                            value={installHeight}
                            style={{ width: "100%" }}
                            onChange={(v) => {
                              if (typeof v === "number" && v > 0) {
                                setInstallHeight(v);
                                setQlConfig((cur) => ({ ...cur, installHeight: v }));
                              }
                            }}
                          />
                          <div className="setup-hint">{installType === 1 ? "建议 1.8 ～ 2.6 米（不能低于 1.5 米）" : "建议 2.4 ～ 3.0 米"}</div>
                        </div>
                      </Space>
                    </div>
                  </div>

                  <MiniRoomCanvas
                    roomWidthM={roomWidthM}
                    roomLongM={roomLongM}
                    config={qlConfig}
                    onChange={setQlConfig}
                    onReset={() => rebuildLayout({})}
                  />
                </div>
              ) : (
                <Alert
                  type="info"
                  showIcon
                  message="当前雷达型号不需要画房间区域"
                  description="这类设备仅需完成基础绑定和角度检查即可正常监测，你可以直接查看下方安装角度后进入下一步。"
                />
              )}

              <AngleCalibrator
                sn={activeSn}
                deviceType={activeType}
                deviceId={activeDevice?.id}
                roomId={roomId ?? activeDevice?.roomId}
                installType={installType}
                online={onlineState.online}
              />
            </>
          )}

          {/* ============ STEP 3: 告警套餐、通话与长者入住 ============ */}
          {step === 3 && (
            <>
              <div className="setup-card">
                <div className="setup-card-title">
                  <span>
                    1. 自动启用的告警套餐（按「{SCENE_PRESETS[preset].title}」推荐 · 免模板合成）
                    {hasZones && wizardWorkingType !== undefined && (
                      <Tag color={wizardWorkingType === 15 ? "blue" : "default"} bordered={false} style={{ marginLeft: 8 }}>
                        模式：{WORKING_TYPE[wizardWorkingType] ?? wizardWorkingType}
                      </Tag>
                    )}
                    {hasZones && (
                      <Tag color={wizardHasBed ? "green" : "default"} bordered={false}>
                        {wizardHasBed ? "已有监护床" : "无监护床"}
                      </Tag>
                    )}
                  </span>
                  <Space size={8}>
                    <small>自动关联床/马桶/沙发区域，无需平台模板</small>
                    <Button size="small" icon={<PlusOutlined />} onClick={() => setCustomBuilderOpen(true)}>
                      添加自定义告警
                    </Button>
                  </Space>
                </div>
                <div className="setup-alarm-list">
                  {alarms.map((a, idx) => {
                    const compat = checkRecipeCompatibility(a.item.recipeId, {
                      deviceType: activeType,
                      workingType: wizardWorkingType,
                      zones: hasZones ? wizardZones : undefined,
                      areaMode: "auto",
                    });
                    const supported = compat.ok;
                    const isLeave = a.item.leaveDelay !== undefined;
                    const isStay = a.item.duration !== undefined;
                    const delaySupported = isLeave ? supportsLeaveDelay(activeType) : true;
                    const sensKind = supportsAlarmSensitivity(activeType, a.item.recipeId) ? a.item.recipeId : undefined;
                    const sensOptions = sensKind ? ALARM_SENSITIVITY_OPTIONS[sensKind] : undefined;
                    return (
                      <div key={a.item.label} className={`setup-alarm-row${a.enabled && supported ? " on" : ""}${!supported ? " disabled" : ""}`}>
                        <Tooltip title={!supported ? compat.reason : undefined}>
                          <Checkbox
                            checked={a.enabled && supported}
                            disabled={!supported}
                            onChange={(e) => {
                              const nextOn = e.target.checked;
                              setAlarms((list) =>
                                list.map((x, i) =>
                                  i === idx
                                    ? {
                                        ...x,
                                        enabled: nextOn,
                                        ...(nextOn && sensKind && !x.sensitivity
                                          ? { sensitivity: x.item.defaultSensitivity ?? DEFAULT_ALARM_SENSITIVITY }
                                          : {}),
                                      }
                                    : x,
                                ),
                              );
                            }}
                          />
                        </Tooltip>
                        <div className="setup-alarm-main">
                          <b>
                            {a.item.label}
                            {!supported && (
                              <Tag style={{ marginLeft: 8 }} color="default">
                                {compat.shortTag ?? "暂不可用"}
                              </Tag>
                            )}
                          </b>
                          <small>
                            {!supported
                              ? compat.reason
                              : `${a.item.desc}${isLeave && !delaySupported ? "（当前 13 型固件固定一离床即告警）" : ""}`}
                          </small>
                        </div>
                        {a.enabled && supported && (
                          <div className="setup-alarm-ctrl">
                            {sensOptions && (
                              <Space size={6}>
                                <span className="muted small">灵敏度</span>
                                <Radio.Group
                                  size="small"
                                  optionType="button"
                                  buttonStyle="solid"
                                  value={a.sensitivity ?? ""}
                                  onChange={(e) => {
                                    const val = e.target.value as AlarmSensitivity;
                                    const hit = sensOptions.find((o) => o.level === val);
                                    setAlarms((list) =>
                                      list.map((x, i) =>
                                        i === idx ? { ...x, sensitivity: val, deviceSeconds: hit?.seconds } : x,
                                      ),
                                    );
                                  }}
                                >
                                  {sensOptions.map((opt) => (
                                    <Radio.Button key={opt.level} value={opt.level}>
                                      {opt.label} {opt.seconds}s
                                    </Radio.Button>
                                  ))}
                                </Radio.Group>
                                {!a.sensitivity && a.deviceSeconds !== undefined && (
                                  <Tag color="warning" bordered={false} style={{ margin: 0 }}>
                                    当前 {a.deviceSeconds}s
                                  </Tag>
                                )}
                              </Space>
                            )}
                            {isLeave && delaySupported && (
                              <Space size={4}>
                                <span className="muted small">离开</span>
                                <InputNumber
                                  size="small"
                                  min={0}
                                  max={120}
                                  style={{ width: 64 }}
                                  value={a.minutes ?? 0}
                                  onChange={(v) =>
                                    setAlarms((list) =>
                                      list.map((x, i) => (i === idx ? { ...x, minutes: typeof v === "number" ? v : 0 } : x)),
                                    )
                                  }
                                />
                                <span className="muted small">分钟（0=立即）</span>
                              </Space>
                            )}
                            {isStay && (
                              <Space size={4}>
                                <span className="muted small">超过</span>
                                <InputNumber
                                  size="small"
                                  min={1}
                                  max={maxMinutes(activeType)}
                                  style={{ width: 64 }}
                                  value={a.minutes ?? a.item.duration}
                                  onChange={(v) =>
                                    setAlarms((list) =>
                                      list.map((x, i) => (i === idx ? { ...x, minutes: typeof v === "number" ? v : a.item.duration } : x)),
                                    )
                                  }
                                />
                                <span className="muted small">分钟</span>
                              </Space>
                            )}
                            {callable && (callCfg.mode === "master" || callCfg.mode === "phone") && (
                              <Checkbox
                                checked={!!a.callMaster}
                                onChange={(e) =>
                                  setAlarms((list) => list.map((x, i) => (i === idx ? { ...x, callMaster: e.target.checked } : x)))
                                }
                              >
                                <span className="small">同时呼叫</span>
                              </Checkbox>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {customScenes.length > 0 && (
                  <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div className="muted small">已附加的自定义告警（{customScenes.length} 条）：</div>
                    {customScenes.map((cs, idx) => {
                      const ctxErr = validateSceneContext(cs, activeType, {
                        workingType: wizardWorkingType,
                        zones: hasZones ? wizardZones : undefined,
                      }).find((x) => x.level === "error");
                      return (
                        <div key={`${cs.sceneName}-${idx}`} className={`setup-alarm-row${ctxErr ? " disabled" : " on"}`} style={{ justifyContent: "space-between" }}>
                          <div className="setup-alarm-main">
                            <b>
                              {cs.sceneName}
                              <Tag color="purple" bordered={false} style={{ marginLeft: 6 }}>自定义</Tag>
                              {ctxErr && (
                                <Tag color="warning" bordered={false} style={{ marginLeft: 4 }}>
                                  当前模式/区域不满足
                                </Tag>
                              )}
                            </b>
                            <small>{ctxErr ? ctxErr.text : describeScene(cs, { deviceType: activeType, zones: wizardZones })}</small>
                          </div>
                          <Button
                            size="small"
                            type="link"
                            danger
                            onClick={() => setCustomScenes((list) => list.filter((_, i) => i !== idx))}
                          >
                            移除
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="setup-card">
                <div className="setup-card-title">
                  <span>2. 紧急呼叫 / 电话提醒</span>
                  <small>{callable ? "自动分配云对讲 SIP 账号，无需手动配服务器" : ttsSupported ? "支持平台电话语音留言（TTS，空文案自动按平台标准格式补齐）" : "当前型号不支持语音通话"}</small>
                </div>
                {callable ? (
                  <Space direction="vertical" size={10} style={{ width: "100%" }}>
                    <Radio.Group
                      value={callCfg.mode}
                      onChange={(e) => {
                        const mode = e.target.value as CallSetupConfig["mode"];
                        setCallCfg((cur) => ({
                          ...cur,
                          mode,
                          master: mode === "master" ? cur.master ?? masters.find((m) => !!m.sipUserName) ?? masters[0] : undefined,
                        }));
                      }}
                      options={[
                        { value: "none", label: "暂不配置" },
                        { value: "master", label: `呼叫管理主机（${masters.length} 台可用）`, disabled: !masters.length },
                        { value: "phone", label: "拨打紧急手机号" },
                      ]}
                    />
                    {callCfg.mode === "master" && (
                      <div className="setup-field">
                        <label>选择所属管理主机（自动加入覆盖房间并下发通讯录）</label>
                        <Select
                          value={callCfg.master?.id}
                          placeholder="选择管理主机"
                          onChange={(id) => setCallCfg((cur) => ({ ...cur, master: masters.find((m) => m.id === id) }))}
                          options={masters.map((m) => ({
                            value: m.id,
                            label: `${m.deviceName || m.sn}${m.sipUserName ? ` · SIP ${m.sipUserName}` : "（未启用 SIP）"}`,
                            disabled: !m.sipUserName,
                          }))}
                        />
                      </div>
                    )}
                    {callCfg.mode === "phone" && (
                      <div className="setup-field">
                        <label>紧急联系人手机号（11 位，客户端自动补拨号前缀）</label>
                        <Input
                          className="mono"
                          style={{ maxWidth: 280 }}
                          maxLength={11}
                          value={callCfg.phone ?? ""}
                          onChange={(e) => setCallCfg((cur) => ({ ...cur, phone: e.target.value }))}
                          placeholder="例如 13800138000"
                        />
                      </div>
                    )}
                  </Space>
                ) : ttsSupported ? (
                  <Space direction="vertical" size={10} style={{ width: "100%" }}>
                    <Radio.Group
                      value={callCfg.mode}
                      onChange={(e) => setCallCfg((cur) => ({ ...cur, mode: e.target.value as CallSetupConfig["mode"] }))}
                      options={[
                        { value: "none", label: "暂不配置" },
                        { value: "tts", label: "配置告警语音留言电话（触发告警自动外呼播报）" },
                      ]}
                    />
                    {callCfg.mode === "tts" && (
                      <div className="setup-field">
                        <label>接收告警电话的手机号（11 位）</label>
                        <Input
                          className="mono"
                          style={{ maxWidth: 280 }}
                          maxLength={11}
                          value={callCfg.phone ?? ""}
                          onChange={(e) => setCallCfg((cur) => ({ ...cur, phone: e.target.value }))}
                          placeholder="例如 13800138000"
                        />
                        <span className="muted small">
                          若机构对应告警尚未配置留言文案，下发时自动按平台格式「{DEFAULT_TTS_TEMPLATE.replace("#AlertName#", "告警名称")}」补齐；已有文案自动保留。
                        </span>
                      </div>
                    )}
                    {callCfg.mode === "none" && hadExistingTts && (
                      <span className="muted small">下发后将清空本机语音留言电话（仅本机生效，不改动机构级告警留言开关）。</span>
                    )}
                  </Space>
                ) : (
                  <span className="muted small">该型号雷达无语音通话能力，告警会直接推送到客户端与平台告警中心。</span>
                )}
              </div>

              <div className="setup-card">
                <div className="setup-card-title">
                  <span>3. 顺便录入长者并办理入住（可选）</span>
                  <Switch
                    checked={memberCfg.enabled}
                    onChange={(enabled) => setMemberCfg((cur) => ({ ...cur, enabled }))}
                    checkedChildren="开启"
                    unCheckedChildren="跳过"
                  />
                </div>
                {existingResident && (
                  <div className="setup-hint" style={{ marginBottom: 8 }}>
                    提示：该房间当前已有长者「<b>{existingResident}</b>」入住，若为同一位长者则无需重复录入。
                  </div>
                )}
                {memberCfg.enabled ? (
                  <div className="setup-grid-2">
                    <div className="setup-field">
                      <label>
                        长者姓名<em>*</em>
                      </label>
                      <Input
                        value={memberCfg.realName}
                        onChange={(e) => setMemberCfg((cur) => ({ ...cur, realName: e.target.value }))}
                        placeholder="例如 张三"
                      />
                    </div>
                    <div className="setup-field">
                      <label>
                        手机号<em>*</em>
                      </label>
                      <Input
                        className="mono"
                        maxLength={11}
                        value={memberCfg.phoneNumber}
                        onChange={(e) => setMemberCfg((cur) => ({ ...cur, phoneNumber: e.target.value }))}
                        placeholder="11 位手机号（已建档会自动复用）"
                      />
                    </div>
                  </div>
                ) : (
                  <span className="muted small">跳过也可正常监测房间状态；后续随时可在「长者档案」办理入住。</span>
                )}
              </div>
            </>
          )}

          {/* ============ STEP 4: 全自动执行与实时验收 ============ */}
          {step === 4 && (
            <>
              <div className="setup-card" style={{ marginBottom: 14 }}>
                <div className="setup-card-title">
                  <span>{running ? "正在全自动执行配置…" : fatalError ? "配置中途中断" : result?.hasError ? "配置完成（部分项需重试）" : "一键自动配置已完成"}</span>
                  <span className="muted small">
                    {doneCount} / {tasks.length} 步
                  </span>
                </div>
                <Progress
                  percent={progressPct}
                  status={fatalError || result?.hasError ? "exception" : running ? "active" : "success"}
                  strokeColor={fatalError || result?.hasError ? undefined : "#3B4FD8"}
                />
              </div>

              <div className="setup-task-list">
                {tasks.map((t) => (
                  <div key={t.key} className={`setup-task ${t.status}`}>
                    <span className="setup-task-ic">
                      {t.status === "pending" && <ClockCircleOutlined />}
                      {t.status === "running" && <LoadingOutlined />}
                      {t.status === "ok" && <CheckCircleFilled />}
                      {t.status === "warn" && <ExclamationCircleFilled />}
                      {t.status === "error" && <CloseCircleFilled />}
                      {t.status === "skip" && <MinusCircleOutlined />}
                    </span>
                    <div className="setup-task-body">
                      <b>{t.title}</b>
                      {t.detail && <small>{t.detail}</small>}
                    </div>
                  </div>
                ))}
              </div>

              {fatalError && (
                <Alert
                  style={{ marginTop: 12 }}
                  type="error"
                  showIcon
                  message={`执行中断：${fatalError}`}
                  action={
                    <Button size="small" onClick={executePipeline}>
                      重试
                    </Button>
                  }
                />
              )}

              {result && !running && (
                <div className="setup-done-box">
                  <div className="setup-done-head">
                    <CheckCircleFilled style={{ fontSize: 20, color: "#1F9D55" }} />
                    <b>
                      「{result.roomName} · {result.deviceName}」配置就绪
                    </b>
                    {result.hasWarn && !result.hasError && (
                      <>
                        <Tag color="warning">含待补发项</Tag>
                        <Button size="small" onClick={executePipeline} icon={<ReloadOutlined />}>
                          重新下发
                        </Button>
                      </>
                    )}
                    {result.hasError && (
                      <Button size="small" onClick={executePipeline} icon={<ReloadOutlined />}>
                        重试失败项
                      </Button>
                    )}
                  </div>

                  {/* 实时检测验收条：人在房间走动即可立刻看到响应 */}
                  <div className="setup-live-strip">
                    <div>
                      <small>实时连接</small>
                      <b style={{ color: onlineState.online || live ? "#17794A" : "#8A8FA8" }}>
                        {onlineState.online || live ? "在线 · 数据正常" : "等待上线"}
                      </b>
                    </div>
                    <div>
                      <small>当前人员状态</small>
                      <b>
                        {live?.posture !== undefined
                          ? POSTURE[live.posture] ?? `姿态 ${live.posture}`
                          : live?.presence === 1
                            ? "有人"
                            : live?.presence === 0
                              ? "无人"
                              : "等待数据…"}
                      </b>
                    </div>
                    <div>
                      <small>实时人数</small>
                      <b>{live?.targets !== undefined ? `${live.targets} 人` : live?.presence === 0 ? "0 人" : "—"}</b>
                    </div>
                  </div>

                  <div className="setup-done-actions">
                    {onOpenMonitor && (
                      <Button
                        type="primary"
                        icon={<FundProjectionScreenOutlined />}
                        onClick={() => {
                          onClose();
                          onOpenMonitor(result.roomId);
                        }}
                      >
                        进入实时监控查看房间
                      </Button>
                    )}
                    {onOpenDevice && result.deviceId && (
                      <Button
                        icon={<SettingOutlined />}
                        onClick={() => {
                          onClose();
                          onOpenDevice(result.deviceId);
                        }}
                      >
                        查看设备详情
                      </Button>
                    )}
                    <Button icon={<PlusOutlined />} onClick={startNextRadar}>
                      继续配置下一台雷达
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="setup-footer">
          <div>
            {step > 0 && step < 4 && (
              <Button icon={<ArrowLeftOutlined />} onClick={() => setStep((n) => n - 1)}>
                上一步
              </Button>
            )}
          </div>
          <div className="setup-footer-right">
            {step < 4 && (
              <Button onClick={onClose} disabled={registering}>
                取消
              </Button>
            )}
            {step === 0 && (
              <Button type="primary" loading={registering} icon={<ArrowRightOutlined />} iconPosition="end" onClick={handleStep1Next}>
                下一步：配网与上线
              </Button>
            )}
            {step === 1 && (
              <Button
                type="primary"
                disabled={!onlineState.online && !skipOffline}
                icon={<ArrowRightOutlined />}
                iconPosition="end"
                onClick={() => setStep(2)}
              >
                {onlineState.online ? "设备已在线，去选场景模板" : "跳过联网，先去预配置"}
              </Button>
            )}
            {step === 2 && (
              <Button type="primary" icon={<ArrowRightOutlined />} iconPosition="end" onClick={handleStep3Next}>
                下一步：告警与入住
              </Button>
            )}
            {step === 3 && (
              <Button type="primary" icon={<ThunderboltOutlined />} onClick={handleStartExecute}>
                开始一键自动配置
              </Button>
            )}
            {step === 4 && !running && (
              <Button type="primary" onClick={onClose}>
                完成并关闭
              </Button>
            )}
          </div>
        </div>
      </div>
      <SceneBuilderModal
        open={customBuilderOpen}
        title="向一键配置附加自定义告警"
        deviceType={activeType}
        workingType={wizardWorkingType}
        zones={hasZones ? wizardZones : undefined}
        alertTypes={alertTypes}
        existingNames={[...alarms.filter((a) => a.enabled).map((a) => a.item.label), ...customScenes.map((c) => c.sceneName)]}
        okText="添加到配置清单"
        onCancel={() => setCustomBuilderOpen(false)}
        onSubmit={(scene) => {
          setCustomScenes((list) => [...list.filter((x) => x.sceneName !== scene.sceneName), scene]);
          setCustomBuilderOpen(false);
        }}
      />
    </Modal>
  );
}

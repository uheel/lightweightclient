import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bath,
  BedDouble,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Compass,
  Keyboard,
  List,
  Loader2,
  PhoneCall,
  QrCode,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sofa,
  TriangleAlert,
  Wifi,
} from "lucide-react";
import { deviceLink, isAbortError, platformNow, type RealtimeState, type Session } from "@radar/core/runtime";
import {
  createRadar,
  getDeviceReport,
  getRadars,
  supportsCall,
  WORKING_TYPE,
  type DeviceReport,
  type Radar,
} from "@radar/setup/api/device";
import { radarElements, type Room } from "@radar/setup/api/room";
import type { LayoutRange } from "@radar/setup/api/scene";
import type { Building, Floor } from "@radar/setup/api/space";
import {
  fetchRadarsCached,
  fetchRoomDesignCached,
  fetchSpacesCached,
  invalidateOrgData,
} from "../cache/dataCache";
import { evaluate } from "@radar/setup/devices/angle";
import { useLiveAngle } from "@radar/setup/hooks/useLiveAngle";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import { parseRadarQr, type ParsedRadarQr } from "@radar/setup/qr";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import { installAreaOf } from "@radar/setup/rooms/installArea";
import { modeOf, mountOf, zonesOf, type QlConfig } from "@radar/setup/rooms/qinglan";
import { maxMinutes } from "@radar/setup/scenes/plan";
import { checkRecipeCompatibility } from "@radar/setup/scenes/synthesizer";
import {
  initialTasks,
  runAutoSetup,
  type AlarmSelection,
  type CallSetupConfig,
  type SetupRunResult,
  type TaskKey,
  type TaskState,
} from "@radar/setup/setup/engine";
import {
  buildPresetConfig,
  enforceFixedSupervision,
  inferPreset,
  SCENE_PRESETS,
  type ScenePresetKey,
} from "@radar/setup/setup/presets";
import provisioningQr from "../assets/provisioning-qr.jpg";
import { hapticSuccess, isNativeMobile, nativeScanBarcode, playLevelOkTone, setBackButtonHandler } from "../native/bridge";
import { cacheDeviceBtInfo, loadInstallerPrefs } from "../storage/installerPrefs";
import { BottomSheet } from "../components/BottomSheet";
import { LiveVerifyCanvas } from "../components/LiveVerifyCanvas";
import { MockScannerSheet } from "../components/MockScannerSheet";
import { RoomPickerSheet } from "../components/RoomPickerSheet";
import { useToast } from "../components/Toast";

type WizardStep = "home" | 1 | 2 | 3 | 4;
type SizeTier = "small" | "standard" | "large";

const MOBILE_RE = /^1[3-9]\d{9}$/;

const ROOM_NAME_SUGGESTIONS: Record<ScenePresetKey, string[]> = {
  bedroom: ["主卧", "爸爸卧室", "妈妈卧室", "老人房"],
  bathroom: ["主卫", "客卫", "卫生间"],
  living: ["客厅", "餐厅", "活动室"],
};

const SIZE_MAP: Record<ScenePresetKey, Record<SizeTier, [number, number]>> = {
  bedroom: { small: [2.8, 3.4], standard: [3.6, 4.0], large: [4.2, 4.8] },
  bathroom: { small: [1.8, 2.0], standard: [2.2, 2.4], large: [2.6, 3.2] },
  living: { small: [3.4, 3.6], standard: [4.4, 4.0], large: [5.4, 4.6] },
};

const WALL_OPTIONS = [
  { value: 1 as const, label: "上墙" },
  { value: 3 as const, label: "下墙" },
  { value: 4 as const, label: "左墙" },
  { value: 2 as const, label: "右墙" },
];

const FRIENDLY_TASK_TITLES: Record<TaskKey, string> = {
  space: "准备房间",
  device: "绑定雷达设备",
  layout: "生成安全监测区",
  issue: "同步设置到雷达",
  scenes: "开启安全守护提醒",
  call: "设置紧急通知电话",
  member: "保存入住信息",
};

/** 极简红点进绿圈角度校准（隐藏 X/Y/Z 专业数字） */
function SimpleAngleTarget({
  sn,
  deviceType,
  deviceId,
  roomId,
  installType,
  online,
}: {
  sn: string;
  deviceType: number;
  deviceId?: string;
  roomId?: string;
  installType: 0 | 1;
  online: boolean;
}) {
  const toast = useToast();
  const prevOkRef = useRef(false);

  const { hb, loading, canContinuous, continuousDurationSec, continuousLeft, starting, liveCount, ackNote, startContinuous } = useLiveAngle({
    sn,
    deviceType,
    deviceId,
    roomId,
    active: !!sn,
    onNewSample: (sample) => {
      const ok = evaluate(sample, installType).grade === "ok";
      if (ok && !prevOkRef.current) {
        hapticSuccess();
        playLevelOkTone();
        toast("摆正啦！可以拧紧支架了", "ok");
      }
      prevOkRef.current = ok;
    },
  });

  const ev = hb ? evaluate(hb, installType) : undefined;
  const ax = ev?.axes.find((a) => a.k === "x");
  const ay = ev?.axes.find((a) => a.k === "y");
  const isOk = ev?.grade === "ok";

  const clampB = (v: number) => Math.max(-52, Math.min(52, v * 6));
  const bx = ax ? clampB(ax.dev) : 0;
  const by = ay ? clampB(ay.dev) : 0;
  const dotColor = isOk ? "var(--md-ok-dot)" : ev?.grade === "warn" ? "var(--md-warn-dot)" : "var(--md-error)";

  const simpleTip = (() => {
    if (!ev || !ax || !ay) return online ? "点下面按钮开始实时调角度，或轻轻晃动雷达" : "雷达连上网后会自动显示圆点位置";
    if (isOk) return "非常标准！可以拧紧支架，直接点「下一步」";
    const parts: string[] = [];
    if (installType === 1) {
      const pitch = 90 - ay.value;
      if (Math.abs(ay.dev) > ev.tol) parts.push(pitch > 22 ? "稍微往上抬一点" : "稍微往下压一点");
      if (Math.abs(ax.dev) > ev.tol) parts.push(ax.dev > 0 ? "稍微往左摆正" : "稍微往右摆正");
    } else {
      parts.push("请调平吸顶支架，让圆点走进绿色圆圈");
    }
    return parts.join(" · ") || "再微调一点就进绿圈啦";
  })();

  return (
    <div className="m-stack-section" style={{ textAlign: "center" }}>
      <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>摆正雷达角度</h3>
      <div className="small muted" style={{ marginBottom: 8 }}>
        把{isOk ? "绿点" : "暖橙圆点"}调进中心绿圈，震动一下即到位
      </div>

      <div style={{ display: "flex", justifyContent: "center", padding: "6px 0 10px" }}>
        <svg width={156} height={156} viewBox="-82 -82 164 164">
          <circle cx={0} cy={0} r={74} fill="var(--md-surface-low)" stroke="var(--md-outline-variant)" strokeWidth={2} />
          <circle cx={0} cy={0} r={26} fill={isOk ? "rgba(31,157,85,0.22)" : "rgba(31,157,85,0.10)"} stroke="var(--md-ok-dot)" strokeWidth={2.5} strokeDasharray={isOk ? undefined : "6 4"} />
          <line x1={-66} y1={0} x2={66} y2={0} stroke="var(--md-outline-variant)" strokeWidth={1.2} />
          <line x1={0} y1={-66} x2={0} y2={66} stroke="var(--md-outline-variant)" strokeWidth={1.2} />
          {ev ? (
            <circle cx={bx} cy={by} r={13} fill={dotColor} stroke="var(--md-surface-card)" strokeWidth={3} />
          ) : (
            <text x={0} y={5} textAnchor="middle" fontSize={12} fill="var(--md-on-surface-variant)">
              {loading ? "读取中…" : "等待信号"}
            </text>
          )}
        </svg>
      </div>

      <div
        className={isOk ? "m-info-banner" : ev ? "m-warn-banner" : "m-info-banner"}
        style={isOk ? { background: "var(--rc-online-bg)", color: "var(--rc-online-fg)", fontWeight: 600, marginBottom: 10 } : { marginBottom: 10, fontWeight: 500 }}
      >
        {simpleTip}
      </div>

      {canContinuous && (
        <button
          type="button"
          className={`m-btn m-btn-block ${continuousLeft ? "m-btn-soft" : "m-btn-primary"}`}
          disabled={starting}
          onClick={async () => {
            const res = await startContinuous();
            toast(res.ok ? "已开始实时检测，请慢慢调整支架" : res.message, res.ok ? "ok" : "err");
          }}
        >
          <RefreshCw size={15} className={continuousLeft || starting ? "spin" : undefined} />
          {starting
            ? "正在开启…"
            : continuousLeft
              ? `实时调角中 ${continuousLeft}秒${liveCount > 0 ? `（已更新 ${liveCount} 次）` : ""}`
              : `开始实时调角度（${continuousDurationSec}秒）`}
        </button>
      )}
      {ackNote && !isOk && <div className="small muted" style={{ marginTop: 6 }}>{ackNote}</div>}
    </div>
  );
}

/** 普通用户 / 家属 / 护理人员：AirPods 式步进卡栈 */
export function SimpleSetupTab({
  s,
  orgName,
  userInitial,
  rtState,
  onOpenProfile,
  onDockVisibleChange,
  externalDevice,
  onClearExternal,
  onGoRooms,
}: {
  s: Session;
  orgName: string;
  userInitial: string;
  rtState: RealtimeState;
  onOpenProfile: () => void;
  onDockVisibleChange?: (visible: boolean) => void;
  externalDevice?: Radar | null;
  onClearExternal?: () => void;
  onGoRooms?: () => void;
}) {
  const toast = useToast();
  const [step, setStep] = useState<WizardStep>("home");

  const [existingRadars, setExistingRadars] = useState<Radar[]>([]);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);

  // 设备与房间
  const [deviceMode, setDeviceMode] = useState<"new" | "existing">("new");
  const [activeDevice, setActiveDevice] = useState<Radar>();
  const [sn, setSn] = useState("");
  const [deviceType, setDeviceType] = useState<number>(6);
  const [roomMode, setRoomMode] = useState<"new" | "existing">("new");
  const [roomId, setRoomId] = useState<string>();
  const [roomName, setRoomName] = useState("");
  const [preset, setPreset] = useState<ScenePresetKey>("bedroom");
  const [sizeTier, setSizeTier] = useState<SizeTier>("standard");
  const [installType, setInstallType] = useState<0 | 1>(1);
  const [installDirection, setInstallDirection] = useState<1 | 2 | 3 | 4>(1);
  const [qlConfig, setQlConfig] = useState<QlConfig>(() =>
    buildPresetConfig({ preset: "bedroom", roomWidthM: 3.6, roomLongM: 4.0, installType: 1, installDirection: 1, installHeight: 2.2, workingType: 15 }),
  );

  // 联网、告警与电话
  const [onlineState, setOnlineState] = useState<{ online: boolean }>({ online: false });
  const [skipOffline, setSkipOffline] = useState(false);
  const [alarms, setAlarms] = useState<AlarmSelection[]>([]);
  const [removeDisabledAlarms, setRemoveDisabledAlarms] = useState(false);
  const [callable, setCallable] = useState(false);
  const [emergencyPhone, setEmergencyPhone] = useState("");

  // 执行状态
  const [registering, setRegistering] = useState(false);
  const [running, setRunning] = useState(false);
  const [tasks, setTasks] = useState<TaskState[]>([]);
  const [result, setResult] = useState<SetupRunResult>();
  const [fatalError, setFatalError] = useState<string>();

  // 弹层
  const [mockScanOpen, setMockScanOpen] = useState(false);
  const [pickDevOpen, setPickDevOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualSn, setManualSn] = useState("");
  const [roomPickerOpen, setRoomPickerOpen] = useState(false);

  const activeSn = (activeDevice?.sn || sn).trim();
  const activeType = activeDevice?.deviceType ?? deviceType;
  const hasZones = ZONE_TYPES.has(activeType);
  const [roomW, roomL] = SIZE_MAP[preset][sizeTier];
  const workingType: 7 | 15 = preset === "bedroom" ? 15 : 7;
  const installHeight = installType === 1 ? (preset === "living" ? 2.4 : 2.2) : 2.6;
  const simpleZones: LayoutRange[] | undefined = hasZones
    ? zonesOf(qlConfig).map((z) => ({ index: z.index, type: z.type, text: z.text, spaceType: z.spaceType }))
    : undefined;
  const simpleWorkingType = hasZones ? modeOf(qlConfig) : undefined;

  const liveMap = useLiveMap(step === 2 && activeSn ? [activeSn] : []);
  const live = activeSn ? liveMap[activeSn] : undefined;

  useEffect(() => {
    onDockVisibleChange?.(step === "home");
    return () => onDockVisibleChange?.(true);
  }, [step, onDockVisibleChange]);

  useEffect(() => {
    if (live) setOnlineState({ online: true });
  }, [live?.updatedAt]);

  async function loadOrgData() {
    const [rList, sp] = await Promise.all([
      fetchRadarsCached(s.orgId).catch(() => []),
      fetchSpacesCached(s.orgId).catch(() => ({ buildings: [] as Building[], floors: [] as Floor[], rooms: [] as Room[], beds: [] })),
    ]);
    setExistingRadars(rList.filter((d) => !d.isDisabled));
    setBuildings(sp.buildings);
    setFloors(sp.floors);
    setRooms(sp.rooms);
  }

  useEffect(() => {
    void loadOrgData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.orgId]);

  useEffect(() => {
    if (!externalDevice) return;
    openExisting(externalDevice);
    onClearExternal?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalDevice?.id]);

  // Android 返回键
  useEffect(() => {
    setBackButtonHandler(() => {
      if (roomPickerOpen) return setRoomPickerOpen(false), true;
      if (pickDevOpen) return setPickDevOpen(false), true;
      if (manualOpen) return setManualOpen(false), true;
      if (mockScanOpen) return setMockScanOpen(false), true;
      if (step === 1) return setStep("home"), true;
      if (step === 2) return setStep(1), true;
      if (step === 3) return setStep(2), true;
      return false;
    });
    return () => setBackButtonHandler(null);
  }, [roomPickerOpen, pickDevOpen, manualOpen, mockScanOpen, step]);

  useEffect(() => {
    let alive = true;
    supportsCall(activeType).then(
      (ok) => alive && setCallable(ok),
      () => alive && setCallable(false),
    );
    return () => {
      alive = false;
    };
  }, [activeType]);

  useEffect(() => {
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
  }, [preset, activeType, hasZones, workingType]);

  // Step 2 每 4 秒自动检测联网上线
  useEffect(() => {
    if (step !== 2 || !activeSn) return;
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
        setOnlineState({ online: link.online });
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
  }, [step, activeSn, activeType]);

  function openScanned(parsed: ParsedRadarQr) {
    setMockScanOpen(false);
    setManualOpen(false);
    cacheDeviceBtInfo(parsed.sn, { btName: parsed.btName, btMac: parsed.btMac, deviceType: parsed.inferredDeviceType });

    const exist = existingRadars.find((d) => d.sn.toLowerCase() === parsed.sn.toLowerCase());
    if (exist) {
      openExisting(exist);
      toast(`已识别到已有雷达`, "ok");
      return;
    }

    setDeviceMode("new");
    setActiveDevice(undefined);
    setSn(parsed.sn);
    setDeviceType(parsed.inferredDeviceType ?? loadInstallerPrefs().deviceType ?? 6);
    setRoomMode("new");
    setRoomId(undefined);
    setRoomName("");
    setPreset("bedroom");
    setSizeTier("standard");
    setInstallType(1);
    setInstallDirection(1);
    setOnlineState({ online: false });
    setSkipOffline(false);
    setEmergencyPhone("");
    setStep(1);
  }

  function openExisting(d: Radar) {
    setDeviceMode("existing");
    setActiveDevice(d);
    setSn(d.sn);
    setDeviceType(d.deviceType ?? 6);
    setOnlineState({ online: !!d.isOnline });
    setSkipOffline(false);
    setEmergencyPhone("");
    if (d.roomId) {
      const r = rooms.find((x) => x.id === d.roomId);
      setRoomMode("existing");
      setRoomId(d.roomId);
      setRoomName(r?.roomName || d.roomName || "");
      void hydrateRoom(d.roomId, d.sn, r);
    } else {
      setRoomMode("new");
      setRoomId(undefined);
      setRoomName("");
      setPreset("bedroom");
      setInstallType(1);
      setInstallDirection(1);
    }
    setStep(1);
  }

  async function hydrateRoom(rId: string, radarSn?: string, room?: Room) {
    try {
      const design = await fetchRoomDesignCached(s.orgId, rId);
      const el = radarElements(design).find((e) => (radarSn && e.sn?.toLowerCase() === radarSn.toLowerCase()) || !!e.qingLanConfig);
      if (el?.qingLanConfig) {
        const p = inferPreset(el.qingLanConfig, installAreaOf(el)?.type);
        setPreset(p);
        setInstallType(mountOf(el.qingLanConfig) === 0 ? 0 : 1);
        const dir = el.qingLanConfig.installDirection;
        if (dir && dir >= 1 && dir <= 4) setInstallDirection(dir as 1 | 2 | 3 | 4);
        if ((el.qingLanConfig.ranges ?? []).length > 0) setQlConfig(enforceFixedSupervision(el.qingLanConfig));
      } else if (room?.roomWidth && room.roomLong) {
        setSizeTier(room.roomWidth < 2.8 ? "small" : room.roomWidth > 4.0 ? "large" : "standard");
      }
    } catch {
      /* 忽略 */
    }
  }

  async function triggerScan() {
    if (!isNativeMobile()) {
      setMockScanOpen(true);
      return;
    }
    try {
      const parsed = await nativeScanBarcode();
      if (parsed) openScanned(parsed);
    } catch (e) {
      toast(e instanceof Error ? e.message : "扫码已取消或未开启相机权限", "warn");
    }
  }

  async function handleStep1Next() {
    if (roomMode === "new" && !roomName.trim()) {
      toast("请先给房间起个名字（如：爸爸卧室）", "warn");
      return;
    }
    if (roomMode === "existing" && !roomId) {
      toast("请选择一个房间，或直接输入新房名", "warn");
      return;
    }

    // 生成干净无错的默认区域配置
    const nextCfg = buildPresetConfig({
      preset,
      roomWidthM: roomW,
      roomLongM: roomL,
      installType,
      installDirection,
      installHeight,
      workingType,
    });
    setQlConfig(nextCfg);

    // 静默登记新设备，确保第 2 步能立刻检测连网与校准角度
    if (deviceMode === "new" && !activeDevice) {
      setRegistering(true);
      try {
        const finalName = `${roomName.trim() || activeSn.slice(-4)}雷达`;
        const createdId = await createRadar({
          sn: activeSn,
          deviceName: finalName,
          deviceType: activeType,
        });
        const list = await fetchRadarsCached(s.orgId, true).catch(() => []);
        const found = list.find((d) => d.sn.toLowerCase() === activeSn.toLowerCase());
        setActiveDevice(
          found ?? {
            id: typeof createdId === "string" ? createdId : "",
            sn: activeSn,
            deviceName: finalName,
            deviceType: activeType,
            orgId: s.orgId,
            orgName: s.orgName,
            isOnline: false,
            isDisabled: false,
          },
        );
        setDeviceMode("existing");
      } catch (e) {
        setRegistering(false);
        toast(`添加设备失败：${e instanceof Error ? e.message : String(e)}`, "err");
        return;
      } finally {
        setRegistering(false);
      }
    }

    setStep(2);
  }

  async function handleStartSetup() {
    const cleanPhone = emergencyPhone.trim();
    if (cleanPhone && !MOBILE_RE.test(cleanPhone)) {
      toast("请输入正确的 11 位手机号码，或留空跳过", "warn");
      return;
    }
    setStep(4);
    await executeSetup();
  }

  async function executeSetup() {
    const cleanPhone = emergencyPhone.trim();
    const callCfg: CallSetupConfig = !cleanPhone
      ? { mode: "none" }
      : callable
        ? { mode: "phone", phone: cleanPhone }
        : activeType === 13
          ? { mode: "tts", phone: cleanPhone }
          : { mode: "none" };

    // 静默选择默认楼栋与楼层（不打扰普通用户）
    const defaultB = buildings[0];
    const defaultF = defaultB ? floors.find((f) => f.buildingId === defaultB.id) : undefined;

    const plan = {
      orgId: s.orgId,
      deviceMode: activeDevice ? ("existing" as const) : deviceMode,
      existingDevice: activeDevice,
      sn: activeSn,
      deviceName: activeDevice?.deviceName || `${roomName.trim() || activeSn.slice(-4)}雷达`,
      deviceType: activeType,
      online: onlineState.online,
      roomMode,
      buildingId: roomMode === "new" ? defaultB?.id : rooms.find((r) => r.id === roomId)?.buildingId,
      floorId: roomMode === "new" ? defaultF?.id : rooms.find((r) => r.id === roomId)?.floorId,
      roomId,
      newBuildingName: "默认楼栋",
      newFloorName: "1楼",
      newRoomName: roomName.trim(),
      roomWidthM: roomW,
      roomLongM: roomL,
      createBedIfMissing: preset === "bedroom",
      preset,
      installArea: SCENE_PRESETS[preset].installArea,
      qlConfig: hasZones ? qlConfig : undefined,
      alarms,
      removeDisabledAlarms: deviceMode === "existing" ? removeDisabledAlarms : false,
      call: callCfg,
      member: { enabled: false, realName: "", phoneNumber: "" },
    };

    setRunning(true);
    setFatalError(undefined);
    setResult(undefined);
    setTasks(initialTasks(plan));
    try {
      const res = await runAutoSetup(plan, (next) => setTasks(next));
      invalidateOrgData(s.orgId, res.roomId);
      setResult(res);
      if (res.roomId) {
        setRoomMode("existing");
        setRoomId(res.roomId);
      }
      void loadOrgData();
    } catch (e) {
      setFatalError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  const stackDots = (curStep: 1 | 2 | 3 | 4) => (
    <div className="m-stack-dots" aria-label={`第 ${curStep} 步，共 4 步`}>
      {[1, 2, 3, 4].map((num) => (
        <span key={num} className={curStep === num ? "active" : curStep > num ? "done" : ""} />
      ))}
    </div>
  );

  const stackTop = (curStep: 1 | 2 | 3 | 4, subtitle: string) => (
    <div className="m-stack-top compact">
      <div className="m-stack-bar">
        <span>添加新雷达 · 步骤 {curStep} / 4</span>
        <button type="button" className="m-stack-exit" onClick={() => setStep("home")}>
          先退出
        </button>
      </div>
      <div className="m-stack-medallion-row">
        <div className="m-stack-medallion sm">
          {curStep === 1 ? <BedDouble size={20} /> : curStep === 2 ? <Compass size={20} /> : curStep === 3 ? <ShieldCheck size={20} /> : <CheckCircle2 size={20} />}
        </div>
        <div style={{ minWidth: 0 }}>
          <b>{subtitle}</b>
          <div className="mono" style={{ fontSize: 11, opacity: 0.72 }}>
            尾号 …{activeSn.slice(-6)} · {onlineState.online ? "已连网" : "待连网"}
          </div>
        </div>
      </div>
    </div>
  );

  // ==================== AirPods 式环境首页入口 ====================
  if (step === "home") {
    const rtOk = rtState === "connected";
    return (
      <div className="m-stack-wrap with-dock">
        <div className="m-stack-top">
          <div className="m-stack-bar">
            <span className="m-row" style={{ gap: 6 }}>
              <i className={`m-stack-rt${rtOk ? " ok" : ""}`} />
              <span>{orgName}</span>
            </span>
            <button type="button" className="m-avatar-btn dark" onClick={onOpenProfile} aria-label="个人与设置">
              {userInitial}
            </button>
          </div>
          <div className="m-stack-ambient">
            <div className="m-stack-medallion lg">
              <Radio size={30} />
            </div>
            <div className="m-stack-ambient-title">添加新雷达</div>
            <div className="m-stack-ambient-sub">对准机身背面二维码即可开始</div>
          </div>
        </div>

        <div className="m-stack-sheet">
          <div className="m-stack-handle" />
          <div className="m-stack-sheet-title">只需 4 步即可完成</div>
          <p className="m-stack-sheet-sub">跟着提示操作，无需懂专业参数</p>

          <button type="button" className="m-btn m-btn-primary m-btn-lg m-btn-block" onClick={() => void triggerScan()}>
            <QrCode size={20} /> 扫一扫添加雷达
          </button>

          <div className="m-stack-links">
            <button type="button" onClick={() => setPickDevOpen(true)}>
              <List size={15} /> 重新设置已装雷达
            </button>
            <button type="button" onClick={() => { setManualSn(""); setManualOpen(true); }}>
              <Keyboard size={15} /> 手动输入编号
            </button>
          </div>

          <div className="m-stack-steps-mini">
            {[
              ["1", "扫一扫"],
              ["2", "选房间"],
              ["3", "调角度"],
              ["4", "开守护"],
            ].map(([n, label]) => (
              <div key={n} className="m-stack-step-chip">
                <b>{n}</b>
                <span>{label}</span>
              </div>
            ))}
          </div>
        </div>

        <MockScannerSheet open={mockScanOpen} onClose={() => setMockScanOpen(false)} onResult={openScanned} />

        <BottomSheet open={pickDevOpen} title="选择要重新设置的雷达" onClose={() => setPickDevOpen(false)}>
          {existingRadars.length === 0 ? (
            <div className="small muted" style={{ textAlign: "center", padding: 24 }}>还没有已添加的雷达</div>
          ) : (
            existingRadars.map((d) => (
              <div
                key={d.id}
                className="m-dev-card"
                onClick={() => {
                  setPickDevOpen(false);
                  openExisting(d);
                }}
              >
                <div className="m-dev-top">
                  <div className="m-dev-name">
                    <span className={`m-status-dot${d.isOnline ? " online" : ""}`} />
                    <span>{d.roomName || d.deviceName || d.sn}</span>
                  </div>
                  <span className={`m-chip ${d.isOnline ? "ok" : ""}`}>{d.isOnline ? "在线" : "未连网"}</span>
                </div>
                <div className="m-dev-meta">
                  <span className="mono">编号尾号 …{d.sn.slice(-6)}</span>
                </div>
              </div>
            ))
          )}
        </BottomSheet>

        <BottomSheet open={manualOpen} title="手动输入雷达编号" onClose={() => setManualOpen(false)}>
          <div className="m-field">
            <div className="m-label">请照着机身标签输入编号</div>
            <input className="m-input mono" value={manualSn} onChange={(e) => setManualSn(e.target.value)} placeholder="如 01513CDC7570C50D" autoFocus />
          </div>
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-block"
            onClick={() => {
              const p = parseRadarQr(manualSn);
              if (!p) return toast("编号格式不对，请至少输入 6 位字母或数字", "warn");
              openScanned(p);
            }}
          >
            下一步
          </button>
        </BottomSheet>
      </div>
    );
  }

  // ==================== 第 1 步：选房间与挂法 ====================
  if (step === 1) {
    return (
      <div className="m-stack-wrap">
        {stackTop(1, "装在哪个房间？")}

        <div className="m-stack-sheet full">
          {stackDots(1)}
          <div className="m-stack-scroll">
            <div className="m-stack-section">
              <div className="m-stack-sec-head">这台雷达装在哪种房间？</div>
              <div className="m-grid-3">
                {([
                  ["bedroom", "卧室看床", "看在床/跌倒", BedDouble],
                  ["bathroom", "卫生间", "防滑倒/久坐", Bath],
                  ["living", "客厅", "防跌倒/活动", Sofa],
                ] as const).map(([key, title, sub, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    className={`m-big-choice${preset === key ? " active" : ""}`}
                    onClick={() => {
                      setPreset(key);
                      setInstallType(key === "bathroom" ? 0 : 1);
                    }}
                  >
                    <Icon size={24} />
                    <b>{title}</b>
                    <small>{sub}</small>
                  </button>
                ))}
              </div>
            </div>

            <div className="m-stack-section">
              <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <div className="m-stack-sec-head" style={{ margin: 0 }}>给这个房间起个名字</div>
                {rooms.length > 0 && (
                  <button
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm"
                    style={{ color: "var(--rc-primary)", padding: "0 4px", height: 24 }}
                    onClick={() => setRoomPickerOpen(true)}
                  >
                    选已有房间
                  </button>
                )}
              </div>
              <input
                className="m-input"
                value={roomName}
                onChange={(e) => {
                  setRoomMode("new");
                  setRoomId(undefined);
                  setRoomName(e.target.value);
                }}
                placeholder="例如：爸爸卧室 / 主卫"
              />
              <div className="m-quick-chips">
                {ROOM_NAME_SUGGESTIONS[preset].map((sug) => (
                  <button
                    key={sug}
                    type="button"
                    className={`m-quick-chip${roomName === sug ? " active" : ""}`}
                    onClick={() => {
                      setRoomMode("new");
                      setRoomId(undefined);
                      setRoomName(sug);
                    }}
                  >
                    {sug}
                  </button>
                ))}
              </div>
            </div>

            <div className="m-stack-section" style={{ borderBottom: "none" }}>
              <div className="m-stack-sec-head">雷达怎么安装的？</div>
              <div className="m-grid-2" style={{ marginBottom: installType === 1 ? 12 : 0 }}>
                <button
                  type="button"
                  className={`m-big-choice${installType === 1 ? " active" : ""}`}
                  onClick={() => setInstallType(1)}
                >
                  <b>挂在墙上</b>
                  <small>推荐卧室 / 客厅</small>
                </button>
                <button
                  type="button"
                  className={`m-big-choice${installType === 0 ? " active" : ""}`}
                  onClick={() => setInstallType(0)}
                >
                  <b>装在天花板</b>
                  <small>推荐卫生间</small>
                </button>
              </div>

              {installType === 1 && (
                <div style={{ marginBottom: 12 }}>
                  <div className="m-label">面向床/房间时，雷达挂在哪边墙？</div>
                  <div className="m-grid-4">
                    {WALL_OPTIONS.map((w) => (
                      <button
                        key={w.value}
                        type="button"
                        className={`m-dir-btn${installDirection === w.value ? " active" : ""}`}
                        onClick={() => setInstallDirection(w.value)}
                      >
                        {w.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="m-label">房间大概有多大？</div>
              <div className="m-seg">
                {([
                  ["small", "小房间"],
                  ["standard", "标准间"],
                  ["large", "大房间"],
                ] as const).map(([k, label]) => (
                  <button key={k} type="button" className={`m-seg-btn${sizeTier === k ? " active" : ""}`} onClick={() => setSizeTier(k)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="m-stack-footer">
            <button
              type="button"
              className="m-btn"
              style={{ width: "auto", minWidth: 90, padding: "0 14px", whiteSpace: "nowrap", flexShrink: 0 }}
              onClick={() => setStep("home")}
            >
              <ChevronLeft size={16} /> 返回
            </button>
            <button type="button" className="m-btn m-btn-primary m-btn-lg" style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap" }} disabled={registering} onClick={() => void handleStep1Next()}>
              {registering ? "准备中…" : "下一步：连网与调角"} <ArrowRight size={17} />
            </button>
          </div>
        </div>

        <RoomPickerSheet
          open={roomPickerOpen}
          onClose={() => setRoomPickerOpen(false)}
          buildings={buildings}
          floors={floors}
          rooms={rooms}
          selectedRoomId={roomId}
          onSelect={(r) => {
            setRoomMode("existing");
            setRoomId(r.id);
            setRoomName(r.roomName);
            void hydrateRoom(r.id, activeSn, r);
          }}
          onSwitchToNew={(sug) => {
            setRoomMode("new");
            setRoomId(undefined);
            if (sug) setRoomName(sug);
          }}
        />
      </div>
    );
  }

  // ==================== 第 2 步：连网检测 & 极简调角度 ====================
  if (step === 2) {
    return (
      <div className="m-stack-wrap">
        {stackTop(2, "连上网并摆正角度")}

        <div className="m-stack-sheet full">
          {stackDots(2)}
          <div className="m-stack-scroll">
            <div className="m-stack-section">
              <div className="m-row" style={{ gap: 10 }}>
                <div
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    background: onlineState.online ? "var(--rc-online-bg)" : "var(--rc-warn-bg)",
                    color: onlineState.online ? "var(--rc-online-fg)" : "var(--rc-warn-fg)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <Wifi size={20} />
                </div>
                <div style={{ flex: 1 }}>
                  <b style={{ fontSize: 15, display: "block" }}>
                    {onlineState.online ? "雷达已成功连上网！" : "正在等待雷达连上网…"}
                  </b>
                  <span className="small muted">
                    {onlineState.online ? "信号正常，摆正角度后点下一步" : "插电约 1 分钟自动上线（Wi-Fi 款请用微信扫码配网）"}
                  </span>
                </div>
              </div>

              {!onlineState.online && (
                <div style={{ marginTop: 12, textAlign: "center" }}>
                  <img
                    src={provisioningQr}
                    alt="雷达配网微信小程序码"
                    style={{ width: 148, height: 148, borderRadius: 14, border: "1px solid var(--rc-border)" }}
                  />
                  <div className="small muted" style={{ marginTop: 6, marginBottom: 10 }}>
                    长按保存或用微信扫一扫输入家里 2.4G Wi-Fi
                  </div>
                  <label className="m-row small" style={{ justifyContent: "center", gap: 6, cursor: "pointer" }}>
                    <input type="checkbox" checked={skipOffline} onChange={(e) => setSkipOffline(e.target.checked)} />
                    雷达暂未通电？先跳过并预设置
                  </label>
                </div>
              )}
            </div>

            <SimpleAngleTarget
              sn={activeSn}
              deviceType={activeType}
              deviceId={activeDevice?.id}
              roomId={roomId ?? activeDevice?.roomId}
              installType={installType}
              online={onlineState.online}
            />
          </div>

          <div className="m-stack-footer">
            <button
              type="button"
              className="m-btn"
              style={{ width: "auto", minWidth: 96, padding: "0 14px", whiteSpace: "nowrap", flexShrink: 0 }}
              onClick={() => setStep(1)}
            >
              <ArrowLeft size={16} /> 上一步
            </button>
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-lg"
              style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap" }}
              disabled={!onlineState.online && !skipOffline}
              onClick={() => setStep(3)}
            >
              下一步：安全提醒 <ArrowRight size={17} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==================== 第 3 步：确认守护提醒 & 一键完成 ====================
  if (step === 3) {
    return (
      <div className="m-stack-wrap">
        {stackTop(3, "确认守护提醒")}

        <div className="m-stack-sheet full">
          {stackDots(3)}
          <div className="m-stack-scroll">
            <div className="m-stack-summary">
              <span>房间：<b>{roomName}</b></span>
              <span>场景：<b>{SCENE_PRESETS[preset].title}</b></span>
              <span>装法：<b>{installType === 1 ? "挂墙" : "吸顶"}</b></span>
              {hasZones && simpleWorkingType !== undefined && (
                <span>模式：<b>{WORKING_TYPE[simpleWorkingType] ?? simpleWorkingType}</b></span>
              )}
            </div>

            <div className="m-stack-section">
              <div className="m-stack-sec-head" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <ShieldCheck size={17} color="var(--md-primary)" /> 为您开启以下安全守护
              </div>
              {alarms.map((a, idx) => {
                const compat = checkRecipeCompatibility(a.item.recipeId, {
                  deviceType: activeType,
                  workingType: simpleWorkingType,
                  zones: simpleZones,
                  areaMode: "auto",
                });
                const supported = compat.ok;
                const rowDisabled = !a.enabled && !supported;
                const incompatWhileOn = a.enabled && !supported;
                return (
                  <div key={a.item.label} className="m-list-item" style={{ opacity: rowDisabled ? 0.56 : 1 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="m-row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <b style={{ fontSize: 14 }}>{a.item.label}</b>
                        {!supported && (
                          <span className={`m-chip ${incompatWhileOn ? "warn" : ""}`}>
                            {compat.shortTag ?? "暂不可用"}
                          </span>
                        )}
                      </div>
                      <div className="small muted" style={incompatWhileOn ? { color: "var(--md-warn-fg)" } : undefined}>
                        {!supported ? compat.reason : a.item.desc}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={rowDisabled}
                      className={`m-switch${a.enabled && supported ? " on" : ""}`}
                      style={{ opacity: rowDisabled ? 0.4 : 1, flexShrink: 0 }}
                      onClick={() => {
                        if (!a.enabled && !supported) {
                          toast(compat.reason || "当前模式或区域不支持此告警", "warn");
                          return;
                        }
                        setAlarms((list) => list.map((x, i) => (i === idx ? { ...x, enabled: !x.enabled } : x)));
                      }}
                      aria-label={a.item.label}
                    />
                  </div>
                );
              })}
              {deviceMode === "existing" && (
                <div className="m-list-item">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <b style={{ fontSize: 13 }}>同步移除已关闭的旧告警</b>
                    <div className="small muted">开启后，上方关闭的规则会从设备上删除</div>
                  </div>
                  <button
                    type="button"
                    className={`m-switch${removeDisabledAlarms ? " on" : ""}`}
                    onClick={() => setRemoveDisabledAlarms((v) => !v)}
                    aria-label="同步移除已关闭的旧告警"
                  />
                </div>
              )}
            </div>

            {(callable || activeType === 13) && (
              <div className="m-stack-section" style={{ borderBottom: "none" }}>
                <div className="m-stack-sec-head" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <PhoneCall size={16} color="var(--md-primary)" /> 紧急告警通知电话（选填）
                </div>
                <input
                  className="m-input mono"
                  inputMode="tel"
                  maxLength={11}
                  value={emergencyPhone}
                  onChange={(e) => setEmergencyPhone(e.target.value)}
                  placeholder="填写家人手机号，发生跌倒时自动通知"
                />
                <div className="small muted" style={{ marginTop: 6 }}>
                  不填也没关系，告警仍会第一时间推送到手机消息里。
                </div>
              </div>
            )}
          </div>

          <div className="m-stack-footer">
            <button
              type="button"
              className="m-btn"
              style={{ width: "auto", minWidth: 96, padding: "0 14px", whiteSpace: "nowrap", flexShrink: 0 }}
              onClick={() => setStep(2)}
            >
              <ArrowLeft size={16} /> 上一步
            </button>
            <button type="button" className="m-btn m-btn-primary m-btn-lg" style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap" }} onClick={() => void handleStartSetup()}>
              一键完成配置
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==================== 第 4 步：执行进度 & 小蓝点走动验收 ====================
  const doneCount = tasks.filter((t) => t.status === "ok" || t.status === "warn" || t.status === "skip").length;
  const pct = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;
  const hasErr = !!fatalError || !!result?.hasError;

  return (
    <div className="m-stack-wrap">
      {stackTop(4, running ? "正在自动配置…" : hasErr ? "有步骤需要重试" : "已开启安全守护！")}

      <div className="m-stack-sheet full">
        {stackDots(4)}
        <div className="m-stack-scroll">
          <div className="m-stack-section">
            <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <b style={{ fontSize: 15 }}>{running ? "正在帮您自动设置…" : hasErr ? "部分步骤需要重试" : "设置完成，已开始守护！"}</b>
              <span className="m-chip ok">{doneCount} / {tasks.length}</span>
            </div>
            <div className="m-progress">
              <i className={hasErr ? "err" : !running ? "ok" : ""} style={{ width: `${pct}%` }} />
            </div>
          </div>

          <div className="m-stack-section">
            {tasks.map((t) => (
              <div key={t.key} className={`m-task-item ${t.status}`}>
                <div style={{ marginTop: 1, flexShrink: 0 }}>
                  {t.status === "pending" && <Clock size={17} color="var(--md-outline)" />}
                  {t.status === "running" && <Loader2 size={17} color="var(--md-primary)" className="spin" />}
                  {t.status === "ok" && <CheckCircle2 size={17} color="var(--md-ok-dot)" />}
                  {t.status === "warn" && <TriangleAlert size={17} color="var(--md-warn-dot)" />}
                  {t.status === "error" && <AlertCircle size={17} color="var(--md-error)" />}
                </div>
                <div className="m-task-body">
                  <b>{FRIENDLY_TASK_TITLES[t.key] ?? t.title}</b>
                  {t.detail && <small>{t.detail}</small>}
                </div>
              </div>
            ))}
          </div>

          {!running && (hasErr || result?.hasWarn) && (
            <button type="button" className="m-btn m-btn-soft m-btn-block" style={{ margin: "12px 0" }} onClick={() => void executeSetup()}>
              <RefreshCw size={15} /> {hasErr ? "重试失败步骤" : "再试一次"}
            </button>
          )}

          {!running && result && (
            <div className="m-stack-section" style={{ borderBottom: "none" }}>
              <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <b style={{ fontSize: 15 }}>走动试一下</b>
                <span className="m-chip ok">{result.roomName}</span>
              </div>
              <LiveVerifyCanvas sn={activeSn} roomWidthM={roomW} roomLongM={roomL} config={hasZones ? qlConfig : undefined} />
            </div>
          )}
        </div>

        {!running && (
          <div className="m-stack-footer">
            <button type="button" className="m-btn" style={{ flex: 1 }} onClick={() => setStep("home")}>
              再装一台
            </button>
            <button
              type="button"
              className="m-btn m-btn-primary"
              style={{ flex: 1.4 }}
              onClick={() => (onGoRooms ? onGoRooms() : setStep("home"))}
            >
              查看房间状态
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

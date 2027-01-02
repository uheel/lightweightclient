import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Bluetooth,
  BluetoothSearching,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  QrCode,
  Radio,
  RefreshCw,
  Settings2,
  Stethoscope,
  Wifi,
} from "lucide-react";
import { deviceLink, isAbortError, platformNow } from "@radar/core/runtime";
import { getDeviceReport, getRadars, type DeviceReport } from "@radar/setup/api/device";
import type { ParsedBleQr } from "@radar/setup/qr";
import {
  checkProvisioningPreflight,
  diagnoseBleFailure,
  diagnoseNetworkConnectFailure,
  EAP_METHOD_OPTIONS,
  getBleProvisioningAdapter,
  getBuiltInOfficialMqtt,
  includeChinese,
  inferDefaultMqttConfig,
  MQTT_PRESET_OPTIONS,
  parseWifiCapabilities,
  PHASE2_METHOD_OPTIONS,
  validateWifiPassword,
  WIFI_SECURITY_OPTIONS,
  type BleAdapterStatus,
  type BleFailureDiagnosis,
  type DiagnosticQuickFix,
  type EapMethod,
  type MqttPresetId,
  type MqttProvisioningConfig,
  type NearbyBleDevice,
  type NearbyWifiNetwork,
  type Phase2Method,
  type ProvisioningDiagnosticItem,
  type ProvisioningProgressEvent,
  type TcpProbeResult,
  type WifiCredentials,
  type WifiSecurityType,
} from "@radar/setup/provisioning";
import { hapticLight, hapticSuccess, isNativeMobile, nativeScanBleQr, playLevelOkTone } from "../native/bridge";
import {
  cacheDeviceBtInfo,
  getCachedBtInfo,
  loadInstallerPrefs,
  saveMqttPrefs,
  saveWifiProfile,
  type SavedWifiProfile,
} from "../storage/installerPrefs";
import { BottomSheet } from "./BottomSheet";
import { MockScannerSheet } from "./MockScannerSheet";
import { useToast } from "./Toast";

type RunPhase = "idle" | "running" | "done" | "error";
type VisibleMqttPresetId = "official" | "custom";

const VISIBLE_MQTT_PRESETS = MQTT_PRESET_OPTIONS.filter(
  (opt): opt is (typeof MQTT_PRESET_OPTIONS)[number] & { id: VisibleMqttPresetId } =>
    opt.id === "official" || opt.id === "custom",
);

interface PacketLogItem {
  key: string;
  label: string;
  status: "pending" | "success" | "error";
  rawLine?: string;
}

const PHASE2_LABELS: Record<Phase2Method, string> = {
  "": "无",
  "auth=MSCHAPV2": "MSCHAPV2",
  "auth=GTC": "GTC",
  "auth=PAP": "PAP",
  "auth=CHAP": "CHAP",
};

function rssiLabel(rssi?: number): string {
  if (typeof rssi !== "number" || !Number.isFinite(rssi)) return "";
  if (rssi >= -60) return `强 ${rssi}dBm`;
  if (rssi >= -78) return `中 ${rssi}dBm`;
  return `弱 ${rssi}dBm`;
}

const NETWORK_WAIT_SECONDS = 60;
const STANDALONE_CHECK_SECONDS = 45;
const WIFI_LOCATION_DISCLOSURE_KEY = "RC_WIFI_LOC_DISCLOSED_V1";

export function ProvisioningSheet({
  open,
  onClose,
  sn = "",
  deviceType,
  online = false,
  btName,
  btMac,
  onBtTargetChange,
  skipOffline = false,
  onToggleSkipOffline,
  serverUrl,
  snRegistered,
  justAdded = false,
  onOnlineDetected,
}: {
  open: boolean;
  onClose: () => void;
  sn?: string;
  deviceType?: number;
  online?: boolean;
  btName?: string;
  btMac?: string;
  onBtTargetChange?: (info: { btName?: string; btMac?: string }) => void;
  skipOffline?: boolean;
  onToggleSkipOffline?: (v: boolean) => void;
  serverUrl?: string;
  snRegistered?: boolean;
  justAdded?: boolean;
  onOnlineDetected?: () => void;
}) {
  const toast = useToast();
  const adapter = getBleProvisioningAdapter();
  const pwdInputRef = useRef<HTMLInputElement>(null);

  const [bleStatus, setBleStatus] = useState<BleAdapterStatus>({
    supported: false,
    bluetoothEnabled: false,
    permissionsGranted: false,
  });

  // 目标蓝牙设备（优先使用扫码/props 传入，其次读本地缓存，也可现场扫码或扫描选中）
  const [targetBtName, setTargetBtName] = useState<string | undefined>(btName);
  const [targetBtMac, setTargetBtMac] = useState<string | undefined>(btMac);
  const [scannedSn, setScannedSn] = useState("");
  const [scannedDeviceType, setScannedDeviceType] = useState<number | undefined>(undefined);
  const [targetSource, setTargetSource] = useState<"initial" | "qr" | "ble_scan" | null>(null);
  const [mockScanOpen, setMockScanOpen] = useState(false);
  const [scanningQr, setScanningQr] = useState(false);

  const effectiveSn = sn || scannedSn;
  const effectiveDeviceType = deviceType ?? scannedDeviceType;

  // 附近蓝牙扫描
  const [bleScanOpen, setBleScanOpen] = useState(false);
  const [scanningBle, setScanningBle] = useState(false);
  const [showAllBle, setShowAllBle] = useState(false);
  const [nearbyBle, setNearbyBle] = useState<NearbyBleDevice[]>([]);
  const stopBleScanRef = useRef<(() => Promise<void>) | null>(null);

  // 附近 Wi-Fi 扫描
  const [wifiPickerOpen, setWifiPickerOpen] = useState(false);
  const [loadingWifi, setLoadingWifi] = useState(false);
  const [nearbyWifis, setNearbyWifis] = useState<NearbyWifiNetwork[]>([]);
  const [wifiLocDisclosureOpen, setWifiLocDisclosureOpen] = useState(false);

  // Wi-Fi 表单
  const [savedProfiles, setSavedProfiles] = useState<SavedWifiProfile[]>(() => loadInstallerPrefs().wifiProfiles);
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [security, setSecurity] = useState<WifiSecurityType>("WPA2-个人");
  const [eapMethod, setEapMethod] = useState<EapMethod>("PEAP");
  const [phase2Method, setPhase2Method] = useState<Phase2Method>("auth=MSCHAPV2");
  const [identity, setIdentity] = useState("");
  const [anonymousIdentity, setAnonymousIdentity] = useState("");

  // 高级网络设置（MQTT & 静态 IP）
  const [advOpen, setAdvOpen] = useState(false);
  const [mqttPreset, setMqttPreset] = useState<VisibleMqttPresetId>("official");
  const [mqttServer, setMqttServer] = useState("mqtt.igoodlife.com");
  const [mqttPort, setMqttPort] = useState("1883");
  const [mqttKeepAlive, setMqttKeepAlive] = useState("60");
  const [mqttUser, setMqttUser] = useState("");
  const [mqttPass, setMqttPass] = useState("");
  const [showMqttPass, setShowMqttPass] = useState(false);

  const [dhcpEnabled, setDhcpEnabled] = useState(true);
  const [localIp, setLocalIp] = useState("");
  const [localNetmask, setLocalNetmask] = useState("255.255.255.0");
  const [localGateway, setLocalGateway] = useState("");
  const [localDns, setLocalDns] = useState("");

  // 执行进度与诊断状态
  const [phase, setPhase] = useState<RunPhase>("idle");
  const [statusText, setStatusText] = useState("");
  const [progress, setProgress] = useState<{ current: number; total: number }>({ current: 0, total: 0 });
  const [packetLogs, setPacketLogs] = useState<PacketLogItem[]>([]);
  const [errorMsg, setErrorMsg] = useState("");
  const [bleFailureDiag, setBleFailureDiag] = useState<BleFailureDiagnosis | null>(null);
  const [waitSecondsLeft, setWaitSecondsLeft] = useState(NETWORK_WAIT_SECONDS);
  const [polledOnline, setPolledOnline] = useState(false);
  const [detectedRegistered, setDetectedRegistered] = useState<boolean | undefined>(snRegistered);
  const [diagRunning, setDiagRunning] = useState(false);
  const [netDiagnostics, setNetDiagnostics] = useState<ProvisioningDiagnosticItem[] | null>(null);
  const [probeSummary, setProbeSummary] = useState<{
    mqttProbe?: TcpProbeResult;
    bleReappeared?: boolean;
    bleProbeDone?: boolean;
  }>({});

  const abortRef = useRef<AbortController | null>(null);
  const prevOnlineRef = useRef(online);
  const wasOpenRef = useRef(false);
  const prevSnRef = useRef(sn);
  const provisionedAtRef = useRef<number>(0);
  const wasOnlineBeforeRunRef = useRef(false);
  const lastWifiRef = useRef<WifiCredentials | null>(null);
  const lastUnmatchedRepliesRef = useRef<string[] | undefined>(undefined);
  const diagSeqRef = useRef(0);

  const effectiveOnline = phase === "done" && wasOnlineBeforeRunRef.current ? polledOnline : online || polledOnline;

  // 打开抽屉或外部 sn 切换时初始化目标蓝牙、历史 Wi-Fi 与默认 MQTT（避免回调回填 btName/btMac 触发整表重置）
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setMockScanOpen(false);
      void stopBleScan();
      abortRef.current?.abort();
      abortRef.current = null;
      return;
    }

    const opening = !wasOpenRef.current;
    const snChanged = prevSnRef.current !== sn;
    wasOpenRef.current = true;
    prevSnRef.current = sn;
    if (!opening && !snChanged) return;

    const prefs = loadInstallerPrefs();
    setSavedProfiles(prefs.wifiProfiles);

    const cached = getCachedBtInfo(sn);
    const resolvedName = btName || cached?.btName;
    const resolvedMac = btMac || cached?.btMac;
    setTargetBtName(resolvedName);
    setTargetBtMac(resolvedMac);
    setScannedSn("");
    setScannedDeviceType(undefined);
    setTargetSource(resolvedName || resolvedMac ? "initial" : null);
    setMockScanOpen(false);

    // 预填最近使用过的 Wi-Fi（如果当前表单为空）
    if (!ssid && prefs.wifiProfiles.length > 0) {
      applyWifiProfile(prefs.wifiProfiles[0]!);
    }

    // 初始化 MQTT 配置：优先恢复上次保存，否则按当前登录平台自动推断（仅展示固德来官方 / 自定义内网）
    if (prefs.mqttPrefs) {
      const m = prefs.mqttPrefs;
      if (m.presetId === "official") {
        setMqttPreset("official");
        setMqttServer("mqtt.igoodlife.com");
        setMqttPort("1883");
        setMqttKeepAlive("60");
      } else {
        const legacyOpt = MQTT_PRESET_OPTIONS.find((x) => x.id === m.presetId);
        setMqttPreset("custom");
        setMqttServer(m.server || legacyOpt?.server || "");
        setMqttPort(String(m.port || legacyOpt?.port || 1883));
        setMqttKeepAlive(String(m.keepAlive || legacyOpt?.keepAlive || 60));
        setMqttUser(m.username ?? "");
        setMqttPass(m.password ?? "");
      }
    } else {
      const inferred = inferDefaultMqttConfig(serverUrl);
      const isOfficial = !inferred.presetId || inferred.presetId === "official";
      setMqttPreset(isOfficial ? "official" : "custom");
      setMqttServer(inferred.server);
      setMqttPort(String(inferred.port));
      setMqttKeepAlive(String(inferred.keepAlive ?? 60));
      setMqttUser(inferred.isBuiltIn ? "" : (inferred.username ?? ""));
      setMqttPass(inferred.isBuiltIn ? "" : (inferred.password ?? ""));
    }

    setPhase("idle");
    setErrorMsg("");
    setBleFailureDiag(null);
    setNetDiagnostics(null);
    setProbeSummary({});
    setDiagRunning(false);
    setPolledOnline(false);
    setDetectedRegistered(snRegistered);
    setWaitSecondsLeft(sn ? NETWORK_WAIT_SECONDS : STANDALONE_CHECK_SECONDS);
    setPacketLogs([]);
    setProgress({ current: 0, total: 0 });
    setStatusText("");
    setWifiPickerOpen(false);
    setBleScanOpen(false);
    wasOnlineBeforeRunRef.current = false;
    lastUnmatchedRepliesRef.current = undefined;
    diagSeqRef.current++;

    void refreshBleStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sn, serverUrl, snRegistered]);

  // 外部异步补齐 btName/btMac 时仅在本地为空时同步，避免覆盖已扫码/已选中的目标或重置表单
  useEffect(() => {
    if (!open) return;
    if (btName) setTargetBtName((cur) => cur || btName);
    if (btMac) setTargetBtMac((cur) => cur || btMac);
    if (btName || btMac) {
      setTargetSource((cur) => cur ?? "initial");
    }
  }, [open, btName, btMac]);

  // 监听设备上线：配网完成后一旦检测到上线，给出震动与提示音反馈
  useEffect(() => {
    if (open && effectiveOnline && !prevOnlineRef.current && phase === "done") {
      hapticSuccess(true);
      playLevelOkTone(true);
      setNetDiagnostics(null);
      toast(`设备 ${effectiveSn} 已成功连网在线！`, "ok");
      onOnlineDetected?.();
    }
    prevOnlineRef.current = effectiveOnline;
  }, [open, effectiveOnline, phase, effectiveSn, toast, onOnlineDetected]);

  // 阶段 3：下发完成后自带 4 秒在线检测（补齐 DevicesTab 入口未轮询与重配网确认问题）
  useEffect(() => {
    if (!open || phase !== "done" || !effectiveSn || effectiveOnline) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const checkOnline = async () => {
      try {
        const [rep, list] = await Promise.all([
          getDeviceReport(effectiveSn, effectiveDeviceType, undefined, { signal: ac.signal, priority: "high" }).catch(
            () => ({} as DeviceReport),
          ),
          getRadars({ signal: ac.signal, priority: "low" }).catch(() => []),
        ]);
        if (ac.signal.aborted) return;
        const dev = list.find((x) => x.sn.toLowerCase() === effectiveSn.toLowerCase());
        if (list.length > 0 || snRegistered !== undefined) {
          setDetectedRegistered(dev ? true : (snRegistered ?? false));
        }
        const link = deviceLink({ lastReportAt: rep.lastReportAt, platformOnline: dev?.isOnline, now: platformNow() });
        const freshAfterProvision =
          typeof rep.lastReportAt === "number" && rep.lastReportAt >= provisionedAtRef.current - 5_000;
        const confirmedOnline = wasOnlineBeforeRunRef.current ? freshAfterProvision : link.online || freshAfterProvision;
        if (confirmedOnline) {
          setPolledOnline(true);
          return;
        }
      } catch (e) {
        if (ac.signal.aborted || isAbortError(e)) return;
      }
      if (!ac.signal.aborted) {
        timer = setTimeout(checkOnline, 4000);
      }
    };

    const initialTimer = setTimeout(checkOnline, 4000);
    return () => {
      ac.abort();
      clearTimeout(initialTimer);
      if (timer) clearTimeout(timer);
    };
  }, [open, phase, effectiveSn, effectiveDeviceType, effectiveOnline, snRegistered]);

  // 阶段 3：60s（独立入口 45s）联网等待倒计时；超时后自动执行多信号连网原因诊断
  useEffect(() => {
    if (!open || phase !== "done" || effectiveOnline) return;
    if (waitSecondsLeft <= 0) {
      if (!netDiagnostics && !diagRunning) {
        void runNetworkDiagnostics();
      }
      return;
    }
    const timer = setTimeout(() => {
      setWaitSecondsLeft((sec) => Math.max(0, sec - 1));
    }, 1000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, phase, effectiveOnline, waitSecondsLeft, netDiagnostics, diagRunning]);

  useEffect(() => {
    return () => {
      void stopBleScan();
      abortRef.current?.abort();
    };
  }, []);

  async function refreshBleStatus() {
    if (!adapter) {
      setBleStatus({ supported: false, bluetoothEnabled: false, permissionsGranted: false });
      return;
    }
    if (adapter.getStatus) {
      const st = await adapter.getStatus().catch(() => ({
        supported: false,
        bluetoothEnabled: false,
        permissionsGranted: false,
      }));
      setBleStatus(st);
    } else {
      const ok = await adapter.isSupported().catch(() => false);
      setBleStatus({ supported: ok, bluetoothEnabled: ok, permissionsGranted: ok });
    }
  }

  function applyWifiProfile(p: SavedWifiProfile) {
    setSsid(p.ssid);
    setPassword(p.password);
    setSecurity(p.security ?? "WPA2-个人");
    setDhcpEnabled(p.dhcpEnabled !== false);
    setLocalIp(p.localIp ?? "");
    setLocalNetmask(p.localNetmask || "255.255.255.0");
    setLocalGateway(p.localGateway ?? "");
    setLocalDns(p.localDns ?? "");
    setEapMethod(p.eapMethod ?? "PEAP");
    setPhase2Method(p.phase2Method ?? "auth=MSCHAPV2");
    setIdentity(p.identity ?? "");
    setAnonymousIdentity(p.anonymousIdentity ?? "");
  }

  function selectMqttPreset(id: VisibleMqttPresetId) {
    setMqttPreset(id);
    if (id === "official") {
      setMqttServer("mqtt.igoodlife.com");
      setMqttPort("1883");
      setMqttKeepAlive("60");
      return;
    }
    if (!mqttServer || mqttServer === "mqtt.igoodlife.com") {
      const inferred = inferDefaultMqttConfig(serverUrl);
      setMqttServer(inferred.presetId && inferred.presetId !== "official" ? inferred.server : "");
    }
    if (!mqttPort) setMqttPort("1883");
    if (!mqttKeepAlive) setMqttKeepAlive("60");
  }

  async function stopBleScan() {
    const fn = stopBleScanRef.current;
    stopBleScanRef.current = null;
    if (fn) {
      await fn().catch(() => {});
    }
    setScanningBle(false);
  }

  async function startBleScan(overrideShowAll?: boolean) {
    const useAll = overrideShowAll ?? showAllBle;
    if (!adapter?.scanNearbyDevices) {
      toast("请在 Android 手机 App 中使用附近蓝牙扫描", "warn");
      return;
    }
    await stopBleScan();
    setBleScanOpen(true);
    setNearbyBle([]);
    setScanningBle(true);
    try {
      const stop = await adapter.scanNearbyDevices(
        (dev) => {
          setNearbyBle((prev) => {
            const idx = prev.findIndex((x) => x.id.toUpperCase() === dev.id.toUpperCase());
            const next = idx >= 0 ? prev.map((x, i) => (i === idx ? { ...x, ...dev } : x)) : [...prev, dev];
            return next.sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
          });
        },
        {
          timeoutMs: 20_000,
          showAll: useAll,
          onStopped: () => {
            stopBleScanRef.current = null;
            setScanningBle(false);
          },
        },
      );
      stopBleScanRef.current = stop;
      void refreshBleStatus();
    } catch (e) {
      setScanningBle(false);
      toast(e instanceof Error ? e.message : "启动蓝牙扫描失败", "err");
      void refreshBleStatus();
    }
  }

  function handlePickBleDevice(dev: NearbyBleDevice) {
    hapticLight();
    void stopBleScan();
    const mac = dev.mac || dev.id;
    const name = dev.name || mac;
    setTargetBtMac(mac);
    setTargetBtName(name);
    setTargetSource("ble_scan");
    setBleScanOpen(false);
    if (phase === "error") {
      setPhase("idle");
      setErrorMsg("");
      setBleFailureDiag(null);
    }
    if (effectiveSn) {
      cacheDeviceBtInfo(effectiveSn, { btName: name, btMac: mac, deviceType: effectiveDeviceType });
    }
    onBtTargetChange?.({ btName: name, btMac: mac });
    toast(`已选中蓝牙设备 ${name}`, "ok");
  }

  async function handleScanQrForBle() {
    if (phase === "running" || scanningQr) return;
    hapticLight();
    await stopBleScan();
    if (!isNativeMobile()) {
      setMockScanOpen(true);
      return;
    }
    setScanningQr(true);
    try {
      const res = await nativeScanBleQr();
      if (!res) return;
      if (!res.parsed) {
        toast("未能从二维码中识别蓝牙地址或雷达 SN，请对准机身标签二维码重试", "warn");
        return;
      }
      applyBleQr(res.parsed);
    } catch (e) {
      toast(e instanceof Error ? e.message : "扫码已取消或未授予相机权限", "warn");
    } finally {
      setScanningQr(false);
    }
  }

  function applyBleQr(parsed: ParsedBleQr) {
    setMockScanOpen(false);
    if (sn && parsed.sn && parsed.sn.toLowerCase() !== sn.toLowerCase()) {
      if (parsed.btName || parsed.btMac) {
        cacheDeviceBtInfo(parsed.sn, {
          btName: parsed.btName,
          btMac: parsed.btMac,
          deviceType: parsed.inferredDeviceType,
        });
      }
      toast(`扫码设备 SN（…${parsed.sn.slice(-6)}）与当前设备（…${sn.slice(-6)}）不一致，请核对机身标签`, "warn");
      return;
    }

    const cacheKey = sn || parsed.sn;
    const cached = cacheKey ? getCachedBtInfo(cacheKey) : undefined;
    const nextBtName = parsed.btName || cached?.btName;
    const nextBtMac = parsed.btMac || cached?.btMac;
    const usedCache = !parsed.btName && !parsed.btMac && !!(cached?.btName || cached?.btMac);

    if (!sn && parsed.sn) {
      setScannedSn(parsed.sn);
      setScannedDeviceType(parsed.inferredDeviceType ?? cached?.deviceType);
      setPolledOnline(false);
      setDetectedRegistered(undefined);
    }

    if (!nextBtName && !nextBtMac) {
      if (parsed.networkType === "4g") {
        toast("识别为 4G 版设备，二维码不含蓝牙地址；如需蓝牙修改服务器，请点击「扫描附近」", "warn");
      } else {
        toast("该二维码不含蓝牙地址，请确认雷达蓝灯闪烁并从下方附近列表选择", "warn");
        setBleScanOpen(true);
        if (bleStatus.supported) void startBleScan();
      }
      return;
    }

    void stopBleScan();
    setTargetBtName(nextBtName);
    setTargetBtMac(nextBtMac);
    setTargetSource("qr");
    setBleScanOpen(false);
    if (phase === "error" || phase === "done") {
      setPhase("idle");
      setErrorMsg("");
      setBleFailureDiag(null);
      setNetDiagnostics(null);
      setProbeSummary({});
      setPacketLogs([]);
      setProgress({ current: 0, total: 0 });
      setStatusText("");
    }
    if (cacheKey) {
      cacheDeviceBtInfo(cacheKey, {
        btName: nextBtName,
        btMac: nextBtMac,
        deviceType: effectiveDeviceType ?? parsed.inferredDeviceType,
      });
    }
    onBtTargetChange?.({ btName: nextBtName, btMac: nextBtMac });
    hapticSuccess(true);
    toast(`已扫码锁定蓝牙 ${nextBtName || nextBtMac}${usedCache ? "（来自本地缓存）" : ""}`, "ok");
  }

  async function executeScanWifi() {
    if (!adapter?.scanNearbyWifi) return;
    setWifiPickerOpen(true);
    setLoadingWifi(true);
    try {
      const list = await adapter.scanNearbyWifi();
      setNearbyWifis(list);
      if (list.length === 0) {
        toast("未读取到附近 Wi-Fi，请确认已开启 Wi-Fi 和位置服务，或手动输入", "warn");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "读取附近 Wi-Fi 失败", "err");
    } finally {
      setLoadingWifi(false);
    }
  }

  async function handleScanWifi() {
    if (!adapter?.scanNearbyWifi) {
      toast("浏览器预览暂不支持扫描附近 Wi-Fi，请手动输入 SSID", "info");
      return;
    }
    let disclosed = false;
    try {
      disclosed = localStorage.getItem(WIFI_LOCATION_DISCLOSURE_KEY) === "1";
    } catch {
      disclosed = false;
    }
    if (isNativeMobile() && !disclosed) {
      setWifiLocDisclosureOpen(true);
      return;
    }
    await executeScanWifi();
  }

  function buildMqttConfig(): MqttProvisioningConfig {
    if (mqttPreset === "official") {
      return getBuiltInOfficialMqtt();
    }
    const portNum = Number(mqttPort.trim() || "1883");
    const keepNum = Number(mqttKeepAlive.trim() || "60");
    return {
      presetId: "custom" as MqttPresetId,
      name: "自定义 / 内网",
      server: mqttServer.trim(),
      port: portNum,
      keepAlive: keepNum,
      username: mqttUser.trim(),
      password: mqttPass,
      isBuiltIn: false,
    };
  }

  const pwdValidation = useMemo(() => validateWifiPassword(password, security), [password, security]);

  const matchedAp = useMemo(() => {
    const trimmed = ssid.trim();
    if (!trimmed) return undefined;
    return nearbyWifis.find((w) => w.ssid === trimmed);
  }, [nearbyWifis, ssid]);

  const matchedSecHint = useMemo(
    () => (matchedAp ? (matchedAp.securityHint ?? parseWifiCapabilities(matchedAp.capabilities)) : "unknown"),
    [matchedAp],
  );

  const currentWifiDraft = useMemo<WifiCredentials>(() => {
    const mqtt = buildMqttConfig();
    return {
      ssid: ssid.trim(),
      password: pwdValidation.normalized,
      security,
      dhcpEnabled,
      staticIp: dhcpEnabled
        ? undefined
        : {
            ip: localIp.trim(),
            netmask: localNetmask.trim() || "255.255.255.0",
            gateway: localGateway.trim(),
            dns: localDns.trim() || localGateway.trim(),
          },
      enterprise:
        security === "WPA2-企业"
          ? {
              eapMethod,
              phase2Method,
              identity: identity.trim(),
              anonymousIdentity: anonymousIdentity.trim(),
              eapPassword: pwdValidation.normalized,
            }
          : undefined,
      mqtt,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ssid,
    pwdValidation.normalized,
    security,
    dhcpEnabled,
    localIp,
    localNetmask,
    localGateway,
    localDns,
    eapMethod,
    phase2Method,
    identity,
    anonymousIdentity,
    mqttPreset,
    mqttServer,
    mqttPort,
    mqttKeepAlive,
    mqttUser,
    mqttPass,
  ]);

  const preflightWarnings = useMemo(() => {
    if (!ssid.trim()) return [];
    return checkProvisioningPreflight({
      wifi: currentWifiDraft,
      matchedAp,
      wifiScanCount: nearbyWifis.length,
      platformServerUrl: serverUrl,
    }).filter((item) => item.severity !== "low");
  }, [ssid, currentWifiDraft, matchedAp, nearbyWifis.length, serverUrl]);

  const advSummary = useMemo(() => {
    const mqttLabel =
      mqttPreset === "official"
        ? "固德来官方 MQTT"
        : mqttServer.trim()
          ? `MQTT ${mqttServer.trim()}:${mqttPort || "1883"}`
          : "未填 MQTT";
    return `${mqttLabel} · ${dhcpEnabled ? "DHCP 自动 IP" : `静态 IP ${localIp.trim() || "待填"}`}`;
  }, [mqttPreset, mqttServer, mqttPort, dhcpEnabled, localIp]);

  async function runNetworkDiagnostics() {
    const wifi = lastWifiRef.current ?? currentWifiDraft;
    const seq = ++diagSeqRef.current;
    setDiagRunning(true);
    try {
      await stopBleScan();
      const [mqttProbe, bleAdv, freshWifis] = await Promise.all([
        adapter?.probeTcp && wifi.mqtt?.server
          ? adapter.probeTcp(wifi.mqtt.server, wifi.mqtt.port || 1883, 4000).catch(() => undefined)
          : Promise.resolve(undefined),
        adapter?.checkDeviceAdvertising && (targetBtMac || targetBtName)
          ? adapter.checkDeviceAdvertising({ mac: targetBtMac, name: targetBtName }, 4500).catch(() => ({ found: false }))
          : Promise.resolve(undefined),
        nearbyWifis.length === 0 && adapter?.scanNearbyWifi
          ? adapter.scanNearbyWifi({ silent: true }).catch(() => [] as NearbyWifiNetwork[])
          : Promise.resolve(nearbyWifis),
      ]);
      if (seq !== diagSeqRef.current) return;

      const wifiPool = freshWifis.length > 0 ? freshWifis : nearbyWifis;
      if (freshWifis.length > 0 && nearbyWifis.length === 0) {
        setNearbyWifis(freshWifis);
      }
      const ap = wifiPool.find((w) => w.ssid === wifi.ssid.trim());
      const bleProbeDone = bleAdv !== undefined;
      const bleReappeared = bleAdv?.found ?? false;
      setProbeSummary({ mqttProbe, bleReappeared, bleProbeDone });

      const items = diagnoseNetworkConnectFailure({
        wifi,
        matchedAp: ap,
        wifiScanCount: wifiPool.length,
        platformServerUrl: serverUrl,
        mqttProbe,
        bleReappeared,
        bleProbeDone,
        sn: effectiveSn || undefined,
        snRegisteredInOrg: effectiveSn ? detectedRegistered : undefined,
        unmatchedReplies: lastUnmatchedRepliesRef.current,
      });
      setNetDiagnostics(items);
    } finally {
      if (seq === diagSeqRef.current) setDiagRunning(false);
    }
  }

  function applyQuickFix(fix?: DiagnosticQuickFix, itemCode?: string) {
    if (!fix) return;
    if (fix === "open_bt_settings") {
      void adapter?.openBluetoothSettings?.();
      return;
    }
    if (fix === "open_location_settings") {
      void adapter?.openLocationSettings?.();
      return;
    }
    if (fix === "request_local_network") {
      void (async () => {
        const res = await adapter?.requestLocalNetworkPermission?.();
        if (res?.granted) {
          toast("已授予本地网络权限，正在重新探测内网 MQTT…", "ok");
          void runNetworkDiagnostics();
        } else {
          toast("未授予本地网络权限，请在应用权限设置中开启「附近设备」", "warn");
          void adapter?.openAppSettings?.();
        }
      })();
      return;
    }
    if (fix === "open_ble_scan") {
      setPhase("idle");
      setErrorMsg("");
      setBleFailureDiag(null);
      setBleScanOpen(true);
      if (bleStatus.supported) void startBleScan();
      return;
    }
    if (fix === "pick_wifi") {
      setPhase("idle");
      setErrorMsg("");
      setBleFailureDiag(null);
      if (bleStatus.supported) void handleScanWifi();
      return;
    }
    if (fix === "edit_password") {
      setPhase("idle");
      setErrorMsg("");
      setBleFailureDiag(null);
      if (itemCode === "encrypted_pwd_mismatch_open") {
        setPassword("");
        toast("已清空密码，可直接按开放式 Wi-Fi 重新下发", "info");
      } else {
        setShowPwd(true);
        setTimeout(() => pwdInputRef.current?.focus(), 80);
      }
      return;
    }
    if (fix === "edit_wifi") {
      setPhase("idle");
      setErrorMsg("");
      setBleFailureDiag(null);
      if (itemCode === "wifi_security_mismatch") {
        setSecurity("WPA2-企业");
        toast("已切换为企业 Wi-Fi，请补充认证账号与密码", "info");
      }
      return;
    }
    if (fix === "edit_mqtt" || fix === "edit_ip") {
      setPhase("idle");
      setErrorMsg("");
      setBleFailureDiag(null);
      setAdvOpen(true);
      return;
    }
    if (fix === "retry") {
      void handleStartProvisioning();
    }
  }

  async function handleCopyDiagReport() {
    const wifi = lastWifiRef.current ?? currentWifiDraft;
    const ap = nearbyWifis.find((w) => w.ssid === wifi.ssid.trim());
    const mqttText = wifi.mqtt?.isBuiltIn
      ? "固德来官方（内置）"
      : `${wifi.mqtt?.server || ""}:${wifi.mqtt?.port || 1883}`;
    const lines = [
      "=== 雷达配网诊断报告 ===",
      `设备 SN: ${effectiveSn || "未绑定（独立配网）"}`,
      `设备蓝牙: ${targetBtName || "-"} (${targetBtMac || "-"})`,
      `目标 Wi-Fi: ${wifi.ssid} | 模式: ${wifi.security || "WPA2-个人"} | 密码: ${pwdValidation.isOpen ? "留空（开放）" : `已填(${pwdValidation.length}位)`}`,
      ap
        ? `附近扫描指纹: ${ap.is5G ? "仅5G" : ap.has5G ? "2.4G+5G双频" : "2.4G"} / ${ap.securityHint || "unknown"} / ${ap.level ?? "?"}dBm`
        : `附近扫描指纹: 未匹配（扫描总数 ${nearbyWifis.length}）`,
      `IP 方式: ${wifi.dhcpEnabled === false ? `静态 ${wifi.staticIp?.ip || ""}/${wifi.staticIp?.gateway || ""}` : "DHCP"}`,
      `MQTT: ${mqttText}`,
      probeSummary.mqttProbe
        ? `MQTT 端口探测: ${probeSummary.mqttProbe.reachable ? `连通 (${probeSummary.mqttProbe.latencyMs ?? 0}ms)` : `不可达 (${probeSummary.mqttProbe.errorType}: ${probeSummary.mqttProbe.error || ""})`}`
        : "MQTT 端口探测: 未执行",
      probeSummary.bleProbeDone
        ? `蓝牙回退复查: ${probeSummary.bleReappeared ? "已重新广播配网信号" : "未检测到配网广播"}`
        : "蓝牙回退复查: 未执行",
      ...(netDiagnostics?.length
        ? ["可能原因:", ...netDiagnostics.slice(0, 4).map((d, i) => `${i + 1}. [${d.severity}] ${d.title} - ${d.reason}`)]
        : []),
    ];
    try {
      await navigator.clipboard?.writeText(lines.join("\n"));
      toast("诊断信息已复制（密码已脱敏）", "ok");
    } catch {
      toast("当前环境不支持一键复制，请截图反馈", "warn");
    }
  }

  async function handleStartProvisioning() {
    if (!adapter) {
      toast("未检测到原生蓝牙配网模块", "err");
      return;
    }
    if (!targetBtMac && !targetBtName) {
      toast("请先「扫码连接」或「扫描附近」选择待配网雷达", "warn");
      return;
    }
    if (!ssid.trim()) {
      toast("请输入 2.4GHz Wi-Fi 名称 (SSID)", "warn");
      return;
    }
    const pwdCheck = validateWifiPassword(password, security);
    if (!pwdCheck.valid) {
      toast(pwdCheck.error || "Wi-Fi 密码格式不符合要求", "warn");
      pwdInputRef.current?.focus();
      return;
    }
    if (security === "WPA2-企业" && !identity.trim()) {
      toast("WPA2-企业模式请填写企业账号 (Identity)", "warn");
      return;
    }
    if (!dhcpEnabled && (!localIp.trim() || !localNetmask.trim() || !localGateway.trim())) {
      setAdvOpen(true);
      toast("关闭 DHCP 时请填写完整的静态 IP、子网掩码和默认网关", "warn");
      return;
    }
    const mqtt = buildMqttConfig();
    if (!mqtt.server) {
      setAdvOpen(true);
      toast("请在高级设置中填写 MQTT 服务器地址", "warn");
      return;
    }

    await stopBleScan();
    setWifiPickerOpen(false);
    setBleScanOpen(false);

    // 记住本次 Wi-Fi 与 MQTT 预设，方便现场连续给多台雷达配网
    const updatedPrefs = saveWifiProfile({
      ssid: ssid.trim(),
      password: pwdCheck.normalized,
      security,
      dhcpEnabled,
      localIp: localIp.trim(),
      localNetmask: localNetmask.trim() || "255.255.255.0",
      localGateway: localGateway.trim(),
      localDns: localDns.trim(),
      eapMethod,
      phase2Method,
      identity: identity.trim(),
      anonymousIdentity: anonymousIdentity.trim(),
    });
    setSavedProfiles(updatedPrefs.wifiProfiles);
    saveMqttPrefs({
      presetId: mqttPreset,
      server: mqttPreset === "official" ? undefined : mqtt.server,
      port: mqttPreset === "official" ? undefined : mqtt.port,
      keepAlive: mqttPreset === "official" ? undefined : mqtt.keepAlive,
      username: mqttPreset === "official" ? undefined : mqtt.username,
      password: mqttPreset === "official" ? undefined : mqtt.password,
    });

    const wifiPayload: WifiCredentials = {
      ssid: ssid.trim(),
      password: pwdCheck.normalized,
      security,
      dhcpEnabled,
      staticIp: dhcpEnabled
        ? undefined
        : {
            ip: localIp.trim(),
            netmask: localNetmask.trim() || "255.255.255.0",
            gateway: localGateway.trim(),
            dns: localDns.trim() || localGateway.trim(),
          },
      enterprise:
        security === "WPA2-企业"
          ? {
              eapMethod,
              phase2Method,
              identity: identity.trim(),
              anonymousIdentity: anonymousIdentity.trim(),
              eapPassword: pwdCheck.normalized,
            }
          : undefined,
      mqtt,
    };
    lastWifiRef.current = wifiPayload;
    lastUnmatchedRepliesRef.current = undefined;
    wasOnlineBeforeRunRef.current = !!online;
    diagSeqRef.current++;

    const ac = new AbortController();
    abortRef.current = ac;
    setPhase("running");
    setErrorMsg("");
    setBleFailureDiag(null);
    setNetDiagnostics(null);
    setProbeSummary({});
    setDiagRunning(false);
    setPolledOnline(false);
    setPacketLogs([]);
    setProgress({ current: 0, total: 0 });
    setStatusText("正在检查蓝牙并连接雷达…");

    const onProgress = (_stage: string, detail?: string, ev?: ProvisioningProgressEvent) => {
      if (detail) setStatusText(detail);
      if (ev?.packetTotal !== undefined) {
        setProgress({ current: ev.packetIndex ?? 0, total: ev.packetTotal });
      }
      if (ev?.packetKey && ev.packetStatus) {
        const key = ev.packetKey;
        const status = ev.packetStatus;
        setPacketLogs((prev) => {
          const idx = prev.findIndex((item) => item.key === key);
          const cleanLabel = (detail ?? key).replace(/\s*\(\d+\/\d+\)$/, "").replace(/\s*已确认$/, "");
          if (idx >= 0) {
            return prev.map((item, i) =>
              i === idx ? { ...item, status, rawLine: ev.rawLine ?? item.rawLine } : item,
            );
          }
          return [...prev, { key, label: cleanLabel, status, rawLine: ev.rawLine }];
        });
      }
    };

    const res = await adapter.scanAndProvision(
      {
        sn: effectiveSn || targetBtMac || targetBtName || "",
        deviceType: effectiveDeviceType,
        btName: targetBtName,
        btMac: targetBtMac,
      },
      wifiPayload,
      onProgress,
      { signal: ac.signal },
    );

    abortRef.current = null;
    lastUnmatchedRepliesRef.current = res.unmatchedReplies;
    if (res.cancelled) {
      setPhase("idle");
      setStatusText("");
      toast("已取消配网", "info");
      return;
    }
    if (res.ok) {
      hapticSuccess(true);
      provisionedAtRef.current = Date.now();
      setWaitSecondsLeft(effectiveSn ? NETWORK_WAIT_SECONDS : STANDALONE_CHECK_SECONDS);
      setPhase("done");
      setStatusText(res.message || "配置已全部写入，雷达正在重启联网（约 30～60 秒）");
      toast(
        res.rebootDisconnect
          ? "保存指令已下发，雷达已断开蓝牙重启联网"
          : "蓝牙配网指令已写入，等待雷达重启上线",
        "ok",
      );
    } else {
      const latestStatus = adapter.getStatus ? await adapter.getStatus().catch(() => bleStatus) : bleStatus;
      setBleStatus(latestStatus);
      const diag = diagnoseBleFailure({
        message: res.message,
        failureCode: res.failureCode,
        failedPacketKey: res.failedPacketKey,
        gattStatus: res.gattStatus,
        wifi: wifiPayload,
        bleStatus: latestStatus,
        unmatchedReplies: res.unmatchedReplies,
      });
      setPhase("error");
      setErrorMsg(res.message || diag.detail);
      setBleFailureDiag(diag);
    }
  }

  function handleCancelRun() {
    abortRef.current?.abort();
  }

  function handleClose() {
    if (phase === "running") {
      abortRef.current?.abort();
    }
    setMockScanOpen(false);
    void stopBleScan();
    onClose();
  }

  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  return (
    <>
    <BottomSheet open={open} title="雷达配网" onClose={handleClose}>
      {/* 新添加 Wi-Fi 设备后的步骤引导确认条 */}
      {justAdded && !effectiveOnline && (
        <div className="m-prov-added-banner">
          <CheckCircle2 size={16} style={{ flexShrink: 0, color: "var(--rc-online-fg)" }} />
          <span>设备已成功添加到当前机构（Wi-Fi 版），请先完成蓝牙配网；也可跳过直接进入配置。</span>
        </div>
      )}

      {/* 在线检测状态条（绑定了 SN 或下发完成/已检测到上线时展示） */}
      {(sn || phase === "done" || effectiveOnline) && effectiveSn && (
        <div
          className={effectiveOnline ? "m-info-banner" : "m-warn-banner"}
          style={{ marginBottom: 12, display: "flex", alignItems: "center", gap: 8 }}
        >
          <Wifi size={16} style={{ flexShrink: 0 }} />
          <span>
            {effectiveOnline
              ? `设备 ${effectiveSn} 已成功在线！可直接关闭本页继续配置。`
              : phase === "done"
                ? waitSecondsLeft > 0
                  ? `配网数据已写入，正在每 4 秒检测 ${effectiveSn} 重启上线（剩余 ${waitSecondsLeft}s）…`
                  : `已等待超 ${NETWORK_WAIT_SECONDS} 秒仍未检测到 ${effectiveSn} 上线，请查看下方适配原因排查`
                : `正在每 4 秒自动检测 ${effectiveSn} 上线状态…`}
          </span>
        </div>
      )}

      <div>
        {/* 非原生环境 / 蓝牙关闭提示 */}
        {!bleStatus.supported ? (
          <div className="m-info-banner" style={{ marginBottom: 12 }}>
            当前为浏览器预览模式，无法直接调用手机蓝牙。打包安装 Android APK 后即可在此页直连雷达蓝牙配网。
          </div>
          ) : !bleStatus.bluetoothEnabled ? (
            <div
              className="m-warn-banner"
              style={{ marginBottom: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
            >
              <span>手机蓝牙未开启，请先打开蓝牙</span>
              <button
                type="button"
                className="m-btn m-btn-sm m-btn-soft"
                onClick={() => {
                  void adapter?.openBluetoothSettings?.();
                }}
              >
                去开启
              </button>
            </div>
          ) : bleStatus.androidSdk !== undefined && bleStatus.androidSdk <= 30 && bleStatus.locationEnabled === false ? (
            <div
              className="m-warn-banner"
              style={{ marginBottom: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
            >
              <span>系统定位开关未打开，Android 11 及以下需开启位置信息才能扫蓝牙</span>
              <button
                type="button"
                className="m-btn m-btn-sm m-btn-soft"
                onClick={() => {
                  void adapter?.openLocationSettings?.();
                }}
              >
                去开启
              </button>
            </div>
          ) : null}

          {/* 1. 目标蓝牙设备卡片 */}
          <div className="m-ble-target-card">
            <div className="m-ble-target-main">
              <div className="m-ble-icon-box">
                <Bluetooth size={18} />
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="m-ble-target-title-row">
                  <b>{targetBtName || targetBtMac || "未绑定蓝牙地址"}</b>
                  {targetSource === "qr" && <span className="m-chip ok">扫码锁定</span>}
                  {targetSource === "ble_scan" && <span className="m-chip">附近选中</span>}
                </div>
                <span className="mono small muted" style={{ display: "block", marginTop: 2 }}>
                  {targetBtMac
                    ? `MAC: ${targetBtMac}${effectiveSn ? ` · SN …${effectiveSn.slice(-6)}` : ""}`
                    : effectiveSn
                      ? `SN: ${effectiveSn} · 请扫码连接或扫描附近雷达`
                      : "请扫描机身二维码，或搜索附近蓝灯闪烁的雷达"}
                </span>
              </div>
            </div>

            {phase !== "running" && (
              <div className="m-ble-target-actions">
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${targetBtMac || targetBtName ? "m-btn-soft" : "m-btn-primary"}`}
                  disabled={scanningQr}
                  onClick={() => void handleScanQrForBle()}
                >
                  <QrCode size={15} />
                  {targetBtMac || targetBtName ? "重新扫码" : "扫码连接"}
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-sm m-btn-soft"
                  onClick={() => {
                    if (scanningBle) {
                      void stopBleScan();
                    } else {
                      void startBleScan();
                    }
                  }}
                >
                  <BluetoothSearching size={15} />
                  {scanningBle ? "停止扫描" : targetBtMac || targetBtName ? "重扫附近" : "扫描附近"}
                </button>
              </div>
            )}

            {/* 附近蓝牙设备扫描列表 */}
            {bleScanOpen && (
              <div className="m-ble-scan-panel">
                <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                  <span className="small muted" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    {scanningBle && <Loader2 size={13} className="spin" />}
                    {scanningBle
                      ? `正在搜索附近${showAllBle ? "命名" : " FHK_ "}蓝牙设备…`
                      : `已发现 ${nearbyBle.length} 台附近设备`}
                  </span>
                  <button
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm"
                    style={{ height: 26, padding: "0 6px", fontSize: 11, color: "var(--rc-primary)" }}
                    onClick={() => {
                      const next = !showAllBle;
                      setShowAllBle(next);
                      if (bleStatus.supported) void startBleScan(next);
                    }}
                  >
                    {showAllBle ? "仅看 FHK_" : "显示全部蓝牙"}
                  </button>
                </div>

                {nearbyBle.length === 0 ? (
                  <div className="small muted" style={{ textAlign: "center", padding: "12px 4px" }}>
                    {scanningBle ? "靠近正在蓝灯闪烁的雷达设备…" : "暂未发现设备，点击上方「扫描附近」重试"}
                  </div>
                ) : (
                  <div className="m-ble-device-list">
                    {nearbyBle.map((d) => {
                      const selected =
                        (targetBtMac && (d.mac || d.id).toUpperCase() === targetBtMac.toUpperCase()) ||
                        (targetBtName && d.name === targetBtName);
                      return (
                        <button
                          key={d.id}
                          type="button"
                          className={`m-ble-device-row${selected ? " active" : ""}`}
                          onClick={() => handlePickBleDevice(d)}
                        >
                          <div style={{ minWidth: 0, textAlign: "left" }}>
                            <b style={{ fontSize: 13, display: "block" }}>{d.name || "未命名设备"}</b>
                            <span className="mono small muted">{d.mac || d.id}</span>
                          </div>
                          <span className="m-chip">{rssiLabel(d.rssi) || "选择"}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 2. 执行中 / 完成 / 失败 状态面板 */}
          {phase !== "idle" ? (
            <div className="m-ble-progress-card">
              <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <div className="m-row" style={{ gap: 8 }}>
                  {phase === "running" && <Loader2 size={18} className="spin" color="var(--rc-primary)" />}
                  {phase === "done" && <CheckCircle2 size={18} color="#16a34a" />}
                  {phase === "error" && <AlertCircle size={18} color="#dc2626" />}
                  <b style={{ fontSize: 14 }}>
                    {phase === "running"
                      ? "正在下发网络配置…"
                      : phase === "done"
                        ? "蓝牙配网指令已写入"
                        : "配网未完成"}
                  </b>
                </div>
                {progress.total > 0 && (
                  <span className="mono small muted">
                    {progress.current}/{progress.total}
                  </span>
                )}
              </div>

              {progress.total > 0 && (
                <div className="m-ble-bar-track">
                  <div
                    className={`m-ble-bar-fill${phase === "done" ? " ok" : phase === "error" ? " err" : ""}`}
                    style={{ width: `${phase === "done" ? 100 : pct}%` }}
                  />
                </div>
              )}

              <div className="small" style={{ marginTop: 8, color: phase === "error" ? "var(--rc-alert-fg)" : "var(--rc-text-secondary)" }}>
                {phase === "error" ? (bleFailureDiag?.detail || errorMsg) : statusText}
              </div>

              {/* 阶段 1-2：蓝牙连接 / 下发失败时的精确原因诊断卡 */}
              {phase === "error" && bleFailureDiag && (
                <div className="m-ble-diag-card err">
                  <div className="m-ble-diag-head">
                    <AlertCircle size={15} color="#dc2626" style={{ flexShrink: 0 }} />
                    <b>{bleFailureDiag.title}</b>
                  </div>
                  <ul className="m-ble-diag-bullets">
                    {bleFailureDiag.suggestions.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ul>
                  {bleFailureDiag.quickFix && bleFailureDiag.quickFix !== "retry" && bleFailureDiag.quickFixLabel && (
                    bleFailureDiag.quickFix === "open_ble_scan" ? (
                      <div className="m-row" style={{ marginTop: 8, gap: 8 }}>
                        <button
                          type="button"
                          className="m-btn m-btn-sm m-btn-soft"
                          onClick={() => void handleScanQrForBle()}
                        >
                          <QrCode size={14} /> 扫码重选蓝牙
                        </button>
                        <button
                          type="button"
                          className="m-btn m-btn-sm m-btn-soft"
                          onClick={() => applyQuickFix(bleFailureDiag.quickFix)}
                        >
                          {bleFailureDiag.quickFixLabel}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="m-btn m-btn-sm m-btn-soft"
                        style={{ marginTop: 8 }}
                        onClick={() => applyQuickFix(bleFailureDiag.quickFix)}
                      >
                        {bleFailureDiag.quickFixLabel}
                      </button>
                    )
                  )}
                </div>
              )}

              {/* 阶段 3：已写入配置后，等待雷达联网上线倒计时与超时原因诊断 */}
              {phase === "done" && (
                effectiveOnline ? (
                  <div className="m-ble-diag-card ok">
                    <div className="m-ble-diag-head">
                      <CheckCircle2 size={15} color="#16a34a" style={{ flexShrink: 0 }} />
                      <b>雷达已成功连网并上线！</b>
                    </div>
                    <div className="small muted" style={{ marginTop: 4 }}>
                      当前设备已正常连接至云平台，可返回继续完成房间与告警配置。
                    </div>
                  </div>
                ) : (
                  <div className="m-ble-wait-box">
                    {waitSecondsLeft > 0 ? (
                      <>
                        <div className="m-row" style={{ justifyContent: "space-between", gap: 8 }}>
                          <span className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                            <Loader2 size={14} className="spin" color="var(--rc-primary)" />
                            {effectiveSn ? "正在监测雷达重启连网…" : "雷达正在重启联网，稍后自动复查蓝牙状态…"}
                          </span>
                          <span className="mono small muted">{waitSecondsLeft}s</span>
                        </div>
                        <div className="small muted" style={{ marginTop: 4 }}>
                          {effectiveSn
                            ? "通常 15～60 秒内上线；若超时未连上，将自动探测 MQTT 端口与蓝牙状态并给出适配原因。"
                            : "当前为独立蓝牙配网（未关联 SN），将在倒计时结束后检测设备是否退回待配网模式。"}
                        </div>
                        {waitSecondsLeft <= (effectiveSn ? NETWORK_WAIT_SECONDS - 20 : STANDALONE_CHECK_SECONDS - 15) && !diagRunning && (
                          <button
                            type="button"
                            className="m-btn m-btn-sm m-btn-ghost"
                            style={{ marginTop: 6, paddingLeft: 0, color: "var(--rc-primary)" }}
                            onClick={() => {
                              setWaitSecondsLeft(0);
                              void runNetworkDiagnostics();
                            }}
                          >
                            <Stethoscope size={14} /> 久未连上？立即诊断失败原因
                          </button>
                        )}
                      </>
                    ) : diagRunning ? (
                      <div className="m-row" style={{ gap: 8 }}>
                        <Loader2 size={15} className="spin" color="var(--rc-primary)" />
                        <span className="small">正在探测 MQTT 服务器连通性与雷达蓝牙状态…</span>
                      </div>
                    ) : (
                      <div className="m-ble-diag-card warn" style={{ marginTop: 0 }}>
                        <div className="m-row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                          <div className="m-ble-diag-head">
                            <Stethoscope size={15} color="#b45309" style={{ flexShrink: 0 }} />
                            <b>{effectiveSn ? "连网超时 · 适配原因排查" : "联网状态复查与排查建议"}</b>
                          </div>
                          <button
                            type="button"
                            className="m-btn m-btn-ghost m-btn-sm"
                            style={{ height: 24, padding: "0 6px", fontSize: 11, color: "var(--rc-primary)" }}
                            onClick={() => void handleCopyDiagReport()}
                          >
                            <Copy size={12} /> 复制诊断
                          </button>
                        </div>

                        {/* 探测快照芯片 */}
                        <div className="m-filter-row" style={{ marginTop: 8, marginBottom: 8 }}>
                          {probeSummary.mqttProbe && (
                            <span className={`m-chip ${probeSummary.mqttProbe.reachable ? "ok" : "warn"}`}>
                              {probeSummary.mqttProbe.reachable
                                ? `MQTT 端口可达 (${probeSummary.mqttProbe.latencyMs ?? 0}ms)`
                                : `MQTT 端口不通 (${probeSummary.mqttProbe.errorType || "fail"})`}
                            </span>
                          )}
                          {probeSummary.bleProbeDone && (
                            <span className={`m-chip ${probeSummary.bleReappeared ? "warn" : "ok"}`}>
                              {probeSummary.bleReappeared ? "雷达已退回配网广播" : "雷达已退出配网广播"}
                            </span>
                          )}
                        </div>

                        {netDiagnostics && netDiagnostics.length > 0 ? (
                          <div className="m-ble-diag-list">
                            {netDiagnostics.slice(0, 4).map((item) => (
                              <div key={item.code} className={`m-ble-diag-item ${item.severity}`}>
                                <div className="m-row" style={{ justifyContent: "space-between", gap: 6 }}>
                                  <b style={{ fontSize: 12.5 }}>{item.title}</b>
                                  <span className={`m-chip ${item.severity === "high" ? "err" : item.severity === "medium" ? "warn" : ""}`}>
                                    {item.severity === "high" ? "高概率" : item.severity === "medium" ? "需核对" : "提示"}
                                  </span>
                                </div>
                                <div className="small muted" style={{ marginTop: 3, lineHeight: 1.45 }}>
                                  {item.reason}
                                </div>
                                <div className="small" style={{ marginTop: 4, color: "var(--rc-text-secondary)" }}>
                                  建议：{item.suggestion}
                                </div>
                                {item.quickFix && item.quickFixLabel && (
                                  <button
                                    type="button"
                                    className="m-btn m-btn-sm m-btn-soft"
                                    style={{ marginTop: 6, height: 28, fontSize: 12 }}
                                    onClick={() => applyQuickFix(item.quickFix, item.code)}
                                  >
                                    {item.quickFixLabel}
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="small muted">
                            未检测到明显环境异常，请观察雷达指示灯状态；如蓝灯仍闪烁，可核对 Wi-Fi 密码后重试。
                          </div>
                        )}

                        <div className="m-row" style={{ marginTop: 10, gap: 8 }}>
                          <button
                            type="button"
                            className="m-btn m-btn-sm"
                            style={{ flex: 1 }}
                            onClick={() => {
                              setNetDiagnostics(null);
                              setWaitSecondsLeft(30);
                            }}
                          >
                            再等 30 秒
                          </button>
                          <button
                            type="button"
                            className="m-btn m-btn-sm m-btn-primary"
                            style={{ flex: 1.2 }}
                            onClick={() => {
                              setPhase("idle");
                              setNetDiagnostics(null);
                            }}
                          >
                            修改参数重配
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              )}

              {packetLogs.length > 0 && (
                <div className="m-ble-log-list">
                  {packetLogs.map((item) => (
                    <div key={item.key} className="m-ble-log-row">
                      {item.status === "success" ? (
                        <CheckCircle2 size={14} color="#16a34a" style={{ flexShrink: 0 }} />
                      ) : item.status === "error" ? (
                        <AlertCircle size={14} color="#dc2626" style={{ flexShrink: 0 }} />
                      ) : (
                        <Loader2 size={14} className="spin" color="var(--rc-primary)" style={{ flexShrink: 0 }} />
                      )}
                      <span className="m-ble-log-text">{item.label}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="m-row" style={{ marginTop: 12 }}>
                {phase === "running" ? (
                  <button type="button" className="m-btn m-btn-danger m-btn-block" onClick={handleCancelRun}>
                    取消配网
                  </button>
                ) : phase === "error" ? (
                  <>
                    <button
                      type="button"
                      className="m-btn"
                      style={{ flex: 1 }}
                      onClick={() => {
                        setPhase("idle");
                        setErrorMsg("");
                        setBleFailureDiag(null);
                      }}
                    >
                      修改参数
                    </button>
                    <button
                      type="button"
                      className="m-btn m-btn-primary"
                      style={{ flex: 1.4 }}
                      onClick={() => void handleStartProvisioning()}
                    >
                      <RefreshCw size={15} /> 重新连接下发
                    </button>
                  </>
                ) : (
                  <>
                    {!sn && (
                      <button
                        type="button"
                        className="m-btn"
                        style={{ flex: 1 }}
                        onClick={() => {
                          setPhase("idle");
                          setScannedSn("");
                          setScannedDeviceType(undefined);
                          setTargetBtMac(undefined);
                          setTargetBtName(undefined);
                          setTargetSource(null);
                          setPolledOnline(false);
                          setDetectedRegistered(undefined);
                          setNetDiagnostics(null);
                          setProbeSummary({});
                          setPacketLogs([]);
                          setProgress({ current: 0, total: 0 });
                          setStatusText("");
                          setBleScanOpen(false);
                        }}
                      >
                        配下一台
                      </button>
                    )}
                    <button
                      type="button"
                      className="m-btn m-btn-primary"
                      style={{ flex: 1.3 }}
                      onClick={handleClose}
                    >
                      {effectiveOnline ? "设备已在线，返回配置" : "返回并等待上线"}
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            /* 3. 配网参数表单 */
            <>
              {/* 历史常用 Wi-Fi 一键回填 */}
              {savedProfiles.length > 0 && (
                <div style={{ marginBottom: 10 }}>
                  <div className="m-label" style={{ marginBottom: 5 }}>
                    <span>最近使用 Wi-Fi（点选快填）</span>
                  </div>
                  <div className="m-filter-row">
                    {savedProfiles.map((p) => (
                      <button
                        key={p.ssid}
                        type="button"
                        className={`m-filter-pill${ssid === p.ssid ? " active" : ""}`}
                        onClick={() => {
                          hapticLight();
                          applyWifiProfile(p);
                        }}
                      >
                        {p.ssid}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Wi-Fi SSID 与密码 */}
              <div className="m-field">
                <div className="m-label">
                  <span>2.4GHz Wi-Fi 名称 (SSID) *</span>
                  {bleStatus.supported && (
                    <button
                      type="button"
                      className="m-btn m-btn-ghost m-btn-sm"
                      style={{ height: 24, padding: "0 6px", fontSize: 12, color: "var(--rc-primary)" }}
                      onClick={() => void handleScanWifi()}
                    >
                      <Radio size={13} /> 选附近 Wi-Fi
                    </button>
                  )}
                </div>
                <input
                  className="m-input"
                  value={ssid}
                  onChange={(e) => setSsid(e.target.value)}
                  placeholder="请输入现场 2.4GHz Wi-Fi 名称"
                  autoCapitalize="none"
                  autoCorrect="off"
                />
                {includeChinese(ssid) && (
                  <div className="small muted" style={{ marginTop: 4 }}>
                    检测到中文名称，下发时将自动编码为设备兼容格式
                  </div>
                )}

                {wifiPickerOpen && (
                  <div className="m-ble-scan-panel" style={{ marginTop: 8 }}>
                    <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                      <span className="small muted">
                        {loadingWifi ? "正在读取附近 Wi-Fi…" : `附近 Wi-Fi（优先推荐 2.4GHz）`}
                      </span>
                      <button
                        type="button"
                        className="m-btn m-btn-ghost m-btn-sm"
                        style={{ height: 24, padding: "0 6px", fontSize: 11 }}
                        onClick={() => setWifiPickerOpen(false)}
                      >
                        收起
                      </button>
                    </div>
                    {loadingWifi ? (
                      <div className="small muted" style={{ textAlign: "center", padding: 10 }}>
                        <Loader2 size={14} className="spin" />
                      </div>
                    ) : nearbyWifis.length === 0 ? (
                      <div className="small muted" style={{ textAlign: "center", padding: 8 }}>
                        未获取到 Wi-Fi 列表，请直接输入名称
                      </div>
                    ) : (
                      <div className="m-ble-device-list">
                        {nearbyWifis.slice(0, 15).map((w) => {
                          const sec = w.securityHint ?? parseWifiCapabilities(w.capabilities);
                          return (
                            <button
                              key={w.ssid}
                              type="button"
                              className={`m-ble-device-row${ssid === w.ssid ? " active" : ""}`}
                              onClick={() => {
                                setSsid(w.ssid);
                                setWifiPickerOpen(false);
                                if (sec === "open") {
                                  setSecurity("WPA2-个人");
                                  setPassword("");
                                  toast("已选开放式 Wi-Fi（无需密码）", "info");
                                } else if (sec === "enterprise") {
                                  setSecurity("WPA2-企业");
                                  toast("检测到企业 802.1X 热点，已切换企业 Wi-Fi", "info");
                                } else if (sec === "wpa3_only") {
                                  toast("注意：该热点为纯 WPA3 加密，雷达通常仅支持 WPA2", "warn");
                                }
                                if (w.is5G) {
                                  toast("注意：该热点仅 5GHz，雷达仅支持 2.4GHz Wi-Fi", "warn");
                                }
                              }}
                            >
                              <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
                                {w.ssid}
                              </span>
                              <div className="m-row" style={{ gap: 4, flexShrink: 0 }}>
                                {sec === "open" && <span className="m-chip">开放</span>}
                                {sec === "enterprise" && <span className="m-chip primary">企业</span>}
                                {sec === "wpa3_only" && <span className="m-chip warn">WPA3</span>}
                                <span className={`m-chip ${w.is5G ? "warn" : "ok"}`}>
                                  {w.is5G ? "5G 不支持" : w.has5G && w.has24G ? "双频 2.4G" : "2.4G"}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="m-field">
                <div className="m-label">
                  <span>{security === "WPA2-企业" ? "企业 EAP 密码（可留空）" : "Wi-Fi 密码（开放式可留空）"}</span>
                  <div className="m-seg m-seg-sm" style={{ width: 156 }}>
                    {WIFI_SECURITY_OPTIONS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        className={`m-seg-btn${security === sec ? " active" : ""}`}
                        style={{ height: 24, fontSize: 11 }}
                        onClick={() => setSecurity(sec)}
                      >
                        {sec === "WPA2-个人" ? "个人 Wi-Fi" : "企业 Wi-Fi"}
                      </button>
                    ))}
                  </div>
                </div>
                <div style={{ position: "relative" }}>
                  <input
                    ref={pwdInputRef}
                    className={`m-input${!pwdValidation.valid ? " m-input-err" : ""}`}
                    style={{ paddingRight: 42 }}
                    type={showPwd ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      security === "WPA2-企业"
                        ? "请输入企业认证密码（无密码可留空）"
                        : "至少 8 位；开放式 Wi-Fi 请留空"
                    }
                    autoCapitalize="none"
                    autoCorrect="off"
                  />
                  <button
                    type="button"
                    className="m-input-eye"
                    onClick={() => setShowPwd((v) => !v)}
                    aria-label={showPwd ? "隐藏密码" : "显示密码"}
                  >
                    {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <div
                  className={`m-ble-pwd-hint${
                    !pwdValidation.valid
                      ? " err"
                      : pwdValidation.isOpen && security === "WPA2-个人" && (matchedSecHint === "wpa2" || matchedSecHint === "wep")
                        ? " warn"
                        : !pwdValidation.isOpen && security === "WPA2-个人" && matchedSecHint === "open"
                          ? " warn"
                          : !pwdValidation.isOpen && security === "WPA2-个人"
                            ? " ok"
                            : ""
                  }`}
                >
                  {!pwdValidation.valid
                    ? pwdValidation.error
                    : pwdValidation.isOpen
                      ? security === "WPA2-个人" && (matchedSecHint === "wpa2" || matchedSecHint === "wep")
                        ? "附近扫描检测到该 Wi-Fi 已加密，留空密码可能导致雷达无法连网"
                        : security === "WPA2-个人" && matchedSecHint === "open"
                          ? "已识别为开放式 Wi-Fi，将按无密码下发"
                          : security === "WPA2-企业"
                            ? "未填写密码，将按空密码下发（适用于证书认证等场景）"
                            : "留空将按开放式 Wi-Fi（无密码）下发"
                      : security === "WPA2-个人" && matchedSecHint === "open"
                        ? "附近扫描显示该热点为开放式 Wi-Fi，无需密码，建议清空"
                        : security === "WPA2-个人"
                          ? `密码长度已符合要求（${pwdValidation.length} 位）`
                          : `已输入企业认证密码（${pwdValidation.length} 位）`}
                </div>
              </div>

              {/* WPA2-企业认证参数 */}
              {security === "WPA2-企业" && (
                <div className="m-ble-subcard">
                  <div className="m-field">
                    <div className="m-label">EAP 方法</div>
                    <div className="m-grid-4">
                      {EAP_METHOD_OPTIONS.map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`m-dir-btn${eapMethod === m ? " active" : ""}`}
                          style={{ height: 32 }}
                          onClick={() => setEapMethod(m)}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="m-field">
                    <div className="m-label">二阶段认证</div>
                    <div className="m-filter-row">
                      {PHASE2_METHOD_OPTIONS.map((p2) => (
                        <button
                          key={p2 || "none"}
                          type="button"
                          className={`m-filter-pill${phase2Method === p2 ? " active" : ""}`}
                          onClick={() => setPhase2Method(p2)}
                        >
                          {PHASE2_LABELS[p2]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="m-grid-2">
                    <div className="m-field" style={{ marginBottom: 0 }}>
                      <div className="m-label">企业账号 (Identity) *</div>
                      <input
                        className="m-input"
                        style={{ height: 38, fontSize: 13 }}
                        value={identity}
                        onChange={(e) => setIdentity(e.target.value)}
                        placeholder="如 user@corp"
                        autoCapitalize="none"
                      />
                    </div>
                    <div className="m-field" style={{ marginBottom: 0 }}>
                      <div className="m-label">匿名身份（选填）</div>
                      <input
                        className="m-input"
                        style={{ height: 38, fontSize: 13 }}
                        value={anonymousIdentity}
                        onChange={(e) => setAnonymousIdentity(e.target.value)}
                        placeholder="可留空"
                        autoCapitalize="none"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* 高级设置（MQTT 服务器 & 静态 IP，默认折叠） */}
              <div className="m-ble-adv-box">
                <button
                  type="button"
                  className="m-ble-adv-toggle"
                  onClick={() => setAdvOpen((v) => !v)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                    <Settings2 size={15} color="var(--rc-primary)" style={{ flexShrink: 0 }} />
                    <div style={{ minWidth: 0, textAlign: "left" }}>
                      <b style={{ fontSize: 13, display: "block" }}>服务器与 IP 设置</b>
                      <span className="small muted" style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {advSummary}
                      </span>
                    </div>
                  </div>
                  {advOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>

                {advOpen && (
                  <div className="m-ble-adv-body">
                    <div className="m-field">
                      <div className="m-label">MQTT 服务器环境</div>
                      <div className="m-grid-2" style={{ gap: 6 }}>
                        {VISIBLE_MQTT_PRESETS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            className={`m-dir-btn${mqttPreset === opt.id ? " active" : ""}`}
                            style={{ height: 34 }}
                            onClick={() => selectMqttPreset(opt.id)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {mqttPreset === "official" ? (
                      <div className="m-info-banner" style={{ marginBottom: 12 }}>
                        已选用内置固德来官方生产 MQTT（<span className="mono">mqtt.igoodlife.com:1883</span>），鉴权凭据自动下发且已脱敏保护。
                      </div>
                    ) : (
                      <div className="m-ble-subcard" style={{ marginBottom: 12 }}>
                        <div className="m-field">
                          <div className="m-label">MQTT 服务器地址 *</div>
                          <input
                            className="m-input mono"
                            style={{ height: 38, fontSize: 13 }}
                            value={mqttServer}
                            onChange={(e) => setMqttServer(e.target.value)}
                            placeholder="如 mqtt.igoodlife.com 或 192.168.1.10"
                            autoCapitalize="none"
                          />
                        </div>
                        <div className="m-grid-2" style={{ marginBottom: 10 }}>
                          <div>
                            <div className="m-label">端口</div>
                            <input
                              className="m-input mono"
                              style={{ height: 38, fontSize: 13 }}
                              inputMode="numeric"
                              value={mqttPort}
                              onChange={(e) => setMqttPort(e.target.value)}
                              placeholder="1883"
                            />
                          </div>
                          <div>
                            <div className="m-label">保活间隔 (秒)</div>
                            <input
                              className="m-input mono"
                              style={{ height: 38, fontSize: 13 }}
                              inputMode="numeric"
                              value={mqttKeepAlive}
                              onChange={(e) => setMqttKeepAlive(e.target.value)}
                              placeholder="60"
                            />
                          </div>
                        </div>
                        <div className="m-grid-2">
                          <div>
                            <div className="m-label">用户名（选填）</div>
                            <input
                              className="m-input"
                              style={{ height: 38, fontSize: 13 }}
                              value={mqttUser}
                              onChange={(e) => setMqttUser(e.target.value)}
                              placeholder="留空则匿名"
                              autoCapitalize="none"
                            />
                          </div>
                          <div>
                            <div className="m-label">密码（选填）</div>
                            <div style={{ position: "relative" }}>
                              <input
                                className="m-input"
                                style={{ height: 38, fontSize: 13, paddingRight: 34 }}
                                type={showMqttPass ? "text" : "password"}
                                value={mqttPass}
                                onChange={(e) => setMqttPass(e.target.value)}
                                placeholder="留空则无密码"
                                autoCapitalize="none"
                              />
                              <button
                                type="button"
                                className="m-input-eye"
                                style={{ height: 38 }}
                                onClick={() => setShowMqttPass((v) => !v)}
                                aria-label="切换密码可见"
                              >
                                {showMqttPass ? <EyeOff size={14} /> : <Eye size={14} />}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* DHCP / 静态 IP */}
                    <div className="m-list-item" style={{ paddingTop: 2, borderBottom: dhcpEnabled ? "none" : undefined }}>
                      <div>
                        <b style={{ fontSize: 13, display: "block" }}>自动获取 IP (DHCP)</b>
                        <small className="muted">大多数现场保持开启；医院/政企内网固定 IP 时关闭</small>
                      </div>
                      <button
                        type="button"
                        className={`m-switch${dhcpEnabled ? " on" : ""}`}
                        onClick={() => setDhcpEnabled((v) => !v)}
                        aria-label="DHCP 开关"
                      />
                    </div>

                    {!dhcpEnabled && (
                      <div className="m-grid-2" style={{ marginTop: 10 }}>
                        <div>
                          <div className="m-label">设备 IP *</div>
                          <input
                            className="m-input mono"
                            style={{ height: 38, fontSize: 13 }}
                            value={localIp}
                            onChange={(e) => setLocalIp(e.target.value)}
                            placeholder="192.168.1.50"
                          />
                        </div>
                        <div>
                          <div className="m-label">子网掩码 *</div>
                          <input
                            className="m-input mono"
                            style={{ height: 38, fontSize: 13 }}
                            value={localNetmask}
                            onChange={(e) => setLocalNetmask(e.target.value)}
                            placeholder="255.255.255.0"
                          />
                        </div>
                        <div>
                          <div className="m-label">默认网关 *</div>
                          <input
                            className="m-input mono"
                            style={{ height: 38, fontSize: 13 }}
                            value={localGateway}
                            onChange={(e) => setLocalGateway(e.target.value)}
                            placeholder="192.168.1.1"
                          />
                        </div>
                        <div>
                          <div className="m-label">首选 DNS</div>
                          <input
                            className="m-input mono"
                            style={{ height: 38, fontSize: 13 }}
                            value={localDns}
                            onChange={(e) => setLocalDns(e.target.value)}
                            placeholder="留空同网关"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 下发前环境风险预警（仅命中中高风险项时显示，提前规避常见连网失败） */}
              {preflightWarnings.length > 0 && (
                <div className="m-ble-preflight">
                  <div className="m-ble-diag-head" style={{ marginBottom: 4 }}>
                    <AlertTriangle size={14} color="#b45309" style={{ flexShrink: 0 }} />
                    <b>配网前环境提醒（{preflightWarnings.length}）</b>
                  </div>
                  {preflightWarnings.slice(0, 3).map((w) => (
                    <div key={w.code} className="m-ble-preflight-row">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <b style={{ fontSize: 12 }}>{w.title}</b>
                        <div className="small muted" style={{ lineHeight: 1.4 }}>{w.reason}</div>
                      </div>
                      {w.quickFix && w.quickFixLabel && (
                        <button
                          type="button"
                          className="m-btn m-btn-sm m-btn-soft"
                          style={{ height: 26, fontSize: 11, flexShrink: 0 }}
                          onClick={() => applyQuickFix(w.quickFix, w.code)}
                        >
                          {w.quickFixLabel}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="m-btn m-btn-primary m-btn-lg m-btn-block"
                style={{ marginTop: 12 }}
                disabled={!bleStatus.supported || !pwdValidation.valid}
                onClick={() => void handleStartProvisioning()}
              >
                <Bluetooth size={17} /> 开始蓝牙一键配网
              </button>

              {justAdded && (
                <button
                  type="button"
                  className="m-btn m-btn-block"
                  style={{ marginTop: 8 }}
                  onClick={handleClose}
                >
                  暂不配网，直接进入配置
                </button>
              )}
            </>
          )}

          {/* 离线预配置开关（仅在快配表单内且设备离线时显示） */}
          {!online && onToggleSkipOffline && (
            <div className="m-list-item" style={{ borderBottom: "none", marginTop: 8 }}>
              <div>
                <b style={{ fontSize: 13, display: "block" }}>先离线预配置</b>
                <small className="muted">设备暂不在身边？先存到平台，上线后一键补发</small>
              </div>
              <button
                type="button"
                className={`m-switch${skipOffline ? " on" : ""}`}
                onClick={() => onToggleSkipOffline(!skipOffline)}
                aria-label="先离线预配置"
              />
            </div>
          )}
      </div>
    </BottomSheet>
    <MockScannerSheet
      open={mockScanOpen}
      onClose={() => setMockScanOpen(false)}
      mode="ble"
      zIndex={120}
      onBleResult={applyBleQr}
    />
    <BottomSheet
      open={wifiLocDisclosureOpen}
      title="扫描附近 Wi-Fi 权限说明"
      onClose={() => setWifiLocDisclosureOpen(false)}
      zIndex={125}
    >
      <div className="m-card" style={{ marginBottom: 14 }}>
        <div className="small muted" style={{ lineHeight: 1.6 }}>
          Android 系统要求在读取附近 Wi-Fi 热点名称（SSID）列表前授予「位置信息」权限。本应用仅在本地展示可选 2.4GHz Wi-Fi 供雷达配网使用，<b>不会采集、存储或上传您的地理位置</b>。您也可以选择手动输入 Wi-Fi 名称。
        </div>
      </div>
      <div className="m-row" style={{ gap: 10 }}>
        <button
          type="button"
          className="m-btn"
          style={{ flex: 1 }}
          onClick={() => setWifiLocDisclosureOpen(false)}
        >
          手动输入
        </button>
        <button
          type="button"
          className="m-btn m-btn-primary"
          style={{ flex: 2 }}
          onClick={() => {
            try {
              localStorage.setItem(WIFI_LOCATION_DISCLOSURE_KEY, "1");
            } catch {
              /* 忽略 */
            }
            setWifiLocDisclosureOpen(false);
            void executeScanWifi();
          }}
        >
          了解并继续扫描
        </button>
      </div>
    </BottomSheet>
    </>
  );
}

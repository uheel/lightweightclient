import { Capacitor, CapacitorHttp, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import { Preferences } from "@capacitor/preferences";
import {
  CapacitorBarcodeScanner,
  CapacitorBarcodeScannerAndroidScanningLibrary,
  CapacitorBarcodeScannerTypeHint,
} from "@capacitor/barcode-scanner";
import {
  configureSessionStorage,
  isLocalNetworkServer,
  registerNativeTransport,
  wakeRealtime,
  type NativeFetchInit,
  type NativeFetchResult,
  type Session,
} from "@radar/core/runtime";
import { parseBleTargetQr, parseRadarQr, type ParsedBleQr, type ParsedRadarQr } from "@radar/setup/qr";
import { registerBleProvisioningAdapter } from "@radar/setup/provisioning";
import { cacheDeviceBtInfo, loadInstallerPrefs } from "../storage/installerPrefs";
import {
  createNativeFhkBleAdapter,
  getNativeLocalNetworkPermissionStatus,
  openNativeAppSettings,
  requestNativeLocalNetworkPermission,
} from "./bleProvisioning";
import { serializeFormDataForCapacitor } from "./formData";
import { initKeyboardInsetTracking } from "./keyboardInset";
import { initPredictiveBack } from "./predictiveBack";

const SESSION_KEY = "RC_MOBILE_SESSION";

export const isNativeMobile = () => Capacitor.isNativePlatform();

/** 同步原生状态栏与导航栏浅色/深色图标风格（Android 15+ 边到边由 SystemBars 统一接管） */
export function applyStatusBarTheme(dark: boolean) {
  if (!isNativeMobile()) return;
  SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {});
}

/** 读取原生 App 版本信息（Web 预览环境回退到包版本号） */
export async function getAppVersionInfo(): Promise<{ version: string; build: string }> {
  if (isNativeMobile()) {
    try {
      const info = await App.getInfo();
      return { version: info.version || "0.3.0", build: info.build || "" };
    } catch {
      /* 回退默认版本 */
    }
  }
  return { version: "0.3.0", build: "" };
}

/** 判断目标服务器是否需要向用户申请 Android 17+ 本地网络权限 */
export async function needsLocalNetworkPermission(urlOrHost?: string): Promise<boolean> {
  if (!isNativeMobile() || Capacitor.getPlatform() !== "android") return false;
  if (!isLocalNetworkServer(urlOrHost)) return false;
  const st = await getNativeLocalNetworkPermissionStatus();
  return st.required && !st.granted;
}

/** 申请 Android 17+ 本地网络权限 */
export async function requestLocalNetworkAccess(): Promise<boolean> {
  const res = await requestNativeLocalNetworkPermission();
  return !!res.granted;
}

export { openNativeAppSettings };

/** 初始化 Capacitor 原生桥接：HTTP 传输、持久登录态、前后台唤醒、状态栏与返回键 */
export async function initMobileBridge(): Promise<Session | null> {
  // 注册内置 FHK 原生蓝牙 BLE 配网适配器
  registerBleProvisioningAdapter(createNativeFhkBleAdapter());

  if (isNativeMobile()) {
    // 显式使用 CapacitorHttp.request 绕过 WebView CORS，不劫持全局 fetch，确保 SignalR WebSocket 不受影响
    registerNativeTransport(async (url: string, init: NativeFetchInit): Promise<NativeFetchResult> => {
      if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const headers: Record<string, string> = { ...init.headers };
      let data: unknown = undefined;
      let dataType: "formData" | undefined = undefined;
      if (init.body instanceof FormData) {
        data = await serializeFormDataForCapacitor(init.body);
        dataType = "formData";
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === "content-type") delete headers[k];
        }
        headers["Content-Type"] = "multipart/form-data";
      } else if (typeof init.body === "string") {
        // 如果声明了 JSON，优先传字符串或对象；CapacitorHttp 对字符串 body 透传最稳定
        const ct = headers["content-type"] ?? headers["Content-Type"] ?? "";
        if (ct.includes("application/json")) {
          try {
            data = JSON.parse(init.body);
          } catch {
            data = init.body;
          }
        } else {
          data = init.body;
        }
      }
      const timeout = init.timeoutMs ?? (dataType === "formData" ? 60_000 : 30_000);
      const res = await CapacitorHttp.request({
        url,
        method: init.method,
        headers,
        data,
        ...(dataType ? { dataType } : {}),
        connectTimeout: timeout,
        readTimeout: timeout,
        responseType: "text",
      });
      const text = typeof res.data === "string" ? res.data : JSON.stringify(res.data ?? "");
      const dateHeader =
        res.headers?.Date ?? res.headers?.date ?? (Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === "date")?.[1] as string | undefined);
      return { status: res.status, text, date: dateHeader };
    });

    // 切回前台（如从微信配网小程序回来）立即唤醒 SignalR
    App.addListener("appStateChange", ({ isActive }) => {
      if (isActive) wakeRealtime();
    }).catch(() => {});

    // 状态栏随主题同步（启动后由 applyAppTheme 立即刷新）
    applyStatusBarTheme(
      typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches,
    );
  }

  // 初始化预见性返回调度器（Android 端绑定 PredictiveBackPlugin，浏览器端绑定 Esc）
  initPredictiveBack();

  // 初始化软键盘视口偏移同步，使底部抽屉在软键盘弹出时自动上抬
  initKeyboardInsetTracking();

  // 手机端启用持久化会话（Preferences 原生端走 SharedPreferences/UserDefaults，浏览器端自动回退 localStorage）
  return configureSessionStorage({
    async load() {
      const { value } = await Preferences.get({ key: SESSION_KEY });
      if (!value) return null;
      return JSON.parse(value) as Session;
    },
    async save(s) {
      if (s) {
        await Preferences.set({ key: SESSION_KEY, value: JSON.stringify(s) });
      } else {
        await Preferences.remove({ key: SESSION_KEY });
      }
    },
  });
}

/** 调用原生离线 ZXing 扫码并返回原始字符串（取消时返回 null） */
async function nativeScanRawBarcode(
  scanInstructions = "请将雷达机身二维码或条形码放入框内",
): Promise<string | null> {
  const res = await CapacitorBarcodeScanner.scanBarcode({
    hint: CapacitorBarcodeScannerTypeHint.ALL,
    scanInstructions,
    scanButton: false,
    scanText: "扫码",
    android: {
      // 显式选用 ZXing 离线扫描库，确保国内无 GMS 的华为/小米/OPPO 等机型 100% 开箱即扫
      scanningLibrary: CapacitorBarcodeScannerAndroidScanningLibrary.ZXING,
    },
  });
  const raw = res?.ScanResult?.trim();
  return raw || null;
}

/** 扫描雷达机身二维码（原生端使用离线 ZXing 扫描库，不依赖 Google Play 服务，适配国内安卓机） */
export async function nativeScanBarcode(): Promise<ParsedRadarQr | null> {
  const raw = await nativeScanRawBarcode();
  if (!raw) return null;
  const parsed = parseRadarQr(raw);
  if (parsed) {
    cacheDeviceBtInfo(parsed.sn, {
      btName: parsed.btName,
      btMac: parsed.btMac,
      deviceType: parsed.inferredDeviceType,
    });
  }
  return parsed;
}

/** 扫描雷达二维码以识别并连接蓝牙（支持完整机身码、纯 MAC、FHK_ 广播名及仅含蓝牙字段的码） */
export async function nativeScanBleQr(): Promise<{ raw: string; parsed: ParsedBleQr | null } | null> {
  const raw = await nativeScanRawBarcode("请扫描雷达机身二维码以连接蓝牙");
  if (!raw) return null;
  const parsed = parseBleTargetQr(raw);
  if (parsed?.sn && (parsed.btName || parsed.btMac)) {
    cacheDeviceBtInfo(parsed.sn, {
      btName: parsed.btName,
      btMac: parsed.btMac,
      deviceType: parsed.inferredDeviceType,
    });
  }
  return { raw, parsed };
}

/** 轻触反馈 */
export function hapticLight() {
  if (!isNativeMobile()) return;
  Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
}

/** 收到新联动告警时的震动提醒 */
export function hapticAlert() {
  if (isNativeMobile()) {
    Haptics.notification({ type: NotificationType.Warning }).catch(() => {});
    return;
  }
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    navigator.vibrate([120, 60, 120]);
  }
}

/** 角度进入 ±2° 绿圈 / 配置成功时的震动提醒 */
export function hapticSuccess(force = false) {
  if (!force && !loadInstallerPrefs().hapticOnAngleOk) return;
  if (isNativeMobile()) {
    Haptics.notification({ type: NotificationType.Success }).catch(() => {});
    return;
  }
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    navigator.vibrate([80, 50, 120]);
  }
}

let audioCtx: AudioContext | null = null;

/** 播放轻柔的双音达标提示（不依赖外部音频文件） */
export function playLevelOkTone(force = false) {
  if (!force && !loadInstallerPrefs().soundOnAngleOk) return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const now = audioCtx.currentTime;
    const notes = [880, 1318.5]; // A5 -> E6
    notes.forEach((freq, i) => {
      const osc = audioCtx!.createOscillator();
      const gain = audioCtx!.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.11);
      gain.gain.setValueAtTime(0.001, now + i * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.16, now + i * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.18);
      osc.connect(gain);
      gain.connect(audioCtx!.destination);
      osc.start(now + i * 0.11);
      osc.stop(now + i * 0.11 + 0.2);
    });
  } catch {
    /* 浏览器自动播放限制时静默忽略 */
  }
}

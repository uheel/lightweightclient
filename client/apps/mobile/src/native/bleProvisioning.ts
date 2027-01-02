import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import {
  FHK_BLE_NAME_PREFIX,
  FHK_BLE_SERVICE_UUID,
  parseWifiCapabilities,
  runFhkBleProvisioning,
  type BleAdapterStatus,
  type BleGattTransport,
  type BleProvisioningTarget,
  type LocalNetworkPermissionStatus,
  type NearbyBleDevice,
  type NearbyWifiNetwork,
  type ProvisioningAdapter,
  type ProvisioningProgressEvent,
  type ProvisioningResult,
  type ProvisioningStage,
  type TcpProbeResult,
  type WifiCredentials,
} from "@radar/setup/provisioning";

interface FhkBleNativePlugin {
  getStatus(): Promise<{
    supported: boolean;
    bluetoothEnabled: boolean;
    permissionsGranted: boolean;
    locationEnabled?: boolean;
    androidSdk?: number;
  }>;
  requestBlePermissions(): Promise<{ granted: boolean; bluetoothEnabled: boolean }>;
  getLocalNetworkPermissionStatus(): Promise<LocalNetworkPermissionStatus>;
  requestLocalNetworkPermission(): Promise<LocalNetworkPermissionStatus>;
  openBluetoothSettings(): Promise<void>;
  openLocationSettings(): Promise<void>;
  openAppSettings(): Promise<void>;
  startScan(opts?: { namePrefix?: string; serviceUuid?: string; showAll?: boolean; timeoutMs?: number }): Promise<void>;
  stopScan(): Promise<void>;
  connect(opts: {
    deviceId?: string;
    deviceName?: string;
    serviceUuid: string;
    writeUuid: string;
    notifyUuid: string;
    mtu?: number;
    timeoutMs?: number;
  }): Promise<{ deviceId: string }>;
  write(opts: { base64: string; withoutResponse?: boolean }): Promise<void>;
  disconnect(): Promise<void>;
  scanWifiList(opts?: { silent?: boolean }): Promise<{ networks: NearbyWifiNetwork[] }>;
  probeTcp(opts: { host: string; port: number; timeoutMs?: number }): Promise<TcpProbeResult>;
  addListener(eventName: "bleDeviceFound", listenerFunc: (device: NearbyBleDevice) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "bleScanStopped", listenerFunc: () => void): Promise<PluginListenerHandle>;
  addListener(eventName: "bleScanError", listenerFunc: (err: { code?: number; message?: string }) => void): Promise<PluginListenerHandle>;
  addListener(
    eventName: "bleNotification",
    listenerFunc: (data: { base64: string; hex?: string; utf8?: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "bleDisconnected",
    listenerFunc: (info: { isManual?: boolean; status?: number }) => void,
  ): Promise<PluginListenerHandle>;
}

const FhkBle = registerPlugin<FhkBleNativePlugin>("FhkBle");

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function isNativeBleAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("FhkBle");
}

/** 查询 Android 17+ 本地网络权限状态（低版本或浏览器环境默认返回已授予） */
export async function getNativeLocalNetworkPermissionStatus(): Promise<LocalNetworkPermissionStatus> {
  if (!isNativeBleAvailable()) {
    return { granted: true, required: false };
  }
  try {
    return await FhkBle.getLocalNetworkPermissionStatus();
  } catch {
    return { granted: true, required: false };
  }
}

/** 申请 Android 17+ ACCESS_LOCAL_NETWORK 运行时权限 */
export async function requestNativeLocalNetworkPermission(): Promise<LocalNetworkPermissionStatus> {
  if (!isNativeBleAvailable()) {
    return { granted: true, required: false };
  }
  try {
    return await FhkBle.requestLocalNetworkPermission();
  } catch {
    return { granted: false, required: true };
  }
}

/** 打开系统应用权限详情页（用户曾拒绝权限时的快捷跳转） */
export async function openNativeAppSettings(): Promise<void> {
  if (!isNativeBleAvailable()) return;
  await FhkBle.openAppSettings().catch(() => {});
}

/** 创建基于 Capacitor 原生 FhkBlePlugin 的 BLE 配网适配器 */
export function createNativeFhkBleAdapter(): ProvisioningAdapter {
  return {
    id: "fhk-native-ble",
    name: "FHK 原生蓝牙配网",

    async isSupported(): Promise<boolean> {
      if (!isNativeBleAvailable()) return false;
      try {
        const st = await FhkBle.getStatus();
        return !!st.supported;
      } catch {
        return false;
      }
    },

    async getStatus(): Promise<BleAdapterStatus> {
      if (!isNativeBleAvailable()) {
        return { supported: false, bluetoothEnabled: false, permissionsGranted: false };
      }
      try {
        const st = await FhkBle.getStatus();
        return {
          supported: !!st.supported,
          bluetoothEnabled: !!st.bluetoothEnabled,
          permissionsGranted: !!st.permissionsGranted,
          locationEnabled: st.locationEnabled,
          androidSdk: st.androidSdk,
        };
      } catch {
        return { supported: false, bluetoothEnabled: false, permissionsGranted: false };
      }
    },

    async requestPermissions(): Promise<boolean> {
      if (!isNativeBleAvailable()) return false;
      const res = await FhkBle.requestBlePermissions();
      return !!res.granted;
    },

    async getLocalNetworkPermissionStatus(): Promise<LocalNetworkPermissionStatus> {
      return getNativeLocalNetworkPermissionStatus();
    },

    async requestLocalNetworkPermission(): Promise<LocalNetworkPermissionStatus> {
      return requestNativeLocalNetworkPermission();
    },

    async openBluetoothSettings(): Promise<void> {
      if (!isNativeBleAvailable()) return;
      await FhkBle.openBluetoothSettings();
    },

    async openLocationSettings(): Promise<void> {
      if (!isNativeBleAvailable()) return;
      await FhkBle.openLocationSettings();
    },

    async openAppSettings(): Promise<void> {
      await openNativeAppSettings();
    },

    async scanNearbyDevices(
      onDevice: (device: NearbyBleDevice) => void,
      options?: { timeoutMs?: number; namePrefix?: string; showAll?: boolean; onStopped?: () => void },
    ): Promise<() => Promise<void>> {
      if (!isNativeBleAvailable()) {
        throw new Error("当前运行在浏览器预览模式，请在手机 App 中使用蓝牙扫描");
      }
      const perm = await FhkBle.requestBlePermissions();
      if (!perm.granted) {
        throw new Error("未授予蓝牙权限，请在系统设置中开启“附近设备/蓝牙”权限");
      }
      if (!perm.bluetoothEnabled) {
        throw new Error("手机蓝牙未开启，请先打开蓝牙后再扫描");
      }

      const foundHandle = await FhkBle.addListener("bleDeviceFound", onDevice);
      let stopped = false;
      let stoppedHandle: PluginListenerHandle | null = null;
      const stop = async () => {
        if (stopped) return;
        stopped = true;
        await FhkBle.stopScan().catch(() => {});
        await foundHandle.remove().catch(() => {});
        await stoppedHandle?.remove().catch(() => {});
        options?.onStopped?.();
      };
      stoppedHandle = await FhkBle.addListener("bleScanStopped", () => {
        if (!stopped) {
          stopped = true;
          void foundHandle.remove().catch(() => {});
          void stoppedHandle?.remove().catch(() => {});
          options?.onStopped?.();
        }
      });

      try {
        await FhkBle.startScan({
          namePrefix: options?.namePrefix ?? FHK_BLE_NAME_PREFIX,
          serviceUuid: FHK_BLE_SERVICE_UUID,
          showAll: !!options?.showAll,
          timeoutMs: options?.timeoutMs ?? 20_000,
        });
      } catch (e) {
        await stop();
        throw e;
      }
      return stop;
    },

    async scanNearbyWifi(options?: { silent?: boolean }): Promise<NearbyWifiNetwork[]> {
      if (!isNativeBleAvailable()) return [];
      const res = await FhkBle.scanWifiList(options?.silent ? { silent: true } : undefined);
      return (res?.networks ?? []).map((n) => ({
        ...n,
        securityHint: n.securityHint ?? parseWifiCapabilities(n.capabilities),
      }));
    },

    async probeTcp(host: string, port: number, timeoutMs = 4000): Promise<TcpProbeResult> {
      if (!isNativeBleAvailable()) {
        return { reachable: true };
      }
      try {
        return await FhkBle.probeTcp({ host, port, timeoutMs });
      } catch (e) {
        return {
          reachable: false,
          errorType: "network",
          error: e instanceof Error ? e.message : String(e),
        };
      }
    },

    async checkDeviceAdvertising(
      target: { mac?: string; name?: string },
      timeoutMs = 4500,
    ): Promise<{ found: boolean; rssi?: number }> {
      if (!isNativeBleAvailable()) return { found: false };
      const targetMac = target.mac?.trim().toUpperCase();
      const targetMacCompact = targetMac ? targetMac.replace(/:/g, "") : "";
      const targetName = target.name?.trim().toLowerCase();
      if (!targetMac && !targetName) return { found: false };

      try {
        const st = await FhkBle.getStatus();
        if (!st.supported || !st.bluetoothEnabled || !st.permissionsGranted) return { found: false };
        if (st.androidSdk !== undefined && st.androidSdk <= 30 && st.locationEnabled === false) return { found: false };
      } catch {
        return { found: false };
      }

      return new Promise<{ found: boolean; rssi?: number }>((resolve) => {
        let settled = false;
        let foundHandle: PluginListenerHandle | null = null;
        let stoppedHandle: PluginListenerHandle | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const finish = (res: { found: boolean; rssi?: number }) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          void FhkBle.stopScan().catch(() => {});
          void foundHandle?.remove().catch(() => {});
          void stoppedHandle?.remove().catch(() => {});
          resolve(res);
        };

        void (async () => {
          try {
            foundHandle = await FhkBle.addListener("bleDeviceFound", (dev) => {
              const mac = (dev.mac || dev.id || "").trim().toUpperCase();
              const name = (dev.name || "").trim().toLowerCase();
              const matched =
                (!!targetMac && mac === targetMac) ||
                (!!targetName && name === targetName) ||
                (!!targetMacCompact && name.toUpperCase().includes(targetMacCompact));
              if (matched) {
                finish({ found: true, rssi: dev.rssi });
              }
            });
            stoppedHandle = await FhkBle.addListener("bleScanStopped", () => {
              finish({ found: false });
            });
            timer = setTimeout(() => finish({ found: false }), timeoutMs + 300);
            await FhkBle.startScan({
              namePrefix: FHK_BLE_NAME_PREFIX,
              serviceUuid: FHK_BLE_SERVICE_UUID,
              showAll: !targetName?.startsWith(FHK_BLE_NAME_PREFIX.toLowerCase()),
              timeoutMs,
            });
          } catch {
            finish({ found: false });
          }
        })();
      });
    },

    async scanAndProvision(
      target: BleProvisioningTarget,
      wifi: WifiCredentials,
      onStage?: (stage: ProvisioningStage, detail?: string, progress?: ProvisioningProgressEvent) => void,
      options?: { signal?: AbortSignal },
    ): Promise<ProvisioningResult> {
      if (!isNativeBleAvailable()) {
        const msg = "浏览器预览模式不支持原生蓝牙，请在 Android 手机 App 中使用蓝牙配网";
        onStage?.("error", msg, { stage: "error", detail: msg });
        return { ok: false, message: msg, failureCode: "ble_unsupported" };
      }

      const perm = await FhkBle.requestBlePermissions();
      if (!perm.granted) {
        const msg = "未授予蓝牙权限，请允许“附近设备 / 蓝牙”权限后重试";
        onStage?.("error", msg, { stage: "error", detail: msg });
        return { ok: false, message: msg, failureCode: "ble_permission_denied" };
      }
      if (!perm.bluetoothEnabled) {
        const msg = "手机蓝牙未开启，请先打开蓝牙后重试";
        onStage?.("error", msg, { stage: "error", detail: msg });
        return { ok: false, message: msg, failureCode: "ble_off" };
      }
      const st = await FhkBle.getStatus().catch(() => undefined);
      if (st?.androidSdk !== undefined && st.androidSdk <= 30 && st.locationEnabled === false) {
        const msg = "系统定位开关未打开，请先开启手机位置信息后再连接蓝牙";
        onStage?.("error", msg, { stage: "error", detail: msg });
        return { ok: false, message: msg, failureCode: "location_off" };
      }

      const notifyListeners = new Set<(bytes: Uint8Array) => void>();
      const disconnectListeners = new Set<(info: { isManual?: boolean; error?: string; status?: number }) => void>();

      const notifyHandle = await FhkBle.addListener("bleNotification", (ev) => {
        if (!ev?.base64) return;
        try {
          const bytes = base64ToBytes(ev.base64);
          for (const fn of notifyListeners) fn(bytes);
        } catch {
          /* 忽略畸形包 */
        }
      });

      const disconnectHandle = await FhkBle.addListener("bleDisconnected", (info) => {
        for (const fn of disconnectListeners) fn({ isManual: info?.isManual, status: info?.status });
      });

      const transport: BleGattTransport = {
        async connect(params) {
          await FhkBle.connect({
            deviceId: params.deviceId,
            deviceName: params.deviceName,
            serviceUuid: params.serviceUuid,
            writeUuid: params.writeUuid,
            notifyUuid: params.notifyUuid,
            mtu: params.mtu,
            timeoutMs: params.timeoutMs,
          });
        },
        async write(bytes, withoutResponse = true) {
          await FhkBle.write({
            base64: bytesToBase64(bytes),
            withoutResponse,
          });
        },
        onNotification(listener) {
          notifyListeners.add(listener);
          return () => notifyListeners.delete(listener);
        },
        onDisconnected(listener) {
          disconnectListeners.add(listener);
          return () => disconnectListeners.delete(listener);
        },
        async disconnect() {
          await FhkBle.disconnect();
        },
      };

      try {
        return await runFhkBleProvisioning(
          transport,
          target,
          wifi,
          (ev) => onStage?.(ev.stage, ev.detail, ev),
          { signal: options?.signal },
        );
      } finally {
        notifyListeners.clear();
        disconnectListeners.clear();
        await notifyHandle.remove().catch(() => {});
        await disconnectHandle.remove().catch(() => {});
      }
    },
  };
}

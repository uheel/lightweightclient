/**
 * 雷达配网扩展契约（二期内置蓝牙 BLE 配网预留）。
 *
 * 第一期采用「微信官方配网小程序引导 / 4G 与网线直连 + App 自动上线检测」模式；
 * 机身二维码解析器已提前保存 btName / btMac，二期拿到硬件 BLE 服务与特征值协议后，
 * 只需实现 ProvisioningAdapter 并注册即可无缝切换到 App 内一键蓝牙配网。
 */

export interface BleProvisioningTarget {
  sn: string;
  deviceType?: number;
  btName?: string;
  btMac?: string;
}

export interface WifiCredentials {
  ssid: string;
  password: string;
}

export type ProvisioningStage =
  | "scanning_ble"
  | "connecting_ble"
  | "sending_wifi"
  | "waiting_network"
  | "done"
  | "error";

export interface ProvisioningResult {
  ok: boolean;
  message?: string;
}

export interface ProvisioningAdapter {
  readonly id: string;
  readonly name: string;
  isSupported(): Promise<boolean>;
  scanAndProvision(
    target: BleProvisioningTarget,
    wifi: WifiCredentials,
    onStage?: (stage: ProvisioningStage, detail?: string) => void,
  ): Promise<ProvisioningResult>;
}

export const MINI_PROGRAM_PROVISIONING_INFO = {
  title: "Wi-Fi 雷达配网引导",
  subtitle: "微信扫一扫打开配网小程序，连上 2.4GHz Wi-Fi 后本页自动检测上线",
  steps: [
    "给雷达接通电源，等待指示灯闪烁进入待配网状态",
    "用微信扫描下方小程序码，选择对应设备并输入现场 2.4GHz Wi-Fi",
    "配网后约 30～60 秒雷达自动联网（4G / 网线款插上通电即上线）",
  ],
} as const;

let registeredBleAdapter: ProvisioningAdapter | null = null;

export function registerBleProvisioningAdapter(adapter: ProvisioningAdapter | null) {
  registeredBleAdapter = adapter;
}

export function getBleProvisioningAdapter(): ProvisioningAdapter | null {
  return registeredBleAdapter;
}

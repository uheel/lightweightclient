import { ShieldCheck, Info, Lock, UserX } from "lucide-react";
import { APP_NAME } from "./BrandLogo";
import { BottomSheet } from "./BottomSheet";

export const PRIVACY_POLICY_URL = "https://rd.igoodlife.com/privacy";

export function PrivacyComplianceSheet({
  open,
  onClose,
  zIndex = 130,
}: {
  open: boolean;
  onClose: () => void;
  zIndex?: number;
}) {
  return (
    <BottomSheet open={open} title="隐私政策与合规说明" onClose={onClose} zIndex={zIndex}>
      <div className="m-card">
        <div className="m-card-head">
          <h3>
            <Info size={15} color="var(--rc-primary)" /> 非医疗器械声明
          </h3>
        </div>
        <div className="small muted" style={{ lineHeight: 1.6 }}>
          {APP_NAME} 展示的实时心率、呼吸率、在离床状态、睡眠摘要及跌倒等告警信息仅供日常看护与现场运维参考，不构成医疗诊断、治疗建议或临床急救依据。如遇紧急健康状况，请立即联系专业医疗机构或拨打当地急救电话。
        </div>
      </div>

      <div className="m-card">
        <div className="m-card-head">
          <h3>
            <ShieldCheck size={15} color="var(--rc-primary)" /> 权限使用说明
          </h3>
        </div>
        <div className="small muted" style={{ display: "flex", flexDirection: "column", gap: 6, lineHeight: 1.55 }}>
          <div>• <b>相机</b>：仅用于扫描雷达设备二维码及现场勘察/验收拍照上传。</div>
          <div>• <b>蓝牙与附近设备</b>：仅用于近距离连接雷达硬件下发 Wi-Fi 与服务器配网参数。</div>
          <div>• <b>本地网络</b>：仅在运维人员连接客户私有化内网服务器或探测内网 MQTT 端口时使用。</div>
          <div>• <b>位置信息</b>：仅用于读取附近 Wi-Fi 列表（及 Android 11 以下系统蓝牙扫描），本应用不采集、不存储也不上传您的地理位置。</div>
        </div>
      </div>

      <div className="m-card">
        <div className="m-card-head">
          <h3>
            <Lock size={15} color="var(--rc-primary)" /> 数据传输与安全
          </h3>
        </div>
        <div className="small muted" style={{ lineHeight: 1.6 }}>
          连接官方平台时全程采用 HTTPS / WSS 加密传输；连接企业私有化内网服务器时数据仅在所选服务器与设备间流转。本地会话凭据与离线缓存已禁止参与系统云备份及跨设备迁移。
        </div>
      </div>

      <div className="m-card" style={{ marginBottom: 4 }}>
        <div className="m-card-head">
          <h3>
            <UserX size={15} color="var(--rc-primary)" /> 账号与隐私权利
          </h3>
        </div>
        <div className="small muted" style={{ lineHeight: 1.6 }}>
          本应用账号由所属机构管理员在管理平台统一开通与分配。如需注销账号、撤销授权或删除个人相关数据，请联系所属机构管理员或通过官方服务支持渠道提交申请。
        </div>
      </div>
    </BottomSheet>
  );
}

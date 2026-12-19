import { Wifi } from "lucide-react";
import { MINI_PROGRAM_PROVISIONING_INFO } from "@radar/setup/provisioning";
import provisioningQr from "../assets/provisioning-qr.jpg";
import { BottomSheet } from "./BottomSheet";

export function ProvisioningSheet({
  open,
  onClose,
  sn,
  online,
  btName,
  btMac,
  skipOffline,
  onToggleSkipOffline,
}: {
  open: boolean;
  onClose: () => void;
  sn: string;
  online: boolean;
  btName?: string;
  btMac?: string;
  skipOffline: boolean;
  onToggleSkipOffline: (v: boolean) => void;
}) {
  return (
    <BottomSheet open={open} title={MINI_PROGRAM_PROVISIONING_INFO.title} onClose={onClose}>
      <div
        className={online ? "m-info-banner" : "m-warn-banner"}
        style={{ marginBottom: 12, display: "flex", alignItems: "center", gap: 8 }}
      >
        <Wifi size={16} />
        <span>
          {online ? `设备 ${sn} 已成功在线！可直接关闭本页继续配置。` : `正在每 4 秒自动检测 ${sn} 上线状态…`}
        </span>
      </div>

      <div style={{ textAlign: "center", marginBottom: 14 }}>
        <img
          src={provisioningQr}
          alt="雷达配网微信小程序码"
          style={{ width: 184, height: 184, borderRadius: 12, border: "1px solid var(--rc-border)" }}
        />
        <div className="small muted" style={{ marginTop: 6 }}>
          长按保存或用另一台手机微信扫一扫打开配网小程序
        </div>
      </div>

      <div className="m-card" style={{ marginBottom: 12, background: "var(--rc-subtle-bg)", border: "none" }}>
        {MINI_PROGRAM_PROVISIONING_INFO.steps.map((s, i) => (
          <div key={i} style={{ display: "flex", gap: 8, marginBottom: i < 2 ? 8 : 0, fontSize: 13 }}>
            <span
              style={{
                width: 20,
                height: 20,
                borderRadius: "50%",
                background: "var(--rc-primary)",
                color: "#fff",
                fontSize: 11,
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              {i + 1}
            </span>
            <span>{s}</span>
          </div>
        ))}
      </div>

      {(btName || btMac) && (
        <div className="m-info-banner" style={{ marginBottom: 12 }}>
          已记录该设备蓝牙信息（预留二期 App 内一键蓝牙配网）：
          <div className="mono" style={{ marginTop: 4 }}>
            {btName ? `名称: ${btName}` : ""} {btMac ? `MAC: ${btMac}` : ""}
          </div>
        </div>
      )}

      {!online && (
        <div className="m-list-item" style={{ borderBottom: "none" }}>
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

      <button type="button" className="m-btn m-btn-primary m-btn-block" style={{ marginTop: 10 }} onClick={onClose}>
        {online ? "设备已在线，返回配置" : "我已了解，返回等待"}
      </button>
    </BottomSheet>
  );
}

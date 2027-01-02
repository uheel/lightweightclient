import { useState } from "react";
import { QrCode } from "lucide-react";
import {
  parseBleTargetQr,
  parseRadarQr,
  SAMPLE_RADAR_QRS,
  type ParsedBleQr,
  type ParsedRadarQr,
} from "@radar/setup/qr";
import { cacheDeviceBtInfo } from "../storage/installerPrefs";
import { BottomSheet } from "./BottomSheet";

/** 浏览器调试态使用的模拟扫码弹窗（内置真实二维码样本） */
export function MockScannerSheet({
  open,
  onClose,
  onResult,
  mode = "radar",
  onBleResult,
  zIndex = 100,
}: {
  open: boolean;
  onClose: () => void;
  onResult?: (parsed: ParsedRadarQr) => void;
  mode?: "radar" | "ble";
  onBleResult?: (parsed: ParsedBleQr) => void;
  zIndex?: number;
}) {
  const [raw, setRaw] = useState("");
  const [err, setErr] = useState("");

  function submit(text: string) {
    if (mode === "ble") {
      const parsed = parseBleTargetQr(text);
      if (!parsed) {
        setErr("未能识别出有效的蓝牙地址或雷达 SN，请检查内容");
        return;
      }
      if (parsed.sn && (parsed.btName || parsed.btMac)) {
        cacheDeviceBtInfo(parsed.sn, {
          btName: parsed.btName,
          btMac: parsed.btMac,
          deviceType: parsed.inferredDeviceType,
        });
      }
      setErr("");
      setRaw("");
      onBleResult?.(parsed);
      return;
    }

    const parsed = parseRadarQr(text);
    if (!parsed) {
      setErr("未能识别出有效的雷达 SN，请检查内容");
      return;
    }
    cacheDeviceBtInfo(parsed.sn, {
      btName: parsed.btName,
      btMac: parsed.btMac,
      deviceType: parsed.inferredDeviceType,
    });
    setErr("");
    setRaw("");
    onResult?.(parsed);
  }

  return (
    <BottomSheet
      open={open}
      title={mode === "ble" ? "扫码连接蓝牙（模拟录入）" : "扫码 / 模拟录入"}
      zIndex={zIndex}
      onClose={onClose}
    >
      <div className="m-info-banner" style={{ marginBottom: 12 }}>
        当前在浏览器环境下运行，无法拉起原生相机。你可以直接粘贴雷达二维码原始文本，或点下方真实样本一键体验：
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
        <button type="button" className="m-btn m-btn-soft m-btn-block" onClick={() => submit(SAMPLE_RADAR_QRS.aio6)}>
          <QrCode size={16} /> 6 型 AIO · Wi-Fi 版（20 位第 6 位=0）
        </button>
        <button type="button" className="m-btn m-btn-soft m-btn-block" onClick={() => submit(SAMPLE_RADAR_QRS.aio6_4g)}>
          <QrCode size={16} /> 6 型 AIO · 4G 版（20 位第 6 位=1）
        </button>
        <button type="button" className="m-btn m-btn-soft m-btn-block" onClick={() => submit(SAMPLE_RADAR_QRS.ultra13)}>
          <QrCode size={16} /> 13 型 UltraFall · Wi-Fi 版（16 位第 4 位=1）
        </button>
        <button type="button" className="m-btn m-btn-soft m-btn-block" onClick={() => submit(SAMPLE_RADAR_QRS.ultra13_4g)}>
          <QrCode size={16} /> 13 型 UltraFall · 4G 版（16 位第 4 位=2）
        </button>
        {mode === "ble" && (
          <button type="button" className="m-btn m-btn-soft m-btn-block" onClick={() => submit("FHK_E98A3F95163C")}>
            <QrCode size={16} /> 仅蓝牙名 / MAC（FHK_E98A3F95163C）
          </button>
        )}
      </div>
      <div className="m-field">
        <div className="m-label">{mode === "ble" ? "粘贴二维码文本、蓝牙名、MAC 或 SN" : "粘贴二维码文本或纯 SN"}</div>
        <textarea
          className="m-input mono"
          style={{ height: 84, padding: 10, fontSize: 12, resize: "none" }}
          value={raw}
          onChange={(e) => {
            setRaw(e.target.value);
            setErr("");
          }}
          placeholder={
            mode === "ble"
              ? '例如 {"radar_DID":"...","BT_name":"FHK_...","BT_DID":"E9:8A:3F:95:16:3C"} 或 MAC 地址'
              : '例如 {"id":"01513CDC7570C50D","bt":"3CDC7570C50E"}'
          }
        />
      </div>
      {err && <div className="m-err-banner">{err}</div>}
      <button type="button" className="m-btn m-btn-primary m-btn-block" onClick={() => submit(raw)}>
        解析并继续
      </button>
    </BottomSheet>
  );
}

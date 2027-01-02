import { useEffect, useState } from "react";
import { Bluetooth, Building2, Loader2, Plus, Signal, Wifi } from "lucide-react";
import { createRadar, findRadarBySn, type Radar } from "@radar/setup/api/device";
import { hardwareSeriesLabel, networkTypeLabel, type ParsedRadarQr } from "@radar/setup/qr";
import { BottomSheet } from "./BottomSheet";
import { SelectField } from "./OptionPickerSheet";
import { useToast } from "./Toast";

const FALLBACK_RADAR_TYPES = [
  { value: 6, label: "AIO Care Terminal (6)" },
  { value: 13, label: "FallSense Terminal (13)" },
  { value: 15, label: "FallSense Calling Terminal (15)" },
];

const DUPLICATE_SN_RE = /already\s*exists|已存在|重复/i;

function defaultDeviceNameOf(sn: string): string {
  const tail = sn.trim().slice(-4).toUpperCase();
  return tail ? `雷达-${tail}` : "新雷达";
}

export function AddDeviceSheet({
  open,
  parsed,
  orgId,
  orgName,
  radarTypes,
  onClose,
  onCreated,
  onFoundExisting,
}: {
  open: boolean;
  parsed: ParsedRadarQr | null;
  orgId: string;
  orgName: string;
  radarTypes: { value: number; label: string }[];
  onClose: () => void;
  onCreated: (device: Radar, parsed: ParsedRadarQr) => void;
  onFoundExisting: (device: Radar) => void;
}) {
  const toast = useToast();
  const [deviceType, setDeviceType] = useState("");
  const [typeInferred, setTypeInferred] = useState(false);
  const [deviceName, setDeviceName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [duplicateExisting, setDuplicateExisting] = useState<Radar>();

  useEffect(() => {
    if (!open || !parsed) return;
    setDeviceType(parsed.inferredDeviceType !== undefined ? String(parsed.inferredDeviceType) : "");
    setTypeInferred(parsed.inferredDeviceType !== undefined);
    setDeviceName(defaultDeviceNameOf(parsed.sn));
    setDescription("");
    setSaving(false);
    setError("");
    setDuplicateExisting(undefined);
  }, [open, parsed?.sn, parsed?.inferredDeviceType]);

  const typeOptions = (radarTypes.length ? radarTypes : FALLBACK_RADAR_TYPES).map((t) => ({
    value: String(t.value),
    label: t.label,
  }));

  async function handleSubmit() {
    if (!parsed || saving) return;
    const dt = Number(deviceType);
    if (!deviceType || !Number.isFinite(dt) || dt <= 0) {
      toast("请选择设备型号", "warn");
      return;
    }
    const trimmedName = deviceName.trim();
    if (!trimmedName) {
      toast("请输入设备名称", "warn");
      return;
    }
    if (trimmedName.length > 32) {
      toast("设备名称最多 32 个字符", "warn");
      return;
    }

    setSaving(true);
    setError("");
    setDuplicateExisting(undefined);
    try {
      const createdId = await createRadar({
        sn: parsed.sn,
        deviceName: trimmedName,
        deviceType: dt,
        description: description.trim() || undefined,
      });
      const fetched = await findRadarBySn(parsed.sn, { priority: "high", timeoutMs: 8000 }).catch(() => undefined);
      const created: Radar = fetched ?? {
        id: typeof createdId === "string" ? createdId : "",
        sn: parsed.sn,
        deviceName: trimmedName,
        deviceType: dt,
        orgId,
        orgName,
        isOnline: false,
        isDisabled: false,
      };
      onCreated(created, parsed);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (DUPLICATE_SN_RE.test(msg)) {
        const hit = await findRadarBySn(parsed.sn, { priority: "high", timeoutMs: 6000 }).catch(() => undefined);
        if (hit) {
          if (hit.isDisabled) {
            setError(`该设备（${parsed.sn}）已在当前机构但处于停用状态，请在平台启用后再操作。`);
          } else {
            setDuplicateExisting(hit);
            setError(`当前机构已存在该设备「${hit.deviceName || hit.sn}」，无需重复添加。`);
          }
        } else {
          setError("该 SN 已在平台其他机构登记（全平台唯一），无法重复添加。请核对当前所属机构，或联系管理员转移设备。");
        }
      } else {
        setError(`添加设备失败：${msg}`);
      }
    } finally {
      setSaving(false);
    }
  }

  const nt = parsed?.networkType ?? "unknown";
  const series = parsed?.hardwareSeries ?? "unknown";
  const hasBt = !!(parsed?.btName || parsed?.btMac);

  const flowHint =
    nt === "wifi"
      ? "识别为 Wi-Fi 版，确认添加后将自动引导进入蓝牙配网，完成后进入雷达配置。"
      : nt === "4g"
        ? "识别为 4G 版，通电后将自动联网上线，确认添加后将跳过配网直接进入雷达配置。"
        : "未能按 SN 规则识别 Wi-Fi / 4G，确认添加后直接进入配置页，可按需手动发起配网。";

  return (
    <BottomSheet
      open={open && !!parsed}
      title="添加新设备"
      canDismiss={!saving}
      onBlocked={() => toast("正在提交设备，请稍候", "info")}
      onClose={() => !saving && onClose()}
    >
      {parsed && (
        <div>
          {/* 设备识别摘要卡 */}
          <div className="m-add-dev-card">
            <div className="m-add-dev-sn-row">
              <span className="small muted">序列号 (SN)</span>
              <b className="mono m-add-dev-sn">{parsed.sn}</b>
            </div>

            <div className="m-filter-row" style={{ marginTop: 8, marginBottom: 8 }}>
              <span className={`m-chip ${nt === "wifi" ? "primary" : nt === "4g" ? "ok" : "warn"}`}>
                {nt === "wifi" ? <Wifi size={12} /> : nt === "4g" ? <Signal size={12} /> : null}
                {networkTypeLabel(nt)}
              </span>
              {series !== "unknown" && <span className="m-chip">{hardwareSeriesLabel(series)}</span>}
              {hasBt && (
                <span className="m-chip">
                  <Bluetooth size={12} /> 已读蓝牙信息
                </span>
              )}
            </div>

            <div className="m-add-dev-org">
              <Building2 size={13} style={{ flexShrink: 0 }} />
              <span>添加到当前机构：{orgName}</span>
            </div>
          </div>

          <div className={nt === "unknown" ? "m-warn-banner" : "m-info-banner"} style={{ marginBottom: 14 }}>
            {flowHint}
          </div>

          {/* 设备型号 */}
          <div className="m-field">
            <div className="m-label">
              <span>设备型号 *</span>
              {typeInferred ? (
                <span className="m-chip ok">已自动识别</span>
              ) : (
                <span className="m-chip warn">请确认型号</span>
              )}
            </div>
            <SelectField
              title="选择雷达型号"
              value={deviceType}
              placeholder="请选择设备型号"
              options={typeOptions}
              disabled={saving}
              onChange={(v) => {
                setDeviceType(v);
                setTypeInferred(false);
                setError("");
              }}
            />
          </div>

          {/* 设备名称 */}
          <div className="m-field">
            <div className="m-label">
              <span>设备名称 *</span>
              <span className="small muted">{deviceName.trim().length}/32</span>
            </div>
            <input
              className="m-input"
              maxLength={32}
              disabled={saving}
              value={deviceName}
              onChange={(e) => {
                setDeviceName(e.target.value);
                setError("");
              }}
              placeholder="例如 302卧室雷达"
            />
            <div className="small muted" style={{ marginTop: 4 }}>
              可直接使用默认名称，后续绑定房间时可随时修改
            </div>
          </div>

          {/* 备注（选填） */}
          <div className="m-field">
            <div className="m-label">
              <span>备注（选填）</span>
            </div>
            <input
              className="m-input"
              maxLength={200}
              disabled={saving}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="可留空，如楼栋/位置备注"
            />
          </div>

          {error && (
            <div className="m-err-banner" style={{ marginTop: 12 }}>
              <div>{error}</div>
              {duplicateExisting && (
                <button
                  type="button"
                  className="m-btn m-btn-soft m-btn-sm m-btn-block"
                  style={{ marginTop: 8 }}
                  onClick={() => onFoundExisting(duplicateExisting)}
                >
                  直接进入「{duplicateExisting.deviceName || duplicateExisting.sn}」配置页
                </button>
              )}
            </div>
          )}

          <div className="m-row" style={{ gap: 8, marginTop: 14 }}>
            <button
              type="button"
              className="m-btn"
              style={{ flex: 0.7 }}
              disabled={saving}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-lg"
              style={{ flex: 1.5 }}
              disabled={saving || !deviceType || !deviceName.trim()}
              onClick={() => void handleSubmit()}
            >
              {saving ? (
                <>
                  <Loader2 size={17} className="spin" /> 正在添加到平台…
                </>
              ) : nt === "wifi" ? (
                <>
                  <Bluetooth size={17} /> 确认添加并进入配网
                </>
              ) : (
                <>
                  <Plus size={17} /> 确认添加并进入配置
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </BottomSheet>
  );
}

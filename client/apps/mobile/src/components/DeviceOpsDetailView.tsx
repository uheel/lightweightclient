import { useEffect, useState } from "react";
import {
  Bluetooth,
  CheckCircle2,
  ChevronLeft,
  Compass,
  Copy,
  Eye,
  FileCheck2,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Wrench,
} from "lucide-react";
import { session } from "@radar/core/runtime";
import {
  checkPointAcceptanceEligibility,
  DELIVERY_CONCLUSION_META,
  SURVEY_CONCLUSION_META,
  type FieldSurveySummary,
  type PointAcceptanceSummary,
} from "@radar/setup/api/delivery";
import { getLatestAngle, type Radar } from "@radar/setup/api/device";
import type { Room } from "@radar/setup/api/room";
import { classifyRadarSn, networkTypeLabel } from "@radar/setup/qr";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import { mountOf, type QlConfig as RadarLayoutConfig } from "@radar/setup/rooms/qinglan";
import { reissueRadarConfig } from "@radar/setup/setup/engine";
import { getCachedBtInfo } from "../storage/installerPrefs";
import { LiveVerifyCanvas } from "./LiveVerifyCanvas";
import { MobileAngleCalibrator } from "./MobileAngleCalibrator";
import { MobileLogPanel } from "./MobileLogPanel";
import { MobileOtaPanel } from "./MobileOtaPanel";
import { MobileParamControlPanel } from "./MobileParamControlPanel";
import { PointAcceptanceSheet } from "./delivery/PointAcceptanceSheet";
import { OpsWorkOrderRmaSheet } from "./OpsWorkOrderRmaSheet";
import { ProvisioningSheet } from "./ProvisioningSheet";
import { useToast } from "./Toast";

export type OpsDetailTab = "debug" | "params" | "logs" | "ops";

export function DeviceOpsDetailView({
  device,
  roomObj,
  online,
  layoutCfg,
  roomSizeM,
  deliveryPointSummary,
  linkedSurvey,
  initialTab = "debug",
  onBack,
  onConfigureDevice,
  onMutated,
}: {
  device: Radar;
  roomObj?: Room;
  online: boolean;
  layoutCfg?: RadarLayoutConfig;
  roomSizeM: { w: number; l: number };
  deliveryPointSummary?: PointAcceptanceSummary;
  linkedSurvey?: FieldSurveySummary;
  initialTab?: OpsDetailTab;
  onBack: () => void;
  onConfigureDevice: (d: Radar) => void;
  onMutated: () => void;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<OpsDetailTab>(initialTab);
  const [debugPane, setDebugPane] = useState<"live" | "angle">("live");
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [rmaOpen, setRmaOpen] = useState(false);
  const [provOpen, setProvOpen] = useState(false);
  const [reissuing, setReissuing] = useState(false);
  const [latestAngle, setLatestAngle] = useState<{ x: number; y: number; z: number } | undefined>();

  const netType = classifyRadarSn(device.sn).networkType;

  useEffect(() => {
    setTab(initialTab);
  }, [device.sn, initialTab]);

  useEffect(() => {
    let alive = true;
    getLatestAngle(device.sn, device.deviceType)
      .then((hb) => {
        if (alive && hb) setLatestAngle({ x: hb.x, y: hb.y, z: hb.z });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [device.sn, device.deviceType]);

  async function handleCopySn() {
    try {
      await navigator.clipboard.writeText(device.sn);
      toast("已复制设备 SN", "ok");
    } catch {
      toast(device.sn, "info");
    }
  }

  async function handleQuickReissue() {
    if (!layoutCfg) return toast("当前房间尚未保存该雷达的区域配置", "warn");
    setReissuing(true);
    try {
      await reissueRadarConfig(device.sn, layoutCfg);
      toast("区域配置已补发到雷达", "ok");
    } catch (e) {
      toast(`补发失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setReissuing(false);
    }
  }

  const accepted = !!deliveryPointSummary?.passed;
  const latestReportNo = deliveryPointSummary?.reportNo;
  const acceptElig = checkPointAcceptanceEligibility({
    sn: device.sn,
    roomId: device.roomId,
    isDisabled: device.isDisabled,
    online,
  });
  const canOpenAccept = acceptElig.allowed || !!deliveryPointSummary;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--md-surface)" }}>
      {/* Top Asset Header */}
      <div
        style={{
          padding: "calc(10px + env(safe-area-inset-top)) 14px 10px",
          background: "var(--md-surface-card)",
          borderBottom: "1px solid var(--rc-border)",
          flexShrink: 0,
        }}
      >
        <div className="m-row" style={{ gap: 10, marginBottom: 8 }}>
          <button type="button" className="m-round-icon-btn" onClick={onBack} aria-label="返回设备列表">
            <ChevronLeft size={18} />
          </button>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="m-row" style={{ gap: 6 }}>
              <span className={`m-status-dot ${online ? "online" : ""}`} />
              <b style={{ fontSize: 16, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {device.roomName || device.deviceName || "未命名雷达"}
              </b>
              {accepted && <span className="m-chip ok" style={{ fontSize: 10, padding: "1px 6px" }}>已验收</span>}
            </div>
            <div className="m-row small muted" style={{ gap: 6, marginTop: 2, flexWrap: "wrap" }}>
              <button
                type="button"
                className="mono"
                onClick={() => void handleCopySn()}
                style={{
                  border: "none",
                  background: "none",
                  padding: 0,
                  color: "inherit",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  fontSize: 11.5,
                  cursor: "pointer",
                }}
              >
                {device.sn} <Copy size={11} />
              </button>
              {device.deviceType && <span>· {device.deviceType}型</span>}
              {device.firmwareVersion && <span className="mono">· {device.firmwareVersion}</span>}
              {device.rssi ? <span className="mono">· {device.rssi}dBm</span> : null}
              {netType !== "unknown" && <span>· {networkTypeLabel(netType)}</span>}
            </div>
          </div>
        </div>

        {/* 4-Tab Segmented Switcher */}
        <div className="m-seg m-seg-sm">
          {(
            [
              ["debug", "调试"],
              ["params", "参数"],
              ["logs", "日志"],
              ["ops", "运维"],
            ] as [OpsDetailTab, string][]
          ).map(([k, label]) => (
            <button key={k} type="button" className={`m-seg-btn${tab === k ? " active" : ""}`} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Body Scroll Area */}
      <div className="m-scroll" style={{ flex: 1, padding: "12px 14px calc(28px + env(safe-area-inset-bottom))" }}>
        {tab === "debug" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {/* Quick Field Actions 2x2 Grid */}
            <div className="m-grid-2" style={{ gap: 8 }}>
              <button
                type="button"
                className="m-btn m-btn-primary m-btn-sm"
                style={{ height: 40 }}
                onClick={() => onConfigureDevice(device)}
              >
                <SlidersHorizontal size={15} /> 编辑区域配置
              </button>
              <button
                type="button"
                className="m-btn m-btn-soft m-btn-sm"
                style={{ height: 40 }}
                disabled={!canOpenAccept}
                onClick={() => {
                  if (!canOpenAccept) {
                    toast(acceptElig.message || "设备未绑定或未安装，不允许点位拍照验收", "warn");
                    return;
                  }
                  setAcceptOpen(true);
                }}
              >
                <FileCheck2 size={15} />{" "}
                {!canOpenAccept
                  ? `${acceptElig.shortLabel} · 不可验收`
                  : !acceptElig.allowed && deliveryPointSummary
                    ? "查看验收档案"
                    : accepted
                      ? "补录/查看验收"
                      : "拍照验收归档"}
              </button>
              <button
                type="button"
                className="m-btn m-btn-sm"
                style={{ height: 38 }}
                onClick={() => setProvOpen(true)}
              >
                <Bluetooth size={14} /> {netType === "4g" ? "蓝牙改服务器" : online ? "蓝牙换 Wi-Fi" : "蓝牙一键配网"}
              </button>
              {ZONE_TYPES.has(device.deviceType ?? 0) && device.roomId ? (
                <button
                  type="button"
                  className="m-btn m-btn-sm"
                  style={{ height: 38 }}
                  disabled={reissuing || !layoutCfg}
                  onClick={() => void handleQuickReissue()}
                >
                  <Send size={14} /> {reissuing ? "补发中…" : "一键补发区域"}
                </button>
              ) : (
                <button
                  type="button"
                  className="m-btn m-btn-sm"
                  style={{ height: 38 }}
                  onClick={() => setTab("ops")}
                >
                  <Wrench size={14} /> 去换机 / 升级
                </button>
              )}
            </div>

            {latestReportNo && (
              <div className="m-info-banner" style={{ borderColor: "var(--md-ok-dot, #10b981)", fontSize: 12 }}>
                <div className="m-row" style={{ gap: 6 }}>
                  <CheckCircle2 size={14} color="#10b981" />
                  <span>已归档验收单：<b className="mono">{latestReportNo}</b></span>
                </div>
              </div>
            )}

            {/* Live Verification & Angle Calibration */}
            <div className="m-card" style={{ marginBottom: 0 }}>
              <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
                <div className="m-seg m-seg-sm" style={{ width: 200 }}>
                  <button
                    type="button"
                    className={`m-seg-btn${debugPane === "live" ? " active" : ""}`}
                    onClick={() => setDebugPane("live")}
                  >
                    <Eye size={13} style={{ marginRight: 4 }} /> 实时平面图
                  </button>
                  <button
                    type="button"
                    className={`m-seg-btn${debugPane === "angle" ? " active" : ""}`}
                    onClick={() => setDebugPane("angle")}
                  >
                    <Compass size={13} style={{ marginRight: 4 }} /> 安装角度
                  </button>
                </div>
                {roomObj?.roomName && <span className="small muted">{roomObj.roomName}</span>}
              </div>

              {debugPane === "live" ? (
                <LiveVerifyCanvas sn={device.sn} roomWidthM={roomSizeM.w} roomLongM={roomSizeM.l} config={layoutCfg} />
              ) : (
                <MobileAngleCalibrator
                  sn={device.sn}
                  deviceType={device.deviceType}
                  deviceId={device.id}
                  roomId={device.roomId}
                  installType={layoutCfg && mountOf(layoutCfg) === 0 ? 0 : 1}
                  online={online}
                />
              )}
            </div>
          </div>
        )}

        {tab === "params" && (
          <MobileParamControlPanel
            sn={device.sn}
            deviceType={device.deviceType}
            online={online}
            roomId={device.roomId}
            layoutCfg={layoutCfg}
          />
        )}

        {tab === "logs" && <MobileLogPanel sn={device.sn} />}

        {tab === "ops" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {/* 1. One-Click RMA Card */}
            <div className="m-card" style={{ marginBottom: 0 }}>
              <div className="m-card-head">
                <h3><Wrench size={15} color="var(--rc-primary)" /> 一键扫码换机</h3>
                <span className="m-chip primary">自动继承配置</span>
              </div>
              <div className="small muted" style={{ marginBottom: 10 }}>
                扫描同型号新备机 SN，自动完成新机入库、房间/床位绑定迁移、平面图槽位替换、区域配置补发及换机台账登记。
              </div>
              <button type="button" className="m-btn m-btn-soft m-btn-block" onClick={() => setRmaOpen(true)}>
                <RefreshCw size={15} /> 更换此雷达（一键继承配置）
              </button>
            </div>

            {/* 2. Native Business Platform OTA */}
            <MobileOtaPanel
              deviceId={device.id}
              sn={device.sn}
              deviceType={device.deviceType}
              firmwareVersion={device.firmwareVersion}
              online={online}
            />

            {/* 3. Business Platform Delivery Archives */}
            <div className="m-card" style={{ marginBottom: 0 }}>
              <div className="m-card-head">
                <h3>业务平台实施档案</h3>
                <button
                  type="button"
                  className="m-btn m-btn-soft m-btn-sm"
                  disabled={!canOpenAccept}
                  onClick={() => {
                    if (!canOpenAccept) {
                      toast(acceptElig.message || "设备未绑定或未安装，不允许点位拍照验收", "warn");
                      return;
                    }
                    setAcceptOpen(true);
                  }}
                >
                  <FileCheck2 size={12} />{" "}
                  {!canOpenAccept
                    ? `${acceptElig.shortLabel}`
                    : !acceptElig.allowed && deliveryPointSummary
                      ? "查看验收档案"
                      : deliveryPointSummary
                        ? "查看/更新验收"
                        : "点位拍照验收"}
                </button>
              </div>
              {!acceptElig.allowed && (
                <div className="small muted" style={{ marginBottom: 8 }}>
                  {acceptElig.message}
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
                <div className="m-row" style={{ justifyContent: "space-between" }}>
                  <span className="muted">点位验收状态</span>
                  {deliveryPointSummary ? (
                    <span className={`m-chip ${DELIVERY_CONCLUSION_META[deliveryPointSummary.result].cls}`} style={{ fontSize: 10.5 }}>
                      {DELIVERY_CONCLUSION_META[deliveryPointSummary.result].label} · {deliveryPointSummary.reportNo}
                    </span>
                  ) : (
                    <span className="muted">未提交点位验收</span>
                  )}
                </div>
                {deliveryPointSummary && (
                  <div className="m-row" style={{ justifyContent: "space-between" }}>
                    <span className="muted">归档时间 / 照片</span>
                    <span>
                      {deliveryPointSummary.acceptedAt.slice(0, 16).replace("T", " ")} · {deliveryPointSummary.photoCount} 图
                    </span>
                  </div>
                )}
                <div className="m-row" style={{ justifyContent: "space-between" }}>
                  <span className="muted">关联房间勘察记录</span>
                  {linkedSurvey ? (
                    <span className={`m-chip ${SURVEY_CONCLUSION_META[linkedSurvey.conclusion].cls}`} style={{ fontSize: 10.5 }}>
                      {linkedSurvey.recordNo} · {SURVEY_CONCLUSION_META[linkedSurvey.conclusion].label}
                    </span>
                  ) : (
                    <span className="muted">暂无勘察档案</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Sub-sheets */}
      <PointAcceptanceSheet
        open={acceptOpen}
        onClose={() => setAcceptOpen(false)}
        sn={device.sn}
        deviceName={device.deviceName}
        deviceType={device.deviceType}
        firmwareVersion={device.firmwareVersion}
        externalDeviceId={device.id}
        externalRoomId={device.roomId}
        buildingId={roomObj?.buildingId}
        buildingName={roomObj?.buildingName}
        floorId={roomObj?.floorId}
        floorName={roomObj?.floorName}
        roomName={device.roomName || roomObj?.roomName}
        roomWidthM={roomSizeM.w}
        roomLongM={roomSizeM.l}
        qlConfig={layoutCfg}
        angle={latestAngle}
        online={online}
        isDisabled={device.isDisabled}
        rssi={device.rssi}
        linkedSurvey={linkedSurvey}
        existingSummary={deliveryPointSummary}
        onSubmitted={() => {
          onMutated();
        }}
      />

      <OpsWorkOrderRmaSheet
        open={rmaOpen}
        onClose={() => setRmaOpen(false)}
        initialOldSn={device.sn}
        oldDeviceHint={device}
        layoutHint={layoutCfg}
        roomMetaHint={{
          buildingId: roomObj?.buildingId,
          buildingName: roomObj?.buildingName,
          floorId: roomObj?.floorId,
          floorName: roomObj?.floorName,
          roomId: device.roomId,
          roomName: device.roomName || roomObj?.roomName,
        }}
        onCompleted={() => {
          onMutated();
        }}
      />

      <ProvisioningSheet
        open={provOpen}
        onClose={() => {
          setProvOpen(false);
          onMutated();
        }}
        sn={device.sn}
        deviceType={device.deviceType}
        online={online}
        btName={getCachedBtInfo(device.sn)?.btName}
        btMac={getCachedBtInfo(device.sn)?.btMac}
        serverUrl={session.get()?.server}
        snRegistered={true}
        onOnlineDetected={onMutated}
      />
    </div>
  );
}

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, FileCheck2, Loader2, MinusCircle, QrCode, RotateCcw, TriangleAlert } from "lucide-react";
import { checkPointAcceptanceEligibility } from "@radar/setup/api/delivery";
import { getLatestAngle } from "@radar/setup/api/device";
import type { QlConfig as RadarLayoutConfig } from "@radar/setup/rooms/qinglan";
import type { SetupRunResult, TaskState } from "@radar/setup/setup/engine";
import { LiveVerifyCanvas } from "./LiveVerifyCanvas";
import { PointAcceptanceSheet } from "./delivery/PointAcceptanceSheet";

export function SetupExecutionView({
  sn,
  deviceName,
  deviceType,
  firmwareVersion,
  buildingId,
  buildingName,
  floorId,
  floorName,
  roomWidthM,
  roomLongM,
  qlConfig,
  angle,
  online,
  rssi,
  running,
  tasks,
  result,
  fatalError,
  onRetry,
  onNextRadar,
  onDone,
  doneLabel = "返回首页",
}: {
  sn: string;
  deviceName?: string;
  deviceType?: number;
  firmwareVersion?: string;
  buildingId?: string;
  buildingName?: string;
  floorId?: string;
  floorName?: string;
  roomWidthM: number;
  roomLongM: number;
  qlConfig?: RadarLayoutConfig;
  angle?: { x: number; y: number; z: number };
  online?: boolean;
  rssi?: number;
  running: boolean;
  tasks: TaskState[];
  result?: SetupRunResult;
  fatalError?: string;
  onRetry: () => void;
  onNextRadar: () => void;
  onDone: () => void;
  doneLabel?: string;
}) {
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [acceptedReportNo, setAcceptedReportNo] = useState<string>();
  const [autoAngle, setAutoAngle] = useState<{ x: number; y: number; z: number } | undefined>(angle);
  const doneCount = tasks.filter((t) => t.status === "ok" || t.status === "warn" || t.status === "skip").length;

  useEffect(() => {
    if (angle) {
      setAutoAngle(angle);
      return;
    }
    if (running || !result || !sn) return;
    let alive = true;
    getLatestAngle(sn, deviceType)
      .then((hb) => {
        if (alive && hb) setAutoAngle({ x: hb.x, y: hb.y, z: hb.z });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [angle, running, result, sn, deviceType]);
  const pct = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;
  const hasErr = !!fatalError || !!result?.hasError;
  const acceptElig = checkPointAcceptanceEligibility({
    sn,
    roomId: result?.roomId,
    online,
  });

  return (
    <>
      <div className="m-scroll has-sticky m-exec-scroll">
        <div className="m-card">
          <div className="m-card-head">
            <h3>
              {running ? "正在一键自动配置…" : hasErr ? "配置完成（部分项需重试）" : "一键配置已完成！"}
            </h3>
            <span className="m-chip primary">{doneCount} / {tasks.length}</span>
          </div>
          <div className="m-progress">
            <i className={hasErr ? "err" : !running ? "ok" : ""} style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div className="m-card" style={{ padding: "12px 12px 4px" }}>
          {tasks.map((t) => (
            <div key={t.key} className={`m-task-item ${t.status}`}>
              <div style={{ marginTop: 1, flexShrink: 0 }}>
                {t.status === "pending" && <Clock size={17} color="var(--md-outline)" />}
                {t.status === "running" && <Loader2 size={17} color="var(--md-primary)" className="spin" />}
                {t.status === "ok" && <CheckCircle2 size={17} color="var(--md-ok-dot)" />}
                {t.status === "warn" && <TriangleAlert size={17} color="var(--md-warn-dot)" />}
                {t.status === "error" && <AlertCircle size={17} color="var(--md-error)" />}
                {t.status === "skip" && <MinusCircle size={17} color="var(--md-outline)" />}
              </div>
              <div className="m-task-body">
                <b>{t.title}</b>
                {t.detail && <small>{t.detail}</small>}
              </div>
            </div>
          ))}
        </div>

        {fatalError && (
          <div className="m-err-banner" style={{ marginBottom: 12 }}>
            执行中断：{fatalError}
          </div>
        )}

        {!running && (result?.hasError || result?.hasWarn || fatalError) && (
          <button type="button" className="m-btn m-btn-soft m-btn-block" style={{ marginBottom: 12 }} onClick={onRetry}>
            <RotateCcw size={15} /> {result?.hasError || fatalError ? "重试失败项" : "重新下发待补发项"}
          </button>
        )}

        {/* 配置完成后直接展示实时平面图验收与拍照归档 */}
        {!running && result && (
          <div className="m-card">
            <div className="m-card-head">
              <h3>实时平面图验收</h3>
              <span className="m-chip ok">{result.roomName}</span>
            </div>
            <LiveVerifyCanvas sn={sn} roomWidthM={roomWidthM} roomLongM={roomLongM} config={qlConfig} />
            {acceptedReportNo ? (
              <div className="m-info-banner" style={{ marginTop: 12, borderColor: "var(--md-ok-dot, #10b981)" }}>
                <div className="m-row" style={{ gap: 6, fontWeight: 600 }}>
                  <CheckCircle2 size={15} color="#10b981" /> 已归档验收单：{acceptedReportNo}
                </div>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="m-btn m-btn-soft m-btn-block"
                  style={{ marginTop: 12 }}
                  disabled={!acceptElig.allowed}
                  onClick={() => setAcceptOpen(true)}
                >
                  <FileCheck2 size={15} />{" "}
                  {acceptElig.allowed ? "拍照验收归档" : `${acceptElig.shortLabel} · 暂不可拍照验收`}
                </button>
                {!acceptElig.allowed && (
                  <div className="small muted" style={{ marginTop: 6 }}>
                    {acceptElig.message}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <PointAcceptanceSheet
        open={acceptOpen}
        onClose={() => setAcceptOpen(false)}
        sn={sn}
        deviceName={deviceName}
        deviceType={deviceType}
        firmwareVersion={firmwareVersion}
        externalDeviceId={result?.deviceId}
        externalRoomId={result?.roomId}
        buildingId={buildingId}
        buildingName={buildingName}
        floorId={floorId}
        floorName={floorName}
        roomName={result?.roomName}
        roomWidthM={roomWidthM}
        roomLongM={roomLongM}
        qlConfig={qlConfig}
        angle={autoAngle}
        online={online}
        rssi={rssi}
        onSubmitted={(info) => setAcceptedReportNo(info.reportNo)}
      />

      {!running && (
        <div className="m-sticky-cta">
          <button type="button" className="m-btn" style={{ flex: 1 }} onClick={onDone}>
            {doneLabel}
          </button>
          <button type="button" className="m-btn m-btn-primary" style={{ flex: 1.5 }} onClick={onNextRadar}>
            <QrCode size={16} /> 继续配下一台
          </button>
        </div>
      )}
    </>
  );
}

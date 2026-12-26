import { useEffect, useRef, useState } from "react";
import { ChevronLeft, Maximize2, RefreshCw, Signal, Wifi } from "lucide-react";
import { evaluate, GRADE_TEXT, signed } from "@radar/setup/devices/angle";
import { useLiveAngle } from "@radar/setup/hooks/useLiveAngle";
import type { RadarNetworkType } from "@radar/setup/qr";
import {
  boundRect,
  containerRect,
  modeOf,
  mountOf,
  radarInRoom,
  supervisionRect,
  ZONE_COLOR,
  ZONE_TYPE,
  zonesOf,
  type QlConfig,
} from "@radar/setup/rooms/qinglan";
import { hapticSuccess, playLevelOkTone } from "../native/bridge";
import { useToast } from "./Toast";

/** 运维端「实景分屏舞台」上半屏：常驻暗色仪器画布，支持在「实景图」与「实时调角」间即时切换 */
export function ProStageCanvas({
  sn,
  deviceType,
  deviceId,
  roomId,
  networkType,
  online,
  skipOffline,
  roomWidthM,
  roomLongM,
  installType,
  installHeight,
  qlConfig,
  hasZones,
  onBack,
  onOpenProvisioning,
  onOpenFullCanvas,
  onAngleGrade,
}: {
  sn: string;
  deviceType: number;
  deviceId?: string;
  roomId?: string;
  networkType?: RadarNetworkType;
  online: boolean;
  skipOffline: boolean;
  roomWidthM: number;
  roomLongM: number;
  installType: 0 | 1;
  installHeight: number;
  qlConfig: QlConfig;
  hasZones: boolean;
  onBack: () => void;
  onOpenProvisioning: () => void;
  onOpenFullCanvas: () => void;
  onAngleGrade?: (g: "ok" | "warn" | "bad" | "none") => void;
}) {
  const toast = useToast();
  const [stageTab, setStageTab] = useState<"room" | "angle">(hasZones ? "room" : "angle");
  const prevGradeRef = useRef<"ok" | "warn" | "bad" | "none">("none");

  useEffect(() => {
    if (!hasZones && stageTab === "room") {
      setStageTab("angle");
    }
  }, [hasZones, stageTab]);

  const { hb, loading, canContinuous, continuousDurationSec, continuousLeft, starting, liveCount, startContinuous, refreshNow } = useLiveAngle({
    sn,
    deviceType,
    deviceId,
    roomId,
    active: stageTab === "angle" && !!sn,
    onNewSample: (sample) => {
      const g = evaluate(sample, installType).grade;
      if (g === "ok" && prevGradeRef.current !== "ok" && prevGradeRef.current !== "none") {
        hapticSuccess();
        playLevelOkTone();
        toast("安装角度已达标（±2° 内）！", "ok");
      }
      prevGradeRef.current = g;
      onAngleGrade?.(g);
    },
  });

  useEffect(() => {
    if (!hb) {
      prevGradeRef.current = "none";
      onAngleGrade?.("none");
      return;
    }
    const g = evaluate(hb, installType).grade;
    prevGradeRef.current = g;
    onAngleGrade?.(g);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installType, hb?.t]);

  async function handleStartContinuous() {
    const res = await startContinuous();
    toast(res.message, res.ok ? "ok" : "err");
  }

  const roomW = Math.max(150, Math.round(roomWidthM * 100));
  const roomH = Math.max(150, Math.round(roomLongM * 100));
  const pad = 28;
  const vbW = roomW + pad * 2;
  const vbH = roomH + pad * 2;

  const ev = hb ? evaluate(hb, installType) : undefined;
  const ax = ev?.axes.find((a) => a.k === "x");
  const ay = ev?.axes.find((a) => a.k === "y");
  const clampB = (v: number) => Math.max(-36, Math.min(36, v * 4.5));
  const bx = ax ? clampB(ax.dev) : 0;
  const by = ay ? clampB(ay.dev) : 0;
  const dotColor = ev?.grade === "ok" ? "#34D399" : ev?.grade === "warn" ? "#F59E0B" : "#F87171";

  const shortSn = sn.length > 14 ? `…${sn.slice(-10)}` : sn;
  const workingModeText = modeOf(qlConfig) === 15 ? "床位监护" : "跌倒检测";
  const mountText = mountOf(qlConfig) === 0 ? "吸顶" : "挂墙";

  const pitchText = ay ? (installType === 1 ? `${(90 - ay.value).toFixed(1)}°` : `${ay.value.toFixed(1)}°`) : "--";
  const rollText = ax ? `${signed(ax.dev)}` : "--";

  return (
    <div className="m-stage">
      {/* 顶部 HUD 条 */}
      <div className="m-stage-hud">
        <div className="m-stage-left">
          <button type="button" className="m-stage-back" onClick={onBack} aria-label="返回">
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            className={`m-stage-status${online ? " ok" : skipOffline ? " skip" : " warn"}`}
            onClick={onOpenProvisioning}
          >
            <span className="m-stage-dot" />
            <span className="mono">{shortSn}</span>
            {networkType === "4g" ? <Signal size={11} /> : <Wifi size={11} />}
          </button>
        </div>

        <div className="m-stage-seg">
          {hasZones && (
            <button
              type="button"
              className={stageTab === "room" ? "active" : ""}
              onClick={() => setStageTab("room")}
            >
              实景图
            </button>
          )}
          <button
            type="button"
            className={stageTab === "angle" ? "active" : ""}
            onClick={() => setStageTab("angle")}
          >
            调角度
          </button>
        </div>
      </div>

      {/* 主舞台画面 */}
      <div className="m-stage-body">
        {stageTab === "room" && hasZones ? (
          (() => {
            const b = boundRect(qlConfig);
            const s = supervisionRect(qlConfig);
            const c = containerRect(qlConfig);
            const r = radarInRoom(qlConfig);
            const zones = zonesOf(qlConfig);
            const isTop = mountOf(qlConfig) === 0;
            return (
              <svg viewBox={`${-pad} ${-pad} ${vbW} ${vbH}`} className="m-stage-svg">
                <defs>
                  <radialGradient id="proRadarGlow" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.34" />
                    <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
                  </radialGradient>
                </defs>
                {/* 房间外框 */}
                <rect x={0} y={0} width={roomW} height={roomH} rx={8} fill="#182026" stroke="#334155" strokeWidth={3} />
                {/* 探测边界 */}
                <rect
                  x={b.x}
                  y={b.y}
                  width={b.width}
                  height={b.height}
                  rx={4}
                  fill="rgba(56,189,248,0.06)"
                  stroke="#38BDF8"
                  strokeOpacity={0.55}
                  strokeWidth={2}
                  strokeDasharray="10 7"
                />
                {/* 固定监护区（仅床位监护 15 显示） */}
                {modeOf(qlConfig) === 15 && (
                  <rect
                    x={s.x}
                    y={s.y}
                    width={s.width}
                    height={s.height}
                    rx={4}
                    fill="rgba(248,113,113,0.08)"
                    stroke="#F87171"
                    strokeOpacity={0.7}
                    strokeWidth={1.8}
                    strokeDasharray="7 5"
                  />
                )}
                {/* 监测区 / 监护床 */}
                {zones.map((z, idx) => {
                  const rx = c.x + z.x;
                  const ry = c.y + z.y;
                  const col = ZONE_COLOR[z.type] ?? "#38BDF8";
                  return (
                    <g key={z.id ?? idx}>
                      <rect x={rx} y={ry} width={z.width} height={z.height} rx={5} fill={`${col}30`} stroke={col} strokeWidth={2.2} />
                      <text
                        x={rx + z.width / 2}
                        y={ry + z.height / 2 + 6}
                        textAnchor="middle"
                        fontSize={16}
                        fill="#E2E8F0"
                        fontWeight={600}
                      >
                        {z.text || ZONE_TYPE[z.type]}
                      </text>
                    </g>
                  );
                })}
                {/* 雷达发光点位 */}
                <circle cx={r.x} cy={r.y} r={isTop ? 36 : 28} fill="url(#proRadarGlow)" />
                <circle cx={r.x} cy={r.y} r={10} fill="#38BDF8" stroke="#0F172A" strokeWidth={2.5} />
              </svg>
            );
          })()
        ) : (
          <div className="m-stage-angle">
            <div className="m-stage-scope">
              <div className="m-stage-scope-h" />
              <div className="m-stage-scope-v" />
              <div className={`m-stage-scope-ring${ev?.grade === "ok" ? " ok" : ""}`} />
              <div
                className="m-stage-scope-dot"
                style={{
                  transform: `translate(${bx}px, ${by}px)`,
                  background: hb ? dotColor : "#64748B",
                  boxShadow: hb ? `0 0 12px ${dotColor}` : "none",
                }}
              />
            </div>

            <div className="m-stage-tele">
              <div className="m-stage-tele-head">
                <span className="m-stage-grade" style={{ color: hb ? dotColor : "#94A3B8" }}>
                  {ev ? GRADE_TEXT[ev.grade] : loading ? "读取中…" : "等待上报"}
                </span>
                <button type="button" className="m-stage-icon-btn" onClick={() => void refreshNow()} aria-label="刷新角度">
                  <RefreshCw size={12} className={loading ? "spin" : undefined} />
                </button>
              </div>
              <div className="m-stage-tele-row">
                <span>{installType === 1 ? "俯角" : "Y轴"}</span>
                <b className="mono">{pitchText}</b>
              </div>
              <div className="m-stage-tele-row">
                <span>偏差X</span>
                <b className="mono" style={{ color: hb ? dotColor : "#CBD5E1" }}>{rollText}</b>
              </div>
              <div className="m-stage-tele-row">
                <span>实时帧</span>
                <b className="mono">{liveCount > 0 ? `${liveCount} 帧` : online ? "监听中" : "离线"}</b>
              </div>
              {canContinuous && (
                <button
                  type="button"
                  className="m-stage-live-btn"
                  disabled={starting}
                  onClick={() => void handleStartContinuous()}
                >
                  {continuousLeft > 0 ? `实时上报 ${continuousLeft}s` : starting ? "开启中…" : `开启 ${continuousDurationSec}s 调角`}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 底部元信息栏 */}
      <div className="m-stage-foot">
        <span className="m-stage-meta mono">
          {roomWidthM.toFixed(1)}×{roomLongM.toFixed(1)}m · {mountText} {installHeight.toFixed(1)}m · {workingModeText}
        </span>
        {stageTab === "room" && hasZones ? (
          <button type="button" className="m-stage-expand" onClick={onOpenFullCanvas}>
            <Maximize2 size={11} /> 拖区微调
          </button>
        ) : (
          <span className="m-stage-meta" style={{ color: online ? "#34D399" : skipOffline ? "#94A3B8" : "#F59E0B" }}>
            {online ? "设备在线" : skipOffline ? "离线预配" : networkType === "4g" ? "等待 4G 上线" : "点状态配网"}
          </span>
        )}
      </div>
    </div>
  );
}

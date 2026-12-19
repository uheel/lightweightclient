import { useMemo } from "react";
import { ALARM_POSTURES, POSTURE } from "@radar/core/runtime";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import { useLiveTargets } from "@radar/setup/hooks/useLiveTargets";
import {
  boundRect,
  containerRect,
  liveToRoom,
  modeOf,
  radarInRoom,
  supervisionRect,
  ZONE_COLOR,
  ZONE_TYPE,
  zonesOf,
  type QlConfig,
} from "@radar/setup/rooms/qinglan";

function smoothPath(pts: [number, number][]) {
  if (pts.length < 2) return "";
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${p2[0]},${p2[1]}`;
  }
  return d;
}

/** 现场实时平面图验收：显示区域 + 实时人员点 + 尾迹 + 姿态标签 */
export function LiveVerifyCanvas({
  sn,
  roomWidthM,
  roomLongM,
  config,
}: {
  sn: string;
  roomWidthM: number;
  roomLongM: number;
  config?: QlConfig;
}) {
  const sns = useMemo(() => (sn ? [sn] : []), [sn]);
  const liveMap = useLiveMap(sns);
  const targets = useLiveTargets(sns);
  const live = sn ? liveMap[sn] : undefined;

  const roomW = Math.max(150, Math.round(roomWidthM * 100));
  const roomH = Math.max(150, Math.round(roomLongM * 100));
  const pad = 34;
  const vbW = roomW + pad * 2;
  const vbH = roomH + pad * 2;

  const postureText =
    live?.posture !== undefined
      ? POSTURE[live.posture] ?? `姿态 ${live.posture}`
      : live?.presence === 1
        ? "有人"
        : live?.presence === 0
          ? "无人"
          : "等待数据…";

  const countText = targets.length > 0 ? `${targets.length} 人` : live?.targets !== undefined ? `${live.targets} 人` : live?.presence === 0 ? "0 人" : "—";

  return (
    <div>
      {config && (
        <div className="m-canvas-wrap" style={{ background: "var(--md-surface-low)" }}>
          <svg viewBox={`${-pad} ${-pad} ${vbW} ${vbH}`} className="m-canvas-svg">
            <rect x={0} y={0} width={roomW} height={roomH} fill="var(--md-surface-card)" stroke="var(--md-on-surface)" strokeWidth={4} rx={4} />
            {(() => {
              const b = boundRect(config);
              const s = supervisionRect(config);
              const c = containerRect(config);
              const r = radarInRoom(config);
              const zones = zonesOf(config);
              return (
                <>
                  <rect x={b.x} y={b.y} width={b.width} height={b.height} fill="rgba(56,96,133,0.04)" stroke="var(--md-primary)" strokeWidth={2} strokeDasharray="9 6" />
                  {modeOf(config) === 15 && (
                    <rect x={s.x} y={s.y} width={s.width} height={s.height} fill="rgba(229,72,77,0.05)" stroke="#E5484D" strokeWidth={1.5} strokeDasharray="6 5" />
                  )}
                  {zones.map((z, idx) => {
                    const rx = c.x + z.x;
                    const ry = c.y + z.y;
                    const col = ZONE_COLOR[z.type] ?? "#64748b";
                    return (
                      <g key={z.id ?? idx}>
                        <rect x={rx} y={ry} width={z.width} height={z.height} fill={`${col}30`} stroke={col} strokeWidth={2} rx={3} />
                        <text x={rx + z.width / 2} y={ry + z.height / 2 + 5} textAnchor="middle" fontSize={14} fill="var(--md-on-surface)" fontWeight={600}>
                          {z.text || ZONE_TYPE[z.type]}
                        </text>
                      </g>
                    );
                  })}
                  <circle cx={r.x} cy={r.y} r={11} fill="var(--md-on-surface)" stroke="var(--md-surface-card)" strokeWidth={2.5} />
                </>
              );
            })()}

            {/* 实时人员目标点与轨迹 */}
            {targets.map((t) => {
              const [x, y] = liveToRoom(config, t.x, t.y);
              const pts = t.trail.slice(0, -1).map(([ax, ay]) => liveToRoom(config, ax, ay));
              const alarm = t.posture !== undefined && ALARM_POSTURES.has(t.posture);
              const dotColor = alarm ? "var(--md-error)" : "var(--md-primary)";
              const label = t.posture !== undefined ? POSTURE[t.posture] ?? "有人" : "有人";
              return (
                <g key={`${t.sn}-${t.id}`}>
                  {pts.length > 1 && <path d={smoothPath(pts)} fill="none" stroke={dotColor} strokeWidth={3} strokeOpacity={0.35} strokeLinecap="round" />}
                  <g className="m-target-g" style={{ transform: `translate(${x}px, ${y}px)`, transitionDuration: `${Math.round(t.dt)}ms` }}>
                    {alarm && <circle r={18} fill="rgba(217,48,54,0.28)" className="m-alarm-ring" />}
                    <circle r={12} fill={dotColor} stroke="#FFFFFF" strokeWidth={3} />
                    <rect x={14} y={-22} width={Math.max(46, label.length * 14 + 12)} height={22} rx={6} fill={dotColor} />
                    <text x={20} y={-7} fontSize={13} fill="#FFFFFF" fontWeight={700}>
                      {label}
                    </text>
                  </g>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      <div className="m-live-stats">
        <div className="m-live-stat">
          <small>人员状态</small>
          <b style={{ color: live?.presence === 1 ? "var(--rc-primary)" : "var(--rc-text-secondary)" }}>{postureText}</b>
        </div>
        <div className="m-live-stat">
          <small>实时人数</small>
          <b>{countText}</b>
        </div>
        <div className="m-live-stat">
          <small>心率 / 呼吸</small>
          <b className="mono" style={{ fontSize: 13 }}>
            {live?.heartRate || live?.respiratoryRate ? `${live.heartRate ?? "-"}/${live.respiratoryRate ?? "-"}` : "—"}
          </b>
        </div>
      </div>
      <div className="small muted" style={{ textAlign: "center", marginTop: 8 }}>
        在房间里走一圈或躺到床上，上方蓝点与姿态会实时跟随（约 1 秒延迟）
      </div>
    </div>
  );
}

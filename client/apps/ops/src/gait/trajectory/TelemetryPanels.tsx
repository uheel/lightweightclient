import { useEffect, useMemo, useRef } from "react";
import type { GaitImuRow } from "../../api/gait";
import type { GaitPose, TrajectoryTimeline } from "./kinematics";

/** 卡片 1：实时 IMU / 步态动力学波形示波器（有实测 IMU 帧优先展示真实加速度曲线，缺省按步态动力学合成） */
export function ImuScopeCard({
  imuRows,
  pose,
  timeline,
}: {
  imuRows: GaitImuRow[];
  pose: GaitPose;
  timeline: TrajectoryTimeline;
}) {
  const cvRef = useRef<HTMLCanvasElement>(null);

  const realSeries = useMemo(() => {
    const left = imuRows.filter((r) => r.role === 0).map((r) => Math.hypot(r.ax ?? 0, r.ay ?? 0, r.az ?? 0));
    const right = imuRows.filter((r) => r.role === 1).map((r) => Math.hypot(r.ax ?? 0, r.ay ?? 0, r.az ?? 0));
    return { left, right, hasReal: left.length > 8 || right.length > 8 };
  }, [imuRows]);

  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d")!;
    const W = cv.width;
    const H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "rgba(3, 12, 24, 0.55)";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(103, 232, 249, 0.14)";
    ctx.beginPath();
    ctx.moveTo(0, H * 0.5);
    ctx.lineTo(W, H * 0.5);
    ctx.stroke();

    const progress = timeline.totalDuration > 0 ? pose.timeSec / timeline.totalDuration : 0;

    if (realSeries.hasReal) {
      const drawArr = (arr: number[], color: string) => {
        if (arr.length < 2) return;
        const win = Math.min(arr.length, 60);
        const endIdx = Math.max(win, Math.min(arr.length, Math.round(progress * arr.length)));
        const startIdx = Math.max(0, endIdx - win);
        const slice = arr.slice(startIdx, endIdx);
        const maxV = Math.max(2, ...slice);
        ctx.beginPath();
        slice.forEach((v, i) => {
          const x = (i / Math.max(1, slice.length - 1)) * W;
          const y = H - 10 - (v / maxV) * (H - 24);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      };
      drawArr(realSeries.left, "#38bdf8");
      drawArr(realSeries.right, "#c084fc");
    } else {
      for (const f of [0, 1] as const) {
        ctx.beginPath();
        for (let x = 0; x < W; x += 2) {
          const t = pose.timeSec - (1 - x / W) * 2.4;
          const ph = t * (f === 0 ? 4.4 : 4.2) + f * Math.PI;
          const spike = Math.pow(Math.max(0, Math.sin(ph)), 5) * (f === 0 ? 22 : 26);
          const y = H * 0.72 - spike - Math.sin(ph * 2.2) * 4;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = f === 0 ? "#38bdf8" : "#c084fc";
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }

    ctx.fillStyle = "#b8f3ff";
    ctx.font = "10px Consolas, sans-serif";
    ctx.fillText(`L ${pose.left.step.impactN}N`, 6, 12);
    ctx.fillStyle = "#e9d5ff";
    ctx.fillText(`R ${pose.right.step.impactN}N`, 78, 12);
  }, [realSeries, pose, timeline.totalDuration]);

  return (
    <div className="gt3d-glass gt3d-card">
      <div className="gt3d-card-head">
        <b>IMU 动力学波形</b>
        <span>{realSeries.hasReal ? "实测原始加速度" : "步态冲击曲线"}</span>
      </div>
      <canvas ref={cvRef} width={256} height={80} style={{ width: "100%", height: 80, display: "block", borderRadius: 6 }} />
    </div>
  );
}

/** 卡片 2：左右脚五维对称性雷达图（纯 SVG） */
export function SymmetryRadarCard({ timeline }: { timeline: TrajectoryTimeline }) {
  const axes = [
    { name: "步幅", max: 160, l: timeline.left.avgStrideCm, r: timeline.right.avgStrideCm },
    { name: "步高", max: 10, l: timeline.left.avgHeightCm, r: timeline.right.avgHeightCm },
    { name: "步速", max: 2.0, l: timeline.left.avgSpeedMs, r: timeline.right.avgSpeedMs },
    { name: "推进力", max: 200, l: timeline.left.avgPushN, r: timeline.right.avgPushN },
    { name: "支撑相", max: 85, l: timeline.left.avgStancePct, r: timeline.right.avgStancePct },
  ];
  const cx = 128;
  const cy = 76;
  const R = 48;
  const pt = (i: number, frac: number) => {
    const a = -Math.PI / 2 + (i / axes.length) * Math.PI * 2;
    return [cx + Math.cos(a) * R * frac, cy + Math.sin(a) * R * frac] as const;
  };
  const ring = (f: number) => axes.map((_, i) => pt(i, f).join(",")).join(" ");
  const polyL = axes.map((ax, i) => pt(i, Math.min(1, Math.max(0.08, ax.l / ax.max))).join(",")).join(" ");
  const polyR = axes.map((ax, i) => pt(i, Math.min(1, Math.max(0.08, ax.r / ax.max))).join(",")).join(" ");

  return (
    <div className="gt3d-glass gt3d-card">
      <div className="gt3d-card-head">
        <b>左右脚对称雷达</b>
        <span>对称性 {timeline.symmetryPct.toFixed(1)}%</span>
      </div>
      <svg viewBox="0 0 256 148" style={{ width: "100%", height: 148, display: "block" }}>
        {[0.33, 0.66, 1].map((f) => (
          <polygon key={f} points={ring(f)} fill="none" stroke="rgba(103,232,249,0.18)" strokeWidth="1" />
        ))}
        {axes.map((ax, i) => {
          const [tx, ty] = pt(i, 1.26);
          const [x1, y1] = pt(i, 1);
          return (
            <g key={ax.name}>
              <line x1={cx} y1={cy} x2={x1} y2={y1} stroke="rgba(103,232,249,0.16)" />
              <text x={tx} y={ty + 3} textAnchor="middle" fontSize="10" fill="#a8d5ee">
                {ax.name}
              </text>
            </g>
          );
        })}
        <polygon points={polyL} fill="#38bdf8" fillOpacity="0.22" stroke="#38bdf8" strokeWidth="1.8" />
        <polygon points={polyR} fill="#c084fc" fillOpacity="0.22" stroke="#c084fc" strokeWidth="1.8" />
      </svg>
    </div>
  );
}

/** 卡片 3：双足着地压力鞋垫动态热图 */
export function PlantarHeatmapCard({ pose }: { pose: GaitPose }) {
  const cvRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d")!;
    const W = cv.width;
    const H = cv.height;
    ctx.clearRect(0, 0, W, H);

    const drawSole = (cx: number, label: string, fp: GaitPose["left"], color: string) => {
      ctx.save();
      ctx.translate(cx, H * 0.46);
      ctx.beginPath();
      ctx.ellipse(0, -16, 15, 20, 0, 0, Math.PI * 2);
      ctx.ellipse(0, 20, 12, 16, 0, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(103,232,249,0.08)";
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.stroke();

      if (fp.phase === "stance") {
        // 压力中心从足跟着地（底部）平滑滚动至前掌蹬离（顶部）
        const copY = 22 - fp.u * 42;
        const rad = ctx.createRadialGradient(0, copY, 2, 0, copY, 20);
        rad.addColorStop(0, "rgba(251, 113, 133, 0.92)");
        rad.addColorStop(0.45, "rgba(245, 158, 11, 0.60)");
        rad.addColorStop(1, "rgba(34, 197, 94, 0)");
        ctx.fillStyle = rad;
        ctx.beginPath();
        ctx.arc(0, copY, 20, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "#c8ecff";
      ctx.font = "10px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`${label} · ${fp.phase === "stance" ? "支撑" : "摆动"}`, 0, 46);
      ctx.restore();
    };

    drawSole(W * 0.28, "左足", pose.left, "#38bdf8");
    drawSole(W * 0.72, "右足", pose.right, "#c084fc");
  }, [pose]);

  return (
    <div className="gt3d-glass gt3d-card">
      <div className="gt3d-card-head">
        <b>足底压力分布热图</b>
        <span>{pose.phaseLabel}</span>
      </div>
      <canvas ref={cvRef} width={256} height={102} style={{ width: "100%", height: 102, display: "block" }} />
    </div>
  );
}

/** 卡片 4：单步异常事件捕获流（点击直达对应步态时刻） */
export function AnomalyEventsCard({
  timeline,
  onJumpTime,
}: {
  timeline: TrajectoryTimeline;
  onJumpTime: (t: number) => void;
}) {
  return (
    <div className="gt3d-glass gt3d-card">
      <div className="gt3d-card-head">
        <b>单步异常捕获</b>
        <span>{timeline.anomalies.length} 项提示</span>
      </div>
      {!timeline.anomalies.length ? (
        <div className="gt3d-ok-note">未检出低步高、过载冲击或大步进角异常</div>
      ) : (
        <div className="gt3d-evt-list">
          {timeline.anomalies.slice(0, 6).map((a, i) => (
            <button key={`${a.stepIndex}-${i}`} type="button" className={`gt3d-evt-row ${a.severity}`} onClick={() => onJumpTime(a.timeSec)}>
              <span className="gt3d-evt-badge">{a.severity === "err" ? "高载" : "注意"}</span>
              <span className="gt3d-evt-text">{a.text}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 底部双脚支撑相 / 摆动相周期同步甘特条 */
export function GaitPhaseBar({
  timeline,
  timeSec,
  onSeek,
}: {
  timeline: TrajectoryTimeline;
  timeSec: number;
  onSeek: (t: number) => void;
}) {
  const tt = Math.max(0.1, timeline.totalDuration);
  const pct = Math.max(0, Math.min(100, (timeSec / tt) * 100));

  function handleTrackClick(e: React.MouseEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    onSeek(frac * tt);
  }

  return (
    <div className="gt3d-phase-wrap">
      {([0, 1] as const).map((foot) => {
        const col = foot === 0 ? "#38bdf8" : "#c084fc";
        const steps = timeline.steps.filter((s) => s.foot === foot);
        return (
          <div key={foot} className="gt3d-phase-row">
            <span style={{ color: col, fontWeight: 600 }}>{foot === 0 ? "左脚" : "右脚"}</span>
            <div className="gt3d-phase-track" onClick={handleTrackClick} title="点击相位条跳转时刻">
              {steps.map((s) => {
                const swingL = (s.t0 / tt) * 100;
                const swingW = ((s.tLand - s.t0) / tt) * 100;
                const stanceL = (s.tLand / tt) * 100;
                const stanceW = ((s.t1 - s.tLand) / tt) * 100;
                return (
                  <span key={s.index}>
                    <i className="gt3d-phase-seg" style={{ left: `${swingL}%`, width: `${swingW}%`, background: col, opacity: 0.28 }} />
                    <i className="gt3d-phase-seg" style={{ left: `${stanceL}%`, width: `${stanceW}%`, background: col, opacity: 0.90 }} />
                  </span>
                );
              })}
              <i className="gt3d-phase-cur" style={{ left: `${pct}%` }} />
            </div>
            <span className="gt3d-phase-time">
              {foot === 0 ? `${timeSec.toFixed(2)} / ${tt.toFixed(2)}s` : `${timeline.left.count}L / ${timeline.right.count}R 步`}
            </span>
          </div>
        );
      })}
    </div>
  );
}

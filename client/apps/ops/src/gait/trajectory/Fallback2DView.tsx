import { useEffect, useRef } from "react";
import type { FootFilter, GaitPose, TrajectoryTimeline } from "./kinematics";

/**
 * 轻量 2D 兼容视图（零 WebGL 依赖）：
 * 当用户选择「轻量 2D」省电档，或运行在无硬件加速的远程桌面/老旧集显时，自动提供俯视足迹走廊 + 步高剖面折线图。
 */
export function Fallback2DView({
  timeline,
  pose,
  footFilter,
  onSelectStep,
}: {
  timeline: TrajectoryTimeline;
  pose: GaitPose;
  footFilter: FootFilter;
  onSelectStep: (timeSec: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = cv.clientWidth || 760;
    const h = cv.clientHeight || 340;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = "#06111f";
    ctx.fillRect(0, 0, w, h);

    const padL = 48;
    const padR = 40;
    const midY = h * 0.5;
    const maxZ = Math.max(1.8, timeline.maxZ);
    const sx = (z: number) => padL + (z / maxZ) * (w - padL - padR);
    const sy = (x: number) => midY - x * 240;

    // 0.5m 网格
    ctx.strokeStyle = "rgba(92,225,255,0.12)";
    ctx.lineWidth = 1;
    for (let z = 0; z <= maxZ; z += 0.5) {
      const gx = sx(z);
      ctx.beginPath();
      ctx.moveTo(gx, 16);
      ctx.lineTo(gx, h - 26);
      ctx.stroke();
      ctx.fillStyle = "#7aa6c4";
      ctx.font = "10.5px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`${z.toFixed(1)}m`, gx, h - 10);
    }

    // 理想中线
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = "rgba(122,166,196,0.42)";
    ctx.beginPath();
    ctx.moveTo(padL - 12, midY);
    ctx.lineTo(w - padR + 12, midY);
    ctx.stroke();
    ctx.setLineDash([]);

    const visible = timeline.steps.filter(
      (s) => (footFilter === "both" || String(s.foot) === footFilter) && s.t0 <= pose.timeSec + 0.02,
    );

    // 同脚连线
    for (const f of [0, 1] as const) {
      const pts = visible.filter((s) => s.foot === f);
      if (pts.length < 2) continue;
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(sx(p.z), sy(p.x)) : ctx.moveTo(sx(p.z), sy(p.x))));
      ctx.strokeStyle = f === 0 ? "rgba(56,189,248,0.45)" : "rgba(192,132,252,0.45)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // 鞋印
    for (const s of visible) {
      const px = sx(s.z);
      const py = sy(s.x);
      const active = s.index === pose.activeStep.index;
      const col = s.foot === 0 ? "#38bdf8" : "#c084fc";
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate((s.angleDeg * Math.PI) / 180);
      ctx.beginPath();
      ctx.ellipse(6, 0, 13, 5.8, 0, 0, Math.PI * 2);
      ctx.ellipse(-10, 0, 7, 4.6, 0, 0, Math.PI * 2);
      ctx.fillStyle = active ? col : `${col}99`;
      ctx.fill();
      if (active) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();

      if (s.heightCm < 3.0) {
        ctx.beginPath();
        ctx.arc(px, py - 14, 4, 0, Math.PI * 2);
        ctx.fillStyle = "#f59e0b";
        ctx.fill();
      }
      ctx.fillStyle = active ? "#fff" : "#9ec6e0";
      ctx.font = active ? "bold 11px sans-serif" : "10px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`#${s.stepId} ${(s.strideM * 100).toFixed(0)}cm`, px, s.foot === 0 ? py - 18 : py + 22);
    }
  }, [timeline, pose, footFilter]);

  const steps = timeline.steps;
  const maxH = Math.max(8, ...steps.map((s) => s.heightCm));
  const sw = 800;
  const sh = 104;
  const xOf = (i: number) => (steps.length <= 1 ? sw / 2 : 36 + (i / (steps.length - 1)) * (sw - 56));
  const yOf = (h: number) => 12 + (1 - h / maxH) * (sh - 32);
  const path = steps.map((s, i) => `${i ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(s.heightCm).toFixed(1)}`).join(" ");

  return (
    <div className="gt3d-fallback2d">
      <div className="gt3d-fallback2d-head">
        <span>2D 俯视足迹走廊（零 WebGL 省电模式 · 蓝=左脚 / 紫=右脚 / 橙点=步高 &lt; 3cm）</span>
        <span>
          当前：第 {pose.activeStep.stepId} 步 · {pose.activeStep.foot === 0 ? "左脚" : "右脚"} · 步幅 {(pose.activeStep.strideM * 100).toFixed(1)} cm · 步高{" "}
          {pose.activeStep.heightCm.toFixed(1)} cm
        </span>
      </div>
      <canvas ref={canvasRef} className="gt3d-fallback2d-canvas" />
      <div className="gt3d-fallback2d-profile">
        <div className="muted small" style={{ marginBottom: 4 }}>
          足部抬脚高度剖面（虚线为 3.0 cm 易绊倒警戒线，点击任意点跳转该步）
        </div>
        <svg viewBox={`0 0 ${sw} ${sh}`} style={{ width: "100%", height: 104, display: "block" }}>
          <line x1={36} y1={yOf(3)} x2={sw - 20} y2={yOf(3)} stroke="#f59e0b" strokeDasharray="4 4" strokeOpacity={0.75} />
          <text x={30} y={yOf(3) + 3} textAnchor="end" fontSize="10" fill="#f59e0b">
            3cm
          </text>
          {steps.length > 1 && <path d={path} fill="none" stroke="#5ce1ff" strokeWidth="1.8" strokeOpacity={0.7} />}
          {steps.map((s, i) => {
            const active = s.index === pose.activeStep.index;
            const col = s.heightCm < 3 ? "#f59e0b" : s.foot === 0 ? "#38bdf8" : "#c084fc";
            return (
              <g key={s.index} style={{ cursor: "pointer" }} onClick={() => onSelectStep(s.t0 + (s.tLand - s.t0) * 0.5)}>
                <circle cx={xOf(i)} cy={yOf(s.heightCm)} r={active ? 6 : 3.8} fill={col} stroke="#fff" strokeWidth={1.4}>
                  <title>{`第 ${s.stepId} 步 (${s.foot === 0 ? "左" : "右"}) 步高 ${s.heightCm} cm`}</title>
                </circle>
                {(steps.length <= 18 || i % Math.ceil(steps.length / 16) === 0) && (
                  <text x={xOf(i)} y={sh - 4} textAnchor="middle" fontSize="9.5" fill={active ? "#fff" : "#7aa6c4"}>
                    #{s.stepId}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

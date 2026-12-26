import type { GaitReport, GaitStepRow } from "../../api/gait";

export type StageMode = "pedestal" | "runway" | "scan";
export type QualityTier = "flagship" | "standard" | "low2d";
export type FootFilter = "both" | "0" | "1";

export interface TrajLayers {
  fresnel: boolean;
  wire: boolean;
  nodes: boolean;
  scanBeam: boolean;
  pedestal: boolean;
  orbitUi: boolean;
  particles: boolean;
  gaitArc: boolean;
  heightPin: boolean;
  heatmap: boolean;
  forceVec: boolean;
  callouts: boolean;
}

export interface TrajHuds {
  kpiBar: boolean;
  stepList: boolean;
  imuCard: boolean;
  radarCard: boolean;
  plantarCard: boolean;
  eventCard: boolean;
  phaseBar: boolean;
}

export const DEFAULT_TRAJ_LAYERS: TrajLayers = {
  fresnel: true,
  wire: true,
  nodes: true,
  scanBeam: true,
  pedestal: true,
  orbitUi: true,
  particles: true,
  gaitArc: true,
  heightPin: true,
  heatmap: true,
  forceVec: true,
  callouts: true,
};

export const DEFAULT_TRAJ_HUDS: TrajHuds = {
  kpiBar: true,
  stepList: true,
  imuCard: true,
  radarCard: true,
  plantarCard: true,
  eventCard: true,
  phaseBar: true,
};

export type TrajPresetKey = "flagship" | "showroom" | "clinical" | "minimal";

export const TRAJ_PRESETS: Record<TrajPresetKey, { label: string; desc: string; layers: TrajLayers; huds: TrajHuds }> = {
  flagship: {
    label: "旗舰全景",
    desc: "全息人影 + 全套3D图层 + 多维遥测",
    layers: { ...DEFAULT_TRAJ_LAYERS },
    huds: { ...DEFAULT_TRAJ_HUDS },
  },
  showroom: {
    label: "展厅炫酷",
    desc: "突出全息人影、弧屏与光效，减少文字遮挡",
    layers: { ...DEFAULT_TRAJ_LAYERS, heightPin: false, forceVec: false, heatmap: true, callouts: true },
    huds: { kpiBar: true, stepList: false, imuCard: false, radarCard: false, plantarCard: false, eventCard: false, phaseBar: true },
  },
  clinical: {
    label: "临床诊断",
    desc: "聚焦步高警示、力学矢量、对称雷达与异常流",
    layers: { ...DEFAULT_TRAJ_LAYERS, orbitUi: false, particles: false, scanBeam: false },
    huds: { kpiBar: true, stepList: true, imuCard: true, radarCard: true, plantarCard: true, eventCard: true, phaseBar: true },
  },
  minimal: {
    label: "纯净无字",
    desc: "仅保留全息人影与投影底座，适合大屏录屏",
    layers: {
      fresnel: true,
      wire: true,
      nodes: true,
      scanBeam: true,
      pedestal: true,
      orbitUi: true,
      particles: true,
      gaitArc: false,
      heightPin: false,
      heatmap: false,
      forceVec: false,
      callouts: false,
    },
    huds: { kpiBar: false, stepList: false, imuCard: false, radarCard: false, plantarCard: false, eventCard: false, phaseBar: false },
  },
};

export interface StepFrame {
  index: number;
  stepId: number;
  /** 0 左脚，1 右脚 */
  foot: 0 | 1;
  timestamp: string;
  /** 相对采集起点的开始/结束时间（秒） */
  t0: number;
  t1: number;
  /** 摆动结束 / 着地开始时间（秒） */
  tLand: number;
  /** 步幅（m） */
  strideM: number;
  /** 步高（cm） */
  heightCm: number;
  /** 步速（m/s） */
  speedMs: number;
  /** 步进角（°） */
  angleDeg: number;
  /** 支撑相（%） */
  stancePct: number;
  /** 摆动相（%） */
  swingPct: number;
  /** 估算着地冲击力（N，优先按体重×冲击加速度换算，缺省按合理区间估算） */
  impactN: number;
  /** 估算蹬伸推进力（N） */
  pushN: number;
  impactAccel: number;
  pushAccel: number;
  /** 世界走廊前向位置 Z（m）及同脚上一步起点 prevZ */
  z: number;
  prevZ: number;
  /** 左右横向位置 X（m，左脚 +X，右脚 -X） */
  x: number;
  prevX: number;
  anomalies: string[];
}

export interface TrajectoryAnomaly {
  stepIndex: number;
  stepId: number;
  foot: 0 | 1;
  timeSec: number;
  severity: "warn" | "err";
  text: string;
}

export interface FootSummary {
  count: number;
  avgStrideCm: number;
  avgHeightCm: number;
  avgSpeedMs: number;
  avgStancePct: number;
  avgImpactN: number;
  avgPushN: number;
  avgAngleDeg: number;
}

export interface TrajectoryTimeline {
  steps: StepFrame[];
  totalDuration: number;
  totalDistanceM: number;
  maxZ: number;
  left: FootSummary;
  right: FootSummary;
  symmetryPct: number;
  cadenceSpm: number;
  avgSpeedMs: number;
  avgStrideCm: number;
  avgHeightCm: number;
  anomalies: TrajectoryAnomaly[];
}

export interface FootPose {
  /** 相对当前人体中心或走廊的 3D 坐标（m）：+X 左侧，+Y 向上，+Z 前进 */
  x: number;
  y: number;
  z: number;
  /** 足底俯仰角（rad，正值脚尖抬起） */
  pitchRad: number;
  /** 步进偏航角（rad） */
  yawRad: number;
  phase: "swing" | "stance";
  /** 当前相位进度 0..1 */
  u: number;
  step: StepFrame;
  /** 大腿屈伸角（rad，正值向前抬腿） */
  hipPitch: number;
  /** 膝关节屈曲角（rad，正值向后屈膝） */
  kneeBend: number;
}

export interface GaitPose {
  timeSec: number;
  activeStep: StepFrame;
  /** 走廊模式下身体中心的 Z 坐标（展台/扫描模式恒为 0） */
  bodyZ: number;
  /** 骨盆垂直起伏（m） */
  pelvisBob: number;
  /** 骨盆左右晃动（m） */
  pelvisSway: number;
  /** 骨盆绕 Y 轴扭转（rad） */
  pelvisYaw: number;
  /** 胸廓反向扭转（rad） */
  torsoYaw: number;
  /** 左/右臂前后摆角（rad，正值向前摆） */
  armSwingL: number;
  armSwingR: number;
  left: FootPose;
  right: FootPose;
  phaseLabel: string;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const mean = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

function parseMs(ts?: string): number | undefined {
  if (!ts) return undefined;
  const iso = ts.includes("T") ? ts : ts.replace(" ", "T");
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
}

function summarizeFoot(list: StepFrame[]): FootSummary {
  return {
    count: list.length,
    avgStrideCm: Number((mean(list.map((s) => s.strideM)) * 100).toFixed(1)),
    avgHeightCm: Number(mean(list.map((s) => s.heightCm)).toFixed(1)),
    avgSpeedMs: Number(mean(list.map((s) => s.speedMs)).toFixed(2)),
    avgStancePct: Number(mean(list.map((s) => s.stancePct)).toFixed(1)),
    avgImpactN: Math.round(mean(list.map((s) => s.impactN))),
    avgPushN: Math.round(mean(list.map((s) => s.pushN))),
    avgAngleDeg: Number(mean(list.map((s) => s.angleDeg)).toFixed(1)),
  };
}

/** 将平台 /api/gait-data/pages 返回的单步明细构建为连续 3D 步态时间线 */
export function buildTrajectoryTimeline(rawSteps: GaitStepRow[], report?: GaitReport | null): TrajectoryTimeline {
  const massKg = report?.weight && report.weight > 30 ? report.weight : 65;
  const sorted = [...rawSteps].sort((a, b) => {
    const ta = parseMs(a.timestamp);
    const tb = parseMs(b.timestamp);
    if (ta != null && tb != null && ta !== tb) return ta - tb;
    return (a.stepId ?? 0) - (b.stepId ?? 0) || (a.role ?? 0) - (b.role ?? 0);
  });

  const baseMs = sorted.map((s) => parseMs(s.timestamp)).find((v): v is number => v != null);
  const steps: StepFrame[] = [];
  const anomalies: TrajectoryAnomaly[] = [];
  let cursorT = 0;
  let cursorZ = 0.25;

  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i]!;
    const foot: 0 | 1 = r.role === 1 ? 1 : 0;
    const strideM = clamp(r.strideLength != null && r.strideLength > 0 ? r.strideLength / 1000 : 0.72, 0.25, 1.9);
    const durS = clamp(r.strideTime != null && r.strideTime > 150 ? r.strideTime / 1000 : 0.95, 0.35, 2.4);
    const heightCm = clamp(r.stepHeight != null && r.stepHeight >= 0 ? r.stepHeight : 4.2, 0.4, 22);
    const speedMs = r.stepSpeed != null && r.stepSpeed > 0 ? r.stepSpeed / 1000 : strideM / durS;
    const angleDeg = clamp(r.stepAngle ?? 0, -45, 45);
    const stancePct = clamp(r.stancePhase ?? 60, 35, 85);
    const swingPct = clamp(r.swingPhase ?? 100 - stancePct, 15, 65);
    const impactAccel = r.impactAccel ?? 14;
    const pushAccel = r.pushAccel ?? 4.5;

    // 优先参考报告均力，若无则用质量×加速度估算
    const repImp = foot === 0 ? report?.impactForceNByFoot?.left : report?.impactForceNByFoot?.right;
    const repPush = foot === 0 ? report?.propulsiveForceNByFoot?.left : report?.propulsiveForceNByFoot?.right;
    const impactN = Math.round(repImp && repImp > 100 ? repImp * clamp(impactAccel / 15, 0.75, 1.35) : massKg * (9.8 + impactAccel * 0.35));
    const pushN = Math.round(repPush && repPush > 10 ? repPush * clamp(pushAccel / 5, 0.65, 1.35) : massKg * pushAccel * 0.45);

    const tsMs = parseMs(r.timestamp);
    let t0 = tsMs != null && baseMs != null ? (tsMs - baseMs) / 1000 : cursorT;
    if (i > 0 && t0 < steps[i - 1]!.t0 + 0.08) t0 = steps[i - 1]!.t0 + durS * 0.52;
    const t1 = t0 + durS;
    const swingFrac = clamp(swingPct / 100, 0.25, 0.55);
    const tLand = t0 + durS * swingFrac;
    cursorT = t0 + durS * 0.55;

    cursorZ += i === 0 ? 0.28 : strideM * 0.56;
    const swingAmpM = clamp((r.swingAmplitude ?? 0) / 100, 0, 0.12);
    // 左脚在 +X 侧，右脚在 -X 侧
    const x = (foot === 0 ? 0.145 : -0.145) + (foot === 0 ? 1 : -1) * swingAmpM * 0.45;
    const prevSame = [...steps].reverse().find((s) => s.foot === foot);
    const prevZ = prevSame ? prevSame.z : Math.max(0, cursorZ - strideM * 0.85);
    const prevX = prevSame ? prevSame.x : x;

    const stepAnoms: string[] = [];
    if (heightCm < 3.0) {
      const text = `第 ${r.stepId ?? i + 1} 步（${foot === 0 ? "左脚" : "右脚"}）抬脚仅 ${heightCm.toFixed(1)} cm，存在绊倒风险`;
      stepAnoms.push("步高偏低");
      anomalies.push({ stepIndex: i, stepId: r.stepId ?? i + 1, foot, timeSec: t0 + (tLand - t0) * 0.5, severity: "warn", text });
    }
    if (Math.abs(angleDeg) > 15) {
      const text = `第 ${r.stepId ?? i + 1} 步（${foot === 0 ? "左脚" : "右脚"}）步进角 ${angleDeg.toFixed(1)}°，内外偏旋较大`;
      stepAnoms.push("步角偏大");
      anomalies.push({ stepIndex: i, stepId: r.stepId ?? i + 1, foot, timeSec: tLand, severity: "warn", text });
    }
    if (impactN > 1180) {
      const text = `第 ${r.stepId ?? i + 1} 步（${foot === 0 ? "左脚" : "右脚"}）着地冲击 ${impactN} N 偏高`;
      stepAnoms.push("冲击偏高");
      anomalies.push({ stepIndex: i, stepId: r.stepId ?? i + 1, foot, timeSec: tLand, severity: "err", text });
    }

    steps.push({
      index: i,
      stepId: r.stepId ?? i + 1,
      foot,
      timestamp: r.timestamp ?? "",
      t0,
      t1,
      tLand,
      strideM,
      heightCm,
      speedMs,
      angleDeg,
      stancePct,
      swingPct,
      impactN,
      pushN,
      impactAccel,
      pushAccel,
      z: cursorZ,
      prevZ,
      x,
      prevX,
      anomalies: stepAnoms,
    });
  }

  const leftSteps = steps.filter((s) => s.foot === 0);
  const rightSteps = steps.filter((s) => s.foot === 1);
  const left = summarizeFoot(leftSteps);
  const right = summarizeFoot(rightSteps);
  const totalDuration = steps.length ? Math.max(...steps.map((s) => s.t1)) : 1;
  const maxZ = steps.length ? steps[steps.length - 1]!.z + 0.45 : 2;
  const totalDistanceM = steps.length ? Math.max(0, steps[steps.length - 1]!.z - 0.25) : 0;

  let symmetryPct = report?.stepSymmetry ?? 0;
  if (!symmetryPct && left.avgStrideCm > 0 && right.avgStrideCm > 0) {
    symmetryPct = Math.max(0, Math.min(100, 100 - (2 * Math.abs(left.avgStrideCm - right.avgStrideCm)) / (left.avgStrideCm + right.avgStrideCm) * 100));
  }
  const cadenceSpm = report?.strideFrequency ?? (totalDuration > 0 ? Math.round((steps.length / totalDuration) * 60) : 0);
  const avgSpeedMs = report?.stepSpeed != null ? Number((report.stepSpeed / 3.6).toFixed(2)) : Number(mean(steps.map((s) => s.speedMs)).toFixed(2));
  const avgStrideCm = Number((mean(steps.map((s) => s.strideM)) * 100).toFixed(1));
  const avgHeightCm = Number(mean(steps.map((s) => s.heightCm)).toFixed(1));

  return {
    steps,
    totalDuration,
    totalDistanceM: Number(totalDistanceM.toFixed(2)),
    maxZ,
    left,
    right,
    symmetryPct: Number(symmetryPct.toFixed(1)),
    cadenceSpm: Math.round(cadenceSpm),
    avgSpeedMs,
    avgStrideCm,
    avgHeightCm,
    anomalies,
  };
}

/** 矢状面 2-Bone 腿部逆运动学：根据足部相对髋部的 (dz, dy) 求解自然髋屈伸与膝屈曲角 */
function solveLegAngles(dz: number, liftY: number, thighLen = 0.43, shinLen = 0.42): { hipPitch: number; kneeBend: number } {
  const hipHeight = 0.86;
  const dy = clamp(hipHeight - 0.095 - liftY, 0.35, thighLen + shinLen - 0.008);
  const dist = clamp(Math.hypot(dz, dy), 0.36, thighLen + shinLen - 0.006);
  const cosKnee = clamp((thighLen * thighLen + shinLen * shinLen - dist * dist) / (2 * thighLen * shinLen), -1, 1);
  const kneeInterior = Math.acos(cosKnee);
  const kneeBend = clamp(Math.PI - kneeInterior, 0.04, 1.32);

  const cosAlpha = clamp((thighLen * thighLen + dist * dist - shinLen * shinLen) / (2 * thighLen * dist), -1, 1);
  const alpha = Math.acos(cosAlpha);
  const targetAngle = Math.atan2(dz, dy); // 正值表示脚在髋前
  const hipPitch = clamp(targetAngle + alpha, -0.58, 0.92);
  return { hipPitch, kneeBend };
}

/** 按时间点采样连续全身步态姿态（支持全息展台原地走 / 3D 走廊前行 / 静态体态扫描） */
export function sampleGaitPose(tl: TrajectoryTimeline, rawTime: number, mode: StageMode): GaitPose {
  const t = clamp(rawTime, 0, Math.max(0.01, tl.totalDuration));
  const fallbackStep: StepFrame = {
    index: 0,
    stepId: 1,
    foot: 0,
    timestamp: "",
    t0: 0,
    t1: 1,
    tLand: 0.4,
    strideM: 0.72,
    heightCm: 4.2,
    speedMs: 0.85,
    angleDeg: 0,
    stancePct: 60,
    swingPct: 40,
    impactN: 950,
    pushN: 110,
    impactAccel: 14,
    pushAccel: 4.5,
    z: 0.3,
    prevZ: 0,
    x: 0.145,
    prevX: 0.145,
    anomalies: [],
  };

  if (!tl.steps.length) {
    const idleFoot = (foot: 0 | 1): FootPose => ({
      x: foot === 0 ? 0.145 : -0.145,
      y: 0,
      z: 0,
      pitchRad: 0,
      yawRad: 0,
      phase: "stance",
      u: 0,
      step: fallbackStep,
      hipPitch: 0,
      kneeBend: 0.04,
    });
    return {
      timeSec: 0,
      activeStep: fallbackStep,
      bodyZ: 0,
      pelvisBob: 0,
      pelvisSway: 0,
      pelvisYaw: 0,
      torsoYaw: 0,
      armSwingL: 0,
      armSwingR: 0,
      left: idleFoot(0),
      right: idleFoot(1),
      phaseLabel: "无步态帧",
    };
  }

  let activeStep = tl.steps[0]!;
  for (const s of tl.steps) if (t >= s.t0) activeStep = s;

  const sampleFootWorld = (foot: 0 | 1) => {
    const fSteps = tl.steps.filter((s) => s.foot === foot);
    const defX = foot === 0 ? 0.145 : -0.145;
    if (!fSteps.length) {
      return { x: defX, y: 0, z: activeStep.z, pitchRad: 0, yawRad: 0, phase: "stance" as const, u: 0, step: activeStep };
    }
    let st = fSteps[0]!;
    for (const s of fSteps) if (t >= s.t0) st = s;
    if (mode === "scan") {
      return {
        x: defX,
        y: 0,
        z: 0,
        pitchRad: 0,
        yawRad: (st.angleDeg * Math.PI) / 180,
        phase: "stance" as const,
        u: 0,
        step: st,
      };
    }
    if (t < st.t0) {
      return { x: st.prevX, y: 0, z: st.prevZ, pitchRad: 0, yawRad: (st.angleDeg * Math.PI) / 180, phase: "stance" as const, u: 0, step: st };
    }
    if (t <= st.tLand) {
      const p = clamp((t - st.t0) / Math.max(0.08, st.tLand - st.t0), 0, 1);
      const ease = p * p * (3 - 2 * p);
      const z = st.prevZ + (st.z - st.prevZ) * ease;
      const x = st.prevX + (st.x - st.prevX) * ease;
      // 真实步高放大 1.9 倍视觉呈现（标注数值保持实测 cm），让摆动弧和膝盖屈伸一眼清晰
      const y = Math.sin(p * Math.PI) * clamp((st.heightCm / 100) * 1.9, 0.02, 0.26);
      const pitchRad = Math.sin(p * Math.PI * 2) * 0.22;
      return { x, y, z, pitchRad, yawRad: (st.angleDeg * Math.PI) / 180, phase: "swing" as const, u: p, step: st };
    }
    const u = clamp((t - st.tLand) / Math.max(0.08, st.t1 - st.tLand), 0, 1);
    return {
      x: st.x,
      y: 0,
      z: st.z,
      pitchRad: (1 - u) * 0.08 - u * 0.14,
      yawRad: (st.angleDeg * Math.PI) / 180,
      phase: "stance" as const,
      u,
      step: st,
    };
  };

  const wL = sampleFootWorld(0);
  const wR = sampleFootWorld(1);
  const worldCenterZ = mode === "scan" ? 0 : (wL.z + wR.z) * 0.5;
  const bodyZ = mode === "runway" ? worldCenterZ : 0;

  // 展台原地模式：将双足坐标相对身体中心归零，使人物在科幻底座中央真实原地步态行走
  const relZL = mode === "scan" ? 0 : clamp(wL.z - worldCenterZ, -0.42, 0.42);
  const relZR = mode === "scan" ? 0 : clamp(wR.z - worldCenterZ, -0.42, 0.42);

  const ikL = mode === "scan" ? { hipPitch: 0, kneeBend: 0.03 } : solveLegAngles(relZL, wL.y);
  const ikR = mode === "scan" ? { hipPitch: 0, kneeBend: 0.03 } : solveLegAngles(relZR, wR.y);

  const strideDiff = relZL - relZR;
  const speedScale = clamp(tl.avgSpeedMs / 1.15, 0.35, 1.2);
  const pelvisBob = mode === "scan" ? 0 : -Math.abs(strideDiff) * 0.055 + 0.018;
  const pelvisSway = mode === "scan" ? 0 : clamp((wL.x + wR.x) * 0.18 + Math.sin(t * 3.8) * 0.014, -0.04, 0.04);
  const pelvisYaw = mode === "scan" ? 0 : clamp(strideDiff * 0.24, -0.18, 0.18);
  const torsoYaw = -pelvisYaw * 0.85;

  // 对侧自然摆臂（左脚前迈→右臂前摆，右脚前迈→左臂前摆）
  const armSwingL = mode === "scan" ? 0 : clamp(-strideDiff * 0.72 * speedScale, -0.46, 0.46);
  const armSwingR = mode === "scan" ? 0 : clamp(strideDiff * 0.72 * speedScale, -0.46, 0.46);

  const phaseLabel =
    mode === "scan"
      ? "静态全息体态扫描"
      : wL.phase === "swing" && wR.phase === "stance"
        ? "左脚摆动相 · 右腿单撑"
        : wR.phase === "swing" && wL.phase === "stance"
          ? "右脚摆动相 · 左腿单撑"
          : "双脚支撑相";

  return {
    timeSec: t,
    activeStep,
    bodyZ,
    pelvisBob,
    pelvisSway,
    pelvisYaw,
    torsoYaw,
    armSwingL,
    armSwingR,
    left: { ...wL, z: mode === "runway" ? wL.z : relZL, hipPitch: ikL.hipPitch, kneeBend: ikL.kneeBend },
    right: { ...wR, z: mode === "runway" ? wR.z : relZR, hipPitch: ikR.hipPitch, kneeBend: ikR.kneeBend },
    phaseLabel,
  };
}

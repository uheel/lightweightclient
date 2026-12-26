import { describe, expect, it } from "vitest";
import type { GaitStepRow } from "../../api/gait";
import { buildTrajectoryTimeline, sampleGaitPose, TRAJ_PRESETS } from "../trajectory/kinematics";

describe("gait trajectory kinematics", () => {
  const sampleSteps: GaitStepRow[] = [
    {
      stepId: 1,
      role: 0,
      timestamp: "2026-12-18 09:38:05.000",
      strideLength: 780,
      strideTime: 900,
      stepHeight: 4.6,
      stepSpeed: 860,
      stepAngle: -2,
      stancePhase: 59,
      swingPhase: 41,
      impactAccel: 14,
      pushAccel: 5.5,
    },
    {
      stepId: 2,
      role: 1,
      timestamp: "2026-12-18 09:38:05.550",
      strideLength: 620,
      strideTime: 980,
      stepHeight: 2.3, // low clearance -> warn
      stepSpeed: 640,
      stepAngle: 17.5, // wide angle -> warn
      stancePhase: 63,
      swingPhase: 37,
      impactAccel: 22,
      pushAccel: 3.1,
    },
    {
      stepId: 3,
      role: 0,
      timestamp: "2026-12-18 09:38:06.150",
      strideLength: 820,
      strideTime: 880,
      stepHeight: 5.1,
      stepSpeed: 930,
      stepAngle: -1.5,
      stancePhase: 58,
      swingPhase: 42,
      impactAccel: 15,
      pushAccel: 5.8,
    },
  ];

  it("builds timeline, bilateral summaries, and detects low-clearance & wide-angle anomalies", () => {
    const tl = buildTrajectoryTimeline(sampleSteps, { id: "seg1", weight: 70, stepSymmetry: 82.5 });
    expect(tl.steps.length).toBe(3);
    expect(tl.left.count).toBe(2);
    expect(tl.right.count).toBe(1);
    expect(tl.totalDuration).toBeGreaterThan(1.5);
    expect(tl.symmetryPct).toBe(82.5);
    expect(tl.anomalies.some((a) => a.text.includes("抬脚仅 2.3 cm"))).toBe(true);
    expect(tl.anomalies.some((a) => a.text.includes("步进角 17.5°"))).toBe(true);
  });

  it("samples bounded 2-Bone IK joint angles across pedestal, runway, and scan modes", () => {
    const tl = buildTrajectoryTimeline(sampleSteps);

    const ped = sampleGaitPose(tl, 0.2, "pedestal");
    expect(ped.bodyZ).toBe(0);
    expect(ped.left.phase).toBe("swing");
    expect(ped.left.y).toBeGreaterThan(0);
    expect(ped.left.kneeBend).toBeGreaterThan(0.05);
    expect(ped.left.kneeBend).toBeLessThanOrEqual(1.32);

    const run = sampleGaitPose(tl, 1.3, "runway");
    expect(run.bodyZ).toBeGreaterThan(0.3);

    const scan = sampleGaitPose(tl, 0.8, "scan");
    expect(scan.bodyZ).toBe(0);
    expect(scan.left.hipPitch).toBe(0);
    expect(scan.armSwingL).toBe(0);
    expect(scan.phaseLabel).toBe("静态全息体态扫描");
  });

  it("handles empty step arrays cleanly and exposes 4 valid presets", () => {
    const tl = buildTrajectoryTimeline([]);
    const pose = sampleGaitPose(tl, 0.5, "pedestal");
    expect(pose.phaseLabel).toBe("无步态帧");
    expect(Object.keys(TRAJ_PRESETS)).toEqual(["flagship", "showroom", "clinical", "minimal"]);
  });
});

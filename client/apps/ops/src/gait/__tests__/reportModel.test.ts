import { describe, expect, it } from "vitest";
import { createSseState, feedSseChunk, type GaitReport, type GaitTrendRecord } from "../../api/gait";
import { buildReportComparison, buildTrendViewModel, scoreTier } from "../reportModel";

describe("gait report comparison", () => {
  const baseRef: GaitReport["referenceStandard"] = {
    minHeight: 170,
    maxHeight: 185,
    stepSpeed: { min: 4.32, max: 5.76 }, // 1.2 ~ 1.6 m/s
    strideFrequencyStepsPerMinute: { min: 100, max: 120 },
    stepSymmetryPercent: { min: 90, max: 100 },
    strideLengthCm: { min: 130, max: 160 },
  };

  it("identifies improved and worsened metrics relative to reference range", () => {
    const prev: GaitReport = {
      id: "r1",
      title: "1001",
      realName: "测试长者",
      height: 175,
      stepSpeed: 2.16, // 0.6 m/s (low)
      strideFrequency: 85, // low
      stepSymmetry: 78, // low
      strideLengthByFoot: { left: 95, right: 105 },
      fallRiskScore: 36,
      fallRiskType: 2,
      gaitAnalysisResponse: { score: 62 },
      referenceStandard: baseRef,
    };
    const curr: GaitReport = {
      id: "r2",
      title: "1002",
      realName: "测试长者",
      height: 175,
      stepSpeed: 4.68, // 1.3 m/s (normal -> improved)
      strideFrequency: 80, // lower than 85 -> worsened
      stepSymmetry: 92, // normal -> improved
      strideLengthByFoot: { left: 135, right: 137 }, // normal -> improved
      fallRiskScore: 18,
      fallRiskType: 1,
      gaitAnalysisResponse: { score: 84 },
      referenceStandard: baseRef,
    };

    const cmp = buildReportComparison(prev, curr);
    expect(cmp.scoreDelta).toBe(22);
    expect(cmp.riskScoreDelta).toBe(-18);

    const speedRow = cmp.rows.find((r) => r.title === "步速");
    const freqRow = cmp.rows.find((r) => r.title === "步频");
    const symRow = cmp.rows.find((r) => r.title === "对称性");

    expect(speedRow?.trend).toBe("improved");
    expect(speedRow?.prevText).toBe("0.6 m/s");
    expect(speedRow?.currText).toBe("1.3 m/s");
    expect(freqRow?.trend).toBe("worsened");
    expect(symRow?.trend).toBe("improved");
    expect(cmp.improvedCount).toBeGreaterThanOrEqual(3);
    expect(cmp.worsenedCount).toBeGreaterThanOrEqual(1);
  });
});

describe("gait trend view model", () => {
  it("normalizes stepSpeed from km/h to m/s and computes 4-tier score distribution", () => {
    const records: GaitTrendRecord[] = [
      { id: "s1", createdAt: "2026-10-01 09:00:00", score: 58, stepCount: 12, stepSpeed: 1.8, supportPhaseLeft: 62, supportPhaseRight: 60 },
      { id: "s2", createdAt: "2026-10-10 10:00:00", score: 70, stepCount: 20, stepSpeed: 3.6, supportPhaseLeft: 60, supportPhaseRight: 59 },
      { id: "s3", createdAt: "2026-10-20 11:00:00", score: 82, stepCount: 24, stepSpeed: 4.32, supportPhaseLeft: 59, supportPhaseRight: 58.5 },
      { id: "s4", createdAt: "2026-11-01 15:00:00", score: 94, stepCount: 30, stepSpeed: 5.04, supportPhaseLeft: 58, supportPhaseRight: 58 },
    ];

    const vm = buildTrendViewModel(records);
    expect(vm.totalCount).toBe(4);
    expect(vm.excellentCount).toBe(1);
    expect(vm.goodCount).toBe(1);
    expect(vm.fairCount).toBe(1);
    expect(vm.poorCount).toBe(1);
    expect(vm.latestScore).toBe(94);
    expect(vm.latestScoreChange).toBe(12);
    expect(scoreTier(94).label).toBe("优质");

    const speedChart = vm.charts.find((c) => c.key === "stepSpeed");
    expect(speedChart?.unit).toBe("m/s");
    expect(speedChart?.latestText).toBe("1.4 m/s");
    expect(speedChart?.latestSub).toBe("5 km/h");
    expect(speedChart?.points.map((p) => p.value)).toEqual([0.5, 1, 1.2, 1.4]);

    const supportChart = vm.charts.find((c) => c.key === "supportPhase");
    expect(supportChart?.bilateral).toBe(true);
    expect(supportChart?.points.length).toBe(4);
    expect(supportChart?.points[3]?.left).toBe(58);
    expect(supportChart?.points[3]?.right).toBe(58);
  });
});

describe("AI trend SSE parser", () => {
  it("parses chunked thinking, message, reset, and DONE events", () => {
    const state = createSseState();
    feedSseChunk(state, 'event: thinking\ndata: {"content":"先看"}\n\nevent: thinking\ndata: {"content":"评分"}\n\n');
    feedSseChunk(state, 'event: message\ndata: {"content":"旧草稿"}\n\nevent: text.reset\ndata: {}\n\n');
    feedSseChunk(state, 'event: message\ndata: {"content":"1. 步态整体"}\n\ndata: {"content":"向好"}\n\ndata: DONE\n\n');

    expect(state.thinking).toBe("");
    expect(state.content).toBe("1. 步态整体向好");
    expect(state.done).toBe(true);
  });
});

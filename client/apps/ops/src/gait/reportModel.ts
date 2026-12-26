import { parsePlatformTime, platformNow } from "@radar/core";
import type { ByFoot, GaitReport, GaitSensor, GaitTrendPoint, GaitTrendRecord, Range } from "../api/gait";

/**
 * 步态报告的显示规则（和网页端报告页一致）：评分、风险、AI 建议取平台算好的；
 * 偏高偏低按参考范围判断，左右对称性 = 100 - 2|左-右|/(左+右)×100（取绝对值，限制在 0～100）。
 */
export type Level = "normal" | "low" | "high";

export interface Reading {
  value: string;
  /** 原始数值，范围条上定位用 */
  raw?: number;
  unit?: string;
  level: Level;
}

export interface Metric {
  title: string;
  reference: string;
  /** 参考范围，范围条用 */
  range?: Range;
  /** 单值，或者左右（加合计 / 对称性） */
  value?: Reading;
  left?: Reading;
  right?: Reading;
  total?: Reading;
  symmetry?: Reading;
  /** 步数没有参考范围，不显示偏高偏低 */
  plain?: boolean;
}

/** AI 建议的一段：平台返回的是 Markdown（标题、1. 列表、- 列表、**粗体**） */
export type InlineText = { text: string; bold?: boolean }[];
export type AdviceBlock =
  | { kind: "heading"; text: InlineText }
  | { kind: "para"; text: InlineText }
  | { kind: "ol"; start: number; items: InlineText[] }
  | { kind: "ul"; items: InlineText[] };

function parseInline(line: string): InlineText {
  // 按 ** 切开，奇数段是粗体；没配对的 ** 和单个 * 直接去掉
  const parts = line.split("**");
  const paired = parts.length % 2 === 1;
  return parts
    .map((text, i) => ({ text: text.replace(/\*/g, ""), bold: paired && i % 2 === 1 }))
    .filter((x) => x.text);
}

/** 只认平台实际用到的写法（2026-11-01 扫过李虎 161 份报告）。"1、" 也算列表；一行里连着写的几条先拆开，3.2km 这种小数不算 */
export function parseAdvice(texts: string[]): AdviceBlock[] {
  const lines = texts
    .flatMap((t) => t.split(/\s*\n+\s*|\s+(?=\d+、|\d+\.\s|\d+\.\*\*)/))
    .map((l) => l.trim())
    .filter(Boolean);
  const blocks: AdviceBlock[] = [];
  for (const line of lines) {
    const last = blocks[blocks.length - 1];
    const heading = /^#{1,6}\s*(.+)$/.exec(line);
    const numbered = /^(\d+)[、.]\s*(.+)$/.exec(line);
    const bullet = /^[-•]\s+(.+)$/.exec(line);
    if (heading) blocks.push({ kind: "heading", text: parseInline(heading[1]) });
    else if (numbered) {
      if (last?.kind === "ol") last.items.push(parseInline(numbered[2]));
      else blocks.push({ kind: "ol", start: Number(numbered[1]), items: [parseInline(numbered[2])] });
    } else if (bullet) {
      if (last?.kind === "ul") last.items.push(parseInline(bullet[1]));
      else blocks.push({ kind: "ul", items: [parseInline(bullet[1])] });
    } else blocks.push({ kind: "para", text: parseInline(line) });
  }
  return blocks;
}

export const LEVEL_TEXT: Record<Level, string> = { normal: "正常", low: "偏低", high: "偏高" };

export function num(v: number | undefined, digits = 0) {
  return v == null || !Number.isFinite(v) ? "-" : String(Number(v.toFixed(digits)));
}

function levelOf(v: number | undefined, r?: Partial<Range>): Level {
  if (v == null || !r) return "normal";
  if (r.min != null && v < r.min) return "low";
  if (r.max != null && v > r.max) return "high";
  return "normal";
}

function reading(v: number | undefined, unit: string, r?: Range, digits = 0): Reading {
  return { value: num(v, digits), raw: v, unit, level: levelOf(v, r) };
}

function symmetryOf(l?: number, r?: number) {
  if (l == null || r == null) return undefined;
  const a = Math.abs(l);
  const b = Math.abs(r);
  if (a + b === 0) return undefined;
  return Math.min(100, Math.max(0, 100 - (2 * Math.abs(a - b)) / (a + b) * 100));
}

const rangeText = (r: Range | undefined, unit: string, digits = 2) => (r ? `${num(r.min, digits)}-${num(r.max, digits)} ${unit}` : "-");

/** 平台老数据的左右脚都是 0、只有合计：当没有分左右 */
function feet(f: ByFoot | undefined, total?: number) {
  const left = f?.left;
  const right = f?.right;
  if ((total ?? 0) > 0 && !left && !right) return { left: undefined, right: undefined };
  return { left, right };
}

function pair(title: string, f: ByFoot | undefined, unit: string, r: Range | undefined, sym: Range | undefined, digits = 0, refDigits = 2): Metric {
  return {
    title,
    reference: rangeText(r, unit, refDigits),
    range: r,
    left: reading(f?.left, unit, r, digits),
    right: reading(f?.right, unit, r, digits),
    symmetry: reading(symmetryOf(f?.left, f?.right), "%", sym, 1),
  };
}

const ratioOf = (len: number | undefined, height: number | undefined) => (len && height ? (len / height) * 100 : undefined);

export interface ReportModel {
  score: Reading;
  /** 左右脚或单值超出参考范围的指标 */
  attention: { title: string; low: boolean; high: boolean }[];
  risk: { text: string; level: Level | "unknown"; score?: number };
  analysis: AdviceBlock[];
  groups: { title: string; metrics: Metric[] }[];
  patient: { name: string; gender: string; age: string; height: string; weight: string; reportNo: string; date: string };
  pendingAi: boolean;
}

export function buildReport(d: GaitReport, opts: { reportNo?: string; aiTimedOut?: boolean } = {}): ReportModel {
  const ref = d.referenceStandard ?? {};
  const speed = d.stepSpeed == null ? undefined : d.stepSpeed / 3.6;
  const speedRange = ref.stepSpeed && { min: ref.stepSpeed.min / 3.6, max: ref.stepSpeed.max / 3.6 };
  const sym = ref.stepSymmetryPercent;
  const score = d.gaitAnalysisResponse?.score;

  // 步幅身高比的参考范围：步幅下限 / 身高上限 ～ 步幅上限 / 身高下限
  const stride = ref.strideLengthCm;
  const ratioRange = stride && ref.minHeight && ref.maxHeight ? { min: (stride.min / ref.maxHeight) * 100, max: (stride.max / ref.minHeight) * 100 } : undefined;
  const ratio: ByFoot = {
    left: ratioOf(d.strideLengthByFoot?.left || d.strideLengthByFoot?.average || d.strideLength, d.height),
    right: ratioOf(d.strideLengthByFoot?.right || d.strideLengthByFoot?.average || d.strideLength, d.height),
  };

  const steps = feet(d.stepCountByFoot, d.stepCount);
  const doubleSupport =
    d.double_support_ratio ??
    (d.strideTime && d.doubleFootSupportTime ? (d.doubleFootSupportTime / d.strideTime) * 100 : Math.max(0, (d.supportPhaseRatio ?? 0) - (d.swingPhaseRatio ?? 0)));

  const groups: ReportModel["groups"] = [
    {
      title: "步态基础指标",
      metrics: [
        {
          title: "步数",
          reference: "暂无",
          plain: true,
          left: reading(steps.left, "步"),
          right: reading(steps.right, "步"),
          total: reading(steps.left != null && steps.right != null ? steps.left + steps.right : d.stepCount, "步"),
        },
        { title: "步频", reference: rangeText(ref.strideFrequencyStepsPerMinute, "步/分"), range: ref.strideFrequencyStepsPerMinute, value: reading(d.strideFrequency, "步/分", ref.strideFrequencyStepsPerMinute) },
        { title: "步速", reference: rangeText(speedRange, "m/s"), range: speedRange, value: reading(speed, "m/s", speedRange, 2) },
        { title: "对称性", reference: rangeText(sym, "%"), range: sym, value: reading(d.stepSymmetry, "%", sym, 1) },
        pair("步高", { ...feet(d.stepHeightByFoot, d.stepHeight) }, "cm", ref.stepHeightCm, sym, 1),
        pair("步幅", d.strideLengthByFoot, "cm", stride, sym, 1),
        pair("步幅身高比", ratio, "%", ratioRange, sym, 1, 1),
      ],
    },
    {
      title: "步态时间指标",
      metrics: [
        pair("步幅时间", { ...feet(d.strideTimeByFoot, d.strideTime) }, "s", ref.strideTimeSeconds, sym, 2),
        pair("支撑相", d.supportPhaseRatioByFoot, "%", ref.supportPhasePercent, sym, 1),
        pair("摆动相", d.swingPhaseRatioByFoot, "%", ref.swingPhasePercent, sym, 1),
        { title: "双脚支撑比", reference: rangeText(ref.doubleSupportPercent, "%"), range: ref.doubleSupportPercent, value: reading(doubleSupport, "%", ref.doubleSupportPercent, 1) },
      ],
    },
    {
      title: "步态力学指标",
      metrics: [
        pair("冲击力", d.impactForceNByFoot, "N", ref.impactForceN, sym),
        pair("推进力", d.propulsiveForceNByFoot, "N", ref.propulsiveForceN, sym, 2),
        pair("步进角", d.stepAngleByFoot, "°", ref.stepAngleDegrees, sym, 1),
        pair("内/外翻角度", d.rotationByFoot, "°", ref.rotationDegrees, sym, 1),
        pair("摆动幅度", d.swingByFoot, "cm", ref.swingCm, sym, 1),
      ],
    },
  ];

  const riskLevel = d.fallRiskType === 1 ? "normal" : d.fallRiskType === 2 ? "low" : d.fallRiskType === 3 ? "high" : "unknown";
  const riskText = d.fallRiskTypeDsp || (d.fallRiskType === 1 ? "低风险" : d.fallRiskType === 2 ? "中风险" : d.fallRiskType === 3 ? "高风险" : "未评估");

  const given = (d.gaitAnalysisResponse?.analysis ?? []).filter(Boolean);
  const pendingAi = !given.length && d.aiAnalysisStatus === "pending" && !opts.aiTimedOut;
  const analysis = given.length
    ? given
    : pendingAi
      ? ["AI 分析生成中…"]
      : d.aiAnalysisStatus === "pending"
        ? ["AI 分析生成超时"]
        : d.aiAnalysisStatus === "failed"
          ? ["AI 分析生成失败"]
          : d.aiAnalysisStatus === "empty"
            ? ["AI 没有返回分析结论"]
            : ["这次检测没有分析结论"];

  const attention = groups
    .flatMap((g) => g.metrics)
    .filter((x) => !x.plain)
    .map((x) => {
      const levels = [x.value, x.left, x.right].map((r) => r?.level);
      return { title: x.title, low: levels.includes("low"), high: levels.includes("high") };
    })
    .filter((x) => x.low || x.high);

  return {
    score: { value: num(score), raw: score, unit: "分", level: score == null ? "normal" : levelOf(score, { min: 80 }) },
    attention,
    risk: { text: riskText, level: riskLevel, score: d.fallRiskScore },
    analysis: parseAdvice(analysis),
    groups,
    patient: {
      name: d.realName || "-",
      gender: d.gender === 1 ? "男" : d.gender === 2 ? "女" : "-",
      age: d.age ? `${d.age} 岁` : "-",
      height: d.height ? `${num(d.height)} cm` : "-",
      weight: d.weight ? `${num(d.weight)} kg` : "-",
      reportNo: opts.reportNo || d.title || d.id,
      date: (d.createdAt ?? "").slice(0, 10) || "-",
    },
    pendingAi,
  };
}

// ---------- 传感器在线 ----------

export type SensorLink = "online" | "stale" | "offline";

/** 最后活动在这么久之内才算真的在线 */
const FRESH_MS = 30 * 60_000;

/**
 * 平台的 isOnline 对步态传感器不可靠（2026-11-01：显示在线的 62 台没有一台 24 小时内有活动，
 * 其中 23 台列表里连活动时间都没有）。所以显示在线的还要看最后活动时间，活动已经过期的单独标出来，不算在线。
 * 传感器经手机蓝牙上传，不接实时数据判断。
 */
export function sensorLink(d: Pick<GaitSensor, "isOnline" | "lastActivityTime">, now = platformNow()): SensorLink {
  if (!d.isOnline) return "offline";
  const t = d.lastActivityTime ? parsePlatformTime(d.lastActivityTime) : NaN;
  return Number.isFinite(t) && now - t <= FRESH_MS ? "online" : "stale";
}

export const SENSOR_LINK_TEXT: Record<SensorLink, string> = { online: "在线", stale: "活动已过期", offline: "离线" };

// ---------- 指标临床释义 ----------

export const METRIC_HELP: Record<string, string> = {
  步数: "本次采集检测到的有效总步数；样本过少（如少于 20 步）时建议平整路面连续行走复测",
  步频: "每分钟迈出的步数，反映行走节奏快慢",
  步速: "单位时间行走距离（m/s），是评估跌倒风险与功能独立性的核心指标",
  对称性: "左右脚各项步态特征的一致程度，越接近 100% 越平衡",
  步高: "摆动期足部抬离地面的最大高度，偏低易发生绊倒风险",
  步幅: "同侧脚连续两次着地之间的距离，反映下肢推进与活动度",
  步幅身高比: "步幅占身高的百分比，消除身高差异后的步幅评估",
  步幅时间: "完成一个完整步态周期（同侧脚两次着地）所需时间",
  支撑相: "单脚接触地面承重的时间占比，偏高常提示单腿稳定性下降",
  摆动相: "单脚离地向前迈步的时间占比，与支撑相之和约为 100%",
  双脚支撑比: "双脚同时着地的时间占比，偏高表示身体需要更长双足稳定期",
  冲击力: "足跟着地瞬间的地面反作用力，反映缓冲能力",
  推进力: "足尖蹬离地面向前的推进力，偏低提示踝跖屈与蹬伸力量不足",
  步进角: "足部纵轴与行进方向的夹角（外八/内八），偏大或偏小影响平衡",
  "内/外翻角度": "足部着地及推进时的内外翻偏转角度，异常可能增加踝关节扭伤风险",
  摆动幅度: "摆动期足部横向偏摆幅度，过大提示步态不稳或代偿甩腿",
};

// ---------- 双报告横向对比 ----------

export type CompareTrend = "improved" | "worsened" | "same" | "neutral";

export interface CompareRow {
  group: string;
  title: string;
  unit: string;
  reference: string;
  prevVal?: number;
  currVal?: number;
  prevText: string;
  currText: string;
  deltaText: string;
  trend: CompareTrend;
  prevLevel: Level;
  currLevel: Level;
}

export interface ReportComparison {
  prev: ReportModel;
  curr: ReportModel;
  scoreDelta?: number;
  riskScoreDelta?: number;
  rows: CompareRow[];
  improvedCount: number;
  worsenedCount: number;
}

/** 计算数值距离参考区间的偏离度（在区间内为 0） */
function distToRange(v: number, r?: Range) {
  if (!r) return 0;
  if (v < r.min) return r.min - v;
  if (v > r.max) return v - r.max;
  return 0;
}

function metricScalar(m: Metric): { raw?: number; level: Level; unit: string; digits: number } {
  if (m.value) {
    const digits = m.value.value.includes(".") ? m.value.value.split(".")[1]!.length : 0;
    return { raw: m.value.raw, level: m.value.level, unit: m.value.unit ?? "", digits };
  }
  if (m.total) {
    return { raw: m.total.raw, level: "normal", unit: m.total.unit ?? "", digits: 0 };
  }
  const vals = [m.left?.raw, m.right?.raw].filter((v): v is number => v != null && Number.isFinite(v));
  const raw = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
  const levels = [m.left?.level, m.right?.level];
  const level: Level = levels.includes("high") ? "high" : levels.includes("low") ? "low" : "normal";
  const sample = m.left?.value !== "-" ? m.left?.value : m.right?.value;
  const digits = sample && sample.includes(".") ? sample.split(".")[1]!.length : 1;
  return { raw, level, unit: m.left?.unit ?? m.right?.unit ?? "", digits };
}

export function buildReportComparison(prevRaw: GaitReport, currRaw: GaitReport, opts?: { prevNo?: string; currNo?: string }): ReportComparison {
  const prev = buildReport(prevRaw, { reportNo: opts?.prevNo });
  const curr = buildReport(currRaw, { reportNo: opts?.currNo });
  const rows: CompareRow[] = [];

  for (let gi = 0; gi < curr.groups.length; gi++) {
    const cg = curr.groups[gi]!;
    const pg = prev.groups[gi];
    for (let mi = 0; mi < cg.metrics.length; mi++) {
      const cm = cg.metrics[mi]!;
      const pm = pg?.metrics[mi];
      const ps = pm ? metricScalar(pm) : { raw: undefined, level: "normal" as Level, unit: "", digits: 1 };
      const cs = metricScalar(cm);
      const digits = Math.max(ps.digits, cs.digits);
      const unit = cs.unit || ps.unit;
      let deltaText = "-";
      let trend: CompareTrend = "neutral";

      if (ps.raw != null && cs.raw != null && Number.isFinite(ps.raw) && Number.isFinite(cs.raw)) {
        const diff = cs.raw - ps.raw;
        const eps = Math.pow(10, -(digits + 1));
        if (Math.abs(diff) < eps) {
          deltaText = "持平";
          trend = "same";
        } else {
          deltaText = `${diff > 0 ? "+" : ""}${num(diff, digits)}${unit ? ` ${unit}` : ""}`;
          if (!cm.plain && cm.range) {
            const dPrev = distToRange(ps.raw, cm.range);
            const dCurr = distToRange(cs.raw, cm.range);
            if (dCurr < dPrev - eps) trend = "improved";
            else if (dCurr > dPrev + eps) trend = "worsened";
            else trend = "neutral";
          }
        }
      }

      rows.push({
        group: cg.title,
        title: cm.title,
        unit,
        reference: cm.reference,
        prevVal: ps.raw,
        currVal: cs.raw,
        prevText: ps.raw != null ? `${num(ps.raw, digits)}${unit ? ` ${unit}` : ""}` : "-",
        currText: cs.raw != null ? `${num(cs.raw, digits)}${unit ? ` ${unit}` : ""}` : "-",
        deltaText,
        trend,
        prevLevel: ps.level,
        currLevel: cs.level,
      });
    }
  }

  const scoreDelta = prev.score.raw != null && curr.score.raw != null ? Number((curr.score.raw - prev.score.raw).toFixed(1)) : undefined;
  const riskScoreDelta = prev.risk.score != null && curr.risk.score != null ? Number((curr.risk.score - prev.risk.score).toFixed(1)) : undefined;

  return {
    prev,
    curr,
    scoreDelta,
    riskScoreDelta,
    rows,
    improvedCount: rows.filter((r) => r.trend === "improved").length,
    worsenedCount: rows.filter((r) => r.trend === "worsened").length,
  };
}

// ---------- 步态趋势视图模型 ----------

export interface TrendScorePoint {
  date: string;
  value: number;
  segmentId?: string;
  count: number;
}

export interface TrendMetricPoint {
  date: string;
  value?: number;
  left?: number;
  right?: number;
  segmentId?: string;
}

export interface TrendMetricChart {
  key: string;
  group: "步态基础指标" | "步态时间指标" | "步态力学指标";
  title: string;
  unit: string;
  digits: number;
  bilateral?: boolean;
  color: string;
  latestText: string;
  latestSub?: string;
  points: TrendMetricPoint[];
}

export interface TrendViewModel {
  totalCount: number;
  excellentCount: number;
  goodCount: number;
  fairCount: number;
  poorCount: number;
  latestScore?: number;
  latestLevel: string;
  latestScoreChange?: number;
  latestCreatedAt?: string;
  latestSegmentId?: string;
  scorePoints: TrendScorePoint[];
  charts: TrendMetricChart[];
}

export function scoreTier(score: number | undefined): { label: string; color: string; bucket: "excellent" | "good" | "fair" | "poor" | "none" } {
  if (score == null || !Number.isFinite(score)) return { label: "-", color: "default", bucket: "none" };
  if (score >= 90) return { label: "优质", color: "green", bucket: "excellent" };
  if (score >= 75) return { label: "良好", color: "blue", bucket: "good" };
  if (score >= 60) return { label: "一般", color: "orange", bucket: "fair" };
  return { label: "较差", color: "red", bucket: "poor" };
}

const avg = (nums: number[]) => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : undefined);

/**
 * 归一化步态趋势数据：
 * - 统一把 stepSpeed (km/h) 换算为 m/s（与单份报告口径一致）
 * - 按天聚合 15 项指标（含双脚左右曲线），保留当天最新一条 segmentId 以便点击下钻报告
 */
export function buildTrendViewModel(records: GaitTrendRecord[], serverScorePoints: GaitTrendPoint[] = []): TrendViewModel {
  // 按时间正序排，方便按天聚合与画曲线
  const asc = [...records].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
  const desc = [...asc].reverse();

  let excellentCount = 0;
  let goodCount = 0;
  let fairCount = 0;
  let poorCount = 0;
  for (const r of records) {
    const b = scoreTier(r.score).bucket;
    if (b === "excellent") excellentCount++;
    else if (b === "good") goodCount++;
    else if (b === "fair") fairCount++;
    else if (b === "poor") poorCount++;
  }

  const latest = desc[0];
  const prev = desc[1];
  const latestScoreChange =
    latest?.score != null && prev?.score != null ? Number((latest.score - prev.score).toFixed(1)) : undefined;

  // 按天分组
  const byDay = new Map<string, GaitTrendRecord[]>();
  for (const r of asc) {
    const day = (r.createdAt ?? "").slice(0, 10);
    if (!day) continue;
    const list = byDay.get(day);
    if (list) list.push(r);
    else byDay.set(day, [r]);
  }
  const days = [...byDay.keys()].sort();

  // 综合评分主曲线：优先使用服务端每日聚合点，补齐对应日期最新 segmentId；无服务端点时本地按天均值兜底
  const validServer = serverScorePoints.filter((p) => p.score != null && Number.isFinite(p.score));
  const scorePoints: TrendScorePoint[] = validServer.length
    ? validServer.map((p) => {
        const day = p.date.slice(0, 10);
        const dayRows = byDay.get(day) ?? [];
        return {
          date: day,
          value: Number(p.score!.toFixed(1)),
          segmentId: dayRows[dayRows.length - 1]?.id,
          count: dayRows.length || 1,
        };
      })
    : days
        .map((day): TrendScorePoint | null => {
          const list = byDay.get(day)!;
          const v = avg(list.map((x) => x.score).filter((x): x is number => x != null && Number.isFinite(x)));
          return v == null ? null : { date: day, value: Number(v.toFixed(1)), segmentId: list[list.length - 1]?.id, count: list.length };
        })
        .filter((x): x is TrendScorePoint => x !== null);

  function singleSeries(
    key: string,
    group: TrendMetricChart["group"],
    title: string,
    unit: string,
    digits: number,
    color: string,
    pick: (r: GaitTrendRecord) => number | undefined,
    extraSub?: (v: number) => string,
  ): TrendMetricChart {
    const points: TrendMetricPoint[] = [];
    for (const day of days) {
      const list = byDay.get(day)!;
      const v = avg(list.map(pick).filter((x): x is number => x != null && Number.isFinite(x)));
      if (v != null) points.push({ date: day, value: Number(v.toFixed(digits)), segmentId: list[list.length - 1]?.id });
    }
    const lastVal = latest ? pick(latest) : points[points.length - 1]?.value;
    return {
      key,
      group,
      title,
      unit,
      digits,
      color,
      latestText: lastVal != null && Number.isFinite(lastVal) ? `${num(lastVal, digits)} ${unit}` : "-",
      latestSub: lastVal != null && extraSub ? extraSub(lastVal) : undefined,
      points,
    };
  }

  function bilateralSeries(
    key: string,
    group: TrendMetricChart["group"],
    title: string,
    unit: string,
    digits: number,
    pickL: (r: GaitTrendRecord) => number | undefined,
    pickR: (r: GaitTrendRecord) => number | undefined,
  ): TrendMetricChart {
    const points: TrendMetricPoint[] = [];
    for (const day of days) {
      const list = byDay.get(day)!;
      const l = avg(list.map(pickL).filter((x): x is number => x != null && Number.isFinite(x)));
      const r = avg(list.map(pickR).filter((x): x is number => x != null && Number.isFinite(x)));
      if (l != null || r != null) {
        points.push({
          date: day,
          left: l != null ? Number(l.toFixed(digits)) : undefined,
          right: r != null ? Number(r.toFixed(digits)) : undefined,
          segmentId: list[list.length - 1]?.id,
        });
      }
    }
    const ll = latest ? pickL(latest) : points[points.length - 1]?.left;
    const rr = latest ? pickR(latest) : points[points.length - 1]?.right;
    const latestText =
      ll != null || rr != null ? `左 ${num(ll, digits)} / 右 ${num(rr, digits)} ${unit}` : "-";
    return { key, group, title, unit, digits, bilateral: true, color: "#3B4FD8", latestText, points };
  }

  const charts: TrendMetricChart[] = [
    singleSeries("stepCount", "步态基础指标", "步数", "步", 0, "#0F8A72", (r) => r.stepCount),
    singleSeries("strideFrequency", "步态基础指标", "步频", "步/分", 0, "#3B4FD8", (r) => r.strideFrequency),
    singleSeries("strideLength", "步态基础指标", "步幅", "cm", 1, "#D97706", (r) => r.strideLength),
    singleSeries(
      "stepSpeed",
      "步态基础指标",
      "步速",
      "m/s",
      2,
      "#2563EB",
      (r) => (r.stepSpeed != null ? r.stepSpeed / 3.6 : undefined),
      (ms) => `${num(ms * 3.6, 1)} km/h`,
    ),
    singleSeries("stepHeight", "步态基础指标", "步高", "cm", 1, "#7C3AED", (r) => r.stepHeight),
    singleSeries("stepSymmetry", "步态基础指标", "对称性", "%", 1, "#DB2777", (r) => r.stepSymmetry),

    singleSeries("strideTime", "步态时间指标", "步幅时间", "s", 2, "#0284C7", (r) => r.strideTime),
    bilateralSeries("supportPhase", "步态时间指标", "支撑相", "%", 1, (r) => r.supportPhaseLeft, (r) => r.supportPhaseRight),
    bilateralSeries("swingPhase", "步态时间指标", "摆动相", "%", 1, (r) => r.swingPhaseLeft, (r) => r.swingPhaseRight),
    singleSeries("doubleSupport", "步态时间指标", "双脚支撑比", "%", 1, "#0891B2", (r) =>
      r.strideTime && r.doubleFootSupportTime != null ? (r.doubleFootSupportTime / r.strideTime) * 100 : undefined,
    ),

    bilateralSeries("impactForce", "步态力学指标", "冲击力", "N", 0, (r) => r.impactForceLeft, (r) => r.impactForceRight),
    bilateralSeries("propulsiveForce", "步态力学指标", "推进力", "N", 1, (r) => r.propulsiveForceLeft, (r) => r.propulsiveForceRight),
    bilateralSeries("stepAngle", "步态力学指标", "步进角", "°", 1, (r) => r.stepAngleLeft, (r) => r.stepAngleRight),
    bilateralSeries("rotation", "步态力学指标", "内/外翻角度", "°", 1, (r) => r.rotationLeft, (r) => r.rotationRight),
    bilateralSeries("swing", "步态力学指标", "摆动幅度", "cm", 1, (r) => r.swingLeft, (r) => r.swingRight),
  ];

  return {
    totalCount: records.length,
    excellentCount,
    goodCount,
    fairCount,
    poorCount,
    latestScore: latest?.score,
    latestLevel: scoreTier(latest?.score).label,
    latestScoreChange,
    latestCreatedAt: latest?.createdAt,
    latestSegmentId: latest?.id,
    scorePoints,
    charts,
  };
}

import { useState } from "react";
import { Empty } from "antd";
import { num, scoreTier, type TrendMetricChart, type TrendScorePoint } from "./reportModel";

/** 综合评分主趋势图（纯 SVG：渐变面积 + 90/75/60 分级参考线 + 悬停提示 + 点击下钻报告） */
export function ScoreTrendChart({
  points,
  onSelectSegment,
}: {
  points: TrendScorePoint[];
  onSelectSegment?: (segmentId: string) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number>();

  if (!points.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该时间范围内没有综合评分数据" />;
  }

  const W = 720;
  const H = 220;
  const padL = 38;
  const padR = 64;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minVal = Math.min(50, ...points.map((p) => p.value));
  const yMin = Math.max(0, Math.floor((minVal - 5) / 10) * 10);
  const yMax = 100;
  const ySpan = yMax - yMin || 1;

  const xOf = (i: number) => (points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW);
  const yOf = (v: number) => padT + (1 - (v - yMin) / ySpan) * plotH;

  const coords = points.map((p, i) => ({ x: xOf(i), y: yOf(p.value), p }));
  const linePath = coords.map((c, i) => `${i ? "L" : "M"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath =
    coords.length > 1
      ? `${linePath} L${coords[coords.length - 1]!.x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0]!.x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : "";

  const thresholds = [
    { v: 90, label: "优质 90", color: "#17794A" },
    { v: 75, label: "良好 75", color: "#3B4FD8" },
    { v: 60, label: "一般 60", color: "#D97706" },
  ].filter((t) => t.v >= yMin && t.v <= yMax);

  // X 轴均匀抽样最多 6 个日期标签
  const labelStep = Math.max(1, Math.ceil(points.length / 6));
  const xLabels = coords.filter((_, i) => i === 0 || i === coords.length - 1 || i % labelStep === 0);
  const active = hoverIdx != null ? coords[hoverIdx] : undefined;

  return (
    <div className="gt-score-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="gt-score-svg" onMouseLeave={() => setHoverIdx(undefined)}>
        <defs>
          <linearGradient id="gt-score-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3B4FD8" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#3B4FD8" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Y 轴参考网格与分级线 */}
        {[yMin, yMax].map((v) => (
          <g key={v}>
            <line x1={padL} y1={yOf(v)} x2={W - padR} y2={yOf(v)} stroke="#ECEFF6" strokeWidth="1" />
            <text x={padL - 8} y={yOf(v) + 4} textAnchor="end" fontSize="11" fill="#8A8FA8">
              {v}
            </text>
          </g>
        ))}
        {thresholds.map((t) => (
          <g key={t.v}>
            <line x1={padL} y1={yOf(t.v)} x2={W - padR} y2={yOf(t.v)} stroke={t.color} strokeOpacity="0.35" strokeDasharray="4 4" strokeWidth="1" />
            <text x={padL - 8} y={yOf(t.v) + 4} textAnchor="end" fontSize="10.5" fill="#8A8FA8">
              {t.v}
            </text>
            <text x={W - padR + 6} y={yOf(t.v) + 4} fontSize="11" fill={t.color} fontWeight="500">
              {t.label}
            </text>
          </g>
        ))}

        {/* 面积与主折线 */}
        {areaPath && <path d={areaPath} fill="url(#gt-score-fill)" />}
        <path d={linePath} fill="none" stroke="#3B4FD8" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />

        {/* 悬停垂线 */}
        {active && <line x1={active.x} y1={padT} x2={active.x} y2={padT + plotH} stroke="#3B4FD8" strokeOpacity="0.35" strokeDasharray="3 3" />}

        {/* 数据点 */}
        {coords.map((c, i) => {
          const isHot = hoverIdx === i;
          return (
            <g
              key={c.p.date}
              style={{ cursor: c.p.segmentId && onSelectSegment ? "pointer" : "default" }}
              onMouseEnter={() => setHoverIdx(i)}
              onClick={() => c.p.segmentId && onSelectSegment?.(c.p.segmentId)}
            >
              <circle cx={c.x} cy={c.y} r={10} fill="transparent" />
              <circle
                cx={c.x}
                cy={c.y}
                r={isHot ? 5.2 : points.length > 24 ? 2.6 : 3.6}
                fill={isHot ? "#3B4FD8" : "#fff"}
                stroke="#3B4FD8"
                strokeWidth="2"
              />
            </g>
          );
        })}

        {/* X 轴日期 */}
        {xLabels.map((c, idx) => (
          <text key={`${c.p.date}-${idx}`} x={c.x} y={H - 8} textAnchor="middle" fontSize="10.5" fill="#8A8FA8">
            {c.p.date.slice(5)}
          </text>
        ))}
      </svg>

      {active && (
        <div className="gt-score-tip">
          <b>{active.p.date}</b>
          <span>
            综合评分 <b>{active.p.value} 分</b>（{scoreTier(active.p.value).label}）
          </span>
          {active.p.count > 1 && <span className="muted">当日 {active.p.count} 次测试</span>}
          {active.p.segmentId && onSelectSegment && <span className="gt-tip-hint">点击数据点查看当日报告</span>}
        </div>
      )}
    </div>
  );
}

/** 15 项指标分组迷你趋势图（支持单线 & 左右脚双线） */
export function MiniMetricChart({
  chart,
  onSelectSegment,
}: {
  chart: TrendMetricChart;
  onSelectSegment?: (segmentId: string) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number>();
  const pts = chart.points;

  const W = 320;
  const H = 96;
  const padL = 8;
  const padR = 8;
  const padT = 12;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const allVals = pts.flatMap((p) => (chart.bilateral ? [p.left, p.right] : [p.value])).filter((v): v is number => v != null && Number.isFinite(v));
  const rawMin = allVals.length ? Math.min(...allVals) : 0;
  const rawMax = allVals.length ? Math.max(...allVals) : 1;
  const margin = (rawMax - rawMin) * 0.15 || Math.abs(rawMax) * 0.1 || 1;
  const lo = rawMin - margin;
  const hi = rawMax + margin;
  const span = hi - lo || 1;

  const xOf = (i: number) => (pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW);
  const yOf = (v: number) => padT + (1 - (v - lo) / span) * plotH;

  function buildPath(pick: (p: TrendMetricChart["points"][number]) => number | undefined) {
    let d = "";
    let started = false;
    pts.forEach((p, i) => {
      const v = pick(p);
      if (v == null || !Number.isFinite(v)) {
        started = false;
        return;
      }
      d += `${started ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)} `;
      started = true;
    });
    return d.trim();
  }

  const hot = hoverIdx != null ? pts[hoverIdx] : undefined;

  return (
    <div className="gt-mini-card">
      <div className="gt-mini-head">
        <span className="gt-mini-title">{chart.title}</span>
        {chart.bilateral && (
          <span className="gt-mini-legend">
            <i style={{ background: "#3B4FD8" }} />左
            <i style={{ background: "#0F8A72", marginLeft: 6 }} />右
          </span>
        )}
      </div>
      <div className="gt-mini-val" style={{ color: chart.bilateral ? "#1B1D2E" : chart.color }}>
        <b>{chart.latestText}</b>
        {chart.latestSub && <span className="muted small">({chart.latestSub})</span>}
      </div>

      {!pts.length ? (
        <div className="gt-mini-empty muted small">暂无数据</div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="gt-mini-svg" onMouseLeave={() => setHoverIdx(undefined)}>
          <line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} stroke="#EEF0F5" strokeWidth="1" />
          {chart.bilateral ? (
            <>
              <path d={buildPath((p) => p.left)} fill="none" stroke="#3B4FD8" strokeWidth="1.8" strokeLinejoin="round" />
              <path d={buildPath((p) => p.right)} fill="none" stroke="#0F8A72" strokeWidth="1.8" strokeLinejoin="round" />
            </>
          ) : (
            <path d={buildPath((p) => p.value)} fill="none" stroke={chart.color} strokeWidth="2" strokeLinejoin="round" />
          )}

          {hoverIdx != null && (
            <line x1={xOf(hoverIdx)} y1={padT} x2={xOf(hoverIdx)} y2={padT + plotH} stroke="#94A3B8" strokeDasharray="2 2" />
          )}

          {pts.map((p, i) => {
            const cx = xOf(i);
            const isHot = hoverIdx === i;
            return (
              <g
                key={p.date}
                style={{ cursor: p.segmentId && onSelectSegment ? "pointer" : "default" }}
                onMouseEnter={() => setHoverIdx(i)}
                onClick={() => p.segmentId && onSelectSegment?.(p.segmentId)}
              >
                <rect x={cx - Math.max(6, plotW / Math.max(pts.length * 2, 1))} y={padT} width={Math.max(12, plotW / Math.max(pts.length, 1))} height={plotH} fill="transparent" />
                {chart.bilateral ? (
                  <>
                    {p.left != null && <circle cx={cx} cy={yOf(p.left)} r={isHot ? 3.8 : 2} fill="#3B4FD8" />}
                    {p.right != null && <circle cx={cx} cy={yOf(p.right)} r={isHot ? 3.8 : 2} fill="#0F8A72" />}
                  </>
                ) : (
                  p.value != null && <circle cx={cx} cy={yOf(p.value)} r={isHot ? 4 : 2.2} fill={chart.color} />
                )}
              </g>
            );
          })}

          <text x={padL} y={H - 4} fontSize="10" fill="#8A8FA8">
            {pts[0]!.date}
          </text>
          {pts.length > 1 && (
            <text x={W - padR} y={H - 4} textAnchor="end" fontSize="10" fill="#8A8FA8">
              {pts[pts.length - 1]!.date}
            </text>
          )}
        </svg>
      )}

      {hot && (
        <div className="gt-mini-hover small">
          <span>{hot.date}</span>
          <span>
            {chart.bilateral
              ? `左 ${num(hot.left, chart.digits)} / 右 ${num(hot.right, chart.digits)} ${chart.unit}`
              : `${num(hot.value, chart.digits)} ${chart.unit}`}
          </span>
        </div>
      )}
    </div>
  );
}

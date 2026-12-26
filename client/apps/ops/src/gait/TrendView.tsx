import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Collapse, DatePicker, Drawer, Empty, Segmented, Spin, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowLeftOutlined, DownloadOutlined, FileExcelOutlined, FileTextOutlined, ReloadOutlined, RobotOutlined } from "@ant-design/icons";
import dayjs, { type Dayjs } from "dayjs";
import {
  getScoreTrend,
  getTrendMember,
  getTrendRecords,
  getTrendSummary,
  streamGaitTrendAi,
  type GaitTrendMember,
  type GaitTrendPoint,
  type GaitTrendRecord,
  type GaitTrendSummary,
} from "../api/gait";
import { saveBlob, writeXlsx } from "../members/xlsx";
import { reportToPdf } from "./pdf";
import { buildTrendViewModel, num, parseAdvice, scoreTier, type AdviceBlock, type InlineText } from "./reportModel";
import { MiniMetricChart, ScoreTrendChart } from "./TrendCharts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const GENDER: Record<number, string> = { 1: "男", 2: "女" };

type Preset = "7d" | "1m" | "3m" | "6m" | "1y" | "custom";
const PRESETS: { value: Preset; label: string }[] = [
  { value: "7d", label: "最近1周" },
  { value: "1m", label: "最近1个月" },
  { value: "3m", label: "最近3个月" },
  { value: "6m", label: "最近6个月" },
  { value: "1y", label: "最近1年" },
  { value: "custom", label: "自定义" },
];

function presetRange(p: Exclude<Preset, "custom">): [Dayjs, Dayjs] {
  const end = dayjs();
  if (p === "7d") return [end.subtract(6, "day"), end];
  if (p === "1m") return [end.subtract(1, "month"), end];
  if (p === "3m") return [end.subtract(3, "month"), end];
  if (p === "6m") return [end.subtract(6, "month"), end];
  return [end.subtract(1, "year"), end];
}

const GROUPS = ["步态基础指标", "步态时间指标", "步态力学指标"] as const;

/** 步态趋势分析页（模块内全屏打开）：评分曲线 + 15 项指标迷你趋势 + 测试明细 + AI 趋势解读抽屉 + PDF/Excel 导出 */
export function TrendView({
  memberId,
  memberName,
  onBack,
  onOpenReport,
}: {
  memberId: string;
  memberName?: string;
  onBack: () => void;
  onOpenReport?: (segmentId: string, reportNo?: string) => void;
}) {
  const { message } = App.useApp();
  const [preset, setPreset] = useState<Preset>("3m");
  const [range, setRange] = useState<[Dayjs, Dayjs]>(() => presetRange("3m"));
  const [loading, setLoading] = useState(true);
  const [member, setMember] = useState<GaitTrendMember>();
  const [summary, setSummary] = useState<GaitTrendSummary>();
  const [scoreSeries, setScoreSeries] = useState<GaitTrendPoint[]>([]);
  const [records, setRecords] = useState<GaitTrendRecord[]>([]);
  const [savingPdf, setSavingPdf] = useState(false);

  // AI 解读抽屉
  const [aiOpen, setAiOpen] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiContent, setAiContent] = useState("");
  const [aiThinking, setAiThinking] = useState("");
  const [aiError, setAiError] = useState<string>();
  const aiAbort = useRef<AbortController | null>(null);
  const pdfRef = useRef<HTMLDivElement>(null);

  const startAt = range[0].format("YYYY-MM-DD");
  const endAt = range[1].format("YYYY-MM-DD");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [m, sum, sc, recs] = await Promise.all([
        getTrendMember(memberId, startAt, endAt).catch(() => undefined),
        getTrendSummary(memberId, startAt, endAt).catch(() => undefined),
        getScoreTrend(memberId, startAt, endAt).catch(() => [] as GaitTrendPoint[]),
        getTrendRecords(memberId, startAt, endAt, 1000),
      ]);
      setMember(m);
      setSummary(sum);
      setScoreSeries(sc);
      setRecords(recs);
    } catch (e) {
      message.error(`加载步态趋势失败：${errText(e)}`);
    } finally {
      setLoading(false);
    }
  }, [memberId, startAt, endAt, message]);

  useEffect(() => {
    load();
  }, [load]);

  // 切换时间窗时清空上一次 AI 解读
  useEffect(() => {
    aiAbort.current?.abort();
    setAiContent("");
    setAiThinking("");
    setAiError(undefined);
  }, [memberId, startAt, endAt]);

  useEffect(() => () => aiAbort.current?.abort(), []);

  const vm = useMemo(() => buildTrendViewModel(records, scoreSeries), [records, scoreSeries]);
  const displayName = member?.realName || memberName || "用户";
  const latestScore = summary?.latestScore ?? vm.latestScore;
  const latestDelta = summary?.latestScoreChange ?? vm.latestScoreChange;
  const latestTier = scoreTier(latestScore);

  const runAi = useCallback(
    async (bypassCache = false) => {
      aiAbort.current?.abort();
      const ac = new AbortController();
      aiAbort.current = ac;
      setAiLoading(true);
      setAiError(undefined);
      if (bypassCache) {
        setAiContent("");
        setAiThinking("");
      }
      try {
        await streamGaitTrendAi({
          memberId,
          startDate: startAt,
          endDate: endAt,
          bypassCache,
          signal: ac.signal,
          onUpdate: ({ content, thinking }) => {
            setAiContent(content);
            setAiThinking(thinking);
          },
        });
      } catch (e) {
        if (!ac.signal.aborted) setAiError(errText(e));
      } finally {
        if (aiAbort.current === ac) setAiLoading(false);
      }
    },
    [memberId, startAt, endAt],
  );

  function openAi() {
    setAiOpen(true);
    if (!aiContent && !aiLoading) runAi(false);
  }

  function exportExcel() {
    if (!records.length) return void message.warning("当前时间范围内没有可导出的记录");
    const rows = [
      [
        "测试时间",
        "采集编号",
        "设备",
        "综合评分",
        "评级",
        "步数",
        "步频(步/分)",
        "步速(m/s)",
        "步幅(cm)",
        "步高(cm)",
        "对称性(%)",
        "步幅时间(s)",
        "左/右支撑相(%)",
        "左/右摆动相(%)",
        "左/右冲击力(N)",
        "左/右推进力(N)",
        "左/右步进角(°)",
      ],
      ...records.map((r) => [
        r.createdAt ?? "",
        r.title ?? "",
        r.deviceName ?? r.sn ?? "",
        num(r.score, 1),
        scoreTier(r.score).label,
        num(r.stepCount, 0),
        num(r.strideFrequency, 0),
        r.stepSpeed != null ? num(r.stepSpeed / 3.6, 2) : "",
        num(r.strideLength, 1),
        num(r.stepHeight, 1),
        num(r.stepSymmetry, 1),
        num(r.strideTime, 2),
        `${num(r.supportPhaseLeft, 1)} / ${num(r.supportPhaseRight, 1)}`,
        `${num(r.swingPhaseLeft, 1)} / ${num(r.swingPhaseRight, 1)}`,
        `${num(r.impactForceLeft, 0)} / ${num(r.impactForceRight, 0)}`,
        `${num(r.propulsiveForceLeft, 1)} / ${num(r.propulsiveForceRight, 1)}`,
        `${num(r.stepAngleLeft, 1)} / ${num(r.stepAngleRight, 1)}`,
      ]),
    ];
    const blob = writeXlsx([{ name: "步态趋势明细", rows, header: true, textColumns: true }]);
    saveBlob(blob, `${displayName}-步态趋势明细-${startAt}_${endAt}.xlsx`.replace(/[\\/:*?"<>|]/g, "_"));
    message.success(`已导出 ${records.length} 条趋势明细`);
  }

  async function downloadPdf() {
    if (!pdfRef.current) return;
    setSavingPdf(true);
    try {
      const pdf = await reportToPdf(pdfRef.current, `${displayName} 步态趋势（${startAt} 至 ${endAt}）`);
      saveBlob(new Blob([pdf as BlobPart], { type: "application/pdf" }), `${displayName}-步态趋势-${startAt}_${endAt}.pdf`.replace(/[\\/:*?"<>|]/g, "_"));
      message.success("已开始下载趋势 PDF");
    } catch (e) {
      message.error(`导出 PDF 失败：${errText(e)}`);
    } finally {
      setSavingPdf(false);
    }
  }

  const detailCols: ColumnsType<GaitTrendRecord> = [
    {
      title: "测试时间",
      dataIndex: "createdAt",
      width: 165,
      fixed: "left",
      render: (v: string | undefined, r) =>
        onOpenReport ? (
          <a onClick={() => onOpenReport(r.id, r.title)}>{v || "-"}</a>
        ) : (
          v || "-"
        ),
    },
    {
      title: "综合评分",
      dataIndex: "score",
      width: 115,
      render: (v?: number) => {
        const t = scoreTier(v);
        return (
          <span>
            <b>{num(v, 1)}</b>
            {v != null && (
              <Tag color={t.color} style={{ marginLeft: 6 }}>
                {t.label}
              </Tag>
            )}
          </span>
        );
      },
    },
    { title: "步数", dataIndex: "stepCount", width: 70, render: (v?: number) => num(v, 0) },
    { title: "步频(步/分)", dataIndex: "strideFrequency", width: 96, render: (v?: number) => num(v, 0) },
    { title: "步速(m/s)", dataIndex: "stepSpeed", width: 92, render: (v?: number) => (v != null ? num(v / 3.6, 2) : "-") },
    { title: "步幅(cm)", dataIndex: "strideLength", width: 88, render: (v?: number) => num(v, 1) },
    { title: "步高(cm)", dataIndex: "stepHeight", width: 84, render: (v?: number) => num(v, 1) },
    { title: "对称性(%)", dataIndex: "stepSymmetry", width: 88, render: (v?: number) => num(v, 1) },
    { title: "步幅时间(s)", dataIndex: "strideTime", width: 94, render: (v?: number) => num(v, 2) },
    { title: "支撑相 左/右(%)", key: "sup", width: 125, render: (_, r) => `${num(r.supportPhaseLeft, 1)} / ${num(r.supportPhaseRight, 1)}` },
    { title: "摆动相 左/右(%)", key: "swg", width: 125, render: (_, r) => `${num(r.swingPhaseLeft, 1)} / ${num(r.swingPhaseRight, 1)}` },
    { title: "冲击力 左/右(N)", key: "imp", width: 130, render: (_, r) => `${num(r.impactForceLeft, 0)} / ${num(r.impactForceRight, 0)}` },
    { title: "推进力 左/右(N)", key: "pro", width: 130, render: (_, r) => `${num(r.propulsiveForceLeft, 1)} / ${num(r.propulsiveForceRight, 1)}` },
    ...(onOpenReport
      ? [
          {
            title: "操作",
            key: "op",
            width: 72,
            fixed: "right" as const,
            render: (_: unknown, r: GaitTrendRecord) => (
              <Button type="link" size="small" icon={<FileTextOutlined />} onClick={() => onOpenReport(r.id, r.title)}>
                报告
              </Button>
            ),
          },
        ]
      : []),
  ];

  const aiBlocks = useMemo(() => (aiContent ? parseAdvice([aiContent]) : []), [aiContent]);

  return (
    <div className="gait-report-page">
      <div className="gait-report-bar">
        <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回
        </Button>
        <b style={{ marginLeft: 4 }}>步态趋势分析</b>
        <span className="muted small">
          {[displayName, member?.gender ? GENDER[member.gender] : undefined, member?.age ? `${member.age} 岁` : undefined, member?.height ? `${member.height} cm` : undefined].filter(Boolean).join(" · ")}
        </span>
        <span style={{ flex: 1 }} />
        <Button icon={<RobotOutlined />} onClick={openAi}>
          AI 趋势解读
        </Button>
        <Button icon={<FileExcelOutlined />} disabled={!records.length} onClick={exportExcel}>
          导出 Excel
        </Button>
        <Button type="primary" icon={<DownloadOutlined />} disabled={loading || !records.length} loading={savingPdf} onClick={downloadPdf}>
          下载 PDF
        </Button>
      </div>

      <div className="gait-report-scroll">
        <div className="gt-container">
          <div className="gt-filter-bar ops-card">
            <Segmented
              size="small"
              value={preset}
              options={PRESETS}
              onChange={(v) => {
                const p = v as Preset;
                setPreset(p);
                if (p !== "custom") setRange(presetRange(p));
              }}
            />
            {preset === "custom" && (
              <DatePicker.RangePicker
                size="small"
                allowClear={false}
                value={range}
                onChange={(vals) => vals?.[0] && vals?.[1] && setRange([vals[0], vals[1]])}
              />
            )}
            <span className="muted small">统计区间：{startAt} 至 {endAt}（步速已统一换算为 m/s）</span>
            <span style={{ flex: 1 }} />
            <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={load}>
              刷新
            </Button>
          </div>

          {loading ? (
            <Spin style={{ display: "block", margin: "80px auto" }} />
          ) : !records.length ? (
            <div className="ops-card" style={{ padding: 48 }}>
              <Empty description="当前时间范围内没有步态测试记录，可尝试放宽时间区间" />
            </div>
          ) : (
            <>
              {/* 可截图导出为 PDF 的主体（固定 794px 内边距由样式控制，大屏自适应） */}
              <div ref={pdfRef} className="gt-pdf-body">
                <section className="gt-kpi-grid" data-pdf-block>
                  <div className="gt-kpi">
                    <span>测试总次数</span>
                    <b>{vm.totalCount}</b>
                    <small>区间内有效记录</small>
                  </div>
                  <div className="gt-kpi ok">
                    <span>优质次数</span>
                    <b>{vm.excellentCount}</b>
                    <small>评分 ≥ 90</small>
                  </div>
                  <div className="gt-kpi blue">
                    <span>良好次数</span>
                    <b>{vm.goodCount}</b>
                    <small>评分 75~89</small>
                  </div>
                  <div className="gt-kpi warn">
                    <span>一般次数</span>
                    <b>{vm.fairCount}</b>
                    <small>评分 60~74</small>
                  </div>
                  <div className="gt-kpi err">
                    <span>较差次数</span>
                    <b>{vm.poorCount}</b>
                    <small>评分 &lt; 60</small>
                  </div>
                  <div className="gt-kpi latest">
                    <span>最新评分</span>
                    <div className="gt-kpi-latest-row">
                      <b>{num(latestScore, 1)}</b>
                      {latestDelta != null && latestDelta !== 0 && (
                        <Tag color={latestDelta > 0 ? "green" : "red"}>
                          {latestDelta > 0 ? `↑ ${latestDelta}` : `↓ ${Math.abs(latestDelta)}`}
                        </Tag>
                      )}
                    </div>
                    <small>
                      {latestTier.label} · {(summary?.latestCreatedAt ?? vm.latestCreatedAt ?? "").slice(0, 16) || "-"}
                    </small>
                  </div>
                </section>

                <section className="ops-card gt-section" data-pdf-block>
                  <div className="gt-section-head">
                    <h2>综合评分趋势</h2>
                    <span className="muted small">每日聚合一个点 · 单份报告参考线为 ≥80 分，趋势分层采用 90 / 75 / 60 标准</span>
                  </div>
                  <ScoreTrendChart points={vm.scorePoints} onSelectSegment={(id) => onOpenReport?.(id)} />
                </section>

                {GROUPS.map((group) => (
                  <section key={group} className="ops-card gt-section" data-pdf-block>
                    <div className="gt-section-head">
                      <h2>{group}</h2>
                      <span className="muted small">鼠标悬停查看具体日期数值，点击数据点直达报告</span>
                    </div>
                    <div className="gt-mini-grid">
                      {vm.charts
                        .filter((c) => c.group === group)
                        .map((c) => (
                          <MiniMetricChart key={c.key} chart={c} onSelectSegment={(id) => onOpenReport?.(id)} />
                        ))}
                    </div>
                  </section>
                ))}
              </div>

              <section className="ops-card gt-section">
                <div className="gt-section-head">
                  <h2>测试明细</h2>
                  <span className="muted small">共 {records.length} 条记录</span>
                </div>
                <Table<GaitTrendRecord>
                  size="small"
                  rowKey="id"
                  dataSource={records}
                  columns={detailCols}
                  scroll={{ x: 1450 }}
                  pagination={{ defaultPageSize: 10, showSizeChanger: true, pageSizeOptions: [10, 20, 50], hideOnSinglePage: true }}
                />
              </section>
            </>
          )}
        </div>
      </div>

      <Drawer
        open={aiOpen}
        width={520}
        title={
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <RobotOutlined style={{ color: "#3B4FD8" }} />
            <span>AI 步态趋势解读</span>
          </div>
        }
        onClose={() => setAiOpen(false)}
        extra={
          <Button size="small" icon={<ReloadOutlined />} loading={aiLoading} onClick={() => runAi(true)}>
            重新生成
          </Button>
        }
      >
        <div className="muted small" style={{ marginBottom: 12 }}>
          分析对象：{displayName} · 区间 {startAt} 至 {endAt}
        </div>
        {aiThinking && (
          <Collapse
            size="small"
            style={{ marginBottom: 12 }}
            items={[
              {
                key: "thinking",
                label: aiLoading ? "AI 推理过程（思考中…）" : "查看 AI 推理过程",
                children: <div className="gt-ai-thinking">{aiThinking}</div>,
              },
            ]}
          />
        )}
        {aiError ? (
          <div className="err-text">AI 解读失败：{aiError}</div>
        ) : !aiContent && aiLoading ? (
          <div style={{ padding: "48px 0", textAlign: "center" }}>
            <Spin tip="正在分析历史步态趋势并生成结构化建议…" />
          </div>
        ) : !aiContent ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无解读结果" />
        ) : (
          <div className="gt-ai-body">
            {aiBlocks.map((b, i) => (
              <AiBlock key={i} b={b} />
            ))}
            {aiLoading && <div className="muted small" style={{ marginTop: 8 }}>正在输出…</div>}
          </div>
        )}
      </Drawer>
    </div>
  );
}

function AiInline({ t }: { t: InlineText }) {
  return <>{t.map((x, i) => (x.bold ? <strong key={i}>{x.text}</strong> : <span key={i}>{x.text}</span>))}</>;
}

function AiBlock({ b }: { b: AdviceBlock }) {
  if (b.kind === "heading") return <h4><AiInline t={b.text} /></h4>;
  if (b.kind === "para") return <p><AiInline t={b.text} /></p>;
  const items = b.items.map((t, i) => (
    <li key={i}>
      <AiInline t={t} />
    </li>
  ));
  return b.kind === "ol" ? <ol start={b.start}>{items}</ol> : <ul>{items}</ul>;
}

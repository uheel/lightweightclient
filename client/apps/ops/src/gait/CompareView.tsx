import { useEffect, useMemo, useState } from "react";
import { App, Button, Empty, Spin, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowLeftOutlined, DownloadOutlined, FileTextOutlined } from "@ant-design/icons";
import { getGaitReport, type GaitReport, type GaitSegment } from "../api/gait";
import { saveBlob, writeXlsx } from "../members/xlsx";
import { buildReportComparison, LEVEL_TEXT, num, type CompareRow } from "./reportModel";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 同用户双份步态报告横向对比（自动按时间早→晚排列） */
export function CompareView({
  segments,
  onBack,
  onOpenReport,
}: {
  segments: [GaitSegment, GaitSegment];
  onBack: () => void;
  onOpenReport: (s: GaitSegment) => void;
}) {
  const { message } = App.useApp();
  const [prevSeg, currSeg] = useMemo(() => {
    const [a, b] = segments;
    return (a.createdAt ?? "").localeCompare(b.createdAt ?? "") <= 0 ? [a, b] : [b, a];
  }, [segments]);

  const [reports, setReports] = useState<[GaitReport | null, GaitReport | null]>();

  useEffect(() => {
    let dead = false;
    setReports(undefined);
    Promise.all([getGaitReport(prevSeg.id), getGaitReport(currSeg.id)]).then(
      ([r1, r2]) => !dead && setReports([r1 ?? null, r2 ?? null]),
      (e) => {
        if (dead) return;
        setReports([null, null]);
        message.error(`加载对比报告失败：${errText(e)}`);
      },
    );
    return () => {
      dead = true;
    };
  }, [prevSeg.id, currSeg.id, message]);

  const model = useMemo(() => {
    if (!reports?.[0] || !reports?.[1]) return undefined;
    return buildReportComparison(reports[0], reports[1], { prevNo: prevSeg.title, currNo: currSeg.title });
  }, [reports, prevSeg.title, currSeg.title]);

  function exportExcel() {
    if (!model) return;
    const header = ["指标分组", "指标名称", "参考范围", `前次 (${prevSeg.createdAt ?? prevSeg.title ?? ""})`, `本次 (${currSeg.createdAt ?? currSeg.title ?? ""})`, "变化量", "变化评估"];
    const trendLabel = { improved: "改善", worsened: "偏离增大", same: "持平", neutral: "变化" } as const;
    const rows = [
      header,
      [
        "综合评估",
        "综合评分",
        "≥80 分",
        `${model.prev.score.value} 分`,
        `${model.curr.score.value} 分`,
        model.scoreDelta != null ? `${model.scoreDelta > 0 ? "+" : ""}${model.scoreDelta} 分` : "-",
        model.scoreDelta == null ? "-" : model.scoreDelta > 0 ? "改善" : model.scoreDelta < 0 ? "下降" : "持平",
      ],
      [
        "综合评估",
        "跌倒风险",
        "低风险",
        `${model.prev.risk.text}${model.prev.risk.score != null ? ` (${model.prev.risk.score}分)` : ""}`,
        `${model.curr.risk.text}${model.curr.risk.score != null ? ` (${model.curr.risk.score}分)` : ""}`,
        model.riskScoreDelta != null ? `${model.riskScoreDelta > 0 ? "+" : ""}${model.riskScoreDelta} 分` : "-",
        model.riskScoreDelta == null ? "-" : model.riskScoreDelta < 0 ? "风险降低" : model.riskScoreDelta > 0 ? "风险升高" : "持平",
      ],
      ...model.rows.map((r) => [r.group, r.title, r.reference, r.prevText, r.currText, r.deltaText, trendLabel[r.trend]]),
    ];
    const blob = writeXlsx([{ name: "步态报告对比", rows, header: true, widths: [16, 16, 18, 22, 22, 16, 12] }]);
    const name = `${model.curr.patient.name}-步态报告对比-${prevSeg.title || prevSeg.id.slice(0, 6)}_vs_${currSeg.title || currSeg.id.slice(0, 6)}.xlsx`.replace(/[\\/:*?"<>|]/g, "_");
    saveBlob(blob, name);
    message.success("已导出对比 Excel");
  }

  const columns: ColumnsType<CompareRow> = [
    { title: "分组", dataIndex: "group", width: 120, render: (v: string) => <span className="muted small">{v}</span> },
    { title: "指标", dataIndex: "title", width: 120, render: (v: string) => <b>{v}</b> },
    { title: "参考范围", dataIndex: "reference", width: 140, render: (v: string) => <span className="muted small">{v}</span> },
    {
      title: `前次（${(prevSeg.createdAt ?? "").slice(0, 16) || prevSeg.title || "-"}）`,
      dataIndex: "prevText",
      width: 170,
      render: (v: string, r) => (
        <span>
          {v}
          {r.prevLevel !== "normal" && (
            <Tag style={{ marginLeft: 6 }} color={r.prevLevel === "high" ? "red" : "orange"}>
              {LEVEL_TEXT[r.prevLevel]}
            </Tag>
          )}
        </span>
      ),
    },
    {
      title: `本次（${(currSeg.createdAt ?? "").slice(0, 16) || currSeg.title || "-"}）`,
      dataIndex: "currText",
      width: 170,
      render: (v: string, r) => (
        <span>
          <b>{v}</b>
          {r.currLevel !== "normal" && (
            <Tag style={{ marginLeft: 6 }} color={r.currLevel === "high" ? "red" : "orange"}>
              {LEVEL_TEXT[r.currLevel]}
            </Tag>
          )}
        </span>
      ),
    },
    {
      title: "变化",
      dataIndex: "deltaText",
      width: 160,
      render: (v: string, r) => (
        <span>
          <span className={`gait-delta ${r.trend}`}>{v}</span>
          {r.trend === "improved" && (
            <Tag color="green" style={{ marginLeft: 6 }}>
              改善
            </Tag>
          )}
          {r.trend === "worsened" && (
            <Tag color="red" style={{ marginLeft: 6 }}>
              偏离增大
            </Tag>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="gait-report-page">
      <div className="gait-report-bar">
        <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回
        </Button>
        <b style={{ marginLeft: 4 }}>步态报告横向对比</b>
        {model && <span className="muted small">{model.curr.patient.name} · {model.curr.patient.gender} · {model.curr.patient.age}</span>}
        <span style={{ flex: 1 }} />
        <Button icon={<FileTextOutlined />} onClick={() => onOpenReport(prevSeg)}>
          查看前次报告
        </Button>
        <Button icon={<FileTextOutlined />} onClick={() => onOpenReport(currSeg)}>
          查看本次报告
        </Button>
        <Button type="primary" icon={<DownloadOutlined />} disabled={!model} onClick={exportExcel}>
          导出 Excel
        </Button>
      </div>
      <div className="gait-report-scroll">
        {!reports ? (
          <Spin style={{ display: "block", margin: "80px auto" }} />
        ) : !model ? (
          <Empty style={{ marginTop: 120 }} description="所选记录缺少报告数据，无法对比" />
        ) : (
          <div className="gait-compare-wrap">
            <div className="gait-compare-cards">
              <div className="gait-kpi-card">
                <span className="muted small">综合评分变化</span>
                <div className="gait-compare-val">
                  <span>{model.prev.score.value}</span>
                  <span className="muted">→</span>
                  <b>{model.curr.score.value} 分</b>
                  {model.scoreDelta != null && (
                    <Tag color={model.scoreDelta > 0 ? "green" : model.scoreDelta < 0 ? "red" : "default"}>
                      {model.scoreDelta > 0 ? `+${model.scoreDelta}` : model.scoreDelta === 0 ? "持平" : model.scoreDelta}
                    </Tag>
                  )}
                </div>
                <span className="muted small">参考 ≥80 分</span>
              </div>
              <div className="gait-kpi-card">
                <span className="muted small">跌倒风险变化</span>
                <div className="gait-compare-val">
                  <span>{model.prev.risk.text}</span>
                  <span className="muted">→</span>
                  <b>{model.curr.risk.text}</b>
                  {model.riskScoreDelta != null && (
                    <Tag color={model.riskScoreDelta < 0 ? "green" : model.riskScoreDelta > 0 ? "red" : "default"}>
                      风险分 {model.riskScoreDelta > 0 ? `+${num(model.riskScoreDelta, 1)}` : num(model.riskScoreDelta, 1)}
                    </Tag>
                  )}
                </div>
                <span className="muted small">
                  {model.prev.risk.score != null ? `${model.prev.risk.score}分` : "-"} → {model.curr.risk.score != null ? `${model.curr.risk.score}分` : "-"}
                </span>
              </div>
              <div className="gait-kpi-card">
                <span className="muted small">指标偏离变化汇总</span>
                <div className="gait-compare-val">
                  <Tag color="green">改善 {model.improvedCount} 项</Tag>
                  <Tag color="red">偏离增大 {model.worsenedCount} 项</Tag>
                </div>
                <span className="muted small">以更靠近参考范围判定改善（双脚指标取均值对比）</span>
              </div>
            </div>
            <div className="ops-card">
              <Table<CompareRow>
                size="small"
                rowKey={(r) => `${r.group}-${r.title}`}
                dataSource={model.rows}
                columns={columns}
                pagination={false}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

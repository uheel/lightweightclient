import { useEffect, useMemo, useState } from "react";
import { Alert, Empty, Modal, Spin, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { getFallRiskBreakdown, type FallRiskBreakdown, type FallRiskBreakdownItem } from "../api/gait";
import { num } from "./reportModel";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const RISK_COLOR: Record<number, string> = { 1: "green", 2: "orange", 3: "red" };
const SOURCE_LABEL: Record<string, { text: string; color: string }> = {
  medical_history: { text: "既往病史", color: "purple" },
  assessment_scale: { text: "评估量表", color: "blue" },
  gait_metric: { text: "步态指标", color: "cyan" },
};

/** 跌倒风险 13 因子计算明细弹窗（点击报告顶部“跌倒风险”打开） */
export function FallRiskModal({ segmentId, open, onClose }: { segmentId: string; open: boolean; onClose: () => void }) {
  const [data, setData] = useState<FallRiskBreakdown | null>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    let dead = false;
    setData(undefined);
    setError(undefined);
    getFallRiskBreakdown(segmentId).then(
      (d) => !dead && setData(d ?? null),
      (e) => !dead && setError(errText(e)),
    );
    return () => {
      dead = true;
    };
  }, [open, segmentId]);

  const items = useMemo(() => {
    const raw = data?.items ?? [];
    return [...raw].sort((a, b) => (b.factorScore ?? 0) - (a.factorScore ?? 0) || (b.maxScore ?? 0) - (a.maxScore ?? 0));
  }, [data]);

  const totalMax = useMemo(() => items.reduce((s, x) => s + (x.maxScore ?? 0), 0), [items]);
  const topContributors = useMemo(() => items.filter((x) => (x.factorScore ?? 0) > 0).slice(0, 3), [items]);

  const columns: ColumnsType<FallRiskBreakdownItem> = [
    {
      title: "风险因子",
      dataIndex: "factorName",
      width: 140,
      render: (name: string, r) => {
        const src = r.sourceType ? SOURCE_LABEL[r.sourceType] : undefined;
        return (
          <div className="gait-factor-name">
            <b>{name}</b>
            {src && <Tag color={src.color}>{src.text}</Tag>}
          </div>
        );
      },
    },
    {
      title: "实测值",
      dataIndex: "value",
      width: 110,
      render: (v: string | undefined, r) =>
        r.isMissing ? (
          <Tag>缺失</Tag>
        ) : (
          <span>
            {v ?? "-"}
            {r.unit && v && !v.includes(r.unit) ? ` ${r.unit}` : ""}
          </span>
        ),
    },
    { title: "参考范围", dataIndex: "referenceRange", width: 130, render: (v?: string) => <span className="muted small">{v || "-"}</span> },
    {
      title: "命中规则",
      dataIndex: "matchedRuleText",
      ellipsis: true,
      render: (v?: string) => <span className="small">{v || "-"}</span>,
    },
    {
      title: "得分 / 权重",
      key: "score",
      width: 170,
      render: (_, r) => {
        const pct = r.maxScore > 0 ? Math.min(100, Math.round(((r.factorScore ?? 0) / r.maxScore) * 100)) : 0;
        const barColor = pct >= 70 ? "#D93025" : pct >= 30 ? "#D97706" : pct > 0 ? "#3B4FD8" : "#D6DAE6";
        return (
          <div className="gait-factor-score">
            <div className="gait-factor-score-top">
              <b style={{ color: pct >= 70 ? "#B4232A" : pct > 0 ? "#1B1D2E" : "#8A8FA8" }}>{num(r.factorScore, 1)}</b>
              <span className="muted small"> / {num(r.maxScore, 0)} 分</span>
            </div>
            <div className="gait-factor-bar">
              <i style={{ width: `${pct}%`, background: barColor }} />
            </div>
          </div>
        );
      },
    },
  ];

  return (
    <Modal open={open} width={860} title="跌倒风险计算明细" footer={null} onCancel={onClose} destroyOnHidden>
      {error ? (
        <Alert type="error" showIcon message="加载风险计算明细失败" description={error} />
      ) : data === undefined ? (
        <Spin style={{ display: "block", margin: "48px auto" }} />
      ) : !data || !items.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这条记录还没有跌倒风险明细" />
      ) : (
        <div className="gait-breakdown">
          <div className="gait-breakdown-head">
            <div className="gait-breakdown-score">
              <b>{num(data.totalScore, 1)}</b>
              <span>/ {totalMax || 100} 分</span>
              <Tag color={data.riskType ? RISK_COLOR[data.riskType] : undefined}>{data.riskLevelName || "未评估"}</Tag>
            </div>
            <div className="gait-breakdown-meta">
              {data.modelName && <span>模型：{data.modelName}</span>}
              {data.modelCode && <span className="muted">({data.modelCode})</span>}
              <span>共 {items.length} 项因子</span>
            </div>
            {topContributors.length > 0 && (
              <div className="gait-breakdown-top">
                <span className="muted small">主要风险贡献：</span>
                {topContributors.map((x) => (
                  <Tag key={x.factorKey} color="volcano">
                    {x.factorName} +{num(x.factorScore, 1)}分
                  </Tag>
                ))}
              </div>
            )}
          </div>
          {!!data.missingFactors?.length && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 10 }}
              message={`有 ${data.missingFactors.length} 项因子缺失数据：${data.missingFactors.join("、")}`}
            />
          )}
          <Table<FallRiskBreakdownItem>
            size="small"
            rowKey={(r) => r.factorKey || r.factorName}
            dataSource={items}
            columns={columns}
            pagination={false}
            scroll={{ y: 420 }}
          />
        </div>
      )}
    </Modal>
  );
}

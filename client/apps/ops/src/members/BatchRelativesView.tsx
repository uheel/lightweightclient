import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Input, Progress, Segmented, Select, Space, Steps, Table, Tag } from "antd";
import type { TableColumnsType } from "antd";
import {
  ArrowLeftOutlined,
  DownloadOutlined,
  RedoOutlined,
  SearchOutlined,
  StopOutlined,
  UserAddOutlined,
  UserDeleteOutlined,
} from "@ant-design/icons";
import { platformWall, session } from "@radar/core";
import type { Bed, MemberHit, MemberRow } from "../api/member";
import type { MemberDicts } from "./dialogs";
import { memberState, STATE_TEXT, type MemberState } from "./MemberDetail";
import {
  executeBatchRelatives,
  normalizePhone,
  scanBatchRelatives,
  validatePhone,
  type BatchRelExecResult,
  type BatchRelMode,
  type BatchRelPlanRow,
} from "./batchRelatives";
import { saveBlob, writeXlsx } from "./xlsx";

const byName = (a: string, b: string) => a.localeCompare(b, "zh-CN", { numeric: true });
const GENDER: Record<number, string> = { 1: "男", 2: "女" };

type StateFilter = "all" | MemberState;
type PreviewFilter = "all" | "action" | "skip" | "error";

const STATE_FILTERS: { value: StateFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "in", label: "已入住" },
  { value: "registered", label: "未入住" },
  { value: "out", label: "已退住" },
];

export default function BatchRelativesView({
  members,
  beds,
  dicts,
  onBack,
}: {
  members: MemberRow[];
  beds: Bed[];
  dicts: MemberDicts;
  onBack: (changed: boolean) => void;
}) {
  const { message, modal } = App.useApp();
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [mode, setMode] = useState<BatchRelMode>("add");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [realName, setRealName] = useState("");
  const [relationshipType, setRelationshipType] = useState<number>();

  // Step 0：目标长者筛选与勾选
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [buildingFilter, setBuildingFilter] = useState<string>();
  const [q, setQ] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>(() => members.map((m) => m.id));

  // Step 1：扫描预览
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });
  const [scanAborted, setScanAborted] = useState(false);
  const [planRows, setPlanRows] = useState<BatchRelPlanRow[]>([]);
  const [selfHit, setSelfHit] = useState<MemberHit>();
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>("all");

  // Step 2：批量执行与复核
  const [running, setRunning] = useState(false);
  const [execPhase, setExecPhase] = useState<"execute" | "verify">("execute");
  const [execProgress, setExecProgress] = useState({ done: 0, total: 0 });
  const [execAborted, setExecAborted] = useState(false);
  const [results, setResults] = useState<Record<string, BatchRelExecResult>>({});
  const [hasChanged, setHasChanged] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const bedOfMember = useMemo(() => new Map(beds.filter((b) => b.memberId).map((b) => [b.memberId!, b])), [beds]);
  const stateOfMember = useMemo(() => new Map(members.map((m) => [m.id, memberState(m, bedOfMember.get(m.id))])), [members, bedOfMember]);

  const buildings = useMemo(() => {
    const set = new Set<string>();
    for (const b of beds) if (b.building) set.add(b.building);
    return [...set].sort(byName);
  }, [beds]);

  const stateCounts = useMemo(() => {
    const c: Record<StateFilter, number> = { all: members.length, in: 0, registered: 0, out: 0, lost: 0 };
    for (const s of stateOfMember.values()) c[s]++;
    return c;
  }, [members.length, stateOfMember]);

  const sortedMembers = useMemo(() => [...members].sort((a, b) => byName(a.realName, b.realName)), [members]);

  const filteredMembers = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return sortedMembers.filter((m) => {
      const s = stateOfMember.get(m.id)!;
      if (stateFilter !== "all" && s !== stateFilter) return false;
      const b = bedOfMember.get(m.id);
      if (buildingFilter && b?.building !== buildingFilter) return false;
      if (kw) {
        const hit = [m.realName, m.phoneNumber, b?.building, b?.floor, b?.roomName, b?.bedName].some((v) => v?.toLowerCase().includes(kw));
        if (!hit) return false;
      }
      return true;
    });
  }, [sortedMembers, stateFilter, buildingFilter, q, stateOfMember, bedOfMember]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedMembers = useMemo(() => sortedMembers.filter((m) => selectedSet.has(m.id)), [sortedMembers, selectedSet]);

  const relationLabel = (v?: number) => {
    if (v === undefined) return "—";
    return dicts.relations.find((c) => Number(c.value) === Number(v))?.label ?? `关系 ${v}`;
  };

  const phoneErr = validatePhone(phoneNumber);
  const canStartScan =
    !phoneErr &&
    selectedMembers.length > 0 &&
    (mode === "remove" || (Boolean(realName.trim()) && relationshipType !== undefined));

  function stopCurrentTask() {
    abortRef.current?.abort();
  }

  async function startScan() {
    if (phoneErr) {
      message.warning(phoneErr);
      return;
    }
    if (mode === "add" && (!realName.trim() || relationshipType === undefined)) {
      message.warning("请填写亲友姓名并选择与长者的关系");
      return;
    }
    if (!selectedMembers.length) {
      message.warning("请至少选择一位目标长者");
      return;
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setStep(1);
    setScanning(true);
    setScanAborted(false);
    setScanProgress({ done: 0, total: selectedMembers.length });
    setPlanRows([]);
    setSelfHit(undefined);
    setResults({});
    setPreviewFilter("all");

    const res = await scanBatchRelatives({
      members: selectedMembers,
      bedOf: (id) => bedOfMember.get(id),
      stateOf: (id) => stateOfMember.get(id) ?? "registered",
      target: {
        mode,
        phoneNumber: normalizePhone(phoneNumber),
        realName: realName.trim(),
        relationshipType,
      },
      signal: ac.signal,
      onProgress: (done, total) => setScanProgress({ done, total }),
    });

    setPlanRows(res.rows);
    setSelfHit(res.selfHit);
    setScanAborted(res.aborted);
    setScanning(false);
  }

  const actionableRows = useMemo(() => planRows.filter((r) => r.action === "add" || r.action === "remove"), [planRows]);
  const skippedRows = useMemo(() => planRows.filter((r) => r.action === "skip"), [planRows]);
  const errorRows = useMemo(() => planRows.filter((r) => r.action === "error"), [planRows]);
  const matchedRelationCount = useMemo(() => actionableRows.reduce((n, r) => n + Math.max(1, r.matched.length), 0), [actionableRows]);

  const shownPlanRows = useMemo(() => {
    if (previewFilter === "action") return actionableRows;
    if (previewFilter === "skip") return skippedRows;
    if (previewFilter === "error") return errorRows;
    return planRows;
  }, [planRows, actionableRows, skippedRows, errorRows, previewFilter]);

  function confirmExecute() {
    if (!actionableRows.length) return;
    const normPhone = normalizePhone(phoneNumber);
    const isRemove = mode === "remove";
    modal.confirm({
      title: isRemove ? `批量解除 ${actionableRows.length} 位长者的亲友关系？` : `为 ${actionableRows.length} 位长者批量添加亲友？`,
      content: (
        <div>
          {isRemove ? (
            <>
              <div>
                目标亲友：{realName.trim() ? `${realName.trim()}（${normPhone}）` : normPhone}，共涉及 <b>{matchedRelationCount}</b> 条亲友关系。
              </div>
              <div className="muted small" style={{ marginTop: 6 }}>
                仅解除所选长者与该亲友的关系，亲友自身档案保留在长者列表中，不影响其他亲友。
              </div>
            </>
          ) : (
            <>
              <div>
                新增亲友：<b>{realName.trim()}</b>（{normPhone}，关系：{relationLabel(relationshipType)}）
              </div>
              <div className="muted small" style={{ marginTop: 6 }}>
                将为 {actionableRows.length} 位长者建立亲友关系，执行完成后自动复核。
              </div>
            </>
          )}
        </div>
      ),
      okText: isRemove ? "确认解除" : "确认添加",
      okButtonProps: { danger: isRemove },
      onOk: () => runExecute(actionableRows),
    });
  }

  async function runExecute(rowsToRun: BatchRelPlanRow[]) {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setStep(2);
    setRunning(true);
    setExecAborted(false);
    setExecPhase("execute");
    setExecProgress({ done: 0, total: rowsToRun.length });
    setPreviewFilter("action");
    setResults((prev) => {
      const next = { ...prev };
      for (const r of rowsToRun) next[r.member.id] = { status: "waiting", text: "排队中" };
      return next;
    });

    const summary = await executeBatchRelatives({
      rows: rowsToRun,
      target: {
        mode,
        phoneNumber: normalizePhone(phoneNumber),
        realName: realName.trim(),
        relationshipType,
      },
      signal: ac.signal,
      onRowResult: (memberId, result) => {
        setResults((prev) => ({ ...prev, [memberId]: result }));
      },
      onPhase: (phase, done, total) => {
        setExecPhase(phase);
        setExecProgress({ done, total });
      },
    });

    if (summary.succeeded > 0) setHasChanged(true);
    setExecAborted(summary.aborted);
    setRunning(false);
  }

  const execCounts = useMemo(() => {
    const vals = Object.values(results);
    return {
      total: vals.length,
      ok: vals.filter((x) => x.status === "ok").length,
      fail: vals.filter((x) => x.status === "fail").length,
      aborted: vals.filter((x) => x.status === "aborted").length,
    };
  }, [results]);

  const failedRows = useMemo(() => actionableRows.filter((r) => results[r.member.id]?.status === "fail" || results[r.member.id]?.status === "aborted"), [actionableRows, results]);

  function exportReport() {
    const normPhone = normalizePhone(phoneNumber);
    const targetDesc =
      mode === "add"
        ? `添加 ${realName.trim()} (${normPhone}, ${relationLabel(relationshipType)})`
        : `解除 ${realName.trim() ? `${realName.trim()} ` : ""}(${normPhone})`;
    const head = ["长者姓名", "长者手机号", "状态", "床位位置", "当前亲友数", "匹配亲友", "计划操作", "执行结果"];
    const body = planRows.map((r) => {
      const res = results[r.member.id];
      const loc = r.bed ? `${r.bed.building} / ${r.bed.floor} / ${r.bed.roomName} / ${r.bed.bedName}` : "—";
      const matched = r.matched.map((x) => `${x.realName}(${x.phoneNumber ?? ""})`).join("、") || "—";
      const execText = res ? res.text : r.action === "skip" ? "跳过" : r.action === "error" ? r.reason : "未执行";
      return [r.member.realName, r.member.phoneNumber ?? "", STATE_TEXT[r.state], loc, String(r.relatives.length), matched, r.reason, execText];
    });
    const org = session.get()?.orgName ?? "";
    const actionName = mode === "add" ? "批量添加亲友" : "批量删除亲友";
    saveBlob(
      writeXlsx([
        {
          name: "处理结果",
          header: true,
          textColumns: true,
          rows: [head, ...body],
          widths: [16, 14, 10, 26, 12, 24, 24, 30],
        },
        {
          name: "任务信息",
          header: true,
          widths: [14, 48],
          rows: [
            ["项目", "内容"],
            ["机构", org],
            ["操作", targetDesc],
            ["扫描长者数", String(planRows.length)],
            ["成功", String(execCounts.ok)],
            ["失败", String(execCounts.fail)],
            ["时间", platformWall().format("YYYY-MM-DD HH:mm:ss")],
          ],
        },
      ]),
      `${actionName}-${org}-${platformWall().format("YYYYMMDD-HHmm")}.xlsx`,
    );
  }

  function resetToConfig() {
    setStep(0);
    setPlanRows([]);
    setResults({});
    setSelfHit(undefined);
    setScanAborted(false);
    setExecAborted(false);
  }

  const pickCols: TableColumnsType<MemberRow> = [
    {
      title: "长者",
      width: 200,
      render: (_, m) => (
        <span className="mem-cell">
          <b>{m.realName}</b>
          <small>{[m.gender ? GENDER[m.gender] : undefined, m.age ? `${m.age} 岁` : undefined, m.phoneNumber].filter(Boolean).join(" · ") || "—"}</small>
        </span>
      ),
    },
    {
      title: "状态",
      width: 96,
      render: (_, m) => {
        const s = stateOfMember.get(m.id)!;
        return <Tag color={s === "in" ? "green" : s === "lost" ? "warning" : "default"}>{STATE_TEXT[s]}</Tag>;
      },
    },
    {
      title: "床位位置",
      render: (_, m) => {
        const b = bedOfMember.get(m.id);
        return b ? `${b.building} › ${b.floor} › ${b.roomName} › ${b.bedName}` : <span className="muted">—</span>;
      },
    },
  ];

  const planCols: TableColumnsType<BatchRelPlanRow> = [
    {
      title: "长者",
      width: 200,
      fixed: "left",
      render: (_, r) => (
        <span className="mem-cell">
          <b>{r.member.realName}</b>
          <small>{r.member.phoneNumber || "—"}</small>
        </span>
      ),
    },
    {
      title: "状态 / 床位",
      width: 220,
      render: (_, r) => (
        <span className="mem-cell">
          <span>{r.bed ? `${r.bed.roomName} › ${r.bed.bedName}` : STATE_TEXT[r.state]}</span>
          {r.bed && <small>{`${r.bed.building} › ${r.bed.floor}`}</small>}
        </span>
      ),
    },
    {
      title: "现有亲友数",
      width: 100,
      render: (_, r) => (r.action === "error" ? <span className="muted">—</span> : <span>{r.relatives.length}</span>),
    },
    {
      title: "匹配到的亲友",
      width: 220,
      render: (_, r) =>
        r.matched.length ? (
          <div className="mem-msgs">
            {r.matched.map((x) => (
              <span key={x.memberId}>
                {x.realName} <span className="mono muted">{x.phoneNumber}</span>
              </span>
            ))}
          </div>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      title: step === 2 ? "执行结果" : "预计操作",
      width: 240,
      render: (_, r) => {
        const res = results[r.member.id];
        if (step === 2 && res) {
          const color = {
            waiting: "default",
            running: "processing",
            verifying: "processing",
            ok: "success",
            fail: "error",
            aborted: "warning",
          }[res.status];
          const label = {
            waiting: "排队",
            running: "处理中",
            verifying: "复核中",
            ok: "成功",
            fail: "失败",
            aborted: "已停止",
          }[res.status];
          return (
            <span className="mem-result">
              <Tag color={color}>{label}</Tag>
              {res.status !== "waiting" && res.status !== "running" && res.status !== "verifying" && <small>{res.text}</small>}
            </span>
          );
        }
        if (r.action === "add") return <Tag color="blue">将添加</Tag>;
        if (r.action === "remove")
          return (
            <span className="mem-result">
              <Tag color="red">将解除 {r.matched.length} 条</Tag>
            </span>
          );
        if (r.action === "error")
          return (
            <span className="mem-result">
              <Tag color="error">异常</Tag>
              <small className="err-text">{r.reason}</small>
            </span>
          );
        return (
          <span className="mem-result">
            <Tag>跳过</Tag>
            <small>{r.reason}</small>
          </span>
        );
      },
    },
  ];

  return (
    <div className="page scene-page">
      <div className="page-head">
        <Button icon={<ArrowLeftOutlined />} disabled={scanning || running} onClick={() => onBack(hasChanged)}>
          长者列表
        </Button>
        <h1>批量管理亲友</h1>
        <Steps size="small" current={step} style={{ maxWidth: 520 }} items={[{ title: "选择范围与亲友" }, { title: "扫描预览" }, { title: "执行与复核" }]} />
      </div>

      {step === 0 && (
        <div className="mem-batch-wrap">
          <div className="ops-card">
            <div className="toolbar" style={{ marginBottom: 14 }}>
              <Segmented<BatchRelMode>
                value={mode}
                onChange={setMode}
                options={[
                  { value: "add", label: "批量添加亲友", icon: <UserAddOutlined /> },
                  { value: "remove", label: "批量删除亲友", icon: <UserDeleteOutlined /> },
                ]}
              />
              <span className="muted small">当前机构：{session.get()?.orgName || "—"}</span>
            </div>

            <div className="mem-batch-form">
              {mode === "add" ? (
                <>
                  <div>
                    <label className="mem-batch-label">亲友姓名 *</label>
                    <Input placeholder="例如：廖薇" maxLength={32} value={realName} onChange={(e) => setRealName(e.target.value)} />
                  </div>
                  <div>
                    <label className="mem-batch-label">亲友手机号 *</label>
                    <Input placeholder="完整手机号，例如：18296221564" maxLength={20} value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} />
                  </div>
                  <div>
                    <label className="mem-batch-label">与长者关系 *</label>
                    <Select
                      style={{ width: "100%" }}
                      placeholder="选择关系"
                      showSearch
                      optionFilterProp="label"
                      value={relationshipType}
                      onChange={setRelationshipType}
                      options={dicts.relations.map((c) => ({ value: Number(c.value), label: c.label }))}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="mem-batch-label">亲友手机号 *</label>
                    <Input placeholder="完整手机号，例如：13755295704" maxLength={20} value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} />
                  </div>
                  <div>
                    <label className="mem-batch-label">亲友姓名（选填）</label>
                    <Input placeholder="留空按手机号匹配；填写则同时校验姓名" maxLength={32} value={realName} onChange={(e) => setRealName(e.target.value)} />
                  </div>
                </>
              )}
            </div>

            <Alert
              type="info"
              showIcon
              style={{ marginTop: 12 }}
              message={
                mode === "add"
                  ? "平台按手机号识别亲友：扫描阶段会自动跳过已绑定该亲友的长者及该手机号本人，确认预览后才写入。"
                  : "仅解除长者与该亲友的绑定关系，亲友自身档案保留在长者列表中；扫描阶段按完整手机号精确核对，执行后自动复核。"
              }
            />
          </div>

          <div className="ops-card">
            <div className="toolbar" style={{ flexWrap: "wrap", gap: 8 }}>
              <Input
                allowClear
                style={{ width: 220 }}
                prefix={<SearchOutlined style={{ color: "var(--rc-text-muted)" }} />}
                placeholder="搜姓名 / 手机号 / 房间 / 床位"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <Segmented<StateFilter>
                size="small"
                value={stateFilter}
                onChange={setStateFilter}
                options={STATE_FILTERS.map((f) => ({ value: f.value, label: `${f.label} ${stateCounts[f.value]}` }))}
              />
              {buildings.length > 0 && (
                <Select
                  allowClear
                  size="small"
                  style={{ width: 150 }}
                  placeholder="按楼栋筛选"
                  value={buildingFilter}
                  onChange={setBuildingFilter}
                  options={buildings.map((b) => ({ value: b, label: b }))}
                />
              )}
              <span className="grow" />
              <Button
                size="small"
                onClick={() => {
                  const next = new Set(selectedIds);
                  for (const m of filteredMembers) next.add(m.id);
                  setSelectedIds([...next]);
                }}
              >
                全选当前筛选 ({filteredMembers.length})
              </Button>
              <Button
                size="small"
                onClick={() => {
                  const drop = new Set(filteredMembers.map((m) => m.id));
                  setSelectedIds(selectedIds.filter((id) => !drop.has(id)));
                }}
              >
                取消当前筛选
              </Button>
              <Button size="small" onClick={() => setSelectedIds([])} disabled={!selectedIds.length}>
                清空已选
              </Button>
              <Button type="primary" disabled={!canStartScan} onClick={startScan}>
                扫描并预览（已选 {selectedMembers.length} 位）
              </Button>
            </div>

            <Table<MemberRow>
              rowKey="id"
              size="small"
              columns={pickCols}
              dataSource={filteredMembers}
              pagination={false}
              rowSelection={{
                selectedRowKeys: selectedIds,
                preserveSelectedRowKeys: true,
                onChange: (keys) => setSelectedIds(keys.map(String)),
              }}
              scroll={{ y: "calc(100vh - 440px)" }}
            />
          </div>
        </div>
      )}

      {step > 0 && (
        <div className="ops-card">
          <div className="toolbar" style={{ flexWrap: "wrap", gap: 8 }}>
            <Button icon={<ArrowLeftOutlined />} disabled={scanning || running} onClick={resetToConfig}>
              返回配置
            </Button>
            {scanning ? (
              <span className="mem-progress">
                正在扫描亲友关系 {scanProgress.done} / {scanProgress.total}
                <Progress percent={Math.round((scanProgress.done / Math.max(1, scanProgress.total)) * 100)} size="small" showInfo={false} />
              </span>
            ) : step === 1 ? (
              <Space size={14} className="small">
                <span>
                  共扫描 <b>{planRows.length}</b> 位
                </span>
                <span>
                  {mode === "add" ? "待添加" : "待解除"} <b>{actionableRows.length}</b> 位
                  {mode === "remove" && matchedRelationCount !== actionableRows.length ? `（${matchedRelationCount} 条关系）` : ""}
                </span>
                <span className="muted">跳过 {skippedRows.length} 位</span>
                {errorRows.length > 0 && <span className="err-text">异常 {errorRows.length} 位</span>}
                {scanAborted && <Tag color="warning">扫描已中断</Tag>}
              </Space>
            ) : running ? (
              <span className="mem-progress">
                {execPhase === "execute" ? "执行中" : "自动复核中"} {execProgress.done} / {execProgress.total}
                <Progress percent={Math.round((execProgress.done / Math.max(1, execProgress.total)) * 100)} size="small" showInfo={false} />
              </span>
            ) : (
              <Space size={14} className="small">
                <span>
                  完成：成功 <b>{execCounts.ok}</b>
                </span>
                {execCounts.fail > 0 && <span className="err-text">失败 {execCounts.fail}</span>}
                {execCounts.aborted > 0 && <span className="warn-text">已停止 {execCounts.aborted}</span>}
                {execAborted && <Tag color="warning">已中止</Tag>}
              </Space>
            )}

            <span className="grow" />

            {(scanning || running) && (
              <Button danger size="small" icon={<StopOutlined />} onClick={stopCurrentTask}>
                停止
              </Button>
            )}

            {!scanning && planRows.length > 0 && (
              <Segmented<PreviewFilter>
                size="small"
                value={previewFilter}
                onChange={setPreviewFilter}
                options={[
                  { value: "all", label: `全部 ${planRows.length}` },
                  { value: "action", label: `${mode === "add" ? "待添加" : "待解除"} ${actionableRows.length}` },
                  { value: "skip", label: `跳过 ${skippedRows.length}` },
                  ...(errorRows.length ? [{ value: "error" as const, label: `异常 ${errorRows.length}` }] : []),
                ]}
              />
            )}

            {step === 1 && !scanning && (
              <>
                <Button icon={<RedoOutlined />} onClick={startScan}>
                  重新扫描
                </Button>
                <Button
                  type="primary"
                  danger={mode === "remove"}
                  disabled={!actionableRows.length}
                  onClick={confirmExecute}
                >
                  {mode === "remove" ? `解除亲友（${actionableRows.length} 位）` : `批量添加（${actionableRows.length} 位）`}
                </Button>
              </>
            )}

            {step === 2 && !running && (
              <>
                {failedRows.length > 0 && (
                  <Button type="primary" icon={<RedoOutlined />} onClick={() => runExecute(failedRows)}>
                    重试未完成项 ({failedRows.length})
                  </Button>
                )}
                <Button icon={<DownloadOutlined />} onClick={exportReport}>
                  导出结果
                </Button>
              </>
            )}
          </div>

          {step === 1 && !scanning && mode === "add" && selfHit && selfHit.realName !== realName.trim() && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 10 }}
              message={`该手机号在本机构已登记为「${selfHit.realName}」`}
              description="平台按手机号识别亲友，建立关系时会直接关联该已有档案，不会修改其原有姓名。"
            />
          )}

          <Table<BatchRelPlanRow>
            rowKey={(r) => r.member.id}
            size="small"
            loading={scanning && planRows.length === 0}
            columns={planCols}
            dataSource={shownPlanRows}
            pagination={false}
            rowClassName={(r) => (r.action === "error" || results[r.member.id]?.status === "fail" ? "mem-row-err" : "")}
            scroll={{ x: 980, y: "calc(100vh - 300px)" }}
          />
        </div>
      )}
    </div>
  );
}

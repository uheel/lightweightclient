import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, DatePicker, Dropdown, Empty, Input, Select, Spin, Table, Tag, Tooltip } from "antd";
import type { MenuProps } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  BarChartOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EllipsisOutlined,
  EyeOutlined,
  FileTextOutlined,
  LineChartOutlined,
  OrderedListOutlined,
  ReloadOutlined,
  SearchOutlined,
  SwapOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import type { Dayjs } from "dayjs";
import { hasPermission, perfTimer, session } from "@radar/core";
import { deleteSegment, getGaitSegments, getSegmentMembers, regenerateSegment, type GaitSegment, type SegmentMember } from "../api/gait";
import { CompareView } from "../gait/CompareView";
import { ReportView } from "../gait/ReportView";
import { StepDataModal } from "../gait/StepDataModal";
import { TrendView } from "../gait/TrendView";
import "../gait/gait.css";

// 3D 全息轨迹回放独立异步拆包，不打开轨迹页时零加载 Three.js 与 3D 资源
const TrajectoryView = lazy(() => import("../gait/TrajectoryView"));
import { saveBlob, writeXlsx } from "../members/xlsx";
import { MasterDetailLayout } from "../workspace/MasterDetailLayout";
import { ModuleName } from "../workspace/ModuleName";
import { useRefreshOn, type Topic } from "../workspace/dataChange";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const GENDER: Record<number, string> = { 1: "男", 2: "女" };
const RISK_COLOR: Record<number, string> = { 1: "success", 2: "warning", 3: "error" };
const RISK_DOT: Record<number, string> = { 1: "risk-1", 2: "risk-2", 3: "risk-3" };
const REFRESH_ON: Topic[] = ["member", "device"];

/** 从传感器、用户跳过来时带的筛选；seq 让同样的筛选能再跳一次 */
export interface RecordFocus {
  memberId?: string;
  sn?: string;
  openTrend?: boolean;
  openTrajectory?: boolean;
  seq: number;
}

type Risk = "all" | "1" | "2" | "3" | "none";
const RISK_OPTIONS: { value: Risk; label: string }[] = [
  { value: "all", label: "全部风险" },
  { value: "1", label: "低风险" },
  { value: "2", label: "中风险" },
  { value: "3", label: "高风险" },
  { value: "none", label: "未评估" },
];

const riskText = (r: GaitSegment) => r.fallRiskTypeDsp || (r.fallRiskType === 1 ? "低风险" : r.fallRiskType === 2 ? "中风险" : r.fallRiskType === 3 ? "高风险" : "");

type Overlay =
  | { kind: "report"; segment: GaitSegment; fromTrend?: { memberId: string; memberName?: string } }
  | { kind: "trend"; memberId: string; memberName?: string }
  | { kind: "compare"; segments: [GaitSegment, GaitSegment] }
  | { kind: "trajectory"; segment: GaitSegment; returnTo?: Overlay };

/**
 * 采集记录：左边按用户分组（含最新风险微标与趋势直达），右边记录表；
 * 支持日期/设备/模型/风险筛选、勾选两份记录横向对比、单步/IMU 明细、批量导出 Excel，
 * 以及模块内全屏打开步态报告或步态趋势分析。
 */
export default function GaitRecordsPage({ focus }: { focus?: RecordFocus }) {
  const { message, modal } = App.useApp();
  const s = session.get();
  const canUpdate = !!s && hasPermission(s, "GAIT_COLLECTION_RECORD:update");
  const canDelete = !!s && hasPermission(s, "GAIT_COLLECTION_RECORD:delete");

  const [rows, setRows] = useState<GaitSegment[]>([]);
  const [people, setPeople] = useState<Map<string, SegmentMember>>(new Map());
  const [loading, setLoading] = useState(true);
  const [memberId, setMemberId] = useState<string>();
  const [memberQ, setMemberQ] = useState("");
  const [q, setQ] = useState("");
  const [sn, setSn] = useState<string>();
  const [modelName, setModelName] = useState<string>();
  const [risk, setRisk] = useState<Risk>("all");
  const [dateRange, setDateRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [overlay, setOverlay] = useState<Overlay>();
  const [stepModal, setStepModal] = useState<{ segment: GaitSegment; tab: "steps" | "imu" }>();
  const [busy, setBusy] = useState<string>();
  const seq = useRef(0);

  const load = useCallback(
    async (quiet = false) => {
      const my = ++seq.current;
      if (!quiet) setLoading(true);
      const pt = perfTimer("步态采集记录");
      try {
        const [list, ms] = await Promise.all([getGaitSegments(), getSegmentMembers().catch(() => [] as SegmentMember[])]);
        if (my !== seq.current) return;
        setRows([...list].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "")));
        setPeople(new Map(ms.map((m) => [m.memberId, m])));
        pt.info("segments", list.length);
        pt.endAfterPaint();
      } catch (e) {
        message.error(`加载失败：${errText(e)}`);
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [message],
  );
  const refresh = useCallback(() => load(true), [load]);

  useEffect(() => {
    load();
  }, [load]);
  useRefreshOn(REFRESH_ON, refresh);

  const pendingTrajMember = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!focus) return;
    setMemberId(focus.memberId);
    setSn(focus.sn);
    setModelName(undefined);
    setDateRange(null);
    setQ("");
    setMemberQ("");
    setRisk("all");
    setSelectedIds([]);
    if (focus.openTrend && focus.memberId) {
      pendingTrajMember.current = undefined;
      setOverlay({ kind: "trend", memberId: focus.memberId });
    } else if (focus.openTrajectory && focus.memberId) {
      const latest = rows.find((r) => r.memberId === focus.memberId);
      if (latest) {
        pendingTrajMember.current = undefined;
        setOverlay({ kind: "trajectory", segment: latest });
      } else {
        pendingTrajMember.current = focus.memberId;
        setOverlay(undefined);
      }
    } else {
      pendingTrajMember.current = undefined;
      setOverlay(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // 从用户页直达 3D 轨迹且记录刚加载完时自动打开该用户最新一条采集记录
  useEffect(() => {
    if (!pendingTrajMember.current || !rows.length) return;
    const latest = rows.find((r) => r.memberId === pendingTrajMember.current);
    pendingTrajMember.current = undefined;
    if (latest) setOverlay({ kind: "trajectory", segment: latest });
  }, [rows]);

  /** 左边的用户：按记录算条数，记录最近采集时间与最新风险等级 */
  const groups = useMemo(() => {
    const m = new Map<string, { id: string; name: string; count: number; last: string; lastRisk?: number }>();
    for (const r of rows) {
      if (!r.memberId) continue;
      const g = m.get(r.memberId);
      if (g) {
        g.count++;
        if ((r.createdAt ?? "") > g.last) {
          g.last = r.createdAt ?? "";
          if (r.fallRiskType) g.lastRisk = r.fallRiskType;
        } else if (!g.lastRisk && r.fallRiskType) {
          g.lastRisk = r.fallRiskType;
        }
      } else {
        m.set(r.memberId, {
          id: r.memberId,
          name: r.memberName || people.get(r.memberId)?.realName || "未命名用户",
          count: 1,
          last: r.createdAt ?? "",
          lastRisk: r.fallRiskType,
        });
      }
    }
    return [...m.values()].sort((a, b) => b.last.localeCompare(a.last));
  }, [rows, people]);

  const shownGroups = useMemo(() => {
    const k = memberQ.trim().toLowerCase();
    return k ? groups.filter((g) => g.name.toLowerCase().includes(k)) : groups;
  }, [groups, memberQ]);

  const devices = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows) if (r.sn && !m.has(r.sn)) m.set(r.sn, r.deviceName || r.sn);
    return [...m].map(([value, name]) => ({ value, label: `${name} · ${value}` }));
  }, [rows]);

  const models = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.fallRiskModelName) set.add(r.fallRiskModelName);
    return [...set].map((v) => ({ value: v, label: v }));
  }, [rows]);

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    const startDay = dateRange?.[0]?.format("YYYY-MM-DD");
    const endDay = dateRange?.[1]?.format("YYYY-MM-DD");
    return rows.filter((r) => {
      if (memberId && r.memberId !== memberId) return false;
      if (sn && r.sn !== sn) return false;
      if (modelName && r.fallRiskModelName !== modelName) return false;
      if (risk !== "all" && (risk === "none" ? !!r.fallRiskType : String(r.fallRiskType) !== risk)) return false;
      if (startDay || endDay) {
        const day = (r.createdAt ?? "").slice(0, 10);
        if (!day) return false;
        if (startDay && day < startDay) return false;
        if (endDay && day > endDay) return false;
      }
      if (k && ![r.title, r.deviceName, r.sn, r.memberName, r.fallRiskModelName].some((v) => v?.toLowerCase().includes(k))) return false;
      return true;
    });
  }, [rows, memberId, sn, modelName, risk, dateRange, q]);

  const selectedRows = useMemo(() => {
    const set = new Set(selectedIds);
    return rows.filter((r) => set.has(r.id));
  }, [rows, selectedIds]);

  const canCompare =
    selectedRows.length === 2 &&
    !!selectedRows[0]!.memberId &&
    selectedRows[0]!.memberId === selectedRows[1]!.memberId;

  /** 找到同一用户在当前记录之前最近的一条记录，供报告页一键“与上次对比” */
  function findPrevSegment(seg: GaitSegment): GaitSegment | undefined {
    if (!seg.memberId) return undefined;
    const same = rows.filter((r) => r.memberId === seg.memberId && r.id !== seg.id);
    const earlier = same.filter((r) => (r.createdAt ?? "").localeCompare(seg.createdAt ?? "") < 0);
    return earlier[0] ?? same[0];
  }

  async function regenerate(r: GaitSegment) {
    setBusy(r.id);
    try {
      await regenerateSegment(r.memberId, r.id);
      message.success("报告已重新生成");
      await refresh();
    } catch (e) {
      message.error(`重新生成失败：${errText(e)}`);
    } finally {
      setBusy(undefined);
    }
  }

  function askDelete(r: GaitSegment) {
    modal.confirm({
      title: `删除采集记录 ${r.title ?? ""}？`,
      content: "对应的步态、IMU 数据和报告会一起删除，平台上不能恢复。",
      okText: "删除",
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteSegment(r.id);
          message.success("已删除");
          setRows((l) => l.filter((x) => x.id !== r.id));
          setSelectedIds((ids) => ids.filter((id) => id !== r.id));
        } catch (e) {
          message.error(`删除失败：${errText(e)}`);
        }
      },
    });
  }

  function exportSelectedExcel() {
    const target = selectedRows.length ? selectedRows : shown;
    if (!target.length) return void message.warning("没有可导出的记录");
    const data = [
      ["采集编号", "用户", "设备名称", "设备 SN", "时长(秒)", "跌倒风险", "风险分", "评估模型", "采集时间"],
      ...target.map((r) => [
        r.title || r.id,
        r.memberName || "-",
        r.deviceName || "-",
        r.sn || "-",
        r.duration != null ? String(r.duration) : "-",
        riskText(r) || "未评估",
        r.fallRiskScore != null ? String(r.fallRiskScore) : "-",
        r.fallRiskModelName || "-",
        r.createdAt || "-",
      ]),
    ];
    const blob = writeXlsx([{ name: "步态采集记录", rows: data, header: true, textColumns: true }]);
    saveBlob(blob, `步态采集记录-${selectedRows.length ? `已选${selectedRows.length}条` : `共${target.length}条`}.xlsx`);
    message.success(`已导出 ${target.length} 条采集记录`);
  }

  function rowMenu(r: GaitSegment): MenuProps["items"] {
    const items: MenuProps["items"] = [
      { key: "traj", icon: <EyeOutlined />, label: "3D 全息轨迹回放", onClick: () => setOverlay({ kind: "trajectory", segment: r }) },
      { key: "steps", icon: <BarChartOutlined />, label: "单步步态明细", onClick: () => setStepModal({ segment: r, tab: "steps" }) },
      { key: "imu", icon: <OrderedListOutlined />, label: "原始 IMU 数据", onClick: () => setStepModal({ segment: r, tab: "imu" }) },
    ];
    if (r.memberId) {
      items.push({
        key: "trend",
        icon: <LineChartOutlined />,
        label: "查看该用户趋势",
        onClick: () => setOverlay({ kind: "trend", memberId: r.memberId!, memberName: r.memberName }),
      });
    }
    if (canUpdate) {
      items.push({ type: "divider" });
      items.push({
        key: "regen",
        icon: <SyncOutlined />,
        label: "重新生成报告",
        disabled: !r.memberId || busy === r.id,
        onClick: () => regenerate(r),
      });
    }
    if (canDelete) {
      items.push({ key: "del", icon: <DeleteOutlined />, label: "删除采集记录", danger: true, onClick: () => askDelete(r) });
    }
    return items;
  }

  const columns: ColumnsType<GaitSegment> = [
    {
      title: "采集编号",
      dataIndex: "title",
      width: 145,
      render: (v: string | undefined, r) => (
        <a
          onClick={(e) => {
            e.stopPropagation();
            setOverlay({ kind: "report", segment: r });
          }}
        >
          {v || r.id.slice(0, 8)}
        </a>
      ),
    },
    { title: "用户", dataIndex: "memberName", width: 110, ellipsis: true, render: (v?: string) => v || "-" },
    { title: "设备", dataIndex: "deviceName", ellipsis: true, render: (v: string | undefined, r) => <Tooltip title={r.sn}>{v || r.sn || "-"}</Tooltip> },
    { title: "时长", dataIndex: "duration", width: 72, sorter: (a, b) => (a.duration ?? 0) - (b.duration ?? 0), render: (v?: number) => (v != null ? `${v} 秒` : "-") },
    {
      title: "跌倒风险",
      dataIndex: "fallRiskType",
      width: 126,
      render: (t: number | undefined, r) =>
        riskText(r) ? (
          <span>
            <Tag color={t ? RISK_COLOR[t] : undefined}>{riskText(r)}</Tag>
            {r.fallRiskScore != null && <span className="muted small">{r.fallRiskScore} 分</span>}
          </span>
        ) : (
          <span className="muted">未评估</span>
        ),
    },
    { title: "评估模型", dataIndex: "fallRiskModelName", width: 130, ellipsis: true, render: (v?: string) => <span className="muted small">{v || "-"}</span> },
    { title: "采集时间", dataIndex: "createdAt", width: 162, sorter: (a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") },
    {
      title: "操作",
      key: "op",
      width: 146,
      render: (_, r) => (
        <span onClick={(e) => e.stopPropagation()} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
          <Button type="link" size="small" style={{ padding: "0 4px" }} icon={<FileTextOutlined />} onClick={() => setOverlay({ kind: "report", segment: r })}>
            报告
          </Button>
          <Button type="link" size="small" style={{ padding: "0 4px" }} icon={<EyeOutlined />} onClick={() => setOverlay({ kind: "trajectory", segment: r })}>
            轨迹
          </Button>
          <Dropdown menu={{ items: rowMenu(r) }} trigger={["click"]}>
            <Button type="text" size="small" icon={<EllipsisOutlined />} loading={busy === r.id} title="更多操作" />
          </Dropdown>
        </span>
      ),
    },
  ];

  const person = memberId ? people.get(memberId) : undefined;
  const activeGroup = memberId ? groups.find((g) => g.id === memberId) : undefined;
  const navKeys = ["", ...shownGroups.map((g) => g.id)];

  const overlayNode =
    overlay?.kind === "report" ? (
      <ReportView
        key={overlay.segment.id}
        segmentId={overlay.segment.id}
        reportNo={overlay.segment.title}
        memberId={overlay.segment.memberId}
        memberName={overlay.segment.memberName}
        prevSegment={findPrevSegment(overlay.segment)}
        onBack={() =>
          setOverlay(
            overlay.fromTrend ? { kind: "trend", memberId: overlay.fromTrend.memberId, memberName: overlay.fromTrend.memberName } : undefined,
          )
        }
        onOpenTrend={(mid, mname) => setOverlay({ kind: "trend", memberId: mid, memberName: mname })}
        onOpenTrajectory={() => setOverlay({ kind: "trajectory", segment: overlay.segment, returnTo: overlay })}
        onComparePrev={(prev) => setOverlay({ kind: "compare", segments: [prev, overlay.segment] })}
        onRegenerated={refresh}
      />
    ) : overlay?.kind === "trajectory" ? (
      <Suspense
        fallback={
          <div className="gait-report-page" style={{ background: "#030811", display: "grid", placeItems: "center" }}>
            <Spin size="large" tip="正在加载 3D 全息引擎…" />
          </div>
        }
      >
        <TrajectoryView
          key={overlay.segment.id}
          segmentId={overlay.segment.id}
          reportNo={overlay.segment.title}
          memberName={overlay.segment.memberName}
          onBack={() => setOverlay(overlay.returnTo)}
        />
      </Suspense>
    ) : overlay?.kind === "trend" ? (
      <TrendView
        key={overlay.memberId}
        memberId={overlay.memberId}
        memberName={overlay.memberName ?? people.get(overlay.memberId)?.realName ?? groups.find((g) => g.id === overlay.memberId)?.name}
        onBack={() => setOverlay(undefined)}
        onOpenReport={(segId, rNo) => {
          const found = rows.find((r) => r.id === segId);
          setOverlay({
            kind: "report",
            segment: found ?? { id: segId, title: rNo, memberId: overlay.memberId, memberName: overlay.memberName },
            fromTrend: { memberId: overlay.memberId, memberName: overlay.memberName },
          });
        }}
      />
    ) : overlay?.kind === "compare" ? (
      <CompareView
        segments={overlay.segments}
        onBack={() => setOverlay(undefined)}
        onOpenReport={(seg) => setOverlay({ kind: "report", segment: seg })}
      />
    ) : undefined;

  return (
    <MasterDetailLayout
      storageKey="ops:gait-record-list-width"
      defaultWidth={270}
      minWidth={230}
      className="gait-records"
      detailClassName="gait-records-main"
      overlay={overlayNode}
      hidePanes={!!overlay}
      title={<ModuleName k="gaitRecords" />}
      subtitle={`${rows.length} 条`}
      actions={<Button type="text" size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => load()} title="刷新" />}
      controls={<Input allowClear prefix={<SearchOutlined style={{ color: "var(--rc-text-muted)" }} />} placeholder="搜索用户" value={memberQ} onChange={(e) => setMemberQ(e.target.value)} />}
      listAriaLabel="用户"
      loading={loading && !rows.length}
      navKeys={navKeys}
      selectedKey={memberId ?? ""}
      onSelectKey={(k) => {
        setMemberId(k || undefined);
        setSelectedIds([]);
      }}
      footer={`显示 ${shownGroups.length} 位用户 · ↑↓ 切换`}
      virtual={{
        items: shownGroups,
        getKey: (g) => g.id,
        prefix: (
          <div data-id="" role="option" aria-selected={!memberId} className={`dev-row${!memberId ? " on" : ""}`} onClick={() => setMemberId(undefined)}>
            <span className="dev-row-main">
              <b>全部用户</b>
            </span>
            <span className="dev-row-last">{rows.length} 条</span>
          </div>
        ),
        prefixHeight: 38,
        renderItem: (g) => {
          const info = people.get(g.id);
          return (
            <div key={g.id} data-id={g.id} role="option" aria-selected={g.id === memberId} className={`dev-row${g.id === memberId ? " on" : ""}`} onClick={() => setMemberId(g.id)}>
              {g.lastRisk ? <i className={`dot ${RISK_DOT[g.lastRisk]}`} title={`最近风险：${g.lastRisk === 1 ? "低" : g.lastRisk === 2 ? "中" : "高"}风险`} /> : <i className="dot offline" title="暂无风险评级" />}
              <span className="dev-row-main">
                <b>{g.name}</b>
                <small>{[info?.gender ? GENDER[info.gender] : undefined, info?.age ? `${info.age} 岁` : undefined, g.last.slice(0, 10)].filter(Boolean).join(" · ")}</small>
              </span>
              <span className="gait-row-right">
                <span className="dev-row-last">{g.count} 条</span>
                <Button
                  type="text"
                  size="small"
                  className="gait-row-trend-btn"
                  icon={<LineChartOutlined />}
                  title={`查看 ${g.name} 的步态趋势`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOverlay({ kind: "trend", memberId: g.id, memberName: g.name });
                  }}
                />
              </span>
            </div>
          );
        },
      }}
      detail={
        <>
          <div className="gait-records-tools">
            <b>{memberId ? (person?.realName ?? activeGroup?.name ?? "用户") : "全部用户"}</b>
            <span className="muted small">
              显示 {shown.length} / {rows.length}
            </span>
            {memberId && (
              <Button
                size="small"
                type="primary"
                ghost
                icon={<LineChartOutlined />}
                onClick={() => setOverlay({ kind: "trend", memberId, memberName: person?.realName ?? activeGroup?.name })}
              >
                步态趋势
              </Button>
            )}
            <span style={{ flex: 1 }} />
            <Tooltip title={canCompare ? "对比选中的 2 份同用户步态报告" : "请勾选同一用户的 2 条记录进行横向对比"}>
              <Button
                size="small"
                icon={<SwapOutlined />}
                disabled={!canCompare}
                onClick={() => canCompare && setOverlay({ kind: "compare", segments: [selectedRows[0]!, selectedRows[1]!] })}
              >
                对比报告{selectedRows.length ? ` (${selectedRows.length}/2)` : ""}
              </Button>
            </Tooltip>
            <Button size="small" icon={<DownloadOutlined />} disabled={!shown.length} onClick={exportSelectedExcel}>
              {selectedRows.length ? `导出已选 (${selectedRows.length})` : "导出 Excel"}
            </Button>
          </div>

          <div className="gait-records-filters">
            <Input allowClear style={{ width: 180 }} prefix={<SearchOutlined style={{ color: "var(--rc-text-muted)" }} />} placeholder="编号 / 设备 / SN" value={q} onChange={(e) => setQ(e.target.value)} />
            <DatePicker.RangePicker allowClear style={{ width: 230 }} placeholder={["开始日期", "结束日期"]} value={dateRange} onChange={setDateRange} />
            <Select allowClear showSearch optionFilterProp="label" style={{ width: 190 }} placeholder="全部设备" value={sn} onChange={setSn} options={devices} />
            {models.length > 0 && <Select allowClear style={{ width: 160 }} placeholder="全部模型" value={modelName} onChange={setModelName} options={models} />}
            <Select style={{ width: 106 }} value={risk} onChange={setRisk} options={RISK_OPTIONS} />
          </div>

          {!loading && !rows.length ? (
            <Empty style={{ marginTop: 120 }} description="这个机构还没有采集记录" />
          ) : (
            <Table<GaitSegment>
              size="small"
              rowKey="id"
              loading={loading}
              columns={columns}
              dataSource={shown}
              rowSelection={{
                selectedRowKeys: selectedIds,
                onChange: (keys) => setSelectedIds(keys as string[]),
              }}
              onRow={(r) => ({ onClick: () => setOverlay({ kind: "report", segment: r }), style: { cursor: "pointer" } })}
              pagination={{ defaultPageSize: 50, showSizeChanger: true, pageSizeOptions: [20, 50, 100], hideOnSinglePage: true, showTotal: (t) => `共 ${t} 条` }}
              locale={{ emptyText: "没有符合条件的记录" }}
            />
          )}
        </>
      }
      extra={
        stepModal && (
          <StepDataModal
            segmentId={stepModal.segment.id}
            title={stepModal.segment.title}
            initialTab={stepModal.tab}
            open
            onClose={() => setStepModal(undefined)}
          />
        )
      }
    />
  );
}

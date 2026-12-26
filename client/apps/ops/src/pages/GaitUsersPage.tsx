import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Empty, Input, Tag } from "antd";
import { DeleteOutlined, EditOutlined, EyeOutlined, LineChartOutlined, PlusOutlined, ProfileOutlined, ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { perfTimer, session } from "@radar/core";
import {
  getGaitMembers,
  getOrgAssessRecords,
  getOrgAssessScales,
  getSegmentMembers,
  type GaitMember,
  type OrgAssessStats,
  type SegmentMember,
} from "../api/gait";
import { deleteMember, getAllBeds, getCodes, type Bed } from "../api/member";
import { Assessment } from "../gait/Assessment";
import "../gait/gait.css";
import { MemberFormDialog, type MemberDicts } from "../members/dialogs";
import { MasterDetailLayout } from "../workspace/MasterDetailLayout";
import { ModuleName } from "../workspace/ModuleName";
import { PermButton } from "../workspace/Perm";
import { useRefreshOn, type Topic } from "../workspace/dataChange";
import { moduleAllowed } from "../workspace/modules";
import type { RecordFocus } from "./GaitRecordsPage";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const GENDER: Record<number, string> = { 1: "男", 2: "女" };
const RISK_COLOR: Record<number, string> = { 1: "green", 2: "orange", 3: "red" };
const RISK_TEXT: Record<number, string> = { 1: "低风险", 2: "中风险", 3: "高风险" };
const REFRESH_ON: Topic[] = ["member", "gait"];

type UserFilter = "all" | "collected" | "noHeight" | "risk";
const USER_FILTERS: { key: UserFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "collected", label: "有采集" },
  { key: "noHeight", label: "缺身高" },
  { key: "risk", label: "中高风险" },
];

/**
 * 步态的用户管理：和长者档案是同一批人（增删改都走 /api/member），这里改了长者档案也会变。
 * 列表和每人的采集次数、机构级风险分布各取一次，搜索、统计在本地算；表单复用长者档案的，床位打开表单时才取。
 */
export default function GaitUsersPage({ onOpenRecords }: { onOpenRecords: (f: Omit<RecordFocus, "seq">) => void }) {
  const { message, modal } = App.useApp();
  const s = session.get();
  const [members, setMembers] = useState<GaitMember[]>([]);
  const [stats, setStats] = useState<Map<string, SegmentMember>>(new Map());
  const [riskByMember, setRiskByMember] = useState<Map<string, number>>(new Map());
  const [orgStats, setOrgStats] = useState<OrgAssessStats>();
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<UserFilter>("all");
  const [selId, setSelId] = useState<string>();
  const [form, setForm] = useState<{ memberId?: string }>();
  const [beds, setBeds] = useState<Bed[]>([]);
  const [dicts, setDicts] = useState<MemberDicts>({ idTypes: [], memberTypes: [], relations: [] });
  const formData = useRef(false);
  const seq = useRef(0);

  const load = useCallback(
    async (quiet = false) => {
      const my = ++seq.current;
      if (!quiet) setLoading(true);
      const pt = perfTimer("步态用户");
      try {
        const [m, st, scales] = await Promise.all([
          getGaitMembers(),
          getSegmentMembers().catch(() => [] as SegmentMember[]),
          getOrgAssessScales().catch(() => []),
        ]);
        if (my !== seq.current) return;
        setMembers(m);
        setStats(new Map(st.map((x) => [x.memberId, x])));

        // 机构级健康评估汇总（无权限或无量表时静默跳过）
        const primaryScale = scales.find((x) => x.isEnabled !== false) ?? scales[0];
        if (primaryScale) {
          getOrgAssessRecords(primaryScale.id, 1, 500)
            .then((res) => {
              if (my !== seq.current) return;
              setOrgStats(res.stats);
              const rm = new Map<string, number>();
              for (const item of res.items) {
                if (item.memberId && item.riskType && !rm.has(item.memberId)) rm.set(item.memberId, item.riskType);
              }
              setRiskByMember(rm);
            })
            .catch(() => {});
        } else {
          setOrgStats(undefined);
          setRiskByMember(new Map());
        }

        pt.info("members", m.length);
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

  function openForm(memberId?: string) {
    setForm({ memberId });
    if (formData.current) return;
    formData.current = true;
    getAllBeds().then(setBeds, () => {});
    Promise.all([getCodes("ID_TYPE"), getCodes("HEALTH_STATUS"), getCodes("FAMILY_RELATIONS")]).then(
      ([idTypes, memberTypes, relations]) => setDicts({ idTypes, memberTypes, relations }),
      () => {},
    );
  }

  const counts = useMemo(() => {
    let collected = 0;
    let noHeight = 0;
    let risk = 0;
    for (const m of members) {
      if (stats.get(m.id)?.segmentCount) collected++;
      if (!m.height) noHeight++;
      const rt = riskByMember.get(m.id);
      if (rt === 2 || rt === 3) risk++;
    }
    return { all: members.length, collected, noHeight, risk } satisfies Record<UserFilter, number>;
  }, [members, stats, riskByMember]);

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return members
      .filter((m) => {
        if (filter === "collected") return !!stats.get(m.id)?.segmentCount;
        if (filter === "noHeight") return !m.height;
        if (filter === "risk") {
          const rt = riskByMember.get(m.id);
          return rt === 2 || rt === 3;
        }
        return true;
      })
      .filter((m) => !k || [m.realName, m.phoneNumber, m.orgName].some((v) => v?.toLowerCase().includes(k)));
  }, [members, stats, riskByMember, q, filter]);

  const sel = members.find((m) => m.id === selId);
  const st = sel && stats.get(sel.id);
  const canRecords = moduleAllowed(s, "gaitRecords");

  // 默认选中第一位，避免首进右侧留白
  useEffect(() => {
    if ((!selId || !shown.some((m) => m.id === selId)) && shown.length) setSelId(shown[0].id);
  }, [selId, shown]);

  function askDelete(m: GaitMember) {
    modal.confirm({
      title: `把"${m.realName}"从本机构删除？`,
      content: "步态用户和长者档案是同一批人，长者档案里也会一起删除，平台上不能恢复。",
      okText: "删除",
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteMember(m.id, m.realName);
          message.success("已删除");
          setSelId(undefined);
          setMembers((l) => l.filter((x) => x.id !== m.id));
        } catch (e) {
          message.error(`删除失败：${errText(e)}`);
        }
      },
    });
  }

  return (
    <MasterDetailLayout
      storageKey="ops:gait-user-list-width"
      defaultWidth={340}
      title={<ModuleName k="gaitUsers" />}
      subtitle={`${members.length} 人 · ${counts.collected} 人有采集`}
      actions={
        <>
          <PermButton perm="GAIT_MEMBER_USER:add" type="primary" size="small" icon={<PlusOutlined />} onClick={() => openForm()} title="新建用户" />
          <Button type="text" size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => load()} title="刷新" />
        </>
      }
      controls={
        <>
          <Input allowClear prefix={<SearchOutlined style={{ color: "var(--rc-text-muted)" }} />} placeholder="姓名 / 手机号" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg">
            {USER_FILTERS.map((f) => (
              <button key={f.key} className={f.key === filter ? "on" : ""} onClick={() => setFilter(f.key)}>
                {f.label} <b>{counts[f.key]}</b>
              </button>
            ))}
          </div>
          {orgStats && orgStats.totalCount > 0 && (
            <div className="gait-org-risk-bar">
              <span className="muted small">量表风险</span>
              <Tag color="green">低 {orgStats.lowRiskCount}</Tag>
              <Tag color="orange" style={{ cursor: "pointer" }} onClick={() => setFilter("risk")}>
                中 {orgStats.mediumRiskCount}
              </Tag>
              <Tag color="red" style={{ cursor: "pointer" }} onClick={() => setFilter("risk")}>
                高 {orgStats.highRiskCount}
              </Tag>
            </div>
          )}
        </>
      }
      listAriaLabel="步态用户"
      loading={loading && !members.length}
      empty={!shown.length}
      emptyDescription={members.length ? "没有符合条件的用户" : "还没有用户"}
      navKeys={shown.map((m) => m.id)}
      selectedKey={selId}
      onSelectKey={setSelId}
      footer={`显示 ${shown.length} / ${members.length} · ↑↓ 切换`}
      virtual={{
        items: shown,
        getKey: (m) => m.id,
        renderItem: (m) => {
          const n = stats.get(m.id)?.segmentCount ?? 0;
          const rt = riskByMember.get(m.id);
          return (
            <div key={m.id} data-id={m.id} role="option" aria-selected={m.id === selId} className={`dev-row${m.id === selId ? " on" : ""}`} onClick={() => setSelId(m.id)}>
              <span className="dev-row-main">
                <b style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  {m.realName}
                  {rt && <Tag color={RISK_COLOR[rt]} style={{ margin: 0, lineHeight: "16px", fontSize: 11 }}>{RISK_TEXT[rt]}</Tag>}
                  {!m.height && <span className="gait-missing-tag">缺身高</span>}
                </b>
                <small>{[m.gender ? GENDER[m.gender] : undefined, m.age ? `${m.age} 岁` : undefined, m.phoneNumber].filter(Boolean).join(" · ")}</small>
              </span>
              <span className={`dev-row-last${n ? "" : " off"}`}>{n ? `${n} 条` : "没有采集"}</span>
            </div>
          );
        },
      }}
      detail={
        sel ? (
          <div className="detail gait-detail" key={sel.id}>
            <div className="detail-head">
              <div className="detail-title">
                <h1>{sel.realName}</h1>
                <span style={{ flex: 1 }} />
                {canRecords && (st?.segmentCount ?? 0) > 0 && (
                  <>
                    <Button type="primary" ghost icon={<EyeOutlined />} onClick={() => onOpenRecords({ memberId: sel.id, openTrajectory: true })}>
                      3D 轨迹
                    </Button>
                    <Button icon={<LineChartOutlined />} onClick={() => onOpenRecords({ memberId: sel.id, openTrend: true })}>
                      步态趋势
                    </Button>
                  </>
                )}
                {canRecords && (
                  <Button icon={<ProfileOutlined />} onClick={() => onOpenRecords({ memberId: sel.id })}>
                    采集记录
                  </Button>
                )}
                <PermButton perm="GAIT_MEMBER_USER:update" icon={<EditOutlined />} onClick={() => openForm(sel.id)}>
                  修改
                </PermButton>
                <PermButton perm="GAIT_MEMBER_USER:delete" danger icon={<DeleteOutlined />} onClick={() => askDelete(sel)} title="删除用户" />
              </div>
            </div>
            <div className="ops-card" style={{ margin: "12px 0" }}>
              <dl className="gait-info">
                <Info k="性别" v={sel.gender ? GENDER[sel.gender] : undefined} />
                <Info k="年龄" v={sel.age ? `${sel.age} 岁` : undefined} />
                <Info k="身高" v={sel.height ? `${sel.height} cm` : undefined} />
                <Info k="体重" v={sel.weight ? `${sel.weight} kg` : undefined} />
                <Info k="手机号" v={sel.phoneNumber} />
                <Info k="绑定传感器" v={sel.deviceCount ? `${sel.deviceCount} 台` : undefined} />
                <Info k="采集次数" v={st?.segmentCount ? `${st.segmentCount} 次` : undefined} />
                <Info k="最近采集" v={st?.lastCreatedAt} />
              </dl>
              {!sel.height && <div className="gait-note">没有身高，报告里的步幅身高比算不出来。点击右上角「修改」补填即可。</div>}
            </div>
            <Assessment memberId={sel.id} memberName={sel.realName} />
          </div>
        ) : (
          <Empty style={{ marginTop: 120 }} description="选择左侧的用户" />
        )
      }
      extra={
        <MemberFormDialog
          open={!!form}
          memberId={form?.memberId}
          beds={beds}
          dicts={dicts}
          onClose={() => setForm(undefined)}
          onSaved={(id) => {
            setForm(undefined);
            setSelId(id);
            refresh();
          }}
        />
      }
    />
  );
}

function Info({ k, v }: { k: string; v: string | undefined }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>{v ?? <span className="muted">-</span>}</dd>
    </div>
  );
}

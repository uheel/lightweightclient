import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Empty, Input } from "antd";
import { PlusOutlined, ReloadOutlined, SearchOutlined, TeamOutlined, UploadOutlined, UsergroupAddOutlined } from "@ant-design/icons";
import { perfTimer } from "@radar/core";
import { deleteMember, getAllBeds, getCodes, getMembers, type Bed, type MemberRow } from "../api/member";
import BatchRelativesView from "../members/BatchRelativesView";
import ImportView from "../members/ImportView";
import MemberDetail, { memberState, STATE_TEXT, type MemberState } from "../members/MemberDetail";
import { BedDialog, CheckOutDialog, MemberFormDialog, SwapDialog, type MemberDicts } from "../members/dialogs";
import { useGuide, useGuideFocus } from "../guide/GuideContext";
import { GuideEmpty } from "../guide/GuideEmpty";
import { ModuleName } from "../workspace/ModuleName";
import { MasterDetailLayout } from "../workspace/MasterDetailLayout";
import { useRefreshOn, type Topic } from "../workspace/dataChange";
import { checkPerm, PermButton } from "../workspace/Perm";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const byName = (a: string, b: string) => a.localeCompare(b, "zh-CN", { numeric: true });
const GENDER: Record<number, string> = { 1: "男", 2: "女" };

type Filter = "all" | MemberState;
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "in", label: "已入住" },
  { key: "registered", label: "未入住" },
  { key: "out", label: "已退住" },
];

/** 床位和入住也能在楼宇页改 */
const REFRESH_ON: Topic[] = ["member", "space"];

/**
 * 长者：左边列表，右边资料、入住（办入住 / 调床 / 对调 / 退住）、关联设备、亲友；批量导入是这一页的一个视图。
 * 进页面一次取回长者和全部床位，筛选、搜索、入住状态都在本地算。入住位置以床位一侧为准（平台长者列表里的床位调床后不更新）。
 */
export default function MembersPage() {
  const { message, modal } = App.useApp();
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [beds, setBeds] = useState<Bed[]>([]);
  const [dicts, setDicts] = useState<MemberDicts>({ idTypes: [], memberTypes: [], relations: [] });
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [batchRelOpen, setBatchRelOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [selId, setSelId] = useState<string>();
  const [form, setForm] = useState<{ memberId?: string }>();
  const [bedDlg, setBedDlg] = useState<{ kind: "check-in" | "adjust"; member: MemberRow; current?: Bed }>();
  const [swapFor, setSwapFor] = useState<MemberRow>();
  const [outFor, setOutFor] = useState<MemberRow>();
  const [scrollTarget, setScrollTarget] = useState<{ key: string; seq: number }>();
  const seq = useRef(0);

  const load = useCallback(
    async (quiet = false) => {
      const my = ++seq.current;
      if (!quiet) setLoading(true);
      const pt = perfTimer("长者");
      try {
        const [m, b] = await Promise.all([getMembers(), getAllBeds()]);
        if (my !== seq.current) return;
        setMembers(m);
        setBeds(b);
        pt.info("members", m.length);
        pt.info("beds", b.length);
        pt.endAfterPaint();
      } catch (e) {
        message.error(`加载失败：${errText(e)}`);
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [message],
  );

  useEffect(() => {
    load();
    Promise.all([getCodes("ID_TYPE"), getCodes("HEALTH_STATUS"), getCodes("FAMILY_RELATIONS")]).then(
      ([idTypes, memberTypes, relations]) => setDicts({ idTypes, memberTypes, relations: relations.sort((a, b) => Number(a.value) - Number(b.value)) }),
      () => {},
    );
  }, [load]);

  useRefreshOn(REFRESH_ON, () => load(true));

  const bedOfMember = useMemo(() => new Map(beds.filter((b) => b.memberId).map((b) => [b.memberId!, b])), [beds]);
  const bedOf = useCallback((id: string) => bedOfMember.get(id), [bedOfMember]);
  const states = useMemo(() => new Map(members.map((m) => [m.id, memberState(m, bedOfMember.get(m.id))])), [members, bedOfMember]);
  const lost = useMemo(() => members.filter((m) => states.get(m.id) === "lost").length, [members, states]);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: members.length, in: 0, registered: 0, out: 0, lost: 0 };
    for (const s of states.values()) c[s]++;
    return c;
  }, [members, states]);

  const shown = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return members
      .filter((m) => filter === "all" || states.get(m.id) === filter)
      .filter((m) => {
        if (!kw) return true;
        const b = bedOfMember.get(m.id);
        return [m.realName, m.phoneNumber, b?.roomName, b?.bedName, b?.building].some((v) => v?.toLowerCase().includes(kw));
      })
      .sort((a, b) => byName(a.realName, b.realName));
  }, [members, filter, q, states, bedOfMember]);

  const sel = selId ? members.find((m) => m.id === selId) : undefined;
  const checkedIn = useMemo(() => members.filter((m) => bedOfMember.has(m.id)), [members, bedOfMember]);

  // 默认选中第一位，删除当前选中项后自动回落到首位，避免右侧大片留白
  useEffect(() => {
    if ((!selId || !members.some((m) => m.id === selId)) && shown.length) setSelId(shown[0].id);
  }, [selId, members, shown]);

  function pick(id: string) {
    setSelId(id);
    setScrollTarget((s) => ({ key: id, seq: (s?.seq ?? 0) + 1 }));
  }

  // 从 Ctrl+K 或引导跳过来：清筛选并定位长者
  useGuideFocus("members", (f) => {
    if (f.id) {
      setImporting(false);
      setBatchRelOpen(false);
      setFilter("all");
      setQ("");
      pick(f.id);
    } else if (f.action === "add" && checkPerm("BASIC_INFO_MEMBER:add")) {
      setImporting(false);
      setBatchRelOpen(false);
      setForm({});
    } else if (f.action === "batch-relatives" && checkPerm("BASIC_INFO_MEMBER:update")) {
      setImporting(false);
      setBatchRelOpen(true);
    }
  });

  const guide = useGuide();
  /** 写操作之后：静默重取长者和床位，快速开始清单跟着重新检查 */
  const refresh = () => {
    load(true);
    guide?.refresh(true);
  };

  function askDelete(m: MemberRow) {
    modal.confirm({
      title: `把"${m.realName}"从本机构删除？`,
      content: "长者从本机构的列表里移除，平台上不能恢复。他的亲友记录不会一起删，需要的话另外删。",
      okText: "删除",
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteMember(m.id, m.realName);
          message.success("已删除");
          setSelId(undefined);
          setMembers((list) => list.filter((x) => x.id !== m.id));
        } catch (e) {
          message.error(`删除失败：${errText(e)}`);
        }
      },
    });
  }

  if (importing)
    return (
      <ImportView
        onBack={(changed) => {
          setImporting(false);
          if (changed) refresh();
        }}
      />
    );

  if (batchRelOpen)
    return (
      <BatchRelativesView
        members={members}
        beds={beds}
        dicts={dicts}
        onBack={(changed) => {
          setBatchRelOpen(false);
          if (changed) refresh();
        }}
      />
    );

  return (
    <MasterDetailLayout
      storageKey="ops:mem-list-width"
      defaultWidth={340}
      title={<ModuleName k="members" />}
      subtitle={`${members.length} 位 · ${counts.in} 位入住`}
      actions={
        <>
          <PermButton perm="BASIC_INFO_MEMBER:add" type="primary" size="small" icon={<PlusOutlined />} onClick={() => setForm({})} title="新建长者" />
          <PermButton perm="BASIC_INFO_MEMBER:add" type="text" size="small" icon={<UploadOutlined />} onClick={() => setImporting(true)} title="批量导入" />
          <PermButton perm="BASIC_INFO_MEMBER:update" type="text" size="small" icon={<UsergroupAddOutlined />} onClick={() => setBatchRelOpen(true)} title="批量管理亲友" />
          <Button type="text" size="small" icon={<ReloadOutlined />} onClick={() => load()} title="刷新" />
        </>
      }
      controls={
        <>
          <Input allowClear prefix={<SearchOutlined style={{ color: "var(--rc-text-muted)" }} />} placeholder="姓名 / 手机号 / 房间 / 床位" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg">
            {FILTERS.map((f) => (
              <button key={f.key} className={f.key === filter ? "on" : ""} onClick={() => setFilter(f.key)}>
                {f.label} <b>{counts[f.key]}</b>
              </button>
            ))}
          </div>
          {lost > 0 && (
            <button className={`mem-lost${filter === "lost" ? " on" : ""}`} onClick={() => setFilter(filter === "lost" ? "all" : "lost")}>
              {lost} 位平台记着已入住、但床上没有他，点这里查看
            </button>
          )}
        </>
      }
      listAriaLabel="长者"
      loading={loading && !members.length}
      empty={shown.length === 0}
      emptyDescription="没有符合条件的长者"
      scrollToKey={scrollTarget}
      navKeys={shown.map((m) => m.id)}
      selectedKey={selId}
      onSelectKey={pick}
      footer={`显示 ${shown.length} / ${members.length} · ↑↓ 切换`}
      virtual={{
        items: shown,
        getKey: (m) => m.id,
        renderItem: (m) => {
          const b = bedOfMember.get(m.id);
          const s = states.get(m.id)!;
          return (
            <div key={m.id} data-id={m.id} role="option" aria-selected={m.id === selId} className={`dev-row${m.id === selId ? " on" : ""}`} onClick={() => pick(m.id)}>
              <span className="dev-row-main">
                <b>{m.realName}</b>
                <small>{[m.gender ? GENDER[m.gender] : undefined, m.age ? `${m.age} 岁` : undefined, m.phoneNumber].filter(Boolean).join(" · ")}</small>
              </span>
              <span className={`dev-row-last${s === "in" ? "" : " off"}${s === "lost" ? " err-text" : ""}`}>{b ? `${b.roomName} › ${b.bedName}` : STATE_TEXT[s]}</span>
            </div>
          );
        },
      }}
      detail={
        !loading && !members.length ? (
          <GuideEmpty
            icon={<TeamOutlined />}
            title="录入第一位长者"
            desc="长者入住床位后，雷达的告警和体征才能对应到具体的人。可以逐个新建（顺便选床入住），人多时用 Excel 批量导入。"
            need="spaces"
            needText="楼宇里还没有床位，建议先建楼宇"
          >
            <PermButton perm="BASIC_INFO_MEMBER:add" type="primary" icon={<PlusOutlined />} onClick={() => setForm({})}>
              新建长者
            </PermButton>
            <PermButton perm="BASIC_INFO_MEMBER:add" icon={<UploadOutlined />} onClick={() => setImporting(true)}>
              批量导入
            </PermButton>
          </GuideEmpty>
        ) : sel ? (
          <MemberDetail
            key={sel.id}
            member={sel}
            bed={bedOfMember.get(sel.id)}
            dicts={dicts}
            onEdit={() => setForm({ memberId: sel.id })}
            onCheckIn={() => setBedDlg({ kind: "check-in", member: sel })}
            onAdjust={() => setBedDlg({ kind: "adjust", member: sel, current: bedOfMember.get(sel.id) })}
            onSwap={() => setSwapFor(sel)}
            onCheckOut={() => setOutFor(sel)}
            onDelete={() => askDelete(sel)}
            onChanged={refresh}
          />
        ) : (
          <Empty style={{ marginTop: 120 }} description="选择左侧的长者" />
        )
      }
      extra={
        <>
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
          <BedDialog
            target={bedDlg}
            beds={beds}
            onClose={() => setBedDlg(undefined)}
            onDone={() => {
              setBedDlg(undefined);
              refresh();
            }}
          />
          <SwapDialog
            member={swapFor}
            others={checkedIn}
            bedOf={bedOf}
            onClose={() => setSwapFor(undefined)}
            onDone={() => {
              setSwapFor(undefined);
              refresh();
            }}
          />
          <CheckOutDialog
            member={outFor}
            bed={outFor && bedOf(outFor.id)}
            onClose={() => setOutFor(undefined)}
            onDone={() => {
              setOutFor(undefined);
              refresh();
            }}
          />
        </>
      }
    />
  );
}

import { useEffect, useMemo, useState } from "react";
import { Alert, App, Input, InputNumber, Modal, Segmented, Select, Space, Spin } from "antd";
import type { Dayjs } from "dayjs";
import { PlatformDatePicker, platformWall } from "@radar/core";
import { checkIn, getAllBeds, getMembers, type MemberRow } from "../api/member";
import { syncAfter } from "../members/deviceSync";
import { createFloor, type Building, type Floor } from "../api/space";
import { FLOOR_FORMATS, floorLabel, type FloorFormat } from "./names";
import type { Tally } from "./model";

export { default as AddRoomsDialog, type AddRoomsTarget } from "./AddRoomsDialog";
export { default as BatchDeleteDialog, type BatchDeleteTarget } from "./BatchDeleteDialog";
export { default as BedSortDialog } from "./BedSortDialog";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- 删除确认 ----------

/**
 * 删除确认：平台删除是级联的（楼栋 → 楼层 → 房间 → 床位、入住记录，并解绑设备），所以先列出会一起删掉什么。
 * 有人入住时不让删（平台会把入住记录一起删掉），要先办理退住。下面有东西时要输入名字确认。
 */
export function DeleteDialog({
  target,
  onCancel,
  onConfirm,
}: {
  target?: { title: string; name: string; tally: Tally; askName: boolean };
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setTyped(""), [target]);
  if (!target) return null;
  const t = target.tally;
  const devices = t.radars + t.bedDevices;
  const parts = [t.floors && `${t.floors} 个楼层`, t.rooms && `${t.rooms} 间房`, t.beds && `${t.beds} 张床位`].filter(Boolean);
  const blocked = t.occupied.length > 0;
  const nameOk = !target.askName || typed.trim() === target.name;

  return (
    <Modal
      open
      title={target.title}
      okText="删除"
      okButtonProps={{ danger: true, disabled: blocked || !nameOk }}
      confirmLoading={busy}
      onCancel={onCancel}
      onOk={async () => {
        setBusy(true);
        try {
          await onConfirm();
        } finally {
          setBusy(false);
        }
      }}
      destroyOnHidden
    >
      {blocked ? (
        <Alert
          type="error"
          showIcon
          message={`有 ${t.occupied.length} 位长者住在这里，不能删除`}
          description={
            <>
              {t.occupied
                .slice(0, 8)
                .map((b) => `${b.realName ?? "?"}（${b.bedName}）`)
                .join("、")}
              {t.occupied.length > 8 && ` 等`}
              。平台删除时会把入住记录一起删掉，请先办理退住。
            </>
          }
        />
      ) : (
        <div className="space-delete">
          {parts.length > 0 ? <p>会一起删除：{parts.join("、")}。</p> : <p>下面没有房间和床位。</p>}
          {devices > 0 && <p>会解绑 {devices} 台设备（设备本身保留，可以再绑到别的房间）。</p>}
          <p className="muted">平台上删除后不能恢复。</p>
          {target.askName && (
            <Input placeholder={`输入"${target.name}"确认删除`} value={typed} onChange={(e) => setTyped(e.target.value)} />
          )}
        </div>
      )}
    </Modal>
  );
}

// ---------- 新建楼栋 ----------

/** 新建楼栋：只填名称；建好后页面接着打开"加楼层" */
export function AddBuildingDialog({ open, names, onClose, onCreate }: { open: boolean; names: string[]; onClose: () => void; onCreate: (name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName("");
  }, [open]);
  const n = name.trim();
  const dup = names.includes(n);

  async function run() {
    if (!n || dup || busy) return;
    setBusy(true);
    try {
      await onCreate(n);
    } catch {
      // 页面已提示，留在对话框里可以改了再试
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title="新建楼栋" okText="新建" okButtonProps={{ disabled: !n || dup }} confirmLoading={busy} onOk={run} onCancel={onClose} destroyOnHidden>
      <Input
        autoFocus
        placeholder="楼栋名称，例如 1 号楼"
        maxLength={32}
        value={name}
        status={dup ? "warning" : undefined}
        onChange={(e) => setName(e.target.value)}
        onPressEnter={run}
      />
      <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
        {dup ? "已有同名楼栋" : "建好后接着加楼层"}
      </p>
    </Modal>
  );
}

// ---------- 批量加楼层 ----------

export function AddFloorsDialog({ building, floors, onClose, onDone }: { building?: Building; floors: Floor[]; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const top = floors.reduce((m, f) => Math.max(m, f.floorNumber ?? 0), 0);
  const [from, setFrom] = useState(top + 1);
  const [to, setTo] = useState(top + 1);
  const [fmt, setFmt] = useState<FloorFormat>("F");
  const [busy, setBusy] = useState(false);

  // 打开时：从现有最高层往上加，名称格式跟着这栋楼已有的楼层
  useEffect(() => {
    if (!building) return;
    setFrom(top + 1);
    setTo(top + 1);
    setFmt(floors.some((f) => /层$/.test(f.floorName)) ? "层" : floors.some((f) => /楼$/.test(f.floorName)) ? "楼" : "F");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [building]);

  const plan = useMemo(() => {
    const nums = new Set(floors.map((f) => f.floorNumber));
    const names = new Set(floors.map((f) => f.floorName));
    const out: { n: number; name: string; skip?: string }[] = [];
    const [a, b] = from <= to ? [from, to] : [to, from];
    for (let n = a; n <= b && out.length < 100; n++) {
      if (n === 0) continue;
      const name = floorLabel(n, fmt);
      out.push({ n, name, skip: nums.has(n) || names.has(name) ? "已有" : undefined });
    }
    return out;
  }, [floors, from, to, fmt]);
  const todo = plan.filter((p) => !p.skip);

  async function run() {
    if (!building) return;
    setBusy(true);
    let ok = 0;
    try {
      for (const p of todo) {
        await createFloor(building.id, p.name, p.n);
        ok++;
      }
      message.success(`已加 ${ok} 个楼层`);
      onDone();
    } catch (e) {
      message.error(`加到第 ${ok + 1} 个时失败：${errText(e)}`);
      if (ok) onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!building} title={`给 ${building?.buildingName ?? ""} 加楼层`} okText={`加 ${todo.length} 个楼层`} okButtonProps={{ disabled: !todo.length }} confirmLoading={busy} onOk={run} onCancel={onClose} destroyOnHidden>
      <div className="space-form">
        <label>楼层号</label>
        <Space>
          <InputNumber min={-5} max={99} value={from} onChange={(v) => v !== null && setFrom(v)} style={{ width: 80 }} />
          到
          <InputNumber min={-5} max={99} value={to} onChange={(v) => v !== null && setTo(v)} style={{ width: 80 }} />
          <span className="muted small">地下层填负数</span>
        </Space>
        <label>名称</label>
        <Segmented value={fmt} onChange={(v) => setFmt(v as FloorFormat)} options={FLOOR_FORMATS} />
        <label>预览</label>
        <div className="space-preview">
          {plan.map((p) => (
            <span key={p.n} className={p.skip ? "skip" : ""} title={p.skip}>
              {p.name}
            </span>
          ))}
        </div>
      </div>
    </Modal>
  );
}

// ---------- 从床位办入住 ----------

/** 空床上直接办入住：选一位还没入住的长者（入住状态以床位一侧为准，打开时现取长者和床位） */
export function BedCheckInDialog({ bed, place, onClose, onDone }: { bed?: { id: string; bedName: string }; place: string; onClose: () => void; onDone: (realName: string) => void }) {
  const { message } = App.useApp();
  const [list, setList] = useState<MemberRow[]>();
  const [memberId, setMemberId] = useState<string>();
  const [date, setDate] = useState<Dayjs>(() => platformWall());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!bed) return;
    setMemberId(undefined);
    setDate(platformWall());
    setList(undefined);
    let alive = true;
    Promise.all([getMembers(), getAllBeds()]).then(
      ([ms, bs]) => {
        if (!alive) return;
        const housed = new Set(bs.map((b) => b.memberId).filter(Boolean));
        // 平台记着已入住（checkType 2）的长者即使床上没有他也办不了入住，先排除
        setList(ms.filter((m) => !housed.has(m.id) && m.checkType !== 2).sort((a, b) => a.realName.localeCompare(b.realName, "zh-CN")));
      },
      (e) => alive && message.error(`读取长者失败：${errText(e)}`),
    );
    return () => {
      alive = false;
    };
  }, [bed, message]);

  async function run() {
    if (!bed || !memberId) return;
    setBusy(true);
    try {
      await checkIn(memberId, bed.id, date.format("YYYY-MM-DD"));
      message.success("已办理入住");
      await syncAfter(message, { bedIds: [bed.id] });
      onDone(list?.find((m) => m.id === memberId)?.realName ?? "");
    } catch (e) {
      message.error(`入住失败：${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!bed} title={`办理入住：${place} › ${bed?.bedName ?? ""}`} okText="入住" okButtonProps={{ disabled: !memberId }} confirmLoading={busy} onOk={run} onCancel={onClose} destroyOnHidden>
      <div className="space-form">
        <label>长者</label>
        <Select
          showSearch
          autoFocus
          loading={!list}
          optionFilterProp="label"
          placeholder="选一位还没入住的长者"
          value={memberId}
          onChange={setMemberId}
          notFoundContent={list ? "没有未入住的长者，先到长者页新建" : <Spin size="small" />}
          options={list?.map((m) => ({ value: m.id, label: [m.realName, m.age ? `${m.age} 岁` : "", m.phoneNumber].filter(Boolean).join(" · ") }))}
        />
        <label>入住日期</label>
        <PlatformDatePicker value={date} onChange={(d) => d && setDate(d)} allowClear={false} />
      </div>
    </Modal>
  );
}

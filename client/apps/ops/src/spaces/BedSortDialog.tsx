import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Empty, Input, InputNumber, Modal, Progress, Segmented, Select, Space, Tag, Tooltip } from "antd";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DownOutlined,
  HolderOutlined,
  RedoOutlined,
  RightOutlined,
  SearchOutlined,
  UndoOutlined,
  VerticalAlignBottomOutlined,
  VerticalAlignTopOutlined,
} from "@ant-design/icons";
import { getBed, getSpaces, putBed, updateRoom, type BedRecord, type BedRow } from "../api/space";
import { pool } from "../scenes/plan";
import {
  analyzeCurrentOrder,
  buildWritePlan,
  collectScopeBeds,
  computeDrafts,
  groupBedsByRoom,
  moveRoomBlock,
  moveSingleBed,
  sortBedsByPreset,
  stepBedInRoom,
  stepRoomBlock,
  stepSingleBed,
  suggestStartNumber,
  validateDrafts,
  type BedDraft,
  type BedWriteOp,
  type NumberMode,
  type SortableBed,
  type SortPreset,
  type SortScope,
} from "./bedSort";
import type { SpaceIndex } from "./model";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type ViewMode = "rooms" | "beds";

interface RunFailure {
  key: string;
  label: string;
  error: string;
}

interface RunState {
  phase: string;
  done: number;
  total: number;
  running: boolean;
  updatedBeds: number;
  updatedRooms: number;
  failures: RunFailure[];
}

const VIEW_OPTIONS: { value: ViewMode; label: string }[] = [
  { value: "rooms", label: "按房间排" },
  { value: "beds", label: "按床位排" },
];

const NUMBER_MODE_OPTIONS: { value: NumberMode; label: string }[] = [
  { value: "seq", label: "连续顺编" },
  { value: "room", label: "按房号编" },
  { value: "manual", label: "手动微调" },
];

const STEP_OPTIONS = [
  { value: 1, label: "连续 (+1)" },
  { value: 10, label: "留间隔 (+10)" },
];

function fmtBedNum(n?: number | null) {
  return n === undefined || n === null ? "无" : String(n);
}

function summarizeNumbers(nums: (number | undefined | null)[]) {
  const valid = nums.filter((n): n is number => n !== undefined && n !== null);
  if (valid.length === 0) return "未填";
  if (valid.length === 1) return String(valid[0]);
  const allValid = valid.length === nums.length;
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const contiguous = allValid && valid.every((n, i) => i === 0 || n === valid[i - 1]! + 1);
  if (contiguous) return `${min}～${max}`;
  if (valid.length <= 3 && allValid) return valid.join("、");
  return `${min}～${max}${allValid ? "" : `（${nums.length - valid.length} 未填）`}`;
}

/**
 * 实时监护排序（床位号快速重排）弹窗：
 * - 平台「实时监护」按 focusLevel 降序 → bedNumber（数字升序，全局生效）→ bed.sortOrder 升序排列。
 * - 支持全机构 / 单栋楼 / 单楼层范围，一键按自然顺序顺排或按房间/按床位拖拽调序，并支持连续顺编、按房号编或手动微调。
 * - 写入时自动按楼层做两阶段避让，彻底避免「当前楼层床位号已存在」冲突，同时保留床位的病区、平面图区域、备注等原字段。
 */
export default function BedSortDialog({
  open,
  initialScope,
  ix,
  allBeds,
  onClose,
  onDone,
}: {
  open: boolean;
  initialScope: SortScope;
  ix: SpaceIndex;
  allBeds: BedRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { message } = App.useApp();
  const [scope, setScope] = useState<SortScope>(initialScope);
  const [view, setView] = useState<ViewMode>("rooms");
  const [numMode, setNumMode] = useState<NumberMode>("seq");
  const [startNum, setStartNum] = useState(1);
  const [step, setStep] = useState(1);
  const [syncRoomSort, setSyncRoomSort] = useState(false);
  const [q, setQ] = useState("");
  const [ordered, setOrdered] = useState<SortableBed[]>([]);
  const [manualOverrides, setManualOverrides] = useState<Record<string, number | undefined>>({});
  const [expandedRooms, setExpandedRooms] = useState<Set<string>>(new Set());
  const [dragKey, setDragKey] = useState<string>();
  const [runState, setRunState] = useState<RunState>();

  // 缓存上次加载的最新全量床位，失败重试时用最新数据重新生成无冲突计划
  const latestBedsRef = useRef<BedRow[]>(allBeds);
  latestBedsRef.current = allBeds;

  const scopeKey = scope.kind === "all" ? "all" : scope.kind === "building" ? `b:${scope.buildingId}` : `f:${scope.floorId}`;

  // 打开弹窗时重置为入口对应的范围
  useEffect(() => {
    if (!open) {
      setRunState(undefined);
      setDragKey(undefined);
      return;
    }
    setScope(initialScope);
    setView("rooms");
    setNumMode("seq");
    setStep(1);
    setSyncRoomSort(false);
    setQ("");
    setExpandedRooms(new Set());
    setRunState(undefined);
  }, [open, initialScope]);

  // 范围变化时，重新收集床位，默认按「低层→高层自然顺序」排好，并推荐不撞号的起始号
  useEffect(() => {
    if (!open) return;
    const raw = collectScopeBeds(ix, allBeds, scope);
    setOrdered(sortBedsByPreset(raw, "natural-asc"));
    setManualOverrides({});
    setStartNum(suggestStartNumber(scope, raw, allBeds, ix));
    setExpandedRooms(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scopeKey]);

  const diagnostics = useMemo(() => analyzeCurrentOrder(ordered, allBeds, ix), [ordered, allBeds, ix]);

  const drafts = useMemo(
    () => computeDrafts(ordered, { mode: numMode, start: startNum, step, manualOverrides }),
    [ordered, numMode, startNum, step, manualOverrides],
  );
  const draftByBedId = useMemo(() => new Map(drafts.map((d) => [d.item.bed.id, d])), [drafts]);

  const validation = useMemo(() => validateDrafts(drafts, allBeds, ix), [drafts, allBeds, ix]);
  const errorByBedId = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const e of validation.errors) {
      const arr = m.get(e.bedId);
      if (arr) arr.push(e.message);
      else m.set(e.bedId, [e.message]);
    }
    return m;
  }, [validation.errors]);

  const writePlan = useMemo(() => buildWritePlan(drafts, allBeds, ix), [drafts, allBeds, ix]);
  const roomGroups = useMemo(() => groupBedsByRoom(ordered), [ordered]);

  // 房间排序值变更计划（按楼层内房间顺序赋 1, 2, 3...）
  const roomSortUpdates = useMemo(() => {
    if (!syncRoomSort) return [];
    const byFloor = new Map<string, number>();
    const out: { id: string; name: string; sortOrder: number }[] = [];
    for (const g of roomGroups) {
      const fid = g.room.floorId ?? "";
      const next = (byFloor.get(fid) ?? 0) + 1;
      byFloor.set(fid, next);
      if ((g.room.sortOrder ?? 0) !== next) out.push({ id: g.room.id, name: g.room.roomName, sortOrder: next });
    }
    return out;
  }, [roomGroups, syncRoomSort]);

  const overrideCount = Object.keys(manualOverrides).length;
  const occupiedCount = useMemo(() => ordered.filter((x) => x.occupied).length, [ordered]);
  const hasAnyChange = writePlan.changedCount > 0 || roomSortUpdates.length > 0;

  // 筛选仅影响显示，不影响编号计算
  const kw = q.trim().toLowerCase();
  const visibleRooms = useMemo(() => {
    if (!kw) return roomGroups;
    return roomGroups.filter((g) => {
      if ([g.room.roomName, g.place].some((s) => s.toLowerCase().includes(kw))) return true;
      return g.beds.some((b) => [b.bed.bedName, b.bed.realName, fmtBedNum(b.bed.bedNumber)].some((s) => s?.toLowerCase().includes(kw)));
    });
  }, [roomGroups, kw]);

  const visibleDrafts = useMemo(() => {
    if (!kw) return drafts;
    return drafts.filter((d) =>
      [d.item.room.roomName, d.item.place, d.item.bed.bedName, d.item.bed.realName, fmtBedNum(d.item.bed.bedNumber), fmtBedNum(d.targetBedNumber)].some((s) =>
        s?.toLowerCase().includes(kw),
      ),
    );
  }, [drafts, kw]);

  // 范围切换辅助数据
  const buildingsWithBeds = useMemo(() => {
    const has = new Set(allBeds.map((b) => b.buildingId ?? ix.room.get(b.roomId)?.buildingId).filter(Boolean));
    return ix.buildings.filter((b) => has.has(b.id));
  }, [ix, allBeds]);

  const curBuildingId = scope.kind === "all" ? undefined : scope.buildingId;
  const curBuildingFloors = useMemo(() => (curBuildingId ? ix.floorsOf.get(curBuildingId) ?? [] : []), [ix, curBuildingId]);

  function changeScopeKind(kind: SortScope["kind"]) {
    if (kind === "all") {
      setScope({ kind: "all" });
      return;
    }
    const b = (curBuildingId && ix.building.get(curBuildingId)) ?? buildingsWithBeds[0] ?? ix.buildings[0];
    if (!b) return;
    if (kind === "building") {
      setScope({ kind: "building", buildingId: b.id });
      return;
    }
    const fls = ix.floorsOf.get(b.id) ?? [];
    const f = fls[0];
    if (f) setScope({ kind: "floor", buildingId: b.id, floorId: f.id });
    else setScope({ kind: "building", buildingId: b.id });
  }

  function applyPreset(preset: SortPreset) {
    setOrdered((cur) => sortBedsByPreset(cur, preset));
    if (preset === "platform") {
      setManualOverrides({});
    }
  }

  /** 手动拖动或点上下移动时：若当前在「按房号编」或「手动微调」，自动切回「连续顺编」使新顺序立即生效 */
  function ensureOrderDrivesNumbers() {
    if (numMode !== "seq") {
      setNumMode("seq");
      setManualOverrides({});
      message.info("已切为「连续顺编」，使拖动后的顺序直接生效");
    }
  }

  function onStepRoom(roomId: string, delta: number) {
    ensureOrderDrivesNumbers();
    setOrdered((cur) => stepRoomBlock(cur, roomId, delta));
  }

  function onStepBed(bedId: string, delta: number) {
    ensureOrderDrivesNumbers();
    setOrdered((cur) => stepSingleBed(cur, bedId, delta));
  }

  function onStepBedInRoom(roomId: string, bedId: string, delta: number) {
    ensureOrderDrivesNumbers();
    setOrdered((cur) => stepBedInRoom(cur, roomId, bedId, delta));
  }

  function setBedManualNumber(bedId: string, val: number | null) {
    setManualOverrides((prev) => ({ ...prev, [bedId]: val === null ? undefined : Math.trunc(val) }));
  }

  function toggleExpand(roomId: string) {
    setExpandedRooms((prev) => {
      const next = new Set(prev);
      if (next.has(roomId)) next.delete(roomId);
      else next.add(roomId);
      return next;
    });
  }

  // ---------- 执行写入（两阶段避让 + 保留完整床位字段 + 支持自愈重试） ----------

  async function executeWrite(isRetry = false) {
    if (validation.errors.length > 0) return;

    // 重试时先从平台重取最新床位号，自动适应上一轮已完成的部分避让/写入
    let baseAllBeds = latestBedsRef.current;
    let planDrafts = drafts;
    if (isRetry) {
      setRunState({ phase: "重新核对平台当前床位状态…", done: 0, total: 1, running: true, updatedBeds: 0, updatedRooms: 0, failures: [] });
      try {
        const fresh = await getSpaces();
        baseAllBeds = fresh.beds;
        latestBedsRef.current = fresh.beds;
        const freshById = new Map(fresh.beds.map((b) => [b.id, b]));
        planDrafts = drafts.map((d) => {
          const latest = freshById.get(d.item.bed.id);
          return latest ? { ...d, item: { ...d.item, bed: latest } } : d;
        });
      } catch (e) {
        setRunState({
          phase: "读取平台床位失败",
          done: 0,
          total: 1,
          running: false,
          updatedBeds: 0,
          updatedRooms: 0,
          failures: [{ key: "reload", label: "读取床位列表", error: errText(e) }],
        });
        return;
      }
    }

    const plan = buildWritePlan(planDrafts, baseAllBeds, ix);
    const roomTasks = syncRoomSort ? roomSortUpdates : [];
    const totalOps = plan.phase2.length + plan.phase1.length + plan.phase2.length + roomTasks.length;
    if (totalOps === 0) {
      setRunState({ phase: "已全部完成", done: 1, total: 1, running: false, updatedBeds: 0, updatedRooms: 0, failures: [] });
      onDone();
      return;
    }

    let done = 0;
    let updatedBeds = 0;
    let updatedRooms = 0;
    const failures: RunFailure[] = [];
    const pushProgress = (phase: string) =>
      setRunState({ phase, done, total: Math.max(1, totalOps), running: true, updatedBeds, updatedRooms, failures: [...failures] });

    pushProgress("读取床位完整信息（保留病区与平面图绑定）…");

    // 1. 读取每张要改床位的完整记录（只读一次，阶段 1 和阶段 2 复用）
    const recMap = new Map<string, BedRecord>();
    const failedReadFloors = new Set<string>();
    await pool(plan.phase2, 4, async (op) => {
      try {
        recMap.set(op.bedId, await getBed(op.bedId));
      } catch (e) {
        failures.push({ key: `get:${op.bedId}`, label: `${op.roomName} · ${op.bedName}`, error: `读取失败：${errText(e)}` });
        failedReadFloors.add(op.floorId);
      }
      done++;
      pushProgress("读取床位完整信息…");
    });

    // 2. 阶段 1：避让同楼层冲突床位号（挪到高位临时号）
    const failedParkFloors = new Set<string>(failedReadFloors);
    if (plan.phase1.length > 0) {
      pushProgress(`阶段 1/2：避让同楼层冲突床位号（${plan.phase1.length} 张）…`);
      await pool(plan.phase1, 4, async (op: BedWriteOp) => {
        if (failedParkFloors.has(op.floorId)) {
          done++;
          pushProgress("阶段 1/2：避让同楼层冲突床位号…");
          return;
        }
        const rec = recMap.get(op.bedId);
        if (!rec) {
          failedParkFloors.add(op.floorId);
          done++;
          return;
        }
        try {
          await putBed({ ...rec, bedNumber: op.bedNumber });
        } catch (e) {
          failedParkFloors.add(op.floorId);
          failures.push({ key: `p1:${op.bedId}`, label: `${op.roomName} · ${op.bedName}`, error: `避让临时号失败：${errText(e)}` });
        }
        done++;
        pushProgress("阶段 1/2：避让同楼层冲突床位号…");
      });
    }

    // 3. 阶段 2：写入最终床位号和排序值
    if (plan.phase2.length > 0) {
      pushProgress(plan.phase1.length > 0 ? "阶段 2/2：写入目标床位号与排序…" : "正在写入新床位号与排序…");
      await pool(plan.phase2, 4, async (op: BedWriteOp) => {
        if (failedParkFloors.has(op.floorId)) {
          if (!failures.some((f) => f.key.endsWith(`:${op.bedId}`))) {
            failures.push({ key: `skip:${op.bedId}`, label: `${op.roomName} · ${op.bedName}`, error: "同楼层前置步骤失败，已跳过以防冲突" });
          }
          done++;
          pushProgress("正在写入目标床位号与排序…");
          return;
        }
        const rec = recMap.get(op.bedId);
        if (!rec) {
          done++;
          return;
        }
        try {
          const payload: BedRecord = { ...rec, sortOrder: op.sortOrder };
          if (op.bedNumber !== undefined) payload.bedNumber = op.bedNumber;
          await putBed(payload);
          updatedBeds++;
        } catch (e) {
          failures.push({ key: `p2:${op.bedId}`, label: `${op.roomName} · ${op.bedName}`, error: errText(e) });
        }
        done++;
        pushProgress("正在写入目标床位号与排序…");
      });
    }

    // 4. 可选：同步更新房间排序值
    if (roomTasks.length > 0) {
      pushProgress("同步房间排序值…");
      await pool(roomTasks, 4, async (r) => {
        try {
          await updateRoom(r.id, { sortOrder: r.sortOrder });
          updatedRooms++;
        } catch (e) {
          failures.push({ key: `room:${r.id}`, label: `房间 ${r.name}`, error: errText(e) });
        }
        done++;
        pushProgress("同步房间排序值…");
      });
    }

    setRunState({
      phase: failures.length ? "部分保存失败" : "排序保存完成",
      done: totalOps,
      total: Math.max(1, totalOps),
      running: false,
      updatedBeds,
      updatedRooms,
      failures,
    });
    if (updatedBeds > 0 || updatedRooms > 0) onDone();
  }

  const running = runState?.running ?? false;

  const diagnosticParts = useMemo(() => {
    const parts: string[] = [];
    if (diagnostics.zeroNumbered > 0) parts.push(`${diagnostics.zeroNumbered} 张床位号为 0（实时监护卡片名称后会多显示一个 "0"）`);
    if (diagnostics.unnumbered > 0) parts.push(`${diagnostics.unnumbered} 张未填床位号（会排在有号床位前面）`);
    if (diagnostics.crossFloorDuplicates.length > 0) {
      const sample = diagnostics.crossFloorDuplicates.slice(0, 6).join("、");
      parts.push(
        `${diagnostics.crossFloorDuplicates.length} 个跨楼层重号（${sample}${diagnostics.crossFloorDuplicates.length > 6 ? " 等" : ""}，全机构视图下会跨楼层穿插）`,
      );
    }
    if (diagnostics.splitRooms > 0) parts.push(`${diagnostics.splitRooms} 间房的床位当前顺序被打散`);
    return parts;
  }, [diagnostics]);

  const footer = runState ? (
    <div className="space-modal-foot">
      <span className="muted small">
        {running
          ? runState.phase
          : runState.failures.length
            ? `已更新 ${runState.updatedBeds} 张床位，${runState.failures.length} 项失败`
            : `已更新 ${runState.updatedBeds} 张床位${runState.updatedRooms ? `、${runState.updatedRooms} 间房` : ""}`}
      </span>
      <Space>
        {!running && runState.failures.length > 0 && (
          <Button icon={<RedoOutlined />} onClick={() => executeWrite(true)}>
            重试失败 ({runState.failures.length})
          </Button>
        )}
        <Button type="primary" loading={running} onClick={onClose}>
          {running ? "保存中…" : "完成"}
        </Button>
      </Space>
    </div>
  ) : (
    <div className="space-modal-foot">
      <div className="bsort-foot-left">
        <Tooltip title="同时把当前房间顺序写入平台 room.sortOrder，让运维端「楼宇管理」「房间诊断」也按此顺序排列">
          <Checkbox checked={syncRoomSort} onChange={(e) => setSyncRoomSort(e.target.checked)}>
            同步房间排序值
          </Checkbox>
        </Tooltip>
        <span className="muted small">
          {hasAnyChange ? (
            <>
              将更新 <b>{writePlan.changedCount}</b> 张床
              {writePlan.phase1.length > 0 ? `（自动避让 ${writePlan.phase1.length} 处同楼层冲突）` : ""}
              {roomSortUpdates.length > 0 ? `、${roomSortUpdates.length} 间房` : ""}
            </>
          ) : (
            "没有需要修改的床位"
          )}
        </span>
      </div>
      <Space>
        <Button onClick={onClose}>取消</Button>
        <Button type="primary" disabled={!hasAnyChange || validation.errors.length > 0} onClick={() => executeWrite(false)}>
          应用排序{writePlan.changedCount > 0 ? `（${writePlan.changedCount} 张床）` : ""}
        </Button>
      </Space>
    </div>
  );

  return (
    <Modal
      open={open}
      width={860}
      title="实时监护排序（床位号快速重排）"
      closable={!running}
      maskClosable={!running}
      onCancel={() => !running && onClose()}
      footer={footer}
      styles={{ body: { maxHeight: "74vh", display: "flex", flexDirection: "column", gap: 10, overflow: "hidden" } }}
      destroyOnHidden
    >
      {runState ? (
        <div className="space-form">
          <Progress
            className="space-span"
            percent={Math.round((runState.done / Math.max(1, runState.total)) * 100)}
            status={runState.running ? "active" : runState.failures.length ? "exception" : "success"}
          />
          <div className="muted space-span">{runState.phase}</div>
          {!runState.running && runState.failures.length === 0 && (
            <Alert
              className="space-span"
              type="success"
              showIcon
              message={`已更新 ${runState.updatedBeds} 张床位${runState.updatedRooms ? `、${runState.updatedRooms} 间房` : ""}`}
              description="平台「实时监护」页面刷新后即按新的床位号顺序展示（设为「重点关注」的长者仍会固定排在最前面）。"
            />
          )}
          {!runState.running && runState.failures.length > 0 && (
            <Alert
              className="space-span"
              type="error"
              showIcon
              message={`有 ${runState.failures.length} 项保存失败，可点击下方「重试失败」继续`}
              description={
                <ul className="space-fails">
                  {runState.failures.map((f) => (
                    <li key={f.key}>
                      <b>{f.label}</b>：{f.error}
                    </li>
                  ))}
                </ul>
              }
            />
          )}
        </div>
      ) : (
        <>
          {/* 范围栏 */}
          <div className="space-target-bar">
            <span className="muted small">排序范围</span>
            <Segmented
              size="small"
              value={scope.kind}
              onChange={(v) => changeScopeKind(v as SortScope["kind"])}
              options={[
                { value: "all", label: "全机构" },
                { value: "building", label: "单栋楼", disabled: ix.buildings.length === 0 },
                { value: "floor", label: "单楼层", disabled: ix.floor.size === 0 },
              ]}
            />
            {scope.kind !== "all" && (
              <Select
                size="small"
                style={{ minWidth: 132 }}
                value={scope.buildingId}
                onChange={(buildingId) => {
                  if (scope.kind === "building") {
                    setScope({ kind: "building", buildingId });
                  } else {
                    const f = (ix.floorsOf.get(buildingId) ?? [])[0];
                    setScope(f ? { kind: "floor", buildingId, floorId: f.id } : { kind: "building", buildingId });
                  }
                }}
                options={ix.buildings.map((b) => ({ value: b.id, label: b.buildingName }))}
              />
            )}
            {scope.kind === "floor" && (
              <>
                <span className="muted">›</span>
                <Select
                  size="small"
                  style={{ minWidth: 120 }}
                  value={scope.floorId}
                  onChange={(floorId) => setScope({ kind: "floor", buildingId: scope.buildingId, floorId })}
                  options={curBuildingFloors.map((f) => ({ value: f.id, label: f.floorName }))}
                />
              </>
            )}
            <span className="grow" />
            <span className="muted small">
              {roomGroups.length} 间房 · {ordered.length} 张床 · {occupiedCount} 人入住
            </span>
          </div>

          {/* 平台规则说明 + 当前问题诊断 */}
          <div className="bsort-note small">
            <span>
              平台「实时监护」按 <b>重点关注 → 床位号（数字升序，跨楼层全局生效）→ 床位排序值</b> 排序；床位号 &gt; 0 时卡片标题会显示为「床位号 + 床」。
            </span>
            {diagnosticParts.length > 0 && <div className="warn-text">当前检测到：{diagnosticParts.join("；")}。</div>}
          </div>

          {/* 快捷排序 & 编号规则 */}
          <div className="bsort-controls">
            <div className="bsort-ctrl-row">
              <span className="muted small bsort-lbl">一键顺排</span>
              <Space size={6} wrap>
                <Button size="small" onClick={() => applyPreset("natural-asc")}>
                  低层→高层
                </Button>
                <Button size="small" onClick={() => applyPreset("natural-desc")}>
                  高层→低层
                </Button>
                <Button size="small" onClick={() => applyPreset("room-only")}>
                  按房号自然排
                </Button>
                <Button size="small" onClick={() => applyPreset("platform")}>
                  按平台现序
                </Button>
              </Space>
              <span className="grow" />
              <Segmented size="small" value={view} onChange={(v) => setView(v as ViewMode)} options={VIEW_OPTIONS} />
            </div>

            <div className="bsort-ctrl-row">
              <span className="muted small bsort-lbl">编号方式</span>
              <Segmented
                size="small"
                value={numMode}
                onChange={(v) => {
                  const next = v as NumberMode;
                  setNumMode(next);
                  setManualOverrides({});
                  if (next === "manual") setView("beds");
                  else if (next === "room") setOrdered((cur) => sortBedsByPreset(cur, "room-only"));
                }}
                options={NUMBER_MODE_OPTIONS}
              />
              {numMode === "seq" && (
                <Space size={6} wrap>
                  <span className="muted small">起始号</span>
                  <InputNumber
                    size="small"
                    min={1}
                    max={999999}
                    precision={0}
                    style={{ width: 82 }}
                    value={startNum}
                    onChange={(v) => v !== null && setStartNum(v)}
                  />
                  {startNum !== 1 && (
                    <button type="button" className="space-link-btn small" onClick={() => setStartNum(1)}>
                      从 1 起
                    </button>
                  )}
                  <Select size="small" style={{ width: 108 }} value={step} onChange={setStep} options={STEP_OPTIONS} />
                </Space>
              )}
              {numMode === "room" && (
                <span className="muted small">提取房号数字（多床房加床序，如 301-1床 → 3011），重号或无数字自动顺延</span>
              )}
              {numMode === "manual" && <span className="muted small">保留原床位号，只修改你手填了新号的床位</span>}
              <span className="grow" />
              {overrideCount > 0 && (
                <Button size="small" type="link" icon={<UndoOutlined />} onClick={() => setManualOverrides({})}>
                  清除手改 ({overrideCount})
                </Button>
              )}
              <Input
                size="small"
                allowClear
                style={{ width: 168 }}
                prefix={<SearchOutlined style={{ color: "#8A8FA8" }} />}
                placeholder="筛选房间 / 床位 / 长者"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          </div>

          {/* 校验错误 / 跨楼层重号提醒 */}
          {validation.errors.length > 0 && (
            <Alert
              type="error"
              showIcon
              message={`有 ${validation.errors.length} 处床位号冲突或非法，请先修改后再保存`}
              description={validation.errors
                .slice(0, 4)
                .map((e) => {
                  const d = draftByBedId.get(e.bedId);
                  return `${d ? `${d.item.room.roomName}·${d.item.bed.bedName}` : e.bedId}：${e.message}`;
                })
                .join("；")}
            />
          )}
          {validation.errors.length === 0 && validation.warnings.length > 0 && (
            <Alert type="warning" showIcon message={validation.warnings[0]} />
          )}

          {/* 排序列表区 */}
          <div className="bsort-list">
            {ordered.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前范围内没有床位" style={{ margin: "40px 0" }} />
            ) : view === "rooms" ? (
              visibleRooms.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的房间或床位" style={{ margin: "40px 0" }} />
              ) : (
                <div className="bsort-rows">
                  {visibleRooms.map((g) => {
                    const roomIdx = roomGroups.findIndex((x) => x.room.id === g.room.id);
                    const gDrafts = g.beds.map((b) => draftByBedId.get(b.bed.id)!);
                    const curNums = g.beds.map((b) => b.bed.bedNumber);
                    const tgtNums = gDrafts.map((d) => d.targetBedNumber);
                    const changed = gDrafts.some((d) => d.targetBedNumber !== d.item.bed.bedNumber);
                    const hasErr = g.beds.some((b) => errorByBedId.has(b.bed.id));
                    const hasZero = g.beds.some((b) => b.bed.bedNumber === 0);
                    const occ = g.beds.filter((b) => b.occupied).length;
                    const expanded = expandedRooms.has(g.room.id);
                    const canDrag = !kw;
                    return (
                      <div key={g.room.id} className={`bsort-room-wrap${hasErr ? " err" : changed ? " mod" : ""}`}>
                        <div
                          className={`bsort-row${dragKey === g.room.id ? " dragging" : ""}`}
                          draggable={canDrag}
                          onDragStart={() => {
                            ensureOrderDrivesNumbers();
                            setDragKey(g.room.id);
                          }}
                          onDragOver={(e) => {
                            if (!canDrag || !dragKey || dragKey === g.room.id) return;
                            e.preventDefault();
                            setOrdered((cur) => moveRoomBlock(cur, dragKey, g.room.id));
                          }}
                          onDragEnd={() => setDragKey(undefined)}
                        >
                          <span className={`bsort-handle${canDrag ? "" : " off"}`} title={canDrag ? "拖动调整房间顺序" : "清空筛选后可拖动"}>
                            <HolderOutlined />
                          </span>
                          <span className="bsort-idx mono">#{roomIdx + 1}</span>
                          {g.beds.length > 1 ? (
                            <button type="button" className="bsort-exp" onClick={() => toggleExpand(g.room.id)} title={expanded ? "收起床位" : "展开调整房内床位"}>
                              {expanded ? <DownOutlined /> : <RightOutlined />}
                            </button>
                          ) : (
                            <span className="bsort-exp-gap" />
                          )}
                          <div className="bsort-main">
                            <span className="bsort-name">
                              <b>{g.room.roomName}</b>
                              {g.place && <small className="muted">{g.place}</small>}
                            </span>
                            <span className="bsort-meta small muted">
                              {g.beds.length} 床{occ > 0 ? ` · ${occ} 人在住` : ""}
                              {g.beds.length === 1 && g.beds[0]!.bed.realName ? `（${g.beds[0]!.bed.realName}）` : ""}
                            </span>
                          </div>
                          <div className="bsort-nums mono">
                            <span className={hasZero ? "warn-text" : "muted"}>{summarizeNumbers(curNums)}</span>
                            <span className="muted">→</span>
                            <b className={hasErr ? "err-text" : changed ? "bsort-new" : ""}>{summarizeNumbers(tgtNums)}</b>
                          </div>
                          <div className="bsort-ops">
                            <Tooltip title="移到最前">
                              <Button
                                type="text"
                                size="small"
                                icon={<VerticalAlignTopOutlined />}
                                disabled={roomIdx === 0}
                                onClick={() => onStepRoom(g.room.id, -Infinity)}
                              />
                            </Tooltip>
                            <Tooltip title="上移">
                              <Button type="text" size="small" icon={<ArrowUpOutlined />} disabled={roomIdx === 0} onClick={() => onStepRoom(g.room.id, -1)} />
                            </Tooltip>
                            <Tooltip title="下移">
                              <Button
                                type="text"
                                size="small"
                                icon={<ArrowDownOutlined />}
                                disabled={roomIdx === roomGroups.length - 1}
                                onClick={() => onStepRoom(g.room.id, 1)}
                              />
                            </Tooltip>
                            <Tooltip title="移到最后">
                              <Button
                                type="text"
                                size="small"
                                icon={<VerticalAlignBottomOutlined />}
                                disabled={roomIdx === roomGroups.length - 1}
                                onClick={() => onStepRoom(g.room.id, Infinity)}
                              />
                            </Tooltip>
                          </div>
                        </div>

                        {expanded && (
                          <div className="bsort-sub">
                            {gDrafts.map((d, bi) => {
                              const errs = errorByBedId.get(d.item.bed.id);
                              return (
                                <div key={d.item.bed.id} className="bsort-sub-row">
                                  <span className="bsort-sub-name">
                                    {d.item.bed.bedName}
                                    {d.item.bed.realName && <span className="space-who">{d.item.bed.realName}</span>}
                                  </span>
                                  <span className="muted small mono">原 {fmtBedNum(d.item.bed.bedNumber)}</span>
                                  <span className="muted small">→</span>
                                  <Tooltip title={errs?.join("；")}>
                                    <InputNumber
                                      size="small"
                                      min={1}
                                      max={999999}
                                      precision={0}
                                      style={{ width: 84 }}
                                      status={errs ? "error" : undefined}
                                      placeholder="空"
                                      value={d.targetBedNumber ?? null}
                                      onChange={(v) => setBedManualNumber(d.item.bed.id, v)}
                                    />
                                  </Tooltip>
                                  <span className="bsort-ops">
                                    <Button
                                      type="text"
                                      size="small"
                                      icon={<ArrowUpOutlined />}
                                      disabled={bi === 0}
                                      onClick={() => onStepBedInRoom(g.room.id, d.item.bed.id, -1)}
                                    />
                                    <Button
                                      type="text"
                                      size="small"
                                      icon={<ArrowDownOutlined />}
                                      disabled={bi === gDrafts.length - 1}
                                      onClick={() => onStepBedInRoom(g.room.id, d.item.bed.id, 1)}
                                    />
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )
            ) : visibleDrafts.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的床位" style={{ margin: "40px 0" }} />
            ) : (
              <div className="bsort-rows">
                <div className="bsort-bed-head muted small">
                  <span />
                  <span>序</span>
                  <span>房间 · 床位</span>
                  <span>状态</span>
                  <span>原床位号</span>
                  <span>新床位号</span>
                  <span>实时监护显示</span>
                  <span>调序</span>
                </div>
                {visibleDrafts.map((d: BedDraft) => {
                  const idx = drafts.findIndex((x) => x.item.bed.id === d.item.bed.id);
                  const errs = errorByBedId.get(d.item.bed.id);
                  const changed = d.targetBedNumber !== d.item.bed.bedNumber;
                  const preview = d.targetBedNumber && d.targetBedNumber > 0 ? `${d.targetBedNumber}床` : d.item.bed.bedName;
                  const canDrag = !kw;
                  return (
                    <div
                      key={d.item.bed.id}
                      className={`bsort-bed-row${errs ? " err" : changed ? " mod" : ""}${dragKey === d.item.bed.id ? " dragging" : ""}`}
                      draggable={canDrag}
                      onDragStart={() => {
                        ensureOrderDrivesNumbers();
                        setDragKey(d.item.bed.id);
                      }}
                      onDragOver={(e) => {
                        if (!canDrag || !dragKey || dragKey === d.item.bed.id) return;
                        e.preventDefault();
                        setOrdered((cur) => moveSingleBed(cur, dragKey, d.item.bed.id));
                      }}
                      onDragEnd={() => setDragKey(undefined)}
                    >
                      <span className={`bsort-handle${canDrag ? "" : " off"}`} title={canDrag ? "拖动调整床位顺序" : "清空筛选后可拖动"}>
                        <HolderOutlined />
                      </span>
                      <span className="bsort-idx mono">#{idx + 1}</span>
                      <div className="bsort-bed-info">
                        <b>{d.item.room.roomName}</b>
                        <span className="muted">·</span>
                        <span>{d.item.bed.bedName}</span>
                        {d.item.place && <small className="muted">{d.item.place}</small>}
                      </div>
                      <span>
                        {d.item.occupied ? (
                          <span className="space-who">{d.item.bed.realName ?? "已入住"}</span>
                        ) : (
                          <span className="muted small">空闲</span>
                        )}
                      </span>
                      <span className={`mono ${d.item.bed.bedNumber === 0 ? "warn-text" : "muted"}`}>{fmtBedNum(d.item.bed.bedNumber)}</span>
                      <span className="bsort-bed-input">
                        <Tooltip title={errs?.join("；") ?? (d.fallback ? "房号无数字或重号，已自动顺延，可手改" : undefined)}>
                          <InputNumber
                            size="small"
                            min={1}
                            max={999999}
                            precision={0}
                            style={{ width: 84 }}
                            status={errs ? "error" : undefined}
                            placeholder="空"
                            value={d.targetBedNumber ?? null}
                            onChange={(v) => setBedManualNumber(d.item.bed.id, v)}
                          />
                        </Tooltip>
                        {d.fallback && !errs && (
                          <Tag color="gold" style={{ margin: 0, fontSize: 11, lineHeight: "18px", padding: "0 4px" }}>
                            顺延
                          </Tag>
                        )}
                      </span>
                      <span className="small bsort-preview" title={preview}>
                        {preview}
                      </span>
                      <span className="bsort-ops">
                        <Tooltip title="移到最前">
                          <Button
                            type="text"
                            size="small"
                            icon={<VerticalAlignTopOutlined />}
                            disabled={idx === 0}
                            onClick={() => onStepBed(d.item.bed.id, -Infinity)}
                          />
                        </Tooltip>
                        <Tooltip title="上移">
                          <Button type="text" size="small" icon={<ArrowUpOutlined />} disabled={idx === 0} onClick={() => onStepBed(d.item.bed.id, -1)} />
                        </Tooltip>
                        <Tooltip title="下移">
                          <Button
                            type="text"
                            size="small"
                            icon={<ArrowDownOutlined />}
                            disabled={idx === drafts.length - 1}
                            onClick={() => onStepBed(d.item.bed.id, 1)}
                          />
                        </Tooltip>
                        <Tooltip title="移到最后">
                          <Button
                            type="text"
                            size="small"
                            icon={<VerticalAlignBottomOutlined />}
                            disabled={idx === drafts.length - 1}
                            onClick={() => onStepBed(d.item.bed.id, Infinity)}
                          />
                        </Tooltip>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}

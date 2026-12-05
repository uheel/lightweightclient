import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Input, InputNumber, Modal, Progress, Segmented, Select, Space, Spin, Tooltip } from "antd";
import { CopyOutlined, DeleteOutlined, PlusOutlined, RedoOutlined, UndoOutlined } from "@ant-design/icons";
import { session } from "@radar/core";
import { getRoomDesign, radarElements, roomSize, type Room, type RoomDesign } from "../api/room";
import { createRoom, type Building, type Floor } from "../api/space";
import { pool } from "../scenes/plan";
import {
  buildBatchPlan,
  createDefaultGroup,
  createNextGroup,
  shiftGroupForFloor,
  type PadDigits,
  type Parity,
  type PlannedItem,
  type RoomGroupSpec,
  type RoomMode,
  type Skip4,
} from "./batchPlan";
import { bedLabel, type BedStyle } from "./names";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface AddRoomsTarget {
  building: Building;
  floor: Floor;
}

interface DesignEntry {
  design?: RoomDesign;
  loading?: boolean;
  error?: string;
}

interface RoomJob {
  key: string;
  item: PlannedItem;
  width: number;
  long: number;
  copyDesign?: RoomDesign;
  status: "wait" | "run" | "ok" | "fail";
  error?: string;
}

const MODE_OPTIONS: { value: RoomMode; label: string }[] = [
  { value: "rule", label: "按规则编号" },
  { value: "text", label: "自由输入" },
];

const PAD_OPTIONS: { value: PadDigits; label: string }[] = [
  { value: 0, label: "不补零" },
  { value: 2, label: "2位 (01)" },
  { value: 3, label: "3位 (001)" },
];

const PARITY_OPTIONS: { value: Parity; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "odd", label: "仅单号" },
  { value: "even", label: "仅双号" },
];

const SKIP4_OPTIONS: { value: Skip4; label: string }[] = [
  { value: "none", label: "不跳 4" },
  { value: "tail", label: "跳尾号 4" },
  { value: "any", label: "跳含 4" },
];

const BED_STYLE_OPTIONS: { value: BedStyle; label: string }[] = [
  { value: "num", label: "1床" },
  { value: "letter", label: "A床" },
];

const MAX_PREVIEW_PER_GROUP = 80;

/**
 * 批量加房间：
 * - 支持多规格分组（单人间、双人间、公共区等不同床位数、尺寸、布置一次建完）
 * - 支持按规则编号（前后缀、起止号、补零、单双号、跳尾号 4 / 跳含 4、排除指定号）及自由输入（范围或粘贴列表）
 * - 预览区可点击房号单独排除/恢复，自动查重楼层已有房间和跨组重名
 * - 批量复制布置时按源房间缓存设计，失败支持一键重试，建完可一键延续配置给下一层加房间
 */
export default function AddRoomsDialog({
  target,
  buildings,
  floorsOf,
  existingOf,
  rooms,
  roomLabel,
  onChangeTarget,
  onClose,
  onDone,
}: {
  target?: AddRoomsTarget;
  buildings: Building[];
  floorsOf: (buildingId: string) => Floor[];
  existingOf: (floorId: string) => Room[];
  /** 机构里所有房间，用来选"照着哪间布置" */
  rooms: Room[];
  roomLabel: (r: Room) => string;
  onChangeTarget: (next: AddRoomsTarget) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const [groups, setGroups] = useState<RoomGroupSpec[]>([]);
  const [designs, setDesigns] = useState<Record<string, DesignEntry>>({});
  const [jobs, setJobs] = useState<RoomJob[]>();
  const dirty = useRef(false);
  const prevFloor = useRef<{ id: string; floorNumber?: number } | undefined>(undefined);
  const openSeq = useRef(0);
  useEffect(() => () => { openSeq.current++; }, []);

  const targetFloorId = target?.floor.id;
  const targetFloorNumber = target?.floor.floorNumber;

  // 打开弹窗时初始化默认分组；弹窗开着时切换楼层：未编辑过则按新楼层重新推算，已编辑过则保留分组配置并平移楼层前缀
  useEffect(() => {
    if (!target || !targetFloorId) {
      openSeq.current++;
      prevFloor.current = undefined;
      dirty.current = false;
      setGroups([]);
      setJobs(undefined);
      setDesigns({});
      return;
    }
    const existingNames = existingOf(targetFloorId).map((r) => r.roomName);
    const prev = prevFloor.current;
    if (!prev) {
      setGroups([createDefaultGroup(targetFloorNumber, existingNames)]);
      dirty.current = false;
      setJobs(undefined);
    } else if (prev.id !== targetFloorId) {
      if (!dirty.current) {
        setGroups([createDefaultGroup(targetFloorNumber, existingNames)]);
      } else {
        setGroups((cur) => cur.map((g) => shiftGroupForFloor(g, prev.floorNumber, targetFloorNumber)));
      }
      setJobs(undefined);
    }
    prevFloor.current = { id: targetFloorId, floorNumber: targetFloorNumber };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetFloorId, targetFloorNumber]);

  const fetchDesign = useCallback((roomId: string) => {
    const seq = openSeq.current;
    setDesigns((m) => ({ ...m, [roomId]: { loading: true } }));
    getRoomDesign(roomId).then(
      (design) => seq === openSeq.current && setDesigns((m) => ({ ...m, [roomId]: { design } })),
      (e) => seq === openSeq.current && setDesigns((m) => ({ ...m, [roomId]: { error: errText(e) } })),
    );
  }, []);

  // 按需加载各分组选中的源房间布置（同一源房间只取一次）
  const copyIds = useMemo(() => [...new Set(groups.map((g) => g.copyFrom).filter(Boolean) as string[])], [groups]);
  useEffect(() => {
    if (!targetFloorId) return;
    for (const id of copyIds) {
      if (!designs[id]) fetchDesign(id);
    }
  }, [targetFloorId, copyIds, designs, fetchDesign]);

  const existingRooms = useMemo(() => (target ? existingOf(target.floor.id) : []), [target, existingOf]);
  const existingNames = useMemo(() => new Set(existingRooms.map((r) => r.roomName)), [existingRooms]);
  const plan = useMemo(() => buildBatchPlan(groups, existingNames), [groups, existingNames]);

  const roomOptions = useMemo(() => rooms.map((r) => ({ value: r.id, label: `照着 ${roomLabel(r)}` })), [rooms, roomLabel]);
  const buildingFloors = useMemo(() => (target ? floorsOf(target.building.id) : []), [target, floorsOf]);
  const buildingsWithFloors = useMemo(() => buildings.filter((b) => floorsOf(b.id).length > 0), [buildings, floorsOf]);

  const nextFloor = useMemo(() => {
    if (!target || buildingFloors.length <= 1) return undefined;
    const idx = buildingFloors.findIndex((f) => f.id === target.floor.id);
    if (idx >= 0 && idx + 1 < buildingFloors.length) return buildingFloors[idx + 1];
    return buildingFloors.find((f) => f.id !== target.floor.id && existingOf(f.id).length === 0);
  }, [target, buildingFloors, existingOf]);

  const anyDesignLoading = copyIds.some((id) => designs[id]?.loading);
  const anyDesignError = copyIds.some((id) => designs[id]?.error);

  const running = jobs?.some((j) => j.status === "wait" || j.status === "run") ?? false;
  const finished = !!jobs && !running;
  const doneCount = jobs?.filter((j) => j.status === "ok").length ?? 0;
  const failedJobs = jobs?.filter((j) => j.status === "fail") ?? [];
  const activeJob = jobs?.find((j) => j.status === "run");

  function updateGroup(id: string, patch: Partial<RoomGroupSpec>) {
    dirty.current = true;
    setGroups((list) => list.map((g) => (g.id === id ? { ...g, ...patch } : g)));
  }

  function toggleManualSkip(groupId: string, name: string) {
    dirty.current = true;
    setGroups((list) =>
      list.map((g) => {
        if (g.id !== groupId) return g;
        const has = g.manualSkip.includes(name);
        return { ...g, manualSkip: has ? g.manualSkip.filter((x) => x !== name) : [...g.manualSkip, name] };
      }),
    );
  }

  function addGroup() {
    dirty.current = true;
    setGroups((list) => {
      const last = list[list.length - 1];
      return [...list, last ? createNextGroup(last, false) : createDefaultGroup(target?.floor.floorNumber, [...existingNames])];
    });
  }

  function duplicateGroup(g: RoomGroupSpec) {
    dirty.current = true;
    setGroups((list) => {
      const idx = list.findIndex((x) => x.id === g.id);
      const copy = createNextGroup(g, true);
      const next = [...list];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  }

  function removeGroup(id: string) {
    dirty.current = true;
    setGroups((list) => (list.length > 1 ? list.filter((g) => g.id !== id) : list));
  }

  function handlePickBuilding(buildingId: string) {
    const b = buildings.find((x) => x.id === buildingId);
    if (!b) return;
    const fls = floorsOf(b.id);
    if (!fls.length) return;
    const picked = fls.find((f) => existingOf(f.id).length === 0) ?? fls[fls.length - 1]!;
    onChangeTarget({ building: b, floor: picked });
  }

  function handlePickFloor(floorId: string) {
    if (!target) return;
    const f = buildingFloors.find((x) => x.id === floorId);
    if (f) onChangeTarget({ building: target.building, floor: f });
  }

  async function executeBatch(list: RoomJob[], indices: number[]) {
    if (!target || !indices.length) return;
    const org = session.get()?.orgId ?? "";
    const set = (i: number, patch: Partial<RoomJob>) => setJobs((cur) => cur?.map((x, k) => (k === i ? { ...x, ...patch } : x)));
    const one = async (idx: number) => {
      const j = list[idx]!;
      set(idx, { status: "run", error: undefined });
      try {
        await createRoom(org, {
          buildingId: target.building.id,
          floorId: target.floor.id,
          roomName: j.item.name,
          width: j.width,
          long: j.long,
          copyFrom: j.copyDesign ? j.item.copyFrom : undefined,
          copyDesign: j.copyDesign,
          beds: j.item.beds,
        });
        set(idx, { status: "ok" });
      } catch (e) {
        set(idx, { status: "fail", error: errText(e) });
      }
    };
    // 先建第一间（顺便确认共用户型存在），其余 3 个并发
    await one(indices[0]!);
    await pool(indices.slice(1), 3, (idx) => one(idx));
    onDone();
  }

  async function run() {
    if (!target || !plan.todo.length) return;
    dirty.current = true;
    const list: RoomJob[] = plan.todo.map((item, idx) => {
      const entry = item.copyFrom ? designs[item.copyFrom] : undefined;
      const srcRoom = item.copyFrom ? rooms.find((r) => r.id === item.copyFrom) : undefined;
      const srcSize = entry?.design?.roomStyle ? roomSize(entry.design, srcRoom) : undefined;
      return {
        key: `${item.groupId}-${item.name}-${idx}`,
        item,
        width: srcSize ? srcSize.width / 100 : item.width,
        long: srcSize ? srcSize.height / 100 : item.long,
        copyDesign: entry?.design?.roomStyle ? entry.design : undefined,
        status: "wait",
      };
    });
    setJobs(list);
    await executeBatch(
      list,
      list.map((_, i) => i),
    );
  }

  async function retryFailed() {
    if (!jobs) return;
    const indices: number[] = [];
    const next = jobs.map((j, i) => {
      if (j.status !== "fail") return j;
      indices.push(i);
      return { ...j, status: "wait" as const, error: undefined };
    });
    if (!indices.length) return;
    setJobs(next);
    await executeBatch(next, indices);
  }

  function continueNextFloor() {
    if (!target || !nextFloor) return;
    dirty.current = true;
    onChangeTarget({ building: target.building, floor: nextFloor });
  }

  const skipSummary = useMemo(() => {
    const c = plan.skipCounts;
    const parts = [
      c.existing && `${c.existing} 间已有`,
      c["dup-group"] && `${c["dup-group"]} 间跨组重名`,
      c.manual && `${c.manual} 间手动排除`,
      c["too-long"] + c["bed-too-long"] && `${c["too-long"] + c["bed-too-long"]} 间超长`,
    ].filter(Boolean);
    return parts.join("、");
  }, [plan.skipCounts]);

  const showTargetBar = !jobs && !!target && (buildingsWithFloors.length > 1 || buildingFloors.length > 1);

  const footer = jobs ? (
    <div className="space-modal-foot">
      <span className="muted small">
        {running ? (activeJob ? `正在创建 ${activeJob.item.name}…` : "准备中…") : failedJobs.length ? `有 ${failedJobs.length} 间创建失败，可重试` : "全部创建完成"}
      </span>
      <Space>
        {finished && failedJobs.length > 0 && (
          <Button icon={<RedoOutlined />} onClick={retryFailed}>
            重试失败 ({failedJobs.length})
          </Button>
        )}
        {finished && failedJobs.length === 0 && nextFloor && (
          <Button onClick={continueNextFloor}>继续加下一层（{nextFloor.floorName}）</Button>
        )}
        <Button type="primary" loading={running} onClick={onClose}>
          {running ? "创建中…" : "完成"}
        </Button>
      </Space>
    </div>
  ) : (
    <div className="space-modal-foot">
      <span className="muted small">
        {plan.todo.length > 0 ? (
          <>
            共 <b>{plan.todo.length}</b> 间房{plan.totalBeds > 0 ? `、${plan.totalBeds} 张床` : ""}
            {skipSummary ? `（跳过：${skipSummary}）` : ""}
          </>
        ) : skipSummary ? (
          `没有可建房间（跳过：${skipSummary}）`
        ) : (
          "请设置房号规则或填写房间名"
        )}
      </span>
      <Space>
        <Button onClick={onClose}>取消</Button>
        <Button type="primary" disabled={!plan.todo.length || anyDesignLoading || anyDesignError} onClick={run}>
          建 {plan.todo.length} 间房{plan.totalBeds ? `、${plan.totalBeds} 张床` : ""}
        </Button>
      </Space>
    </div>
  );

  return (
    <Modal
      open={!!target}
      width={720}
      title={target ? `在 ${target.building.buildingName} › ${target.floor.floorName} 批量加房间` : "批量加房间"}
      closable={!running}
      maskClosable={!running}
      onCancel={() => !running && onClose()}
      footer={footer}
      styles={{ body: { maxHeight: "72vh", overflowY: "auto", paddingRight: 4 } }}
      destroyOnHidden
    >
      {jobs ? (
        <div className="space-form">
          <Progress
            className="space-span"
            percent={Math.round(((doneCount + failedJobs.length) / Math.max(1, jobs.length)) * 100)}
            success={{ percent: Math.round((doneCount / Math.max(1, jobs.length)) * 100) }}
          />
          <div className="muted space-span">
            已建 {doneCount} / {jobs.length} 间{failedJobs.length > 0 && `，${failedJobs.length} 间失败`}
          </div>
          {finished && failedJobs.length === 0 && (
            <Alert
              className="space-span"
              type="success"
              showIcon
              message={`已在 ${target?.building.buildingName} › ${target?.floor.floorName} 创建 ${doneCount} 间房`}
              description={
                nextFloor
                  ? `可以点下方“继续加下一层（${nextFloor.floorName}）”，沿用当前分组、床位、跳号和布置配置，房号前缀会自动切换。`
                  : undefined
              }
            />
          )}
          {failedJobs.length > 0 && (
            <Alert
              className="space-span"
              type="error"
              message="这些房间没建成"
              description={
                <ul className="space-fails">
                  {failedJobs.map((j) => (
                    <li key={j.key}>
                      <b>{j.item.name}</b>：{j.error}
                    </li>
                  ))}
                </ul>
              }
            />
          )}
        </div>
      ) : (
        <div className="space-batch">
          {showTargetBar && target && (
            <div className="space-target-bar">
              <span className="muted small">目标位置</span>
              {buildingsWithFloors.length > 1 ? (
                <Select
                  size="small"
                  style={{ minWidth: 140 }}
                  value={target.building.id}
                  onChange={handlePickBuilding}
                  options={buildingsWithFloors.map((b) => ({ value: b.id, label: b.buildingName }))}
                />
              ) : (
                <b>{target.building.buildingName}</b>
              )}
              <span className="muted">›</span>
              <Select
                size="small"
                style={{ minWidth: 150 }}
                value={target.floor.id}
                onChange={handlePickFloor}
                options={buildingFloors.map((f) => {
                  const n = existingOf(f.id).length;
                  return { value: f.id, label: `${f.floorName}${n ? `（已有 ${n} 间）` : "（空）"}` };
                })}
              />
              <span className="grow" />
              {existingRooms.length > 0 && <span className="muted small">本层已有 {existingRooms.length} 间房</span>}
            </div>
          )}

          <div className="space-groups">
            {groups.map((g, idx) => {
              const gp = plan.groups[idx]!;
              const entry = g.copyFrom ? designs[g.copyFrom] : undefined;
              const srcRoom = g.copyFrom ? rooms.find((r) => r.id === g.copyFrom) : undefined;
              const srcSize = entry?.design?.roomStyle ? roomSize(entry.design, srcRoom) : undefined;
              const srcRadars = radarElements(entry?.design).length;
              const srcThings = (entry?.design?.elements ?? []).filter((e) => e.type !== 3).length;
              const sampleRoom = gp.items.find((x) => !x.skip)?.name ?? gp.items[0]?.name;
              const activeManualSkip = gp.items.filter((x) => x.skip === "manual").length;

              return (
                <div key={g.id} className="space-group">
                  <div className="space-group-head">
                    {groups.length > 1 ? (
                      <div className="space-group-title">
                        <span className="space-group-idx">第 {idx + 1} 组</span>
                        <Input
                          size="small"
                          variant="borderless"
                          maxLength={16}
                          className="space-group-label"
                          placeholder="备注房型（如单人间）"
                          value={g.label}
                          onChange={(e) => updateGroup(g.id, { label: e.target.value })}
                        />
                      </div>
                    ) : (
                      <span className="space-group-idx">建房规则</span>
                    )}
                    <Segmented size="small" value={g.mode} onChange={(v) => updateGroup(g.id, { mode: v as RoomMode })} options={MODE_OPTIONS} />
                    <span className="grow" />
                    <span className="muted small">
                      {gp.todoCount} 间{gp.bedCount > 0 ? ` · ${gp.bedCount} 床` : ""}
                    </span>
                    <Tooltip title="复制本组规格，自动顺延房号">
                      <Button type="text" size="small" icon={<CopyOutlined />} onClick={() => duplicateGroup(g)} />
                    </Tooltip>
                    {groups.length > 1 && (
                      <Tooltip title="删除本组">
                        <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => removeGroup(g.id)} />
                      </Tooltip>
                    )}
                  </div>

                  <div className="space-form compact">
                    {g.mode === "rule" ? (
                      <>
                        <label>编号规则</label>
                        <div className="space-rule-col">
                          <div className="space-rule-row">
                            <Input
                              size="small"
                              style={{ width: 82 }}
                              maxLength={16}
                              placeholder="前缀 如 3"
                              value={g.prefix}
                              onChange={(e) => updateGroup(g.id, { prefix: e.target.value })}
                            />
                            <InputNumber
                              size="small"
                              min={0}
                              max={99999}
                              precision={0}
                              style={{ width: 74 }}
                              value={g.start}
                              onChange={(v) => v !== null && updateGroup(g.id, { start: v })}
                            />
                            <span className="muted">至</span>
                            <InputNumber
                              size="small"
                              min={0}
                              max={99999}
                              precision={0}
                              style={{ width: 74 }}
                              value={g.end}
                              onChange={(v) => v !== null && updateGroup(g.id, { end: v })}
                            />
                            <Input
                              size="small"
                              style={{ width: 78 }}
                              maxLength={16}
                              placeholder="后缀 如 室"
                              value={g.suffix}
                              onChange={(e) => updateGroup(g.id, { suffix: e.target.value })}
                            />
                            <Select
                              size="small"
                              style={{ width: 96 }}
                              value={g.pad}
                              onChange={(v) => updateGroup(g.id, { pad: v })}
                              options={PAD_OPTIONS}
                            />
                          </div>
                          <div className="space-rule-row">
                            <Segmented size="small" value={g.parity} onChange={(v) => updateGroup(g.id, { parity: v as Parity })} options={PARITY_OPTIONS} />
                            <Segmented size="small" value={g.skip4} onChange={(v) => updateGroup(g.id, { skip4: v as Skip4 })} options={SKIP4_OPTIONS} />
                            <Input
                              size="small"
                              style={{ flex: 1, minWidth: 120 }}
                              placeholder="排除号，如 7, 13-15"
                              value={g.exclude}
                              onChange={(e) => updateGroup(g.id, { exclude: e.target.value })}
                            />
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <label>房间名</label>
                        <div className="space-rule-col">
                          <Input.TextArea
                            size="small"
                            autoSize={{ minRows: 2, maxRows: 4 }}
                            placeholder="301-310，或者 301 302 活动室（支持每行一个、逗号或空格分隔）"
                            value={g.names}
                            onChange={(e) => updateGroup(g.id, { names: e.target.value })}
                          />
                          <div className="space-rule-row">
                            <Input
                              size="small"
                              style={{ width: 88 }}
                              maxLength={16}
                              placeholder="统一前缀"
                              value={g.textPrefix}
                              onChange={(e) => updateGroup(g.id, { textPrefix: e.target.value })}
                            />
                            <Input
                              size="small"
                              style={{ width: 88 }}
                              maxLength={16}
                              placeholder="统一后缀"
                              value={g.textSuffix}
                              onChange={(e) => updateGroup(g.id, { textSuffix: e.target.value })}
                            />
                            <Segmented size="small" value={g.skip4} onChange={(v) => updateGroup(g.id, { skip4: v as Skip4 })} options={SKIP4_OPTIONS} />
                            <Input
                              size="small"
                              style={{ flex: 1, minWidth: 100 }}
                              placeholder="排除，如 307"
                              value={g.exclude}
                              onChange={(e) => updateGroup(g.id, { exclude: e.target.value })}
                            />
                          </div>
                        </div>
                      </>
                    )}

                    <label>床位</label>
                    <Space size={8} wrap>
                      <InputNumber size="small" min={0} max={20} precision={0} value={g.beds} onChange={(v) => v !== null && updateGroup(g.id, { beds: v })} style={{ width: 68 }} />
                      <span className="muted small">张 / 间</span>
                      {g.beds > 0 ? (
                        <>
                          <Segmented size="small" value={g.bedStyle} onChange={(v) => updateGroup(g.id, { bedStyle: v as BedStyle })} options={BED_STYLE_OPTIONS} />
                          {sampleRoom && <span className="muted small">如 {bedLabel(sampleRoom, 1, g.bedStyle)}</span>}
                        </>
                      ) : (
                        <span className="muted small">不建床位（如活动室、公共区）</span>
                      )}
                    </Space>

                    <label>布置尺寸</label>
                    <div className="space-rule-col">
                      <div className="space-rule-row">
                        <Select
                          size="small"
                          allowClear
                          showSearch
                          style={{ flex: 1, minWidth: 200 }}
                          placeholder="空白房间（或选择已有房间复制布置）"
                          value={g.copyFrom}
                          onChange={(v) => updateGroup(g.id, { copyFrom: v })}
                          optionFilterProp="label"
                          options={roomOptions}
                        />
                        {!g.copyFrom && (
                          <Space size={6}>
                            <span className="muted small">宽</span>
                            <InputNumber size="small" min={1} max={50} step={0.1} value={g.width} onChange={(v) => v !== null && updateGroup(g.id, { width: v })} style={{ width: 68 }} />
                            <span className="muted small">长</span>
                            <InputNumber size="small" min={1} max={50} step={0.1} value={g.long} onChange={(v) => v !== null && updateGroup(g.id, { long: v })} style={{ width: 68 }} />
                            <span className="muted small">米</span>
                          </Space>
                        )}
                      </div>
                      {g.copyFrom && (
                        <div className="muted small">
                          {entry?.loading ? (
                            <Spin size="small" />
                          ) : entry?.error ? (
                            <Space size={6}>
                              <span className="err-text">布置读不到：{entry.error}</span>
                              <Button type="link" size="small" style={{ padding: 0, height: "auto" }} onClick={() => fetchDesign(g.copyFrom!)}>
                                重试
                              </Button>
                            </Space>
                          ) : srcSize ? (
                            <>
                              {srcSize.width / 100} × {srcSize.height / 100} m，跟着这间房；拷过去
                              {[srcThings > 0 && `${srcThings} 件家具`, srcRadars > 0 && `${srcRadars} 个雷达位置和区域（不拷设备）`].filter(Boolean).join("、") || "空白布置"}
                            </>
                          ) : (
                            "这间房还没有布置，会建成空白房间"
                          )}
                        </div>
                      )}
                    </div>

                    <label>预览</label>
                    <div className="space-rule-col">
                      <div className="space-preview">
                        {gp.items.length === 0 && <span className="muted">{gp.ruleSkipped.length ? "已全部被跳号规则过滤" : "还没有生成房号"}</span>}
                        {gp.items.slice(0, MAX_PREVIEW_PER_GROUP).map((it) => {
                          if (!it.skip || it.skip === "manual") {
                            const manual = it.skip === "manual";
                            return (
                              <button
                                key={it.name}
                                type="button"
                                className={`space-chip${manual ? " manual" : ""}`}
                                title={manual ? "已排除，点击恢复" : "点击单独排除这间房"}
                                onClick={() => toggleManualSkip(g.id, it.name)}
                              >
                                {it.name}
                              </button>
                            );
                          }
                          return (
                            <span key={it.name} className="skip" title={it.skipText}>
                              {it.name}
                            </span>
                          );
                        })}
                        {gp.items.length > MAX_PREVIEW_PER_GROUP && <span className="muted">… 共 {gp.items.length} 间</span>}
                      </div>
                      {(gp.ruleSkipped.length > 0 || activeManualSkip > 0 || gp.warning) && (
                        <div className="space-preview-meta small">
                          {gp.ruleSkipped.length > 0 && (
                            <span className="muted">
                              规则跳过 {gp.ruleSkipped.length} 个：{gp.ruleSkipped.slice(0, 6).join("、")}
                              {gp.ruleSkipped.length > 6 ? " 等" : ""}
                            </span>
                          )}
                          {activeManualSkip > 0 && (
                            <button type="button" className="space-link-btn" onClick={() => updateGroup(g.id, { manualSkip: [] })}>
                              <UndoOutlined /> 恢复手动排除 ({activeManualSkip})
                            </button>
                          )}
                          {gp.warning && <span className="warn-text">{gp.warning}</span>}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <Button type="dashed" block icon={<PlusOutlined />} onClick={addGroup}>
            添加规格分组（不同床位数 / 尺寸 / 布置，或单双号分开）
          </Button>
          <div className="muted small">提示：点击预览里的房号可临时排除（再点恢复）；床位会按“房号-序号床”自动生成。</div>
        </div>
      )}
    </Modal>
  );
}

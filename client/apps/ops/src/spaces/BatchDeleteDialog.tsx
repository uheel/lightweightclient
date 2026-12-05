import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Checkbox, Empty, Input, Modal, Progress, Segmented, Select, Space, Tag } from "antd";
import { LockOutlined, RedoOutlined, SearchOutlined } from "@ant-design/icons";
import { getRooms } from "../api/room";
import { deleteBed, deleteRoom, getBeds } from "../api/space";
import { pool } from "../scenes/plan";
import {
  collectBedCandidates,
  collectRoomCandidates,
  computeBedDeleteImpact,
  computeRoomDeleteImpact,
  groupBedCandidates,
  verifyBedsBeforeDelete,
  verifyRoomsBeforeDelete,
  type BedCandidate,
  type DeleteMode,
  type DeleteScope,
  type RoomCandidate,
} from "./batchDelete";
import type { SpaceIndex } from "./model";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface BatchDeleteTarget {
  mode: DeleteMode;
  scope: DeleteScope;
}

type FilterKind = "all" | "deletable" | "blocked";
type Stage = "pick" | "confirm" | "run";

interface RunItemError {
  id: string;
  label: string;
  reason: string;
}

interface RunState {
  phase: string;
  done: number;
  total: number;
  running: boolean;
  deleted: number;
  blocked: RunItemError[];
  gone: number;
  failures: RunItemError[];
  /** 仅当失败项需要重试时保留对应候选 */
  retryRoomIds: string[];
  retryBedIds: string[];
  /** 核对阶段就失败（尚未开始删），允许直接重试整个选中集合 */
  verifyError?: string;
}

const MODE_OPTIONS: { value: DeleteMode; label: string }[] = [
  { value: "rooms", label: "删除房间" },
  { value: "beds", label: "删除床位" },
];

/**
 * 批量删除房间 / 床位弹窗：
 * - 有长者入住的房间（任意一张床已入住）和有长者入住的床位均禁用勾选、不可删除；
 * - 删除床位模式按房间分组，支持整间房一键勾选所有空床（自动避开已入住床位）；
 * - 真正发起删除前会向平台重新拉取最新床位入住状态做二次核对，若期间有长者入住则自动跳过拦截。
 */
export default function BatchDeleteDialog({
  target,
  ix,
  onClose,
  onDone,
}: {
  target?: BatchDeleteTarget;
  ix: SpaceIndex;
  onClose: () => void;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<DeleteMode>("rooms");
  const [scope, setScope] = useState<DeleteScope>({ kind: "all" });
  const [filter, setFilter] = useState<FilterKind>("all");
  const [q, setQ] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [stage, setStage] = useState<Stage>("pick");
  const [confirmed, setConfirmed] = useState(false);
  const [runState, setRunState] = useState<RunState>();

  useEffect(() => {
    if (!target) {
      setStage("pick");
      setRunState(undefined);
      setConfirmed(false);
      return;
    }
    setMode(target.mode);
    setScope(target.scope);
    setFilter("all");
    setQ("");
    setSelectedIds(new Set());
    setStage("pick");
    setConfirmed(false);
    setRunState(undefined);
  }, [target]);

  const scopeKey =
    scope.kind === "all"
      ? "all"
      : scope.kind === "building"
        ? `b:${scope.buildingId}`
        : scope.kind === "floor"
          ? `f:${scope.floorId}`
          : `r:${scope.roomId}`;

  // 切换对象类型或范围时清空勾选，避免误删视野外项目
  useEffect(() => {
    setSelectedIds(new Set());
    setConfirmed(false);
  }, [mode, scopeKey]);

  const roomCandidates = useMemo(() => (target ? collectRoomCandidates(ix, scope) : []), [target, ix, scope]);
  const bedCandidates = useMemo(() => (target ? collectBedCandidates(ix, scope) : []), [target, ix, scope]);

  const counts = useMemo(() => {
    const list = mode === "rooms" ? roomCandidates : bedCandidates;
    const deletable = list.filter((x) => x.canDelete).length;
    return { total: list.length, deletable, blocked: list.length - deletable };
  }, [mode, roomCandidates, bedCandidates]);

  const kw = q.trim().toLowerCase();

  const visibleRooms = useMemo(() => {
    return roomCandidates.filter((rc) => {
      if (filter === "deletable" && !rc.canDelete) return false;
      if (filter === "blocked" && rc.canDelete) return false;
      if (!kw) return true;
      return [rc.room.roomName, rc.place, ...rc.beds.flatMap((b) => [b.bedName, b.realName])].some((s) => s?.toLowerCase().includes(kw));
    });
  }, [roomCandidates, filter, kw]);

  const visibleBeds = useMemo(() => {
    return bedCandidates.filter((bc) => {
      if (filter === "deletable" && !bc.canDelete) return false;
      if (filter === "blocked" && bc.canDelete) return false;
      if (!kw) return true;
      return [bc.room.roomName, bc.place, bc.bed.bedName, bc.bed.realName, bc.bed.bedNumber != null ? String(bc.bed.bedNumber) : undefined].some((s) =>
        s?.toLowerCase().includes(kw),
      );
    });
  }, [bedCandidates, filter, kw]);

  const visibleBedClusters = useMemo(() => groupBedCandidates(visibleBeds), [visibleBeds]);

  const selectedRooms = useMemo(() => roomCandidates.filter((rc) => rc.canDelete && selectedIds.has(rc.room.id)), [roomCandidates, selectedIds]);
  const selectedBeds = useMemo(() => bedCandidates.filter((bc) => bc.canDelete && selectedIds.has(bc.bed.id)), [bedCandidates, selectedIds]);

  const selectedCount = mode === "rooms" ? selectedRooms.length : selectedBeds.length;
  const impact = useMemo(
    () => (mode === "rooms" ? computeRoomDeleteImpact(selectedRooms) : computeBedDeleteImpact(selectedBeds)),
    [mode, selectedRooms, selectedBeds],
  );

  // 范围联动下拉
  const curBuildingId = scope.kind === "all" ? undefined : scope.buildingId;
  const curBuildingFloors = useMemo(() => (curBuildingId ? ix.floorsOf.get(curBuildingId) ?? [] : []), [ix, curBuildingId]);
  const curFloorId = scope.kind === "floor" || scope.kind === "room" ? scope.floorId : undefined;
  const curFloorRooms = useMemo(() => (curFloorId ? ix.roomsOf.get(curFloorId) ?? [] : []), [ix, curFloorId]);

  function changeScopeKind(kind: DeleteScope["kind"]) {
    if (kind === "all") {
      setScope({ kind: "all" });
      return;
    }
    const b = (curBuildingId && ix.building.get(curBuildingId)) ?? ix.buildings[0];
    if (!b) return;
    if (kind === "building") {
      setScope({ kind: "building", buildingId: b.id });
      return;
    }
    const fls = ix.floorsOf.get(b.id) ?? [];
    const f = (curFloorId && fls.find((x) => x.id === curFloorId)) ?? fls[0];
    if (!f) {
      setScope({ kind: "building", buildingId: b.id });
      return;
    }
    if (kind === "floor") {
      setScope({ kind: "floor", buildingId: b.id, floorId: f.id });
      return;
    }
    const rs = ix.roomsOf.get(f.id) ?? [];
    const r = (scope.kind === "room" && rs.find((x) => x.id === scope.roomId)) ?? rs[0];
    if (r) setScope({ kind: "room", buildingId: b.id, floorId: f.id, roomId: r.id });
    else setScope({ kind: "floor", buildingId: b.id, floorId: f.id });
  }

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleMany(ids: string[], checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  const visibleDeletableIds = useMemo(
    () => (mode === "rooms" ? visibleRooms.filter((x) => x.canDelete).map((x) => x.room.id) : visibleBeds.filter((x) => x.canDelete).map((x) => x.bed.id)),
    [mode, visibleRooms, visibleBeds],
  );
  const allVisibleSelected = visibleDeletableIds.length > 0 && visibleDeletableIds.every((id) => selectedIds.has(id));

  // ---------- 执行删除（先向平台实时复核入住状态，绝不删有入住的对象） ----------

  async function executeDelete(overrideIds?: string[]) {
    setStage("run");
    const targetRooms: RoomCandidate[] =
      mode === "rooms" ? (overrideIds ? selectedRooms.filter((r) => overrideIds.includes(r.room.id)) : selectedRooms) : [];
    const targetBeds: BedCandidate[] =
      mode === "beds" ? (overrideIds ? selectedBeds.filter((b) => overrideIds.includes(b.bed.id)) : selectedBeds) : [];

    setRunState({
      phase: "正在向平台重新核对最新入住状态…",
      done: 0,
      total: Math.max(1, mode === "rooms" ? targetRooms.length : targetBeds.length),
      running: true,
      deleted: 0,
      blocked: [],
      gone: 0,
      failures: [],
      retryRoomIds: [],
      retryBedIds: [],
    });

    // 1. 删除前实时拉取平台最新床位（删房间时顺带核对房间是否还在），核对失败直接中止绝不盲删
    let latestBeds;
    let latestRoomIds: Set<string> | undefined;
    try {
      if (mode === "rooms") {
        const [bs, rs] = await Promise.all([getBeds(), getRooms()]);
        latestBeds = bs;
        latestRoomIds = new Set(rs.map((r) => r.id));
      } else {
        latestBeds = await getBeds();
      }
    } catch (e) {
      setRunState({
        phase: "核对入住状态失败，未执行删除",
        done: 0,
        total: 1,
        running: false,
        deleted: 0,
        blocked: [],
        gone: 0,
        failures: [],
        retryRoomIds: targetRooms.map((r) => r.room.id),
        retryBedIds: targetBeds.map((b) => b.bed.id),
        verifyError: errText(e),
      });
      return;
    }

    const blocked: RunItemError[] = [];
    const failures: RunItemError[] = [];
    const retryRoomIds: string[] = [];
    const retryBedIds: string[] = [];
    let deleted = 0;
    let gone = 0;

    if (mode === "rooms") {
      const check = verifyRoomsBeforeDelete(targetRooms, latestBeds, latestRoomIds);
      gone = check.gone.length;
      for (const b of check.blocked) {
        blocked.push({ id: b.item.room.id, label: [b.item.place, b.item.room.roomName].filter(Boolean).join(" › "), reason: `已有长者入住（${b.residents.join("、")}），已自动跳过` });
      }
      const total = Math.max(1, check.safe.length);
      let done = 0;
      const push = (phase: string) =>
        setRunState({ phase, done, total, running: true, deleted, blocked: [...blocked], gone, failures: [...failures], retryRoomIds: [...retryRoomIds], retryBedIds: [] });

      if (check.safe.length > 0) {
        push(`正在删除房间（0 / ${check.safe.length}）…`);
        await pool(check.safe, 4, async (rc) => {
          const label = [rc.place, rc.room.roomName].filter(Boolean).join(" › ");
          try {
            await deleteRoom(rc.room);
            deleted++;
          } catch (e) {
            failures.push({ id: rc.room.id, label, reason: errText(e) });
            retryRoomIds.push(rc.room.id);
          }
          done++;
          push(`正在删除房间（${done} / ${check.safe.length}）…`);
        });
      }
      setRunState({
        phase: failures.length ? "部分房间删除失败" : "批量删除完成",
        done: total,
        total,
        running: false,
        deleted,
        blocked,
        gone,
        failures,
        retryRoomIds,
        retryBedIds: [],
      });
    } else {
      const check = verifyBedsBeforeDelete(targetBeds, latestBeds);
      gone = check.gone.length;
      for (const b of check.blocked) {
        blocked.push({
          id: b.item.bed.id,
          label: `${b.item.room.roomName} · ${b.item.bed.bedName}`,
          reason: `已有长者入住（${b.residents.join("、")}），已自动跳过`,
        });
      }
      const total = Math.max(1, check.safe.length);
      let done = 0;
      const push = (phase: string) =>
        setRunState({ phase, done, total, running: true, deleted, blocked: [...blocked], gone, failures: [...failures], retryRoomIds: [], retryBedIds: [...retryBedIds] });

      if (check.safe.length > 0) {
        push(`正在删除床位（0 / ${check.safe.length}）…`);
        await pool(check.safe, 4, async (bc) => {
          const label = `${bc.room.roomName} · ${bc.bed.bedName}`;
          try {
            await deleteBed(bc.bed);
            deleted++;
          } catch (e) {
            failures.push({ id: bc.bed.id, label, reason: errText(e) });
            retryBedIds.push(bc.bed.id);
          }
          done++;
          push(`正在删除床位（${done} / ${check.safe.length}）…`);
        });
      }
      setRunState({
        phase: failures.length ? "部分床位删除失败" : "批量删除完成",
        done: total,
        total,
        running: false,
        deleted,
        blocked,
        gone,
        failures,
        retryRoomIds: [],
        retryBedIds,
      });
    }

    if (deleted > 0 || gone > 0 || blocked.length > 0) onDone();
  }

  const running = runState?.running ?? false;
  const deviceTotal = impact.radars + impact.bedDevices;

  const impactSummary = useMemo(() => {
    if (selectedCount === 0) return mode === "rooms" ? "勾选要删除的空房间（有长者入住的已禁止勾选）" : "勾选要删除的空床位（有长者入住的已禁止勾选）";
    const parts: string[] = [];
    if (mode === "rooms") {
      parts.push(`已选 ${impact.rooms} 间房`);
      if (impact.beds > 0) parts.push(`连带删 ${impact.beds} 张空床`);
    } else {
      parts.push(`已选 ${impact.beds} 张空床`);
    }
    if (deviceTotal > 0) parts.push(`解绑 ${deviceTotal} 台设备`);
    return parts.join(" · ");
  }, [mode, selectedCount, impact, deviceTotal]);

  const footer =
    stage === "run" && runState ? (
      <div className="space-modal-foot">
        <span className="muted small">
          {running
            ? runState.phase
            : runState.verifyError
              ? "核对入住状态失败，未执行删除"
              : `已删 ${runState.deleted} 项${runState.blocked.length ? ` · 跳过有入住 ${runState.blocked.length} 项` : ""}${runState.failures.length ? ` · 失败 ${runState.failures.length} 项` : ""}`}
        </span>
        <Space>
          {!running && (runState.verifyError || runState.failures.length > 0) && (
            <Button
              icon={<RedoOutlined />}
              onClick={() => executeDelete(mode === "rooms" ? runState.retryRoomIds : runState.retryBedIds)}
            >
              {runState.verifyError ? "重新核对并删除" : `重试失败 (${runState.failures.length})`}
            </Button>
          )}
          <Button type="primary" loading={running} onClick={onClose}>
            {running ? "删除中…" : "完成"}
          </Button>
        </Space>
      </div>
    ) : stage === "confirm" ? (
      <div className="space-modal-foot">
        <Button onClick={() => setStage("pick")}>返回修改</Button>
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" danger disabled={!confirmed || selectedCount === 0} onClick={() => executeDelete()}>
            确认永久删除（{selectedCount} {mode === "rooms" ? "间房" : "张床"}）
          </Button>
        </Space>
      </div>
    ) : (
      <div className="space-modal-foot">
        <span className="muted small">{impactSummary}</span>
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button
            type="primary"
            danger
            disabled={selectedCount === 0}
            onClick={() => {
              setConfirmed(false);
              setStage("confirm");
            }}
          >
            下一步：确认删除{selectedCount > 0 ? ` (${selectedCount})` : ""}
          </Button>
        </Space>
      </div>
    );

  return (
    <Modal
      open={!!target}
      width={800}
      title="批量删除房间 / 床位"
      closable={!running}
      maskClosable={!running}
      onCancel={() => !running && onClose()}
      footer={footer}
      styles={{ body: { maxHeight: "74vh", display: "flex", flexDirection: "column", gap: 10, overflow: "hidden" } }}
      destroyOnHidden
    >
      {stage === "run" && runState ? (
        <div className="space-form">
          <Progress
            className="space-span"
            percent={Math.round((runState.done / Math.max(1, runState.total)) * 100)}
            status={runState.running ? "active" : runState.verifyError || runState.failures.length ? "exception" : "success"}
          />
          <div className="muted space-span">{runState.phase}</div>
          {!runState.running && runState.verifyError && (
            <Alert
              className="space-span"
              type="error"
              showIcon
              message="核对平台最新入住状态失败，为防止误删已入住床位，本次删除已取消"
              description={runState.verifyError}
            />
          )}
          {!runState.running && !runState.verifyError && runState.deleted > 0 && runState.failures.length === 0 && (
            <Alert
              className="space-span"
              type="success"
              showIcon
              message={`已删除 ${runState.deleted} ${mode === "rooms" ? "间房间" : "张床位"}${runState.gone ? `（另有 ${runState.gone} 项在平台上已不存在）` : ""}`}
            />
          )}
          {!runState.running && !runState.verifyError && runState.deleted === 0 && runState.failures.length === 0 && runState.blocked.length === 0 && (
            <Alert className="space-span" type="info" showIcon message={runState.gone ? `所选 ${runState.gone} 项在平台上已不存在，无需删除` : "没有需要删除的项目"} />
          )}
          {!runState.running && runState.blocked.length > 0 && (
            <Alert
              className="space-span"
              type="warning"
              showIcon
              message={`有 ${runState.blocked.length} 项因已有长者入住被自动拦截跳过`}
              description={
                <ul className="space-fails">
                  {runState.blocked.map((b) => (
                    <li key={b.id}>
                      <b>{b.label}</b>：{b.reason}
                    </li>
                  ))}
                </ul>
              }
            />
          )}
          {!runState.running && runState.failures.length > 0 && (
            <Alert
              className="space-span"
              type="error"
              showIcon
              message={`有 ${runState.failures.length} 项删除失败，可点击「重试失败」继续`}
              description={
                <ul className="space-fails">
                  {runState.failures.map((f) => (
                    <li key={f.id}>
                      <b>{f.label}</b>：{f.reason}
                    </li>
                  ))}
                </ul>
              }
            />
          )}
        </div>
      ) : stage === "confirm" ? (
        <div className="bdel-confirm">
          <Alert
            type="warning"
            showIcon
            message={
              mode === "rooms"
                ? `即将永久删除 ${impact.rooms} 间房间${impact.beds > 0 ? `（连带删除 ${impact.beds} 张空床位）` : ""}`
                : `即将永久删除 ${impact.beds} 张空床位`
            }
            description={
              <div className="bdel-confirm-desc">
                {deviceTotal > 0 && (
                  <div>
                    会解绑 <b>{deviceTotal}</b> 台设备
                    {impact.radars > 0 && impact.bedDevices > 0
                      ? `（${impact.radars} 台房间雷达、${impact.bedDevices} 台床位绑定设备）`
                      : ""}
                    ，设备本身保留，后续可重新绑定到其他房间。
                  </div>
                )}
                <div>平台上删除后无法恢复。点击确认后会先向平台重新核对最新入住状态，若期间有长者入住会自动跳过不删。</div>
              </div>
            }
          />
          <div className="bdel-confirm-box">
            <div className="muted small" style={{ marginBottom: 6 }}>
              待删除清单（共 {selectedCount} {mode === "rooms" ? "间房" : "张床"}）：
            </div>
            <div className="space-preview" style={{ maxHeight: 220 }}>
              {mode === "rooms"
                ? selectedRooms.map((rc) => (
                    <span key={rc.room.id} title={[rc.place, rc.room.roomName].filter(Boolean).join(" › ")}>
                      {[rc.place, rc.room.roomName].filter(Boolean).join(" · ")}
                      {rc.beds.length > 0 ? ` (${rc.beds.length}床)` : ""}
                    </span>
                  ))
                : selectedBeds.map((bc) => (
                    <span key={bc.bed.id} title={[bc.place, bc.room.roomName, bc.bed.bedName].filter(Boolean).join(" › ")}>
                      {bc.room.roomName} · {bc.bed.bedName}
                    </span>
                  ))}
            </div>
          </div>
          <Checkbox checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)}>
            我已确认以上 {selectedCount} {mode === "rooms" ? "间房间" : "张床位"} 均无长者入住，且知晓删除后无法恢复
          </Checkbox>
        </div>
      ) : (
        <>
          {/* 顶部：删房间 / 删床位 + 范围选择 */}
          <div className="space-target-bar">
            <Segmented
              size="small"
              value={mode}
              onChange={(v) => {
                const next = v as DeleteMode;
                setMode(next);
                if (next === "rooms" && scope.kind === "room") {
                  setScope({ kind: "floor", buildingId: scope.buildingId, floorId: scope.floorId });
                }
              }}
              options={MODE_OPTIONS}
            />
            <Segmented
              size="small"
              value={scope.kind}
              onChange={(v) => changeScopeKind(v as DeleteScope["kind"])}
              options={[
                { value: "all", label: "全机构" },
                { value: "building", label: "单栋楼", disabled: ix.buildings.length === 0 },
                { value: "floor", label: "单楼层", disabled: ix.floor.size === 0 },
                ...(mode === "beds" ? [{ value: "room" as const, label: "单房间", disabled: ix.room.size === 0 }] : []),
              ]}
            />
            {scope.kind !== "all" && (
              <Select
                size="small"
                style={{ minWidth: 118 }}
                value={scope.buildingId}
                onChange={(buildingId) => {
                  if (scope.kind === "building") {
                    setScope({ kind: "building", buildingId });
                  } else {
                    const f = (ix.floorsOf.get(buildingId) ?? [])[0];
                    if (!f) setScope({ kind: "building", buildingId });
                    else if (scope.kind === "floor") setScope({ kind: "floor", buildingId, floorId: f.id });
                    else {
                      const r = (ix.roomsOf.get(f.id) ?? [])[0];
                      setScope(r ? { kind: "room", buildingId, floorId: f.id, roomId: r.id } : { kind: "floor", buildingId, floorId: f.id });
                    }
                  }
                }}
                options={ix.buildings.map((b) => ({ value: b.id, label: b.buildingName }))}
              />
            )}
            {(scope.kind === "floor" || scope.kind === "room") && (
              <>
                <span className="muted">›</span>
                <Select
                  size="small"
                  style={{ minWidth: 100 }}
                  value={scope.floorId}
                  onChange={(floorId) => {
                    if (scope.kind === "floor") {
                      setScope({ kind: "floor", buildingId: scope.buildingId, floorId });
                    } else {
                      const r = (ix.roomsOf.get(floorId) ?? [])[0];
                      setScope(
                        r
                          ? { kind: "room", buildingId: scope.buildingId, floorId, roomId: r.id }
                          : { kind: "floor", buildingId: scope.buildingId, floorId },
                      );
                    }
                  }}
                  options={curBuildingFloors.map((f) => ({ value: f.id, label: f.floorName }))}
                />
              </>
            )}
            {scope.kind === "room" && (
              <>
                <span className="muted">›</span>
                <Select
                  size="small"
                  style={{ minWidth: 100 }}
                  value={scope.roomId}
                  onChange={(roomId) => setScope({ kind: "room", buildingId: scope.buildingId, floorId: scope.floorId, roomId })}
                  options={curFloorRooms.map((r) => ({ value: r.id, label: r.roomName }))}
                />
              </>
            )}
          </div>

          {/* 筛选 + 全选可删 */}
          <div className="bsort-ctrl-row">
            <Segmented
              size="small"
              value={filter}
              onChange={(v) => setFilter(v as FilterKind)}
              options={[
                { value: "all", label: `全部 (${counts.total})` },
                { value: "deletable", label: `可删除 (${counts.deletable})` },
                { value: "blocked", label: `有入住 (${counts.blocked})` },
              ]}
            />
            <Input
              size="small"
              allowClear
              style={{ width: 200 }}
              prefix={<SearchOutlined style={{ color: "#8A8FA8" }} />}
              placeholder={mode === "rooms" ? "筛选房间 / 楼层 / 长者" : "筛选房间 / 床位 / 长者"}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <span className="grow" />
            <Button
              size="small"
              disabled={visibleDeletableIds.length === 0}
              onClick={() => toggleMany(visibleDeletableIds, !allVisibleSelected)}
            >
              {allVisibleSelected ? "取消全选" : `全选当前可删 (${visibleDeletableIds.length})`}
            </Button>
            {selectedCount > 0 && (
              <Button size="small" type="link" onClick={() => setSelectedIds(new Set())}>
                清空 ({selectedCount})
              </Button>
            )}
          </div>

          {/* 列表区 */}
          <div className="bsort-list">
            {mode === "rooms" ? (
              visibleRooms.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有符合条件的房间" style={{ margin: "40px 0" }} />
              ) : (
                <div className="bsort-rows">
                  {visibleRooms.map((rc) => {
                    const checked = rc.canDelete && selectedIds.has(rc.room.id);
                    const devs = rc.radarCount + rc.bedDeviceCount;
                    return (
                      <div
                        key={rc.room.id}
                        className={`bdel-row${rc.canDelete ? " clickable" : " locked"}${checked ? " sel" : ""}`}
                        onClick={() => rc.canDelete && toggleOne(rc.room.id)}
                      >
                        <Checkbox checked={checked} disabled={!rc.canDelete} onClick={(e) => e.stopPropagation()} onChange={() => rc.canDelete && toggleOne(rc.room.id)} />
                        <div className="bsort-main">
                          <span className="bsort-name">
                            <b>{rc.room.roomName}</b>
                            {rc.place && <small className="muted">{rc.place}</small>}
                          </span>
                          <span className="small muted">
                            {rc.beds.length > 0 ? `${rc.beds.length} 张床` : "无床位"}
                            {devs > 0 ? ` · ${devs} 台设备（删房会解绑）` : ""}
                          </span>
                        </div>
                        {rc.canDelete ? (
                          <span className="muted small">{checked ? "已选" : "可删"}</span>
                        ) : (
                          <span className="bdel-lock">
                            <LockOutlined /> 入住：
                            {rc.occupied
                              .slice(0, 3)
                              .map((b) => b.realName || "已入住")
                              .join("、")}
                            {rc.occupied.length > 3 ? ` 等 ${rc.occupied.length} 人` : ""}（不可删）
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )
            ) : visibleBedClusters.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有符合条件的床位" style={{ margin: "40px 0" }} />
            ) : (
              <div className="bsort-rows">
                {visibleBedClusters.map((c) => {
                  const delIds = c.deletableBeds.map((x) => x.bed.id);
                  const pickedInRoom = delIds.filter((id) => selectedIds.has(id)).length;
                  const allInRoom = delIds.length > 0 && pickedInRoom === delIds.length;
                  const someInRoom = pickedInRoom > 0 && pickedInRoom < delIds.length;
                  return (
                    <div key={c.room.id} className="bdel-cluster">
                      <div className="bdel-cluster-head">
                        <Checkbox
                          disabled={delIds.length === 0}
                          checked={allInRoom}
                          indeterminate={someInRoom}
                          onChange={(e) => toggleMany(delIds, e.target.checked)}
                        />
                        <b>{c.room.roomName}</b>
                        {c.place && <small className="muted">{c.place}</small>}
                        <span className="grow" />
                        <span className="muted small">
                          {delIds.length > 0 ? `${delIds.length} 张空床可删` : "全部已入住"}
                          {c.occupiedCount > 0 ? ` · ${c.occupiedCount} 人在住` : ""}
                        </span>
                      </div>
                      <div className="bdel-beds">
                        {c.beds.map((bc) => {
                          const checked = bc.canDelete && selectedIds.has(bc.bed.id);
                          return (
                            <div
                              key={bc.bed.id}
                              className={`bdel-bed${bc.canDelete ? " clickable" : " locked"}${checked ? " sel" : ""}`}
                              onClick={() => bc.canDelete && toggleOne(bc.bed.id)}
                            >
                              <Checkbox
                                checked={checked}
                                disabled={!bc.canDelete}
                                onClick={(e) => e.stopPropagation()}
                                onChange={() => bc.canDelete && toggleOne(bc.bed.id)}
                              />
                              <span className="bdel-bed-name">{bc.bed.bedName}</span>
                              {bc.bed.bedNumber !== undefined && bc.bed.bedNumber !== null && (
                                <span className="muted mono small">#{bc.bed.bedNumber}</span>
                              )}
                              {bc.deviceCount > 0 && (
                                <Tag style={{ margin: 0, fontSize: 11, lineHeight: "18px", padding: "0 4px" }}>{bc.deviceCount} 设备</Tag>
                              )}
                              <span className="grow" />
                              {!bc.canDelete && (
                                <span className="bdel-lock small">
                                  <LockOutlined /> {bc.bed.realName ?? "已入住"} · 不可删
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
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

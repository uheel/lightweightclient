import { api, isAbortError } from "@radar/core";
import type { Bed, MemberHit, MemberRow, Relative } from "../api/member";
import { pool } from "../scenes/plan";
import type { MemberState } from "./MemberDetail";

export type BatchRelMode = "add" | "remove";
export type BatchRelAction = "add" | "remove" | "skip" | "error";

export interface BatchRelTarget {
  mode: BatchRelMode;
  phoneNumber: string;
  /** 添加模式必填；删除模式选填（填写时需姓名与手机号同时匹配） */
  realName: string;
  /** 添加模式必填（对应 FAMILY_RELATIONS 字典值） */
  relationshipType?: number;
}

export interface BatchRelPlanRow {
  member: MemberRow;
  bed?: Bed;
  state: MemberState;
  relatives: Relative[];
  matched: Relative[];
  action: BatchRelAction;
  reason: string;
}

export type BatchRelExecStatus = "waiting" | "running" | "verifying" | "ok" | "fail" | "aborted";

export interface BatchRelExecResult {
  status: BatchRelExecStatus;
  text: string;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 去除手机号中的空白与短横线 */
export function normalizePhone(raw?: string): string {
  return (raw ?? "").replace(/[\s-]/g, "").trim();
}

/** 校验手机号格式，合法时返回 undefined */
export function validatePhone(raw: string): string | undefined {
  const p = normalizePhone(raw);
  if (!p) return "请输入手机号";
  if (!/^\+?\d{5,20}$/.test(p)) return "手机号格式不正确，请只填写数字";
  return undefined;
}

/** 删除模式：按完整手机号（及可选姓名）筛选匹配的亲友条目 */
export function matchRelativesForRemove(relatives: Relative[], phoneNumber: string, nameFilter?: string): Relative[] {
  const phone = normalizePhone(phoneNumber);
  const name = (nameFilter ?? "").trim();
  return relatives.filter((r) => {
    if (normalizePhone(r.phoneNumber) !== phone) return false;
    if (name && (r.realName ?? "").trim() !== name) return false;
    return true;
  });
}

/** 根据单名长者当前的亲友列表，生成该行的批量执行计划 */
export function planMemberRelative(opts: {
  mode: BatchRelMode;
  member: MemberRow;
  bed?: Bed;
  state: MemberState;
  relatives: Relative[];
  phoneNumber: string;
  realName?: string;
  selfMemberId?: string;
}): BatchRelPlanRow {
  const { mode, member, bed, state, relatives, selfMemberId } = opts;
  const phone = normalizePhone(opts.phoneNumber);
  const name = (opts.realName ?? "").trim();

  if (mode === "add") {
    if (selfMemberId && member.id === selfMemberId) {
      return {
        member,
        bed,
        state,
        relatives,
        matched: [],
        action: "skip",
        reason: "此用户即该手机号本人，跳过",
      };
    }
    const existing = relatives.filter((r) => normalizePhone(r.phoneNumber) === phone || (!!selfMemberId && r.memberId === selfMemberId));
    if (existing.length > 0) {
      const names = existing.map((r) => r.realName || r.phoneNumber || r.memberId).join("、");
      return {
        member,
        bed,
        state,
        relatives,
        matched: existing,
        action: "skip",
        reason: `已绑定该亲友（${names}）`,
      };
    }
    return {
      member,
      bed,
      state,
      relatives,
      matched: [],
      action: "add",
      reason: "待添加",
    };
  }

  const matched = matchRelativesForRemove(relatives, phone, name);
  if (matched.length > 0) {
    const names = matched.map((r) => `${r.realName}${r.phoneNumber ? ` (${r.phoneNumber})` : ""}`).join("、");
    return {
      member,
      bed,
      state,
      relatives,
      matched,
      action: "remove",
      reason: `待解除：${names}`,
    };
  }
  return {
    member,
    bed,
    state,
    relatives,
    matched: [],
    action: "skip",
    reason: "未绑定该亲友",
  };
}

/** 分页拉取指定长者的全部亲友（支持取消，并兼容服务端分页条数上限） */
export async function fetchAllRelatives(memberId: string, signal?: AbortSignal): Promise<Relative[]> {
  const list: Relative[] = [];
  const seen = new Set<string>();
  const pageSize = 100;
  let current = 1;

  while (true) {
    const res = await api.get<Relative[]>("/api/member/relatives/pages", {
      params: { current, pageSize },
      filter: { memberId },
      signal,
    });
    const rows = res.data ?? [];
    const fresh = rows.filter((r) => r.memberId && !seen.has(r.memberId));
    for (const r of fresh) {
      seen.add(r.memberId);
      list.push(r);
    }
    if (!rows.length || !fresh.length) break;
    if (typeof res.total === "number" && list.length >= res.total) break;
    if (rows.length < 10) break;
    current++;
  }
  return list;
}

/** 按完整手机号查找当前机构内的已有长者（支持取消） */
export async function findMemberByPhoneAbortable(phone: string, signal?: AbortSignal): Promise<MemberHit | undefined> {
  const normalized = normalizePhone(phone);
  if (!normalized) return undefined;
  const list =
    (
      await api.get<{ id: string; realName: string; checkType?: number }[]>("/api/member/pages", {
        params: { current: 1, pageSize: 20 },
        filter: { phoneNumber: normalized },
        signal,
      })
    ).data ?? [];
  for (const m of list) {
    const detail = (
      await api.get<{ id: string; realName: string; phoneNumber?: string }>("/api/member", {
        params: { id: m.id },
        signal,
      })
    ).data;
    if (normalizePhone(detail?.phoneNumber) === normalized) {
      return { memberId: m.id, realName: m.realName, phoneNumber: normalized, checkType: m.checkType };
    }
  }
  return undefined;
}

async function addRelativeAbortable(
  memberId: string,
  r: { realName: string; phoneNumber: string; relationshipType: number },
  signal?: AbortSignal,
) {
  await api.post("/api/member/relatives", { memberId, ...r, relationshipType: String(r.relationshipType) }, { signal });
}

async function removeRelativeAbortable(memberId: string, relatedMemberId: string, signal?: AbortSignal) {
  await api.del("/api/member/relatives", { params: { memberId, relatedMemberId }, signal });
}

export interface ScanBatchResult {
  rows: BatchRelPlanRow[];
  selfHit?: MemberHit;
  aborted: boolean;
}

/** 扫描所选长者的现有亲友并生成预览计划 */
export async function scanBatchRelatives(opts: {
  members: MemberRow[];
  bedOf: (id: string) => Bed | undefined;
  stateOf: (id: string) => MemberState;
  target: BatchRelTarget;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}): Promise<ScanBatchResult> {
  const { members, bedOf, stateOf, target, concurrency = 4, signal, onProgress } = opts;
  const phone = normalizePhone(target.phoneNumber);
  onProgress?.(0, members.length);

  let selfHit: MemberHit | undefined;
  try {
    selfHit = await findMemberByPhoneAbortable(phone, signal);
  } catch (e) {
    if (isAbortError(e)) return { rows: [], aborted: true };
  }

  const out: (BatchRelPlanRow | undefined)[] = new Array(members.length);
  let done = 0;

  await pool(
    members,
    concurrency,
    async (member, i) => {
      const bed = bedOf(member.id);
      const state = stateOf(member.id);
      try {
        const relatives = await fetchAllRelatives(member.id, signal);
        out[i] = planMemberRelative({
          mode: target.mode,
          member,
          bed,
          state,
          relatives,
          phoneNumber: phone,
          realName: target.realName,
          selfMemberId: selfHit?.memberId,
        });
      } catch (e) {
        if (isAbortError(e)) return;
        out[i] = {
          member,
          bed,
          state,
          relatives: [],
          matched: [],
          action: "error",
          reason: `扫描失败：${errText(e)}`,
        };
      } finally {
        done++;
        onProgress?.(done, members.length);
      }
    },
    signal,
  );

  return {
    rows: out.filter((r): r is BatchRelPlanRow => Boolean(r)),
    selfHit,
    aborted: Boolean(signal?.aborted),
  };
}

/** 批量执行添加或删除亲友，并在执行完成后对成功项自动复核 */
export async function executeBatchRelatives(opts: {
  rows: BatchRelPlanRow[];
  target: BatchRelTarget;
  concurrency?: number;
  signal?: AbortSignal;
  onRowResult: (memberId: string, result: BatchRelExecResult) => void;
  onPhase?: (phase: "execute" | "verify", done: number, total: number) => void;
}): Promise<{ succeeded: number; failed: number; aborted: boolean }> {
  const { rows, target, concurrency = 4, signal, onRowResult, onPhase } = opts;
  const phone = normalizePhone(target.phoneNumber);
  const name = target.realName.trim();
  const succeededRows: BatchRelPlanRow[] = [];
  const started = new Set<string>();
  let execDone = 0;
  let failed = 0;

  onPhase?.("execute", 0, rows.length);

  const runOne = async (row: BatchRelPlanRow) => {
    started.add(row.member.id);
    if (signal?.aborted) {
      onRowResult(row.member.id, { status: "aborted", text: "已停止" });
      return;
    }
    onRowResult(row.member.id, { status: "running", text: target.mode === "add" ? "添加中" : "解除中" });
    try {
      if (target.mode === "add") {
        if (!target.relationshipType) throw new Error("未选择亲友关系");
        await addRelativeAbortable(
          row.member.id,
          { realName: name, phoneNumber: phone, relationshipType: target.relationshipType },
          signal,
        );
        succeededRows.push(row);
        onRowResult(row.member.id, { status: "ok", text: "已添加" });
      } else {
        for (const rel of row.matched) {
          await removeRelativeAbortable(row.member.id, rel.memberId, signal);
        }
        succeededRows.push(row);
        onRowResult(row.member.id, { status: "ok", text: `已解除 ${row.matched.length} 条` });
      }
    } catch (e) {
      if (isAbortError(e)) {
        onRowResult(row.member.id, { status: "aborted", text: "已停止" });
      } else {
        failed++;
        onRowResult(row.member.id, { status: "fail", text: errText(e) });
      }
    } finally {
      execDone++;
      onPhase?.("execute", execDone, rows.length);
    }
  };

  // 添加模式先顺序执行第一条，避免新手机号首次并发创建亲友档案时产生竞态
  if (target.mode === "add" && rows.length > 0) {
    await runOne(rows[0]!);
    if (!signal?.aborted && rows.length > 1) {
      await pool(rows.slice(1), concurrency, runOne, signal);
    }
  } else {
    await pool(rows, concurrency, runOne, signal);
  }

  if (signal?.aborted) {
    for (const row of rows) {
      if (!started.has(row.member.id)) {
        onRowResult(row.member.id, { status: "aborted", text: "已停止" });
      }
    }
    return { succeeded: succeededRows.length, failed, aborted: true };
  }

  // 自动复核：确认平台侧亲友关系已按预期写入/解除
  let verifiedOk = 0;
  let verifyDone = 0;
  if (succeededRows.length > 0) {
    onPhase?.("verify", 0, succeededRows.length);
    await pool(
      succeededRows,
      concurrency,
      async (row) => {
        if (signal?.aborted) return;
        onRowResult(row.member.id, { status: "verifying", text: "复核中" });
        try {
          const latest = await fetchAllRelatives(row.member.id, signal);
          if (target.mode === "add") {
            const bound = latest.some((r) => normalizePhone(r.phoneNumber) === phone);
            if (bound) {
              verifiedOk++;
              onRowResult(row.member.id, { status: "ok", text: "已添加并复核通过" });
            } else {
              failed++;
              onRowResult(row.member.id, { status: "fail", text: "复核未发现该亲友记录" });
            }
          } else {
            const leftover = matchRelativesForRemove(latest, phone, name);
            if (leftover.length === 0) {
              verifiedOk++;
              onRowResult(row.member.id, { status: "ok", text: `已解除 ${row.matched.length} 条并复核清空` });
            } else {
              failed++;
              onRowResult(row.member.id, { status: "fail", text: `复核仍有 ${leftover.length} 条残留` });
            }
          }
        } catch (e) {
          if (isAbortError(e)) {
            onRowResult(row.member.id, { status: "aborted", text: "复核已停止" });
          } else {
            failed++;
            onRowResult(row.member.id, { status: "fail", text: `复核失败：${errText(e)}` });
          }
        } finally {
          verifyDone++;
          onPhase?.("verify", verifyDone, succeededRows.length);
        }
      },
      signal,
    );
  }

  return { succeeded: verifiedOk, failed, aborted: Boolean(signal?.aborted) };
}

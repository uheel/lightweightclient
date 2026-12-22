import type { Radar } from "../api/device";
import { BATHROOM, BEDROOM } from "../rooms/installArea";
import { INSTALL_AREA, type LayoutRange, type RadarLayout, type Scene, type SceneTemplate } from "../api/scene";
import {
  adaptSceneToDevice,
  checkRecipeCompatibility,
  getRecipe,
  isRecipeSupported,
  maxDurationMinutes,
  supportsLeaveDelay,
  synthesizeRecipe,
  validateSceneContext,
  type CustomAlarmPreset,
  type RecipeParams,
} from "./synthesizer";

/**
 * 批量场景：每台设备要怎么改。
 * 平台保存是整体覆盖，所以启用 = 把模板场景加进列表，禁用 = 从列表里去掉，其他场景原样带回。
 */

export type Choice = "keep" | "enable" | "disable";

interface AreaNeed {
  label: string;
  match: (r: LayoutRange) => boolean;
}

const BED: AreaNeed = { label: "监护床", match: (r) => r.type === 5 };
const space = (code: number, label: string): AreaNeed => ({ label, match: (r) => r.spaceType === code });

/** 涉及区域的场景要对应哪种区域（监护床只能有一个；其他按"空间区域类型"找） */
export const AREA_NEED: Record<string, AreaNeed> = {
  离床告警: BED,
  入床提醒: BED,
  过度睡眠: BED,
  延迟离床报警: BED,
  离床延迟报警: BED,
  呼吸暂停: BED,
  马桶久坐: space(56, "马桶区域"),
  淋浴过久: space(57, "淋浴区域"),
  久坐提醒: space(52, "沙发区域"),
};

/** 能填"离开多久后告警"（分钟）的场景：不填 = 模板原样，一离开就告警 */
export const LEAVE_DELAY = new Set(["离床告警"]);
/** 平台自带的延迟离床模板：6 型区域写死成 1（一般是门），13 型下发回 code 100，用离床告警 + 离开分钟数代替 */
export const DELAY_TEMPLATES = new Set(["延迟离床报警", "离床延迟报警"]);
/** 13 型不收超时类型场景，离开多久表达不了 */
export const leaveDelayOk = (deviceType?: number) => deviceType !== 13;

/** 只适合某类房间的场景：雷达安装区域要对得上 */
export const INSTALL_NEED: Record<string, number> = { 进入卧室: BEDROOM, 进入客厅: 2, 进入卫生间: BATHROOM };

const AREA_PROPS = new Set(["QL_event_area_ID", "QL_event_area"]);
/** 表达式里的区域条件，例如 COUNT_2D(QL_event_area_ID_data,"==",1,">=",1,0,5) */
const AREA_EXPR = /(QL_event_area(?:_ID)?_data\s*,\s*"==\s*"\s*,\s*)(\{\{area\}\}|-?\d+)/g;
const EXPR_KEYS = ["normalExpression", "interExpression", "exitExpression"] as const;

/** COUNT 时取值比较在 countTarget，REAL 时在 target */
const areaField = (c: { aggregation?: string }) => (c.aggregation === "COUNT" ? "countTarget" : "target");

/** 模板里写的区域值（{{area}} 或写死的编号） */
export function templateAreaValues(s: Scene) {
  const out = new Set<string>();
  for (const c of s.conditions ?? []) {
    if (c.property && AREA_PROPS.has(c.property)) out.add(String(c[areaField(c)] ?? ""));
  }
  for (const k of EXPR_KEYS) {
    const e = s[k];
    if (typeof e === "string") for (const m of e.matchAll(AREA_EXPR)) out.add(m[2]!);
  }
  if (JSON.stringify(s).includes("{{area}}")) out.add("{{area}}");
  return [...out];
}

const stripId = <T extends { id?: string }>({ id: _id, ...rest }: T) => rest;

/** 模板场景转成新场景：场景、条件、动作都去掉 id，由平台重新分配 */
function fromTemplate(t: Scene): Scene {
  return {
    ...stripId(t),
    sceneName: t.sceneName,
    isDisabled: false,
    conditions: t.conditions?.map(stripId),
    actions: t.actions?.map(stripId),
  };
}

/** 把区域条件改成指定区域编号 */
function fillArea(s: Scene, index: number): Scene {
  const v = String(index);
  const out: Scene = {
    ...s,
    conditions: s.conditions?.map((c) => {
      const n = { ...c };
      for (const [k, val] of Object.entries(n)) if (val === "{{area}}") n[k] = v;
      if (c.property && AREA_PROPS.has(c.property)) n[areaField(c)] = v;
      return n;
    }),
  };
  for (const k of EXPR_KEYS) {
    const e = s[k];
    if (typeof e === "string") out[k] = e.replace(AREA_EXPR, `$1${v}`).split("{{area}}").join(v);
  }
  return out;
}

export type OpKind = "add" | "replace" | "remove" | "same" | "absent" | "skip";

export interface SceneOp {
  name: string;
  kind: OpKind;
  note?: string;
}

export interface DevicePlan {
  device: Radar;
  ops: SceneOp[];
  /** 要下发的完整场景列表；没有变化或不能下发时为空 */
  scenes?: Scene[];
  /** 会被清掉的已停用场景数（平台保存时也会清掉） */
  dropped: number;
  /** 整台设备不下发的原因 */
  blocked?: string;
  /** 读取设备场景或房间失败 */
  error?: string;
}

/** 每个（型号, 场景名）用哪个模板：同名取最近更新的 */
export function pickTemplates(templates: SceneTemplate[]) {
  const m = new Map<string, SceneTemplate>();
  for (const t of templates) {
    const k = `${t.deviceType}|${t.templateName}`;
    const cur = m.get(k);
    if (!cur || (t.updatedAt ?? "") > (cur.updatedAt ?? "")) m.set(k, t);
  }
  return m;
}

export const tplKey = (deviceType: number | undefined, name: string) => `${deviceType}|${name}`;

export function planDevice(opts: {
  device: Radar;
  current: Scene[];
  layout?: RadarLayout;
  choices: [string, Choice][];
  /** 型号 + 场景名 → 模板场景定义 */
  templateScene: (deviceType: number | undefined, name: string) => Scene | undefined;
  overwrite: boolean;
  /** 场景名 → 离开多少分钟后告警（只对 LEAVE_DELAY 里的场景） */
  leaveMinutes?: Record<string, number>;
}): DevicePlan {
  const { device, current, layout, choices, templateScene, overwrite, leaveMinutes } = opts;
  const list = current.filter((s) => !s.isDisabled);
  const dropped = current.length - list.length;
  const ops: SceneOp[] = [];

  for (const [name, choice] of choices) {
    if (choice === "keep") continue;
    const at = list.findIndex((s) => s.sceneName === name);

    if (choice === "disable") {
      if (at < 0) ops.push({ name, kind: "absent", note: "本来没有" });
      else {
        list.splice(at, 1);
        ops.push({ name, kind: "remove" });
      }
      continue;
    }

    const tpl = templateScene(device.deviceType, name);
    if (!tpl) {
      ops.push({ name, kind: "skip", note: "这个型号没有该场景模板" });
      continue;
    }
    // 填了离开分钟数：13 型按一离开就告警；不勾覆盖时，设备上的分钟数和填的一样才算不变
    const leave = LEAVE_DELAY.has(name) ? leaveMinutes?.[name] : undefined;
    const delay = leave !== undefined && leaveDelayOk(device.deviceType) ? leave : undefined;
    const delayNote =
      leave === undefined ? undefined : delay !== undefined ? `离开 ${delay} 分钟后告警` : "13 型不收延迟场景，按一离开就告警";
    if (at >= 0 && !overwrite && (leave === undefined || durationOf(list[at]!) === delay)) {
      ops.push({ name, kind: "same", note: ["已启用，保持原设置", delayNote].filter(Boolean).join("；") });
      continue;
    }
    const inst = INSTALL_NEED[name];
    if (inst !== undefined && layout?.installArea !== inst) {
      const cur = layout?.installArea !== undefined ? INSTALL_AREA[layout.installArea] ?? `区域 ${layout.installArea}` : "未设置";
      ops.push({ name, kind: "skip", note: `雷达安装区域是"${cur}"，不是"${INSTALL_AREA[inst]}"` });
      continue;
    }

    let scene = fromTemplate(tpl);
    let note: string | undefined;
    const before = templateAreaValues(tpl);
    if (before.length) {
      const need = AREA_NEED[name];
      if (!need) {
        ops.push({ name, kind: "skip", note: "模板涉及区域，但不知道该对应哪种区域" });
        continue;
      }
      if (!layout) {
        ops.push({ name, kind: "skip", note: device.roomId ? "房间布局里没有这台雷达" : "设备未绑定房间" });
        continue;
      }
      const r = layout.ranges.find(need.match);
      if (!r) {
        ops.push({ name, kind: "skip", note: `户型里没有${need.label}` });
        continue;
      }
      scene = fillArea(scene, r.index);
      // 模板里写死的编号和户型不一致时提示一下（{{area}} 占位符不算）
      const fixed = before.filter((v) => v !== "{{area}}" && v !== String(r.index));
      note = `${need.label} = 区域 ${r.index}${fixed.length ? `（模板里写的是 ${fixed.join(" / ")}）` : ""}`;
    }
    if (delay !== undefined) {
      try {
        scene = toTimeout(scene, delay, "leave");
      } catch (e) {
        ops.push({ name, kind: "skip", note: e instanceof Error ? e.message : String(e) });
        continue;
      }
    }
    if (delayNote) note = [note, delayNote].filter(Boolean).join(" · ");

    if (at >= 0) {
      list[at] = { ...scene, id: list[at]!.id };
      ops.push({ name, kind: "replace", note });
    } else {
      list.push(scene);
      ops.push({ name, kind: "add", note });
    }
  }

  const changed = ops.some((o) => o.kind === "add" || o.kind === "replace" || o.kind === "remove");
  const blocked = changed && !device.isOnline ? "设备离线" : changed && device.isDisabled ? "设备已停用" : undefined;
  return {
    device,
    ops,
    dropped,
    blocked,
    scenes: changed && !blocked ? list.map((s) => ({ ...s, isDisabled: false })) : undefined,
  };
}

/** 区域条件属性 → 同型号的人员事件属性（退出表达式里看"离开区域"用）：6 型 QL_event_type，13 型 QL_target_event */
const EVENT_PROP: Record<string, string> = { QL_event_area_ID: "QL_event_type", QL_event_area: "QL_target_event" };

/** COUNT 条件的表达式写法：COUNT_2D(属性_data, 取值比较, 取值, 条数比较, 条数, 0, 最近几条)，和平台模板（延迟离床报警）一致 */
const count2d = (prop: string, countOp: string, countTarget: unknown, op: string, target: unknown, range: unknown) =>
  `COUNT_2D(${prop}_data,"${countOp}",${countTarget},"${op}",${target},0,${range})`;

/** 时长从什么时候起算：stay = 在区域里待够 N 分钟（久坐，离开区域就重新计时）；leave = 离开区域 N 分钟还没回来（离床，回到区域就取消） */
export type DurationMode = "stay" | "leave";

/**
 * 把模板改成超时类型（"延迟表达式"，设备自己计时，不受记录条数限制）。
 * 进入表达式 = 模板的 COUNT 条件逐条换成 COUNT_2D，timeout = N 分钟；退出表达式看 mode：
 * stay（久坐：区域 + 坐姿）退出 = 离开该区域（人员事件 4 + 区域 ID）；leave（离床：离开事件 4 + 监护床）退出 = 回到该区域（人员事件 3 + 区域 ID）。
 * 2026-10-21 距离测试 …6711（6 型）真人实测久坐：坐下后 123 秒（timeout 120）触发一次，一直坐着不重复。
 * 条件 sys_duration、场景 duration 在 6 型上都不能这样用（前者一直不触发，后者整条下发设备不应答）。
 */
function toTimeout(s: Scene, minutes: number, mode: DurationMode = "stay"): Scene {
  const conds = s.conditions ?? [];
  if (!conds.length || conds.some((c) => c.aggregation !== "COUNT" || !c.property)) throw new Error("模板条件不是按记录统计的，不能设时长");
  const area = conds.find((c) => AREA_PROPS.has(c.property!));
  if (!area) throw new Error("模板里没有区域条件，不能设时长");
  const inter = conds.map((c) => count2d(c.property!, c.countOperator ?? "==", c.countTarget, c.operator ?? ">=", c.target, c.range ?? 1)).join(" and ");
  const exit = `${count2d(EVENT_PROP[area.property!]!, "==", mode === "leave" ? 3 : 4, ">=", 1, 3)} and ${count2d(area.property!, "==", area.countTarget, ">=", 1, 3)}`;
  const { conditions: _c, relation: _r, duration: _d, ...rest } = s;
  return { ...rest, conditionType: "timeout", timeout: minutes * 60, interExpression: inter, exitExpression: exit };
}

/** 13 型每秒一条人员记录 */
const RECORDS_PER_MINUTE = 60;
/** 13 型每个目标最多存的记录条数（用户告知，2026-10-22）；实测 400 条可以，超过 600 的窗口永远凑不满 */
const MAX_RECORDS = 600;

/** "待够 N 分钟"最多能设多少分钟：13 型受记录条数限制，其他型号用超时类型，按平台的 1～999 */
export const maxMinutes = (deviceType?: number) => (deviceType === 13 ? MAX_RECORDS / RECORDS_PER_MINUTE : 999);

/**
 * 13 型的"待够 N 分钟"：13 型固件不收超时 / 表达式场景（set-tact 回 code 100，平台自带的 13 型离床延迟报警模板也一样），只能用条件列表。
 * 区域、坐姿条件都改成"最近 N × 60 条全满足"（全是该区域、全是坐）；触发间隔设成 N 分钟，一直坐着时每 N 分钟提醒一次。
 * 2026-10-22 ultra跌倒雷达 …C50D 真人实测：最近 120 / 300 / 400 条分别在进入区域后 119 / 296 / 396 秒触发；更长的还没测，每人存多少条不知道。
 */
function toLongWindow(s: Scene, minutes: number): Scene {
  const n = minutes * RECORDS_PER_MINUTE;
  if (n > MAX_RECORDS) throw new Error(`13 型最多 ${MAX_RECORDS / RECORDS_PER_MINUTE} 分钟（每人最多存 ${MAX_RECORDS} 条记录，每秒一条）`);
  const conds = s.conditions ?? [];
  const area = conds.find((c) => c.property && AREA_PROPS.has(c.property) && c.aggregation === "COUNT");
  if (!area) throw new Error("模板里没有按记录统计的区域条件，不能设时长");
  // 区域和坐姿都按时长取同样的条数、条条满足（模板的坐姿只看最近 5 条，下发后人一坐下、区域凑满就触发）
  return {
    ...s,
    maskTime: minutes,
    conditions: conds.map((c) => (c.aggregation === "COUNT" ? { ...c, range: String(n), operator: "==", target: String(n) } : c)),
  };
}

/** 设时长的写法：13 型只能用加长区域条件（只能表达"待够"，离开多久表达不了），其他型号用超时类型 */
function withMinutes(s: Scene, minutes: number, deviceType?: number, mode: DurationMode = "stay") {
  if (deviceType !== 13) return toTimeout(s, minutes, mode);
  if (mode === "leave") throw new Error("13 型不收超时类型场景，离开多久后告警设不了");
  return toLongWindow(s, minutes);
}

/** 场景要待够/离开几分钟才触发：超时类型看 timeout；12 型看 rs_outbed/inbed_duration；13 型看 COUNT 窗口记录数（至少 1 分钟） */
export function durationOf(s: Scene) {
  if (s.conditionType === "timeout") {
    const sec = Number(s.timeout);
    return Number.isFinite(sec) && sec > 0 ? Math.max(1, Math.round(sec / 60)) : undefined;
  }
  const rsDur = s.conditions?.find((c) => c.property === "rs_outbed_duration" || c.property === "rs_inbed_duration");
  if (rsDur && rsDur.target !== undefined) {
    const m = Number(rsDur.target);
    if (Number.isFinite(m) && m >= 1) return Math.round(m);
  }
  const longCond = s.conditions?.find((c) => {
    if (c.aggregation !== "COUNT") return false;
    const n = Number(c.range);
    return c.operator === "==" && Number(c.target) === n && n >= RECORDS_PER_MINUTE;
  });
  return longCond ? Math.round(Number(longCond.range) / RECORDS_PER_MINUTE) : undefined;
}

/**
 * 单台设备开 / 关一个场景，返回要下发的完整列表（已停用的场景平台保存时也会清掉，这里同样不带）。
 * 开：用模板场景替换同名场景（没有就加上），涉及区域时填 area，给了 duration（分钟）时按 mode 改成待够 / 离开这么久才触发；关：去掉 names 里的所有同名场景。
 */
/** 场景动作：呼叫管理主机（雷达拨紧急号码 talk_master_number，不带参数）、播放本地音频 */
export const CALL_MASTER = "Service_call_master";
export const PLAY_AUDIO = "Service_play_audiofile";

export const callsMaster = (s?: Scene) => !!s?.actions?.some((a) => a.name === CALL_MASTER);
export const playsAudio = (s?: Scene) => !!s?.actions?.some((a) => a.name === PLAY_AUDIO);

/** 加上或去掉"呼叫管理主机"动作。平台规定和"播放本地音频"只能二选一 */
export function withCallMaster(s: Scene, on: boolean): Scene {
  const rest = (s.actions ?? []).filter((a) => a.name !== CALL_MASTER);
  if (on && playsAudio(s)) throw new Error("这个场景会播放音频，平台规定播放音频和呼叫管理主机只能二选一");
  return { ...s, actions: on ? [...rest, { type: "method", name: CALL_MASTER }] : rest };
}

export function toggleScene(
  current: Scene[],
  names: string[],
  tpl?: { name: string; scene: Scene; area?: number; duration?: number; mode?: DurationMode; deviceType?: number; callMaster?: boolean },
) {
  const list = current.filter((s) => !s.isDisabled && !names.includes(s.sceneName));
  if (tpl) {
    let scene = fromTemplate(tpl.scene);
    if (templateAreaValues(tpl.scene).length) {
      if (tpl.area === undefined) throw new Error("没有选区域");
      scene = fillArea(scene, tpl.area);
    }
    if (tpl.duration !== undefined) scene = withMinutes(scene, tpl.duration, tpl.deviceType, tpl.mode);
    if (tpl.callMaster !== undefined) scene = withCallMaster(scene, tpl.callMaster);
    const old = current.find((s) => !s.isDisabled && s.sceneName === tpl.name);
    list.push(old ? { ...scene, id: old.id } : scene);
  }
  return list.map((s) => ({ ...s, isDisabled: false }));
}

/**
 * 无模板更新 / 新增一条场景到设备完整列表：
 * - 去掉已停用场景（与平台保存逻辑一致）；
 * - 若 replaceNames（或同 sceneName）已存在则原地保留其 id 并替换为新规则；否则追加；
 * - 仅替换指定场景，设备上其他场景原样带回。
 */
export function upsertScene(current: Scene[], next: Scene, replaceNames?: string[]): Scene[] {
  const active = current.filter((s) => !s.isDisabled);
  const targets = new Set([next.sceneName, ...(replaceNames ?? [])]);
  const old = active.find((s) => targets.has(s.sceneName));
  const rest = active.filter((s) => !targets.has(s.sceneName));
  const merged: Scene = { ...next, ...(old?.id ? { id: old.id } : {}), isDisabled: false };
  return [...rest, merged].map((s) => ({ ...s, isDisabled: false }));
}

/** 从设备场景列表中移除指定名称（或别名）的场景 */
export function removeScenes(current: Scene[], names: string[]): Scene[] {
  const drop = new Set(names);
  return current
    .filter((s) => !s.isDisabled && !drop.has(s.sceneName))
    .map((s) => ({ ...s, isDisabled: false }));
}

export interface BatchRecipeChoice {
  kind: "recipe";
  recipeId: string;
  choice: Choice;
  params?: RecipeParams;
}

export interface BatchCustomChoice {
  kind: "custom";
  preset: CustomAlarmPreset;
  choice: Choice;
}

export type BatchAlarmChoice = BatchRecipeChoice | BatchCustomChoice;

/**
 * 无模板批量场景规划：按每台设备的型号、区域布置自动合成配方或适配自定义场景，彻底不再查平台模板。
 */
export function planDeviceSynthesized(opts: {
  device: Radar;
  current: Scene[];
  layout?: RadarLayout;
  items: BatchAlarmChoice[];
  overwrite: boolean;
}): DevicePlan {
  const { device, current, layout, items, overwrite } = opts;
  const list = current.filter((s) => !s.isDisabled);
  const dropped = current.length - list.length;
  const ops: SceneOp[] = [];

  for (const item of items) {
    if (item.choice === "keep") continue;

    if (item.kind === "recipe") {
      const recipe = getRecipe(item.recipeId);
      if (!recipe) continue;
      const targetName = item.params?.sceneName?.trim() || recipe.name;
      const matchNames = new Set([targetName, recipe.name, ...recipe.aliases]);
      const at = list.findIndex((s) => matchNames.has(s.sceneName));

      if (item.choice === "disable") {
        if (at < 0) ops.push({ name: targetName, kind: "absent", note: "本来没有" });
        else {
          for (let i = list.length - 1; i >= 0; i--) {
            if (matchNames.has(list[i]!.sceneName)) list.splice(i, 1);
          }
          ops.push({ name: targetName, kind: "remove" });
        }
        continue;
      }

      if (!isRecipeSupported(recipe.id, device.deviceType)) {
        ops.push({ name: targetName, kind: "skip", note: "该型号不支持此告警规则" });
        continue;
      }

      const rawMin = item.params?.minutes;
      let effMin = rawMin;
      const notes: string[] = [];

      if (recipe.leaveDelay && rawMin && rawMin > 0) {
        if (!supportsLeaveDelay(device.deviceType)) {
          effMin = 0;
          notes.push("13 型不收延迟场景，按一离开就告警");
        } else {
          notes.push(`离开 ${rawMin} 分钟未回告警`);
        }
      } else if (recipe.stayDuration) {
        const want = rawMin ?? recipe.stayDuration.defaultMin;
        const cap = maxDurationMinutes(device.deviceType);
        effMin = Math.min(want, cap);
        notes.push(effMin < want ? `超过 ${effMin} 分钟（13 型上限）` : `超过 ${effMin} 分钟`);
      }

      if (at >= 0 && !overwrite) {
        ops.push({ name: targetName, kind: "same", note: "已启用，保持原设置" });
        continue;
      }

      let areaIndex = item.params?.areaIndex;
      const needsLayoutCheck =
        device.deviceType !== 12 &&
        device.deviceType !== 16 &&
        device.deviceType !== 2 &&
        device.deviceType !== 1 &&
        device.deviceType !== 5;
      if (needsLayoutCheck) {
        if (!layout && (recipe.area || recipe.requiresBedZone)) {
          ops.push({ name: targetName, kind: "skip", note: device.roomId ? "房间布局里没有这台雷达" : "设备未绑定房间" });
          continue;
        }
        const compat = checkRecipeCompatibility(recipe, {
          deviceType: device.deviceType,
          workingType: layout?.workingType,
          zones: layout ? layout.ranges : undefined,
          areaMode: "auto",
        });
        if (!compat.ok) {
          ops.push({ name: targetName, kind: "skip", note: compat.reason || "当前模式或区域不满足" });
          continue;
        }
        if (recipe.area && areaIndex === undefined && compat.matchedArea !== undefined) {
          areaIndex = compat.matchedArea;
          const matched = layout?.ranges.find((r) => r.index === areaIndex);
          notes.unshift(`区域 ${areaIndex}${matched?.text ? ` (${matched.text})` : ""}`);
        }
      }

      if (item.params?.timeRange) notes.push(`时段 ${item.params.timeRange}`);

      try {
        const scene = synthesizeRecipe(recipe.id, device.deviceType, {
          ...item.params,
          areaIndex,
          minutes: effMin,
        });
        if (at >= 0) {
          const oldId = list[at]!.id;
          for (let i = list.length - 1; i >= 0; i--) {
            if (matchNames.has(list[i]!.sceneName)) list.splice(i, 1);
          }
          list.push(oldId ? { ...scene, id: oldId } : scene);
          ops.push({ name: targetName, kind: "replace", note: notes.join(" · ") || undefined });
        } else {
          list.push(scene);
          ops.push({ name: targetName, kind: "add", note: notes.join(" · ") || undefined });
        }
      } catch (e) {
        ops.push({ name: targetName, kind: "skip", note: e instanceof Error ? e.message : String(e) });
      }
      continue;
    }

    // 自定义方案
    const preset = item.preset;
    const name = preset.scene.sceneName || preset.name;
    const at = list.findIndex((s) => s.sceneName === name);

    if (item.choice === "disable") {
      if (at < 0) ops.push({ name, kind: "absent", note: "本来没有" });
      else {
        list.splice(at, 1);
        ops.push({ name, kind: "remove" });
      }
      continue;
    }

    if (at >= 0 && !overwrite) {
      ops.push({ name, kind: "same", note: "已启用，保持原设置" });
      continue;
    }

    try {
      const adapted = adaptSceneToDevice(preset.scene, device.deviceType, {
        layout,
        areaRole: preset.areaRole,
      });
      const ctxErrors = validateSceneContext(adapted, device.deviceType, {
        workingType: layout?.workingType,
        zones: layout?.ranges,
      }).filter((x) => x.level === "error");
      if (ctxErrors.length) {
        ops.push({ name, kind: "skip", note: ctxErrors[0]!.text });
        continue;
      }
      if (at >= 0) {
        list[at] = list[at]!.id ? { ...adapted, id: list[at]!.id } : adapted;
        ops.push({ name, kind: "replace", note: "自定义规则" });
      } else {
        list.push(adapted);
        ops.push({ name, kind: "add", note: "自定义规则" });
      }
    } catch (e) {
      ops.push({ name, kind: "skip", note: e instanceof Error ? e.message : String(e) });
    }
  }

  const changed = ops.some((o) => o.kind === "add" || o.kind === "replace" || o.kind === "remove");
  const blocked = changed && !device.isOnline ? "设备离线" : changed && device.isDisabled ? "设备已停用" : undefined;
  return {
    device,
    ops,
    dropped,
    blocked,
    scenes: changed && !blocked ? list.map((s) => ({ ...s, isDisabled: false })) : undefined,
  };
}

/** 并发执行，最多 n 个同时进行；传 signal 时中止后不再启动后续任务 */
export async function pool<T>(items: T[], n: number, fn: (item: T, i: number) => Promise<void>, signal?: AbortSignal) {
  let next = 0;
  const run = async () => {
    while (next < items.length && !signal?.aborted) {
      const i = next++;
      await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
}

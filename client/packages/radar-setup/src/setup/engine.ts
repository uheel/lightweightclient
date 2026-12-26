import { formatPlatformDateTime, parsePlatformTime, platformNow, realtime } from "@radar/core/runtime";
import {
  alertTypeOf,
  ensureTtsVoiceMessage,
  getAlertTypes,
  resolveTtsAlertName,
  TTS_PHONE,
} from "../api/alertType";
import {
  bindBedDevice,
  createRadar,
  getAllDeviceLogs,
  getDeviceRawValue,
  getRadars,
  getStoredProperties,
  isResponseOk,
  renameRadar,
  setRadarLocation,
  supportsCall,
  supportsTts,
  writeDeviceProperties,
  type DeviceResponse,
  type Radar,
  type StoredProperty,
} from "../api/device";
import {
  addRoomToMaster,
  getAvailableSip,
  getRadarCallConfig,
  reissueMasterContacts,
  saveRadarCallConfig,
  syncRadarIp,
  type MasterOption,
} from "../api/master";
import { checkIn, createMember, findMemberByPhone } from "../api/member";
import { getRoomDesign, saveRoomDesign, type PlanElement } from "../api/room";
import {
  fillVoiceIds,
  getDeviceScenes,
  getSceneIssueStatus,
  mergeDeviceScenes,
  readDeviceScenes,
  saveDeviceScenes,
  type LayoutRange,
  type Scene,
} from "../api/scene";
import { createBed, createBuilding, createFloor, createRoom, getSpaces, setRoomSize } from "../api/space";
import { BUSY, BUSY_RETRY_MS } from "../devices/busy";
import { toDialNumber } from "../devices/dialNumber";
import { ZONE_TYPES } from "../rooms/check";
import { type InstallArea, withArea } from "../rooms/installArea";
import { modeOf, radarInRoom, toDeviceArrays, zonesOf, type QlConfig } from "../rooms/qinglan";
import { findRadar, mapRadars, newId } from "../rooms/radarSlot";
import { leaveDelayOk, maxMinutes, removeScenes, upsertScene } from "../scenes/plan";
import {
  adaptSceneToDevice,
  checkRecipeCompatibility,
  getRecipe,
  synthesizeRecipe,
  validateSceneContext,
} from "../scenes/synthesizer";
import { enforceFixedSupervision, type AlarmPresetItem, type ScenePresetKey } from "./presets";
import { buildSensitivityProperties, type AlarmSensitivity } from "./sensitivity";

/**
 * 一键自动配置执行引擎：
 * 把“空间补建 → 设备添加/绑定 → 房间布置与区域下发 → 告警套餐下发 → 通话/语音留言 → 长者入住”
 * 串成可观察、可重试的流水线，并妥善处理所有平台和固件特性：
 * - 4 个布置属性合并单次下发（与平台 v3 / 设备属性页完全一致）；
 * - 属性与场景下发均采用 SignalR + 通信日志（set-property/IOT.setproperty/set-tact/IOT.settact）+ 平台下发状态三路确认；
 * - 收到 code 103（设备忙 / 改安装方式首次必回）自动等待 10 秒重发一次；
 * - 13 型自动过滤不兼容的 timeout/expression 场景，避免触发 code 100。
 */

export type TaskStatus = "pending" | "running" | "ok" | "warn" | "skip" | "error";

export interface TaskState {
  key: TaskKey;
  title: string;
  status: TaskStatus;
  detail?: string;
}

export type TaskKey = "space" | "device" | "layout" | "issue" | "scenes" | "call" | "member";

export interface AlarmSelection {
  item: AlarmPresetItem;
  enabled: boolean;
  /** 离床延迟或久坐时长（分钟） */
  minutes?: number;
  /** 可选生效时段（如 "22:00-06:00"，仅立即/条件模式生效） */
  timeRange?: string;
  /** 告警时联动呼叫管理主机/紧急号码 */
  callMaster?: boolean;
  /** 跌倒/坐地告警灵敏度（写入设备属性 QL_radar_para_fall / QL_radar_para_sit / QL_falldown_config） */
  sensitivity?: AlarmSensitivity;
  /** 回读到的设备当前判定时间（秒），仅用于展示非标准自定义值的提示 */
  deviceSeconds?: number;
}

export interface CallSetupConfig {
  mode: "none" | "master" | "phone" | "tts";
  /** 选中的管理主机（mode = "master"） */
  master?: MasterOption;
  /** 11 位手机号（mode = "phone" 或 "tts"） */
  phone?: string;
  /**
   * 可选自定义语音留言模板（mode = "tts" 且用户在界面主动修改时传入，支持 #AlertName# 与平台 TTS_VARIABLES）；
   * 不传或为空时自动保留机构已有非空文案，仅在机构文案为空时按 DEFAULT_TTS_TEMPLATE 补齐。
   */
  ttsTemplate?: string;
  /**
   * 当 mode = "none" 且该设备此前开启过 TTS（用户从 TTS 切回暂不配置）时置 true，
   * 使任务列表立即展示「关闭语音留言设置」并清空本机 tts-phone（saveOnly）。
   */
  disableTts?: boolean;
}

export interface TtsAlertTarget {
  alertTypeId: string;
  fallbackName?: string;
}

/** 汇总需要启用 TTS 语音留言的去重告警类型列表（兼容在线合成场景与离线配方/自定义场景） */
export function collectTtsTargets(opts: {
  scenes?: readonly Scene[];
  alarms?: readonly AlarmSelection[];
  deviceType?: number;
  workingType?: number;
  zones?: readonly LayoutRange[];
  hasZones?: boolean;
  customScenes?: readonly Scene[];
}): TtsAlertTarget[] {
  const byId = new Map<string, string | undefined>();
  const add = (id?: string, name?: string) => {
    if (!id) return;
    if (!byId.has(id) || (!byId.get(id) && name)) byId.set(id, name);
  };

  for (const s of opts.scenes ?? []) {
    if (s.isDisabled) continue;
    add(alertTypeOf(s), s.sceneName);
  }

  for (const sel of opts.alarms ?? []) {
    if (!sel.enabled) continue;
    const recipeId = sel.item.recipeId || sel.item.label;
    if (opts.deviceType !== undefined) {
      const compat = checkRecipeCompatibility(recipeId, {
        deviceType: opts.deviceType,
        workingType: opts.hasZones ? opts.workingType : undefined,
        zones: opts.hasZones ? (opts.zones as LayoutRange[] | undefined) : undefined,
        areaMode: "auto",
      });
      if (!compat.ok) continue;
    }
    const recipe = getRecipe(recipeId);
    add(recipe?.defaultAlertTypeId, sel.item.label || recipe?.name);
  }

  for (const custom of opts.customScenes ?? []) {
    if (custom.isDisabled) continue;
    add(alertTypeOf(custom), custom.sceneName);
  }

  return [...byId.entries()].map(([alertTypeId, fallbackName]) => ({ alertTypeId, fallbackName }));
}

export interface MemberSetupConfig {
  enabled: boolean;
  realName: string;
  phoneNumber: string;
}

export interface SetupPlanInput {
  orgId: string;
  /** 新建设备还是已有设备 */
  deviceMode: "new" | "existing";
  existingDevice?: Radar;
  sn: string;
  deviceName: string;
  deviceType: number;
  /** 设备当前是否在线；离线时依然保存平台侧配置，下发项标记为待上线补发 */
  online: boolean;

  /** 空间：选已有房间 或 一键新建房间 */
  roomMode: "existing" | "new";
  buildingId?: string;
  floorId?: string;
  roomId?: string;
  newBuildingName?: string;
  newFloorName?: string;
  newRoomName?: string;
  roomWidthM: number;
  roomLongM: number;
  createBedIfMissing: boolean;

  /** 区域布置（非 ZONE_TYPES 型号可为空） */
  preset: ScenePresetKey;
  installArea: InstallArea;
  qlConfig?: QlConfig;

  /** 告警套餐 */
  alarms: AlarmSelection[];

  /** 重配时是否从设备上移除本次关闭/未勾选的同名告警（默认 false，保留设备原有告警） */
  removeDisabledAlarms?: boolean;

  /** 额外附加的自定义告警场景（无需模板，直接随向导一起下发） */
  customScenes?: Scene[];

  /** 紧急呼叫 / 13 型语音留言 */
  call: CallSetupConfig;

  /** 长者建档并入住 */
  member: MemberSetupConfig;
}

export interface SetupRunResult {
  deviceId: string;
  sn: string;
  deviceName: string;
  deviceType: number;
  buildingId?: string;
  floorId?: string;
  roomId: string;
  roomName: string;
  bedId?: string;
  memberId?: string;
  /** 是否有任何步骤失败 */
  hasError: boolean;
  /** 是否有需要设备上线后补发的警告 */
  hasWarn: boolean;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sameSn = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * 根据手动输入的楼层名称推导楼层号（平台要求范围 -5～99、非 0 且楼栋内唯一）。
 * 识别常见格式如 "3楼"、"10层"、"2F"、"F3"、"B1"、"负2层"、"地下1楼"、"-1"；
 * 若无法解析或楼层号已被占用，则自动回退到最小未占用的正整数。
 */
export function inferFloorNumber(floorName: string, usedNums: Iterable<number | undefined>): number {
  const used = new Set<number>();
  for (const n of usedNums) {
    if (typeof n === "number" && Number.isFinite(n)) used.add(n);
  }
  const s = floorName.trim();
  let parsed: number | undefined;
  const negMatch = s.match(/^(?:[Bb]|负|地下|-)\s*(\d{1,2})\s*(?:[Ff层楼])?$/);
  if (negMatch) {
    parsed = -Number(negMatch[1]);
  } else {
    const posMatch = s.match(/^(?:第\s*|[FfLl]\s*)?(\d{1,2})\s*(?:[Ff层楼])?$/);
    if (posMatch) {
      parsed = Number(posMatch[1]);
    }
  }
  if (parsed !== undefined && parsed !== 0 && parsed >= -5 && parsed <= 99 && !used.has(parsed)) {
    return parsed;
  }
  let num = 1;
  while (used.has(num)) num++;
  return num;
}

interface IssueOutcome {
  ok: boolean;
  busy?: boolean;
  seq?: string;
  error?: string;
}

/** 从通信日志里提取某命令的上行应答（同时兼容 6 型 IOT.* 和 13/15 型 slim 报文） */
async function pollLogReply(
  sn: string,
  cmdRe: RegExp,
  seq: string | undefined,
  t0: number,
): Promise<{ reply?: { code: number; message?: string; seq?: number }; sentSeen: boolean }> {
  const { list } = await getAllDeviceLogs({
    sn,
    range: [formatPlatformDateTime(t0 - 5_000), formatPlatformDateTime(platformNow() + 60_000)],
    pageSize: 30,
    max: 30,
  });
  let sentSeen = false;
  const replies: { at: number; seq?: number; code: number; message?: string }[] = [];
  for (const l of list) {
    if (!cmdRe.test(l.command ?? "")) continue;
    const at = parsePlatformTime(l.createdAt);
    if (at < t0 - 5_000) continue;
    if (l.direction === 2) {
      sentSeen = true;
      continue;
    }
    if (l.direction !== 1) continue;
    try {
      const raw = JSON.parse(l.rawData ?? "") as { seq?: number; code?: number; message?: string };
      if (raw?.code !== undefined) replies.push({ at, seq: raw.seq, code: raw.code, message: raw.message });
    } catch {
      /* 忽略非 JSON 日志 */
    }
  }
  const hit =
    (seq !== undefined ? replies.find((r) => r.seq !== undefined && String(r.seq) === seq) : undefined) ??
    replies.find((r) => r.at >= t0 - 2_000);
  return { reply: hit, sentSeen };
}

/**
 * 可靠的属性下发确认器（单次）：
 * 三路并行确认——SignalR DeviceResponse + 通信日志 set-property/IOT.setproperty + 平台属性 deliveryStatus，
 * 任一路确认立即结束；正确处理 seq = -1（无需下发）和 code 103（设备忙）。
 */
async function sendPropsOnce(
  sn: string,
  props: { propertyName: string; value: unknown }[],
  timeoutMs = 30_000,
): Promise<IssueOutcome> {
  const t0 = platformNow();
  const propNames = props.map((p) => p.propertyName);
  const beforeStored = await getStoredProperties(sn).catch(() => ({} as Record<string, { deliveryAt?: string; deliveryStatus?: number }>));
  const beforeAtByName = new Map(propNames.map((name) => [name, beforeStored[name]?.deliveryAt]));

  return new Promise<IssueOutcome>((resolve) => {
    let settled = false;
    let seq: string | undefined;
    let sentSeen = false;
    const early: DeviceResponse[] = [];
    let pollTimer: number | undefined;
    let timeoutTimer: number | undefined;

    const done = (res: IssueOutcome) => {
      if (settled) return;
      settled = true;
      off();
      if (pollTimer !== undefined) clearInterval(pollTimer);
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      resolve(res);
    };

    const handleCode = (code?: number, msg?: string) => {
      if (isResponseOk(code)) return done({ ok: true, seq });
      if (code === BUSY) return done({ ok: false, busy: true, seq, error: `设备正忙（code ${BUSY}）` });
      return done({ ok: false, seq, error: `${msg || "设备返回错误"}（code ${code}）` });
    };

    const matches = (r: DeviceResponse) => r.seq === undefined || r.seq === null || seq === undefined || String(r.seq) === seq;
    const off = realtime.on("DeviceResponse", (payload) => {
      const r = payload as DeviceResponse;
      if (!sameSn(r?.sn, sn) || !/set-?property/i.test(r.command ?? "")) return;
      if (seq === undefined) early.push(r);
      else if (matches(r)) handleCode(r.code, r.message);
    });

    timeoutTimer = window.setTimeout(() => {
      const hint = sentSeen
        ? `平台已下发指令${seq ? `（seq ${seq}）` : ""}，30 秒内未收到设备应答；请确认设备供电与网络连接，或到「通信日志」查看`
        : "30 秒内设备没有应答，请确认设备在线";
      done({ ok: false, seq, error: hint });
    }, timeoutMs);

    writeDeviceProperties(sn, props, false).then(
      (data) => {
        if (settled) return;
        if (data === -1 || data === "-1" || (data && typeof data === "object")) {
          return done({ ok: true });
        }
        if (data === undefined || data === null || data === "") {
          return done({ ok: false, error: "平台未返回指令序列号" });
        }
        seq = String(data);
        const hit = early.find(matches);
        if (hit) return handleCode(hit.code, hit.message);

        // 兜底轮询：每 2.5 秒查一次通信日志 + 平台下发状态，防止 SignalR 漏推导致假超时
        let tick = 0;
        pollTimer = window.setInterval(async () => {
          if (settled) return;
          tick++;
          const logRes = await pollLogReply(sn, /set-?property/i, seq, t0).catch(() => undefined);
          if (settled) return;
          if (logRes?.sentSeen) sentSeen = true;
          if (logRes?.reply) return handleCode(logRes.reply.code, logRes.reply.message);

          if (tick % 2 === 0) {
            const st = await getStoredProperties(sn).catch(() => undefined);
            if (settled || !st) return;
            for (const name of propNames) {
              const propSt = st[name];
              if (propSt?.deliveryAt && propSt.deliveryAt !== beforeAtByName.get(name)) {
                if (propSt.deliveryStatus === 2) return done({ ok: true, seq });
                if (propSt.deliveryStatus === 3) return done({ ok: false, seq, error: propSt.deliveryError || "平台标记下发失败" });
              }
            }
          }
        }, 2500);
      },
      (e) => done({ ok: false, error: errText(e) }),
    );
  });
}

/** 下发属性并等待设备应答；遇到 code 103（设备忙 / 改安装方式首次必回）自动等待 10 秒重发一次 */
async function writePropsWithRetry(
  sn: string,
  props: { propertyName: string; value: unknown }[],
  onStatus?: (msg: string) => void,
) {
  const first = await sendPropsOnce(sn, props, 30_000);
  if (first.ok) return;
  if (first.busy) {
    onStatus?.(`设备正忙或正在切换安装方式（code ${BUSY}），${Math.round(BUSY_RETRY_MS / 1000)} 秒后自动重发…`);
    await sleep(BUSY_RETRY_MS);
    onStatus?.("正在自动重发安装与区域参数…");
    const second = await sendPropsOnce(sn, props, 30_000);
    if (second.ok) return;
    throw new Error(second.error || "重发后设备仍未接受");
  }
  throw new Error(first.error || "设备未确认");
}

/**
 * 可靠的场景下发确认器：
 * 同时监听 SignalR（DeviceResponse set-tact / DeviceConfigChange write）+ 轮询 scene-status + 轮询通信日志 set-tact；
 * 遇到 code 103 自动等待 10 秒重发一次。
 */
async function sendScenesOnce(
  d: { id: string; sn: string },
  scenes: Scene[],
  timeoutMs = 30_000,
): Promise<IssueOutcome> {
  const t0 = platformNow();
  const before = (await getSceneIssueStatus(d.id).catch(() => undefined))?.sceneIssueAt;

  return new Promise<IssueOutcome>((resolve) => {
    let settled = false;
    let seq: string | undefined;
    let sentSeen = false;
    const early: DeviceResponse[] = [];
    let pollTimer: number | undefined;
    let timeoutTimer: number | undefined;

    const done = (res: IssueOutcome) => {
      if (settled) return;
      settled = true;
      offs.forEach((off) => off());
      if (pollTimer !== undefined) clearInterval(pollTimer);
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      resolve(res);
    };

    const handleCode = (code?: number, msg?: string) => {
      if (isResponseOk(code)) return done({ ok: true, seq });
      if (code === BUSY) return done({ ok: false, busy: true, seq, error: `设备正忙（code ${BUSY}）` });
      if (code === 100) return done({ ok: false, seq, error: "设备不收这类场景（code 100，通常为 13 型包含超时场景）" });
      return done({ ok: false, seq, error: `${msg || "设备返回错误"}（code ${code}）` });
    };

    const matches = (r: DeviceResponse) => r.seq === undefined || r.seq === null || seq === undefined || String(r.seq) === seq;
    const offs = [
      realtime.on("DeviceResponse", (payload) => {
        const r = payload as DeviceResponse;
        if (!sameSn(r?.sn, d.sn) || !/set-?tact/i.test(r.command ?? "")) return;
        if (seq === undefined) early.push(r);
        else if (matches(r)) handleCode(r.code, r.message);
      }),
      realtime.on("DeviceConfigChange", (payload) => {
        const r = payload as { sn?: string; command?: string };
        if (seq !== undefined && sameSn(r?.sn, d.sn) && r.command === "write") done({ ok: true, seq });
      }),
    ];

    timeoutTimer = window.setTimeout(() => {
      const hint = sentSeen
        ? `平台已下发场景${seq ? `（seq ${seq}）` : ""}，30 秒内未收到设备应答；请确认设备网络连接或稍后重试`
        : "30 秒内设备没有应答";
      done({ ok: false, seq, error: hint });
    }, timeoutMs);

    saveDeviceScenes(d.sn, scenes).then(
      (s) => {
        if (settled) return;
        seq = s !== undefined && s !== null ? String(s) : undefined;
        const hit = early.find(matches);
        if (hit) return handleCode(hit.code, hit.message);

        pollTimer = window.setInterval(async () => {
          if (settled) return;
          const [st, logRes] = await Promise.all([
            getSceneIssueStatus(d.id).catch(() => undefined),
            pollLogReply(d.sn, /set-?tact/i, seq, t0).catch(() => undefined),
          ]);
          if (settled) return;
          if (st?.sceneIssueAt && st.sceneIssueAt !== before && st.sceneIssueStatus !== 1) {
            if (st.sceneIssueStatus === 2) return done({ ok: true, seq });
            return done({ ok: false, seq, error: st.sceneIssueError || "设备返回错误" });
          }
          if (logRes?.sentSeen) sentSeen = true;
          if (logRes?.reply) return handleCode(logRes.reply.code, logRes.reply.message);
        }, 2500);
      },
      (e) => done({ ok: false, error: errText(e) }),
    );
  });
}

async function issueScenesWithRetry(
  d: { id: string; sn: string },
  scenes: Scene[],
  onStatus?: (msg: string) => void,
): Promise<IssueOutcome> {
  const first = await sendScenesOnce(d, scenes, 30_000);
  if (first.ok) return first;
  if (first.busy) {
    onStatus?.(`设备正忙（code ${BUSY}），${Math.round(BUSY_RETRY_MS / 1000)} 秒后自动重发场景…`);
    await sleep(BUSY_RETRY_MS);
    onStatus?.("正在自动重发告警场景…");
    return sendScenesOnce(d, scenes, 30_000);
  }
  return first;
}

export function initialTasks(input: SetupPlanInput): TaskState[] {
  const hasZones = ZONE_TYPES.has(input.deviceType) && !!input.qlConfig;
  const tasks: TaskState[] = [
    { key: "space", title: "准备房间与床位", status: "pending" },
    { key: "device", title: input.deviceMode === "new" ? "添加雷达并绑定房间" : "绑定房间与床位", status: "pending" },
  ];
  if (hasZones) {
    tasks.push({ key: "layout", title: "保存房间布置与雷达位置", status: "pending" });
    tasks.push({ key: "issue", title: "下发安装与监测区域到雷达", status: "pending" });
  }
  tasks.push({ key: "scenes", title: "自动启用告警场景", status: "pending" });
  if (input.call.mode !== "none") {
    tasks.push({ key: "call", title: input.call.mode === "tts" ? "配置语音留言电话与文案" : "配置紧急通话与 SIP 线路", status: "pending" });
  } else if (input.call.disableTts) {
    tasks.push({ key: "call", title: "关闭语音留言设置", status: "pending" });
  }
  if (input.member.enabled && input.member.realName.trim() && input.member.phoneNumber.trim()) {
    tasks.push({ key: "member", title: "长者建档并办理入住", status: "pending" });
  }
  return tasks;
}

/**
 * 执行整套一键自动配置流程。
 * 通过 onTasks 实时回传每一步的进度与结果；非致命步骤失败不阻断后续项，支持一键重试复用已有房间与设备。
 */
export async function runAutoSetup(
  input: SetupPlanInput,
  onTasks: (tasks: TaskState[]) => void,
): Promise<SetupRunResult> {
  let tasks = initialTasks(input);
  const update = (key: TaskKey, patch: Partial<TaskState>) => {
    tasks = tasks.map((t) => (t.key === key ? { ...t, ...patch } : t));
    onTasks(tasks);
  };
  onTasks(tasks);

  let buildingId = input.buildingId;
  let floorId = input.floorId;
  let roomId = input.roomId ?? "";
  let roomName = input.newRoomName?.trim() || "";
  let bedId: string | undefined;

  // 1. 空间与床位
  update("space", { status: "running", detail: "检查楼栋、楼层与房间…" });
  try {
    const spaces = await getSpaces();
    if (input.roomMode === "new") {
      let createdBuildingName: string | undefined;
      let createdFloorName: string | undefined;
      if (!buildingId) {
        const bName = input.newBuildingName?.trim() || "1号楼";
        const hitB = spaces.buildings.find((b) => b.buildingName === bName);
        if (hitB) {
          buildingId = hitB.id;
        } else {
          buildingId = await createBuilding(bName);
          createdBuildingName = bName;
        }
      }
      if (!floorId) {
        const fName = input.newFloorName?.trim() || "1楼";
        const hitF = spaces.floors.find((f) => f.buildingId === buildingId && f.floorName === fName);
        if (hitF) {
          floorId = hitF.id;
        } else {
          const num = inferFloorNumber(
            fName,
            spaces.floors.filter((f) => f.buildingId === buildingId).map((f) => f.floorNumber),
          );
          floorId = await createFloor(buildingId, fName, num);
          createdFloorName = fName;
        }
      }
      roomName = roomName || `${input.sn.slice(-4)}房间`;
      // 如果同楼层下已经存在同名房间（例如上次中断后重来），直接复用而不重复建房
      const dupRoom = spaces.rooms.find((r) => r.floorId === floorId && r.roomName === roomName);
      if (dupRoom) {
        roomId = dupRoom.id;
        await setRoomSize(roomId, input.roomWidthM, input.roomLongM).catch(() => {});
        const roomBeds = spaces.beds.filter((b) => b.roomId === roomId);
        if (roomBeds.length) bedId = roomBeds[0]!.id;
        else if (input.createBedIfMissing) bedId = await createBed(roomId, "1号床");
        update("space", { status: "ok", detail: `复用房间「${roomName}」（${input.roomWidthM}×${input.roomLongM} m）${bedId ? "及床位" : ""}` });
      } else {
        const beds = input.createBedIfMissing ? ["1号床"] : [];
        roomId = await createRoom(input.orgId, {
          buildingId,
          floorId,
          roomName,
          width: input.roomWidthM,
          long: input.roomLongM,
          beds,
        });
        if (beds.length) {
          const refreshed = await getSpaces();
          bedId = refreshed.beds.find((b) => b.roomId === roomId)?.id;
        }
        const createdParts = [
          createdBuildingName ? `楼栋「${createdBuildingName}」` : undefined,
          createdFloorName ? `楼层「${createdFloorName}」` : undefined,
          `房间「${roomName}」（${input.roomWidthM}×${input.roomLongM} m）${bedId ? "及 1 号床" : ""}`,
        ].filter(Boolean);
        update("space", { status: "ok", detail: `已创建${createdParts.join("、")}` });
      }
    } else {
      const r = spaces.rooms.find((x) => x.id === roomId);
      if (!r) throw new Error("所选房间不存在，请重新选择");
      roomName = r.roomName;
      buildingId = r.buildingId ?? buildingId;
      floorId = r.floorId ?? floorId;
      const curW = r.roomWidth ?? 0;
      const curL = r.roomLong ?? 0;
      if (Math.abs(curW - input.roomWidthM) > 0.05 || Math.abs(curL - input.roomLongM) > 0.05) {
        await setRoomSize(roomId, input.roomWidthM, input.roomLongM).catch(() => {});
      }
      const roomBeds = spaces.beds.filter((b) => b.roomId === roomId);
      if (roomBeds.length) {
        bedId = roomBeds[0]!.id;
      } else if (input.createBedIfMissing) {
        bedId = await createBed(roomId, "1号床");
      }
      update("space", { status: "ok", detail: `使用房间「${roomName}」${bedId ? "（已准备床位）" : ""}` });
    }
  } catch (e) {
    update("space", { status: "error", detail: errText(e) });
    throw e;
  }

  // 2. 添加 / 绑定雷达设备
  let deviceId = input.existingDevice?.id ?? "";
  let device: Radar | undefined = input.existingDevice;
  const sn = input.sn.trim();
  const deviceName = input.deviceName.trim() || `${roomName}雷达`;
  update("device", { status: "running", detail: input.deviceMode === "new" ? "正在向平台添加雷达…" : "正在更新设备房间绑定…" });
  try {
    if (input.deviceMode === "new") {
      const all = await getRadars();
      const exist = all.find((x) => sameSn(x.sn, sn));
      if (exist) {
        deviceId = exist.id;
        device = exist;
        if (exist.roomId !== roomId) {
          await setRadarLocation(exist.id, { buildingId, floorId, roomId });
        }
      } else {
        const createdId = await createRadar({
          sn,
          deviceName,
          deviceType: input.deviceType,
          buildingId,
          floorId,
          roomId,
        });
        const refreshed = await getRadars();
        device = refreshed.find((x) => sameSn(x.sn, sn));
        deviceId = (typeof createdId === "string" && createdId) || device?.id || "";
      }
    } else {
      if (!deviceId) throw new Error("未找到设备 ID");
      if (device?.roomId !== roomId) {
        await setRadarLocation(deviceId, { buildingId, floorId, roomId });
      }
      if (device && deviceName && deviceName !== device.deviceName) {
        await renameRadar(deviceId, deviceName, roomId).catch(() => {});
      }
    }
    let bedNote = "";
    if (bedId && deviceId && input.preset === "bedroom") {
      try {
        await bindBedDevice(bedId, deviceId);
        bedNote = "，已关联床位";
      } catch {
        bedNote = "（床位绑定跳过，可在楼宇页调整）";
      }
    }
    update("device", { status: "ok", detail: `${deviceName}（${sn}）已绑定到「${roomName}」${bedNote}` });
  } catch (e) {
    update("device", { status: "error", detail: errText(e) });
    throw e;
  }

  const radarRef: Radar = device ?? {
    id: deviceId,
    sn,
    deviceName,
    deviceType: input.deviceType,
    orgId: input.orgId,
    orgName: "",
    roomId,
    roomName,
    isOnline: input.online,
    isDisabled: false,
  };

  // 3 & 4. 保存房间布置 & 下发安装和区域数组
  const normalizedQl = input.qlConfig ? enforceFixedSupervision(input.qlConfig) : undefined;
  const hasZones = ZONE_TYPES.has(input.deviceType) && !!normalizedQl;
  let propsIssued = false;
  if (hasZones && normalizedQl) {
    update("layout", { status: "running", detail: "正在写入房间平面布置与雷达区域…" });
    try {
      const design = await getRoomDesign(roomId);
      const roomW = Math.round(input.roomWidthM * 100);
      const roomH = Math.round(input.roomLongM * 100);
      const at = radarInRoom(normalizedQl);
      const roomStyle = {
        id: newId(),
        type: 2,
        fill: "#fff",
        stroke: "#ccc",
        strokeWidth: 2,
        cornerRadius: 4,
        draggable: false,
        ...design?.roomStyle,
        width: roomW,
        height: roomH,
      };
      const baseEl: PlanElement = {
        id: newId(),
        type: 3,
        width: 24,
        height: 24,
        x: Math.round(at.x),
        y: Math.round(at.y),
        src: "/images/plan/qinglan-radar.png",
        sn,
        deviceId,
        deviceName,
        deviceType: input.deviceType,
        qingLanConfig: normalizedQl,
      };
      const newEl = withArea(baseEl, input.installArea);
      const existing = findRadar(design?.elements, (e) => sameSn(e.sn, sn));
      const elements = existing
        ? mapRadars(design?.elements, (e) =>
            sameSn(e.sn, sn)
              ? withArea({ ...e, deviceId, deviceName, deviceType: input.deviceType, x: Math.round(at.x), y: Math.round(at.y), qingLanConfig: normalizedQl }, input.installArea)
              : e,
          )
        : [...(design?.elements ?? []), newEl];

      await saveRoomDesign(roomId, { roomStyle, elements });
      update("layout", { status: "ok", detail: `已保存 ${zonesOf(normalizedQl).length} 个监测区域到房间布置` });
    } catch (e) {
      update("layout", { status: "error", detail: errText(e) });
    }

    if (!input.online) {
      // 离线时只把平台侧设计属性存好
      await writeDeviceProperties(
        sn,
        [
          { propertyName: "QL_radar_design", value: normalizedQl },
          { propertyName: "QL_radar_working_type", value: normalizedQl.workingType ?? 15 },
        ],
        true,
      ).catch(() => {});
      update("issue", { status: "warn", detail: "设备当前离线，布置已保存到平台；设备上线后在「房间诊断」或「设备属性」一键补发即可" });
    } else {
      update("issue", { status: "running", detail: "正在向雷达下发安装参数与区域划分…" });
      try {
        // 与平台 v3 / 设备属性页保持完全一致：4 个属性合并一次下发，避免先写平台属性或拆分调用干扰设备
        const arrays = toDeviceArrays(normalizedQl);
        await writePropsWithRetry(
          sn,
          [
            { propertyName: "QL_radar_config", value: arrays.config },
            { propertyName: "QL_radar_area", value: arrays.area },
            { propertyName: "QL_radar_design", value: normalizedQl },
            { propertyName: "QL_radar_working_type", value: normalizedQl.workingType ?? 15 },
          ],
          (msg) => update("issue", { status: "running", detail: msg }),
        );
        propsIssued = true;
        update("issue", { status: "ok", detail: "雷达已确认接收安装参数与区域配置" });
      } catch (e) {
        update("issue", { status: "error", detail: `下发失败：${errText(e)}` });
      }
    }
  }

  // 5. 自动合成并下发告警场景（不依赖平台模板）+ 写入跌倒/坐地灵敏度属性
  const enabledAlarms = input.alarms.filter((a) => a.enabled);
  const disabledAlarms = input.removeDisabledAlarms ? input.alarms.filter((a) => !a.enabled) : [];
  const extraCustom = input.customScenes ?? [];
  const totalAlarms = enabledAlarms.length + extraCustom.length;
  const enabledScenesForTts: Scene[] = [];
  let activeScenesAfterStep5: Scene[] = [];
  let cachedStoredProps: Record<string, StoredProperty> | undefined;
  const zonesForCompat: LayoutRange[] = normalizedQl
    ? zonesOf(normalizedQl).map((z) => ({ index: z.index, type: z.type, text: z.text, spaceType: z.spaceType }))
    : [];
  const workingTypeForCompat = normalizedQl ? modeOf(normalizedQl) : undefined;
  if (!totalAlarms && !disabledAlarms.length) {
    update("scenes", { status: "skip", detail: "未选择需要启用的告警" });
  } else if (!input.online) {
    const storedForSens = await getStoredProperties(sn).catch(() => ({}));
    cachedStoredProps = storedForSens;
    const sensPlan = buildSensitivityProperties({
      deviceType: input.deviceType,
      alarms: input.alarms,
      stored: storedForSens,
    });
    if (sensPlan.properties.length > 0) {
      await writeDeviceProperties(sn, sensPlan.properties, true).catch(() => {});
    }
    const sensNote = sensPlan.summary.length ? `（${sensPlan.summary.join("、")}已存平台记录）` : "";
    update("scenes", {
      status: "warn",
      detail: totalAlarms
        ? `已选 ${totalAlarms} 项告警${sensNote}，设备当前离线无法下发，上线后可点重试或在「告警配置」启用`
        : "设备当前离线，无法同步移除已关闭的旧告警",
    });
  } else {
    update("scenes", { status: "running", detail: "正在按设备型号自动合成告警规则…" });
    try {
      // 刚下发完安装区域后给雷达固件短暂缓冲，避免 13 型立刻收到场景命令时正忙
      if (propsIssued) await sleep(1500);

      // 若启用了跌倒/坐地灵敏度，先合并已有属性并下发判定时间（仅对当前模式兼容的规则下发，失败不阻断场景下发）
      let sensOkNote = "";
      let sensWarnNote = "";
      const zones = normalizedQl ? zonesOf(normalizedQl) : [];
      const workingType = workingTypeForCompat;
      const compatAlarms = input.alarms.filter(
        (a) =>
          !a.enabled ||
          checkRecipeCompatibility(a.item.recipeId || a.item.label, {
            deviceType: input.deviceType,
            workingType: hasZones ? workingType : undefined,
            zones: hasZones ? zones : undefined,
            areaMode: "auto",
          }).ok,
      );
      const storedForSens = await getStoredProperties(sn).catch(() => ({}));
      cachedStoredProps = storedForSens;
      const sensPlan = buildSensitivityProperties({
        deviceType: input.deviceType,
        alarms: compatAlarms,
        stored: storedForSens,
      });
      if (sensPlan.properties.length > 0) {
        update("scenes", { status: "running", detail: `正在下发灵敏度参数（${sensPlan.summary.join("、")}）…` });
        try {
          await writePropsWithRetry(sn, sensPlan.properties, (msg) => update("scenes", { status: "running", detail: msg }));
          sensOkNote = `；${sensPlan.summary.join("、")}`;
          await sleep(500);
        } catch (e) {
          sensWarnNote = `；灵敏度参数下发未确认（${errText(e)}）`;
        }
      }

      const platformScenes = await getDeviceScenes(deviceId).catch(() => [] as Scene[]);
      // 已有设备且刚下发畅通时，快速尝试读回设备上已有场景合并（6 秒超时，避免无谓卡顿）
      const deviceScenes =
        input.deviceMode === "existing" && (propsIssued || !hasZones)
          ? await readDeviceScenes(sn, 6_000).catch(() => [] as Scene[])
          : [];
      let list = mergeDeviceScenes(platformScenes, deviceScenes);
      // 13 型不收超时/表达式场景：清理可能残留的旧超时场景，避免整批下发被设备回 code 100 拒收
      if (!leaveDelayOk(input.deviceType)) {
        list = list.filter((s) => s.conditionType !== "timeout" && s.conditionType !== "expression");
      }

      const callable = await supportsCall(input.deviceType).catch(() => false);
      const canDial = callable && (input.call.mode === "master" || input.call.mode === "phone");

      const applied: string[] = [];
      const skipped: string[] = [];

      for (const sel of enabledAlarms) {
        const recipeId = sel.item.recipeId || sel.item.label;
        const compat = checkRecipeCompatibility(recipeId, {
          deviceType: input.deviceType,
          workingType: hasZones ? workingType : undefined,
          zones: hasZones ? zones : undefined,
          areaMode: "auto",
        });
        if (!compat.ok) {
          skipped.push(`${sel.item.label}（${compat.shortTag || compat.reason || "当前模式或区域不支持"}）`);
          continue;
        }
        let areaIdx = compat.matchedArea;
        const needsArea = sel.item.area && input.deviceType !== 12 && input.deviceType !== 16 && input.deviceType !== 2;
        if (needsArea && sel.item.area && areaIdx === undefined) {
          if (sel.item.area.kind === "bed") {
            areaIdx = zones.find((z) => z.type === 5)?.index;
          } else {
            const sp = sel.item.area.spaceType;
            areaIdx = zones.find((z) => z.spaceType === sp)?.index;
          }
          if (areaIdx === undefined) {
            skipped.push(`${sel.item.label}（未找到对应区域）`);
            continue;
          }
        }
        let minutes: number | undefined;
        if (sel.item.leaveDelay !== undefined) {
          if (sel.minutes && sel.minutes > 0 && (leaveDelayOk(input.deviceType) || input.deviceType === 12 || input.deviceType === 16)) {
            minutes = sel.minutes;
          }
        } else if (sel.item.duration !== undefined && sel.minutes && sel.minutes > 0) {
          minutes = Math.min(sel.minutes, maxMinutes(input.deviceType));
        }

        const wantCall = canDial && !!sel.callMaster;
        try {
          const synthesized = synthesizeRecipe(recipeId, input.deviceType, {
            sceneName: sel.item.label,
            areaIndex: areaIdx,
            minutes,
            timeRange: sel.timeRange ?? sel.item.timeRange,
            callMaster: wantCall,
          });
          list = upsertScene(list, synthesized, sel.item.names);
          applied.push(sel.item.label);
          enabledScenesForTts.push(synthesized);
        } catch (e) {
          skipped.push(`${sel.item.label}（${errText(e)}）`);
        }
      }

      for (const custom of extraCustom) {
        try {
          const adapted = adaptSceneToDevice(custom, input.deviceType);
          const ctxErrors = validateSceneContext(adapted, input.deviceType, {
            workingType: hasZones ? workingType : undefined,
            zones: hasZones ? zones : undefined,
          }).filter((x) => x.level === "error");
          if (ctxErrors.length) {
            skipped.push(`${custom.sceneName}（${ctxErrors[0]!.text}）`);
            continue;
          }
          list = upsertScene(list, adapted);
          applied.push(adapted.sceneName);
          enabledScenesForTts.push(adapted);
        } catch (e) {
          skipped.push(`${custom.sceneName}（${errText(e)}）`);
        }
      }

      const removedNames: string[] = [];
      if (disabledAlarms.length > 0) {
        const dropSet = new Set(disabledAlarms.flatMap((sel) => [sel.item.label, ...(sel.item.names ?? [])]));
        for (const s of list) {
          if (!s.isDisabled && dropSet.has(s.sceneName)) removedNames.push(s.sceneName);
        }
        if (removedNames.length > 0) {
          list = removeScenes(list, Array.from(dropSet));
        }
      }

      activeScenesAfterStep5 = list.filter((s) => !s.isDisabled);

      if (!applied.length && !removedNames.length) {
        update("scenes", {
          status: disabledAlarms.length && !totalAlarms ? "skip" : "warn",
          detail: skipped.length
            ? `未下发：${skipped.join("；")}`
            : disabledAlarms.length && !totalAlarms
              ? "设备上没有需要移除的旧告警"
              : "没有可应用的告警规则",
        });
      } else {
        const runMsg = applied.length
          ? `正在下发 ${applied.length} 项告警场景${removedNames.length ? `并移除 ${removedNames.length} 项旧告警` : ""}…`
          : `正在从设备移除 ${removedNames.length} 项已关闭的告警…`;
        update("scenes", { status: "running", detail: runMsg });
        list = await fillVoiceIds(list, platformScenes, deviceId);
        const res = await issueScenesWithRetry({ id: deviceId, sn }, list, (msg) => update("scenes", { status: "running", detail: msg }));
        const parts: string[] = [];
        if (applied.length) parts.push(`${applied.join("、")}`);
        const removeNote = removedNames.length ? `；已移除：${removedNames.join("、")}` : "";
        const skipNote = skipped.length ? `；已跳过：${skipped.join("、")}` : "";
        if (res.ok) {
          const prefix = applied.length ? `已启用并确认：${parts.join("、")}` : `已同步移除：${removedNames.join("、")}`;
          const sensSuffix = `${sensOkNote}${sensWarnNote}`;
          update("scenes", {
            status: sensWarnNote ? "warn" : "ok",
            detail: applied.length ? `${prefix}${sensSuffix}${removeNote}${skipNote}` : `${prefix}${sensSuffix}${skipNote}`,
          });
        } else {
          const prefix = applied.length ? `已下发（${parts.join("、")}）` : `已请求移除（${removedNames.join("、")}）`;
          const sensSuffix = `${sensOkNote}${sensWarnNote}`;
          update("scenes", {
            status: "warn",
            detail: `${prefix}，设备暂未确认：${res.error ?? "超时"}${sensSuffix}${applied.length ? removeNote : ""}${skipNote}`,
          });
        }
      }
    } catch (e) {
      update("scenes", { status: "error", detail: `场景配置失败：${errText(e)}` });
    }
  }

  // 6. 紧急呼叫 / Ultra 系列语音留言（开启自动补全平台格式文案，暂不配置时自动清空本机 tts-phone）
  if (input.call.mode !== "none") {
    update("call", { status: "running", detail: input.call.mode === "tts" ? "正在保存语音留言电话与平台文案…" : "正在配置云对讲 SIP 与紧急号码…" });
    try {
      if (input.call.mode === "tts") {
        const phone = (input.call.phone ?? "").trim().replace(/[\s-]/g, "");
        if (!phone) throw new Error("未填写语音留言手机号");
        await writeDeviceProperties(sn, [{ propertyName: TTS_PHONE, value: phone }], true);

        let fallbackScenes: Scene[] = [];
        if (deviceId && (!input.online || (!enabledScenesForTts.length && !activeScenesAfterStep5.length))) {
          fallbackScenes = await getDeviceScenes(deviceId).catch(() => [] as Scene[]);
        }
        const targets = input.online
          ? collectTtsTargets({
              scenes: [...enabledScenesForTts, ...activeScenesAfterStep5, ...fallbackScenes],
            })
          : collectTtsTargets({
              scenes: fallbackScenes,
              alarms: enabledAlarms,
              deviceType: input.deviceType,
              workingType: workingTypeForCompat,
              zones: zonesForCompat,
              hasZones,
              customScenes: extraCustom,
            });

        if (!targets.length) {
          update("call", { status: "ok", detail: `已保存语音留言电话 ${phone}（当前未启用告警规则，启用告警后自动关联平台留言）` });
        } else {
          const alertTypes = await getAlertTypes().catch(() => []);
          let generatedCount = 0;
          let customCount = 0;
          let keptCount = 0;
          const errors: string[] = [];

          for (const target of targets) {
            const alertName = resolveTtsAlertName(target.alertTypeId, alertTypes, target.fallbackName);
            try {
              const res = await ensureTtsVoiceMessage(target.alertTypeId, { orgId: input.orgId }, {
                alertName,
                customTemplate: input.call.ttsTemplate,
              });
              if (res.action === "enabled_with_generated") generatedCount++;
              else if (res.action === "enabled_with_custom") customCount++;
              else keptCount++;
            } catch (e) {
              errors.push(`${alertName}：${errText(e)}`);
            }
          }

          const notes: string[] = [];
          if (generatedCount > 0) notes.push(`自动补齐 ${generatedCount} 项平台留言文案`);
          if (customCount > 0) notes.push(`更新 ${customCount} 项自定义留言文案`);
          if (keptCount > 0) notes.push(`${keptCount} 项沿用机构已有文案`);

          if (errors.length > 0) {
            const okPart = notes.length ? `（${notes.join("，")}）` : "";
            update("call", {
              status: "warn",
              detail: `已保存语音留言电话 ${phone}${okPart}；${errors.length} 项告警留言未更新：${errors[0]}`,
            });
          } else {
            update("call", {
              status: "ok",
              detail: `已保存语音留言电话 ${phone}${notes.length ? `，${notes.join("，")}` : ""}`,
            });
          }
        }
      } else {
        const curCall = await getRadarCallConfig(radarRef).catch(() => ({ call: {} as Record<string, unknown> }));
        const sipServer = (curCall.call?.talk_sip_server as string | undefined) ?? input.call.master?.sipServer;
        let localSip = curCall.call?.talk_local_number as string | undefined;
        let localPass = curCall.call?.talk_auth_pass as string | undefined;
        let allocated = false;
        if (!localSip) {
          const sip = await getAvailableSip({ orgId: input.orgId });
          if (!sip.sipAccount) throw new Error("平台账号池里没有空闲 SIP 账号");
          localSip = sip.sipAccount;
          localPass = sip.sipPassword;
          allocated = true;
        }

        let targetNumber = "";
        let masterId: string | null = null;
        if (input.call.mode === "master" && input.call.master) {
          targetNumber = input.call.master.sipUserName ?? "";
          masterId = input.call.master.id;
          if (!targetNumber) throw new Error(`管理主机「${input.call.master.deviceName || input.call.master.sn}」尚未启用 SIP 账号`);
        } else if (input.call.mode === "phone" && input.call.phone) {
          targetNumber = toDialNumber(input.call.phone, sipServer);
        }

        const callBody: Record<string, unknown> = {
          talk_type_sel: 1,
          talk_master_number: targetNumber,
          talk_call_number_bak: 0,
        };
        if (sipServer) callBody.talk_sip_server = sipServer;
        if (allocated) {
          callBody.talk_local_number = localSip;
          callBody.talk_auth_pass = localPass;
        }
        await saveRadarCallConfig(radarRef, { masterId, call: callBody });

        if (input.call.mode === "master" && input.call.master) {
          const m = { id: input.call.master.id, sn: input.call.master.sn, orgId: input.orgId };
          await addRoomToMaster(m, roomId).catch(() => {});
          if (input.online) {
            const ipRes = await syncRadarIp(sn, 8_000).catch(() => "skip");
            if (ipRes === "saved") await reissueMasterContacts(m).catch(() => {});
          }
        }
        const targetLabel =
          input.call.mode === "master"
            ? `管理主机「${input.call.master?.deviceName || input.call.master?.sn}」`
            : `手机号 ${input.call.phone}`;
        update("call", {
          status: input.online ? "ok" : "warn",
          detail: `已配置云对讲（本机 SIP ${localSip} → ${targetLabel}）${input.online ? "" : "，设备上线后同步生效"}`,
        });
      }
    } catch (e) {
      update("call", { status: "error", detail: `通话配置失败：${errText(e)}` });
    }
  } else {
    // 选「暂不配置」时：若本机此前配置过 tts-phone（或界面显式标记 disableTts），仅清空本机 tts-phone（saveOnly），不动机构级告警留言开关
    const shouldCheckClear =
      !!input.call.disableTts ||
      (!!deviceId &&
        !(await supportsCall(input.deviceType).catch(() => false)) &&
        (await supportsTts(input.deviceType).catch(() => false)));
    if (shouldCheckClear) {
      let hasExistingPhone = !!input.call.disableTts;
      if (!hasExistingPhone) {
        const cachedVal = cachedStoredProps && TTS_PHONE in cachedStoredProps ? cachedStoredProps[TTS_PHONE]?.value : undefined;
        if (typeof cachedVal === "string" || typeof cachedVal === "number") {
          hasExistingPhone = String(cachedVal).trim().length > 0;
        } else if (deviceId) {
          const rawVal = await getDeviceRawValue(deviceId, TTS_PHONE).catch(() => undefined);
          hasExistingPhone = (typeof rawVal === "string" || typeof rawVal === "number") && String(rawVal).trim().length > 0;
        }
      }
      if (hasExistingPhone) {
        if (!tasks.some((t) => t.key === "call")) {
          const memberIdx = tasks.findIndex((t) => t.key === "member");
          const callTask: TaskState = {
            key: "call",
            title: "关闭语音留言设置",
            status: "running",
            detail: "正在清空本机语音留言电话…",
          };
          tasks = memberIdx >= 0 ? [...tasks.slice(0, memberIdx), callTask, ...tasks.slice(memberIdx)] : [...tasks, callTask];
          onTasks(tasks);
        } else {
          update("call", { status: "running", detail: "正在清空本机语音留言电话…" });
        }
        try {
          await writeDeviceProperties(sn, [{ propertyName: TTS_PHONE, value: "" }], true);
          update("call", { status: "ok", detail: "已清空本机语音留言电话（不影响机构级告警留言开关）" });
        } catch (e) {
          update("call", { status: "error", detail: `清空语音留言电话失败：${errText(e)}` });
        }
      }
    }
  }

  // 7. 长者建档与入住
  let memberId: string | undefined;
  if (input.member.enabled && input.member.realName.trim() && input.member.phoneNumber.trim()) {
    update("member", { status: "running", detail: "正在查找或创建长者档案并办理入住…" });
    try {
      const realName = input.member.realName.trim();
      const phone = input.member.phoneNumber.trim().replace(/[\s-]/g, "");
      if (!bedId) {
        bedId = await createBed(roomId, "1号床");
      }
      const existing = await findMemberByPhone(phone);
      if (existing) {
        memberId = existing.memberId;
      } else {
        memberId = await createMember({ realName, phoneNumber: phone });
      }
      if (!memberId) throw new Error("平台未返回长者 ID");
      const today = formatPlatformDateTime(platformNow()).slice(0, 10);
      await checkIn(memberId, bedId, today);
      update("member", { status: "ok", detail: `已为「${existing?.realName || realName}」办理入住` });
    } catch (e) {
      update("member", { status: "error", detail: `入住失败：${errText(e)}` });
    }
  }

  return {
    deviceId,
    sn,
    deviceName,
    deviceType: input.deviceType,
    buildingId,
    floorId,
    roomId,
    roomName,
    bedId,
    memberId,
    hasError: tasks.some((t) => t.status === "error"),
    hasWarn: tasks.some((t) => t.status === "warn"),
  };
}

/**
 * 一键补发单台雷达的安装参数与区域数组（合并 4 属性一次下发，遇到 code 103 自动等待 10 秒重发）。
 * 供手机「设备」页单台/批量补发使用。
 */
export async function reissueRadarConfig(
  sn: string,
  qlConfig: QlConfig,
  onStatus?: (msg: string) => void,
): Promise<void> {
  const normalized = enforceFixedSupervision(qlConfig);
  const arrays = toDeviceArrays(normalized);
  await writePropsWithRetry(
    sn,
    [
      { propertyName: "QL_radar_config", value: arrays.config },
      { propertyName: "QL_radar_area", value: arrays.area },
      { propertyName: "QL_radar_design", value: normalized },
      { propertyName: "QL_radar_working_type", value: normalized.workingType ?? 15 },
    ],
    onStatus,
  );
}

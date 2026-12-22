import { api, formatPlatformDateTime, parsePlatformTime, platformNow, realtime, type RequestOptions } from "@radar/core/runtime";
import { getAllDeviceLogs, isResponseOk, type DeviceResponse } from "./device";
import type { PlanElement } from "./room";
import { installAreaOf } from "../rooms/installArea";

/** 场景模板与设备场景（接口说明见 docs/site-analysis.md"场景模板与设备场景"） */

export interface SceneCondition {
  id?: string;
  property?: string;
  /** REAL 直接比较 target；COUNT 时 countOperator/countTarget 是取值比较，operator/target 是次数门槛 */
  aggregation?: string;
  /** 统计最近几条记录 */
  range?: string;
  operator?: string;
  target?: string;
  countOperator?: string;
  countTarget?: string;
  [k: string]: unknown;
}

export interface SceneAction {
  id?: string;
  name?: string;
  type?: string;
  [k: string]: unknown;
}

/** 平台的场景对象，下发时平台转成设备的 scene_config */
export interface Scene {
  id?: string;
  sceneName: string;
  isDisabled?: boolean;
  conditionType?: string;
  conditions?: SceneCondition[];
  actions?: SceneAction[];
  interExpression?: string;
  exitExpression?: string;
  /** conditionType = "timeout" 时：满足进入表达式后持续这么多秒（期间没满足退出表达式）才执行动作 */
  timeout?: number | null;
  /** 平台场景编辑页的"持续时间开关"（分钟）。6 型固件不认，带了整条下发不应答（见 docs/site-analysis.md"持续时间与久坐提醒"） */
  duration?: number | null;
  [k: string]: unknown;
}

export interface SceneTemplate {
  id: string;
  templateName: string;
  deviceType: number;
  sceneGroupName?: string;
  isDisabled?: boolean;
  updatedAt?: string;
}

/**
 * 当前机构可用的全部模板（含平台模板），停用的不要。
 * includePlatfrom（平台原拼写）必须写成 filter[includePlatfrom]=true，写成普通参数时子机构账号、切到子机构的管理员都查不到平台模板。
 */
export async function getSceneTemplates() {
  const res = await api.get<SceneTemplate[]>("/api/scene-template/pages", {
    params: { current: 1, pageSize: 1000 },
    filter: { includePlatfrom: true, isDisabled: false },
  });
  return (res.data ?? []).filter((t) => !t.isDisabled);
}

const configCache = new Map<string, Promise<Scene | undefined>>();

/** 模板里的场景定义（同一模板只取一次） */
export function getTemplateScene(templateId: string) {
  let p = configCache.get(templateId);
  if (!p) {
    p = api
      .get<{ sceneConfig?: Scene }>("/api/scene-template/config", { params: { templateId } })
      .then((r) => r.data?.sceneConfig);
    p.catch(() => configCache.delete(templateId));
    configCache.set(templateId, p);
  }
  return p;
}

/** 设备当前场景（平台库里的记录） */
export async function getDeviceScenes(deviceId: string, opts?: Pick<RequestOptions, "signal" | "priority" | "timeoutMs">) {
  return (await api.get<Scene[]>("/api/device-scene/scene", { ...opts, params: { deviceId } })).data ?? [];
}

/**
 * 从设备读回场景（IOT.gettact），30 秒超时。平台网页端两种推送都认、只按 sn 对：
 * DeviceConfigChange {sn, command:"read", data:{scenes}}（实测走的是这个），或 DeviceResponse {sn, command:"get-tact", code, data:[...]}。
 * 平台记录可能和设备不一致（例如删掉设备再添加，新设备 id 下没有记录，设备上的场景还在）。
 */
export function readDeviceScenes(sn: string, timeoutMs = 30_000) {
  return new Promise<Scene[]>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      offs.forEach((off) => off());
      clearTimeout(timer);
      fn();
    };
    const list = (v: unknown) => (Array.isArray(v) ? (v as Scene[]) : []);
    const offs = [
      realtime.on("DeviceConfigChange", (payload) => {
        const r = payload as { sn?: string; command?: string; data?: { scenes?: unknown } };
        if (r?.sn === sn && r.command === "read") finish(() => resolve(list(r.data?.scenes)));
      }),
      realtime.on("DeviceResponse", (payload) => {
        const r = payload as DeviceResponse;
        if (r?.sn !== sn || r.command !== "get-tact") return;
        finish(() => (isResponseOk(r.code) ? resolve(list(r.data)) : reject(new Error(`${r.message || "设备返回错误"}（code ${r.code}）`))));
      }),
    ];
    const timer = window.setTimeout(() => finish(() => reject(new Error("30 秒内设备没有应答，请确认设备在线"))), timeoutMs);
    api.post<unknown>("/api/device-scene/read", { sn }).catch((e) => finish(() => reject(e)));
  });
}

/**
 * 合并平台记录和设备读回的场景，规则同平台网页端：按场景名对上，同名的用设备上的内容、保留平台的 id；只在设备上有的追加在后面。
 * 只在平台上有的保留（平台网页端也是这样）。
 */
export function mergeDeviceScenes(platform: Scene[], device: Scene[]) {
  if (!device.length) return platform;
  const names = new Set(platform.map((s) => s.sceneName));
  return [
    ...platform.map((p) => {
      const d = device.find((x) => x.sceneName === p.sceneName);
      return d ? { ...d, id: p.id, sceneName: p.sceneName, isDisabled: false } : p;
    }),
    ...device.filter((d) => !names.has(d.sceneName)).map((d) => ({ ...d, isDisabled: false })),
  ];
}

const AUDIO_ACTION = "Service_play_audiofile";
/** 语音文件的比对键：去掉路径和 .wav */
const fileKey = (v: unknown) => (typeof v === "string" && v ? v.replace(/^.*\//, "").replace(/\.wav$/i, "") : undefined);

interface VoiceOption {
  label: string;
  /** 平台保存场景时要的 voiceId */
  value: string;
  fileName?: string;
}

/** 设备可用的语音（平台场景编辑页"播放本地音频"的下拉） */
export async function getSceneVoices(deviceId: string) {
  return (await api.get<VoiceOption[]>("/api/device-scene/voices-v2", { params: { deviceId } })).data ?? [];
}

/**
 * 从设备读回的"播放本地音频"动作只有 audioFileName，没有 voiceId（2026-10-21 距离测试读回过 voiceFile + .wav 和 voiceId + .wav 两种），
 * 原样保存平台会拒收（"播放音频动作缺少有效音频ID(VoiceId)"）。按语音文件补上 voiceId / voiceName / voiceFile：
 * 先找平台记录里同一个文件的动作，找不到再查 voices-v2。补不上的原样留着，保存时由平台报错。
 */
export async function fillVoiceIds(scenes: Scene[], platform: Scene[], deviceId: string) {
  const missing = scenes.flatMap((s) => s.actions ?? []).filter((a) => a.name === AUDIO_ACTION && !a.voiceId);
  if (!missing.length) return scenes;
  const known = new Map<string, { voiceId: string; voiceName?: unknown; voiceFile?: unknown }>();
  const add = (keys: unknown[], v: { voiceId: string; voiceName?: unknown; voiceFile?: unknown }) => {
    for (const k of keys.map(fileKey)) if (k && !known.has(k)) known.set(k, v);
  };
  for (const a of platform.flatMap((s) => s.actions ?? [])) {
    if (a.name === AUDIO_ACTION && typeof a.voiceId === "string" && a.voiceId)
      add([a.voiceId, a.voiceFile, a.audioFileName], { voiceId: a.voiceId, voiceName: a.voiceName, voiceFile: a.voiceFile });
  }
  if (missing.some((a) => !known.has(fileKey(a.audioFileName) ?? ""))) {
    for (const v of await getSceneVoices(deviceId).catch(() => [])) add([v.value, v.fileName], { voiceId: v.value, voiceName: v.label, voiceFile: v.fileName });
  }
  return scenes.map((s) => ({
    ...s,
    actions: s.actions?.map((a) => {
      const hit = a.name === AUDIO_ACTION && !a.voiceId ? known.get(fileKey(a.audioFileName) ?? "") : undefined;
      return hit ? { ...a, ...hit } : a;
    }),
  }));
}

/**
 * 保存并下发设备场景。整体覆盖：列表里没有的场景会被删除。
 * 返回下发指令的 seq。
 */
export async function saveDeviceScenes(sn: string, scenes: Scene[]) {
  return (await api.post<number>("/api/device-scene/scene", { sn, scenes, saveOnly: false, clear: true })).data;
}

/** 下发状态：1 等待设备应答，2 成功，3 失败 */
export interface SceneIssueStatus {
  sceneIssueStatus?: number;
  sceneIssueAt?: string;
  sceneIssueError?: string;
}

export async function getSceneIssueStatus(deviceId: string) {
  return (await api.get<SceneIssueStatus>("/api/device-config/scene-status", { params: { deviceId } })).data ?? {};
}

export type SendState = { status: "waiting" | "sending" | "ok" | "fail"; text?: string };

const parseLogTime = (s: string) => parsePlatformTime(s);

/**
 * 13 型回的 set-tact：平台不更新这类设备的下发状态（2026-10-23 录屏演示 …D339：设备 0.7 秒回 code 0，scene-status 一直是 0、没有 sceneIssueAt），
 * 从通信日志里找。先按 seq 对，对不上时取发送之后最近的一条应答。code 100 = 设备不收这类场景（超时 / 表达式）
 */
async function setTactReply(sn: string, seq: number | undefined, t0: number): Promise<SendState | undefined> {
  const { list } = await getAllDeviceLogs({ sn, command: "set-tact", range: [fmtTime(t0 - 5000), fmtTime(platformNow() + 60_000)], pageSize: 20, max: 20 });
  const replies = list
    .map((l) => {
      try {
        return { at: parseLogTime(l.createdAt), ...(JSON.parse(l.rawData ?? "") as { seq?: number; code?: number }) };
      } catch {
        return undefined;
      }
    })
    .filter((r): r is { at: number; seq?: number; code: number } => r?.code !== undefined);
  const r = replies.find((x) => seq !== undefined && x.seq === seq) ?? replies.find((x) => x.at >= t0 - 2000);
  if (!r) return;
  if (isResponseOk(r.code)) return { status: "ok", text: fmtTime(r.at) };
  return { status: "fail", text: r.code === 100 ? "设备不收这类场景（code 100）" : `设备返回错误（code ${r.code}）` };
}

/**
 * 下发后等设备应答：轮询下发状态，直到时间变了且不再是"等待"；
 * 下发状态没变时再看通信日志里设备回的 set-tact（13 型平台不更新下发状态）。seq = saveDeviceScenes 的返回值
 */
export async function waitIssued(d: { id: string; sn: string }, before: string | undefined, seq?: number, timeoutMs = 30_000) {
  const t0 = platformNow();
  const end = t0 + timeoutMs;
  while (platformNow() < end) {
    await new Promise((r) => setTimeout(r, 2000));
    const s = await getSceneIssueStatus(d.id);
    if (s.sceneIssueAt && s.sceneIssueAt !== before && s.sceneIssueStatus !== 1) {
      return s.sceneIssueStatus === 2 ? ({ status: "ok", text: s.sceneIssueAt } as SendState) : ({ status: "fail", text: s.sceneIssueError || "设备返回错误" } as SendState);
    }
    const r = await setTactReply(d.sn, seq, t0).catch(() => undefined);
    if (r) return r;
  }
  return { status: "fail", text: "30 秒内设备没有应答" } as SendState;
}

// ---------- 表达式求值 ----------

const fmtTime = (ms: number) => formatPlatformDateTime(ms);

export interface VerifyResult {
  seq?: number;
  /** 设备返回的结果文本；没有 = 超时没回（求值出错时设备只回 201，不回结果，见 docs/site-analysis.md"场景表达式"） */
  result?: string;
  ms: number;
}

/**
 * 让设备当场求值一条表达式（平台下发 IOT.callservice Service_expression_verify，不保存、不影响场景）。
 * 设备算完发 Device.postevent {Event_service_result:{service_result}}，seq 和请求的一样。
 * 平台网页端听 SignalR VerifyExpression / VerifyExpressionResult，实测浏览器收不到，所以按 seq 从通信日志里取结果。
 */
export async function verifyExpression(d: { id: string; sn: string }, expression: string, timeoutMs = 15_000): Promise<VerifyResult> {
  const t0 = platformNow();
  const seq = (await api.post<number>("/api/device-config/verify-expression", { deviceId: d.id, expression })).data;
  const tag = `"seq": ${seq},`;
  while (platformNow() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 800));
    const { list } = await getAllDeviceLogs({ sn: d.sn, command: "Device.postevent", range: [fmtTime(t0 - 5000), fmtTime(platformNow() + 60_000)], pageSize: 100, max: 300 });
    const hit = list.find((l) => l.rawData?.includes(tag) && l.rawData.includes("Event_service_result"));
    if (hit) {
      try {
        const r = (JSON.parse(hit.rawData!) as { params?: { Event_service_result?: { service_result?: unknown } } }).params?.Event_service_result?.service_result;
        return { seq, result: typeof r === "string" ? r : JSON.stringify(r), ms: platformNow() - t0 };
      } catch {
        return { seq, result: hit.rawData, ms: platformNow() - t0 };
      }
    }
  }
  return { seq, ms: platformNow() - t0 };
}

// ---------- 房间布局：区域与雷达安装区域 ----------

export interface LayoutRange {
  /** 下发给设备的区域编号，从 0 开始 */
  index: number;
  /** 2 普通床，3 干扰区，4 门，5 监护床，6 自定义区（感应区，名字自己起），7 家具 */
  type: number;
  text?: string;
  /** 空间区域类型（字典 ROOM_SPACE_TYPE），56 马桶、57 淋浴等 */
  spaceType?: number;
}

export interface RadarLayout {
  /** 雷达安装区域（字典 RADAR_INSTALL_AREA）：1 卧室，2 客厅，3 厨房，7 卫生间，9 其他 */
  installArea?: number;
  /** 雷达工作模式（3 人员跟踪，7 跌倒监测，11 呼吸睡眠，15 床位监护） */
  workingType?: number;
  ranges: LayoutRange[];
}

interface LayoutElement {
  type: number;
  sn?: string;
  rangeType?: number | null;
  rangeName?: string | null;
  qingLanConfig?: {
    workingType?: number;
    ranges?: { index?: number; type: number; text?: string; spaceType?: number }[];
    extra?: { installArea?: string | number | null; installAreaAlias?: string | null };
  };
  children?: LayoutElement[];
}

/** 房间里每台雷达的区域列表，sn → 布局 */
export async function getRoomLayouts(roomId: string) {
  const d = (await api.get<{ elements?: LayoutElement[] }>("/api/room-view/v3/detail", { params: { roomId } })).data;
  const out = new Map<string, RadarLayout>();
  const walk = (list?: LayoutElement[]) => {
    for (const e of list ?? []) {
      if (e.type === 3 && e.sn) {
        out.set(e.sn, {
          installArea: installAreaOf(e as PlanElement)?.type,
          workingType: e.qingLanConfig?.workingType,
          // 区域号 = 位置（平台下发按位置编号，存的 index 可能有空号），见 rooms/qinglan.ts zonesOf
          ranges: (e.qingLanConfig?.ranges ?? []).map((r, i) => ({ index: i, type: r.type, text: r.text, spaceType: r.spaceType })),
        });
      }
      walk(e.children);
    }
  };
  walk(d?.elements);
  return out;
}

export const SPACE_TYPE: Record<number, string> = {
  51: "床", 52: "沙发", 53: "过道", 54: "会客", 55: "餐厅", 56: "马桶", 57: "淋浴", 58: "洗漱", 59: "更衣", 60: "阅读",
};
export const RANGE_TYPE: Record<number, string> = { 2: "普通床", 3: "干扰区", 4: "门", 5: "监护床", 6: "自定义区（感应区）", 7: "家具" };
export { INSTALL_AREA } from "../rooms/installArea";

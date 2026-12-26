import { invoke } from "@tauri-apps/api/core";
import { api, apiBase, ApiError, isTauri, session } from "@radar/core";

/**
 * 步态分析（平台菜单 步态分析）：步态传感器、用户、采集记录、报告、跌倒风险明细、步态趋势与 AI 解读、单步/IMU 明细、健康评估。
 * 列表一次取完，筛选、搜索、统计都在客户端算。见 docs/site-analysis.md"步态分析"。
 */

export interface GaitSensor {
  id: string;
  sn: string;
  deviceName: string;
  /** 平台叫 Mac，苹果手机绑的是 UUID，不能当 MAC 用 */
  identifier?: string;
  orgId?: string;
  orgName?: string;
  isOnline?: boolean;
  lastActivityTime?: string;
  battery?: number;
  rssi?: number;
  datasetCount?: number;
  memberId?: string;
  realName?: string;
  sortOrder?: number;
  description?: string;
  createdAt?: string;
  createdBy?: string;
  updatedAt?: string;
}

export interface SensorForm {
  id?: string;
  deviceName: string;
  sn: string;
  sortOrder?: number;
  description?: string;
}

export async function getGaitSensors() {
  return (await api.getAll<GaitSensor>("/api/device-gait-sensor/pages", { pageSize: 500, max: 5000 })).data ?? [];
}

export async function createGaitSensor(f: SensorForm) {
  await api.post("/api/device-gait-sensor", f);
}

/** 修改要带上详情里的其他字段（identifier 等），平台的 PUT 不保证合并 */
export async function updateGaitSensor(f: SensorForm & { id: string }) {
  const cur = (await api.get<Record<string, unknown>>("/api/device-gait-sensor", { params: { id: f.id } })).data ?? {};
  await api.put("/api/device-gait-sensor", { ...cur, ...f });
}

export async function deleteGaitSensor(id: string) {
  await api.del("/api/device-gait-sensor", { params: { id } });
}

export async function bindGaitSensor(deviceId: string, memberId: string) {
  await api.post("/api/device-gait-sensor/bind", { deviceId, memberId });
}

export async function unbindGaitSensor(deviceId: string, memberId?: string) {
  await api.post("/api/device-gait-sensor/unbind", { deviceId, memberId });
}

export interface BindOption {
  memberId: string;
  realName: string;
  gender?: number;
  age?: number;
  buildingName?: string;
  floorName?: string;
  roomName?: string;
  bedName?: string;
}

/** 可绑定的用户：传感器所在机构的（超管在平台机构下能看到别的机构的传感器） */
export async function getBindOptions(orgId?: string) {
  return (await api.get<BindOption[]>("/api/member/checked-in-options", { params: { orgId } })).data ?? [];
}

/** 设备真实的最后活动时间，比列表里的新几分钟（网页端鼠标放到心跳图标上时取） */
export async function getActivityTime(sn: string) {
  return (await api.get<string>("/api/device/activity-time", { params: { sn } })).data || undefined;
}

export interface SensorStatusRow {
  role?: string;
  uptime?: string | number;
  battery?: number;
  voltage?: number;
  status?: string | number;
  phoneRssi?: number;
  masterRssi?: number;
  slaveRssi?: number;
  version?: string;
  slaveMac?: string;
  createdAt?: string;
}

/** 最近的设备状态。记录可能很多，只取最新一页 */
export async function getSensorStatus(deviceId: string) {
  const r = await api.get<SensorStatusRow[]>("/api/gait-sensor-data/pages", { params: { deviceId, current: 1, pageSize: 200 } });
  return { rows: r.data ?? [], total: r.total ?? 0 };
}

export interface SensorFallRow {
  createdAt?: string;
  deviceTime?: string;
  /** 0 未知，1 跌倒，2 疑似跌倒 */
  type?: number;
}

export async function getSensorFalls(deviceId: string) {
  return (await api.getAll<SensorFallRow>("/api/gait-data/fall-data/pages", { params: { deviceId }, pageSize: 200, max: 2000 })).data ?? [];
}

// ---------- 用户 ----------

export interface GaitMember {
  id: string;
  realName: string;
  gender?: number;
  age?: number;
  height?: number;
  weight?: number;
  phoneNumber?: string;
  orgName?: string;
  deviceCount?: number;
  checkType?: number;
  createdAt?: string;
}

export async function getGaitMembers() {
  return (await api.getAll<GaitMember>("/api/v3/gait-analysis/members", { pageSize: 500, max: 20_000 })).data ?? [];
}

// ---------- 采集记录 ----------

export interface GaitSegment {
  id: string;
  title?: string;
  deviceId?: string;
  deviceName?: string;
  sn?: string;
  memberId?: string;
  memberName?: string;
  /** 秒 */
  duration?: number;
  /** 1 低，2 中，3 高；还没评估的记录没有 */
  fallRiskType?: number;
  fallRiskTypeDsp?: string;
  fallRiskScore?: number;
  fallRiskModelName?: string;
  fallRiskModelCode?: string;
  createdAt?: string;
}

export async function getGaitSegments() {
  return (await api.getAll<GaitSegment>("/api/metric-segment/pages", { pageSize: 500, max: 50_000 })).data ?? [];
}

export interface SegmentMember {
  memberId: string;
  realName?: string;
  gender?: number;
  age?: number;
  segmentCount?: number;
  lastCreatedAt?: string;
}

/** 有采集记录的用户：列表里只有名字，这里补性别、年龄 */
export async function getSegmentMembers() {
  return (await api.get<SegmentMember[]>("/api/metric-segment/members")).data ?? [];
}

export async function deleteSegment(id: string) {
  await api.del("/api/metric-segment", { params: { id } });
}

/** 按用户现在的资料和模型重新计算报告 */
export async function regenerateSegment(memberId: string | undefined, segmentId: string) {
  await api.post("/api/gait-metric/update/segment", { memberId, segmentId });
}

export async function getGaitReport(segmentId: string) {
  return (await api.get<GaitReport>("/api/v3/gait-metric/report", { params: { segmentId } })).data;
}

export type Range = { min: number; max: number };
export type ByFoot = { left?: number; right?: number; average?: number };

/** /api/v3/gait-metric/report。评分、风险、AI 建议由平台算，偏高偏低和对称性在客户端算（见 gait/reportModel.ts） */
export interface GaitReport {
  id: string;
  title?: string;
  realName?: string;
  gender?: number;
  age?: number;
  height?: number;
  weight?: number;
  createdAt?: string;
  /** pending 生成中，empty 没结论，failed 失败 */
  aiAnalysisStatus?: string;
  aiAnalysisDeadlineAt?: string;
  fallRiskScore?: number;
  fallRiskType?: number;
  fallRiskTypeDsp?: string;
  gaitAnalysisResponse?: { analysis?: string[]; score?: number };
  /** km/h */
  stepSpeed?: number;
  stepCount?: number;
  stepHeight?: number;
  strideFrequency?: number;
  strideLength?: number;
  strideTime?: number;
  stepSymmetry?: number;
  supportPhaseRatio?: number;
  swingPhaseRatio?: number;
  doubleFootSupportTime?: number;
  double_support_ratio?: number;
  stepCountByFoot?: ByFoot;
  stepHeightByFoot?: ByFoot;
  strideLengthByFoot?: ByFoot;
  strideTimeByFoot?: ByFoot;
  supportPhaseRatioByFoot?: ByFoot;
  swingPhaseRatioByFoot?: ByFoot;
  impactForceNByFoot?: ByFoot;
  propulsiveForceNByFoot?: ByFoot;
  stepAngleByFoot?: ByFoot;
  rotationByFoot?: ByFoot;
  swingByFoot?: ByFoot;
  referenceStandard?: {
    minHeight?: number;
    maxHeight?: number;
    /** km/h */
    stepSpeed?: Range;
    strideFrequencyStepsPerMinute?: Range;
    stepSymmetryPercent?: Range;
    stepHeightCm?: Range;
    strideLengthCm?: Range;
    strideTimeSeconds?: Range;
    supportPhasePercent?: Range;
    swingPhasePercent?: Range;
    doubleSupportPercent?: Range;
    impactForceN?: Range;
    propulsiveForceN?: Range;
    stepAngleDegrees?: Range;
    rotationDegrees?: Range;
    swingCm?: Range;
  };
}

// ---------- 健康评估 ----------

export interface ScaleBrief {
  id: string;
  scaleName: string;
  category?: string;
  description?: string;
  questionCount?: number;
  assessmentCount?: number;
}

export interface AssessPanel {
  member?: { id: string; realName?: string; age?: number; gender?: number; currentRiskType?: number; currentRiskLevelName?: string };
  scales?: ScaleBrief[];
}

export async function getAssessPanel(memberId: string) {
  return (await api.get<AssessPanel>("/api/gait-assessment-scale/web/member-panel", { params: { memberId } })).data ?? {};
}

export interface ScaleQuestion {
  title: string;
  options?: { label?: string; text?: string; score?: number }[];
}

export async function getScale(id: string) {
  return (await api.get<{ id: string; scaleName: string; description?: string; questions?: ScaleQuestion[] }>("/api/gait-assessment-scale", { params: { id } })).data;
}

export interface AssessRecord {
  id?: string;
  scaleName?: string;
  realName?: string;
  age?: number;
  gender?: number;
  totalScore?: number;
  riskType?: number;
  riskLevelName?: string;
  assessmentTime?: string;
  healthAdvice?: string;
  answers?: { questionTitle?: string; questionIndex?: number; optionLabel?: string; optionText?: string; optionIndex?: number; score?: number }[];
}

export async function getAssessRecords(memberId: string, scaleId: string) {
  return (await api.getAll<AssessRecord>("/api/gait-assessment-record/web/member-pages", { params: { memberId, scaleId }, pageSize: 100, max: 2000 })).data ?? [];
}

export async function getAssessRecord(id: string) {
  return (await api.get<AssessRecord>("/api/gait-assessment-record", { params: { id } })).data;
}

export async function submitAssess(memberId: string, scaleId: string, answers: number[]) {
  const body = { memberId, scaleId, answers: answers.map((optionIndex, questionIndex) => ({ questionIndex, optionIndex })) };
  return (await api.post<AssessRecord>("/api/gait-assessment-record/web/submit", body)).data;
}

/** 同步传感器在线状态（网页端点击心跳图标触发） */
export async function syncDeviceOnlineStatus(sn: string) {
  await api.get("/api/device/sync-online-status", { params: { sn } });
}

// ---------- 跌倒风险计算明细 ----------

export interface FallRiskBreakdownItem {
  factorKey: string;
  factorName: string;
  sourceType?: "medical_history" | "gait_metric" | "assessment_scale" | string;
  unit?: string;
  calculationUnit?: string;
  value?: string;
  rawValue?: string;
  referenceRange?: string;
  referenceMin?: number;
  referenceMax?: number;
  maxScore: number;
  ruleScore: number;
  factorScore: number;
  matchedRuleText?: string;
  isMissing?: boolean;
}

export interface FallRiskBreakdown {
  isValid?: boolean;
  totalScore?: number;
  riskType?: number;
  riskLevelName?: string;
  modelName?: string;
  modelCode?: string;
  missingFactors?: string[];
  items?: FallRiskBreakdownItem[];
}

export async function getFallRiskBreakdown(segmentId: string) {
  return (await api.get<FallRiskBreakdown>("/api/v3/gait-analysis/fall-risk-breakdown", { params: { segmentId } })).data;
}

// ---------- 步态趋势与 AI 解读 ----------

export interface GaitTrendMember {
  memberId: string;
  realName?: string;
  gender?: number;
  age?: number;
  height?: number;
  weight?: number;
  bedNum?: number;
}

export interface GaitTrendSummary {
  totalCount?: number;
  excellentCount?: number;
  goodCount?: number;
  poorCount?: number;
  latestSegmentId?: string;
  latestScore?: number;
  latestLevel?: string;
  latestScoreChange?: number;
  latestCreatedAt?: string;
}

export interface GaitTrendPoint {
  date: string;
  score: number | null;
}

export interface GaitTrendRecord {
  id: string;
  title?: string;
  createdAt?: string;
  deviceName?: string;
  sn?: string;
  duration?: number;
  score?: number;
  level?: string;
  stepCount?: number;
  strideFrequency?: number;
  /** km/h */
  stepSpeed?: number;
  strideLength?: number;
  stepLength?: number;
  stepHeight?: number;
  stepWidth?: number;
  stepSymmetry?: number;
  stepTime?: number;
  strideTime?: number;
  doubleFootSupportTime?: number;
  supportPhaseLeft?: number;
  supportPhaseRight?: number;
  swingPhaseLeft?: number;
  swingPhaseRight?: number;
  impactForceLeft?: number;
  impactForceRight?: number;
  propulsiveForceLeft?: number;
  propulsiveForceRight?: number;
  stepAngleLeft?: number;
  stepAngleRight?: number;
  swingLeft?: number;
  swingRight?: number;
  rotationLeft?: number;
  rotationRight?: number;
}

export async function getTrendMember(memberId: string, startAt: string, endAt: string) {
  return (await api.get<GaitTrendMember>("/api/v3/gait-metric/trend-member", { params: { memberId, startAt, endAt } })).data;
}

export async function getTrendSummary(memberId: string, startAt: string, endAt: string) {
  return (await api.get<GaitTrendSummary>("/api/v3/gait-metric/trend-summary", { params: { memberId, startAt, endAt } })).data;
}

export async function getScoreTrend(memberId: string, startAt: string, endAt: string) {
  return (await api.get<GaitTrendPoint[]>("/api/v3/gait-metric/trend", { params: { memberId, startAt, endAt, trendType: 1 } })).data ?? [];
}

export async function getTrendRecords(memberId: string, startAt: string, endAt: string, pageSize = 1000) {
  return (
    (
      await api.get<GaitTrendRecord[]>("/api/v3/gait-metric/trend-records", {
        params: { memberId, startAt, endAt, pageIndex: 1, pageSize },
      })
    ).data ?? []
  );
}

/** 增量解析 SSE 文本（支持 message / thinking / text.reset / DONE） */
export interface SseState {
  content: string;
  thinking: string;
  done: boolean;
  buffer: string;
  event: string;
}

export function createSseState(): SseState {
  return { content: "", thinking: "", done: false, buffer: "", event: "message" };
}

export function feedSseChunk(state: SseState, chunk: string): SseState {
  state.buffer += chunk.replace(/\r\n/g, "\n");
  let idx: number;
  while ((idx = state.buffer.indexOf("\n")) >= 0) {
    const line = state.buffer.slice(0, idx);
    state.buffer = state.buffer.slice(idx + 1);
    if (!line.trim()) {
      state.event = "message";
      continue;
    }
    if (line.startsWith("event:")) {
      state.event = line.slice(6).trim() || "message";
      continue;
    }
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trimStart();
    if (state.event === "text.reset") {
      state.content = "";
      state.thinking = "";
      continue;
    }
    if (raw === "DONE" || raw === "[DONE]") {
      state.done = true;
      continue;
    }
    let delta = raw;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === "string") delta = parsed;
      else if (parsed && typeof parsed === "object" && "content" in parsed) {
        delta = String((parsed as { content?: unknown }).content ?? "");
      }
    } catch {
      /* 纯文本 data 原样追加 */
    }
    if (state.event === "thinking") state.thinking += delta;
    else state.content += delta;
  }
  return state;
}

/**
 * 步态趋势 AI 解读（POST /api/v3/ai/sse/reports/interpretation）。
 * 浏览器调试走流式 fetch；Tauri 桌面端走 Rust api_request 取回完整 SSE 文本后按同一解析器输出。
 */
export async function streamGaitTrendAi(opts: {
  memberId: string;
  startDate: string;
  endDate: string;
  bypassCache?: boolean;
  signal?: AbortSignal;
  onUpdate: (s: { content: string; thinking: string }) => void;
}) {
  const s = session.get();
  if (!s?.server) throw new ApiError("未选择服务器");
  const url = `${apiBase(s.server)}/api/v3/ai/sse/reports/interpretation`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
    "accept-language": "zh-CN",
    locale: "zh-CN",
    authorization: `Bearer ${s.token}`,
    orgid: s.orgId,
    orgtype: String(s.orgType),
  };
  if (opts.bypassCache) headers["x-bypass-final-response-cache"] = "true";
  const body = JSON.stringify({
    kind: "gaitTrend",
    memberId: opts.memberId,
    startDate: opts.startDate,
    endDate: opts.endDate,
  });

  const state = createSseState();
  if (isTauri) {
    const requestId = `gait-ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const onAbort = () => void invoke("api_cancel", { requestId }).catch(() => {});
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const buf = await invoke<ArrayBuffer>("api_request", {
        method: "POST",
        url,
        headers,
        body,
        timeoutMs: 120_000,
        requestId,
      });
      const bytes = new Uint8Array(buf);
      const nl = bytes.indexOf(10);
      const td = new TextDecoder();
      const meta = JSON.parse(td.decode(bytes.subarray(0, nl))) as { status: number };
      const text = td.decode(bytes.subarray(nl + 1));
      if (meta.status === 401) {
        session.expire();
        throw new ApiError("登录已失效，请重新登录", 401);
      }
      if (meta.status < 200 || meta.status >= 300) throw new ApiError(`HTTP ${meta.status}`, meta.status);
      feedSseChunk(state, `${text}\n`);
      opts.onUpdate({ content: state.content, thinking: state.thinking });
      return { content: state.content, thinking: state.thinking };
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }

  const res = await window.fetch(url, { method: "POST", headers, body, signal: opts.signal });
  if (res.status === 401) {
    session.expire();
    throw new ApiError("登录已失效，请重新登录", 401);
  }
  if (!res.ok) throw new ApiError(`HTTP ${res.status}`, res.status);
  if (!res.body) {
    feedSseChunk(state, `${await res.text()}\n`);
    opts.onUpdate({ content: state.content, thinking: state.thinking });
    return { content: state.content, thinking: state.thinking };
  }
  const reader = res.body.getReader();
  const td = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    feedSseChunk(state, td.decode(value, { stream: true }));
    opts.onUpdate({ content: state.content, thinking: state.thinking });
  }
  feedSseChunk(state, `${td.decode()}\n`);
  opts.onUpdate({ content: state.content, thinking: state.thinking });
  return { content: state.content, thinking: state.thinking };
}

// ---------- 单步步态明细 & IMU 原始数据 ----------

export interface GaitStepRow {
  timestamp?: string;
  createdAt?: string;
  hostTime?: number;
  segmentId?: string;
  memberId?: string;
  stepId?: number;
  /** mm */
  strideLength?: number;
  /** ms */
  strideTime?: number;
  /** cm */
  stepHeight?: number;
  /** mm/s */
  stepSpeed?: number;
  /** ° */
  stepAngle?: number;
  /** cm */
  swingAmplitude?: number;
  /** m/s² */
  impactAccel?: number;
  /** m/s² */
  pushAccel?: number;
  /** % */
  stancePhase?: number;
  /** % */
  swingPhase?: number;
  /** ° */
  rotationAngle?: number;
  /** ms */
  liftTime?: number;
  fallTime?: number;
  launchTime?: number;
  landTime?: number;
  gaitType?: number;
  /** 0 左脚，1 右脚 */
  role?: number;
}

export async function getAllGaitStepData(segmentId: string) {
  return (
    (
      await api.getAll<GaitStepRow>("/api/gait-data/pages", {
        filter: { deviceId: segmentId },
        pageSize: 200,
        max: 5000,
      })
    ).data ?? []
  );
}

export interface GaitImuRow {
  createdAt?: string;
  segmentId?: string;
  deviceTime?: string;
  hostTime?: number;
  /** μs */
  timestamp?: number;
  rawAx?: number;
  rawAy?: number;
  rawAz?: number;
  rawGx?: number;
  rawGy?: number;
  rawGz?: number;
  ax?: number;
  ay?: number;
  az?: number;
  gx?: number;
  gy?: number;
  gz?: number;
  qx?: number;
  qy?: number;
  qz?: number;
  qw?: number;
  temperature?: number;
  /** 0 左脚，1 右脚 */
  role?: number;
}

export async function getGaitImuPage(segmentId: string, current: number, pageSize: number, role?: number) {
  const filter: Record<string, string | number | undefined> = { datasetId: segmentId };
  if (role === 0 || role === 1) filter.role = role;
  const r = await api.get<GaitImuRow[]>("/api/imu-data/pages", {
    filter,
    params: { current, pageSize },
  });
  return { rows: r.data ?? [], total: r.total ?? 0 };
}

// ---------- 机构级健康评估汇总 ----------

export interface OrgAssessScale {
  id: string;
  scaleName: string;
  category?: string;
  isEnabled?: boolean;
  description?: string;
  assessmentCount?: number;
}

export interface OrgAssessStats {
  lowRiskCount: number;
  mediumRiskCount: number;
  highRiskCount: number;
  totalCount: number;
}

export interface OrgAssessItem {
  id: string;
  scaleId?: string;
  memberId?: string;
  realName?: string;
  age?: number;
  gender?: number;
  assessmentTime?: string;
  totalScore?: number;
  riskType?: number;
  riskLevelName?: string;
}

export async function getOrgAssessScales() {
  return (await api.get<OrgAssessScale[]>("/api/gait-assessment-scale/pages", { params: { current: 1, page: 1, pageSize: 100 } })).data ?? [];
}

export async function getOrgAssessRecords(scaleId: string, current = 1, pageSize = 200) {
  const r = await api.get<{ items?: OrgAssessItem[]; stats?: OrgAssessStats }>("/api/gait-assessment-record/pages", {
    filter: { scaleId },
    params: { current, pageSize },
  });
  return {
    items: r.data?.items ?? [],
    stats: r.data?.stats ?? { lowRiskCount: 0, mediumRiskCount: 0, highRiskCount: 0, totalCount: r.total ?? 0 },
    total: r.total ?? r.data?.stats?.totalCount ?? 0,
  };
}

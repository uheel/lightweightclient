import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Dropdown, Input, InputNumber, Modal, Select, Space, Spin, Switch, Tag, Tooltip } from "antd";
import { CopyOutlined, DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined, SlidersOutlined } from "@ant-design/icons";
import { RES } from "@radar/core";
import { awaitDeviceResponse, getStoredProperties, isUltraTtsType, readDeviceProperties, supportsTts, WORKING_TYPE, writeDeviceProperties, type Radar, type StoredProperty } from "../api/device";
import {
  alertTypeOf,
  DEFAULT_TTS_TEMPLATE,
  getAlertTypeConfig,
  getAlertTypes,
  renderTtsVoiceMessage,
  setTtsVoiceMessage,
  setWatchPush,
  watchPushOn,
  TTS_MAX_LENGTH,
  TTS_PHONE,
  TTS_VARIABLES,
  type AlertType,
  type AlertTypeConfig,
} from "../api/alertType";
import { getMasterOptions, getRadarCallConfig, orgOf, type MasterOption } from "../api/master";
import { getOrgSettings, onWatchPushChanged } from "../api/orgSettings";
import { isMobileNumber, toShownNumber } from "./dialNumber";
import {
  fillVoiceIds,
  getDeviceScenes,
  getRoomLayouts,
  getSceneIssueStatus,
  mergeDeviceScenes,
  RANGE_TYPE,
  readDeviceScenes,
  saveDeviceScenes,
  SPACE_TYPE,
  waitIssued,
  type LayoutRange,
  type RadarLayout,
  type Scene,
} from "../api/scene";
import { callsMaster, durationOf, playsAudio, removeScenes, templateAreaValues, upsertScene } from "../scenes/plan";
import {
  adaptSceneToDevice,
  checkRecipeCompatibility,
  deleteCustomAlarm,
  describeScene,
  getRecipe,
  isRecipeSupported,
  loadCustomAlarms,
  matchAreaForRecipe,
  maxDurationMinutes,
  supportsLeaveDelay,
  synthesizeRecipe,
  timeRangeOf,
  validateScene,
  validateSceneContext,
  workingTypeFromStored,
  type AlarmRecipe,
  type CustomAlarmPreset,
} from "../scenes/synthesizer";
import { getDeviceSceneProfile } from "../scenes/catalog";
import { parseArray } from "../rooms/qinglan";
import { useRefreshOn, type Topic } from "../workspace/dataChange";
import { HelpTip, ScopeBadge } from "../workspace/ScopeBadge";
import { PermButton, usePerm } from "../workspace/Perm";
import SceneBuilderModal from "./SceneBuilderModal";

/**
 * 单设备「告警配置」页（无模板依赖）：
 * 1. 常用快捷告警：直接按设备型号自动合成合规 Scene JSON（不再依赖平台 /api/scene-template），支持跌倒、离床延迟、坐起、坐地、房间/区域滞留、久坐、马桶/淋浴、夜间出没、体征异常等；
 * 2. 全部告警场景 & 自定义编排：完整展示设备上当前所有生效规则的中文解读，支持自由新增、编辑、复制、删除任意自定义告警以及复用本机自定义告警库。
 */

/** 核心置顶快捷告警配方 ID */
const CORE_RECIPE_IDS = [
  "leave_bed",
  "sit_up",
  "suspected_fall",
  "fall",
  "floor_sit",
  "room_stay",
  "area_stay",
  "sedentary",
];

/** 展开后显示的扩展快捷告警配方 ID */
const EXTRA_RECIPE_IDS = [
  "toilet_sit",
  "shower_long",
  "night_presence",
  "over_sleep",
  "heart_high",
  "heart_low",
  "breath_high",
  "breath_low",
  "apnea",
  "vital_weak",
  "voice_sos",
  "bt_sos",
];

const parseObject = (v: unknown) => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return undefined;
  }
};

function zonesFromProps(values: Record<string, StoredProperty>, layout?: RadarLayout): LayoutRange[] {
  const named = (parseObject(values.QL_radar_design?.value) as { ranges?: { text?: string; spaceType?: number }[] } | undefined)?.ranges;
  return (parseArray(values.QL_radar_area?.value) ?? [])
    .map((row) => parseArray(row))
    .filter((r): r is unknown[] => !!r && r.length >= 2)
    .map((r) => {
      const index = Number(r[0]);
      const n = named?.[index] ?? layout?.ranges.find((x) => x.index === index);
      return { index, type: Number(r[1]), text: n?.text, spaceType: n?.spaceType };
    });
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const rangeText = (r: LayoutRange) =>
  `区域 ${r.index} · ${r.text || (r.spaceType !== undefined && SPACE_TYPE[r.spaceType]) || RANGE_TYPE[r.type] || `类型 ${r.type}`}`;

const MODE_TAG: Record<string, { label: string; color?: string }> = {
  conditions: { label: "条件" },
  timeout: { label: "延迟超时", color: "purple" },
  expression: { label: "表达式", color: "geekblue" },
};

interface QuickRow {
  recipe: AlarmRecipe;
  current?: Scene;
}

const REFRESH_ON: Topic[] = ["config", "design"];

export default function AlarmTab({
  d,
  online,
  callable,
  onGoCall,
}: {
  d: Radar;
  online: boolean;
  callable?: boolean;
  onGoCall?: () => void;
}) {
  const { message, modal } = App.useApp();
  const { allowed: canScene } = usePerm("DEVICE_RADAR_MANAGE:scene-config");
  const { allowed: canAlertType } = usePerm({ orgAdmin: true, anyOf: RES.alertTypeUpdate });
  const [ttsSupported, setTtsSupported] = useState(() => isUltraTtsType(d.deviceType));
  useEffect(() => {
    let alive = true;
    supportsTts(d.deviceType).then((ok) => alive && setTtsSupported(ok));
    return () => {
      alive = false;
    };
  }, [d.deviceType]);
  const tts = !callable && ttsSupported;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [alertTypes, setAlertTypes] = useState<AlertType[]>([]);
  const [layout, setLayout] = useState<RadarLayout>();
  const [propZones, setPropZones] = useState<LayoutRange[]>([]);
  const [workingType, setWorkingType] = useState<number>();
  const [pick, setPick] = useState<Record<string, number>>({});
  const [dur, setDur] = useState<Record<string, number | null>>({});
  const [showMoreQuick, setShowMoreQuick] = useState(false);

  const [master, setMaster] = useState<MasterOption>();
  const [emergency, setEmergency] = useState<{ number: string; type?: number }>({ number: "" });
  const [pendingCall, setPendingCall] = useState<Record<string, boolean>>({});
  const [ttsPhone, setTtsPhone] = useState<{ value: string; editing?: string; saving?: boolean }>({ value: "" });
  const [ttsCfg, setTtsCfg] = useState<Map<string, AlertTypeConfig>>(new Map());
  const ttsCfgRef = useRef(ttsCfg);
  ttsCfgRef.current = ttsCfg;
  const [ttsDraft, setTtsDraft] = useState<{ label: string; alertTypeId: string; content: string }>();
  const [watchAll, setWatchAll] = useState(false);

  const [busy, setBusy] = useState<string>();
  const [result, setResult] = useState<{ label: string; ok: boolean; text?: string }>();
  const [deviceRead, setDeviceRead] = useState<{ state: "skip" | "reading" | "ok" | "fail"; text?: string; extra?: number }>({ state: "skip" });

  // 自定义规则编辑器弹窗状态
  const [builder, setBuilder] = useState<{
    open: boolean;
    initialScene?: Scene;
    initialRecipeId?: string;
    replaceName?: string;
    title?: string;
  }>({ open: false });
  const [customPresets, setCustomPresets] = useState<CustomAlarmPreset[]>(() => loadCustomAlarms());

  async function load(quiet = false) {
    if (!quiet) {
      setLoading(true);
      setError(undefined);
    }
    try {
      const [current, layouts, props, aTypes, mine] = await Promise.all([
        getDeviceScenes(d.id),
        d.roomId ? getRoomLayouts(d.roomId).catch(() => undefined) : undefined,
        getStoredProperties(d.sn).catch(() => ({}) as Record<string, StoredProperty>),
        getAlertTypes().catch(() => [] as AlertType[]),
        callable ? Promise.all([getRadarCallConfig(d), getMasterOptions(d)]).catch(() => undefined) : undefined,
      ]);

      const number = String(props.talk_master_number?.value ?? "");
      const type = props.talk_type_sel?.value;
      setEmergency({ number, type: type === undefined || type === null || type === "" ? undefined : Number(type) });
      setMaster(mine?.[1].find((o) => (mine[0].masterId ? o.id === mine[0].masterId : !!o.sipUserName && o.sipUserName === number)));
      if (callable && online && !d.isDisabled) readEmergency(mine?.[1] ?? [], mine?.[0].masterId);
      setTtsPhone((p) => ({ value: String(props[TTS_PHONE]?.value ?? ""), editing: quiet ? p.editing : undefined }));

      // 收集本设备常用配方 + 已有场景涉及的全部 alertTypeId
      const recipeIds = [...CORE_RECIPE_IDS, ...EXTRA_RECIPE_IDS]
        .map((id) => getRecipe(id)?.defaultAlertTypeId)
        .filter((x): x is string => !!x);
      const ids = new Set([...recipeIds, ...current.map(alertTypeOf).filter((x): x is string => !!x)]);
      const [cfgs, orgSettings] = await Promise.all([
        Promise.all([...ids].map((id) => getAlertTypeConfig(id, d).catch(() => undefined))),
        orgOf(d).then(getOrgSettings).catch(() => undefined),
      ]);
      setTtsCfg(new Map(cfgs.filter((c): c is AlertTypeConfig => !!c).map((c) => [c.alertTypeId, c])));
      setWatchAll(!!orgSettings?.alertSettings?.enableNotifyWatch);
      setAlertTypes(aTypes);
      setScenes(current);
      const lay = layouts?.get(d.sn);
      setLayout(lay);
      setPropZones(zonesFromProps(props, lay));
      setWorkingType(workingTypeFromStored(props, lay?.workingType));
      setCustomPresets(loadCustomAlarms());
      if (!quiet) setDur({});
      setLoading(false);
      readDevice(current);
    } catch (e) {
      if (!quiet) setError(errText(e));
      setLoading(false);
    }
  }

  async function readEmergency(options: MasterOption[], masterId?: string) {
    try {
      const v = await awaitDeviceResponse<Record<string, unknown>>(d.sn, "get-property", () =>
        readDeviceProperties(d.sn, ["talk_master_number", "talk_type_sel"]),
      );
      const number = String(v?.talk_master_number ?? "");
      const t = v?.talk_type_sel;
      setEmergency({ number, type: t === undefined || t === null || t === "" ? undefined : Number(t) });
      if (!masterId) setMaster(options.find((o) => !!o.sipUserName && o.sipUserName === number));
    } catch {
      /* 读不到就用平台记录 */
    }
  }

  async function readDevice(platform: Scene[]) {
    if (!online || d.isDisabled) return setDeviceRead({ state: "skip" });
    setDeviceRead({ state: "reading" });
    try {
      const merged = await fillVoiceIds(mergeDeviceScenes(platform, await readDeviceScenes(d.sn)), platform, d.id);
      setScenes(merged);
      setDeviceRead({ state: "ok", extra: merged.length - platform.length });
    } catch (e) {
      setDeviceRead({ state: "fail", text: errText(e) });
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.id, callable]);

  useRefreshOn(REFRESH_ON, () => load(true));

  useEffect(() => {
    let seq = 0;
    return onWatchPushChanged(async () => {
      const my = ++seq;
      const ids = [...ttsCfgRef.current.keys()];
      const [cfgs, orgSettings] = await Promise.all([
        Promise.all(ids.map((id) => getAlertTypeConfig(id, d).catch(() => undefined))),
        orgOf(d).then(getOrgSettings).catch(() => undefined),
      ]);
      if (my !== seq) return;
      setTtsCfg(new Map(cfgs.filter((c): c is AlertTypeConfig => !!c).map((c) => [c.alertTypeId, c])));
      setWatchAll(!!orgSettings?.alertSettings?.enableNotifyWatch);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.id]);

  const active = useMemo(() => scenes.filter((s) => !s.isDisabled), [scenes]);
  const alertTypeNames = useMemo(
    () => Object.fromEntries(alertTypes.map((a) => [a.id, a.alertTypeName])),
    [alertTypes],
  );

  // 快捷告警行（仅列当前型号支持的内置配方，零平台模板依赖）
  const visibleRecipeIds = showMoreQuick ? [...CORE_RECIPE_IDS, ...EXTRA_RECIPE_IDS] : CORE_RECIPE_IDS;
  const rows: QuickRow[] = useMemo(() => {
    return visibleRecipeIds
      .filter((id) => isRecipeSupported(id, d.deviceType))
      .map((id) => getRecipe(id)!)
      .map((recipe) => ({
        recipe,
        current: active.find((s) => s.sceneName === recipe.name || recipe.aliases.includes(s.sceneName)),
      }));
  }, [visibleRecipeIds, d.deviceType, active]);

  const extraSupportedCount = useMemo(
    () => EXTRA_RECIPE_IDS.filter((id) => isRecipeSupported(id, d.deviceType)).length,
    [d.deviceType],
  );

  // 区域以安装设置为准，没读到时用房间布置
  const supportsArea = getDeviceSceneProfile(d.deviceType).supportsArea;
  const ranges = propZones.length ? propZones : (layout?.ranges ?? []);
  const hasBedZone = ranges.some((r) => r.type === 5);
  const areaOptions = ranges.filter((r) => r.type !== 3).map((r) => ({ value: r.index, label: rangeText(r) }));
  const areaLabel = (i: number) => {
    const r = ranges.find((x) => x.index === i);
    return r ? rangeText(r) : `区域 ${i}`;
  };
  const areaOf = (s?: Scene) => {
    const v = s ? templateAreaValues(s).find((x) => /^-?\d+$/.test(x)) : undefined;
    return v === undefined ? undefined : Number(v);
  };

  function areaFor(r: QuickRow): { area?: number; need: boolean; pickable: boolean; why?: string; shortTag?: string } {
    const compat = checkRecipeCompatibility(r.recipe, {
      deviceType: d.deviceType,
      workingType,
      zones: supportsArea ? ranges : undefined,
      areaMode: "pickable",
    });
    const needsArea = !!r.recipe.area && supportsArea;
    const pickable = needsArea && r.recipe.area?.kind !== "bed";
    if (!compat.ok) {
      return { need: needsArea, pickable, why: compat.reason, shortTag: compat.shortTag };
    }
    if (!needsArea || !r.recipe.area) return { need: false, pickable: false };
    if (r.recipe.area.kind === "bed") {
      return { area: compat.matchedArea, need: true, pickable: false };
    }
    const cur = pick[r.recipe.id] ?? areaOf(r.current) ?? compat.matchedArea ?? matchAreaForRecipe(r.recipe, ranges)?.index;
    return cur !== undefined
      ? { area: cur, need: true, pickable: true }
      : { need: true, pickable: true, why: areaOptions.length ? "先选区域" : "区域划分里没有可选的区域", shortTag: "请选区域" };
  }

  const maxMin = maxDurationMinutes(d.deviceType);
  const delayOk = supportsLeaveDelay(d.deviceType);
  const defaultMinutes = (r: QuickRow) =>
    r.recipe.stayDuration ? Math.min(r.recipe.stayDuration.defaultMin, maxMin) : undefined;
  const durationFor = (r: QuickRow) =>
    r.recipe.leaveDelay
      ? r.recipe.id in dur
        ? (dur[r.recipe.id] ?? undefined)
        : r.current && durationOf(r.current)
      : r.recipe.stayDuration
        ? (dur[r.recipe.id] ?? (r.current && durationOf(r.current)) ?? defaultMinutes(r))
        : undefined;
  const showLeaveDelay = (r: QuickRow) => !!r.recipe.leaveDelay && delayOk;
  const hasMinutes = (r: QuickRow) => !!r.recipe.stayDuration || showLeaveDelay(r);
  const minutesHint = d.deviceType === 13 ? `13 型最多 ${maxMin} 分钟（设备每人只存 ${maxMin} 分钟的记录）` : undefined;

  const callFor = (r: QuickRow) => pendingCall[r.recipe.id] ?? callsMaster(r.current);
  function callBlock(r: QuickRow) {
    if (playsAudio(r.current)) return "这个告警当前绑定了本地音频，平台规定播放音频和拨号只能二选一";
    if (!emergency.number) return "紧急号码是空的，先到“通话”页设置";
  }
  const isPhone = isMobileNumber(emergency.number);
  const emergencyText =
    master && master.sipUserName === emergency.number
      ? `主机 ${master.deviceName || master.sn}`
      : isPhone
        ? "手机"
        : emergency.type === 0
          ? "局域网模式下号码基本不起作用"
          : "SIP 号";

  const alertTypeFor = (r: QuickRow) => alertTypeOf(r.current) ?? r.recipe.defaultAlertTypeId;
  const ttsOn = (id?: string) => !!(id && ttsCfg.get(id)?.enableTtsVoiceMessage);

  // ---------- 下发公用方法 ----------

  async function commitSceneList(label: string, nextList: Scene[], okMsg: string) {
    setBusy(label);
    setResult(undefined);
    try {
      const before = (await getSceneIssueStatus(d.id)).sceneIssueAt;
      const filled = await fillVoiceIds(nextList, scenes, d.id);
      const seq = await saveDeviceScenes(d.sn, filled);
      const s = await waitIssued(d, before, seq);
      setResult({ label, ok: s.status === "ok", text: s.text });
      if (s.status === "ok") message.success(okMsg);
      setScenes(await getDeviceScenes(d.id));
      return s.status === "ok";
    } catch (e) {
      setResult({ label, ok: false, text: errText(e) });
      message.error(`操作失败：${errText(e)}`);
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  async function applyQuick(r: QuickRow, on: boolean, area?: number, duration = durationFor(r), call = callFor(r)) {
    const names = [r.recipe.name, ...r.recipe.aliases];
    let nextList: Scene[];
    if (!on) {
      nextList = removeScenes(scenes, names);
    } else {
      try {
        const synthesized = synthesizeRecipe(r.recipe.id, d.deviceType, {
          sceneName: r.current?.sceneName || r.recipe.name,
          areaIndex: area,
          minutes: duration ?? undefined,
          timeRange: timeRangeOf(r.current),
          callMaster: callable ? call && !playsAudio(r.current) : undefined,
        });
        nextList = upsertScene(scenes, synthesized, names);
      } catch (e) {
        setResult({ label: r.recipe.name, ok: false, text: errText(e) });
        return;
      }
    }
    const ok = await commitSceneList(r.recipe.name, nextList, `${r.recipe.name}已${on ? "开启" : "关闭"}`);
    if (ok) {
      setDur(({ [r.recipe.id]: _, ...rest }) => rest);
      setPendingCall(({ [r.recipe.id]: _, ...rest }) => rest);
    }
  }

  function commitDuration(r: QuickRow, area?: number) {
    if (!(r.recipe.id in dur) || !r.current || busy) return;
    const v = dur[r.recipe.id] ?? undefined;
    if ((v === undefined && !r.recipe.leaveDelay) || v === durationOf(r.current)) return;
    applyQuick(r, true, area, v);
  }

  async function applyCustomScene(scene: Scene) {
    const replaceNames = builder.replaceName ? [builder.replaceName, scene.sceneName] : [scene.sceneName];
    const nextList = upsertScene(scenes, scene, replaceNames);
    const ok = await commitSceneList(scene.sceneName, nextList, `已保存并下发告警「${scene.sceneName}」`);
    setCustomPresets(loadCustomAlarms());
    if (ok) setBuilder({ open: false });
  }

  function deleteSingleScene(scene: Scene) {
    modal.confirm({
      title: `删除场景「${scene.sceneName}」？`,
      content: "将从该设备移除此告警规则并立刻重新下发其余场景。",
      okText: "删除并下发",
      okButtonProps: { danger: true },
      onOk: async () => {
        const nextList = removeScenes(scenes, [scene.sceneName]);
        await commitSceneList(scene.sceneName, nextList, `已删除「${scene.sceneName}」`);
      },
    });
  }

  async function applySavedPreset(p: CustomAlarmPreset) {
    try {
      const adapted = adaptSceneToDevice(p.scene, d.deviceType, { layout, areaRole: p.areaRole });
      const ctxErrs = validateSceneContext(adapted, d.deviceType, {
        workingType,
        zones: supportsArea ? ranges : undefined,
      }).filter((x) => x.level === "error");
      if (ctxErrs.length) {
        message.error(`无法应用：${ctxErrs[0]!.text}`);
        return;
      }
      const nextList = upsertScene(scenes, adapted, [adapted.sceneName]);
      await commitSceneList(adapted.sceneName, nextList, `已应用本机方案「${adapted.sceneName}」`);
    } catch (e) {
      message.error(`无法直接应用：${errText(e)}（可点击「自定义告警」手动调整）`);
    }
  }

  // ---------- 语音留言与手表推送 ----------

  async function saveTts(label: string, alertTypeId: string, enable: boolean, content?: string) {
    setBusy(label);
    try {
      await setTtsVoiceMessage(alertTypeId, d, enable, content);
      const cfg = await getAlertTypeConfig(alertTypeId, d);
      setTtsCfg((m) => new Map(m).set(alertTypeId, cfg));
      message.success(`${label}的语音留言已${enable ? "开启" : "关闭"}`);
      return true;
    } catch (e) {
      message.error(`保存语音留言失败：${errText(e)}`);
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  function toggleTts(r: QuickRow, alertTypeId: string, on: boolean) {
    const cur = ttsCfg.get(alertTypeId)?.ttsVoiceMessageContent;
    if (on) return setTtsDraft({ label: r.recipe.name, alertTypeId, content: cur || renderTtsVoiceMessage(DEFAULT_TTS_TEMPLATE, r.recipe.name) });
    modal.confirm({
      title: `关闭${r.recipe.name}的语音留言？`,
      content: `语音留言按告警类型对整个机构生效，关闭后机构里所有设备的${r.recipe.name}都不再打语音留言电话。`,
      okText: "关闭",
      onOk: () => saveTts(r.recipe.name, alertTypeId, false),
    });
  }

  async function toggleWatch(label: string, alertTypeId: string, on: boolean) {
    setBusy(label);
    try {
      const cfg = await setWatchPush(alertTypeId, on, d);
      setTtsCfg((m) => new Map(m).set(alertTypeId, cfg));
      message.success(`${label}${on ? "会推送到护工手表" : "不再推送到护工手表"}（机构里所有设备）`);
    } catch (e) {
      message.error(`保存失败：${errText(e)}`);
    } finally {
      setBusy(undefined);
    }
  }

  async function saveTtsPhone() {
    const v = (ttsPhone.editing ?? "").trim().replace(/[\s-]/g, "");
    if (v && !isMobileNumber(v)) return message.error("请填 11 位手机号");
    setTtsPhone((p) => ({ ...p, saving: true }));
    try {
      await writeDeviceProperties(d.sn, [{ propertyName: TTS_PHONE, value: v }], true);
      setTtsPhone({ value: v });
      message.success(v ? "语音留言电话已保存" : "已清空语音留言电话");
    } catch (e) {
      message.error(`保存失败：${errText(e)}`);
      setTtsPhone((p) => ({ ...p, saving: false }));
    }
  }

  const blocked = !canScene
    ? "当前账号无雷达场景设置权限"
    : d.isDisabled
      ? "设备已停用"
      : !online
        ? "设备离线，无法下发"
        : deviceRead.state === "reading"
          ? "正在读设备上的场景"
          : undefined;

  if (loading)
    return (
      <div className="detail-body">
        <Spin />
      </div>
    );

  return (
    <div className="detail-body">
      {/* 卡片 1：免模板常用快捷告警 */}
      <div className="ops-card" data-spot="alarm">
        <h2>
          快捷告警（免模板合成）
          {supportsArea && workingType !== undefined && (
            <Tag color={workingType === 15 ? "blue" : "default"} bordered={false} style={{ marginLeft: 4 }}>
              模式：{WORKING_TYPE[workingType] ?? workingType}
            </Tag>
          )}
          {supportsArea && (
            <Tag color={hasBedZone ? "green" : "default"} bordered={false}>
              {hasBedZone ? "已有监护床" : "无监护床"}
            </Tag>
          )}
          <HelpTip
            title="无模板告警合成说明"
            content={
              <>
                所有告警均根据设备型号（{d.deviceType} 型）自动合成合规规则，不再依赖平台模板。
                {delayOk
                  ? "支持离床延迟、停留滞留自动生成设备独立计时（timeout）；"
                  : `13 型固件不支持延迟离床，停留类告警自动转为连续记录窗口（上限 ${maxMin} 分钟）；`}
                如需设定生效时段、多条件组合或创建多条差异化规则，请直接点击下方「+ 自定义告警」自由编排。
              </>
            }
          />
          <Space size={6} style={{ marginLeft: "auto" }}>
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              disabled={!!blocked || !!busy}
              onClick={() => setBuilder({ open: true })}
            >
              自定义告警
            </Button>
            <Button size="small" type="text" icon={<ReloadOutlined />} disabled={!!busy} onClick={() => load()} title="重新读取" />
          </Space>
        </h2>
        {error && <Alert type="error" showIcon style={{ marginBottom: 10 }} message={`读取失败：${error}`} />}
        {blocked && deviceRead.state !== "reading" && <Alert type="warning" showIcon style={{ marginBottom: 10 }} message={`${blocked}，开关暂不可用`} />}
        {deviceRead.state === "reading" && (
          <p className="muted small" style={{ marginBottom: 10 }}>
            <Spin size="small" /> 正在读设备上的场景，读回后再开关…
          </p>
        )}
        {deviceRead.state === "fail" && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 10 }}
            message={`没读到设备上的场景（${deviceRead.text}），下面按平台记录显示；设备上另有的场景，开关时会被覆盖掉`}
          />
        )}
        {deviceRead.state === "ok" && !!deviceRead.extra && (
          <p className="muted small" style={{ marginBottom: 10 }}>
            设备上有 {deviceRead.extra} 个场景平台没有记录（例如删掉设备后重新添加），已按设备读回的显示，修改时会一起保存到平台。
          </p>
        )}

        <ul className="alarm-list">
          {rows.map((r) => {
            const on = !!r.current;
            const a = areaFor(r);
            const curArea = areaOf(r.current);
            const curTime = timeRangeOf(r.current);
            const incompat = !!a.why;
            const rowDisabled = !on && incompat;
            const why = blocked ?? (on ? undefined : a.why);
            const isBusy = busy === r.recipe.name;
            const alertType = alertTypeFor(r);
            const ttsAlert = tts ? alertType : undefined;
            const rowClass = [hasMinutes(r) ? "wide" : "", rowDisabled ? "muted" : ""].filter(Boolean).join(" ") || undefined;
            return (
              <li key={r.recipe.id} className={rowClass}>
                <div className="alarm-name">
                  <b>{r.recipe.name}</b>
                  {r.current && r.current.sceneName !== r.recipe.name && <Tag bordered={false}>{r.current.sceneName}</Tag>}
                  {curTime && (
                    <Tag color="geekblue" bordered={false}>
                      时段 {curTime}
                    </Tag>
                  )}
                  {incompat && (
                    <Tooltip title={a.why}>
                      <Tag color={on ? "warning" : "default"} bordered={false}>
                        {on ? `当前不生效 · ${a.shortTag ?? "模式/区域不符"}` : (a.shortTag ?? "暂不可用")}
                      </Tag>
                    </Tooltip>
                  )}
                  <small>
                    {incompat
                      ? a.why
                      : r.recipe.leaveDelay && !delayOk
                        ? "离开监护床即告警（13 型固件不支持延迟离床）"
                        : r.recipe.desc}
                  </small>
                </div>
                <div className="alarm-area">
                  {showLeaveDelay(r) && (
                    <Tooltip title={rowDisabled ? a.why : "不填 = 一离开就告警；填了 = 离开后这么久还没回到监护床才告警，中途回来就不告警"}>
                      <InputNumber
                        size="small"
                        style={{ width: 170 }}
                        min={1}
                        max={maxMin}
                        precision={0}
                        prefix="离开"
                        suffix="分钟后"
                        placeholder="立即"
                        disabled={!!blocked || !!busy || rowDisabled}
                        value={r.recipe.id in dur ? dur[r.recipe.id] : ((r.current && durationOf(r.current)) ?? null)}
                        onChange={(v) => setDur((m) => ({ ...m, [r.recipe.id]: v }))}
                        onBlur={() => commitDuration(r, a.area)}
                        onPressEnter={() => commitDuration(r, a.area)}
                      />
                    </Tooltip>
                  )}
                  {r.recipe.stayDuration && (
                    <Tooltip title={rowDisabled ? a.why : minutesHint}>
                      <InputNumber
                        size="small"
                        style={{ width: 150 }}
                        min={1}
                        max={maxMin}
                        precision={0}
                        prefix="超过"
                        suffix="分钟"
                        placeholder={String(defaultMinutes(r))}
                        disabled={!!blocked || !!busy || rowDisabled}
                        value={
                          dur[r.recipe.id] !== undefined
                            ? dur[r.recipe.id]
                            : on
                              ? ((r.current && durationOf(r.current)) ?? null)
                              : defaultMinutes(r)
                        }
                        onChange={(v) => setDur((m) => ({ ...m, [r.recipe.id]: v }))}
                        onBlur={() => commitDuration(r, a.area)}
                        onPressEnter={() => commitDuration(r, a.area)}
                      />
                    </Tooltip>
                  )}
                  {r.recipe.stayDuration && minutesHint && <span className="small muted">最多 {maxMin} 分钟</span>}
                  {a.pickable && a.need && areaOptions.length > 0 ? (
                    <Select
                      size="small"
                      style={{ width: 180 }}
                      placeholder="选区域"
                      disabled={!!blocked || !!busy || rowDisabled}
                      value={pick[r.recipe.id] ?? curArea ?? a.area}
                      options={areaOptions}
                      onChange={(v) => {
                        setPick((p) => ({ ...p, [r.recipe.id]: v }));
                        if (on && v !== curArea) applyQuick(r, true, v);
                      }}
                    />
                  ) : on && curArea !== undefined ? (
                    <span className="small muted">{areaLabel(curArea)}</span>
                  ) : a.need && a.area !== undefined ? (
                    <span className="small muted">{areaLabel(a.area)}</span>
                  ) : null}
                </div>
                <div className="alarm-call">
                  {callable && (
                    <Tooltip title={rowDisabled ? a.why : callFor(r) ? undefined : callBlock(r)}>
                      <Checkbox
                        checked={callFor(r)}
                        disabled={!!blocked || !!busy || rowDisabled || (!callFor(r) && !!callBlock(r))}
                        onChange={(e) => {
                          const v = e.target.checked;
                          if (on) applyQuick(r, true, a.area, undefined, v);
                          else setPendingCall((p) => ({ ...p, [r.recipe.id]: v }));
                        }}
                      >
                        <span className="small">拨紧急号码</span>
                      </Checkbox>
                    </Tooltip>
                  )}
                  {tts && ttsAlert && (
                    <Tooltip
                      title={
                        !canAlertType
                          ? "需机构管理员或告警事件类型更新权限"
                          : ttsOn(ttsAlert)
                            ? `留言：${ttsCfg.get(ttsAlert)?.ttsVoiceMessageContent ?? ""}`
                            : !ttsPhone.value
                              ? "先在下面填语音留言电话"
                              : !ttsCfg.has(ttsAlert)
                                ? "没读到这个告警类型的配置"
                                : undefined
                      }
                    >
                      <Checkbox
                        checked={ttsOn(ttsAlert)}
                        disabled={!canAlertType || !!busy || !ttsCfg.has(ttsAlert) || (!ttsOn(ttsAlert) && !ttsPhone.value)}
                        onChange={(e) => toggleTts(r, ttsAlert, e.target.checked)}
                      >
                        <span className="small">语音留言</span>
                      </Checkbox>
                    </Tooltip>
                  )}
                  {alertType && (
                    <Tooltip
                      title={
                        !canAlertType
                          ? "需机构管理员或告警事件类型更新权限"
                          : watchAll
                            ? "系统设置里选了全部告警都推送到护工手表"
                            : !ttsCfg.has(alertType)
                              ? "没读到这个告警类型的配置"
                              : "按告警类型对整个机构生效，系统设置里也能勾"
                      }
                    >
                      <Checkbox
                        checked={watchAll || watchPushOn(ttsCfg.get(alertType))}
                        disabled={!canAlertType || watchAll || !!busy || !ttsCfg.has(alertType)}
                        onChange={(e) => toggleWatch(r.recipe.name, alertType, e.target.checked)}
                      >
                        <span className="small">推到手表</span>
                      </Checkbox>
                    </Tooltip>
                  )}
                  {tts && ttsAlert && ttsOn(ttsAlert) && (
                    <PermButton
                      perm={{ orgAdmin: true, anyOf: RES.alertTypeUpdate }}
                      type="link"
                      size="small"
                      disabled={!!busy}
                      style={{ padding: 0, height: "auto" }}
                      onClick={() =>
                        setTtsDraft({
                          label: r.recipe.name,
                          alertTypeId: ttsAlert,
                          content: ttsCfg.get(ttsAlert)?.ttsVoiceMessageContent ?? "",
                        })
                      }
                    >
                      改留言
                    </PermButton>
                  )}
                  <Tooltip title={rowDisabled ? a.why : "打开自定义规则编排器微调时段、条件或动作"}>
                    <Button
                      size="small"
                      type="text"
                      icon={<SlidersOutlined />}
                      disabled={!!blocked || !!busy || rowDisabled}
                      onClick={() =>
                        setBuilder({
                          open: true,
                          initialScene: r.current,
                          initialRecipeId: r.current ? undefined : r.recipe.id,
                          replaceName: r.current?.sceneName,
                        })
                      }
                    />
                  </Tooltip>
                </div>
                <Tooltip title={why}>
                  <Switch
                    checked={on}
                    loading={isBusy}
                    disabled={!!why || (!!busy && !isBusy)}
                    onChange={(v) => applyQuick(r, v, a.area)}
                  />
                </Tooltip>
              </li>
            );
          })}
        </ul>

        {extraSupportedCount > 0 && (
          <div style={{ marginTop: 8 }}>
            <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setShowMoreQuick((v) => !v)}>
              {showMoreQuick ? "收起扩展快捷告警" : `展开更多快捷告警（马桶/淋浴/夜间出没/体征异常等 +${extraSupportedCount} 项）`}
            </Button>
          </div>
        )}

        {result && (
          <p className={`small ${result.ok ? "muted" : "err-text"}`} style={{ marginTop: 10 }}>
            {result.label}：{result.ok ? `设备已应答（${result.text}）` : `下发失败：${result.text}`}
          </p>
        )}

        {callable && (
          <p className="muted small" style={{ marginTop: 10 }}>
            {emergency.number ? (
              <>
                紧急号码 <span className="mono">{toShownNumber(emergency.number)}</span>（{emergencyText}）。勾了"拨紧急号码"的告警触发时，雷达拨这个号码
                {emergency.type !== 0 && emergency.number === "123456" ? (
                  <span className="err-text">；但 123456 是出厂默认号码，云对讲下拨不通任何人，先到通话页设好</span>
                ) : emergency.type === 0 && isPhone ? (
                  <span className="err-text">；但现在是局域网模式，没有 SIP 服务器，打不了手机，要改成云对讲</span>
                ) : emergency.type === 0 ? (
                  "，局域网模式下实际是直接拨主机的 IP"
                ) : (
                  ""
                )}
                。
              </>
            ) : (
              <>紧急号码是空的，告警时没法拨号。</>
            )}
            <Button type="link" size="small" onClick={onGoCall} style={{ padding: "0 4px", height: "auto" }}>
              {emergency.number ? "改通话设置" : "去设置"}
            </Button>
          </p>
        )}

        {tts && (
          <div className="muted small" style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span>语音留言电话</span>
            {ttsPhone.editing !== undefined ? (
              <>
                <Input
                  size="small"
                  style={{ width: 150 }}
                  autoFocus
                  placeholder="11 位手机号"
                  value={ttsPhone.editing}
                  disabled={ttsPhone.saving}
                  onChange={(e) => setTtsPhone((p) => ({ ...p, editing: e.target.value }))}
                  onPressEnter={saveTtsPhone}
                />
                <Button type="link" size="small" loading={ttsPhone.saving} onClick={saveTtsPhone} style={{ padding: "0 4px", height: "auto" }}>
                  保存
                </Button>
                <Button type="link" size="small" disabled={ttsPhone.saving} onClick={() => setTtsPhone((p) => ({ value: p.value }))} style={{ padding: 0, height: "auto" }}>
                  取消
                </Button>
              </>
            ) : (
              <>
                {ttsPhone.value ? <span className="mono">{ttsPhone.value}</span> : "还没填"}
                <PermButton
                  perm={RES.radarConfig}
                  type="link"
                  size="small"
                  onClick={() => setTtsPhone((p) => ({ ...p, editing: p.value }))}
                  style={{ padding: "0 4px", height: "auto" }}
                >
                  {ttsPhone.value ? "修改" : "去填写"}
                </PermButton>
              </>
            )}
            <ScopeBadge scope="org" />
            <HelpTip
              title="语音留言机制"
              content="该型号设备不支持直拨紧急号码，勾选「语音留言」的告警触发时，平台经 SIP 服务商向该手机号致电并播报留言。语音留言开关与文案按告警类型对全机构生效，勾选或取消会影响机构内所有填了留言电话的设备。"
            />
          </div>
        )}
      </div>

      {/* 卡片 2：设备全部生效场景 & 自由编排管理 */}
      <div className="ops-card" style={{ marginTop: 12 }}>
        <h2>
          设备全部生效告警（{active.length} 条）
          <Space size={6} style={{ marginLeft: "auto" }}>
            {customPresets.length > 0 && (
              <Dropdown
                disabled={!!blocked || !!busy}
                menu={{
                  items: customPresets.map((p) => ({
                    key: p.id,
                    label: (
                      <div className="sb-preset-menu-item">
                        <span onClick={() => applySavedPreset(p)}>
                          <b>{p.name}</b>
                          {p.desc && <small className="muted" style={{ display: "block" }}>{p.desc.slice(0, 48)}</small>}
                        </span>
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCustomPresets(deleteCustomAlarm(p.id));
                          }}
                        />
                      </div>
                    ),
                  })),
                }}
              >
                <Button size="small">从本机方案添加 ({customPresets.length})</Button>
              </Dropdown>
            )}
            <Button
              size="small"
              type="primary"
              ghost
              icon={<PlusOutlined />}
              disabled={!!blocked || !!busy}
              onClick={() => setBuilder({ open: true })}
            >
              新建自定义告警
            </Button>
          </Space>
        </h2>

        {!active.length ? (
          <p className="muted small">当前设备上还没有启用任何告警场景。可在上方开启快捷告警，或点击「新建自定义告警」自由组合条件与动作。</p>
        ) : (
          <ul className="alarm-scene-list">
            {active.map((s) => {
              const mode = MODE_TAG[s.conditionType ?? "conditions"] ?? MODE_TAG.conditions!;
              const ctxErr = validateSceneContext(s, d.deviceType, {
                workingType,
                zones: supportsArea ? ranges : undefined,
              }).find((x) => x.level === "error");
              const ruleErr = ctxErr ? undefined : validateScene(s, d.deviceType).find((x) => x.level === "error");
              const sceneErr = ctxErr ?? ruleErr;
              return (
                <li key={s.id || s.sceneName}>
                  <div className="alarm-scene-main">
                    <div className="alarm-scene-title">
                      <b>{s.sceneName}</b>
                      <Tag color={mode.color} bordered={false}>{mode.label}</Tag>
                      {sceneErr && (
                        <Tooltip title={sceneErr.text}>
                          <Tag color={ctxErr ? "warning" : "error"} bordered={false}>
                            {ctxErr ? "当前模式/区域不匹配" : "规则配置异常"}
                          </Tag>
                        </Tooltip>
                      )}
                    </div>
                    <small className="muted">
                      {describeScene(s, { deviceType: d.deviceType, zones: ranges, alertTypeNames })}
                      {sceneErr ? ` · 注意：${sceneErr.text}` : ""}
                    </small>
                  </div>
                  <Space size={2}>
                    <Tooltip title="编辑规则">
                      <Button
                        size="small"
                        type="text"
                        icon={<EditOutlined />}
                        disabled={!!blocked || !!busy}
                        onClick={() => setBuilder({ open: true, initialScene: s, replaceName: s.sceneName })}
                      />
                    </Tooltip>
                    <Tooltip title="复制出一条新告警（例如按白天/夜间分别设置）">
                      <Button
                        size="small"
                        type="text"
                        icon={<CopyOutlined />}
                        disabled={!!blocked || !!busy}
                        onClick={() =>
                          setBuilder({
                            open: true,
                            initialScene: { ...s, id: undefined, sceneName: `${s.sceneName}-2` },
                            title: `基于「${s.sceneName}」复制自定义告警`,
                          })
                        }
                      />
                    </Tooltip>
                    <Tooltip title="删除此场景">
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={!!blocked || !!busy}
                        onClick={() => deleteSingleScene(s)}
                      />
                    </Tooltip>
                  </Space>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 自定义规则编排弹窗 */}
      <SceneBuilderModal
        open={builder.open}
        title={builder.title}
        deviceType={d.deviceType}
        deviceId={d.id}
        workingType={workingType}
        zones={supportsArea ? ranges : undefined}
        alertTypes={alertTypes}
        initialScene={builder.initialScene}
        initialRecipeId={builder.initialRecipeId}
        existingNames={active.map((s) => s.sceneName)}
        confirmLoading={!!busy}
        onCancel={() => setBuilder({ open: false })}
        onSubmit={applyCustomScene}
      />

      {/* 语音留言文案弹窗 */}
      <Modal
        open={!!ttsDraft}
        title={`${ttsDraft?.label ?? ""}的语音留言内容`}
        okText="保存并开启"
        okButtonProps={{ disabled: !ttsDraft?.content.trim(), loading: !!ttsDraft && busy === ttsDraft.label }}
        onCancel={() => setTtsDraft(undefined)}
        onOk={async () => {
          if (ttsDraft && (await saveTts(ttsDraft.label, ttsDraft.alertTypeId, true, ttsDraft.content.trim()))) setTtsDraft(undefined);
        }}
        destroyOnHidden
      >
        <Input.TextArea
          rows={3}
          maxLength={TTS_MAX_LENGTH}
          showCount
          value={ttsDraft?.content}
          onChange={(e) => setTtsDraft((t) => t && { ...t, content: e.target.value })}
        />
        <p className="muted small" style={{ marginTop: 14 }}>
          点下面的变量插到末尾，打电话时换成实际内容：
        </p>
        <div>
          {TTS_VARIABLES.map((v) => (
            <Tag key={v.token} style={{ cursor: "pointer" }} onClick={() => setTtsDraft((t) => t && { ...t, content: t.content + v.token })}>
              {v.label}
            </Tag>
          ))}
        </div>
        <p className="muted small" style={{ marginTop: 10 }}>
          保存到这个告警类型的机构配置，机构里所有设备的{ttsDraft?.label}都用这段留言。
        </p>
      </Modal>
    </div>
  );
}

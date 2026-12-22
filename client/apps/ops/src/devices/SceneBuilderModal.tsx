import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Divider,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Tabs,
  Tag,
  Tooltip,
} from "antd";
import { DeleteOutlined, PlusOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { isOurAlertType, type AlertType } from "../api/alertType";
import { getSceneVoices, RANGE_TYPE, SPACE_TYPE, type LayoutRange, type Scene, type SceneAction, type SceneCondition } from "../api/scene";
import {
  ACTION_META,
  AGGREGATION_OPTIONS,
  ALERT_TYPE_IDS,
  DEFAULT_ALERT_TYPE_NAMES,
  EXPR_FUNCTIONS,
  OPERATOR_OPTIONS,
  RELATION_OPTIONS,
  exprVarOf,
  findPropertyMeta,
  getDeviceSceneProfile,
  type SceneActionName,
  type ScenePropertyMeta,
} from "../scenes/catalog";
import {
  ALARM_RECIPES,
  MAX_SCENE_ACTIONS,
  checkRecipeCompatibility,
  describeScene,
  loadCustomAlarms,
  matchAreaForRecipe,
  maxDurationMinutes,
  recipesForDeviceType,
  saveCustomAlarm,
  supportsLeaveDelay,
  synthesizeRecipe,
  validateScene,
  type AlarmRecipe,
  type AreaRole,
  type CustomAlarmPreset,
  type RecipeCategory,
} from "../scenes/synthesizer";
import { WORKING_TYPE } from "../api/device";

const TIME_SHORTCUTS = [
  { label: "夜间 22:00-06:00", value: "22:00-06:00" },
  { label: "深夜 00:00-05:30", value: "00:00-05:30" },
  { label: "晚间 20:00-08:00", value: "20:00-08:00" },
  { label: "午休 12:30-14:30", value: "12:30-14:30" },
];

const CATEGORIES: RecipeCategory[] = ["跌倒与坐地", "床位监护", "滞留与久坐", "进出与时段", "体征异常", "求助与外设"];

const rangeText = (r: LayoutRange) =>
  `区域 ${r.index} · ${r.text || (r.spaceType !== undefined && SPACE_TYPE[r.spaceType]) || RANGE_TYPE[r.type] || `类型 ${r.type}`}`;

function defaultConditionFor(prop: ScenePropertyMeta, zones?: LayoutRange[]): SceneCondition {
  if (prop.valueKind === "timeSplit") {
    return { property: prop.key, operator: "==", target: ["22:00-06:00"] as unknown as string };
  }
  const firstVal =
    prop.valueKind === "area"
      ? String(zones?.find((z) => z.type !== 3)?.index ?? 0)
      : prop.enumOptions?.[0]?.value ?? String(prop.min ?? 1);
  if (!prop.supportsAggregation || prop.defaultAggregation === "none") {
    return { property: prop.key, operator: "==", target: firstVal };
  }
  if (prop.defaultAggregation === "COUNT") {
    return {
      property: prop.key,
      aggregation: "COUNT",
      range: prop.defaultRange ?? "5",
      operator: ">=",
      target: "1",
      countOperator: "==",
      countTarget: firstVal,
    };
  }
  return {
    property: prop.key,
    aggregation: prop.defaultAggregation,
    ...(prop.defaultRange ? { range: prop.defaultRange } : {}),
    operator: "==",
    target: firstVal,
    ...(prop.valueKind === "slave" ? { slaveId: "" } : {}),
  };
}

function defaultEmptyScene(deviceType?: number, zones?: LayoutRange[]): Scene {
  const profile = getDeviceSceneProfile(deviceType);
  const firstProp = profile.properties[0];
  return {
    sceneName: "",
    isDisabled: false,
    conditionType: "conditions",
    relation: "&",
    maskTime: 1,
    conditions: firstProp ? [defaultConditionFor(firstProp, zones)] : [],
    actions: [{ type: "trigger", name: "Event_auto_trig", alertTypeId: ALERT_TYPE_IDS.fall }],
  };
}

function cloneScene(s: Scene): Scene {
  return JSON.parse(JSON.stringify(s)) as Scene;
}

export interface SceneBuilderModalProps {
  open: boolean;
  title?: string;
  deviceType?: number;
  deviceId?: string;
  /** 当前设备工作模式（3 人员跟踪，7 跌倒监测，11 呼吸睡眠，15 床位监护）；批量编排时不传 */
  workingType?: number;
  /** 当前设备区域划分；传 undefined 表示无单设备上下文（批量编排），传数组表示已知布局 */
  zones?: LayoutRange[];
  alertTypes: AlertType[];
  /** 编辑或复制已有场景时传入 */
  initialScene?: Scene;
  /** 仅从配方打开时预选某个配方 */
  initialRecipeId?: string;
  /** 已有场景名称列表（用于重名覆盖提示） */
  existingNames?: string[];
  /** 是否允许勾选“保存到本机自定义告警库” */
  allowSavePreset?: boolean;
  confirmLoading?: boolean;
  okText?: string;
  onCancel: () => void;
  onSubmit: (
    scene: Scene,
    meta: { areaRole?: AreaRole; saveAsPreset?: boolean; presetDesc?: string },
  ) => void | Promise<void>;
}

export default function SceneBuilderModal({
  open,
  title,
  deviceType,
  deviceId,
  workingType,
  zones,
  alertTypes,
  initialScene,
  initialRecipeId,
  existingNames = [],
  allowSavePreset = true,
  confirmLoading = false,
  okText = "保存并下发",
  onCancel,
  onSubmit,
}: SceneBuilderModalProps) {
  const zoneList = zones ?? [];
  const profile = useMemo(() => getDeviceSceneProfile(deviceType), [deviceType]);
  const recipes = useMemo(() => recipesForDeviceType(deviceType), [deviceType]);
  const [savedPresets, setSavedPresets] = useState<CustomAlarmPreset[]>([]);

  // tab: "recipe" 快捷配方调配 | "custom" 高级自由编排
  const [tab, setTab] = useState<"recipe" | "custom">("recipe");
  const [voices, setVoices] = useState<{ label: string; value: string; fileName?: string }[]>([]);

  // --- 快捷配方状态 ---
  const [recipeCat, setRecipeCat] = useState<RecipeCategory>("跌倒与坐地");
  const [recipeId, setRecipeId] = useState<string>("fall");
  const [rName, setRName] = useState("");
  const [rArea, setRArea] = useState<number | undefined>();
  const [rMinutes, setRMinutes] = useState<number | null>(null);
  const [rThreshold, setRThreshold] = useState<number | null>(null);
  const [rTimeRange, setRTimeRange] = useState("");
  const [rMaskTime, setRMaskTime] = useState<number>(1);
  const [rAlertTypeId, setRAlertTypeId] = useState<string>(ALERT_TYPE_IDS.fall);
  const [rCallMaster, setRCallMaster] = useState(false);
  const [rCallNumber, setRCallNumber] = useState<string>("");
  const [rVoiceId, setRVoiceId] = useState<string | undefined>();
  const [rAudioVol, setRAudioVol] = useState<number>(70);
  const [rSlaveId, setRSlaveId] = useState("");

  // --- 高级自由编排状态 ---
  const [draft, setDraft] = useState<Scene>(() => defaultEmptyScene(deviceType, zoneList));
  const [savePreset, setSavePreset] = useState(false);
  const [presetDesc, setPresetDesc] = useState("");
  const [exprTarget, setExprTarget] = useState<"normal" | "inter" | "exit">("inter");

  // 拉取设备音频选项（支持本地音频的型号）
  useEffect(() => {
    if (!open || !deviceId || !profile.actions.includes("Service_play_audiofile")) {
      setVoices([]);
      return;
    }
    let alive = true;
    getSceneVoices(deviceId)
      .then((list) => alive && setVoices(list))
      .catch(() => alive && setVoices([]));
    return () => {
      alive = false;
    };
  }, [open, deviceId, profile.actions]);

  // 每次打开弹窗时初始化状态
  useEffect(() => {
    if (!open) return;
    setSavedPresets(loadCustomAlarms());
    setSavePreset(false);
    setPresetDesc("");

    if (initialScene) {
      setTab("custom");
      const copy = cloneScene(initialScene);
      delete copy.duration;
      copy.isDisabled = false;
      copy.conditionType = copy.conditionType ?? "conditions";
      if (copy.conditionType === "conditions" && !copy.relation) copy.relation = "&";
      setDraft(copy);
      return;
    }

    const first =
      (initialRecipeId && recipes.find((r) => r.id === initialRecipeId)) ||
      recipes.find((r) => checkRecipeCompatibility(r, { deviceType, workingType, zones, areaMode: "pickable" }).ok) ||
      recipes[0] ||
      ALARM_RECIPES[0]!;
    setTab("recipe");
    setRecipeCat(first.category);
    applyRecipeDefaults(first);
    setDraft(defaultEmptyScene(deviceType, zoneList));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialScene, initialRecipeId, deviceType]);

  function applyRecipeDefaults(r: AlarmRecipe) {
    setRecipeId(r.id);
    setRName(r.name);
    const matched = matchAreaForRecipe(r, zoneList);
    setRArea(matched?.index ?? zoneList.find((z) => z.type !== 3)?.index);
    const cap = maxDurationMinutes(deviceType);
    if (r.stayDuration) {
      setRMinutes(Math.min(r.stayDuration.defaultMin, cap));
    } else if (r.leaveDelay) {
      setRMinutes(supportsLeaveDelay(deviceType) ? r.leaveDelay.defaultMin : 0);
    } else {
      setRMinutes(null);
    }
    setRThreshold(r.threshold?.defaultVal ?? null);
    setRTimeRange(r.defaultTimeRange ?? "");
    setRMaskTime(r.defaultMaskTime ?? 1);
    setRAlertTypeId(r.defaultAlertTypeId);
    setRCallMaster(false);
    setRCallNumber("");
    setRVoiceId(undefined);
    setRAudioVol(70);
    setRSlaveId("");
  }

  const activeRecipe = useMemo(() => recipes.find((r) => r.id === recipeId) ?? recipes[0], [recipes, recipeId]);

  const alertTypeOptions = useMemo(() => {
    const ours = alertTypes.filter(isOurAlertType);
    const others = alertTypes.filter((a) => !isOurAlertType(a));
    const toOpt = (a: AlertType) => ({ value: a.id, label: a.alertTypeName });
    if (!alertTypes.length) {
      return [
        {
          label: "内置核心告警类型",
          options: Object.values(ALERT_TYPE_IDS).map((id) => ({
            value: id as string,
            label: DEFAULT_ALERT_TYPE_NAMES[id] ?? id,
          })),
        },
      ];
    }
    return [
      ...(ours.length ? [{ label: "常用核心告警", options: ours.map(toOpt) }] : []),
      ...(others.length ? [{ label: "其他平台告警类型", options: others.map(toOpt) }] : []),
    ];
  }, [alertTypes]);

  const alertTypeNames = useMemo(
    () => Object.fromEntries(alertTypes.map((a) => [a.id, a.alertTypeName])),
    [alertTypes],
  );

  const areaOptions = useMemo(
    () => zoneList.filter((z) => z.type !== 3).map((z) => ({ value: z.index, label: rangeText(z) })),
    [zoneList],
  );

  // 按分组整理当前型号的属性下拉
  const propSelectOptions = useMemo(() => {
    const groups = new Map<string, ScenePropertyMeta[]>();
    for (const p of profile.properties) {
      const list = groups.get(p.group) ?? [];
      list.push(p);
      groups.set(p.group, list);
    }
    return [...groups].map(([label, items]) => ({
      label,
      options: items.map((p) => ({ value: p.key, label: `${p.label} (${p.key})` })),
    }));
  }, [profile.properties]);

  // 实时从快捷配方合成 Scene 预览
  const recipeBuild = useMemo<{ scene?: Scene; error?: string }>(() => {
    if (!activeRecipe) return { error: "当前型号暂无可用配方" };
    try {
      const voice = rVoiceId ? voices.find((v) => v.value === rVoiceId) : undefined;
      const needsArea =
        !!activeRecipe.area && deviceType !== 12 && deviceType !== 16 && deviceType !== 2;
      const scene = synthesizeRecipe(activeRecipe.id, deviceType, {
        sceneName: rName.trim() || activeRecipe.name,
        areaIndex: needsArea ? rArea : undefined,
        minutes: rMinutes ?? undefined,
        threshold: rThreshold ?? undefined,
        timeRange: rTimeRange.trim() || undefined,
        maskTime: rMaskTime,
        alertTypeId: rAlertTypeId,
        callMaster: rCallMaster,
        callNumber: rCallNumber.trim() || undefined,
        audio: voice
          ? { voiceId: voice.value, audioFileName: voice.fileName || `${voice.value}.wav`, audioVol: rAudioVol }
          : undefined,
        slaveId: rSlaveId.trim() || undefined,
      });
      return { scene };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [
    activeRecipe,
    deviceType,
    rName,
    rArea,
    rMinutes,
    rThreshold,
    rTimeRange,
    rMaskTime,
    rAlertTypeId,
    rCallMaster,
    rCallNumber,
    rVoiceId,
    rAudioVol,
    rSlaveId,
    voices,
  ]);

  const activeRecipeCompat = useMemo(
    () =>
      activeRecipe
        ? checkRecipeCompatibility(activeRecipe, {
            deviceType,
            workingType,
            zones,
            areaMode: "pickable",
          })
        : { ok: false, reason: "当前型号暂无可用配方" },
    [activeRecipe, deviceType, workingType, zones],
  );

  const activeScene = tab === "recipe" ? recipeBuild.scene : draft;
  const issues = useMemo(() => {
    if (tab === "recipe" && !activeRecipeCompat.ok && activeRecipeCompat.reason) {
      return [{ level: "error" as const, text: activeRecipeCompat.reason }];
    }
    if (tab === "recipe" && recipeBuild.error) {
      return [{ level: "error" as const, text: recipeBuild.error }];
    }
    const list = activeScene
      ? validateScene(activeScene, deviceType, workingType !== undefined || zones !== undefined ? { workingType, zones } : undefined)
      : [{ level: "error" as const, text: "规则未完成" }];
    // 提醒：timeout 模式不叠加 timeRange
    if (
      tab === "recipe" &&
      activeScene?.conditionType === "timeout" &&
      rTimeRange.trim()
    ) {
      list.push({
        level: "warn",
        text: "延迟超时模式（timeout）由设备独立计时，不会附带生效时间段；若需按时段触发，可将延迟设为 0 或改用高级编排",
      });
    }
    return list;
  }, [tab, activeRecipeCompat, recipeBuild.error, activeScene, deviceType, workingType, zones, rTimeRange]);

  const hasError = issues.some((i) => i.level === "error");
  const willOverwrite =
    !!activeScene?.sceneName &&
    existingNames.includes(activeScene.sceneName) &&
    activeScene.sceneName !== initialScene?.sceneName;

  // --- 高级编排编辑辅助 ---

  function updateCond(idx: number, patch: Partial<SceneCondition>) {
    setDraft((cur) => ({
      ...cur,
      conditions: (cur.conditions ?? []).map((c, i) => (i === idx ? { ...c, ...patch } : c)),
    }));
  }

  function changeCondProperty(idx: number, propKey: string) {
    const meta = findPropertyMeta(propKey, deviceType);
    const nextCond = meta ? defaultConditionFor(meta, zoneList) : { property: propKey, operator: "==", target: "" };
    setDraft((cur) => ({
      ...cur,
      conditions: (cur.conditions ?? []).map((c, i) => (i === idx ? nextCond : c)),
    }));
  }

  function addCondition() {
    const nextProp = profile.properties[0];
    setDraft((cur) => ({
      ...cur,
      conditions: [...(cur.conditions ?? []), nextProp ? defaultConditionFor(nextProp, zoneList) : { property: "", operator: "==", target: "" }],
    }));
  }

  function removeCondition(idx: number) {
    setDraft((cur) => ({
      ...cur,
      conditions: (cur.conditions ?? []).filter((_, i) => i !== idx),
    }));
  }

  function updateAction(idx: number, next: SceneAction) {
    setDraft((cur) => ({
      ...cur,
      actions: (cur.actions ?? []).map((a, i) => (i === idx ? next : a)),
    }));
  }

  function addAction() {
    const curActs = draft.actions ?? [];
    if (curActs.length >= MAX_SCENE_ACTIONS) return;
    const pickName: SceneActionName = !curActs.some((a) => a.name === "Event_auto_trig")
      ? "Event_auto_trig"
      : profile.actions.find((a) => a !== "Event_auto_trig" && !curActs.some((x) => x.name === a)) ?? "Event_auto_trig";
    const meta = ACTION_META[pickName];
    const next: SceneAction =
      pickName === "Event_auto_trig"
        ? { type: meta.type, name: pickName, alertTypeId: ALERT_TYPE_IDS.fall }
        : pickName === "Service_call_number"
          ? { type: meta.type, name: pickName, number: "1" }
          : pickName === "Service_play_audiofile"
            ? { type: meta.type, name: pickName, audioVol: 70, audioType: 1 }
            : { type: meta.type, name: pickName };
    setDraft((cur) => ({ ...cur, actions: [...(cur.actions ?? []), next] }));
  }

  function removeAction(idx: number) {
    setDraft((cur) => ({ ...cur, actions: (cur.actions ?? []).filter((_, i) => i !== idx) }));
  }

  function insertExprToken(token: string) {
    setDraft((cur) => {
      if (cur.conditionType === "expression") {
        return { ...cur, normalExpression: `${cur.normalExpression ?? ""}${token}` };
      }
      if (exprTarget === "exit") {
        return { ...cur, exitExpression: `${cur.exitExpression ?? ""}${token}` };
      }
      return { ...cur, interExpression: `${cur.interExpression ?? ""}${token}` };
    });
  }

  function loadSavedPreset(p: CustomAlarmPreset) {
    setTab("custom");
    setDraft(cloneScene(p.scene));
  }

  function transferRecipeToCustom() {
    if (!recipeBuild.scene) return;
    setDraft(cloneScene(recipeBuild.scene));
    setTab("custom");
  }

  async function handleOk() {
    if (!activeScene || hasError) return;
    const finalScene: Scene = { ...cloneScene(activeScene), isDisabled: false };
    // 明确剥离不允许的 duration 字段
    if (!profile.supportsDurationField) delete finalScene.duration;

    const areaRole = tab === "recipe" ? activeRecipe?.area : undefined;
    if (savePreset) {
      saveCustomAlarm({
        id: `custom-${Date.now().toString(36)}`,
        name: finalScene.sceneName,
        desc: presetDesc.trim() || describeScene(finalScene, { deviceType, zones, alertTypeNames }),
        baseDeviceType: deviceType ?? 6,
        areaRole,
        scene: finalScene,
        updatedAt: Date.now(),
      });
    }
    await onSubmit(finalScene, { areaRole, saveAsPreset: savePreset, presetDesc: presetDesc.trim() || undefined });
  }

  const canCallMaster = profile.actions.includes("Service_call_master");
  const canCallNumber = profile.actions.includes("Service_call_number");
  const canAudio = profile.actions.includes("Service_play_audiofile");
  const showThreshold =
    !!activeRecipe?.threshold &&
    (!activeRecipe.threshold.onlyFamilies || activeRecipe.threshold.onlyFamilies.includes(profile.family));
  const needsAreaInRecipe =
    !!activeRecipe?.area && deviceType !== 12 && deviceType !== 16 && deviceType !== 2;

  return (
    <Modal
      open={open}
      width={860}
      title={
        <Space>
          <span>{title || (initialScene ? `编辑告警规则：${initialScene.sceneName}` : "自定义调配告警规则")}</span>
          <Tag color="blue" bordered={false}>{profile.label}</Tag>
          {profile.supportsArea && workingType !== undefined && (
            <Tag bordered={false}>模式：{WORKING_TYPE[workingType] ?? workingType}</Tag>
          )}
        </Space>
      }
      okText={okText}
      cancelText="取消"
      okButtonProps={{ disabled: hasError || !activeScene, loading: confirmLoading }}
      onCancel={onCancel}
      onOk={handleOk}
      destroyOnHidden
    >
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as "recipe" | "custom")}
        items={[
          {
            key: "recipe",
            label: "快捷配方调配（免模板）",
            children: (
              <div className="sb-section">
                {/* 分类与配方选择 */}
                <div className="sb-cat-row">
                  <Segmented
                    size="small"
                    value={recipeCat}
                    onChange={(v) => {
                      const cat = v as RecipeCategory;
                      setRecipeCat(cat);
                      const hit = recipes.find((r) => r.category === cat);
                      if (hit) applyRecipeDefaults(hit);
                    }}
                    options={CATEGORIES.filter((c) => recipes.some((r) => r.category === c)).map((c) => ({
                      value: c,
                      label: c,
                    }))}
                  />
                  {savedPresets.length > 0 && (
                    <Select<string>
                      size="small"
                      style={{ width: 190 }}
                      placeholder="载入本机自定义方案…"
                      value={undefined}
                      options={savedPresets.map((p) => ({ value: p.id, label: p.name }))}
                      onChange={(id) => {
                        const hit = savedPresets.find((x) => x.id === id);
                        if (hit) loadSavedPreset(hit);
                      }}
                    />
                  )}
                </div>

                <div className="sb-recipe-grid">
                  {recipes
                    .filter((r) => r.category === recipeCat)
                    .map((r) => {
                      const compat = checkRecipeCompatibility(r, {
                        deviceType,
                        workingType,
                        zones,
                        areaMode: "pickable",
                      });
                      return (
                        <Tooltip key={r.id} title={!compat.ok ? compat.reason : undefined}>
                          <button
                            type="button"
                            className={`sb-recipe-card${r.id === activeRecipe?.id ? " active" : ""}${!compat.ok ? " disabled" : ""}`}
                            onClick={() => applyRecipeDefaults(r)}
                          >
                            <b>
                              {r.name}
                              {!compat.ok && (
                                <Tag bordered={false} style={{ marginLeft: 4, fontSize: 10.5, lineHeight: "16px", padding: "0 4px" }}>
                                  {compat.shortTag ?? "不兼容"}
                                </Tag>
                              )}
                            </b>
                            <small>{!compat.ok ? compat.reason : r.desc}</small>
                          </button>
                        </Tooltip>
                      );
                    })}
                </div>

                {activeRecipe && (
                  <div className="sb-form-grid">
                    <div className="sb-field">
                      <label>场景名称（可自定义区分多条）</label>
                      <Input
                        value={rName}
                        maxLength={40}
                        placeholder={activeRecipe.name}
                        onChange={(e) => setRName(e.target.value)}
                      />
                    </div>
                    <div className="sb-field">
                      <label>上报的告警事件类型</label>
                      <Select
                        showSearch
                        optionFilterProp="label"
                        value={rAlertTypeId}
                        options={alertTypeOptions}
                        onChange={setRAlertTypeId}
                      />
                    </div>

                    {needsAreaInRecipe && (
                      <div className="sb-field">
                        <label>目标区域</label>
                        {areaOptions.length > 0 ? (
                          <Select
                            value={rArea}
                            placeholder="请选择设备区域"
                            options={areaOptions}
                            onChange={setRArea}
                          />
                        ) : (
                          <InputNumber
                            min={0}
                            max={15}
                            precision={0}
                            style={{ width: "100%" }}
                            placeholder="填写区域编号（0起）"
                            value={rArea ?? null}
                            onChange={(v) => setRArea(v === null ? undefined : v)}
                          />
                        )}
                      </div>
                    )}

                    {activeRecipe.stayDuration && (
                      <div className="sb-field">
                        <label>
                          {activeRecipe.stayDuration.label}（分钟）
                          {deviceType === 13 && <span className="muted"> · 13型上限 {maxDurationMinutes(13)} 分</span>}
                        </label>
                        <InputNumber
                          style={{ width: "100%" }}
                          min={activeRecipe.stayDuration.min}
                          max={maxDurationMinutes(deviceType)}
                          precision={0}
                          suffix="分钟"
                          value={rMinutes}
                          onChange={setRMinutes}
                        />
                      </div>
                    )}

                    {activeRecipe.leaveDelay && (
                      <div className="sb-field">
                        <label>
                          {activeRecipe.leaveDelay.label}
                          {!supportsLeaveDelay(deviceType) && <span className="muted"> · 13型仅支持立即</span>}
                        </label>
                        <InputNumber
                          style={{ width: "100%" }}
                          min={0}
                          max={999}
                          precision={0}
                          suffix="分钟"
                          placeholder="0 = 立即告警"
                          disabled={!supportsLeaveDelay(deviceType)}
                          value={supportsLeaveDelay(deviceType) ? (rMinutes ?? 0) : 0}
                          onChange={setRMinutes}
                        />
                      </div>
                    )}

                    {showThreshold && activeRecipe.threshold && (
                      <div className="sb-field">
                        <label>{activeRecipe.threshold.label}</label>
                        {activeRecipe.threshold.options ? (
                          <Select
                            value={rThreshold ?? activeRecipe.threshold.defaultVal}
                            options={activeRecipe.threshold.options}
                            onChange={setRThreshold}
                          />
                        ) : (
                          <InputNumber
                            style={{ width: "100%" }}
                            min={activeRecipe.threshold.min}
                            max={activeRecipe.threshold.max}
                            suffix={activeRecipe.threshold.unit}
                            value={rThreshold ?? activeRecipe.threshold.defaultVal}
                            onChange={setRThreshold}
                          />
                        )}
                      </div>
                    )}

                    {activeRecipe.supportsTimeRange && (
                      <div className="sb-field">
                        <label>生效时段（可选，支持跨天如 22:00-06:00）</label>
                        <Space.Compact style={{ width: "100%" }}>
                          <Input
                            value={rTimeRange}
                            placeholder="留空 = 全天生效"
                            onChange={(e) => setRTimeRange(e.target.value)}
                          />
                          <Select<string>
                            style={{ width: 120 }}
                            placeholder="快捷时段"
                            value={undefined}
                            options={TIME_SHORTCUTS}
                            onChange={(v) => setRTimeRange(v)}
                          />
                        </Space.Compact>
                      </div>
                    )}

                    {activeRecipe.needsSlave && (profile.family === "ql_ultra" || profile.family === "rs_ultra") && (
                      <div className="sb-field">
                        <label>绑定蓝牙外设 SN (slaveId)</label>
                        <Input
                          value={rSlaveId}
                          placeholder="例如 FHKS_...（可选）"
                          onChange={(e) => setRSlaveId(e.target.value)}
                        />
                      </div>
                    )}

                    <div className="sb-field">
                      <label>冷却间隔（触发间隔）</label>
                      <InputNumber
                        style={{ width: "100%" }}
                        min={1}
                        max={1440}
                        precision={0}
                        suffix="分钟"
                        value={rMaskTime}
                        onChange={(v) => setRMaskTime(v ?? 1)}
                      />
                    </div>
                  </div>
                )}

                {/* 附加联动动作 */}
                <div className="sb-extra-actions">
                  <Space wrap size={16}>
                    {canCallMaster && (
                      <Tooltip
                        title={
                          rVoiceId
                            ? "播放本地语音和拨打紧急号码互斥，先清空语音"
                            : rCallNumber && !rCallMaster
                              ? `每条规则最多 ${MAX_SCENE_ACTIONS} 个执行动作，先清空备用号码`
                              : undefined
                        }
                      >
                        <Checkbox
                          checked={rCallMaster}
                          disabled={!!rVoiceId || (!!rCallNumber && !rCallMaster)}
                          onChange={(e) => setRCallMaster(e.target.checked)}
                        >
                          同时拨打紧急号码 / 管理主机
                        </Checkbox>
                      </Tooltip>
                    )}
                    {canCallNumber && (
                      <Space size={6}>
                        <span className="small muted">拨备用号：</span>
                        <Tooltip
                          title={
                            !rCallNumber && (rCallMaster || rVoiceId)
                              ? `每条规则最多 ${MAX_SCENE_ACTIONS} 个执行动作，先取消${rCallMaster ? "拨打紧急号码" : "本地语音"}`
                              : undefined
                          }
                        >
                          <Select
                            size="small"
                            allowClear
                            style={{ width: 130 }}
                            placeholder="不拨打"
                            disabled={(rCallMaster || !!rVoiceId) && !rCallNumber}
                            value={rCallNumber || undefined}
                            options={[
                              { value: "1", label: "备用号码 1" },
                              { value: "2", label: "备用号码 2" },
                              { value: "3", label: "备用号码 3" },
                            ]}
                            onChange={(v) => setRCallNumber(v ?? "")}
                          />
                        </Tooltip>
                      </Space>
                    )}
                    {canAudio && voices.length > 0 && (
                      <Space size={6}>
                        <span className="small muted">本地语音：</span>
                        <Tooltip
                          title={
                            !rVoiceId && (rCallMaster || rCallNumber)
                              ? rCallMaster
                                ? "播放本地语音和拨打紧急号码互斥，先取消拨打紧急号码"
                                : `每条规则最多 ${MAX_SCENE_ACTIONS} 个执行动作，先清空备用号码`
                              : undefined
                          }
                        >
                          <Select
                            size="small"
                            allowClear
                            showSearch
                            optionFilterProp="label"
                            style={{ width: 170 }}
                            placeholder="不播报"
                            disabled={(rCallMaster || !!rCallNumber) && !rVoiceId}
                            value={rVoiceId}
                            options={voices.map((v) => ({ value: v.value, label: v.label }))}
                            onChange={setRVoiceId}
                          />
                        </Tooltip>
                        {rVoiceId && (
                          <InputNumber
                            size="small"
                            style={{ width: 88 }}
                            min={10}
                            max={100}
                            suffix="%"
                            value={rAudioVol}
                            onChange={(v) => setRAudioVol(v ?? 70)}
                          />
                        )}
                      </Space>
                    )}
                  </Space>
                  <Button
                    size="small"
                    type="link"
                    icon={<ThunderboltOutlined />}
                    disabled={!recipeBuild.scene}
                    onClick={transferRecipeToCustom}
                  >
                    转入高级编排自由加减条件 →
                  </Button>
                </div>
              </div>
            ),
          },
          {
            key: "custom",
            label: "高级自定义编排（全自由）",
            children: (
              <div className="sb-section">
                {/* 顶栏基本信息 */}
                <div className="sb-form-grid">
                  <div className="sb-field">
                    <label>场景名称</label>
                    <Input
                      value={draft.sceneName}
                      maxLength={40}
                      placeholder="例如：夜间独居离床防走失"
                      onChange={(e) => setDraft((d) => ({ ...d, sceneName: e.target.value }))}
                    />
                  </div>
                  <div className="sb-field">
                    <label>触发模式</label>
                    <Segmented
                      block
                      value={draft.conditionType ?? "conditions"}
                      onChange={(v) => {
                        const mode = v as "conditions" | "expression" | "timeout";
                        setDraft((d) => {
                          if (mode === "conditions") {
                            const p0 = profile.properties[0];
                            return {
                              ...d,
                              conditionType: "conditions",
                              relation: d.relation ?? "&",
                              conditions: d.conditions?.length ? d.conditions : p0 ? [defaultConditionFor(p0, zones)] : [],
                            };
                          }
                          if (mode === "timeout") {
                            return {
                              ...d,
                              conditionType: "timeout",
                              timeout: d.timeout ?? 600,
                              interExpression: d.interExpression ?? "",
                              exitExpression: d.exitExpression ?? "",
                            };
                          }
                          return { ...d, conditionType: "expression", normalExpression: d.normalExpression ?? "" };
                        });
                      }}
                      options={[
                        { value: "conditions", label: "条件列表" },
                        { value: "timeout", label: "延迟超时", disabled: !profile.supportsTimeout },
                        { value: "expression", label: "表达式", disabled: !profile.supportsExpression },
                      ]}
                    />
                  </div>
                  <div className="sb-field">
                    <label>冷却间隔（分钟）</label>
                    <InputNumber
                      style={{ width: "100%" }}
                      min={1}
                      max={1440}
                      precision={0}
                      suffix="分钟"
                      value={Number(draft.maskTime ?? 1)}
                      onChange={(v) => setDraft((d) => ({ ...d, maskTime: v ?? 1 }))}
                    />
                  </div>
                  {draft.conditionType === "conditions" && (
                    <div className="sb-field">
                      <label>多条件匹配逻辑</label>
                      <Segmented
                        block
                        value={draft.relation ?? "&"}
                        onChange={(v) => setDraft((d) => ({ ...d, relation: String(v) }))}
                        options={RELATION_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                      />
                    </div>
                  )}
                </div>

                {!profile.supportsTimeout && (
                  <p className="muted small" style={{ margin: "4px 0 8px" }}>
                    提示：{profile.label}固件仅接受「条件列表」，持续停留可通过统计（COUNT）加长窗口实现（13 型最长 600 条 = 10 分钟）。
                  </p>
                )}

                {/* 条件配置区 */}
                {(draft.conditionType ?? "conditions") === "conditions" && (
                  <div className="sb-box">
                    <div className="sb-box-head">
                      <b>触发条件（{(draft.conditions ?? []).length} 条）</b>
                      <Space size={6}>
                        {profile.properties.some((p) => p.key === "sys_time_split") &&
                          !(draft.conditions ?? []).some((c) => c.property === "sys_time_split") && (
                            <Button
                              size="small"
                              onClick={() =>
                                setDraft((d) => ({
                                  ...d,
                                  conditions: [
                                    ...(d.conditions ?? []),
                                    { property: "sys_time_split", operator: "==", target: ["22:00-06:00"] as unknown as string },
                                  ],
                                }))
                              }
                            >
                              + 加生效时段
                            </Button>
                          )}
                        <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={addCondition}>
                          添加条件
                        </Button>
                      </Space>
                    </div>

                    {(draft.conditions ?? []).map((c, idx) => {
                      const meta = c.property ? findPropertyMeta(c.property, deviceType) : undefined;
                      const isTime = c.property === "sys_time_split";
                      const isCount = meta?.supportsAggregation && c.aggregation === "COUNT";
                      const renderValueControl = (
                        val: unknown,
                        onChange: (nextVal: string) => void,
                      ) => {
                        if (meta?.valueKind === "area") {
                          return areaOptions.length > 0 ? (
                            <Select
                              size="small"
                              style={{ width: 170 }}
                              value={val !== undefined ? String(val) : undefined}
                              options={areaOptions.map((o) => ({ value: String(o.value), label: o.label }))}
                              onChange={onChange}
                            />
                          ) : (
                            <Input
                              size="small"
                              style={{ width: 84 }}
                              placeholder="区域ID"
                              value={String(val ?? "")}
                              onChange={(e) => onChange(e.target.value)}
                            />
                          );
                        }
                        if (meta?.enumOptions?.length) {
                          return (
                            <Select
                              size="small"
                              style={{ minWidth: 165 }}
                              value={val !== undefined ? String(val) : undefined}
                              options={meta.enumOptions}
                              onChange={onChange}
                            />
                          );
                        }
                        return (
                          <Input
                            size="small"
                            style={{ width: 96 }}
                            placeholder={meta?.unit || "数值"}
                            value={String(val ?? "")}
                            onChange={(e) => onChange(e.target.value)}
                          />
                        );
                      };

                      return (
                        <div key={idx} className="sb-cond-row">
                          <span className="sb-idx">{idx + 1}</span>
                          <Tooltip title={meta?.description}>
                            <Select
                              size="small"
                              showSearch
                              optionFilterProp="label"
                              style={{ width: 205 }}
                              value={c.property}
                              options={propSelectOptions}
                              onChange={(v) => changeCondProperty(idx, v)}
                            />
                          </Tooltip>

                          {isTime ? (
                            <>
                              <Select
                                size="small"
                                style={{ width: 105 }}
                                value={c.operator ?? "=="}
                                options={[
                                  { value: "==", label: "时段内 (==)" },
                                  { value: ">", label: "晚于 (>)" },
                                  { value: "<", label: "早于 (<)" },
                                ]}
                                onChange={(op) =>
                                  updateCond(idx, {
                                    operator: op,
                                    target: (op === "==" ? ["22:00-06:00"] : "22:00") as unknown as string,
                                  })
                                }
                              />
                              <Input
                                size="small"
                                style={{ width: 135 }}
                                placeholder={c.operator === "==" ? "22:00-06:00" : "15:00"}
                                value={Array.isArray(c.target) ? c.target[0] ?? "" : String(c.target ?? "")}
                                onChange={(e) =>
                                  updateCond(idx, {
                                    target: (c.operator === "==" ? [e.target.value] : e.target.value) as unknown as string,
                                  })
                                }
                              />
                              {c.operator === "==" && (
                                <Select<string>
                                  size="small"
                                  style={{ width: 112 }}
                                  placeholder="常用时段"
                                  value={undefined}
                                  options={TIME_SHORTCUTS}
                                  onChange={(v) => updateCond(idx, { target: [v] as unknown as string })}
                                />
                              )}
                            </>
                          ) : meta?.supportsAggregation ? (
                            <>
                              <Select
                                size="small"
                                style={{ width: 120 }}
                                value={c.aggregation ?? "COUNT"}
                                options={AGGREGATION_OPTIONS.map((a) => ({ value: a.value, label: a.label }))}
                                onChange={(agg) => {
                                  if (agg === "COUNT") {
                                    updateCond(idx, {
                                      aggregation: "COUNT",
                                      range: c.range || "5",
                                      countOperator: c.countOperator || "==",
                                      countTarget: c.countTarget ?? (typeof c.target === "string" ? c.target : "1"),
                                      operator: ">=",
                                      target: "1",
                                    });
                                  } else {
                                    const nextTarget = c.countTarget ?? (typeof c.target === "string" ? c.target : "1");
                                    const { countOperator: _co, countTarget: _ct, ...rest } = c;
                                    setDraft((cur) => ({
                                      ...cur,
                                      conditions: (cur.conditions ?? []).map((x, i) =>
                                        i === idx
                                          ? {
                                              ...rest,
                                              aggregation: agg,
                                              range: agg === "REAL" ? undefined : rest.range || "5",
                                              operator: "==",
                                              target: nextTarget,
                                            }
                                          : x,
                                      ),
                                    }));
                                  }
                                }}
                              />
                              {c.aggregation !== "REAL" && (
                                <Tooltip title="统计最近多少条记录（13 型最多 600 条）；支持区间如 2~5">
                                  <Input
                                    size="small"
                                    style={{ width: 78 }}
                                    prefix="近"
                                    suffix="条"
                                    value={String(c.range ?? "5")}
                                    onChange={(e) => updateCond(idx, { range: e.target.value })}
                                  />
                                </Tooltip>
                              )}
                              {isCount ? (
                                <>
                                  <span className="small muted">值</span>
                                  <Select
                                    size="small"
                                    style={{ width: 68 }}
                                    value={c.countOperator ?? "=="}
                                    options={OPERATOR_OPTIONS.map((o) => ({ value: o.value, label: o.value }))}
                                    onChange={(v) => updateCond(idx, { countOperator: v })}
                                  />
                                  {renderValueControl(c.countTarget, (v) => updateCond(idx, { countTarget: v }))}
                                  <span className="small muted">出现</span>
                                  <Select
                                    size="small"
                                    style={{ width: 68 }}
                                    value={c.operator ?? ">="}
                                    options={OPERATOR_OPTIONS.map((o) => ({ value: o.value, label: o.value }))}
                                    onChange={(v) => updateCond(idx, { operator: v })}
                                  />
                                  <Input
                                    size="small"
                                    style={{ width: 64 }}
                                    suffix="次"
                                    value={String(c.target ?? "1")}
                                    onChange={(e) => updateCond(idx, { target: e.target.value })}
                                  />
                                </>
                              ) : (
                                <>
                                  <Select
                                    size="small"
                                    style={{ width: 72 }}
                                    value={c.operator ?? "=="}
                                    options={OPERATOR_OPTIONS.map((o) => ({ value: o.value, label: o.value }))}
                                    onChange={(v) => updateCond(idx, { operator: v })}
                                  />
                                  {renderValueControl(c.target, (v) => updateCond(idx, { target: v }))}
                                </>
                              )}
                              {meta.valueKind === "slave" && (
                                <Input
                                  size="small"
                                  style={{ width: 130 }}
                                  placeholder="外设SN (slaveId)"
                                  value={String(c.slaveId ?? "")}
                                  onChange={(e) => updateCond(idx, { slaveId: e.target.value })}
                                />
                              )}
                            </>
                          ) : (
                            <>
                              <Select
                                size="small"
                                style={{ width: 72 }}
                                value={c.operator ?? "=="}
                                options={OPERATOR_OPTIONS.map((o) => ({ value: o.value, label: o.value }))}
                                onChange={(v) => updateCond(idx, { operator: v })}
                              />
                              {renderValueControl(c.target, (v) => updateCond(idx, { target: v }))}
                            </>
                          )}

                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<DeleteOutlined />}
                            disabled={(draft.conditions ?? []).length <= 1}
                            onClick={() => removeCondition(idx)}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* 表达式 / 延迟超时区 */}
                {(draft.conditionType === "expression" || draft.conditionType === "timeout") && (
                  <div className="sb-box">
                    {draft.conditionType === "timeout" && (
                      <div className="sb-timeout-row">
                        <span className="small">持续超时时长：</span>
                        <InputNumber
                          size="small"
                          min={1}
                          max={86400}
                          precision={0}
                          suffix="秒"
                          style={{ width: 130 }}
                          value={Number(draft.timeout ?? 600)}
                          onChange={(v) => setDraft((d) => ({ ...d, timeout: v ?? 60 }))}
                        />
                        <span className="muted small">
                          （≈ {((Number(draft.timeout ?? 0)) / 60).toFixed(1)} 分钟；满足进入表达式后持续这么久未满足退出表达式即触发）
                        </span>
                      </div>
                    )}

                    {/* 快捷变量 & 函数面板 */}
                    <div className="sb-expr-palette">
                      <div className="sb-expr-line">
                        <span className="small muted">设备变量：</span>
                        {profile.properties
                          .filter((p) => !p.key.startsWith("sys_"))
                          .slice(0, 12)
                          .map((p) => (
                            <Tooltip key={p.key} title={`${p.label}（${p.is2D ? "2D多目标数组，配 COUNT_2D" : "1D数组"}）`}>
                              <Button size="small" onClick={() => insertExprToken(exprVarOf(p))}>
                                {p.label}
                              </Button>
                            </Tooltip>
                          ))}
                      </div>
                      <div className="sb-expr-line">
                        <span className="small muted">常用函数：</span>
                        {EXPR_FUNCTIONS.filter((f) => ["COUNT_2D", "CONS_2D", "COUNT", "CONS", "AVE", "MAX", "MIN", "SUM", "REAL"].includes(f.name)).map(
                          (f) => (
                            <Tooltip key={f.name} title={`${f.label}：${f.signature}，例：${f.example}`}>
                              <Button size="small" className="mono" onClick={() => insertExprToken(`${f.name}(`)}>
                                {f.name}
                              </Button>
                            </Tooltip>
                          ),
                        )}
                        <Button size="small" className="mono" onClick={() => insertExprToken(" and ")}>and</Button>
                        <Button size="small" className="mono" onClick={() => insertExprToken(" or ")}>or</Button>
                      </div>
                    </div>

                    {draft.conditionType === "expression" ? (
                      <div className="sb-field">
                        <label>触发表达式 (normalExpression)</label>
                        <Input.TextArea
                          className="mono"
                          rows={3}
                          placeholder='例如 COUNT_2D(QL_fall_state_data,"==",5,">=",1,0,6)'
                          value={String(draft.normalExpression ?? "")}
                          onFocus={() => setExprTarget("normal")}
                          onChange={(e) => setDraft((d) => ({ ...d, normalExpression: e.target.value }))}
                        />
                      </div>
                    ) : (
                      <div className="sb-form-grid" style={{ marginTop: 8 }}>
                        <div className="sb-field">
                          <label>进入表达式 (interExpression)</label>
                          <Input.TextArea
                            className="mono"
                            rows={3}
                            placeholder='例如 COUNT_2D(QL_event_type_data,"==",4,">=",1,0,5) and COUNT_2D(QL_event_area_ID_data,"==",0,">=",1,0,5)'
                            value={String(draft.interExpression ?? "")}
                            onFocus={() => setExprTarget("inter")}
                            onChange={(e) => setDraft((d) => ({ ...d, interExpression: e.target.value }))}
                          />
                        </div>
                        <div className="sb-field">
                          <label>退出表达式 (exitExpression)</label>
                          <Input.TextArea
                            className="mono"
                            rows={3}
                            placeholder='例如 COUNT_2D(QL_event_type_data,"==",3,">=",1,0,3) and COUNT_2D(QL_event_area_ID_data,"==",0,">=",1,0,3)'
                            value={String(draft.exitExpression ?? "")}
                            onFocus={() => setExprTarget("exit")}
                            onChange={(e) => setDraft((d) => ({ ...d, exitExpression: e.target.value }))}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 动作配置区 */}
                <div className="sb-box" style={{ marginTop: 10 }}>
                  <div className="sb-box-head">
                    <b>执行动作（{(draft.actions ?? []).length}/{MAX_SCENE_ACTIONS} 个）</b>
                    <Tooltip
                      title={
                        (draft.actions ?? []).length >= MAX_SCENE_ACTIONS
                          ? `每条规则最多配置 ${MAX_SCENE_ACTIONS} 个执行动作`
                          : undefined
                      }
                    >
                      <span>
                        <Button
                          size="small"
                          type="dashed"
                          icon={<PlusOutlined />}
                          disabled={(draft.actions ?? []).length >= MAX_SCENE_ACTIONS}
                          onClick={addAction}
                        >
                          添加动作
                        </Button>
                      </span>
                    </Tooltip>
                  </div>
                  {(draft.actions ?? []).map((a, idx) => (
                    <div key={idx} className="sb-cond-row">
                      <span className="sb-idx">{idx + 1}</span>
                      <Select<SceneActionName>
                        size="small"
                        style={{ width: 195 }}
                        value={a.name as SceneActionName | undefined}
                        options={profile.actions.map((name) => ({
                          value: name,
                          label: ACTION_META[name].label,
                        }))}
                        onChange={(name: SceneActionName) => {
                          const m = ACTION_META[name];
                          if (name === "Event_auto_trig") {
                            updateAction(idx, { type: m.type, name, alertTypeId: ALERT_TYPE_IDS.fall });
                          } else if (name === "Service_call_number") {
                            updateAction(idx, { type: m.type, name, number: "1" });
                          } else if (name === "Service_play_audiofile") {
                            updateAction(idx, { type: m.type, name, audioVol: 70, audioType: 1 });
                          } else {
                            updateAction(idx, { type: m.type, name });
                          }
                        }}
                      />

                      {a.name === "Event_auto_trig" && (
                        <Select
                          size="small"
                          showSearch
                          optionFilterProp="label"
                          style={{ flex: 1, minWidth: 200 }}
                          placeholder="选择平台告警事件类型"
                          value={a.alertTypeId ? String(a.alertTypeId) : undefined}
                          options={alertTypeOptions}
                          onChange={(v) => updateAction(idx, { ...a, alertTypeId: v })}
                        />
                      )}

                      {a.name === "Service_call_number" && (
                        <Select
                          size="small"
                          style={{ width: 160 }}
                          value={a.number ? String(a.number) : "1"}
                          options={[
                            { value: "1", label: "备用号码 1" },
                            { value: "2", label: "备用号码 2" },
                            { value: "3", label: "备用号码 3" },
                          ]}
                          onChange={(v) => updateAction(idx, { ...a, number: v })}
                        />
                      )}

                      {a.name === "Service_play_audiofile" && (
                        <>
                          <Select
                            size="small"
                            showSearch
                            optionFilterProp="label"
                            style={{ flex: 1, minWidth: 180 }}
                            placeholder="选择设备本地语音"
                            value={a.voiceId ? String(a.voiceId) : undefined}
                            options={voices.map((v) => ({ value: v.value, label: v.label }))}
                            onChange={(vid) => {
                              const hit = voices.find((x) => x.value === vid);
                              updateAction(idx, {
                                ...a,
                                voiceId: vid,
                                voiceName: hit?.label,
                                audioFileName: hit?.fileName || `${vid}.wav`,
                                audioType: 1,
                              });
                            }}
                          />
                          <InputNumber
                            size="small"
                            style={{ width: 92 }}
                            min={10}
                            max={100}
                            suffix="%"
                            value={Number(a.audioVol ?? 70)}
                            onChange={(v) => updateAction(idx, { ...a, audioVol: v ?? 70 })}
                          />
                        </>
                      )}

                      {a.name === "Service_call_master" && (
                        <span className="small muted" style={{ flex: 1 }}>
                          触发时自动拨打设备通话设置里的紧急号码
                        </span>
                      )}

                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={(draft.actions ?? []).length <= 1}
                        onClick={() => removeAction(idx)}
                      />
                    </div>
                  ))}
                </div>
              </div>
            ),
          },
        ]}
      />

      <Divider style={{ margin: "12px 0" }} />

      {/* 规则自然语言预览 & 校验反馈 */}
      {activeScene && (
        <div className="sb-preview">
          <div className="sb-preview-text">
            <b>规则解读：</b>
            <span>{describeScene(activeScene, { deviceType, zones, alertTypeNames })}</span>
          </div>
          <Collapse
            ghost
            size="small"
            items={[
              {
                key: "json",
                label: <span className="small muted">查看即将下发的原始 JSON（不依赖平台模板）</span>,
                children: <pre className="mono sb-json">{JSON.stringify(activeScene, null, 2)}</pre>,
              },
            ]}
          />
        </div>
      )}

      {willOverwrite && (
        <Alert
          type="info"
          showIcon
          style={{ marginTop: 8 }}
          message={`设备上已存在名为「${activeScene?.sceneName}」的场景，保存后会直接替换它；如需保留原场景请修改场景名称。`}
        />
      )}

      {issues.map((item, i) => (
        <Alert
          key={i}
          type={item.level === "error" ? "error" : "warning"}
          showIcon
          style={{ marginTop: 8 }}
          message={item.text}
        />
      ))}

      {allowSavePreset && (
        <div className="sb-save-preset">
          <Checkbox checked={savePreset} onChange={(e) => setSavePreset(e.target.checked)}>
            同时保存到「本机自定义告警库」（下次单台或批量配置可直接复用）
          </Checkbox>
          {savePreset && (
            <Input
              size="small"
              style={{ width: 240 }}
              placeholder="可选备注（如：夜间防走失方案）"
              value={presetDesc}
              onChange={(e) => setPresetDesc(e.target.value)}
            />
          )}
        </div>
      )}
    </Modal>
  );
}

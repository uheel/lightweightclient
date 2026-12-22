import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Empty, Input, InputNumber, Progress, Segmented, Select, Space, Steps, Table, Tag, Tooltip } from "antd";
import type { TableColumnsType } from "antd";
import { ArrowLeftOutlined, DeleteOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, SendOutlined } from "@ant-design/icons";
import { getAlertTypes, type AlertType } from "../api/alertType";
import { getDeviceTypeMap, getRadars, type Radar } from "../api/device";
import {
  getDeviceScenes,
  getRoomLayouts,
  getSceneIssueStatus,
  saveDeviceScenes,
  waitIssued,
  type RadarLayout,
  type Scene,
  type SendState,
} from "../api/scene";
import { isSceneSupported } from "../scenes/catalog";
import { planDeviceSynthesized, pool, type BatchAlarmChoice, type Choice, type DevicePlan, type OpKind } from "../scenes/plan";
import {
  ALARM_RECIPES,
  deleteCustomAlarm,
  describeRecipeRequirements,
  describeScene,
  isRecipeSupported,
  loadCustomAlarms,
  saveCustomAlarm,
  type AlarmRecipe,
  type AreaRole,
  type CustomAlarmPreset,
} from "../scenes/synthesizer";
import SceneBuilderModal from "../devices/SceneBuilderModal";
import { ModuleName } from "../workspace/ModuleName";
import { PermButton } from "../workspace/Perm";
import { useRefreshOn, type Topic } from "../workspace/dataChange";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const OP_TAG: Record<OpKind, { color?: string; text: string }> = {
  add: { color: "green", text: "新增" },
  replace: { color: "blue", text: "覆盖" },
  remove: { color: "red", text: "删除" },
  same: { text: "不变" },
  absent: { text: "无需删除" },
  skip: { color: "orange", text: "跳过" },
};

const REFRESH_ON: Topic[] = ["device", "space", "member"];

type BatchRow =
  | {
      rowKey: string;
      kind: "recipe";
      recipe: AlarmRecipe;
      name: string;
      group: string;
      support: [number, number][];
      unsupported: number;
    }
  | {
      rowKey: string;
      kind: "custom";
      preset: CustomAlarmPreset;
      name: string;
      group: string;
      support: [number, number][];
      unsupported: number;
    };

/** 批量场景（无模板依赖）：选设备 → 调配内置配方或自定义规则 → 预览 → 下发 */
export default function ScenesPage() {
  const { message, modal } = App.useApp();
  const [step, setStep] = useState(0);
  const [devices, setDevices] = useState<Radar[]>([]);
  const [types, setTypes] = useState<Map<number, string>>(new Map());
  const [alertTypes, setAlertTypes] = useState<AlertType[]>([]);
  const [loading, setLoading] = useState(true);

  // 第 1 步
  const [q, setQ] = useState("");
  const [typeFilter, setTypeFilter] = useState<number>();
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  // 第 2 步：无模板内置配方 + 自定义规则
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [overwrite, setOverwrite] = useState(false);
  const [minutesMap, setMinutesMap] = useState<Record<string, number | null>>({});
  const [timeRangeMap, setTimeRangeMap] = useState<Record<string, string>>({});
  const [callMap, setCallMap] = useState<Record<string, boolean>>({});
  const [customPresets, setCustomPresets] = useState<CustomAlarmPreset[]>(() => loadCustomAlarms());
  const [builderOpen, setBuilderOpen] = useState(false);
  const [catFilter, setCatFilter] = useState<string>();

  // 第 3 步
  const [plans, setPlans] = useState<DevicePlan[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [send, setSend] = useState<Record<string, SendState>>({});
  const [sending, setSending] = useState(false);
  const planSeq = useRef(0);

  const load = async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [d, a] = await Promise.all([getRadars(), getAlertTypes().catch(() => [] as AlertType[])]);
      setDevices(d);
      setAlertTypes(a);
      setCustomPresets(loadCustomAlarms());
    } catch (e) {
      message.error(`加载失败：${errText(e)}`);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
    getDeviceTypeMap().then(setTypes, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useRefreshOn(REFRESH_ON, () => load(true));

  const typeName = (t?: number) => (t === undefined ? "未知型号" : types.get(t) ?? `型号 ${t}`);
  const alertTypeNames = useMemo(
    () => Object.fromEntries(alertTypes.map((a) => [a.id, a.alertTypeName])),
    [alertTypes],
  );

  // ---------- 第 1 步：选设备 ----------

  const typeOptions = useMemo(() => {
    const count = new Map<number, number>();
    for (const d of devices) if (d.deviceType !== undefined) count.set(d.deviceType, (count.get(d.deviceType) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ value: t, label: `${typeName(t)}（${n}）` }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices, types]);

  const shown = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return devices.filter(
      (d) =>
        (typeFilter === undefined || d.deviceType === typeFilter) &&
        (!onlineOnly || d.isOnline) &&
        (!kw || [d.deviceName, d.sn, d.roomName, d.realName].some((v) => v?.toLowerCase().includes(kw))),
    );
  }, [devices, q, typeFilter, onlineOnly]);

  const selDevices = useMemo(() => {
    const ids = new Set(selected);
    return devices.filter((d) => ids.has(d.id));
  }, [devices, selected]);

  const deviceCols: TableColumnsType<Radar> = [
    {
      title: "设备",
      render: (_, d) => (
        <span className="scene-dev">
          <i className={`dot ${d.isDisabled ? "disabled" : d.isOnline ? "online" : "offline"}`} />
          <span>
            <b>{d.deviceName || d.sn}</b>
            <small className="mono">{d.sn}</small>
          </span>
        </span>
      ),
    },
    { title: "型号", width: 200, ellipsis: true, render: (_, d) => typeName(d.deviceType) },
    { title: "房间", width: 200, ellipsis: true, render: (_, d) => d.roomName || <span className="muted">未绑定</span> },
    {
      title: "",
      width: 120,
      render: (_, d) => (isSceneSupported(d.deviceType) ? null : <span className="muted small">暂不支持场景</span>),
    },
  ];

  // ---------- 第 2 步：无模板内置配方 + 自定义规则 ----------

  const batchRows = useMemo<BatchRow[]>(() => {
    const byType = new Map<number, number>();
    for (const d of selDevices) if (d.deviceType !== undefined) byType.set(d.deviceType, (byType.get(d.deviceType) ?? 0) + 1);
    const allSupport: [number, number][] = [...byType.entries()];

    const customRows: BatchRow[] = customPresets.map((preset) => ({
      rowKey: `custom:${preset.id}`,
      kind: "custom",
      preset,
      name: preset.scene.sceneName || preset.name,
      group: "本机自定义",
      support: allSupport,
      unsupported: 0,
    }));

    const recipeRows: BatchRow[] = [];
    for (const recipe of ALARM_RECIPES) {
      const support: [number, number][] = [];
      for (const [dt, cnt] of byType) {
        if (isRecipeSupported(recipe.id, dt)) support.push([dt, cnt]);
      }
      if (!support.length) continue;
      const supportedCount = support.reduce((n, [, c]) => n + c, 0);
      recipeRows.push({
        rowKey: `recipe:${recipe.id}`,
        kind: "recipe",
        recipe,
        name: recipe.name,
        group: recipe.category,
        support,
        unsupported: selDevices.length - supportedCount,
      });
    }

    const combined = [...customRows, ...recipeRows];
    return catFilter ? combined.filter((r) => r.group === catFilter) : combined;
  }, [selDevices, customPresets, catFilter]);

  const groupOptions = useMemo(() => {
    const set = new Set<string>();
    if (customPresets.length) set.add("本机自定义");
    for (const r of ALARM_RECIPES) set.add(r.category);
    return [...set].map((g) => ({ value: g, label: g }));
  }, [customPresets.length]);

  const activeChoices = useMemo(
    () => Object.entries(choices).filter(([, c]) => c !== "keep"),
    [choices],
  );

  function addCustomRule(scene: Scene, meta: { areaRole?: AreaRole; presetDesc?: string }) {
    const preset: CustomAlarmPreset = {
      id: `custom-${Date.now().toString(36)}`,
      name: scene.sceneName,
      desc: meta.presetDesc || describeScene(scene, { deviceType: selDevices[0]?.deviceType, alertTypeNames }),
      baseDeviceType: selDevices[0]?.deviceType ?? 6,
      areaRole: meta.areaRole,
      scene,
      updatedAt: Date.now(),
    };
    const nextList = saveCustomAlarm(preset);
    setCustomPresets(nextList);
    setChoices((c) => ({ ...c, [`custom:${preset.id}`]: "enable" }));
    setBuilderOpen(false);
    message.success(`已添加自定义告警「${preset.name}」并设为启用`);
  }

  const sceneCols: TableColumnsType<BatchRow> = [
    {
      title: "告警场景",
      width: 210,
      render: (_, r) => (
        <div>
          <b className="scene-name">{r.name}</b>
          {r.kind === "custom" && (
            <Tag color="purple" bordered={false} style={{ marginLeft: 6 }}>
              自定义
            </Tag>
          )}
          <div className="muted small" style={{ lineHeight: 1.35, marginTop: 2 }}>
            {r.kind === "recipe"
              ? r.recipe.desc
              : r.preset.desc || describeScene(r.preset.scene, { deviceType: r.preset.baseDeviceType, alertTypeNames })}
          </div>
        </div>
      ),
    },
    {
      title: "分类",
      dataIndex: "group",
      width: 105,
      render: (v) => <Tag bordered={false}>{v}</Tag>,
    },
    {
      title: "适用设备",
      render: (_, r) => (
        <span className="scene-support">
          {r.support.map(([t, n]) => (
            <Tag key={t} bordered={false}>
              {typeName(t)} · {n} 台
            </Tag>
          ))}
          {r.unsupported > 0 && <span className="muted small">另 {r.unsupported} 台不支持</span>}
        </span>
      ),
    },
    {
      title: "模式 / 区域要求",
      width: 155,
      render: (_, r) => {
        if (r.kind === "recipe") {
          const req = describeRecipeRequirements(r.recipe);
          return req ? <span className="small">{req}</span> : <span className="muted">—</span>;
        }
        const area = r.preset.areaRole;
        if (!area) return <span className="muted">—</span>;
        return (
          <span className="small">
            {area.kind === "bed" ? "户型里的监护床" : area.kind === "space" ? `户型里的${area.label}` : "户型里的感应区"}
          </span>
        );
      },
    },
    {
      title: "操作与参数调配",
      width: 280,
      render: (_, r) => {
        const cur = choices[r.rowKey] ?? "keep";
        return (
          <div className="scene-choice">
            <Space size={6}>
              <Segmented<Choice>
                size="small"
                value={cur}
                onChange={(v) => setChoices((c) => ({ ...c, [r.rowKey]: v }))}
                options={[
                  { value: "keep", label: "不变" },
                  { value: "enable", label: "启用" },
                  { value: "disable", label: "禁用" },
                ]}
              />
              {r.kind === "custom" && (
                <Tooltip title="从本机自定义库删除">
                  <Button
                    size="small"
                    type="text"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => {
                      setCustomPresets(deleteCustomAlarm(r.preset.id));
                      setChoices(({ [r.rowKey]: _, ...rest }) => rest);
                    }}
                  />
                </Tooltip>
              )}
            </Space>

            {r.kind === "recipe" && cur === "enable" && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                {r.recipe.leaveDelay && (
                  <Tooltip title="不填 = 一离开就告警；填了 = 离开后这么久还没回床才告警（13 型固定立即告警）">
                    <InputNumber
                      size="small"
                      style={{ width: 145 }}
                      min={1}
                      max={999}
                      precision={0}
                      prefix="离开"
                      suffix="分"
                      placeholder="立即"
                      value={minutesMap[r.rowKey] ?? null}
                      onChange={(v) => setMinutesMap((m) => ({ ...m, [r.rowKey]: v }))}
                    />
                  </Tooltip>
                )}
                {r.recipe.stayDuration && (
                  <Tooltip title="13 型设备自动限制上限 10 分钟，6/15 型不限">
                    <InputNumber
                      size="small"
                      style={{ width: 145 }}
                      min={r.recipe.stayDuration.min}
                      max={999}
                      precision={0}
                      prefix="超过"
                      suffix="分"
                      placeholder={String(r.recipe.stayDuration.defaultMin)}
                      value={minutesMap[r.rowKey] ?? r.recipe.stayDuration.defaultMin}
                      onChange={(v) => setMinutesMap((m) => ({ ...m, [r.rowKey]: v }))}
                    />
                  </Tooltip>
                )}
                {r.recipe.supportsTimeRange && (
                  <Input
                    size="small"
                    style={{ width: 135 }}
                    placeholder="时段 22:00-06:00"
                    value={timeRangeMap[r.rowKey] ?? r.recipe.defaultTimeRange ?? ""}
                    onChange={(e) => setTimeRangeMap((m) => ({ ...m, [r.rowKey]: e.target.value }))}
                  />
                )}
                <Checkbox
                  checked={!!callMap[r.rowKey]}
                  onChange={(e) => setCallMap((m) => ({ ...m, [r.rowKey]: e.target.checked }))}
                >
                  <span className="small">拨紧急号</span>
                </Checkbox>
              </div>
            )}
          </div>
        );
      },
    },
  ];

  // ---------- 第 3 步：无模板合成预览 ----------

  async function buildPlans() {
    const seq = ++planSeq.current;
    setStep(2);
    setPlans([]);
    setSend({});
    setProgress({ done: 0, total: selDevices.length });

    const items: BatchAlarmChoice[] = [];
    let needLayout = false;

    for (const [key, choice] of activeChoices) {
      if (key.startsWith("recipe:")) {
        const recipeId = key.slice("recipe:".length);
        const recipe = ALARM_RECIPES.find((r) => r.id === recipeId);
        if (!recipe) continue;
        if (choice === "enable") needLayout = true;
        const mins = minutesMap[key];
        const tr = timeRangeMap[key] ?? recipe.defaultTimeRange;
        items.push({
          kind: "recipe",
          recipeId,
          choice,
          params: {
            minutes: mins ?? undefined,
            timeRange: tr?.trim() || undefined,
            callMaster: !!callMap[key],
          },
        });
      } else if (key.startsWith("custom:")) {
        const id = key.slice("custom:".length);
        const preset = customPresets.find((p) => p.id === id);
        if (!preset) continue;
        if (choice === "enable") needLayout = true;
        items.push({ kind: "custom", preset, choice });
      }
    }

    const rooms = new Map<string, Promise<Map<string, RadarLayout>>>();
    const layoutOf = (d: Radar) => {
      if (!d.roomId) return Promise.resolve(undefined);
      let p = rooms.get(d.roomId);
      if (!p) rooms.set(d.roomId, (p = getRoomLayouts(d.roomId)));
      return p.then((m) => m.get(d.sn));
    };

    const out: DevicePlan[] = new Array(selDevices.length);
    let done = 0;
    await pool(selDevices, 6, async (device, i) => {
      try {
        const [current, layout] = await Promise.all([getDeviceScenes(device.id), needLayout ? layoutOf(device) : undefined]);
        out[i] = planDeviceSynthesized({ device, current, layout, items, overwrite });
      } catch (e) {
        out[i] = { device, ops: [], dropped: 0, error: errText(e) };
      }
      done++;
      if (seq === planSeq.current) setProgress({ done, total: selDevices.length });
    });
    if (seq !== planSeq.current) return;
    setPlans(out);
    setProgress(undefined);
  }

  const toSend = plans.filter((p) => p.scenes);
  const summary = useMemo(() => {
    const s = { send: 0, none: 0, blocked: 0, error: 0, skips: 0 };
    for (const p of plans) {
      if (p.error) s.error++;
      else if (p.blocked) s.blocked++;
      else if (p.scenes) s.send++;
      else s.none++;
      s.skips += p.ops.filter((o) => o.kind === "skip").length;
    }
    return s;
  }, [plans]);

  function confirmSend() {
    modal.confirm({
      title: `下发到 ${toSend.length} 台设备？`,
      content: "每台设备的场景列表会整体替换：新增、覆盖、删除按预览执行，其他场景保持不变。",
      okText: "下发",
      onOk: doSend,
    });
  }

  async function doSend() {
    setSending(true);
    setSend(Object.fromEntries(toSend.map((p) => [p.device.id, { status: "waiting" } as SendState])));
    const upd = (id: string, s: SendState) => setSend((m) => ({ ...m, [id]: s }));
    await pool(toSend, 3, async (p) => {
      upd(p.device.id, { status: "sending" });
      try {
        const before = (await getSceneIssueStatus(p.device.id)).sceneIssueAt;
        const seq = await saveDeviceScenes(p.device.sn, p.scenes!);
        upd(p.device.id, await waitIssued(p.device, before, seq));
      } catch (e) {
        upd(p.device.id, { status: "fail", text: errText(e) });
      }
    });
    setSending(false);
  }

  const sendCount = useMemo(() => {
    const v = Object.values(send);
    return { ok: v.filter((s) => s.status === "ok").length, fail: v.filter((s) => s.status === "fail").length, total: v.length };
  }, [send]);

  const planCols: TableColumnsType<DevicePlan> = [
    {
      title: "设备",
      width: 230,
      render: (_, p) => (
        <span className="scene-dev">
          <i className={`dot ${p.device.isDisabled ? "disabled" : p.device.isOnline ? "online" : "offline"}`} />
          <span>
            <b>{p.device.deviceName || p.device.sn}</b>
            <small>
              {typeName(p.device.deviceType)} · {p.device.roomName || "未绑定房间"}
            </small>
          </span>
        </span>
      ),
    },
    {
      title: "变更",
      render: (_, p) =>
        p.error ? (
          <span className="err-text">读取失败：{p.error}</span>
        ) : (
          <div className="scene-ops">
            {p.ops.map((o) => (
              <span key={o.name} className={`scene-op ${o.kind}`}>
                <Tag color={OP_TAG[o.kind].color} bordered={false}>
                  {OP_TAG[o.kind].text}
                </Tag>
                {o.name}
                {o.note && <small>{o.note}</small>}
              </span>
            ))}
            {p.scenes && p.dropped > 0 && <span className="muted small">另会清掉 {p.dropped} 个已停用场景</span>}
          </div>
        ),
    },
    {
      title: "结果",
      width: 190,
      render: (_, p) => {
        const s = send[p.device.id];
        if (s) {
          if (s.status === "ok") return <Tag color="success">已生效</Tag>;
          if (s.status === "fail")
            return (
              <Tooltip title={s.text}>
                <span className="scene-fail">
                  <Tag color="error">失败</Tag>
                  <span className="small err-text">{s.text}</span>
                </span>
              </Tooltip>
            );
          return <Tag color="processing">{s.status === "sending" ? "等待设备应答" : "排队中"}</Tag>;
        }
        if (p.error) return <Tag color="error">无法预览</Tag>;
        if (p.blocked) return <Tag color="warning">不下发：{p.blocked}</Tag>;
        return p.scenes ? <Tag color="blue">待下发 · {p.scenes.length} 个场景</Tag> : <span className="muted">无变化</span>;
      },
    },
  ];

  return (
    <div className="page scene-page">
      <div className="page-head">
        <h1><ModuleName k="scenes" /></h1>
        <Steps
          size="small"
          current={step}
          style={{ maxWidth: 560 }}
          items={[{ title: "选设备" }, { title: "调配告警规则" }, { title: "预览并下发" }]}
        />
      </div>

      {step === 0 && (
        <div className="ops-card">
          <div className="toolbar">
            <Input
              allowClear
              style={{ width: 240 }}
              prefix={<SearchOutlined style={{ color: "#8A8FA8" }} />}
              placeholder="名称 / SN / 房间 / 长者"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <Select allowClear style={{ width: 240 }} placeholder="全部型号" value={typeFilter} onChange={setTypeFilter} options={typeOptions} />
            <Checkbox checked={onlineOnly} onChange={(e) => setOnlineOnly(e.target.checked)}>
              只看在线
            </Checkbox>
            <Button type="text" icon={<ReloadOutlined />} onClick={() => load()} title="刷新" />
            <span className="grow" />
            <span className="muted">已选 {selected.length} 台</span>
            {selected.length > 0 && (
              <Button type="link" onClick={() => setSelected([])}>
                清空
              </Button>
            )}
            <Button type="primary" disabled={!selected.length} onClick={() => setStep(1)}>
              下一步：调配告警规则
            </Button>
          </div>
          <Table<Radar>
            rowKey="id"
            size="small"
            loading={loading}
            columns={deviceCols}
            dataSource={shown}
            pagination={{ defaultPageSize: 50, showSizeChanger: true, showTotal: (n) => `共 ${n} 台` }}
            rowSelection={{
              selectedRowKeys: selected,
              preserveSelectedRowKeys: true,
              onChange: (keys) => setSelected(keys as string[]),
              getCheckboxProps: (d) => ({ disabled: !isSceneSupported(d.deviceType) }),
            }}
            scroll={{ y: "calc(100vh - 330px)" }}
          />
        </div>
      )}

      {step === 1 && (
        <div className="ops-card">
          <div className="toolbar">
            <Button icon={<ArrowLeftOutlined />} onClick={() => setStep(0)}>
              改选设备
            </Button>
            <Select
              allowClear
              style={{ width: 145 }}
              placeholder="全部分类"
              value={catFilter}
              onChange={setCatFilter}
              options={groupOptions}
            />
            <Button icon={<PlusOutlined />} onClick={() => setBuilderOpen(true)}>
              新建自定义告警
            </Button>
            <span className="muted small">
              {selDevices.length} 台设备 · 全部规则免模板按型号自动合成
            </span>
            <span className="grow" />
            <Checkbox checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)}>
              覆盖已有同名场景
            </Checkbox>
            {activeChoices.length > 0 && (
              <Button type="link" onClick={() => setChoices({})}>
                全部还原
              </Button>
            )}
            <Button type="primary" disabled={!activeChoices.length} onClick={buildPlans}>
              下一步：预览（{activeChoices.length}）
            </Button>
          </div>
          <Table<BatchRow>
            rowKey="rowKey"
            size="small"
            columns={sceneCols}
            dataSource={batchRows}
            pagination={false}
            rowClassName={(r) => `scene-row-${choices[r.rowKey] ?? "keep"}`}
            scroll={{ y: "calc(100vh - 300px)" }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前筛选下没有可用规则" /> }}
          />
        </div>
      )}

      {step === 2 && (
        <div className="ops-card">
          <div className="toolbar">
            <Button icon={<ArrowLeftOutlined />} disabled={sending} onClick={() => setStep(1)}>
              改选规则
            </Button>
            {progress ? (
              <span className="scene-progress">
                读取设备场景和房间布局 {progress.done} / {progress.total}
                <Progress percent={Math.round((progress.done / Math.max(1, progress.total)) * 100)} size="small" showInfo={false} />
              </span>
            ) : (
              <Space size={16} className="small">
                <span>
                  待下发 <b>{summary.send}</b> 台
                </span>
                <span className="muted">无变化 {summary.none} 台</span>
                {summary.blocked > 0 && <span className="warn-text">离线或停用不下发 {summary.blocked} 台</span>}
                {summary.error > 0 && <span className="err-text">读取失败 {summary.error} 台</span>}
                {summary.skips > 0 && <span className="warn-text">跳过 {summary.skips} 项</span>}
                {sendCount.total > 0 && (
                  <span>
                    已下发：成功 {sendCount.ok}，失败 {sendCount.fail}，共 {sendCount.total}
                  </span>
                )}
              </Space>
            )}
            <span className="grow" />
            <Button icon={<ReloadOutlined />} disabled={sending || !!progress} onClick={buildPlans}>
              重新预览
            </Button>
            <PermButton
              perm="DEVICE_RADAR_MANAGE:scene-config"
              type="primary"
              icon={<SendOutlined />}
              loading={sending}
              disabled={!!progress || !toSend.length || sendCount.total > 0}
              onClick={confirmSend}
            >
              下发到 {toSend.length} 台
            </PermButton>
          </div>
          {!progress && summary.skips > 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 10 }}
              message="有场景被跳过"
              description="跳过的场景不会改动设备（已有的保持原样，没有的不会加上）。常见原因是设备工作模式不匹配、户型未画监护床/对应区域，或 13 型不接受超时/表达式自定义规则。"
            />
          )}
          <Table<DevicePlan>
            rowKey={(p) => p.device.id}
            size="small"
            loading={!!progress}
            columns={planCols}
            dataSource={plans}
            pagination={false}
            scroll={{ y: "calc(100vh - 360px)" }}
          />
        </div>
      )}

      {/* 批量模式自定义告警编排弹窗 */}
      <SceneBuilderModal
        open={builderOpen}
        title="新建批量自定义告警规则"
        deviceType={selDevices[0]?.deviceType ?? 6}
        alertTypes={alertTypes}
        allowSavePreset={false}
        okText="加入批量列表"
        onCancel={() => setBuilderOpen(false)}
        onSubmit={addCustomRule}
      />
    </div>
  );
}

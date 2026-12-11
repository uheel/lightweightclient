import { useMemo, useState } from "react";
import { App, Button, Space, Spin, Tooltip } from "antd";
import { CloudDownloadOutlined, CloudUploadOutlined, ReloadOutlined } from "@ant-design/icons";
import { formatPlatformTime, RES } from "@radar/core";
import type { PropertyDef } from "../api/device";
import { sameArray, toDeviceArrays, validate, type QlConfig } from "../rooms/qinglan";
import { syncLayoutFromDevice } from "../rooms/syncLayout";
import { PermButton } from "../workspace/Perm";
import { PLAN_CTX, type PlanCtx } from "./propertyEditors";
import { GROUP_TEXT } from "./propertyInfo";
import { CALL_PROPS, format, groupsOf, LAYOUT_ONLY_PROPS, nameOf, readable, readOnly, same, sameNames, UNGROUPED, visibleBy } from "./property/helpers";
import { LayoutPushContent, PropertyDiffContent } from "./property/PropertyDiffModal";
import { PropertyNav } from "./property/PropertyNav";
import { SettingRow } from "./property/SettingRow";
import { usePropertySync } from "./property/usePropertySync";

/**
 * 设备属性：读取设备上的当前值、修改后下发（与平台"设备配置 › 存储属性"同一套接口）。
 * 读取 / 下发都是异步的：接口先返回 seq，设备应答从实时推送 DeviceResponse 回来，30 秒收不到算超时。
 * 同一时间只等一条指令（同步与重试状态机在 ./property/usePropertySync.ts）。
 */
export default function PropertyTab({
  sn,
  online,
  plan,
  roomId,
  layout,
  onLayoutSynced,
  focusProp,
  onGoCall,
}: {
  sn: string;
  /** 通话配置分组里提示去"通话"页（能通话的型号才传） */
  onGoCall?: () => void;
  /** 从快速开始跳过来：切到这个属性所在的分组（不记成下次默认的分组） */
  focusProp?: { name: string; seq: number };
  online: boolean;
  /** 设备所在房间：下发安装配置 / 区域后写回这个房间的布置 */
  roomId?: string;
  /** 房间布置里这台雷达的朝向和房间外框，区域画布按房间平面图的方向画 */
  plan?: Omit<PlanCtx, "deviceType">;
  /** 写回房间布置之后（让外面重新取房间信息） */
  onLayoutSynced?: () => void;
  /** 房间布置里这台雷达的配置：可以按它整份下发（布置刚从户型拷来、平台记录已经一样时，普通"改了才下发"发不出去） */
  layout?: QlConfig;
}) {
  const { message, modal, notification } = App.useApp();
  const sync = usePropertySync({ sn, roomId, focusProp, onLayoutSynced });
  const {
    schema,
    loadError,
    group,
    stored,
    device,
    edits,
    errors,
    delivery,
    missing,
    busy,
    rev,
    rtState,
    planEdit,
    setPlanEdit,
    hasPending,
    load,
    base,
    valueOf,
    setValue,
    setError,
    read,
    doWrite,
    undo,
    pickGroup,
    clearEditsFor,
  } = sync;

  const setPlan = (x: Partial<PlanCtx>) => setPlanEdit((cur) => ({ ...cur, ...x }));
  const typeCode = schema?.deviceTypeCode;
  const isModified = (name: string) => name in edits && !same(edits[name], base(name));

  const ctx = useMemo(() => {
    const c: Record<string, unknown> = {};
    for (const p of schema?.properties ?? []) c[p.propertyName] = p.propertyName in edits ? edits[p.propertyName] : base(p.propertyName);
    c[PLAN_CTX] = { ...plan, ...planEdit, deviceType: schema?.deviceTypeCode, roomBound: !!roomId } satisfies PlanCtx;
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schema, stored, device, edits, plan, planEdit, roomId]);

  const visible = (p: PropertyDef) => visibleBy(p.fieldProps?.visibleExpression, ctx);
  const changed = (schema?.properties ?? []).filter((p) => !readOnly(p) && !p.isBuiltIn && visible(p) && isModified(p.propertyName));
  const groups = schema ? groupsOf(schema) : [];
  const inGroup = (schema?.properties ?? []).filter((p) => (group === UNGROUPED ? !p.propertyGroupStringCode : p.propertyGroupStringCode === group));
  // 通话相关的属性只在"通话"页改，这里不显示，免得两处都能改
  const rows = inGroup.filter((p) => !CALL_PROPS.has(p.propertyName) && !LAYOUT_ONLY_PROPS.has(p.propertyName)).filter(visible);
  const hasCallProps = inGroup.some((p) => CALL_PROPS.has(p.propertyName));

  function write() {
    if (!changed.length) return;
    const bad = changed.find((p) => errors[p.propertyName]);
    if (bad) return message.warning(`「${nameOf(bad)}」：${errors[bad.propertyName]}`);
    const reqMissing = changed.find((p) => p.isRequired && (valueOf(p.propertyName) === undefined || valueOf(p.propertyName) === ""));
    if (reqMissing) return message.warning(`请填写「${nameOf(reqMissing)}」`);
    const saveOnly = changed.every((p) => p.isPlatformOnly);
    modal.confirm({
      title: saveOnly ? `保存这 ${changed.length} 项修改？` : `把这 ${changed.length} 项修改下发到设备？`,
      width: 560,
      okText: saveOnly ? "保存" : "下发到设备",
      cancelText: "再看看",
      content: <PropertyDiffContent sn={sn} changed={changed} saveOnly={saveOnly} typeCode={typeCode} base={base} valueOf={valueOf} />,
      onOk: () => doWrite(changed, saveOnly),
    });
  }

  // ---------- 按房间布置下发 ----------

  const layoutArrays = useMemo(() => (layout ? toDeviceArrays(layout) : undefined), [layout]);
  const layoutProps = (schema?.properties ?? []).filter((p) => ["QL_radar_config", "QL_radar_area", "QL_radar_design", "QL_radar_working_type"].includes(p.propertyName));
  const showLayoutBar = !!layoutArrays && rows.some((p) => p.propertyName === "QL_radar_area" || p.propertyName === "QL_radar_config");
  /** 设备读回 / 下发过的值和布置比：undefined = 还没读设备 */
  const devMatch =
    layoutArrays && "QL_radar_config" in device && "QL_radar_area" in device
      ? sameArray(device.QL_radar_config.value, layoutArrays.config) && sameArray(device.QL_radar_area.value ?? [], layoutArrays.area)
      : undefined;

  function pushLayout() {
    if (!layout || !layoutArrays) return;
    const values: Record<string, unknown> = {
      QL_radar_config: layoutArrays.config,
      QL_radar_area: layoutArrays.area,
      QL_radar_design: layout,
      QL_radar_working_type: layout.workingType ?? 15,
    };
    const list = layoutProps.filter((p) => p.propertyName in values);
    if (!list.some((p) => p.propertyName === "QL_radar_area")) return message.warning("这台设备没有区域属性，不能按布置下发");
    const errs = validate(layout).filter((i) => i.level === "error");
    modal.confirm({
      title: "按房间布置下发安装配置和区域？",
      width: 560,
      okText: "下发到设备",
      cancelText: "再看看",
      content: <LayoutPushContent sn={sn} layout={layout} layoutArrays={layoutArrays} errors={errs} />,
      onOk: () => {
        if (hasPending()) return message.warning("上一条指令还在等设备应答，请稍后再试");
        // 还没下发的手动修改作废，免得和布置混在一起
        clearEditsFor(list);
        return doWrite(list, false, false, values);
      },
    });
  }

  /** 只改了区域名字 / 空间区域类型：设备不存这些，直接写到房间布置 */
  const namesDirty = !!roomId && !!planEdit?.zones && !sameNames(planEdit.zones, plan?.zones);
  const [savingNames, setSavingNames] = useState(false);
  async function saveNames() {
    if (!roomId || !planEdit?.zones) return;
    const bad = errors.QL_radar_area;
    if (bad) return message.warning(bad);
    setSavingNames(true);
    try {
      const res = await syncLayoutFromDevice(roomId, sn, {}, undefined, planEdit.zones);
      if (res.note) return notification.warning({ message: "区域名字没有保存", description: res.note, duration: 10 });
      setPlanEdit((cur) => {
        if (!cur) return cur;
        const { zones: _saved, ...rest } = cur;
        return Object.keys(rest).length ? rest : undefined;
      });
      message.success("区域名字和空间区域类型已保存到房间布置");
      onLayoutSynced?.();
    } catch (e) {
      notification.error({ message: "保存区域名字失败", description: e instanceof Error ? e.message : String(e), duration: 10 });
    } finally {
      setSavingNames(false);
    }
  }

  // ---------- 界面 ----------

  if (loadError)
    return (
      <div className="pp-empty">
        <p>没能读取这台设备的属性：{loadError}</p>
        <Button size="small" onClick={load}>
          重新读取
        </Button>
      </div>
    );
  if (!schema) return <Spin style={{ display: "block", marginTop: 80 }} />;
  if (!schema.properties.length) return <div className="pp-empty">这类设备没有可以配置的属性。</div>;

  const changedIn = (code: string) => changed.filter((p) => (code === UNGROUPED ? !p.propertyGroupStringCode : p.propertyGroupStringCode === code)).length;
  const groupLabel = groups.find((g) => g.value === group)?.label ?? "";
  const groupText = GROUP_TEXT[groupLabel];
  const readRows = rows.filter(readable);
  const lastRead = Math.max(0, ...readRows.map((p) => (device[p.propertyName]?.how === "read" ? device[p.propertyName].at : 0)));
  const allReadOnly = rows.length > 0 && rows.every(readOnly);

  return (
    <div className="pp">
      <div className="pp-strip">
        <span className={`pp-link ${online ? "ok" : "warn"}`}>
          <i />
          {online ? "设备在线" : "设备离线，读取和下发会等不到应答"}
        </span>
        {rtState !== "connected" && (
          <span className="pp-link warn">
            <i />
            {rtState === "connecting" || rtState === "reconnecting" ? "实时通道正在连接" : "实时通道未连接，收不到设备应答"}
          </span>
        )}
        <span className="pp-source">
          {busy === "get-property"
            ? "正在读取设备…"
            : busy === "set-property"
              ? "正在等设备确认…"
              : lastRead
                ? `${formatPlatformTime(lastRead)} 从设备读取`
                : readRows.length
                  ? "现在显示的是平台记录的值"
                  : ""}
        </span>
        <Space.Compact className="pp-read">
          <Button icon={<CloudDownloadOutlined />} loading={busy === "get-property"} disabled={!!busy || !readRows.length} onClick={() => read(false, rows)}>
            读取本组
          </Button>
          <Tooltip title="读取所有分组">
            <Button disabled={!!busy} onClick={() => read(true, rows)}>
              全部
            </Button>
          </Tooltip>
        </Space.Compact>
        <Tooltip title="重新加载平台记录">
          <Button type="text" icon={<ReloadOutlined />} onClick={load} />
        </Tooltip>
      </div>

      <div className="pp-body">
        <PropertyNav groups={groups} group={group} changedIn={changedIn} onPick={pickGroup} />

        <section className="pp-group">
          <header>
            <h2>{groupLabel}</h2>
            {groupText && <p>{groupText}</p>}
          </header>
          {hasCallProps && (
            <div className="pp-layout">
              <span>
                紧急号码、备用号码、云对讲 / 局域网、SIP 号、呼叫等待、通话录音这些通话设置都在<b>通话</b>页里改。
              </span>
              {onGoCall && (
                <Button size="small" onClick={onGoCall}>
                  去通话页
                </Button>
              )}
            </div>
          )}
          {showLayoutBar && (
            <div className="pp-layout" data-spot="layout">
              <span>
                <b>房间布置</b>：{layout?.installType === 0 ? "顶装" : "侧装"}，{layout?.ranges?.length ?? 0} 个区域
                {devMatch === true ? "，设备上一致" : devMatch === false ? "，设备上不一样" : "（平台记录可能已被保存布置改过，不代表设备上是这个，读取本组可以核对）"}
              </span>
              <PermButton perm={RES.radarConfig} size="small" icon={<CloudUploadOutlined />} disabled={!!busy || !online} onClick={pushLayout}>
                按房间布置下发
              </PermButton>
            </div>
          )}
          {allReadOnly ? (
            <dl className="pp-kv">
              {rows.map((p) => (
                <div key={p.propertyName}>
                  <dt>{nameOf(p)}</dt>
                  <dd>{format(p, valueOf(p.propertyName), typeCode)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <div className="pp-rows">
              {rows.map((p) => (
                <SettingRow
                  key={p.propertyName}
                  p={p}
                  value={valueOf(p.propertyName)}
                  rev={rev}
                  modified={isModified(p.propertyName)}
                  error={errors[p.propertyName]}
                  dev={device[p.propertyName]}
                  stored={stored[p.propertyName]}
                  delivery={delivery[p.propertyName]}
                  missing={missing.has(p.propertyName)}
                  typeCode={typeCode}
                  ctx={ctx}
                  sn={sn}
                  disabled={busy === "set-property"}
                  onChange={(v) => setValue(p.propertyName, v)}
                  setOther={setValue}
                  setPlan={setPlan}
                  onError={(err) => setError(p.propertyName, err)}
                />
              ))}
            </div>
          )}
          {!rows.length && !hasCallProps && <p className="pp-empty">这一组现在没有要显示的设置。</p>}
        </section>
      </div>

      {namesDirty && !changed.length && busy !== "set-property" && (
        <div className="pp-bar" role="region" aria-label="未保存的区域名字">
          <span>改了区域名字 / 空间区域类型（只存在房间布置里，不用下发）</span>
          <Button disabled={savingNames} onClick={undo}>
            撤销
          </Button>
          <PermButton perm={["BASIC_INFO_ROOM:update", ...RES.radarConfig]} type="primary" loading={savingNames} onClick={saveNames}>
            保存到房间布置
          </PermButton>
        </div>
      )}
      {(changed.length > 0 || busy === "set-property") && (
        <div className="pp-bar" role="region" aria-label="未下发的修改">
          <span>{busy === "set-property" ? "已下发，正在等设备确认…" : `改了 ${changed.length} 项：${changed.map(nameOf).join("、")}`}</span>
          <Button disabled={busy === "set-property"} onClick={undo}>
            撤销
          </Button>
          <PermButton perm={RES.radarConfig} type="primary" icon={<CloudUploadOutlined />} loading={busy === "set-property"} disabled={!!busy} onClick={write}>
            {changed.every((p) => p.isPlatformOnly) ? "保存" : "下发到设备"}
          </PermButton>
        </div>
      )}
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, CloudDownload, CloudUpload, Power, RotateCcw, Search, Send } from "lucide-react";
import {
  awaitDeviceResponse,
  getPropertySchema,
  readDeviceProperties,
  restartRadar,
  writeDeviceProperties,
  type PropertyDef,
  type PropertySchema,
} from "@radar/setup/api/device";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import type { QlConfig as RadarLayoutConfig } from "@radar/setup/rooms/qinglan";
import { reissueRadarConfig } from "@radar/setup/setup/engine";
import { MobileParamEditor } from "./MobileParamEditors";
import {
  categorizeProperties,
  descOfParam,
  detectStructuredKind,
  formatParamValue,
  isCommonParam,
  isReadableParam,
  isReadOnlyParam,
  nameOfParam,
  sameParamValue,
  validateParamValue,
} from "./mobileParamMeta";
import { useToast } from "./Toast";

export function MobileParamControlPanel({
  sn,
  deviceType,
  online,
  roomId,
  layoutCfg,
}: {
  sn: string;
  deviceType?: number;
  online: boolean;
  roomId?: string;
  layoutCfg?: RadarLayoutConfig;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [schema, setSchema] = useState<PropertySchema | null>(null);
  const [deviceVals, setDeviceVals] = useState<Record<string, unknown>>({});
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [scope, setScope] = useState<"common" | "all">("common");
  const [activeCategory, setActiveCategory] = useState<string>("__all__");
  const [keyword, setKeyword] = useState("");
  const [reading, setReading] = useState(false);
  const [writing, setWriting] = useState(false);
  const [reissuing, setReissuing] = useState(false);
  const [restartConfirm, setRestartConfirm] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [lastAckText, setLastAckText] = useState("");

  const effectiveDeviceType = deviceType ?? schema?.deviceTypeCode;

  async function loadSchema() {
    setLoading(true);
    try {
      const s = await getPropertySchema(sn);
      setSchema(s);
    } catch (e) {
      toast(`加载参数设置失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setEdits({});
    setErrors({});
    setDeviceVals({});
    setActiveCategory("__all__");
    setLastAckText("");
    setRestartConfirm(false);
    void loadSchema();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sn]);

  function baseValOf(p: PropertyDef): unknown {
    if (p.propertyName in deviceVals) return deviceVals[p.propertyName];
    if (p.aliasName && p.aliasName in deviceVals) return deviceVals[p.aliasName];
    return schema?.values[p.propertyName]?.value;
  }

  function currentValOf(p: PropertyDef): unknown {
    return p.propertyName in edits ? edits[p.propertyName] : baseValOf(p);
  }

  const ctx = useMemo(() => {
    const map: Record<string, unknown> = {};
    for (const p of schema?.properties ?? []) {
      map[p.propertyName] = p.propertyName in edits ? edits[p.propertyName] : baseValOf(p);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schema, deviceVals, edits]);

  const categories = useMemo(
    () => (schema ? categorizeProperties(schema, ctx, effectiveDeviceType) : []),
    [schema, ctx, effectiveDeviceType],
  );

  const allCategorizedProps = useMemo(
    () => categories.flatMap((c) => c.items),
    [categories],
  );

  const totalCount = allCategorizedProps.length;

  useEffect(() => {
    if (activeCategory !== "__all__" && !categories.some((c) => c.code === activeCategory)) {
      setActiveCategory("__all__");
    }
  }, [categories, activeCategory]);

  const commonProps = useMemo(() => {
    const picked = allCategorizedProps.filter((p) => isCommonParam(p));
    if (picked.length > 0) return picked;
    return allCategorizedProps.filter((p) => !isReadOnlyParam(p));
  }, [allCategorizedProps]);

  const q = keyword.trim().toLowerCase();

  function matchesQuery(p: PropertyDef, categoryLabel?: string): boolean {
    if (!q) return true;
    const label = nameOfParam(p).toLowerCase();
    const desc = (descOfParam(p) ?? "").toLowerCase();
    const cat = (categoryLabel ?? "").toLowerCase();
    return label.includes(q) || desc.includes(q) || cat.includes(q);
  }

  const visibleCommonProps = useMemo(
    () => commonProps.filter((p) => matchesQuery(p)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commonProps, q],
  );

  const visibleCategories = useMemo(() => {
    return categories
      .filter((c) => activeCategory === "__all__" || c.code === activeCategory)
      .map((c) => ({
        ...c,
        items: c.items.filter((p) => matchesQuery(p, c.label)),
      }))
      .filter((c) => c.items.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, activeCategory, q]);

  const changedProps = useMemo(
    () =>
      allCategorizedProps.filter(
        (p) =>
          !isReadOnlyParam(p) &&
          p.propertyName in edits &&
          !sameParamValue(edits[p.propertyName], baseValOf(p)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allCategorizedProps, edits, deviceVals, schema],
  );

  function modifiedCountInCategory(items: PropertyDef[]): number {
    return items.filter(
      (p) =>
        !isReadOnlyParam(p) &&
        p.propertyName in edits &&
        !sameParamValue(edits[p.propertyName], baseValOf(p)),
    ).length;
  }

  function handleFieldChange(p: PropertyDef, nextVal: unknown) {
    setEdits((cur) => ({ ...cur, [p.propertyName]: nextVal }));
    const err = validateParamValue(p, nextVal, effectiveDeviceType);
    setErrors((cur) => ({ ...cur, [p.propertyName]: err }));
  }

  async function handleReadFromDevice() {
    const scopeProps =
      scope === "common"
        ? visibleCommonProps
        : visibleCategories.flatMap((c) => c.items);
    const names = scopeProps
      .filter(isReadableParam)
      .slice(0, 20)
      .map((p) => p.propertyName);
    if (!names.length) return toast("当前分类暂无可从设备回读的参数", "info");
    setReading(true);
    setLastAckText("");
    try {
      const data = await awaitDeviceResponse<Record<string, unknown>>(
        sn,
        "get-property",
        () => readDeviceProperties(sn, names),
        25_000,
      );
      if (data && typeof data === "object") {
        setDeviceVals((prev) => ({ ...prev, ...data }));
        setLastAckText(`已从设备回读 ${Object.keys(data).length} 项实时参数`);
        toast(`回读成功（${Object.keys(data).length} 项）`, "ok");
      }
    } catch (e) {
      toast(`回读失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setReading(false);
    }
  }

  async function handleWriteChanged() {
    if (!changedProps.length) return;
    for (const p of changedProps) {
      const err = errors[p.propertyName] ?? validateParamValue(p, edits[p.propertyName], effectiveDeviceType);
      if (err) {
        setErrors((cur) => ({ ...cur, [p.propertyName]: err }));
        return toast(`「${nameOfParam(p)}」：${err}`, "warn");
      }
    }
    const payload = changedProps.map((p) => ({
      propertyName: p.propertyName,
      value: edits[p.propertyName],
    }));
    const saveOnly = changedProps.every((p) => p.isPlatformOnly);
    const friendlyNames = changedProps.map(nameOfParam).join("、");
    setWriting(true);
    setLastAckText("");
    try {
      if (saveOnly) {
        await writeDeviceProperties(sn, payload, true);
      } else {
        await awaitDeviceResponse(sn, "set-property", () => writeDeviceProperties(sn, payload, false), 30_000);
      }
      setLastAckText(`已${saveOnly ? "保存" : "下发并获设备确认"}：${friendlyNames}`);
      toast(saveOnly ? "参数已保存" : "参数下发成功（设备已确认）", "ok");
      setEdits({});
      setErrors({});
      await loadSchema();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setLastAckText(`下发失败：${msg}`);
      toast(`参数下发失败：${msg}`, "err");
    } finally {
      setWriting(false);
    }
  }

  async function handleReissueArea() {
    if (!layoutCfg) return toast("当前房间未找到该雷达的区域配置，请先在「调试」中配置", "warn");
    setReissuing(true);
    try {
      await reissueRadarConfig(sn, layoutCfg);
      toast("房间区域配置已补发到雷达", "ok");
    } catch (e) {
      toast(`补发区域失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setReissuing(false);
    }
  }

  async function handleConfirmRestart() {
    setRestarting(true);
    try {
      await restartRadar(sn, deviceType);
      setRestartConfirm(false);
      toast("远程重启指令已下发，雷达预计 15–30 秒后重新上线", "ok");
    } catch (e) {
      toast(`远程重启失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setRestarting(false);
    }
  }

  function renderParamCard(p: PropertyDef) {
    const val = currentValOf(p);
    const ro = isReadOnlyParam(p);
    const modified = !ro && p.propertyName in edits && !sameParamValue(edits[p.propertyName], baseValOf(p));
    const storedMeta = schema?.values[p.propertyName];
    const desc = descOfParam(p);
    const err = errors[p.propertyName];
    const isLinkedReadOnly = detectStructuredKind(p, effectiveDeviceType) === "linked_devices";

    return (
      <div
        key={p.propertyName}
        className="m-card"
        style={{
          marginBottom: 0,
          padding: "11px 12px",
          border: modified ? "1.5px solid var(--md-primary)" : undefined,
        }}
      >
        <div className="m-row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 8, marginBottom: desc ? 2 : 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <b style={{ fontSize: 13.5, lineHeight: 1.35, color: "var(--md-on-surface)" }}>{nameOfParam(p)}</b>
          </div>
          <div className="m-row" style={{ gap: 4, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {p.isPlatformOnly && !isLinkedReadOnly && <span className="m-chip" style={{ fontSize: 10, padding: "1px 6px" }}>仅存平台</span>}
            {modified && <span className="m-chip primary" style={{ fontSize: 10, padding: "1px 6px" }}>已修改</span>}
            {storedMeta?.deliveryStatus === 3 && <span className="m-chip err" style={{ fontSize: 10, padding: "1px 6px" }}>上次失败</span>}
          </div>
        </div>
        {desc && <div className="m-param-desc">{desc}</div>}

        <MobileParamEditor
          p={p}
          value={val}
          deviceType={effectiveDeviceType}
          disabled={writing}
          onChange={(nextVal) => handleFieldChange(p, nextVal)}
          onError={(msg) => setErrors((cur) => ({ ...cur, [p.propertyName]: msg }))}
        />

        {err && <div className="m-param-err">{err}</div>}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* 顶部快捷远程操作 */}
      <div className="m-card" style={{ marginBottom: 0, padding: 12 }}>
        <div className="m-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="m-btn m-btn-soft m-btn-sm"
            style={{ flex: 1 }}
            disabled={reading || !online}
            onClick={() => void handleReadFromDevice()}
          >
            <CloudDownload size={14} /> {reading ? "回读中…" : "回读设备"}
          </button>
          {ZONE_TYPES.has(effectiveDeviceType ?? 0) && roomId && (
            <button
              type="button"
              className="m-btn m-btn-soft m-btn-sm"
              style={{ flex: 1 }}
              disabled={reissuing || !layoutCfg}
              onClick={() => void handleReissueArea()}
            >
              <Send size={14} /> {reissuing ? "补发中…" : "补发区域"}
            </button>
          )}
          <button
            type="button"
            className="m-btn m-btn-sm"
            style={{ color: "var(--md-error, #dc2626)" }}
            onClick={() => setRestartConfirm((v) => !v)}
          >
            <Power size={14} /> 远程重启
          </button>
        </div>

        {restartConfirm && (
          <div
            className="m-info-banner"
            style={{ marginTop: 10, borderColor: "var(--md-error, #ef4444)", display: "flex", flexDirection: "column", gap: 8 }}
          >
            <div className="m-row" style={{ gap: 6, fontWeight: 600, color: "var(--md-error, #dc2626)" }}>
              <AlertTriangle size={15} /> 确认远程重启雷达 {sn}？
            </div>
            <div className="small muted">重启期间监测会短时中断约 20 秒，请避开紧急看护时段。</div>
            <div className="m-row" style={{ gap: 8 }}>
              <button type="button" className="m-btn m-btn-sm" style={{ flex: 1 }} onClick={() => setRestartConfirm(false)}>
                取消
              </button>
              <button
                type="button"
                className="m-btn m-btn-danger m-btn-sm"
                style={{ flex: 1 }}
                disabled={restarting}
                onClick={() => void handleConfirmRestart()}
              >
                {restarting ? "重启中…" : "确认重启"}
              </button>
            </div>
          </div>
        )}

        {lastAckText && (
          <div className="m-row small" style={{ gap: 6, marginTop: 8, color: "var(--md-ok-fg, #047857)" }}>
            <CheckCircle2 size={14} style={{ flexShrink: 0 }} /> <span>{lastAckText}</span>
          </div>
        )}
      </div>

      {/* 常用参数 / 全部参数切换与搜索 */}
      <div className="m-row" style={{ gap: 8 }}>
        <div className="m-seg m-seg-sm" style={{ width: 164, flexShrink: 0 }}>
          <button type="button" className={`m-seg-btn${scope === "common" ? " active" : ""}`} onClick={() => setScope("common")}>
            常用参数
          </button>
          <button type="button" className={`m-seg-btn${scope === "all" ? " active" : ""}`} onClick={() => setScope("all")}>
            全部 ({totalCount})
          </button>
        </div>
        <div style={{ position: "relative", flex: 1 }}>
          <Search size={13} color="var(--md-on-surface-variant)" style={{ position: "absolute", left: 10, top: 11 }} />
          <input
            className="m-input"
            style={{ height: 34, paddingLeft: 28, fontSize: 12 }}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索参数名称或功能说明"
          />
        </div>
      </div>

      {/* 全部参数模式下展示分类筛选胶囊 */}
      {scope === "all" && categories.length > 0 && (
        <div className="m-filter-row" style={{ marginBottom: 0 }}>
          <button
            type="button"
            className={`m-filter-pill${activeCategory === "__all__" ? " active" : ""}`}
            onClick={() => setActiveCategory("__all__")}
          >
            全部分类
          </button>
          {categories.map((cat) => {
            const modCount = modifiedCountInCategory(cat.items);
            return (
              <button
                key={cat.code}
                type="button"
                className={`m-filter-pill${activeCategory === cat.code ? " active" : ""}`}
                onClick={() => setActiveCategory(cat.code)}
                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
              >
                <span>{cat.label} ({cat.items.length})</span>
                {modCount > 0 && (
                  <span
                    aria-hidden="true"
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: activeCategory === cat.code ? "#ffffff" : "var(--md-primary)",
                    }}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 参数列表主体 */}
      {loading ? (
        <div className="m-card small muted" style={{ textAlign: "center", padding: 24 }}>
          正在读取设备参数设置…
        </div>
      ) : scope === "common" ? (
        visibleCommonProps.length === 0 ? (
          <div className="m-card small muted" style={{ textAlign: "center", padding: 24 }}>
            未找到匹配的常用参数
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {visibleCommonProps.map(renderParamCard)}
          </div>
        )
      ) : visibleCategories.length === 0 ? (
        <div className="m-card small muted" style={{ textAlign: "center", padding: 24 }}>
          未找到匹配的参数分类或设置项
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {visibleCategories.map((cat) => (
            <section key={cat.code} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="m-param-section-head">
                <div style={{ minWidth: 0 }}>
                  <b>{cat.label}</b>
                  {cat.desc && <small>{cat.desc}</small>}
                </div>
                <span className="m-chip" style={{ fontSize: 10.5, padding: "1px 7px" }}>
                  {cat.items.length} 项
                </span>
              </div>

              {cat.allReadOnly ? (
                <div className="m-param-kv-card">
                  {cat.items.map((p) => (
                    <div key={p.propertyName} className="m-param-kv-row">
                      <span className="m-param-kv-key">{nameOfParam(p)}</span>
                      <span className="m-param-kv-val">{formatParamValue(p, currentValOf(p), effectiveDeviceType)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                cat.items.map(renderParamCard)
              )}
            </section>
          ))}
        </div>
      )}

      {/* 吸底修改提交条 */}
      {changedProps.length > 0 && (
        <div
          className="m-card"
          style={{
            marginBottom: 0,
            padding: 10,
            position: "sticky",
            bottom: 8,
            zIndex: 5,
            boxShadow: "0 6px 20px rgba(15, 23, 32, 0.14)",
          }}
        >
          <div className="small muted" style={{ marginBottom: 6, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            已修改 {changedProps.length} 项：{changedProps.map(nameOfParam).join("、")}
          </div>
          <div className="m-row" style={{ gap: 8 }}>
            <button
              type="button"
              className="m-btn m-btn-sm"
              disabled={writing}
              onClick={() => {
                setEdits({});
                setErrors({});
              }}
            >
              <RotateCcw size={14} /> 撤销
            </button>
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              style={{ flex: 1 }}
              disabled={writing}
              onClick={() => void handleWriteChanged()}
            >
              <CloudUpload size={14} />
              {writing
                ? "正在下发等待确认…"
                : changedProps.every((p) => p.isPlatformOnly)
                  ? `保存 ${changedProps.length} 项修改`
                  : `下发 ${changedProps.length} 项修改到设备`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

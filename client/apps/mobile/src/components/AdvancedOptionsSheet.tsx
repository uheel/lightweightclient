import { useState } from "react";
import { Check } from "lucide-react";
import { WORKING_TYPE } from "@radar/setup/api/device";
import type { MasterOption } from "@radar/setup/api/master";
import { CHECKOUT_REASONS } from "@radar/setup/api/member";
import type { LayoutRange } from "@radar/setup/api/scene";
import { getDeviceSceneProfile } from "@radar/setup/scenes/catalog";
import { maxMinutes } from "@radar/setup/scenes/plan";
import { checkRecipeCompatibility, recipesForDeviceType, supportsLeaveDelay } from "@radar/setup/scenes/synthesizer";
import type { AlarmSelection, CallSetupConfig, MemberSetupConfig } from "@radar/setup/setup/engine";
import { SCENE_PRESETS, type ScenePresetKey } from "@radar/setup/setup/presets";
import { SelectField } from "./OptionPickerSheet";
import { useToast } from "./Toast";

export function AdvancedOptionsContent({
  preset,
  activeType,
  workingType,
  zones,
  alarms,
  onAlarmsChange,
  removeDisabledAlarms,
  onRemoveDisabledAlarmsChange,
  configSyncStatus,
  otherSceneNames,
  callable,
  masters,
  callCfg,
  onCallCfgChange,
  memberCfg,
  onMemberCfgChange,
  existingResident,
  existingBedName,
  onCheckOutResident,
  onReplaceResident,
}: {
  preset: ScenePresetKey;
  activeType: number;
  workingType?: number;
  zones?: LayoutRange[];
  alarms: AlarmSelection[];
  onAlarmsChange: (next: AlarmSelection[]) => void;
  removeDisabledAlarms?: boolean;
  onRemoveDisabledAlarmsChange?: (next: boolean) => void;
  configSyncStatus?: "idle" | "loading" | "synced";
  otherSceneNames?: string[];
  callable: boolean;
  masters: MasterOption[];
  callCfg: CallSetupConfig;
  onCallCfgChange: (next: CallSetupConfig) => void;
  memberCfg: MemberSetupConfig;
  onMemberCfgChange: (next: MemberSetupConfig) => void;
  existingResident?: string;
  existingBedName?: string;
  onCheckOutResident?: (opts: { reason: number; description?: string }) => Promise<void>;
  onReplaceResident?: (opts: { reason: number; description?: string; newName: string; newPhone: string }) => Promise<void>;
}) {
  const toast = useToast();
  const [resAction, setResAction] = useState<"none" | "checkout" | "replace">("none");
  const [outReason, setOutReason] = useState<number>(CHECKOUT_REASONS[0]?.value ?? 1);
  const [outDesc, setOutDesc] = useState("");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [resBusy, setResBusy] = useState(false);

  async function submitCheckOut() {
    if (!onCheckOutResident) return;
    setResBusy(true);
    try {
      await onCheckOutResident({ reason: outReason, description: outDesc.trim() || undefined });
      setResAction("none");
      setOutDesc("");
    } catch (e) {
      toast(`退住失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setResBusy(false);
    }
  }

  async function submitReplace() {
    if (!onReplaceResident) return;
    const cleanName = newName.trim();
    const cleanPhone = newPhone.trim().replace(/[\s-]/g, "");
    if (!cleanName) return toast("请输入新长者姓名", "warn");
    if (!/^1[3-9]\d{9}$/.test(cleanPhone)) return toast("请输入有效的 11 位手机号", "warn");
    setResBusy(true);
    try {
      await onReplaceResident({
        reason: outReason,
        description: outDesc.trim() || undefined,
        newName: cleanName,
        newPhone: cleanPhone,
      });
      setResAction("none");
      setOutDesc("");
      setNewName("");
      setNewPhone("");
    } catch (e) {
      toast(`更换失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setResBusy(false);
    }
  }

  const is13 = activeType === 13;
  const supportsArea = getDeviceSceneProfile(activeType).supportsArea;
  const hasBedZone = !!zones?.some((z) => z.type === 5);
  const existingIds = new Set(alarms.map((a) => a.item.recipeId));
  const extraRecipes = recipesForDeviceType(activeType)
    .filter((r) => !existingIds.has(r.id))
    .map((r) => ({
      recipe: r,
      compat: checkRecipeCompatibility(r, {
        deviceType: activeType,
        workingType: supportsArea ? workingType : undefined,
        zones: supportsArea ? zones : undefined,
        areaMode: "auto",
      }),
    }))
    .sort((a, b) => Number(b.compat.ok) - Number(a.compat.ok));

  return (
    <div>
      {/* 1. 告警套餐（免模板合成 + 可自由追加） */}
      <div className="m-label" style={{ marginBottom: 6 }}>
        <span>1. 告警规则（按「{SCENE_PRESETS[preset].title}」推荐）</span>
        {configSyncStatus === "loading" && <span className="small muted">正在读取设备配置…</span>}
        {configSyncStatus === "synced" && <span className="small" style={{ color: "var(--md-ok-fg)" }}>已同步设备当前配置</span>}
      </div>
      {supportsArea && (workingType !== undefined || zones !== undefined) && (
        <div className="m-row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
          {workingType !== undefined && (
            <span className={`m-chip ${workingType === 15 ? "primary" : ""}`}>
              模式：{WORKING_TYPE[workingType] ?? workingType}
            </span>
          )}
          {zones !== undefined && (
            <span className={`m-chip ${hasBedZone ? "ok" : ""}`}>
              {hasBedZone ? "已有监护床" : "无监护床"}
            </span>
          )}
        </div>
      )}
      {otherSceneNames && otherSceneNames.length > 0 && (
        <div className="m-info-banner" style={{ marginBottom: 8 }}>
          设备上另有 {otherSceneNames.length} 条自定义告警：{otherSceneNames.join("、")}（下发时自动保留）
        </div>
      )}
      <div className="m-card" style={{ padding: "4px 12px", marginBottom: 12 }}>
        {alarms.map((a, idx) => {
          const compat = checkRecipeCompatibility(a.item.recipeId, {
            deviceType: activeType,
            workingType: supportsArea ? workingType : undefined,
            zones: supportsArea ? zones : undefined,
            areaMode: "auto",
          });
          const supported = compat.ok;
          const rowDisabled = !a.enabled && !supported;
          const incompatWhileOn = a.enabled && !supported;
          const isLeave = a.item.leaveDelay !== undefined;
          const isStay = a.item.duration !== undefined;
          const delaySupported = isLeave ? supportsLeaveDelay(activeType) : true;
          const enabled = a.enabled && supported;
          return (
            <div
              key={a.item.label}
              className="m-list-item"
              style={{ flexDirection: "column", alignItems: "stretch", gap: 6, opacity: rowDisabled ? 0.56 : 1 }}
            >
              <div className="m-row" style={{ justifyContent: "space-between", gap: 8 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="m-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <b style={{ fontSize: 13 }}>{a.item.label}</b>
                    {!supported && (
                      <span className={`m-chip ${incompatWhileOn ? "warn" : ""}`}>
                        {incompatWhileOn ? `不生效 · ${compat.shortTag ?? "模式/区域不符"}` : (compat.shortTag ?? "暂不可用")}
                      </span>
                    )}
                  </div>
                  <div className="small muted" style={incompatWhileOn ? { color: "var(--md-warn-fg)" } : undefined}>
                    {!supported
                      ? compat.reason
                      : `${a.item.desc}${isLeave && !delaySupported ? "（13 型固定立即告警）" : ""}`}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={rowDisabled}
                  className={`m-switch${a.enabled ? " on" : ""}`}
                  style={{ opacity: rowDisabled ? 0.4 : 1, flexShrink: 0 }}
                  onClick={() => {
                    if (!a.enabled && !supported) {
                      toast(compat.reason || "当前模式或区域不支持此告警", "warn");
                      return;
                    }
                    onAlarmsChange(alarms.map((x, i) => (i === idx ? { ...x, enabled: !x.enabled } : x)));
                  }}
                  aria-label={a.item.label}
                />
              </div>

              {enabled && (isLeave && delaySupported || isStay || (callable && (callCfg.mode === "master" || callCfg.mode === "phone"))) && (
                <div className="m-row" style={{ justifyContent: "space-between", paddingTop: 2 }}>
                  {isLeave && delaySupported && (
                    <div className="m-row" style={{ gap: 6 }}>
                      <span className="small muted">延迟</span>
                      <div className="m-stepper-box" style={{ height: 32, width: 112 }}>
                        <button type="button" onClick={() => onAlarmsChange(alarms.map((x, i) => (i === idx ? { ...x, minutes: Math.max(0, (x.minutes ?? 0) - 1) } : x)))}>−</button>
                        <span>{a.minutes ?? 0}分</span>
                        <button type="button" onClick={() => onAlarmsChange(alarms.map((x, i) => (i === idx ? { ...x, minutes: Math.min(120, (x.minutes ?? 0) + 1) } : x)))}>+</button>
                      </div>
                    </div>
                  )}
                  {isStay && (
                    <div className="m-row" style={{ gap: 6 }}>
                      <span className="small muted">超过</span>
                      <div className="m-stepper-box" style={{ height: 32, width: 112 }}>
                        <button type="button" onClick={() => onAlarmsChange(alarms.map((x, i) => (i === idx ? { ...x, minutes: Math.max(1, (x.minutes ?? a.item.duration ?? 5) - 1) } : x)))}>−</button>
                        <span>{a.minutes ?? a.item.duration}分</span>
                        <button type="button" onClick={() => onAlarmsChange(alarms.map((x, i) => (i === idx ? { ...x, minutes: Math.min(maxMinutes(activeType), (x.minutes ?? a.item.duration ?? 5) + 1) } : x)))}>+</button>
                      </div>
                    </div>
                  )}
                  {callable && (callCfg.mode === "master" || callCfg.mode === "phone") && (
                    <label className="m-row small" style={{ gap: 5, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={!!a.callMaster}
                        onChange={(e) => onAlarmsChange(alarms.map((x, i) => (i === idx ? { ...x, callMaster: e.target.checked } : x)))}
                      />
                      同时呼叫
                    </label>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {removeDisabledAlarms !== undefined && onRemoveDisabledAlarmsChange && (
          <div className="m-list-item" style={{ paddingTop: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b style={{ fontSize: 13 }}>同步移除已关闭的旧告警</b>
              <div className="small muted">开启后，上方关闭的规则会从设备上删除（保留其他自定义告警）</div>
            </div>
            <button
              type="button"
              className={`m-switch${removeDisabledAlarms ? " on" : ""}`}
              onClick={() => onRemoveDisabledAlarmsChange(!removeDisabledAlarms)}
              aria-label="同步移除已关闭的旧告警"
            />
          </div>
        )}
      </div>
      {extraRecipes.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <SelectField
            title="追加更多自定义告警"
            zIndex={130}
            value=""
            placeholder="+ 追加更多告警（体征 / 夜间出没 / 滞留 / 语音等）"
            options={extraRecipes.map(({ recipe: r, compat }) => ({
              value: r.id,
              label: compat.ok ? `${r.name}（${r.category}）` : `${r.name}（${compat.shortTag ?? "不可用"}）`,
              sub: compat.ok ? r.desc : compat.reason,
              disabled: !compat.ok,
            }))}
            onChange={(id) => {
              const hit = extraRecipes.find((x) => x.recipe.id === id);
              if (!hit || !hit.compat.ok) return;
              const r = hit.recipe;
              onAlarmsChange([
                ...alarms,
                {
                  item: {
                    recipeId: r.id,
                    label: r.name,
                    names: [r.name, ...r.aliases],
                    desc: r.desc,
                    area: r.area?.kind === "bed" ? { kind: "bed" } : r.area?.kind === "space" ? { kind: "space", spaceType: r.area.spaceType, label: r.area.label } : undefined,
                    duration: r.stayDuration?.defaultMin,
                    leaveDelay: r.leaveDelay?.defaultMin,
                    timeRange: r.defaultTimeRange,
                    defaultOn: true,
                  },
                  enabled: true,
                  minutes: r.leaveDelay?.defaultMin ?? (r.stayDuration ? Math.min(r.stayDuration.defaultMin, maxMinutes(activeType)) : undefined),
                  timeRange: r.defaultTimeRange,
                },
              ]);
            }}
          />
        </div>
      )}

      {/* 2. 紧急通话 / TTS 语音留言 */}
      <div className="m-label" style={{ marginBottom: 8 }}>
        2. 紧急呼叫 / 电话提醒
      </div>
      <div className="m-card" style={{ marginBottom: 16 }}>
        {callable ? (
          <>
            <div className="m-seg" style={{ marginBottom: 10 }}>
              {[
                { v: "none" as const, l: "暂不配置" },
                { v: "master" as const, l: "呼叫主机" },
                { v: "phone" as const, l: "拨手机号" },
              ].map((o) => (
                <button
                  key={o.v}
                  type="button"
                  className={`m-seg-btn${callCfg.mode === o.v ? " active" : ""}`}
                  onClick={() =>
                    onCallCfgChange({
                      ...callCfg,
                      mode: o.v,
                      master: o.v === "master" ? callCfg.master ?? masters.find((m) => !!m.sipUserName) ?? masters[0] : undefined,
                    })
                  }
                >
                  {o.l}
                </button>
              ))}
            </div>
            {callCfg.mode === "master" && (
              <SelectField
                title="选择管理主机"
                zIndex={130}
                value={callCfg.master?.id ?? ""}
                placeholder="请选择管理主机"
                options={masters.map((m) => ({
                  value: m.id,
                  label: m.deviceName || m.sn,
                  sub: m.sipUserName ? `SIP ${m.sipUserName}` : "未启用 SIP",
                  disabled: !m.sipUserName,
                }))}
                onChange={(id) => onCallCfgChange({ ...callCfg, master: masters.find((m) => m.id === id) })}
              />
            )}
            {callCfg.mode === "phone" && (
              <input
                className="m-input mono"
                inputMode="tel"
                maxLength={11}
                value={callCfg.phone ?? ""}
                onChange={(e) => onCallCfgChange({ ...callCfg, phone: e.target.value })}
                placeholder="输入 11 位紧急联系手机号"
              />
            )}
          </>
        ) : is13 ? (
          <>
            <div className="m-seg" style={{ marginBottom: 10 }}>
              <button
                type="button"
                className={`m-seg-btn${callCfg.mode === "none" ? " active" : ""}`}
                onClick={() => onCallCfgChange({ ...callCfg, mode: "none" })}
              >
                暂不配置
              </button>
              <button
                type="button"
                className={`m-seg-btn${callCfg.mode === "tts" ? " active" : ""}`}
                onClick={() => onCallCfgChange({ ...callCfg, mode: "tts" })}
              >
                语音留言电话（TTS）
              </button>
            </div>
            {callCfg.mode === "tts" && (
              <input
                className="m-input mono"
                inputMode="tel"
                maxLength={11}
                value={callCfg.phone ?? ""}
                onChange={(e) => onCallCfgChange({ ...callCfg, phone: e.target.value })}
                placeholder="接收告警外呼的 11 位手机号"
              />
            )}
          </>
        ) : (
          <div className="small muted">当前雷达型号不支持语音通话，告警将直接推送到平台和客户端。</div>
        )}
      </div>

      {/* 3. 长者入住（可选） */}
      <div className="m-label" style={{ marginBottom: 8 }}>
        3. 长者入住与变更
      </div>
      <div className="m-card" style={{ marginBottom: 6 }}>
        {existingResident ? (
          <div>
            <div className="m-row" style={{ justifyContent: "space-between", gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <b style={{ fontSize: 13.5 }}>当前入住：{existingResident}</b>
                {existingBedName && <div className="small muted">{existingBedName}</div>}
              </div>
              {(onCheckOutResident || onReplaceResident) && (
                <div className="m-row" style={{ gap: 6, flexShrink: 0 }}>
                  {onCheckOutResident && (
                    <button
                      type="button"
                      className={`m-btn m-btn-sm${resAction === "checkout" ? " m-btn-danger-solid" : " m-btn-danger"}`}
                      disabled={resBusy}
                      onClick={() => setResAction((v) => (v === "checkout" ? "none" : "checkout"))}
                    >
                      退住
                    </button>
                  )}
                  {onReplaceResident && (
                    <button
                      type="button"
                      className={`m-btn m-btn-sm${resAction === "replace" ? " m-btn-primary" : " m-btn-soft"}`}
                      disabled={resBusy}
                      onClick={() => setResAction((v) => (v === "replace" ? "none" : "replace"))}
                    >
                      更换长者
                    </button>
                  )}
                </div>
              )}
            </div>

            {resAction !== "none" && (
              <div className="m-alert-process">
                <div className="m-label" style={{ marginBottom: 6 }}>
                  {resAction === "checkout" ? "原长者退住原因（同时解绑本房雷达关联）" : "原长者退住原因"}
                </div>
                <div className="m-alert-type-grid">
                  {CHECKOUT_REASONS.map((r) => {
                    const active = outReason === r.value;
                    return (
                      <button
                        key={r.value}
                        type="button"
                        aria-pressed={active}
                        className={`m-alert-type-btn${active ? " active" : ""}`}
                        onClick={() => setOutReason(r.value)}
                      >
                        {active && <Check size={13} strokeWidth={2.6} />}
                        <span>{r.label}</span>
                      </button>
                    );
                  })}
                </div>

                {resAction === "replace" && (
                  <div className="m-grid-2" style={{ marginBottom: 8 }}>
                    <input
                      className="m-input"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="新长者姓名"
                    />
                    <input
                      className="m-input mono"
                      inputMode="tel"
                      maxLength={11}
                      value={newPhone}
                      onChange={(e) => setNewPhone(e.target.value)}
                      placeholder="新长者 11 位手机号"
                    />
                  </div>
                )}

                <input
                  className="m-input"
                  style={{ height: 36, fontSize: 12.5, marginBottom: 8 }}
                  value={outDesc}
                  onChange={(e) => setOutDesc(e.target.value)}
                  placeholder="备注（选填）"
                />

                <div className="m-row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="m-btn m-btn-sm"
                    style={{ flex: 1 }}
                    disabled={resBusy}
                    onClick={() => setResAction("none")}
                  >
                    取消
                  </button>
                  {resAction === "checkout" ? (
                    <button
                      type="button"
                      className="m-btn m-btn-sm m-btn-danger-solid"
                      style={{ flex: 1.5 }}
                      disabled={resBusy}
                      onClick={() => void submitCheckOut()}
                    >
                      {resBusy ? "正在退住…" : "确认退住并解绑"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="m-btn m-btn-sm m-btn-primary"
                      style={{ flex: 1.5 }}
                      disabled={resBusy}
                      onClick={() => void submitReplace()}
                    >
                      {resBusy ? "正在更换…" : "确认更换长者"}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="m-row" style={{ justifyContent: "space-between", marginBottom: memberCfg.enabled ? 12 : 0 }}>
              <div>
                <b style={{ fontSize: 13 }}>录入长者并绑定床位</b>
                <div className="small muted">当前房间暂无入住长者</div>
              </div>
              <button
                type="button"
                className={`m-switch${memberCfg.enabled ? " on" : ""}`}
                onClick={() => onMemberCfgChange({ ...memberCfg, enabled: !memberCfg.enabled })}
                aria-label="录入长者"
              />
            </div>
            {memberCfg.enabled && (
              <div className="m-grid-2">
                <input
                  className="m-input"
                  value={memberCfg.realName}
                  onChange={(e) => onMemberCfgChange({ ...memberCfg, realName: e.target.value })}
                  placeholder="长者姓名"
                />
                <input
                  className="m-input mono"
                  inputMode="tel"
                  maxLength={11}
                  value={memberCfg.phoneNumber}
                  onChange={(e) => onMemberCfgChange({ ...memberCfg, phoneNumber: e.target.value })}
                  placeholder="11 位手机号"
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

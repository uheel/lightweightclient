import type { MasterOption } from "@radar/setup/api/master";
import { maxMinutes } from "@radar/setup/scenes/plan";
import { isRecipeSupported, recipesForDeviceType, supportsLeaveDelay } from "@radar/setup/scenes/synthesizer";
import type { AlarmSelection, CallSetupConfig, MemberSetupConfig } from "@radar/setup/setup/engine";
import { SCENE_PRESETS, type ScenePresetKey } from "@radar/setup/setup/presets";
import { SelectField } from "./OptionPickerSheet";

export function AdvancedOptionsContent({
  preset,
  activeType,
  alarms,
  onAlarmsChange,
  callable,
  masters,
  callCfg,
  onCallCfgChange,
  memberCfg,
  onMemberCfgChange,
  existingResident,
}: {
  preset: ScenePresetKey;
  activeType: number;
  alarms: AlarmSelection[];
  onAlarmsChange: (next: AlarmSelection[]) => void;
  callable: boolean;
  masters: MasterOption[];
  callCfg: CallSetupConfig;
  onCallCfgChange: (next: CallSetupConfig) => void;
  memberCfg: MemberSetupConfig;
  onMemberCfgChange: (next: MemberSetupConfig) => void;
  existingResident?: string;
}) {
  const is13 = activeType === 13;
  const existingIds = new Set(alarms.map((a) => a.item.recipeId));
  const extraRecipes = recipesForDeviceType(activeType).filter((r) => !existingIds.has(r.id));

  return (
    <div>
      {/* 1. 告警套餐（免模板合成 + 可自由追加） */}
      <div className="m-label" style={{ marginBottom: 8 }}>
        1. 告警规则（按「{SCENE_PRESETS[preset].title}」推荐 · 免模板）
      </div>
      <div className="m-card" style={{ padding: "4px 12px", marginBottom: 12 }}>
        {alarms.map((a, idx) => {
          const supported = isRecipeSupported(a.item.recipeId, activeType);
          const isLeave = a.item.leaveDelay !== undefined;
          const isStay = a.item.duration !== undefined;
          const delaySupported = isLeave ? supportsLeaveDelay(activeType) : true;
          const enabled = a.enabled && supported;
          return (
            <div key={a.item.label} className="m-list-item" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
              <div className="m-row" style={{ justifyContent: "space-between" }}>
                <div style={{ minWidth: 0 }}>
                  <b style={{ fontSize: 13 }}>
                    {a.item.label} {!supported && <span className="m-chip">此型号不支持</span>}
                  </b>
                  <div className="small muted">
                    {a.item.desc}
                    {isLeave && !delaySupported ? "（13 型固定立即告警）" : ""}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!supported}
                  className={`m-switch${enabled ? " on" : ""}`}
                  style={{ opacity: supported ? 1 : 0.4 }}
                  onClick={() => onAlarmsChange(alarms.map((x, i) => (i === idx ? { ...x, enabled: !x.enabled } : x)))}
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
      </div>
      {extraRecipes.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <SelectField
            title="追加更多自定义告警"
            zIndex={130}
            value=""
            placeholder="+ 追加更多告警（体征 / 夜间出没 / 滞留 / 语音等）"
            options={extraRecipes.map((r) => ({
              value: r.id,
              label: `${r.name}（${r.category}）`,
              sub: r.desc,
            }))}
            onChange={(id) => {
              const r = extraRecipes.find((x) => x.id === id);
              if (!r) return;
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
        3. 顺便办理长者入住（可选）
      </div>
      <div className="m-card" style={{ marginBottom: 6 }}>
        <div className="m-row" style={{ justifyContent: "space-between", marginBottom: memberCfg.enabled ? 12 : 0 }}>
          <div>
            <b style={{ fontSize: 13 }}>录入长者并绑定床位</b>
            {existingResident && <div className="small muted">该房间已有长者「{existingResident}」</div>}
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
      </div>
    </div>
  );
}

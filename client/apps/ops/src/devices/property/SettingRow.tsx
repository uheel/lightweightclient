import { useState } from "react";
import { Input, InputNumber, Select, Switch } from "antd";
import type { PropertyDef, StoredProperty } from "../../api/device";
import { structuredFor, type PlanCtx } from "../propertyEditors";
import { descOf, format, nameOf, readOnly, rowState, same, SECRET, type Delivery, type DeviceValue } from "./helpers";

export function SettingRow({
  p,
  value,
  rev,
  modified,
  error,
  dev,
  stored,
  delivery,
  missing,
  typeCode,
  ctx,
  sn,
  disabled,
  onChange,
  onError,
  setOther,
  setPlan,
}: {
  p: PropertyDef;
  value: unknown;
  rev: number;
  modified: boolean;
  error?: string;
  dev?: DeviceValue;
  stored?: StoredProperty;
  delivery?: Delivery;
  missing: boolean;
  typeCode?: number;
  ctx: Record<string, unknown>;
  sn: string;
  disabled: boolean;
  onChange: (v: unknown) => void;
  onError: (err?: string) => void;
  setOther?: (name: string, v: unknown) => void;
  setPlan?: (p: Partial<PlanCtx>) => void;
}) {
  const st = structuredFor(p, typeCode);
  // 设备上的值和读取前的平台记录不一样：有人在别处改过，或者上次下发没生效
  const differs = dev?.how === "read" && dev.before !== undefined && !same(dev.value, dev.before) && `平台记录是 ${format(p, dev.before, typeCode)}，与设备不一致`;
  const state = rowState({ modified, error, dev, stored, delivery, missing, differs });
  const record = stored?.deliveryAt ? `平台记录：${stored.deliveryAt.slice(0, 16)}${stored.deliveryByUserName ? `，${stored.deliveryByUserName}` : ""}` : undefined;
  const desc = descOf(p);
  const ro = readOnly(p);

  const head = (
    <div className="pp-name">
      <span>
        {nameOf(p)}
        {p.isPlatformOnly && <em>只存在平台</em>}
      </span>
      {desc && <small>{desc}</small>}
    </div>
  );
  const status = state && (
    <span className={`pp-state ${state.cls}`} title={record}>
      {state.text}
    </span>
  );

  if (st?.wide)
    return (
      <div className={`pp-row wide${modified ? " modified" : ""}`} data-spot={p.propertyName}>
        <div className="pp-row-head">
          {head}
          {status}
        </div>
        <st.Editor key={rev} value={value} onChange={onChange} onError={onError} disabled={disabled || ro} ctx={ctx} sn={sn} setOther={setOther} setPlan={setPlan} />
      </div>
    );

  return (
    <div className={`pp-row${modified ? " modified" : ""}`} data-spot={p.propertyName}>
      {head}
      <div className="pp-control">
        {st ? (
          <st.Editor key={rev} value={value} onChange={onChange} onError={onError} disabled={disabled || ro} ctx={ctx} sn={sn} setOther={setOther} setPlan={setPlan} />
        ) : (
          <PrimitiveEditor key={`${p.propertyName}:${rev}`} p={p} value={value} disabled={disabled} onChange={onChange} onError={onError} />
        )}
        {status}
      </div>
    </div>
  );
}

const isNum = (t: number) => t >= 2 && t <= 6;

function PrimitiveEditor({
  p,
  value,
  disabled,
  onChange,
  onError,
}: {
  p: PropertyDef;
  value: unknown;
  disabled: boolean;
  onChange: (v: unknown) => void;
  onError: (err?: string) => void;
}) {
  const fp = p.fieldProps ?? {};
  if (readOnly(p)) {
    const text = format(p, value);
    return (
      <span className={`prop-readonly${typeof value === "object" && value ? " mono" : ""}`} title={p.displayType === 8 ? "音频文件在平台网页端配置" : undefined}>
        {p.displayType === 8 ? (value ? "已配置音频" : "—") : text}
      </span>
    );
  }
  if (p.displayType === 5 || p.dataType === 7) {
    const on = fp.openValue ?? (p.dataType === 7 ? true : 1);
    const off = fp.closeValue ?? (p.dataType === 7 ? false : 0);
    return (
      <Switch
        size="small"
        disabled={disabled}
        checked={same(value, on)}
        onChange={(c) => onChange(c ? on : off)}
      />
    );
  }
  if (p.displayType === 7 && fp.options?.length && fp.multiple) {
    const list = Array.isArray(value) ? [...new Set(value as (string | number)[])] : [];
    return (
      <Select
        size="small"
        mode="multiple"
        disabled={disabled}
        value={list}
        onChange={(v: (string | number)[]) => onChange(v)}
        options={fp.options.map((o) => ({ label: o.label, value: o.value }))}
        placeholder="都不选表示不上报"
        style={{ width: "100%", maxWidth: 360 }}
      />
    );
  }
  if (p.displayType === 7 && fp.options?.length) {
    return (
      <Select
        size="small"
        disabled={disabled}
        value={value as string | number | undefined}
        onChange={onChange}
        options={fp.options.map((o) => ({ label: o.label, value: o.value }))}
        style={{ width: 200 }}
        allowClear={!p.isRequired}
      />
    );
  }
  if (isNum(p.dataType) && (p.displayType === 4 || p.displayType === 0 || p.displayType === 2)) {
    return (
      <InputNumber
        size="small"
        disabled={disabled}
        value={typeof value === "number" ? value : value === undefined || value === null || value === "" ? null : Number(value)}
        min={fp.min}
        max={fp.max}
        precision={p.dataType === 5 || p.dataType === 6 ? undefined : 0}
        suffix={p.unit || undefined}
        placeholder={fp.min !== undefined && fp.max !== undefined ? `${fp.min}–${fp.max}` : undefined}
        onChange={(v) => onChange(v ?? undefined)}
        style={{ width: 140 }}
      />
    );
  }
  if (p.dataType === 8 || p.dataType === 9) return <JsonEditor value={value} disabled={disabled} onChange={onChange} onError={onError} />;
  const Comp = SECRET.test(p.propertyName) ? Input.Password : Input;
  if (p.displayType === 3)
    return (
      <Input.TextArea
        size="small"
        disabled={disabled}
        value={value === undefined || value === null ? "" : String(value)}
        autoSize={{ minRows: 1, maxRows: 5 }}
        maxLength={fp.maxLength}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  return (
    <Comp
      size="small"
      disabled={disabled}
      value={value === undefined || value === null ? "" : String(value)}
      maxLength={fp.maxLength}
      onChange={(e) => onChange(e.target.value)}
      style={{ maxWidth: 320 }}
    />
  );
}

/** 数组 / JSON 属性：按 JSON 文本编辑，解析不了时不更新值并提示 */
function JsonEditor({ value, disabled, onChange, onError }: { value: unknown; disabled: boolean; onChange: (v: unknown) => void; onError: (err?: string) => void }) {
  const [text, setText] = useState(() => (value === undefined ? "" : JSON.stringify(value)));
  return (
    <Input.TextArea
      size="small"
      className="mono"
      disabled={disabled}
      value={text}
      autoSize={{ minRows: 1, maxRows: 6 }}
      placeholder="JSON，例如 [1, 2, 3]"
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        if (!t.trim()) {
          onError(undefined);
          onChange(undefined);
          return;
        }
        try {
          onChange(JSON.parse(t));
          onError(undefined);
        } catch {
          onError("不是有效的 JSON");
        }
      }}
    />
  );
}

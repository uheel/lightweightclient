import type { ReactNode } from "react";
import { InputNumber, Select, Switch, Tooltip } from "antd";
import { QuestionCircleOutlined } from "@ant-design/icons";
import type { CanvasRoom } from "../ZoneCanvas";

/**
 * 数组 / JSON 类属性的结构化编辑器公共基础类型与定长数组（tuple）构建器。
 */

export interface StructuredProps {
  value: unknown;
  onChange: (v: unknown) => void;
  onError: (err?: string) => void;
  disabled: boolean;
  /** 当前所有属性的值（区域画布要用安装配置） */
  ctx: Record<string, unknown>;
  sn: string;
  /** 改另一项属性（区域画布上拖监测范围时改安装配置） */
  setOther?: (name: string, v: unknown) => void;
  /** 改房间布置里的朝向 / 雷达位置（顶装、侧装互换时用），下发成功后写回房间布置 */
  setPlan?: (p: Partial<PlanCtx>) => void;
}

/** ctx 里放房间布置信息的键（不是设备属性），见 PropertyTab 的 plan */
export const PLAN_CTX = "__plan";

export interface PlanCtx {
  /** 房间布置里这台雷达的朝向（1 上 2 右 3 下 4 左） */
  facing?: number;
  /** 房间外框（cm）和雷达在房间里的位置；带上布置元素时区域画布在下面画出家具 */
  room?: CanvasRoom;
  deviceType?: number;
  /** 这次改了顶装 / 侧装：给用户的提示 */
  mountNotes?: string[];
  /** 房间布置里各区域的名字和空间区域类型，按区域编号；设备不存这些，下发区域后跟着写回布置 */
  zones?: Record<number, ZoneMeta>;
  /** 设备绑定了房间（区分"没绑房间"和"绑了但布置里没有它"，拖不动雷达时给原因） */
  roomBound?: boolean;
}

export interface ZoneMeta {
  text?: string;
  spaceType?: number;
}

export interface Structured {
  /** 编辑器占满整行（属性名、状态放在上面一行） */
  wide: boolean;
  Editor: (p: StructuredProps) => ReactNode;
  /** 一行可读的摘要 */
  summary: (v: unknown) => string;
  /** 改了哪几项（确认框里逐项列出） */
  diff?: (a: unknown, b: unknown) => string[];
}

/** 值可能是数组，也可能是 JSON 字符串（平台有的记录存成了 "[-50,50,70,500]"） */
export function toArray(v: unknown): unknown[] | undefined {
  let x = v;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x);
    } catch {
      return undefined;
    }
  }
  return Array.isArray(x) ? x : undefined;
}

export const num = (x: unknown, def: number) => {
  const n = Number(x);
  return x === null || x === undefined || x === "" || !Number.isFinite(n) ? def : n;
};

/** 秒数写成"1 分 40 秒" */
export function duration(sec: number) {
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
  const h = Math.floor(m / 60);
  return `${h} 小时${m % 60 ? ` ${m % 60} 分` : ""}`;
}

export const pad = (n: number) => String(n).padStart(2, "0");

export function Label({ text, help }: { text: string; help?: string }) {
  return (
    <span className="st-label">
      {text}
      {help && (
        <Tooltip title={help}>
          <QuestionCircleOutlined />
        </Tooltip>
      )}
    </span>
  );
}

// ---------- 定长数字数组：每一位一个字段 ----------

export interface Field {
  label: string;
  help?: string;
  kind?: "number" | "switch" | "select";
  /** 原始值的范围 */
  min?: number;
  max?: number;
  /** 显示值 = 原始值 / scale（例如原始单位分米、显示米时 scale = 10；原始单位 10 秒、显示秒时 scale = 0.1） */
  scale?: number;
  unit?: string;
  /** 显示值的小数位 */
  precision?: number;
  step?: number;
  def: number;
  options?: { value: number; label: string }[];
  /** 依赖其他位时禁用（例如坐地告警开着时姿态检测必须开） */
  lockedBy?: (v: number[]) => string | undefined;
  /** 显示值后面的补充说明 */
  hint?: (raw: number) => string | undefined;
  /** 从新的一行开始（把相关的几项排在同一行） */
  newRow?: boolean;
}

/** 一行设置：左边是名称和说明，右边是一句话，数字是字段下标（例如 ["低于", 2, "或高于", 0, "次/分钟时告警"]） */
export interface Line {
  label: string;
  desc?: string;
  parts: (number | string)[];
}

export interface TupleSpec {
  fields: Field[];
  /** 按句子排的布局；不填时每个字段一行 */
  lines?: Line[];
  /** 显示顺序（数组下标），不填按原顺序 */
  order?: number[];
  /** 允许的数组长度：旧固件位数少时只显示前几位，写回时保持原长度 */
  lengths?: number[];
  /** 原始值 → 字段值（不填时一位对一个字段） */
  decode?: (raw: unknown[] | undefined) => number[];
  encode?: (v: number[]) => unknown;
  /** 改了一位之后联动修正其他位 */
  fix?: (v: number[]) => number[];
  check?: (v: number[]) => string | undefined;
  note?: string;
}

export const seconds10: Pick<Field, "scale" | "unit" | "step" | "precision" | "hint"> = {
  scale: 0.1,
  unit: "秒",
  step: 10,
  precision: 0,
  hint: (raw) => (raw * 10 >= 60 ? duration(raw * 10) : undefined),
};

export function fieldText(f: Field, raw: number) {
  if (f.kind === "switch") return raw ? "开" : "关";
  if (f.kind === "select") return f.options?.find((o) => o.value === raw)?.label ?? String(raw);
  const shown = f.scale ? +(raw / f.scale).toFixed(f.precision ?? 1) : raw;
  return `${shown}${f.unit ? ` ${f.unit}` : ""}`;
}

export function withUnknown(options: { value: number; label: string }[], v: number) {
  return options.some((o) => o.value === v) ? options : [...options, { value: v, label: `未知（${v}）` }];
}

export function tuple(spec: TupleSpec): Structured {
  const read = (v: unknown) => {
    const raw = toArray(v);
    if (spec.decode) return { vals: spec.decode(raw), fields: spec.fields };
    const n = raw && spec.lengths?.includes(raw.length) ? raw.length : spec.fields.length;
    const fields = spec.fields.slice(0, n);
    return { vals: fields.map((f, i) => num(raw?.[i], f.def)), fields };
  };
  const write = (v: number[]) => (spec.encode ? spec.encode(v) : v);
  const indexes = (fields: Field[]) => (spec.order ?? fields.map((_, i) => i)).filter((i) => i < fields.length);

  return {
    wide: true,
    summary: (v) => {
      if (v === undefined || v === null || v === "") return "—";
      const { vals, fields } = read(v);
      return indexes(fields)
        .map((i) => `${fields[i].label} ${fieldText(fields[i], vals[i])}`)
        .join("，");
    },
    diff: (a, b) => {
      const x = read(a);
      const y = read(b);
      return indexes(y.fields)
        .filter((i) => x.vals[i] !== y.vals[i])
        .map((i) => `${y.fields[i].label}：${x.fields[i] ? fieldText(x.fields[i], x.vals[i]) : "—"} → ${fieldText(y.fields[i], y.vals[i])}`);
    },
    Editor: ({ value, onChange, onError, disabled }) => {
      const { vals, fields } = read(value);
      const set = (i: number, raw: number) => {
        let next = [...vals];
        next[i] = raw;
        if (spec.fix) next = spec.fix(next);
        onError(spec.check?.(next));
        onChange(write(next));
      };
      const err = spec.check?.(vals);
      const raw = toArray(value);
      const empty = !raw || raw.length === 0;
      const lines: Line[] = (
        spec.lines ?? indexes(fields).map((i) => ({ label: fields[i].label, desc: fields[i].help, parts: fields[i].unit ? [i, fields[i].unit!] : [i] }))
      ).filter((l) => l.parts.every((x) => typeof x === "string" || x < fields.length));

      const control = (i: number) => {
        const f = fields[i];
        const v = vals[i];
        if (f.kind === "switch") {
          const locked = f.lockedBy?.(vals);
          return (
            <Tooltip key={i} title={locked}>
              <Switch size="small" checked={!!v} disabled={disabled || !!locked} onChange={(c) => set(i, c ? 1 : 0)} />
            </Tooltip>
          );
        }
        if (f.kind === "select")
          return <Select key={i} size="small" value={v} disabled={disabled} onChange={(x: number) => set(i, x)} options={withUnknown(f.options ?? [], v)} popupMatchSelectWidth={false} style={{ minWidth: 112 }} />;
        const k = f.scale ?? 1;
        return (
          <span key={i} className="pp-num">
            <InputNumber
              size="small"
              value={+(v / k).toFixed(f.precision ?? (k === 1 ? 0 : 1))}
              min={f.min !== undefined ? f.min / k : undefined}
              max={f.max !== undefined ? f.max / k : undefined}
              step={f.step ?? (k > 1 ? 0.1 : 1)}
              precision={f.precision ?? (k === 1 ? 0 : 1)}
              disabled={disabled}
              controls={false}
              onChange={(x) => x !== null && set(i, Math.round(Number(x) * k))}
            />
          </span>
        );
      };
      // 换算提示（例如 100 秒 = 1 分 40 秒）放在句子最后，不打断"数字 + 单位"
      const hints = (l: Line) =>
        l.parts
          .filter((x): x is number => typeof x === "number" && (fields[x].kind ?? "number") === "number")
          .map((i) => fields[i].hint?.(vals[i]))
          .filter(Boolean)
          .join("，");

      return (
        <div className={`pp-lines${empty ? " empty" : ""}`}>
          {empty && <p className="pp-note warn">设备上还没有这一项的值，下面是默认值；改过并下发后才会写入设备。</p>}
          {lines.map((l) => (
            <div key={l.label} className="pp-line">
              <div className="pp-line-text">
                <span>{l.label}</span>
                {l.desc && <small>{l.desc}</small>}
              </div>
              <div className="pp-sentence">
                {l.parts.map((x, j) => (typeof x === "number" ? control(x) : <span key={j}>{x}</span>))}
                {hints(l) && <em className="pp-hint">约 {hints(l)}</em>}
              </div>
            </div>
          ))}
          {spec.note && <p className="pp-note">{spec.note}</p>}
          {spec.lengths && fields.length < spec.fields.length && <p className="pp-note">这台设备的固件只支持上面几项，其余设置需要升级固件。</p>}
          {err && <p className="pp-note err">{err}</p>}
        </div>
      );
    },
  };
}

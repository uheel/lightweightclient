import { Button, Select } from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import type { Dayjs } from "dayjs";
import { PlatformDatePicker, wallFromString } from "@radar/core";
import type { PropertyDef } from "../../api/device";
import { num, pad, toArray, type Structured } from "./shared";

// ---------- 时区 ----------

const TZ: [number, string][] = [
  [-720, "贝克岛、豪兰岛"],
  [-660, "美属萨摩亚、纽埃"],
  [-600, "美国夏威夷、法属波利尼西亚"],
  [-570, "法属波利尼西亚马克萨斯群岛"],
  [-540, "美国阿拉斯加"],
  [-480, "美国和加拿大西部"],
  [-420, "美国和加拿大山区"],
  [-360, "美国和加拿大中部、墨西哥"],
  [-300, "美国和加拿大东部、哥伦比亚、秘鲁"],
  [-240, "加拿大大西洋地区、委内瑞拉、玻利维亚"],
  [-210, "加拿大纽芬兰"],
  [-180, "巴西、阿根廷、乌拉圭、智利"],
  [-120, "巴西费尔南多迪诺罗尼亚群岛"],
  [-60, "葡萄牙亚速尔群岛、佛得角"],
  [0, "英国、葡萄牙、爱尔兰、冰岛"],
  [60, "法国、德国、意大利、西班牙、波兰"],
  [120, "芬兰、希腊、埃及、南非、以色列"],
  [180, "俄罗斯莫斯科、土耳其、沙特阿拉伯"],
  [210, "伊朗"],
  [240, "阿联酋、阿曼、格鲁吉亚"],
  [270, "阿富汗"],
  [300, "巴基斯坦、乌兹别克斯坦、哈萨克斯坦"],
  [330, "印度、斯里兰卡"],
  [345, "尼泊尔"],
  [360, "孟加拉国、不丹、吉尔吉斯斯坦"],
  [390, "缅甸"],
  [420, "泰国、越南、柬埔寨、印度尼西亚西部"],
  [480, "中国、新加坡、马来西亚、菲律宾"],
  [525, "澳大利亚尤克拉"],
  [540, "日本、韩国"],
  [570, "澳大利亚中部"],
  [600, "澳大利亚东部、关岛"],
  [630, "澳大利亚豪勋爵岛"],
  [660, "所罗门群岛、新喀里多尼亚"],
  [720, "新西兰、斐济"],
  [765, "新西兰查塔姆群岛"],
  [780, "萨摩亚、汤加"],
  [825, "新西兰查塔姆群岛夏令时"],
  [840, "基里巴斯莱恩群岛"],
];
const utc = (m: number) => `UTC${m >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(m) / 60))}:${pad(Math.abs(m) % 60)}`;
const tzLabel = (m: number) => `${utc(m)} ${TZ.find((t) => t[0] === m)?.[1] ?? ""}`.trim();

/** 时区：设备存的是相对 UTC 的分钟数，不会自动切换夏令时 */
export const TZ_OFFSET: Structured = {
  wide: false,
  summary: (v) => (v === undefined || v === null || v === "" ? "—" : tzLabel(num(v, 0))),
  Editor: ({ value, onChange, disabled }) => {
    const v = value === undefined || value === null || value === "" ? undefined : num(value, 0);
    const opts = TZ.map(([m, r]) => ({ value: m, label: `${utc(m)} · ${r}` }));
    if (v !== undefined && !TZ.some((t) => t[0] === v)) opts.push({ value: v, label: `${utc(v)} · 自定义` });
    return (
      <Select
        size="small"
        showSearch
        optionFilterProp="label"
        disabled={disabled}
        value={v}
        placeholder="选择时区"
        options={opts}
        onChange={onChange}
        popupMatchSelectWidth={false}
        style={{ width: 320, maxWidth: "100%" }}
      />
    );
  },
};

// ---------- 时间 / 时间段 ----------

/** 一段时间：[时, 分]～[时, 分]（可跨零点） */
type Range = [[number, number], [number, number]];

/** 时间段属性：AIO 是 ["08:00-20:00", …]，Ultra / slim 是扁平的 [时,分,时,分, …] */
function readRanges(v: unknown, flat: boolean): Range[] {
  const raw = toArray(v) ?? [];
  if (flat) {
    const n = raw.map((x) => num(x, 0));
    const out: Range[] = [];
    for (let i = 0; i + 3 < n.length; i += 4) out.push([[n[i], n[i + 1]], [n[i + 2], n[i + 3]]]);
    return out;
  }
  return raw
    .map((s) => String(s).match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => [[+m[1], +m[2]], [+m[3], +m[4]]] as Range);
}

const writeRanges = (list: Range[], flat: boolean) =>
  flat ? list.flatMap(([a, b]) => [a[0], a[1], b[0], b[1]]) : list.map(([a, b]) => `${pad(a[0])}:${pad(a[1])}-${pad(b[0])}:${pad(b[1])}`);

const rangeText = ([a, b]: Range) => `${pad(a[0])}:${pad(a[1])}～${pad(b[0])}:${pad(b[1])}${b[0] * 60 + b[1] < a[0] * 60 + a[1] ? "（次日）" : ""}`;

const dj = (h: number, m: number, s = 0) => wallFromString("2024-01-01").hour(h).minute(m).second(s);

export function timeRanges(p: PropertyDef): Structured {
  const flat = p.fieldProps?.timeRangeFormat === "H,m";
  const max = p.fieldProps?.timeRangeMaxCount ?? 5;
  /** AIO 的工作时段为空表示全天 */
  const emptyText = p.propertyName === "working_times" && !flat ? "全天" : "未设置";
  return {
    wide: false,
    summary: (v) => {
      const l = readRanges(v, flat);
      return l.length ? l.map(rangeText).join("，") : emptyText;
    },
    Editor: ({ value, onChange, disabled }) => {
      const list = readRanges(value, flat);
      const set = (next: Range[]) => onChange(writeRanges(next, flat));
      return (
        <div className="st st-ranges">
          {list.map((r, i) => (
            <div key={i} className="st-range-row">
              <PlatformDatePicker.RangePicker
                picker="time"
                size="small"
                format="HH:mm"
                order={false}
                allowClear={false}
                disabled={disabled}
                value={[dj(r[0][0], r[0][1]), dj(r[1][0], r[1][1])]}
                onChange={(v) => {
                  if (!v?.[0] || !v[1]) return;
                  set(list.map((x, j) => (j === i ? ([[v[0]!.hour(), v[0]!.minute()], [v[1]!.hour(), v[1]!.minute()]] as Range) : x)));
                }}
              />
              <Button size="small" type="text" danger icon={<DeleteOutlined />} disabled={disabled} title="删除这段" onClick={() => set(list.filter((_, j) => j !== i))} />
            </div>
          ))}
          {!list.length && <small className="muted">{emptyText === "全天" ? "没有设置时段，表示全天工作。" : "没有设置时段。"}</small>}
          {list.length < max && (
            <Button size="small" icon={<PlusOutlined />} disabled={disabled} onClick={() => set([...list, [[8, 0], [20, 0]]])} style={{ alignSelf: "flex-start" }}>
              添加时段
            </Button>
          )}
        </div>
      );
    },
  };
}

/** slim：睡眠报告生成时间 [时, 分, 秒] */
export const RS_SLEEP_TIME: Structured = {
  wide: false,
  summary: (v) => {
    const a = toArray(v);
    return a && a.length >= 2 ? `每天 ${pad(num(a[0], 0))}:${pad(num(a[1], 0))}` : "—";
  },
  Editor: ({ value, onChange, disabled }) => {
    const a = toArray(value);
    const t: Dayjs | null = a && a.length >= 2 ? dj(num(a[0], 0), num(a[1], 0), num(a[2], 0)) : null;
    return <PlatformDatePicker.TimePicker size="small" format="HH:mm" value={t} disabled={disabled} allowClear={false} onChange={(d) => d && onChange([d.hour(), d.minute(), 0])} />;
  },
};

/** slim：睡眠报告分析时间段 [时,分,秒, 时,分,秒]，通常跨零点（例如 18:00～次日 12:00） */
export const RS_SLEEP_SLOT: Structured = {
  wide: false,
  summary: (v) => {
    const a = (toArray(v) ?? []).map((x) => num(x, 0));
    return a.length >= 6 ? rangeText([[a[0], a[1]], [a[3], a[4]]]) : "—";
  },
  Editor: ({ value, onChange, disabled }) => {
    const a = (toArray(value) ?? []).map((x) => num(x, 0));
    const v: [Dayjs, Dayjs] | null = a.length >= 6 ? [dj(a[0], a[1], a[2]), dj(a[3], a[4], a[5])] : null;
    return (
      <PlatformDatePicker.RangePicker
        picker="time"
        size="small"
        format="HH:mm"
        order={false}
        allowClear={false}
        disabled={disabled}
        value={v}
        onChange={(d) => d?.[0] && d[1] && onChange([d[0].hour(), d[0].minute(), 0, d[1].hour(), d[1].minute(), 0])}
      />
    );
  },
};

import { Segmented } from "antd";
import { SPACE_TYPE } from "../../api/scene";
import ZoneCanvas, { CUSTOM, limitOf, surroundsRadar, type DmRect, type ZoneType } from "../ZoneCanvas";
import { clampRadar, moveRadarTo, switchMount } from "../mountSwitch";
import { num, PLAN_CTX, toArray, tuple, type PlanCtx, type Structured, type ZoneMeta } from "./shared";

const INSTALL_TYPES = [
  { value: 0, label: "顶装" },
  { value: 1, label: "侧装" },
];
const WORK_MODES = [
  { value: 3, label: "人员跟踪" },
  { value: 7, label: "跌倒监测" },
  { value: 11, label: "呼吸睡眠" },
  { value: 15, label: "床位监护" },
];
const dm = { unit: "米", scale: 10, precision: 1, min: -126, max: 126 } as const;

function decodeConfigBound(raw: unknown[]) {
  const n = raw.map((x) => num(x, 0));
  const xs = [n[2], n[4], n[6], n[8]];
  const ys = [n[3], n[5], n[7], n[9]];
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/**
 * 雷达安装配置：[安装方式, 高度(分米), 四个角(分米，第 3/4/2/1 象限：X-Y-, X+Y-, X-Y+, X+Y+), 工作模式]。
 * 四个角总是一个矩形，这里拆成 X / Y 的范围编辑。
 */
const QL_RADAR_CONFIG = tuple({
  fields: [
    { label: "安装方式", kind: "select", options: INSTALL_TYPES, def: 0 },
    { label: "安装高度", unit: "米", scale: 10, precision: 1, min: 0, max: 60, def: 28 },
    { label: "工作模式", kind: "select", options: WORK_MODES, def: 7 },
    { label: "探测范围 X 左", ...dm, def: -30, help: "以雷达为原点，单位米，-12.6～12.6", newRow: true },
    { label: "探测范围 X 右", ...dm, def: 30 },
    { label: "探测范围 Y 下（近）", ...dm, def: -20, newRow: true },
    { label: "探测范围 Y 上（远）", ...dm, def: 20 },
  ],
  decode: (raw) => {
    const r = (i: number, d: number) => num(raw?.[i], d);
    const xs = [r(2, -30), r(4, 30), r(6, -30), r(8, 30)];
    const ys = [r(3, -20), r(5, -20), r(7, 20), r(9, 20)];
    return [r(0, 0), r(1, 28), r(10, 7), Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  },
  encode: ([type, h, mode, x0, x1, y0, y1]) => [type, h, x0, y0, x1, y0, x0, y1, x1, y1, mode],
  lines: [
    { label: "安装方式", parts: [0] },
    { label: "安装高度", desc: "离地面的高度", parts: [1, "米"] },
    { label: "工作模式", parts: [2] },
  ],
  check: (v) => (v[3] >= v[4] || v[5] >= v[6] ? "监测范围不对，请在下面的区域画布里重新拖一下" : undefined),
  note: "监测范围在下面的区域画布里拖虚线框调整。",
});

// ---------- 雷达区域 ----------

const AREA_TYPES = [
  { value: 2, label: "普通床" },
  { value: 3, label: "干扰区" },
  { value: 4, label: "门" },
  { value: 5, label: "监护床" },
  { value: 6, label: "自定义区（感应区）" },
  { value: 7, label: "家具" },
];
const AREA_COLOR: Record<number, string> = { 2: "#7C8CF5", 3: "#A0A4B8", 4: "#E09A2D", 5: "#2F9E6B", 6: "#3A86D4", 7: "#B07ACB" };
const areaName = (t: number) => AREA_TYPES.find((a) => a.value === t)?.label ?? `类型 ${t}`;

interface Area extends ZoneMeta {
  id: number;
  type: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const SPACE_OPTIONS = Object.entries(SPACE_TYPE).map(([k, label]) => ({ value: Number(k), label }));
const metaOf = (list: Area[]): Record<number, ZoneMeta> => Object.fromEntries(list.map((a) => [a.id, { text: a.text, spaceType: a.spaceType }]));

/** 自定义区要起名字，场景才认得出是哪种区域（还要选空间区域类型） */
function checkNames(list: Area[]) {
  const bad = list.filter((a) => a.type === CUSTOM && !a.text?.trim());
  if (bad.length) return `自定义区 ${bad.map((a) => a.id).join("、")} 还没起名字（选中后在下面填）`;
}

/** [[编号, 类型, 四个角 8 个坐标(分米)], …]；空数组表示没有配置 */
function readAreas(v: unknown): Area[] {
  return (toArray(v) ?? [])
    .map((row) => toArray(row))
    .filter((r): r is unknown[] => !!r && r.length >= 10)
    .map((r) => {
      const n = r.map((x) => num(x, 0));
      const xs = [n[2], n[4], n[6], n[8]];
      const ys = [n[3], n[5], n[7], n[9]];
      return { id: n[0], type: n[1], x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    });
}

const writeAreas = (list: Area[]) =>
  [...list].sort((a, b) => a.id - b.id).map((a) => [a.id, a.type, a.x0, a.y0, a.x1, a.y0, a.x0, a.y1, a.x1, a.y1]);

function checkAreas(list: Area[]) {
  const ids = new Set<number>();
  for (const a of list) {
    if (ids.has(a.id)) return `区域编号 ${a.id} 重复`;
    ids.add(a.id);
    if (a.x0 >= a.x1 || a.y0 >= a.y1) return `区域 ${a.id} 的范围不对：左要小于右，下要小于上`;
  }
  if (list.filter((a) => a.type === 5).length > 1) return "监护床只能有一个";
  if (list.length > 16) return "最多 16 个区域";
}

const m1 = (d: number) => (d / 10).toFixed(1);

/** 区域画布上能加的区域：颜色和新加时的大小（平面图上 宽 × 高，分米） */
const CANVAS_TYPES: ZoneType[] = [
  { value: 5, label: "监护床", color: AREA_COLOR[5]!, size: [9, 20] },
  { value: 4, label: "门", color: AREA_COLOR[4]!, size: [9, 1] },
  { value: 6, label: "自定义区（感应区）", color: AREA_COLOR[6]!, size: [10, 10] },
  { value: 2, label: "普通床", color: AREA_COLOR[2]!, size: [9, 20] },
  { value: 7, label: "家具", color: AREA_COLOR[7]!, size: [8, 5] },
  { value: 3, label: "干扰区", color: AREA_COLOR[3]!, size: [10, 10] },
];

const sizeText = (a: Area) => `${m1(a.x1 - a.x0)} × ${m1(a.y1 - a.y0)} 米`;
const inside = (a: Area, b: DmRect) => a.x0 >= b.x0 && a.x1 <= b.x1 && a.y0 >= b.y0 && a.y1 <= b.y1;

/** 确认框里的改动说明：监测范围只说大小，不出现坐标 */
export const QL_RADAR_CONFIG_FRIENDLY: Structured = {
  ...QL_RADAR_CONFIG,
  // 改安装方式（顶装 / 侧装）时，区域在房间里的位置不变，雷达挪到合适的位置，见 mountSwitch
  Editor: (props) => {
    const { value, onChange, ctx, setOther, setPlan } = props;
    const Base = QL_RADAR_CONFIG.Editor;
    const change = (v: unknown) => {
      const before = toArray(value)?.map((x) => num(x, 0));
      const after = toArray(v)?.map((x) => num(x, 0));
      if (before && after && before.length >= 11 && after.length >= 11 && after[0] !== before[0] && setOther && setPlan) {
        const plan = (ctx[PLAN_CTX] ?? {}) as PlanCtx;
        const res = switchMount({ config: before, area: writeAreas(readAreas(ctx.QL_radar_area)), facing: plan.facing ?? 1, room: plan.room, to: after[0]! });
        onChange(res.config);
        setOther("QL_radar_area", res.area);
        setPlan({ facing: res.facing, room: plan.room && res.radar ? { ...plan.room, radar: res.radar } : plan.room, mountNotes: res.notes });
        return;
      }
      onChange(v);
    };
    return <Base {...props} onChange={change} />;
  },
  diff: (a, b) => {
    const base = QL_RADAR_CONFIG.diff?.(a, b).filter((l) => !l.startsWith("探测范围")) ?? [];
    const ra = toArray(a);
    const rb = toArray(b);
    const x = ra && ra.length >= 10 ? decodeConfigBound(ra) : undefined;
    const y = rb && rb.length >= 10 ? decodeConfigBound(rb) : undefined;
    const size = (r: { x0: number; x1: number; y0: number; y1: number }) => `${m1(r.x1 - r.x0)} × ${m1(r.y1 - r.y0)} 米`;
    if (y && (!x || JSON.stringify(x) !== JSON.stringify(y))) base.push(`监测范围：${x ? size(x) : "—"} → ${size(y)}${x && size(x) === size(y) ? "（位置变了）" : ""}`);
    return base;
  },
};

export const QL_RADAR_AREA: Structured = {
  wide: true,
  summary: (v) => {
    const list = readAreas(v);
    return list.length ? list.map((a) => `${a.id} ${areaName(a.type)}`).join("，") : "没有区域";
  },
  diff: (a, b) => {
    const x = readAreas(a);
    const y = readAreas(b);
    const out: string[] = [];
    for (const r of y) {
      const o = x.find((q) => q.id === r.id);
      if (!o) out.push(`新增 ${r.id} ${areaName(r.type)}（${sizeText(r)}）`);
      else if (o.type !== r.type) out.push(`${r.id}：${areaName(o.type)} → ${areaName(r.type)}`);
      else if (JSON.stringify(o) !== JSON.stringify(r)) out.push(`${r.id} ${areaName(r.type)}：${sizeText(o) === sizeText(r) ? "相对雷达的位置变了" : `${sizeText(o)} → ${sizeText(r)}`}`);
    }
    for (const o of x) if (!y.some((r) => r.id === o.id)) out.push(`删除 ${o.id} ${areaName(o.type)}`);
    return out;
  },
  Editor: ({ value, onChange, onError, disabled, ctx, setOther, setPlan }) => {
    const plan = (ctx[PLAN_CTX] ?? {}) as PlanCtx;
    // 名字只有在房间布置里才有地方存
    const named = plan.facing !== undefined;
    const list = readAreas(value).map((a) => ({ ...a, ...plan.zones?.[a.id] }));
    const check = (next: Area[]) => checkAreas(next) ?? (named ? checkNames(next) : undefined);
    const cfgRaw = toArray(ctx.QL_radar_config);
    const cfg = cfgRaw && cfgRaw.length >= 11 ? cfgRaw.map((x) => num(x, 0)) : undefined;
    const installType = cfg?.[0] ?? 0;
    const mode = cfg?.[10] ?? 15;
    const facing = plan.facing && plan.facing >= 1 && plan.facing <= 4 ? plan.facing : 1;
    const bound = cfg ? decodeConfigBound(cfg) : undefined;
    // 改朝向：区域在房间里的位置不变；侧装时雷达挪到选的那面墙，顶装时雷达原地转向
    const setFacing = (f: number) => {
      if (!cfg || !setOther || !setPlan || f === facing) return;
      const res = switchMount({ config: cfg, area: writeAreas(list), facing, room: plan.room, to: installType, toFacing: f });
      setOther("QL_radar_config", res.config);
      onError(checkAreas(readAreas(res.area)));
      onChange(res.area);
      setPlan({ facing: res.facing, room: plan.room && res.radar ? { ...plan.room, radar: res.radar } : plan.room, mountNotes: res.notes });
    };
    const update = (next: Area[]) => {
      onError(check(next));
      onChange(writeAreas(next));
      if (named && setPlan) setPlan({ zones: metaOf(next) });
    };
    // 拖雷达到实际安装的位置（不一定是墙的中间 / 房间正中）：区域跟着雷达一起挪，默认的监测范围按新位置裁到墙内，下发成功后连雷达位置一起写回房间布置
    const room = plan.room;
    const moveRadar = (to: { x: number; y: number }) => {
      if (!cfg || !setOther || !setPlan || !room) return;
      const at = clampRadar(installType, facing, room, to);
      if (at.x === room.radar.x && at.y === room.radar.y) return;
      const res = moveRadarTo({ config: cfg, area: writeAreas(list), facing, room, to: at });
      setOther("QL_radar_config", res.config);
      onError(checkAreas(readAreas(res.area)));
      onChange(res.area);
      setPlan({ facing, room: { ...room, radar: res.radar } });
    };
    const setBound = (b: DmRect) => {
      if (!cfg || !setOther) return;
      const n = [...cfg];
      [n[2], n[3], n[4], n[5], n[6], n[7], n[8], n[9]] = [b.x0, b.y0, b.x1, b.y0, b.x0, b.y1, b.x1, b.y1];
      setOther("QL_radar_config", n);
    };
    // 雷达拖不动时说明缺什么、去哪补：按要先做的顺序列出（房间 → 布置 → 房间尺寸 → 安装配置）
    const dragWhy: string[] = [];
    if (!room) {
      if (!plan.roomBound) dragWhy.push('雷达还没绑定房间：到"概览"里点房间旁的"设置"，选好房间并勾选放进房间布置');
      else if (plan.facing === undefined) dragWhy.push('房间布置里没有这台雷达：到"诊断"页找到这个房间，点"放进布置"');
      else dragWhy.push('房间布置里没有房间的宽和长：到"楼宇"里给这个房间填好尺寸');
    }
    if (!cfg) dragWhy.push('平台上没有这台雷达的安装配置：在"安装设置"分组点"读取本组"从设备读回；设备上也没有的话，先填好安装方式、高度和监测范围下发');
    const outside = bound ? list.filter((a) => a.type !== 3 && !inside(a, bound)) : [];
    const err =
      check(list) ??
      (bound && !surroundsRadar(installType, bound)
        ? "监测范围没有把雷达围在里面：每条边都要在雷达那一侧、离雷达至少 10 厘米，拖一下虚线框的边就会自动纠正"
        : undefined) ??
      (outside.length ? `${outside.map((a) => `${a.id} ${areaName(a.type)}`).join("、")} 超出了监测范围，设备会忽略超出的部分` : undefined);
    return (
      <div className="st st-area">
        <div className="zc-facing">
          <span>{installType === 1 ? "装在哪面墙" : "雷达朝向"}</span>
          <Segmented
            size="small"
            value={facing}
            disabled={disabled || !cfg || !setPlan}
            onChange={(v) => setFacing(Number(v))}
            options={(installType === 1 ? ["上墙", "右墙", "下墙", "左墙"] : ["朝上", "朝右", "朝下", "朝左"]).map((label, i) => ({ value: i + 1, label }))}
          />
          <small className="muted">
            {installType === 1 ? "按平面图的上下左右，朝房间里看；换墙时雷达先放到墙的中间，再沿墙拖到实际位置" : "设备正面（箭头）朝平面图的哪一边；雷达可以拖到实际吊装的位置"}
          </small>
        </div>
        <ZoneCanvas
          installType={installType}
          facing={facing}
          bound={bound}
          limit={limitOf(installType, mode)}
          mode={mode}
          zones={list}
          room={plan.room}
          types={CANVAS_TYPES}
          disabled={disabled}
          onZones={update}
          onBound={setOther ? setBound : undefined}
          onRadar={cfg && setOther && setPlan && room ? moveRadar : undefined}
          spaceTypes={named && setPlan ? SPACE_OPTIONS : undefined}
        />
        {plan.mountNotes && plan.mountNotes.length > 0 && (
          <p className="pp-note warn">改了安装方式或朝向：区域在房间里的位置不变，{plan.mountNotes.join("；")}。请确认高度和监测范围后再下发。</p>
        )}
        <p className="pp-note">
          {plan.facing ? "按房间平面图的方向画，粗框是房间的墙。" : "这台雷达不在房间布置里，按默认朝向画。"}区域的编号就是场景规则里引用的区域 ID。
          {named && "自定义区（感应区）选中后填名字（沙发区、马桶区…）和空间区域类型，场景按空间区域类型找区域。"}
        </p>
        {dragWhy.length > 0 && setOther && setPlan && (
          <div className="pp-note warn">
            雷达现在不能拖动到实际安装位置，{dragWhy.length > 1 ? "按顺序处理：" : "因为"}
            {dragWhy.length > 1 ? (
              <ol style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                {dragWhy.map((w) => (
                  <li key={w}>{w}。</li>
                ))}
              </ol>
            ) : (
              <>{dragWhy[0]}。</>
            )}
          </div>
        )}
        {err && <small className="prop-err">{err}</small>}
      </div>
    );
  },
};

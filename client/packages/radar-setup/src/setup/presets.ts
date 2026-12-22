import { BATHROOM, BEDROOM, INSTALL_AREA, type InstallArea } from "../rooms/installArea";
import {
  boundRect,
  containerRect,
  containerSize,
  facingOf,
  findZoneConflicts,
  mountOf,
  radarInContainer,
  supervisionSize,
  validate,
  ZONE_COLOR,
  type QlConfig,
  type QlRect,
  type QlZone,
} from "../rooms/qinglan";
import { newId } from "../rooms/radarSlot";

/**
 * 雷达一键自动配置：场景预设、固定监护区约束、默认布局生成与新增区域工厂。
 *
 * 物理约束（由雷达硬件决定）：
 * - 侧装：监护区固定在雷达正前方 2×2 m，不可移动；监护床只能落在该 2×2 m 区域内（且在监测边界内）。
 * - 顶装：监护区固定在雷达正下方 3×3 m，不可移动；监护床只能落在该 3×3 m 区域内（且在监测边界内）。
 */

export type ScenePresetKey = "bedroom" | "bathroom" | "living";

export interface AlarmPresetItem {
  /** 对应的内置无模板配方 ID（见 scenes/synthesizer.ts ALARM_RECIPES） */
  recipeId: string;
  /** 界面展示名 */
  label: string;
  /** 兼容历史场景名（用于识别并替换设备上已有同名场景） */
  names: string[];
  /** 一句话说明 */
  desc: string;
  /** 涉及区域时按什么找：bed 监护床，space 按 spaceType 找 */
  area?: { kind: "bed" } | { kind: "space"; spaceType: number; label: string };
  /** 持续时间默认值（分钟，久坐/滞留类） */
  duration?: number;
  /** 离床延迟默认值（分钟，undefined 表示不适用；0 表示立即告警；6/15/12 型可调，13 型固定立即） */
  leaveDelay?: number;
  /** 默认生效时段（可选，如 "22:00-06:00"） */
  timeRange?: string;
  /** 默认是否勾选 */
  defaultOn: boolean;
  /** 触发时默认是否联动呼叫（能通话型号开启紧急呼叫时） */
  defaultCall?: boolean;
}

export interface ScenePreset {
  key: ScenePresetKey;
  title: string;
  subtitle: string;
  /** 对应 RADAR_INSTALL_AREA */
  installArea: InstallArea;
  /** 默认房间宽 × 长（米） */
  roomWidth: number;
  roomLong: number;
  /** 默认工作模式：15 床位监护，7 跌倒监测 */
  workingType: number;
  /** 默认安装方式：1 侧装，0 顶装 */
  installType: 0 | 1;
  /** 默认安装高度（米） */
  installHeight: number;
  /** 默认是否自动创建一张床位（卧室默认建 1 号床） */
  defaultCreateBed: boolean;
  /** 推荐告警套餐 */
  alarms: AlarmPresetItem[];
}

export const SCENE_PRESETS: Record<ScenePresetKey, ScenePreset> = {
  bedroom: {
    key: "bedroom",
    title: "单人卧室",
    subtitle: "看护床位、跌倒、离床、床上坐起与夜间睡眠",
    installArea: { type: BEDROOM, name: INSTALL_AREA[BEDROOM] },
    roomWidth: 3.6,
    roomLong: 4.0,
    workingType: 15,
    installType: 1,
    installHeight: 2.2,
    defaultCreateBed: true,
    alarms: [
      { recipeId: "fall", label: "跌倒告警", names: ["跌倒告警", "跌倒报警", "确认跌倒"], desc: "确认发生跌倒时立即告警", defaultOn: true, defaultCall: true },
      { recipeId: "suspected_fall", label: "疑似跌倒", names: ["疑似跌倒", "疑似跌倒告警"], desc: "检测到疑似跌倒动作时尽快提醒", defaultOn: true },
      { recipeId: "leave_bed", label: "离床告警", names: ["离床告警", "离床报警", "延迟离床报警", "离床延迟报警"], desc: "离开监护床（6/15/12 型可设延迟分钟数）", area: { kind: "bed" }, leaveDelay: 10, defaultOn: true },
      { recipeId: "sit_up", label: "床上坐起告警", names: ["床上坐起告警", "床上坐起", "坐起告警"], desc: "在监护床上坐起时提醒防坠床", area: { kind: "bed" }, defaultOn: false },
      { recipeId: "floor_sit", label: "坐地告警", names: ["坐地告警", "坐地确认"], desc: "确认坐于地面时告警", defaultOn: false },
    ],
  },
  bathroom: {
    key: "bathroom",
    title: "卫生间",
    subtitle: "监测滑倒跌倒、如厕久坐与淋浴滞留",
    installArea: { type: BATHROOM, name: INSTALL_AREA[BATHROOM] },
    roomWidth: 2.2,
    roomLong: 2.4,
    workingType: 7,
    installType: 0,
    installHeight: 2.5,
    defaultCreateBed: false,
    alarms: [
      { recipeId: "fall", label: "跌倒告警", names: ["跌倒告警", "跌倒报警", "确认跌倒"], desc: "卫生间内确认跌倒时立即告警", defaultOn: true, defaultCall: true },
      { recipeId: "suspected_fall", label: "疑似跌倒", names: ["疑似跌倒", "疑似跌倒告警"], desc: "检测到疑似滑倒时尽快提醒", defaultOn: true },
      { recipeId: "toilet_sit", label: "马桶久坐", names: ["马桶久坐"], desc: "在马桶区停留超过设定时间", area: { kind: "space", spaceType: 56, label: "马桶区" }, duration: 15, defaultOn: true },
      { recipeId: "shower_long", label: "淋浴过久", names: ["淋浴过久"], desc: "在淋浴区停留超过设定时间", area: { kind: "space", spaceType: 57, label: "淋浴区" }, duration: 20, defaultOn: false },
      { recipeId: "room_stay", label: "房间滞留告警", names: ["房间滞留告警", "房间滞留"], desc: "在卫生间停留过久未离开", duration: 30, defaultOn: false },
    ],
  },
  living: {
    key: "living",
    title: "客厅 / 活动室",
    subtitle: "大空间防跌倒、久坐与活动状态监测",
    installArea: { type: 2, name: INSTALL_AREA[2] },
    roomWidth: 4.4,
    roomLong: 4.0,
    workingType: 7,
    installType: 1,
    installHeight: 2.4,
    defaultCreateBed: false,
    alarms: [
      { recipeId: "fall", label: "跌倒告警", names: ["跌倒告警", "跌倒报警", "确认跌倒"], desc: "确认跌倒时立即告警", defaultOn: true, defaultCall: true },
      { recipeId: "suspected_fall", label: "疑似跌倒", names: ["疑似跌倒", "疑似跌倒告警"], desc: "检测到疑似跌倒时尽快提醒", defaultOn: true },
      { recipeId: "sedentary", label: "久坐提醒", names: ["久坐提醒", "久坐告警"], desc: "在沙发区久坐超过设定时间", area: { kind: "space", spaceType: 52, label: "沙发区" }, duration: 30, defaultOn: false },
      { recipeId: "floor_sit", label: "坐地告警", names: ["坐地告警", "坐地确认"], desc: "确认坐于地面时告警", defaultOn: false },
    ],
  },
};

export const SCENE_PRESET_LIST: ScenePreset[] = [SCENE_PRESETS.bedroom, SCENE_PRESETS.bathroom, SCENE_PRESETS.living];

/** 画布「新增区域」菜单项 */
export interface AddZoneTemplate {
  key: string;
  label: string;
  type: number;
  text: string;
  spaceType?: number;
  /** 默认宽高（cm） */
  w: number;
  h: number;
}

export const ADD_ZONE_TEMPLATES: AddZoneTemplate[] = [
  { key: "bed", label: "监护床（最多 1 个，限监护区内）", type: 5, text: "监护床", w: 90, h: 190 },
  { key: "door", label: "门（自动贴墙）", type: 4, text: "房间门", w: 80, h: 20 },
  { key: "normal-bed", label: "普通床", type: 2, text: "普通床", w: 100, h: 200 },
  { key: "toilet", label: "马桶区（感应区）", type: 6, text: "马桶区", spaceType: 56, w: 80, h: 90 },
  { key: "shower", label: "淋浴区（感应区）", type: 6, text: "淋浴区", spaceType: 57, w: 100, h: 100 },
  { key: "sofa", label: "沙发区（感应区）", type: 6, text: "沙发区", spaceType: 52, w: 160, h: 90 },
  { key: "custom", label: "自定义感应区", type: 6, text: "感应区", w: 100, h: 100 },
  { key: "furniture", label: "家具", type: 7, text: "家具", w: 100, h: 60 },
  { key: "interfere", label: "干扰区（风扇 / 窗帘等）", type: 3, text: "干扰区", w: 80, h: 80 },
];

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const snap10 = (v: number) => Math.round(v / 10) * 10;

/** 十六进制色 → 平台区域半透明填充 */
export function zoneFill(type: number) {
  const hex = (ZONE_COLOR[type] ?? "#999999").replace("#", "");
  const n = parseInt(hex.length === 3 ? hex.replace(/./g, "$&$&") : hex, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.7)`;
}

/**
 * 固定的监护区位置（容器坐标，cm）：
 * - 顶装：固定在雷达正下方 3×3 m（容器正中）
 * - 侧装：固定在雷达正前方 2×2 m（紧贴雷达所在边居中）
 */
export function fixedSupervision(c: QlConfig): { x: number; y: number } {
  const size = containerSize(c);
  const s = supervisionSize(c);
  if (mountOf(c) === 0) {
    return { x: snap10(size.width / 2 - s / 2), y: snap10(size.height / 2 - s / 2) };
  }
  const f = facingOf(c);
  if (f === 1) return { x: snap10(size.width / 2 - s / 2), y: 0 };
  if (f === 2) return { x: snap10(size.width - s), y: snap10(size.height / 2 - s / 2) };
  if (f === 3) return { x: snap10(size.width / 2 - s / 2), y: snap10(size.height - s) };
  return { x: 0, y: snap10(size.height / 2 - s / 2) };
}

/** 固定监护区在房间坐标里的矩形（cm） */
export function fixedSupervisionRect(c: QlConfig): QlRect {
  const o = containerRect(c);
  const pos = fixedSupervision(c);
  const s = supervisionSize(c);
  return { x: o.x + pos.x, y: o.y + pos.y, width: s, height: s };
}

/** 两个矩形的交集（房间坐标）；无交集时返回零宽高矩形 */
export function intersectRect(a: QlRect, b: QlRect): QlRect {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

/** 监护床允许活动的范围 = 固定监护区 ∩ 监测边界（房间坐标，cm） */
export function bedAllowedRect(c: QlConfig): QlRect {
  const inter = intersectRect(fixedSupervisionRect(c), boundRect(c));
  return inter.width >= 40 && inter.height >= 40 ? inter : fixedSupervisionRect(c);
}

/** 计算给定房间尺寸、安装方式与朝向下的容器、固定监护区与监测边界 */
export function buildBaseConfig(opts: {
  roomW: number; // cm
  roomH: number; // cm
  installType: 0 | 1;
  installDirection: 1 | 2 | 3 | 4;
  installHeight: number; // m
  workingType: number;
}): QlConfig {
  const { roomW, roomH, installType, installDirection, installHeight, workingType } = opts;
  const base: QlConfig = { workingType, installType, installDirection, installHeight };
  const size = containerSize(base);
  const rule = radarInContainer(base);

  let radarX = roomW / 2;
  let radarY = roomH / 2;
  if (installType === 1) {
    if (installDirection === 1) {
      radarX = roomW / 2;
      radarY = 0;
    } else if (installDirection === 2) {
      radarX = roomW;
      radarY = roomH / 2;
    } else if (installDirection === 3) {
      radarX = roomW / 2;
      radarY = roomH;
    } else {
      radarX = 0;
      radarY = roomH / 2;
    }
  }

  const container = {
    x: snap10(radarX - rule.x),
    y: snap10(radarY - rule.y),
    ...size,
  };

  const bx0 = snap10(Math.max(container.x, 0));
  const by0 = snap10(Math.max(container.y, 0));
  const bx1 = snap10(Math.min(container.x + size.width, roomW));
  const by1 = snap10(Math.min(container.y + size.height, roomH));

  const cfg: QlConfig = {
    ...base,
    container,
    radar: { x: rule.x, y: rule.y, width: 24, height: 24 },
    bound: {
      x: bx0,
      y: by0,
      width: Math.max(40, bx1 - bx0),
      height: Math.max(40, by1 - by0),
    },
    ranges: [],
  };
  cfg.supervision = fixedSupervision(cfg);
  return cfg;
}

/** 把房间坐标里的矩形放进容器坐标的 QlZone，按类型自动裁进合法约束框 */
function makeZone(
  c: QlConfig,
  z: { index: number; type: number; text: string; spaceType?: number; rx: number; ry: number; w: number; h: number },
): QlZone {
  const o = containerRect(c);
  const limit = z.type === 5 ? bedAllowedRect(c) : boundRect(c);
  const w = snap10(Math.min(z.w, Math.max(20, limit.width)));
  const h = snap10(Math.min(z.h, Math.max(20, limit.height)));
  const rx = snap10(clamp(z.rx, limit.x, limit.x + limit.width - w));
  const ry = snap10(clamp(z.ry, limit.y, limit.y + limit.height - h));
  return {
    id: newId().slice(0, 12),
    index: z.index,
    type: z.type,
    text: z.text,
    ...(z.spaceType !== undefined ? { spaceType: z.spaceType } : {}),
    x: rx - o.x,
    y: ry - o.y,
    width: w,
    height: h,
    fill: zoneFill(z.type),
  };
}

/** 把已有的 QlConfig 规范化：确保监护区固定在雷达正前 2×2 / 正下 3×3，并把监护床裁进监护区内 */
export function enforceFixedSupervision(c: QlConfig): QlConfig {
  const next: QlConfig = { ...c, supervision: fixedSupervision(c) };
  if (!next.ranges?.length) return next;
  const o = containerRect(next);
  const bedBox = bedAllowedRect(next);
  next.ranges = next.ranges.map((z, i) => {
    if (z.type !== 5) return { ...z, index: i };
    const w = snap10(Math.min(z.width, bedBox.width));
    const h = snap10(Math.min(z.height, bedBox.height));
    const rx = snap10(clamp(o.x + z.x, bedBox.x, bedBox.x + bedBox.width - w));
    const ry = snap10(clamp(o.y + z.y, bedBox.y, bedBox.y + bedBox.height - h));
    return { ...z, index: i, x: rx - o.x, y: ry - o.y, width: w, height: h };
  });
  return next;
}

/**
 * 按场景预设自动生成一份开箱即用、100% 通过 validate() 的房间雷达配置。
 * - 卧室：监护床严格落在雷达正前 2×2m（侧装）或正下 3×3m（顶装）的固定监护区内；门放在对面墙角不重叠。
 * - 卫生间：门 + 马桶区 (56) + 淋浴区 (57)
 * - 客厅：门 + 沙发区 (52)
 */
export function buildPresetConfig(opts: {
  preset: ScenePresetKey;
  roomWidthM: number;
  roomLongM: number;
  installType: 0 | 1;
  installDirection: 1 | 2 | 3 | 4;
  installHeight: number;
  /** 可选覆盖工作模式：15 床位监护 / 7 跌倒检测；默认沿用场景预设推荐值 */
  workingType?: 7 | 15;
}): QlConfig {
  const p = SCENE_PRESETS[opts.preset];
  const workingType = opts.workingType ?? (p.workingType as 7 | 15);
  const roomW = snap10(clamp(opts.roomWidthM, 1.5, 10) * 100);
  const roomH = snap10(clamp(opts.roomLongM, 1.5, 10) * 100);
  const cfg = buildBaseConfig({
    roomW,
    roomH,
    installType: opts.installType,
    installDirection: opts.installDirection,
    installHeight: opts.installHeight,
    workingType,
  });
  const b = boundRect(cfg);
  const bedBox = bedAllowedRect(cfg);
  const f = opts.installDirection;
  const ranges: QlZone[] = [];

  if (opts.preset === "bedroom") {
    const horizontal = opts.installType === 1 && (f === 2 || f === 4);
    // 侧装 2×2m 监护区内默认 90×190（留 10cm 余量直观可见且方便拖动），顶装 3×3m 默认 100×200
    const wantLen = opts.installType === 1 ? 190 : 200;
    const wantWid = opts.installType === 1 ? 90 : 100;
    const bedW = snap10(Math.min(horizontal ? wantLen : wantWid, bedBox.width));
    const bedH = snap10(Math.min(horizontal ? wantWid : wantLen, bedBox.height));

    // 监护床严格居中在固定监护区内，且贴近雷达那一侧
    let bedX = bedBox.x + (bedBox.width - bedW) / 2;
    let bedY = bedBox.y + (bedBox.height - bedH) / 2;
    let doorX = b.x + b.width - 90;
    let doorY = b.y + b.height - 20;
    let doorW = 80;
    let doorH = 20;

    if (opts.installType === 1) {
      if (f === 1) {
        bedY = bedBox.y;
        doorX = b.x + Math.max(10, b.width - 90);
        doorY = b.y + b.height - 20;
      } else if (f === 3) {
        bedY = bedBox.y + bedBox.height - bedH;
        doorX = b.x + 10;
        doorY = b.y;
      } else if (f === 2) {
        bedX = bedBox.x + bedBox.width - bedW;
        doorX = b.x;
        doorY = b.y + Math.max(10, b.height - 90);
        doorW = 20;
        doorH = 80;
      } else {
        bedX = bedBox.x;
        doorX = b.x + b.width - 20;
        doorY = b.y + 10;
        doorW = 20;
        doorH = 80;
      }
    }

    if (workingType === 15) {
      ranges.push(makeZone(cfg, { index: 0, type: 5, text: "监护床", rx: bedX, ry: bedY, w: bedW, h: bedH }));
      ranges.push(makeZone(cfg, { index: 1, type: 4, text: "房间门", rx: doorX, ry: doorY, w: doorW, h: doorH }));
    } else {
      ranges.push(makeZone(cfg, { index: 0, type: 4, text: "房间门", rx: doorX, ry: doorY, w: doorW, h: doorH }));
    }
  } else if (opts.preset === "bathroom") {
    const doorW = Math.min(70, Math.max(40, b.width - 40));
    const doorH = 20;
    const usableH = Math.max(60, b.height - 40);
    const halfW = snap10(Math.max(50, (b.width - 30) / 2));
    const toiletW = Math.min(80, halfW);
    const toiletH = Math.min(90, usableH);
    const showerW = Math.min(100, halfW);
    const showerH = Math.min(110, usableH);

    ranges.push(makeZone(cfg, { index: 0, type: 4, text: "卫生间门", rx: b.x + b.width - doorW - 10, ry: b.y + b.height - doorH, w: doorW, h: doorH }));
    if (workingType === 15) {
      const bw = snap10(Math.min(90, bedBox.width));
      const bh = snap10(Math.min(160, Math.max(60, bedBox.height - 30)));
      ranges.push(makeZone(cfg, { index: 1, type: 5, text: "监护床", rx: bedBox.x + (bedBox.width - bw) / 2, ry: bedBox.y, w: bw, h: bh }));
    } else {
      ranges.push(makeZone(cfg, { index: 1, type: 6, text: "马桶区", spaceType: 56, rx: b.x + 10, ry: b.y + 10, w: toiletW, h: toiletH }));
      ranges.push(makeZone(cfg, { index: 2, type: 6, text: "淋浴区", spaceType: 57, rx: b.x + b.width - showerW - 10, ry: b.y + 10, w: showerW, h: showerH }));
    }
  } else {
    const sofaW = snap10(Math.min(200, Math.max(90, b.width - 60)));
    const sofaH = snap10(Math.min(100, Math.max(70, b.height - 60)));
    ranges.push(makeZone(cfg, { index: 0, type: 4, text: "客厅门", rx: b.x + b.width - 90, ry: b.y + b.height - 20, w: 80, h: 20 }));
    if (workingType === 15) {
      const bw = snap10(Math.min(90, bedBox.width));
      const bh = snap10(Math.min(190, Math.max(60, bedBox.height - 20)));
      ranges.push(makeZone(cfg, { index: 1, type: 5, text: "监护床", rx: bedBox.x + (bedBox.width - bw) / 2, ry: bedBox.y, w: bw, h: bh }));
    } else {
      ranges.push(makeZone(cfg, { index: 1, type: 6, text: "沙发区", spaceType: 52, rx: b.x + (b.width - sofaW) / 2, ry: b.y + 10, w: sofaW, h: sofaH }));
    }
  }

  cfg.ranges = ranges;
  cfg.supervision = fixedSupervision(cfg);

  // 兜底：若极小房间导致门与其它区域重叠，把门挪到监测边界下左角
  if (validate(cfg).some((i) => i.level === "error" && i.text.includes("重叠"))) {
    const doorIdx = cfg.ranges.findIndex((r) => r.type === 4);
    if (doorIdx >= 0) {
      const o = containerRect(cfg);
      cfg.ranges[doorIdx] = {
        ...cfg.ranges[doorIdx]!,
        x: b.x - o.x,
        y: b.y + b.height - 20 - o.y,
        width: 50,
        height: 20,
      };
    }
  }
  return cfg;
}

/**
 * 切换已有布局的工作模式（15 床位监护 ↔ 7 跌倒检测），尽可能保留已有区域且保证校验通过。
 */
export function switchWorkingType(cfg: QlConfig, nextMode: 7 | 15): QlConfig {
  const next: QlConfig = { ...cfg, workingType: nextMode };
  next.supervision = fixedSupervision(next);
  const ranges = (next.ranges ?? []).map((z, i) => ({ ...z, index: i }));
  if (nextMode === 7) {
    // 跌倒检测模式下移除监护床约束：将监护床转为普通床，保留房间床位轮廓
    next.ranges = ranges.map((z) => (z.type === 5 ? { ...z, type: 2, text: z.text === "监护床" ? "普通床" : z.text, fill: zoneFill(2) } : z));
    return next;
  }
  // 切换到床位监护模式：保留已有监护床；若没有则尝试把不冲突区域外的一张床或新建监护床放进固定监护区
  next.ranges = ranges;
  return enforceFixedSupervision(next);
}

/**
 * 在当前画布中尝试新增一个不与现有区域/固定监护区重合的区域（干扰区除外）。
 * 先按推荐位置尝试，再按 10cm 网格扫描空闲处；若实在放不下则返回 null。
 */
export function tryCreateZoneForConfig(c: QlConfig, tpl: AddZoneTemplate): QlZone | null {
  const b = boundRect(c);
  const index = (c.ranges ?? []).length;
  const isFree = (r: QlRect) => tpl.type === 3 || findZoneConflicts(c, r, tpl.type).length === 0;

  if (tpl.type === 5) {
    const box = bedAllowedRect(c);
    const w = snap10(Math.min(tpl.w, box.width));
    const h = snap10(Math.min(tpl.h, box.height));
    const center: QlRect = {
      x: snap10(clamp(box.x + (box.width - w) / 2, box.x, box.x + box.width - w)),
      y: snap10(clamp(box.y + (box.height - h) / 2, box.y, box.y + box.height - h)),
      width: w,
      height: h,
    };
    if (isFree(center)) {
      return makeZone(c, { index, type: 5, text: tpl.text, rx: center.x, ry: center.y, w, h });
    }
    for (let y = box.y; y <= box.y + box.height - h; y += 10) {
      for (let x = box.x; x <= box.x + box.width - w; x += 10) {
        const r: QlRect = { x: snap10(x), y: snap10(y), width: w, height: h };
        if (isFree(r)) {
          return makeZone(c, { index, type: 5, text: tpl.text, rx: r.x, ry: r.y, w, h });
        }
      }
    }
    return null;
  }

  if (tpl.type === 4) {
    // 门：优先放在下墙左/中/右、或上/左/右墙空闲处；不命中时沿四面墙逐格扫描
    const w = snap10(Math.min(tpl.w, b.width));
    const h = 20;
    const candidates: QlRect[] = [
      { x: b.x + 10, y: b.y + b.height - h, width: w, height: h },
      { x: b.x + b.width - w - 10, y: b.y + b.height - h, width: w, height: h },
      { x: b.x + 10, y: b.y, width: w, height: h },
      { x: b.x, y: b.y + b.height - w - 10, width: h, height: w },
      { x: b.x + b.width - h, y: b.y + b.height - w - 10, width: h, height: w },
    ];
    for (const r of candidates) {
      const clamped: QlRect = {
        x: snap10(clamp(r.x, b.x, b.x + b.width - r.width)),
        y: snap10(clamp(r.y, b.y, b.y + b.height - r.height)),
        width: r.width,
        height: r.height,
      };
      if (clamped.width <= b.width && clamped.height <= b.height && isFree(clamped)) {
        return makeZone(c, { index, type: 4, text: tpl.text, rx: clamped.x, ry: clamped.y, w: clamped.width, h: clamped.height });
      }
    }
    for (let x = b.x; x <= b.x + b.width - w; x += 10) {
      const bot: QlRect = { x: snap10(x), y: b.y + b.height - h, width: w, height: h };
      if (isFree(bot)) return makeZone(c, { index, type: 4, text: tpl.text, rx: bot.x, ry: bot.y, w: bot.width, h: bot.height });
      const top: QlRect = { x: snap10(x), y: b.y, width: w, height: h };
      if (isFree(top)) return makeZone(c, { index, type: 4, text: tpl.text, rx: top.x, ry: top.y, w: top.width, h: top.height });
    }
    const vh = snap10(Math.min(tpl.w, b.height));
    for (let y = b.y; y <= b.y + b.height - vh; y += 10) {
      const left: QlRect = { x: b.x, y: snap10(y), width: h, height: vh };
      if (isFree(left)) return makeZone(c, { index, type: 4, text: tpl.text, rx: left.x, ry: left.y, w: left.width, h: left.height });
      const right: QlRect = { x: b.x + b.width - h, y: snap10(y), width: h, height: vh };
      if (isFree(right)) return makeZone(c, { index, type: 4, text: tpl.text, rx: right.x, ry: right.y, w: right.width, h: right.height });
    }
    return null;
  }

  const w = snap10(Math.min(tpl.w, Math.max(40, b.width - 20)));
  const h = snap10(Math.min(tpl.h, Math.max(40, b.height - 20)));
  if (w > b.width || h > b.height) return null;

  // 按角落 → 边缘 → 中心找一个不重叠的空位
  const spots: [number, number][] = [
    [b.x + 10, b.y + b.height - h - 30],
    [b.x + b.width - w - 10, b.y + b.height - h - 30],
    [b.x + 10, b.y + 10],
    [b.x + b.width - w - 10, b.y + 10],
    [b.x + (b.width - w) / 2, b.y + b.height - h - 30],
    [b.x + (b.width - w) / 2, b.y + (b.height - h) / 2],
  ];
  for (const [rx, ry] of spots) {
    const r: QlRect = { x: snap10(clamp(rx, b.x, b.x + b.width - w)), y: snap10(clamp(ry, b.y, b.y + b.height - h)), width: w, height: h };
    if (isFree(r)) {
      return makeZone(c, { index, type: tpl.type, text: tpl.text, spaceType: tpl.spaceType, rx: r.x, ry: r.y, w, h });
    }
  }
  if (tpl.type === 3) {
    const [rx, ry] = spots[0]!;
    return makeZone(c, { index, type: tpl.type, text: tpl.text, spaceType: tpl.spaceType, rx, ry, w, h });
  }
  // 网格扫描监测边界内所有不重合位置
  for (let y = b.y; y <= b.y + b.height - h; y += 10) {
    for (let x = b.x; x <= b.x + b.width - w; x += 10) {
      const r: QlRect = { x: snap10(x), y: snap10(y), width: w, height: h };
      if (isFree(r)) {
        return makeZone(c, { index, type: tpl.type, text: tpl.text, spaceType: tpl.spaceType, rx: r.x, ry: r.y, w, h });
      }
    }
  }
  return null;
}

/** 在当前画布中新增一个区域，自动挑选合适且尽量不重叠的初始位置（兼容旧调用） */
export function createZoneForConfig(c: QlConfig, tpl: AddZoneTemplate): QlZone {
  const found = tryCreateZoneForConfig(c, tpl);
  if (found) return found;
  const b = boundRect(c);
  const index = (c.ranges ?? []).length;
  const w = snap10(Math.min(tpl.w, Math.max(40, b.width - 20)));
  const h = snap10(Math.min(tpl.h, Math.max(40, b.height - 20)));
  return makeZone(c, { index, type: tpl.type, text: tpl.text, spaceType: tpl.spaceType, rx: b.x + 10, ry: b.y + 10, w, h });
}

/** 把任意房间里的现有 QlConfig 推断回最接近的场景预设 */
export function inferPreset(cfg?: QlConfig, installAreaType?: number): ScenePresetKey {
  if (installAreaType === BATHROOM) return "bathroom";
  if (installAreaType === 2) return "living";
  if (cfg?.ranges?.some((z) => z.spaceType === 56 || z.spaceType === 57)) return "bathroom";
  if (cfg?.workingType === 15 || cfg?.ranges?.some((z) => z.type === 5)) return "bedroom";
  return "bedroom";
}

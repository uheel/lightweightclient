import { assetUrl, platformParts, platformTicks } from "@radar/core";
import type { PlanElement } from "../../api/room";
import { decoratedInClient, isDecor } from "../../rooms/furniture/catalog";
import { boundRect, containerRect, type QlConfig } from "../../rooms/qinglan";
import {
  activeAlertsAt,
  clamp,
  fmt,
  fmtTime,
  interpAt,
  linked,
  lowerBound,
  POSTURES,
  postureSegAt,
  sleepAt,
  SLEEP_STATES,
  stateDisplay,
  trackStateAt,
  type Mark,
  type PostureSeg,
  type ReplayData,
  type RoomDetail,
  type RoomEl,
  type SleepStatus,
} from "./data";

/**
 * 姿态回放的画布部分（移植自油猴脚本 room-posture-replay.user.js）：房间平面图 + 可缩放时间轴 + 播放。
 * 画布每帧重绘，不经过 React；界面上的按钮、列表由 ReplayView 渲染，通过回调同步当前时间。
 */

export interface ReplayOptions {
  speed: number;
  /** 尾迹秒数，0 = 无 */
  trail: number;
  /** 播放时跳过无人时段 */
  skip: boolean;
  /** 播放头离开视图时时间轴跟随 */
  follow: boolean;
}

export interface ReplayEls {
  stage: HTMLDivElement;
  /** 地板（底色、底图、网格），在装修层下面 */
  roomFloor: HTMLCanvasElement;
  /** 客户端装修的家具和墙（SVG，React 画），引擎只管跟着缩放平移；在区域、雷达下面 */
  decor: SVGGElement;
  roomBase: HTMLCanvasElement;
  roomDyn: HTMLCanvasElement;
  tlWrap: HTMLDivElement;
  tlBase: HTMLCanvasElement;
  tlOver: HTMLCanvasElement;
  tip: HTMLDivElement;
}

export interface ReplayCallbacks {
  /** 当前时间变化（播放中约 150ms 一次） */
  onTime: (t: number) => void;
  onPlaying: (playing: boolean) => void;
  onView: (spanText: string) => void;
  /** 时间轴可见窗口 [v0, v1] 变化时回调，供按需补全当前视图内的断档数据 */
  onViewRange?: (v0: number, v1: number) => void;
}

/** 时间线状态筛选键：p:<姿态码> 或 s:<睡眠状态码> */
export type StateKey = `p:${number}` | `s:${SleepStatus}`;

const TICK_STEPS = [1e3, 2e3, 5e3, 1e4, 15e3, 3e4, 6e4, 12e4, 3e5, 6e5, 9e5, 18e5, 36e5, 72e5, 108e5, 216e5, 432e5, 864e5];
const TL = { GUTTER: 112, RIGHT: 12, OV_Y: 4, OV_H: 10, AXIS_Y: 18, AXIS_H: 30, DENS_H: 18, LANE_H: 16, LANE_GAP: 4, EV_H: 14 };
const MIN_VIEW_SPAN = 5000;
const FONT = '12px "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
/** 画布配色：设备详情里是浅色，监控模式里是深色 */
const LIGHT = {
  text: "#1B1D2E",
  muted: "#8A8FA8",
  line: "#E8EAF2",
  lane: "#F6F7FB",
  run: "#D5D8E6",
  primary: "#3B4FD8",
  density: "#8C9BF5",
  overview: "#B8C2FA",
  head: "#D93036",
  /** 房间底色、1m 网格、区域文字、房间外框、平面图文字默认色 */
  roomBg: "#fff",
  roomGrid: "rgba(17,20,65,.06)",
  zoneText: "rgba(27,29,46,.6)",
  roomStroke: "#C9CDDC",
  elText: "#000",
  /** 雷达最大探测范围的虚线框、监测边界（和房间页的图例一致） */
  cover: "#B3B7C9",
  bound: "#3B4FD8",
  /** 时间轴网格线、悬停线 */
  tlGrid: "rgba(17,20,65,.04)",
  hover: "rgba(27,29,46,.35)",
};
/** 画布配色（监控模式按配色方案传入一套） */
export type ReplayPalette = typeof LIGHT;
const DARK: ReplayPalette = {
  text: "#E6E8F5",
  muted: "#8E95BF",
  line: "#2D3570",
  lane: "#161D4F",
  run: "#3A4380",
  primary: "#7B8CFF",
  density: "#6C7BE0",
  overview: "#4A55A0",
  head: "#FF5A64",
  roomBg: "#121842",
  roomGrid: "rgba(123,140,255,.10)",
  zoneText: "rgba(230,232,245,.75)",
  roomStroke: "#5A64A8",
  elText: "#C9CDE6",
  cover: "#3A4380",
  bound: "#7B8CFF",
  tlGrid: "rgba(123,140,255,.06)",
  hover: "rgba(230,232,245,.4)",
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function fmtSpan(ms: number) {
  if (ms < 6e4) return `${Math.round(ms / 1000)} 秒`;
  if (ms < 36e5) return `${(ms / 6e4).toFixed(ms < 6e5 ? 1 : 0)} 分钟`;
  if (ms < 864e5) return `${(ms / 36e5).toFixed(1)} 小时`;
  return `${(ms / 864e5).toFixed(1)} 天`;
}

export class ReplayEngine {
  detail: RoomDetail | null = null;
  private radars: string[] | null = null;
  private stateFilter: ReadonlySet<StateKey> | null = null;
  data: ReplayData | null = null;
  q0: number;
  q1: number;
  v0: number;
  v1: number;
  t: number;
  playing = false;

  private raf = 0;
  private lastFrame = 0;
  private lastNotify = 0;
  private lastSpan = "";
  private room = { scale: 1, ox: 0, oy: 0 };
  private images = new Map<string, HTMLImageElement>();
  private hover: { x: number; y: number } | null = null;
  private ro: ResizeObserver;
  private off: (() => void)[] = [];
  private C: typeof LIGHT;
  private dark: boolean;
  /** 房间在客户端装修过：家具和墙交给装修层画，画布不再画平台的图 */
  private clientDecor = false;

  constructor(
    private els: ReplayEls,
    private opts: () => ReplayOptions,
    private cb: ReplayCallbacks,
    range: [number, number],
    dark: boolean | ReplayPalette = false,
  ) {
    this.C = typeof dark === "object" ? dark : dark ? DARK : LIGHT;
    this.dark = !!dark;
    [this.q0, this.q1] = range;
    this.v0 = this.q0;
    this.v1 = this.q1;
    this.t = this.q0;
    // 只在尺寸真的变了时才重设画布：重设会清空画布（闪一下），房间视图也会被重置成自适应
    let stageSize = "";
    let tlWidth = -1;
    this.ro = new ResizeObserver(() => {
      const ss = `${els.stage.clientWidth}x${els.stage.clientHeight}`;
      if (ss !== stageSize) {
        stageSize = ss;
        this.resizeRoom();
      }
      if (els.tlWrap.clientWidth !== tlWidth) {
        tlWidth = els.tlWrap.clientWidth;
        this.resizeTimeline();
      }
    });
    this.ro.observe(els.stage);
    this.ro.observe(els.tlWrap);
    this.bindRoom();
    this.bindTimeline();
    this.resizeTimeline();
  }

  destroy() {
    // 先停掉播放标记：已排队的 tick 看到它就不再续帧（开发时热替换后不会留下两份引擎同时在跑）
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    for (const f of this.off) f();
  }

  private listen<K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, opt?: AddEventListenerOptions) {
    el.addEventListener(type, fn, opt);
    this.off.push(() => el.removeEventListener(type, fn, opt));
  }

  // ---------- 外部调用 ----------

  setDetail(d: RoomDetail | null) {
    this.detail = d;
    this.clientDecor = decoratedInClient(d?.designElements);
    this.resizeRoom();
  }

  /** 勾选的雷达：它们的探测范围正常画，其他的淡一些；null = 全部 */
  setRadars(sns: string[] | null) {
    this.radars = sns;
    this.drawRoomBase();
  }

  /** 时间线按姿态 / 睡眠状态筛选；空集合或 null = 显示全部 */
  setStateFilter(states: ReadonlySet<StateKey> | null) {
    this.stateFilter = states && states.size ? new Set(states) : null;
    this.drawTimelineBase();
    if (this.hover) this.showTip(this.hover.x, this.hover.y);
  }

  private matchesPosture(seg: PostureSeg): boolean {
    if (!this.stateFilter) return true;
    if (seg.p === 6 && seg.sleep) return this.stateFilter.has(`s:${seg.sleep}`);
    return this.stateFilter.has(`p:${seg.p}`);
  }

  private matchesSleep(status: SleepStatus): boolean {
    if (!this.stateFilter) return true;
    return this.stateFilter.has(`s:${status}`);
  }

  private matchesMark(m: Mark): boolean {
    if (!this.stateFilter) return true;
    if (m.posture != null) return this.stateFilter.has(`p:${m.posture}`);
    if (m.source === "alert") {
      for (const k of this.stateFilter) {
        if (!k.startsWith("p:")) continue;
        const txt = POSTURES[Number(k.slice(2))]?.text;
        if (txt && m.text.includes(txt)) return true;
      }
    }
    return false;
  }

  setData(data: ReplayData, q0: number, q1: number) {
    this.pause();
    this.data = data;
    this.q0 = q0;
    this.q1 = q1;
    this.resizeTimeline();
    this.fitData();
    const firstSleep = data.sleepLanes.reduce((m, sl) => (sl.segments.length ? Math.min(m, sl.segments[0].s) : m), Infinity);
    const first = data.allTs.length ? data.allTs[0] : data.marks[0] ? data.marks[0].t : isFinite(firstSleep) ? firstSleep : q0;
    this.seek(Math.max(q0, first - 1000));
  }

  /** 换成同一时间段补全后的数据（多人时段的姿态后到），播放位置、视图、播放状态都不变 */
  updateData(data: ReplayData) {
    this.data = data;
    this.resizeTimeline();
    this.renderFrame(true);
  }

  /** 重绘（选项变化后调用） */
  refresh() {
    this.renderFrame(true);
  }

  // ---------- 房间画布 ----------

  private sizeCanvas(cv: HTMLCanvasElement, w: number, h: number) {
    const r = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(w * r));
    cv.height = Math.max(1, Math.round(h * r));
    cv.style.width = w + "px";
    cv.style.height = h + "px";
  }

  private roomBounds() {
    const bg = this.detail?.background ?? { width: 400, height: 400 };
    return { x: 0, y: 0, w: bg.width || 400, h: bg.height || 400 };
  }

  fitRoom() {
    const W = this.els.stage.clientWidth;
    const H = this.els.stage.clientHeight;
    const m = 32;
    // 视图 = 房间 + 各雷达的监测边界（边界可能伸出房间，和房间页一样都要看得到）
    const r = this.roomBounds();
    let [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h];
    for (const el of this.detail?.elements ?? []) {
      const qc = el.qingLanConfig as QlConfig | undefined;
      if (!qc?.container) continue;
      const bd = boundRect(qc);
      [x0, y0, x1, y1] = [Math.min(x0, bd.x), Math.min(y0, bd.y), Math.max(x1, bd.x + bd.width), Math.max(y1, bd.y + bd.height)];
    }
    const b = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    const scale = Math.max(0.05, Math.min((W - 2 * m) / b.w, (H - 2 * m) / b.h));
    this.room = { scale, ox: (W - b.w * scale) / 2 - b.x * scale, oy: (H - b.h * scale) / 2 - b.y * scale };
    this.drawRoomBase();
    this.drawRoomDyn();
  }

  private resizeRoom() {
    const W = this.els.stage.clientWidth;
    const H = this.els.stage.clientHeight;
    this.sizeCanvas(this.els.roomFloor, W, H);
    this.sizeCanvas(this.els.roomBase, W, H);
    this.sizeCanvas(this.els.roomDyn, W, H);
    if (this.detail) this.fitRoom();
  }

  zoomRoom(factor: number, cx = this.els.stage.clientWidth / 2, cy = this.els.stage.clientHeight / 2) {
    const r = this.room;
    const scale = clamp(r.scale * factor, 0.05, 20);
    const k = scale / r.scale;
    this.room = { scale, ox: cx - k * (cx - r.ox), oy: cy - k * (cy - r.oy) };
    this.drawRoomBase();
    this.drawRoomDyn();
  }

  private getImage(src?: string) {
    if (!src) return null;
    let img = this.images.get(src);
    if (!img) {
      img = new Image();
      img.onload = () => this.drawRoomBase();
      img.onerror = () => console.warn("[姿态回放] 图片加载失败", src, img!.src);
      img.src = assetUrl(src);
      this.images.set(src, img);
    }
    return img;
  }

  private worldTransform(ctx: CanvasRenderingContext2D) {
    const r = window.devicePixelRatio || 1;
    const v = this.room;
    ctx.setTransform(r * v.scale, 0, 0, r * v.scale, r * v.ox, r * v.oy);
  }

  private drawElement(ctx: CanvasRenderingContext2D, el: RoomEl, s: number) {
    const w = el.width ?? 0;
    const h = el.height ?? 0;
    const img = this.getImage(el.src);
    const qc = el.qingLanConfig;
    ctx.save();
    if (el.type === 3 && qc?.container) {
      // 与平台一致：雷达图标以中心对齐，位置取 radar + container（不是元素自身的 x/y）
      ctx.translate((qc.radar?.x ?? 0) + qc.container.x, (qc.radar?.y ?? 0) + qc.container.y);
      if (el.rotation) ctx.rotate((el.rotation * Math.PI) / 180);
      if (img?.complete && img.naturalWidth) ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.restore();
      return;
    }
    ctx.translate(el.x ?? 0, el.y ?? 0);
    if (el.rotation) ctx.rotate((el.rotation * Math.PI) / 180);
    if (el.scaleX || el.scaleY) ctx.scale(el.scaleX || 1, el.scaleY || 1);
    if (el.opacity != null) ctx.globalAlpha = el.opacity;
    if (el.type === 1) {
      for (const child of el.children ?? []) this.drawElement(ctx, child, s);
    } else if (el.type === 5) {
      ctx.fillStyle = el.fill || this.C.elText;
      ctx.font = `${el.fontSize || 14}px sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText(el.text || "", 0, 0);
    } else if (el.type === 6 && Array.isArray(el.points)) {
      ctx.strokeStyle = el.stroke || "#333";
      ctx.lineWidth = el.strokeWidth || 1;
      ctx.beginPath();
      for (let i = 0; i + 1 < el.points.length; i += 2) {
        if (i) ctx.lineTo(el.points[i], el.points[i + 1]);
        else ctx.moveTo(el.points[i], el.points[i + 1]);
      }
      ctx.stroke();
    } else if (img?.complete && img.naturalWidth) {
      ctx.drawImage(img, 0, 0, w, h);
    } else if (el.type === 2 || el.fill || el.stroke) {
      ctx.beginPath();
      if (el.cornerRadius && ctx.roundRect) ctx.roundRect(0, 0, w, h, el.cornerRadius);
      else ctx.rect(0, 0, w, h);
      if (el.fill) {
        ctx.fillStyle = el.fill;
        ctx.fill();
      }
      ctx.strokeStyle = el.stroke || "#bbb";
      ctx.lineWidth = el.stroke ? el.strokeWidth || 1 : 1 / s;
      ctx.stroke();
    } else {
      ctx.strokeStyle = "#bbb";
      ctx.lineWidth = 1 / s;
      ctx.strokeRect(0, 0, w, h);
    }
    ctx.restore();
  }

  private drawRoomBase() {
    const fl = this.els.roomFloor;
    const ctx = fl.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, fl.width, fl.height);
    const top = this.els.roomBase;
    const tctx = top.getContext("2d")!;
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.clearRect(0, 0, top.width, top.height);
    if (!this.detail) return;
    const s = this.room.scale;
    const bg = this.detail.background ?? {};
    const b = this.roomBounds();
    const v = this.room;
    this.els.decor.setAttribute("transform", `translate(${v.ox} ${v.oy}) scale(${v.scale})`);
    this.worldTransform(ctx);
    this.worldTransform(tctx);
    // 房间底色；背景为图片时是户型底图，否则画 1m 网格
    // 深色时不用布置里的底色（多半是白色）；客户端装修的房间和其他平面图一样用自己的底色
    ctx.fillStyle = this.dark || this.clientDecor ? this.C.roomBg : bg.fill || this.C.roomBg;
    ctx.beginPath();
    ctx.rect(b.x, b.y, b.w, b.h);
    ctx.fill();
    const bgImg = this.getImage(bg.src);
    if (bgImg?.complete && bgImg.naturalWidth) {
      ctx.drawImage(bgImg, b.x, b.y, b.w, b.h);
    } else if (!bg.src) {
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = this.C.roomGrid;
      ctx.lineWidth = 1 / s;
      for (let x = 100; x < b.w; x += 100) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, b.h);
        ctx.stroke();
      }
      for (let y = 100; y < b.h; y += 100) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(b.w, y);
        ctx.stroke();
      }
      ctx.restore();
    }
    this.drawRoomTop(tctx, s, b);
  }

  /** 画在装修层上面的：雷达范围、区域、雷达；平台风格时还有家具和墙 */
  private drawRoomTop(ctx: CanvasRenderingContext2D, s: number, b: { x: number; y: number; w: number; h: number }) {
    const bg = this.detail?.background ?? {};
    const elements = this.detail?.elements ?? [];
    // 雷达覆盖范围：最大探测范围（灰虚线）+ 监测边界（淡蓝底、蓝虚线），房间坐标
    for (const el of elements) {
      const qc = el.qingLanConfig as QlConfig | undefined;
      if (!qc?.container) continue;
      const c = containerRect(qc);
      const bd = boundRect(qc);
      ctx.save();
      const a = !this.radars || (el.sn && this.radars.includes(el.sn)) ? 1 : 0.35;
      ctx.globalAlpha = a;
      ctx.lineWidth = 1 / s;
      ctx.setLineDash([3 / s, 5 / s]);
      ctx.strokeStyle = this.C.cover;
      ctx.strokeRect(c.x, c.y, c.width, c.height);
      ctx.fillStyle = this.C.bound;
      ctx.globalAlpha = a * 0.05;
      ctx.fillRect(bd.x, bd.y, bd.width, bd.height);
      ctx.globalAlpha = a;
      ctx.lineWidth = 1.5 / s;
      ctx.setLineDash([10 / s, 6 / s]);
      ctx.strokeStyle = this.C.bound;
      ctx.strokeRect(bd.x, bd.y, bd.width, bd.height);
      ctx.restore();
    }
    // 雷达区域（门、监护床等），坐标在雷达 container 坐标系内
    for (const el of elements) {
      const qc = el.qingLanConfig;
      if (!qc?.container) continue;
      for (const rg of qc.ranges ?? []) {
        const x = qc.container.x + rg.x;
        const y = qc.container.y + rg.y;
        ctx.fillStyle = rg.fill || "rgba(59,79,216,.2)";
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x, y, rg.width, rg.height);
        ctx.globalAlpha = 1;
        if (rg.text) {
          ctx.fillStyle = this.C.zoneText;
          ctx.font = `${12 / s}px sans-serif`;
          ctx.textBaseline = "top";
          ctx.fillText(rg.text, x + 4 / s, y + 4 / s);
        }
      }
    }
    for (const el of elements) if (!this.clientDecor || !isDecor(el as PlanElement)) this.drawElement(ctx, el, s);
    if (this.clientDecor) return;
    ctx.lineWidth = bg.strokeWidth || 2;
    ctx.strokeStyle = bg.stroke || this.C.roomStroke;
    ctx.strokeRect(b.x, b.y, b.w, b.h);
  }

  private drawRoomDyn() {
    const cv = this.els.roomDyn;
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!this.data) return;
    const v = this.room;
    const r = window.devicePixelRatio || 1;
    const t = this.t;
    const trailMs = (this.opts().trail || 0) * 1000;
    const toScreen = (x: number, y: number) => [v.ox + x * v.scale, v.oy + y * v.scale] as const;

    // 平台告警（如告警记录里有疑似坐地/跌倒但姿态时间线未记录对应姿态段）在触发雷达上画脉冲提示圈
    const activeAlerts = activeAlertsAt(this.data.marks, t);
    if (activeAlerts.length && this.detail?.elements?.length) {
      const seenSn = new Set<string>();
      ctx.setTransform(r, 0, 0, r, 0, 0);
      for (const m of activeAlerts) {
        if (seenSn.has(m.sn)) continue;
        seenSn.add(m.sn);
        const el = this.detail.elements.find((x) => x.sn === m.sn && x.qingLanConfig?.container);
        const qc = el?.qingLanConfig;
        if (!qc?.container) continue;
        const [rx, ry] = toScreen((qc.radar?.x ?? 0) + qc.container.x, (qc.radar?.y ?? 0) + qc.container.y);
        const pulse = 20 + 10 * Math.abs(Math.sin(performance.now() / 280));
        ctx.beginPath();
        ctx.arc(rx, ry, pulse, 0, Math.PI * 2);
        ctx.fillStyle = m.color;
        ctx.globalAlpha = 0.16;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = m.color;
        ctx.globalAlpha = 0.7;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    for (const tr of this.data.tracks) {
      // 尾迹：沿插值曲线画到当前位置，越旧越淡越细
      if (trailMs > 0 && tr.points.length) {
        const pts = tr.points;
        const t0 = t - trailMs;
        const i0 = Math.max(0, lowerBound(pts, t0, (p) => p.t) - 1);
        const i1 = lowerBound(pts, t + 1, (p) => p.t);
        ctx.setTransform(r, 0, 0, r, 0, 0);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = tr.color;
        for (let i = i0; i < i1; i++) {
          if (!linked(pts[i], pts[i + 1])) continue;
          const ta = Math.max(pts[i].t, t0);
          const tb = Math.min(pts[i + 1].t, t);
          if (tb <= ta) continue;
          const n = clamp(Math.ceil((tb - ta) / 250), 1, 8);
          let [px, py] = toScreen(...interpAt(pts, i, ta));
          for (let k = 1; k <= n; k++) {
            const tk = ta + ((tb - ta) * k) / n;
            const [x, y] = toScreen(...interpAt(pts, i, tk));
            const f = 1 - (t - tk) / trailMs;
            ctx.globalAlpha = 0.1 + 0.8 * f;
            ctx.lineWidth = 1 + 3 * f;
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(x, y);
            ctx.stroke();
            px = x;
            py = y;
          }
        }
        ctx.globalAlpha = 1;
      }
      // 当前位置
      const s = trackStateAt(tr, t);
      if (!s || s.x == null || s.y == null) continue;
      const [sx, sy] = toScreen(s.x, s.y);
      const pdef = stateDisplay(s.posture, s.sleep);
      const fill = pdef ? pdef.color : tr.color;
      ctx.setTransform(r, 0, 0, r, 0, 0);
      const alpha = (s.stale ? 0.55 : 1) * s.alpha;
      ctx.globalAlpha = alpha;
      if (pdef?.alarm) {
        const pulse = 14 + 6 * Math.abs(Math.sin(performance.now() / 250));
        ctx.beginPath();
        ctx.arc(sx, sy, pulse, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.globalAlpha = 0.25 * alpha;
        ctx.fill();
        ctx.globalAlpha = alpha;
      }
      ctx.beginPath();
      ctx.arc(sx, sy, 9, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = tr.color;
      if (s.stale) ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(sx, sy, 9, 0, Math.PI * 2);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#fff";
      ctx.stroke();
      // 标签
      const label = `${tr.label} ${pdef ? pdef.text : ""}`.trim();
      ctx.font = FONT;
      const w = ctx.measureText(label).width + 12;
      const lx = sx - w / 2;
      const ly = sy - 34;
      ctx.globalAlpha = 0.92 * s.alpha;
      ctx.fillStyle = pdef ? pdef.color : "#5B6078";
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(lx, ly, w, 20, 4);
      else ctx.rect(lx, ly, w, 20);
      ctx.fill();
      ctx.globalAlpha = s.alpha;
      ctx.fillStyle = "#fff";
      ctx.textBaseline = "middle";
      ctx.fillText(label, lx + 6, ly + 10);
    }
    ctx.globalAlpha = 1;
  }

  private bindRoom() {
    const stage = this.els.stage;
    this.listen(
      stage,
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = stage.getBoundingClientRect();
        this.zoomRoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false },
    );
    this.listen(stage, "pointerdown", (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("button, .rp-legend")) return;
      stage.setPointerCapture(e.pointerId);
      stage.classList.add("panning");
      let lx = e.clientX;
      let ly = e.clientY;
      const move = (ev: PointerEvent) => {
        this.room.ox += ev.clientX - lx;
        this.room.oy += ev.clientY - ly;
        lx = ev.clientX;
        ly = ev.clientY;
        this.drawRoomBase();
        this.drawRoomDyn();
      };
      const up = () => {
        stage.classList.remove("panning");
        stage.removeEventListener("pointermove", move);
        stage.removeEventListener("pointerup", up);
      };
      stage.addEventListener("pointermove", move);
      stage.addEventListener("pointerup", up);
    });
  }

  // ---------- 时间轴 ----------

  private tlLayout() {
    const trackCount = this.data ? this.data.tracks.length : 0;
    const sleepCount = this.data ? this.data.sleepLanes.length : 0;
    const n = Math.max(1, trackCount + sleepCount);
    const densTop = TL.AXIS_Y + TL.AXIS_H;
    const lanesTop = densTop + TL.DENS_H + 6;
    const sleepTop = lanesTop + trackCount * (TL.LANE_H + TL.LANE_GAP);
    const evTop = lanesTop + n * (TL.LANE_H + TL.LANE_GAP);
    return { densTop, lanesTop, sleepTop, evTop, height: evTop + TL.EV_H + 8 };
  }
  private plotW = () => this.els.tlWrap.clientWidth - TL.GUTTER - TL.RIGHT;
  private xOf = (t: number) => TL.GUTTER + ((t - this.v0) / (this.v1 - this.v0)) * this.plotW();
  private tOf = (x: number) => this.v0 + ((x - TL.GUTTER) / this.plotW()) * (this.v1 - this.v0);
  private xOv = (t: number) => TL.GUTTER + ((t - this.q0) / (this.q1 - this.q0)) * this.plotW();
  private tOv = (x: number) => this.q0 + ((x - TL.GUTTER) / this.plotW()) * (this.q1 - this.q0);
  private inView = (t: number) => t >= this.v0 && t <= this.v1;

  private resizeTimeline() {
    const L = this.tlLayout();
    this.els.tlWrap.style.height = L.height + "px";
    this.sizeCanvas(this.els.tlBase, this.els.tlWrap.clientWidth, L.height);
    this.sizeCanvas(this.els.tlOver, this.els.tlWrap.clientWidth, L.height);
    this.drawTimelineBase();
    this.drawTimelineOverlay();
  }

  private clampView() {
    const full = this.q1 - this.q0;
    const span = clamp(this.v1 - this.v0, Math.min(MIN_VIEW_SPAN, full), full);
    if (this.v0 < this.q0) this.v0 = this.q0;
    this.v1 = this.v0 + span;
    if (this.v1 > this.q1) {
      this.v1 = this.q1;
      this.v0 = this.q1 - span;
    }
  }

  setView(v0: number, v1: number) {
    this.v0 = v0;
    this.v1 = v1;
    this.clampView();
    this.drawTimelineBase();
    this.drawTimelineOverlay(this.hover?.x);
    if (this.hover) this.showTip(this.hover.x, this.hover.y);
    else this.els.tip.style.display = "none";
    this.cb.onViewRange?.(this.v0, this.v1);
  }

  zoomTimeline(factor: number, anchorT?: number) {
    const anchor = anchorT ?? (this.inView(this.t) ? this.t : (this.v0 + this.v1) / 2);
    const span = (this.v1 - this.v0) * factor;
    const k = (anchor - this.v0) / (this.v1 - this.v0);
    const full = this.q1 - this.q0;
    const s2 = clamp(span, Math.min(MIN_VIEW_SPAN, full), full);
    this.setView(anchor - k * s2, anchor - k * s2 + s2);
  }

  viewAll() {
    this.setView(this.q0, this.q1);
  }

  fitData() {
    const d = this.data;
    if (!d) return;
    let a = Infinity;
    let b = -Infinity;
    if (!this.stateFilter && d.allTs.length) {
      a = d.allTs[0];
      b = d.allTs[d.allTs.length - 1];
    }
    for (const tr of d.tracks) {
      for (const seg of tr.postures) {
        if (!this.matchesPosture(seg)) continue;
        if (seg.s < a) a = seg.s;
        if (seg.e > b) b = seg.e;
      }
    }
    for (const sl of d.sleepLanes) {
      for (const seg of sl.segments) {
        if (!this.matchesSleep(seg.status)) continue;
        if (seg.s < a) a = seg.s;
        if (seg.e > b) b = seg.e;
      }
    }
    for (const m of d.marks) {
      if (!this.matchesMark(m)) continue;
      if (m.t < a) a = m.t;
      if (m.t > b) b = m.t;
    }
    if (!isFinite(a)) return this.setView(this.q0, this.q1);
    const padMs = Math.max(30000, (b - a) * 0.03);
    this.setView(a - padMs, b + padMs);
  }

  private pickStep(span: number, width: number) {
    for (const s of TICK_STEPS) if ((s / span) * width >= 90) return s;
    return TICK_STEPS[TICK_STEPS.length - 1];
  }

  private drawTimelineBase() {
    const cv = this.els.tlBase;
    const ctx = cv.getContext("2d")!;
    const W = this.els.tlWrap.clientWidth;
    const L = this.tlLayout();
    const r = window.devicePixelRatio || 1;
    const pw = this.plotW();
    ctx.setTransform(r, 0, 0, r, 0, 0);
    ctx.clearRect(0, 0, W, L.height);
    const spanText = fmtSpan(this.v1 - this.v0);
    if (spanText !== this.lastSpan) {
      this.lastSpan = spanText;
      this.cb.onView(spanText);
    }
    ctx.font = FONT;
    ctx.textBaseline = "middle";
    const d = this.data;

    // 全局导航条
    ctx.fillStyle = this.C.lane;
    ctx.fillRect(TL.GUTTER, TL.OV_Y, pw, TL.OV_H);
    if (this.stateFilter && d) {
      for (const alarmPass of [false, true]) {
        for (const tr of d.tracks) {
          for (const seg of tr.postures) {
            if (seg.e < this.q0 || seg.s > this.q1 || !this.matchesPosture(seg)) continue;
            const pdef = stateDisplay(seg.p, seg.sleep);
            if (!!pdef?.alarm !== alarmPass) continue;
            const x0 = Math.max(TL.GUTTER, this.xOv(seg.s));
            const x1 = Math.min(TL.GUTTER + pw, this.xOv(seg.e));
            const w = Math.min(TL.GUTTER + pw - x0, Math.max(alarmPass ? 2.5 : 1.5, x1 - x0));
            if (w > 0) {
              ctx.fillStyle = pdef ? pdef.color : "#C9CDDC";
              ctx.fillRect(x0, TL.OV_Y, w, TL.OV_H);
            }
          }
        }
      }
      for (const sl of d.sleepLanes) {
        for (const seg of sl.segments) {
          if (seg.e < this.q0 || seg.s > this.q1 || !this.matchesSleep(seg.status)) continue;
          const x0 = Math.max(TL.GUTTER, this.xOv(seg.s));
          const x1 = Math.min(TL.GUTTER + pw, this.xOv(seg.e));
          const w = Math.min(TL.GUTTER + pw - x0, Math.max(1.5, x1 - x0));
          if (w > 0) {
            ctx.fillStyle = SLEEP_STATES[seg.status].color;
            ctx.fillRect(x0, TL.OV_Y, w, TL.OV_H);
          }
        }
      }
    } else if (d?.allTs.length) {
      const bins = Math.max(1, Math.floor(pw / 2));
      const binMs = (this.q1 - this.q0) / bins;
      ctx.fillStyle = this.C.overview;
      for (let i = 0; i < bins; i++) {
        const a = lowerBound(d.allTs, this.q0 + i * binMs);
        const b = lowerBound(d.allTs, this.q0 + (i + 1) * binMs);
        if (b > a) ctx.fillRect(TL.GUTTER + i * 2, TL.OV_Y, 2, TL.OV_H);
      }
      for (const m of d.marks)
        if (m.alarm) {
          ctx.fillStyle = m.color;
          ctx.fillRect(this.xOv(m.t) - 0.5, TL.OV_Y, 1.5, TL.OV_H);
        }
    } else if (d?.sleepLanes.length) {
      for (const sl of d.sleepLanes)
        for (const seg of sl.segments) {
          const x0 = Math.max(TL.GUTTER, this.xOv(seg.s));
          const x1 = Math.min(TL.GUTTER + pw, this.xOv(seg.e));
          if (x1 > x0) {
            ctx.fillStyle = SLEEP_STATES[seg.status].color;
            ctx.fillRect(x0, TL.OV_Y, Math.max(1, x1 - x0), TL.OV_H);
          }
        }
    }
    const vx0 = this.xOv(this.v0);
    const vx1 = Math.max(this.xOv(this.v1), vx0 + 3);
    ctx.fillStyle = "rgba(59,79,216,.12)";
    ctx.fillRect(vx0, TL.OV_Y - 2, vx1 - vx0, TL.OV_H + 4);
    ctx.strokeStyle = this.C.primary;
    ctx.lineWidth = 1;
    ctx.strokeRect(vx0 + 0.5, TL.OV_Y - 1.5, vx1 - vx0 - 1, TL.OV_H + 3);
    ctx.fillStyle = this.C.muted;
    ctx.fillText("全局", 8, TL.OV_Y + TL.OV_H / 2);

    // 刻度（严格对齐到平台真实时区的整秒 / 整分 / 整点 / 零点，不看本机时区）
    const span = this.v1 - this.v0;
    const step = this.pickStep(span, pw);
    const axisLine = TL.AXIS_Y + TL.AXIS_H;
    ctx.strokeStyle = this.C.line;
    ctx.beginPath();
    ctx.moveTo(TL.GUTTER, axisLine + 0.5);
    ctx.lineTo(TL.GUTTER + pw, axisLine + 0.5);
    ctx.stroke();
    let lastDay = "";
    for (const tick of platformTicks(this.v0, this.v1, step)) {
      const x = Math.round(this.xOf(tick)) + 0.5;
      const p = platformParts(tick);
      ctx.strokeStyle = this.C.line;
      ctx.beginPath();
      ctx.moveTo(x, axisLine - 5);
      ctx.lineTo(x, axisLine);
      ctx.stroke();
      ctx.strokeStyle = this.C.tlGrid;
      ctx.beginPath();
      ctx.moveTo(x, axisLine);
      ctx.lineTo(x, L.evTop + TL.EV_H);
      ctx.stroke();
      ctx.fillStyle = this.C.text;
      ctx.textAlign = "center";
      ctx.fillText(step < 6e4 ? fmtTime(tick) : fmtTime(tick).slice(0, 5), x, axisLine - 12);
      const day = `${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
      if (day !== lastDay) {
        ctx.fillStyle = this.C.muted;
        ctx.fillText(day, x, axisLine - 25);
        lastDay = day;
      }
    }
    ctx.textAlign = "left";

    // 轨迹点密度
    ctx.fillStyle = this.C.muted;
    ctx.fillText("轨迹点", 8, L.densTop + TL.DENS_H / 2 + 2);
    if (d?.allTs.length) {
      const bins = Math.max(1, Math.floor(pw / 2));
      const binMs = span / bins;
      const counts = new Array<number>(bins);
      let max = 1;
      for (let i = 0; i < bins; i++) {
        const a = lowerBound(d.allTs, this.v0 + i * binMs);
        const b = lowerBound(d.allTs, this.v0 + (i + 1) * binMs);
        counts[i] = b - a;
        if (counts[i] > max) max = counts[i];
      }
      ctx.fillStyle = this.C.density;
      for (let i = 0; i < bins; i++) {
        if (!counts[i]) continue;
        const h = Math.max(2, (counts[i] / max) * (TL.DENS_H - 2));
        ctx.fillRect(TL.GUTTER + i * 2, L.densTop + TL.DENS_H - h + 2, 1.6, h);
      }
    }

    // 每个目标一条泳道：灰色 = 有轨迹，彩色 = 姿态
    const tracks = d ? d.tracks : [];
    tracks.forEach((tr, i) => {
      const y = L.lanesTop + i * (TL.LANE_H + TL.LANE_GAP);
      ctx.fillStyle = tr.color;
      ctx.beginPath();
      ctx.arc(12, y + TL.LANE_H / 2, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = this.C.text;
      let label = tr.label;
      while (ctx.measureText(label).width > TL.GUTTER - 28 && label.length > 2) label = label.slice(0, -2) + "…";
      ctx.fillText(label, 20, y + TL.LANE_H / 2 + 1);
      ctx.fillStyle = this.C.lane;
      ctx.fillRect(TL.GUTTER, y, pw, TL.LANE_H);
      if (!this.stateFilter) {
        ctx.fillStyle = this.C.run;
        for (const [a, b] of tr.runs) {
          if (b < this.v0 || a > this.v1) continue;
          const x0 = Math.max(TL.GUTTER, this.xOf(a));
          const x1 = Math.min(TL.GUTTER + pw, this.xOf(b));
          ctx.fillRect(x0, y + TL.LANE_H - 4, Math.max(1, x1 - x0), 4);
        }
      }
      // 先画普通姿态，再把告警姿态画在上层并给足最小宽度，避免 1 秒的疑似坐地 / 疑似跌倒被相邻普通姿态盖住
      for (const alarmPass of [false, true]) {
        for (const seg of tr.postures) {
          if (seg.e < this.v0 || seg.s > this.v1 || !this.matchesPosture(seg)) continue;
          const pdef = stateDisplay(seg.p, seg.sleep);
          if (!!pdef?.alarm !== alarmPass) continue;
          const x0 = Math.max(TL.GUTTER, this.xOf(seg.s));
          const x1 = Math.min(TL.GUTTER + pw, this.xOf(seg.e));
          ctx.fillStyle = pdef ? pdef.color : "#C9CDDC";
          ctx.fillRect(x0, y + (alarmPass ? 0 : 2), Math.max(alarmPass ? 3 : 1, x1 - x0), TL.LANE_H - (alarmPass ? 2 : 6));
        }
      }
    });
    const sleepLanes = d ? d.sleepLanes : [];
    sleepLanes.forEach((sl, i) => {
      const y = L.sleepTop + i * (TL.LANE_H + TL.LANE_GAP);
      ctx.fillStyle = this.C.muted;
      let label = sl.label;
      while (ctx.measureText(label).width > TL.GUTTER - 16 && label.length > 2) label = label.slice(0, -2) + "…";
      ctx.fillText(label, 8, y + TL.LANE_H / 2 + 1);
      ctx.fillStyle = this.C.lane;
      ctx.fillRect(TL.GUTTER, y, pw, TL.LANE_H);
      for (const seg of sl.segments) {
        if (seg.e < this.v0 || seg.s > this.v1 || !this.matchesSleep(seg.status)) continue;
        const x0 = Math.max(TL.GUTTER, this.xOf(seg.s));
        const x1 = Math.min(TL.GUTTER + pw, this.xOf(seg.e));
        ctx.fillStyle = SLEEP_STATES[seg.status].color;
        ctx.fillRect(x0, y + 2, Math.max(1, x1 - x0), TL.LANE_H - 6);
      }
    });
    if (!tracks.length && !sleepLanes.length) {
      ctx.fillStyle = this.C.muted;
      ctx.fillText(d ? "这段时间没有轨迹和姿态数据" : "查询后显示", TL.GUTTER + 8, L.lanesTop + TL.LANE_H / 2);
    }

    // 事件：进出房间 / 区域、姿态事件、离床告警；告警画在上层、加宽
    ctx.fillStyle = this.C.muted;
    ctx.fillText("事件", 8, L.evTop + TL.EV_H / 2 + 1);
    ctx.fillStyle = this.C.lane;
    ctx.fillRect(TL.GUTTER, L.evTop, pw, TL.EV_H);
    if (d) {
      for (const alarm of [false, true])
        for (const m of d.marks) {
          if (m.alarm !== alarm || m.t < this.v0 || m.t > this.v1 || !this.matchesMark(m)) continue;
          ctx.fillStyle = m.color;
          ctx.fillRect(this.xOf(m.t) - (alarm ? 1.5 : 1), L.evTop, alarm ? 3 : 2, TL.EV_H);
        }
    }
  }

  private drawTimelineOverlay(hoverX?: number | null) {
    const cv = this.els.tlOver;
    const ctx = cv.getContext("2d")!;
    const W = this.els.tlWrap.clientWidth;
    const L = this.tlLayout();
    const r = window.devicePixelRatio || 1;
    ctx.setTransform(r, 0, 0, r, 0, 0);
    ctx.clearRect(0, 0, W, L.height);
    if (hoverX != null) {
      ctx.strokeStyle = this.C.hover;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hoverX + 0.5, TL.AXIS_Y + TL.AXIS_H);
      ctx.lineTo(hoverX + 0.5, L.height);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // 全局导航条上的播放头
    ctx.fillStyle = this.C.head;
    ctx.fillRect(this.xOv(this.t) - 1, TL.OV_Y - 2, 2, TL.OV_H + 4);
    if (!this.inView(this.t)) return;
    const x = Math.round(this.xOf(this.t)) + 0.5;
    const top = TL.AXIS_Y + TL.AXIS_H;
    ctx.strokeStyle = this.C.head;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, L.height);
    ctx.stroke();
    ctx.fillStyle = this.C.head;
    ctx.beginPath();
    ctx.moveTo(x - 6, top - 7);
    ctx.lineTo(x + 6, top - 7);
    ctx.lineTo(x, top);
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 1;
  }

  private showTip(x: number, y: number) {
    const d = this.data;
    const L = this.tlLayout();
    const tip = this.els.tip;
    if (x < TL.GUTTER || x > TL.GUTTER + this.plotW() || y < TL.AXIS_Y) {
      tip.style.display = "none";
      return;
    }
    const t = this.tOf(x);
    const lines = [`<b>${fmt(t)}</b>`];
    if (d) {
      const laneIdx = Math.floor((y - L.lanesTop) / (TL.LANE_H + TL.LANE_GAP));
      d.tracks.forEach((tr, i) => {
        const seg = postureSegAt(tr, t);
        const visibleSeg = seg && this.matchesPosture(seg) ? seg : undefined;
        const pdef = visibleSeg ? stateDisplay(visibleSeg.p, visibleSeg.sleep) : undefined;
        if (pdef || i === laneIdx) {
          lines.push(`<i style="background:${tr.color}"></i>${esc(tr.label)}：${pdef ? pdef.text : "—"}`);
        }
      });
      const slIdx = laneIdx - d.tracks.length;
      d.sleepLanes.forEach((sl, i) => {
        const rawSt = sleepAt(sl.segments, t);
        const st = rawSt && this.matchesSleep(rawSt) ? rawSt : null;
        if (st || i === slIdx) {
          const sdef = st ? SLEEP_STATES[st] : undefined;
          lines.push(`<i style="background:${sdef ? sdef.color : this.C.muted}"></i>${esc(sl.label)}：${sdef ? sdef.short : "—"}`);
        }
      });
      const tol = ((this.v1 - this.v0) / this.plotW()) * 4;
      for (const m of d.marks.filter((m) => this.matchesMark(m) && Math.abs(m.t - t) <= tol).slice(0, 5)) {
        const tag = m.source === "alert" ? "（平台告警）" : "";
        lines.push(`<i style="background:${m.color}"></i>${fmtTime(m.t)} ${esc(m.text)}${tag}`);
      }
    }
    tip.innerHTML = lines.join("<br>");
    tip.style.display = "block";
    const tw = tip.offsetWidth;
    const W = this.els.tlWrap.clientWidth;
    tip.style.left = clamp(x + 12, 0, W - tw) + "px";
    tip.style.top = Math.max(0, y - tip.offsetHeight - 8) + "px";
  }

  private bindTimeline() {
    const ov = this.els.tlOver;
    // 滚轮缩放（Shift+滚轮平移）、拖动平移、单击定位、导航条拖动、双击放大
    this.listen(
      ov,
      "wheel",
      (e) => {
        e.preventDefault();
        if (!this.data) return;
        if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          const dv = ((e.deltaX || e.deltaY) / this.plotW()) * (this.v1 - this.v0);
          this.setView(this.v0 + dv, this.v1 + dv);
        } else {
          const delta = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
          const anchor = e.offsetX >= TL.GUTTER ? this.tOf(e.offsetX) : this.t;
          this.zoomTimeline(Math.exp(clamp(delta, -1500, 1500) * 0.002), anchor);
        }
      },
      { passive: false },
    );
    this.listen(ov, "pointerdown", (e) => {
      if (e.button !== 0 || !this.data) return;
      ov.setPointerCapture(e.pointerId);
      const inOverview = e.offsetY <= TL.OV_Y + TL.OV_H + 4;
      const startX = e.offsetX;
      const v0 = this.v0;
      const v1 = this.v1;
      let moved = false;
      if (inOverview) {
        const c = this.tOv(startX);
        this.setView(c - (v1 - v0) / 2, c + (v1 - v0) / 2);
      }
      const move = (ev: PointerEvent) => {
        const dx = ev.offsetX - startX;
        if (Math.abs(dx) > 3) moved = true;
        if (inOverview) {
          const c = this.tOv(ev.offsetX);
          this.setView(c - (v1 - v0) / 2, c + (v1 - v0) / 2);
        } else if (moved) {
          const dv = (-dx / this.plotW()) * (v1 - v0);
          this.setView(v0 + dv, v1 + dv);
        }
      };
      const up = (ev: PointerEvent) => {
        ov.removeEventListener("pointermove", move);
        ov.removeEventListener("pointerup", up);
        if (!inOverview && !moved && ev.offsetX >= TL.GUTTER) this.seek(this.tOf(ev.offsetX));
      };
      ov.addEventListener("pointermove", move);
      ov.addEventListener("pointerup", up);
    });
    this.listen(ov, "dblclick", (e) => {
      if (this.data && e.offsetX >= TL.GUTTER) this.zoomTimeline(0.5, this.tOf(e.offsetX));
    });
    this.listen(ov, "mousemove", (e) => {
      this.hover = { x: e.offsetX, y: e.offsetY };
      this.drawTimelineOverlay(e.offsetX >= TL.GUTTER && e.offsetY > TL.AXIS_Y ? e.offsetX : null);
      this.showTip(e.offsetX, e.offsetY);
    });
    this.listen(ov, "mouseleave", () => {
      this.hover = null;
      this.els.tip.style.display = "none";
      this.drawTimelineOverlay();
    });
  }

  // ---------- 播放 ----------

  seek(t: number, fromPlayback = false) {
    this.t = clamp(t, this.q0, this.q1);
    if (this.opts().follow && !this.inView(this.t)) {
      const span = this.v1 - this.v0;
      const v0 = fromPlayback ? this.t - span * 0.1 : this.t - span / 2;
      this.setView(v0, v0 + span);
    } else {
      this.drawTimelineOverlay(this.hover?.x);
    }
    this.renderFrame(!this.playing);
  }

  private renderFrame(force = false) {
    this.drawRoomDyn();
    const now = performance.now();
    if (force || now - this.lastNotify > 150) {
      this.lastNotify = now;
      this.cb.onTime(this.t);
    }
  }

  play() {
    if (!this.data) return;
    if (this.t >= this.q1) this.t = this.q0;
    this.playing = true;
    this.cb.onPlaying(true);
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.cb.onPlaying(false);
    this.renderFrame(true);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  private tick = (nowMs: number) => {
    if (!this.playing || !this.data) return;
    const dt = Math.min(200, nowMs - this.lastFrame);
    this.lastFrame = nowMs;
    const o = this.opts();
    let t = this.t + dt * (o.speed || 1);
    const d = this.data;
    // 跳过无人时段：画面上一个目标都没有、下一个点还在 3 秒以后，就直接跳到它前面
    if (o.skip && d.allTs.length && !d.tracks.some((tr) => trackStateAt(tr, t))) {
      const next = d.allTs[lowerBound(d.allTs, t)] ?? Infinity;
      if (next - t > 3000) {
        const nextMark = d.marks[lowerBound(d.marks, t, (m) => m.t)];
        const target = Math.min(next, nextMark ? nextMark.t : Infinity);
        if (isFinite(target)) t = Math.max(t, target - 500);
      }
    }
    if (t >= this.q1) {
      this.seek(this.q1, true);
      this.pause();
      return;
    }
    this.seek(t, true);
    this.raf = requestAnimationFrame(this.tick);
  };

  /**
   * 跳到上一个 / 下一个事件或告警，正好落在事件时刻，暂停时看到的就是事件发生时的姿态和位置
   * （以前提前 2 秒，暂停时显示的是事件前的状态，例如点"床上坐起"却显示"在床"）
   */
  jumpMark(dir: 1 | -1, list?: Mark[]) {
    const marks = list ?? this.data?.marks ?? [];
    if (!marks.length) return;
    const m = dir > 0 ? marks[lowerBound(marks, this.t + 100, (x) => x.t)] : marks[lowerBound(marks, this.t - 100, (x) => x.t) - 1];
    if (m) this.seek(m.t);
  }

  /** 定位到某个事件：不在视图内时先把视图移过去 */
  gotoMark(t: number) {
    const span = this.v1 - this.v0;
    if (!this.inView(t)) this.setView(t - span / 2, t + span / 2);
    this.seek(t);
  }

  toStart() {
    const d = this.data;
    const firstSleep = d?.sleepLanes.reduce((m, sl) => (sl.segments.length ? Math.min(m, sl.segments[0].s) : m), Infinity) ?? Infinity;
    const first = d?.allTs.length ? d.allTs[0] : isFinite(firstSleep) ? firstSleep : this.q0;
    this.seek(Math.max(this.q0, first - 1000));
  }

  step(ms: number) {
    this.seek(this.t + ms);
  }
}

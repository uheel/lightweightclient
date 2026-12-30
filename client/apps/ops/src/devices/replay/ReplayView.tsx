import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, Checkbox, Empty, Input, Select, Tooltip } from "antd";
import {
  CaretRightOutlined,
  CompressOutlined,
  MinusOutlined,
  PauseOutlined,
  PlusOutlined,
  SearchOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  VerticalRightOutlined,
} from "@ant-design/icons";
import type { Dayjs } from "dayjs";
import { perfTimer, PlatformDatePicker, platformNow, platformStartOfDay, platformWall, wallToUtc } from "@radar/core";
import RoomBackdrop from "../../rooms/RoomBackdrop";
import { decoratedInClient, isDecor } from "../../rooms/furniture/catalog";
import {
  activeAlertsAt,
  fmt,
  fmtDate,
  fmtTime,
  getRoomDetail,
  markFocusAt,
  MAX_RANGE_DAYS,
  POSTURES,
  sleepAt,
  SLEEP_ORDER,
  SLEEP_STATES,
  stateDisplay,
  trackStateAt,
  loadReplayData,
  type Mark,
  type ReplayData,
  type ReplayLoad,
  type ReplayPending,
  type RoomDetail,
  type SleepStatus,
} from "./data";
import { ReplayEngine, type ReplayOptions, type ReplayPalette, type StateKey } from "./engine";
import { readJson, STORAGE_KEYS, writeJson } from "../../workspace/storage";

const OPTS_KEY = STORAGE_KEYS.replayOptions;
const SPEEDS = [0.5, 1, 2, 5, 10, 30, 60, 120];
const TRAILS = [0, 5, 10, 30, 60, 300];
const QUICK: { key: string; label: string; range: () => [number, number] }[] = [
  { key: "1h", label: "近 1 小时", range: () => [platformNow() - 36e5, platformNow()] },
  { key: "6h", label: "近 6 小时", range: () => [platformNow() - 6 * 36e5, platformNow()] },
  { key: "24h", label: "近 24 小时", range: () => [platformNow() - 864e5, platformNow()] },
  { key: "today", label: "今天", range: () => [platformStartOfDay(), platformNow()] },
  { key: "yesterday", label: "昨天", range: () => [platformStartOfDay(undefined, -1), platformStartOfDay()] },
  { key: "7d", label: "近 7 天", range: () => [platformNow() - 7 * 864e5, platformNow()] },
];

/** 播放时间：只让依赖时间的小组件订阅，播放时不必整页重渲染 */
function createClock() {
  let t = 0;
  const subs = new Set<() => void>();
  return {
    get: () => t,
    set(v: number) {
      t = v;
      for (const f of subs) f();
    },
    subscribe(f: () => void) {
      subs.add(f);
      return () => void subs.delete(f);
    },
  };
}
type Clock = ReturnType<typeof createClock>;
const useClock = (clock: Clock) => useSyncExternalStore(clock.subscribe, clock.get);

const EMPTY_STATES: ReadonlySet<StateKey> = new Set();

function loadOpts(): ReplayOptions {
  const def: ReplayOptions = { speed: 1, trail: 10, skip: true, follow: true };
  return { ...def, ...readJson<Partial<ReplayOptions>>(OPTS_KEY, {}) };
}

/** 设备页每秒随实时推送重渲染一次，回放面板的 props 不变就不跟着重渲染 */
export default memo(ReplayView);

/**
 * 姿态回放（移植自油猴脚本 room-posture-replay.user.js）：
 * 任选时间段（可跨天，最多 7 天）复现房间里的人员轨迹与姿态，时间轴可缩放，事件 / 告警可逐个跳转。
 * 回放以房间为单位，默认只选当前设备，同房间的其他雷达可以勾选一起看。
 */
function ReplayView({ roomId, sn, dark, palette, fill }: { roomId?: string; /** 先看哪台设备；不传 = 房间里全部设备一起看（卧室、卫生间各一台时人在两台之间走动） */ sn?: string; /** 深色（监控模式） */ dark?: boolean; /** 深色时画布用的配色（监控模式的配色方案），不传用默认深色 */ palette?: ReplayPalette; /** 撑满父元素的高度（弹窗里用），画布区占满剩下的空间 */ fill?: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const roomFloor = useRef<HTMLCanvasElement>(null);
  const decor = useRef<SVGGElement>(null);
  const roomBase = useRef<HTMLCanvasElement>(null);
  const roomDyn = useRef<HTMLCanvasElement>(null);
  const tlWrap = useRef<HTMLDivElement>(null);
  const tlBase = useRef<HTMLCanvasElement>(null);
  const tlOver = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const engine = useRef<ReplayEngine | null>(null);

  const [opts, setOpts] = useState<ReplayOptions>(loadOpts);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const [range, setRange] = useState<[Dayjs, Dayjs]>(() => [platformWall(platformStartOfDay()), platformWall()]);
  const [detail, setDetail] = useState<RoomDetail | null>(null);
  const [roomError, setRoomError] = useState<string>();
  const [sns, setSns] = useState<string[]>(sn ? [sn] : []);
  const [data, setData] = useState<ReplayData | null>(null);
  const [backfilling, setBackfilling] = useState(false);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ text: string; err?: boolean }>();
  const [clock] = useState(createClock);
  const [playing, setPlaying] = useState(false);
  const [span, setSpan] = useState("");
  const [q, setQ] = useState<[number, number]>([0, 0]);
  const [markQuery, setMarkQuery] = useState("");
  const [selectedStates, setSelectedStates] = useState<ReadonlySet<StateKey>>(EMPTY_STATES);
  /** 只认最后一次查询的结果（补全数据后到，期间可能又查了别的时间段） */
  const queryId = useRef(0);
  const activeLoad = useRef<{ id: number; load: ReplayLoad } | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);
  const viewRangeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleViewBackfill = useCallback((v0: number, v1: number) => {
    if (viewRangeTimer.current) clearTimeout(viewRangeTimer.current);
    viewRangeTimer.current = setTimeout(() => {
      viewRangeTimer.current = null;
      const cur = activeLoad.current;
      if (cur && cur.id === queryId.current) cur.load.requestRange(v0, v1);
    }, 350);
  }, []);
  // 关掉回溯后，后台还在拉的多人帧与按需补查也停下
  useEffect(
    () => () => {
      queryId.current++;
      unsubRef.current?.();
      unsubRef.current = null;
      activeLoad.current = null;
      if (viewRangeTimer.current) clearTimeout(viewRangeTimer.current);
    },
    [],
  );

  // 画布引擎；没绑定房间 / 房间加载失败时只显示提示，没有画布
  const hasStage = !!roomId && !roomError;
  useEffect(() => {
    if (!hasStage) return;
    const e = new ReplayEngine(
      { stage: stage.current!, roomFloor: roomFloor.current!, decor: decor.current!, roomBase: roomBase.current!, roomDyn: roomDyn.current!, tlWrap: tlWrap.current!, tlBase: tlBase.current!, tlOver: tlOver.current!, tip: tip.current! },
      () => optsRef.current,
      { onTime: clock.set, onPlaying: setPlaying, onView: setSpan, onViewRange: scheduleViewBackfill },
      [platformStartOfDay(), platformNow()],
      dark && palette ? palette : !!dark,
    );
    engine.current = e;
    e.setRadars(sns);
    e.setStateFilter(activeStates);
    return () => {
      e.destroy();
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasStage]);

  useEffect(() => {
    engine.current?.setRadars(sns);
  }, [sns]);

  useEffect(() => {
    writeJson(OPTS_KEY, opts);
    engine.current?.refresh();
  }, [opts]);

  async function query(r: [number, number] = [wallToUtc(range[0]), wallToUtc(range[1])], d = detail, list = sns) {
    const [start, end] = r;
    if (!roomId || !d) return;
    if (end <= start) return setMsg({ text: "结束时间要晚于开始时间", err: true });
    if (end - start > MAX_RANGE_DAYS * 864e5) return setMsg({ text: `时间段不能超过 ${MAX_RANGE_DAYS} 天`, err: true });
    if (!list.length) return setMsg({ text: "请至少选择一台设备", err: true });
    engine.current?.pause();
    const id = ++queryId.current;
    unsubRef.current?.();
    unsubRef.current = null;
    activeLoad.current = null;
    if (viewRangeTimer.current) {
      clearTimeout(viewRangeTimer.current);
      viewRangeTimer.current = null;
    }
    setLoading(true);
    setBackfilling(false);
    setMsg({ text: "加载中…" });
    try {
      const pt = perfTimer("轨迹回放");
      pt.info("hours", Math.round((end - start) / 36e5));
      pt.info("devices", list.length);
      const load = await loadReplayData(roomId, d, start, end, list, (done, total) => id === queryId.current && setMsg({ text: `加载中… ${done}/${total}` }), pt, () => id !== queryId.current);
      // 同一份查询被复用时（开发模式下自动查今天跑两遍）只有最后一次接着往下走
      if (id !== queryId.current) return;
      const res = load.data;
      activeLoad.current = { id, load };
      setData(res);
      setQ([start, end]);
      engine.current?.setData(res, start, end);
      pt.lap("engine");
      pt.endAfterPaint();
      setBackfilling(!!load.pending.backfill);
      setMsg({ text: summary(res, pendingLabel(load.pending)), err: res.warnings.length > 0 });
      setLoading(false);

      let latest = res;
      let hadVisualData = hasVisualData(res);
      const pt2 = perfTimer("轨迹回放补全");
      unsubRef.current = load.subscribe((stage) => {
        if (id !== queryId.current) return;
        setBackfilling(!!stage.pending.backfill);
        if (stage.data !== latest) {
          latest = stage.data;
          setData(stage.data);
          const nowHasData = hasVisualData(stage.data);
          if (!hadVisualData && nowHasData) {
            hadVisualData = true;
            engine.current?.setData(stage.data, start, end);
          } else {
            engine.current?.updateData(stage.data);
          }
        }
        setMsg({ text: summary(latest, pendingLabel(stage.pending)), err: latest.warnings.length > 0 });
      });
      await load.done;
      if (id !== queryId.current) return;
      pt2.lap("done");
      pt2.info("tracks", latest.tracks.length);
      pt2.endAfterPaint();
    } catch (e) {
      if (id === queryId.current) {
        setBackfilling(false);
        setMsg({ text: e instanceof Error ? e.message : String(e), err: true });
      }
    } finally {
      if (id === queryId.current) setLoading(false);
    }
  }

  // 房间平面图，加载后自动查今天
  useEffect(() => {
    if (!roomId) return;
    getRoomDetail(roomId).then(
      (d) => {
        setDetail(d);
        engine.current?.setDetail(d);
        const has = !!sn && (d.devices ?? []).some((x) => x.sn === sn);
        const list = has ? [sn!] : (d.devices ?? []).map((x) => x.sn);
        setSns(list);
        query(undefined, d, list);
      },
      (e) => setRoomError(e instanceof Error ? e.message : String(e)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, sn]);

  // 快捷键：空格播放 / 暂停，←→ 1 秒（Shift 10 秒），+ / - 缩放时间轴
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable], .ant-select, .ant-picker")) return;
      const en = engine.current;
      if (!en?.data) return;
      if (e.key === " ") {
        e.preventDefault();
        en.toggle();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        en.step((e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10000 : 1000));
      } else if (e.key === "+" || e.key === "=") en.zoomTimeline(0.5, en.t);
      else if (e.key === "-") en.zoomTimeline(2, en.t);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const legend = useMemo(() => {
    const usedPosture = new Set<number>();
    const usedSleep = new Set<SleepStatus>();
    for (const tr of data?.tracks ?? []) {
      for (const s of tr.postures) {
        if (s.p === 6 && s.sleep) usedSleep.add(s.sleep);
        else usedPosture.add(s.p);
      }
    }
    for (const sl of data?.sleepLanes ?? []) {
      for (const s of sl.segments) usedSleep.add(s.status);
    }
    const hasAny = usedPosture.size > 0 || usedSleep.size > 0;
    const postures = (hasAny ? [...usedPosture].sort((a, b) => a - b) : Object.keys(POSTURES).map(Number)).filter((k) => POSTURES[k]);
    const sleeps = SLEEP_ORDER.filter((s) => usedSleep.has(s));
    return { postures, sleeps };
  }, [data]);

  const activeStates = useMemo(() => {
    if (!selectedStates.size) return EMPTY_STATES;
    const valid = new Set<StateKey>();
    for (const p of legend.postures) valid.add(`p:${p}`);
    for (const s of legend.sleeps) valid.add(`s:${s}`);
    const next = new Set<StateKey>();
    for (const k of selectedStates) if (valid.has(k)) next.add(k);
    return next.size ? next : EMPTY_STATES;
  }, [selectedStates, legend]);

  useEffect(() => {
    if (!data) return;
    const valid = new Set<StateKey>();
    for (const p of legend.postures) valid.add(`p:${p}`);
    for (const s of legend.sleeps) valid.add(`s:${s}`);
    setSelectedStates((prev) => {
      if (!prev.size) return prev;
      let changed = false;
      const next = new Set<StateKey>();
      for (const k of prev) {
        if (valid.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [data, legend]);

  useEffect(() => {
    engine.current?.setStateFilter(activeStates);
  }, [activeStates]);

  const toggleState = useCallback((key: StateKey) => {
    setSelectedStates((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const multiDay = q[1] > q[0] && fmtDate(q[0]) !== fmtDate(q[1] - 1);
  const markTerms = useMemo(() => splitTerms(markQuery), [markQuery]);
  const highlightRe = useMemo(() => buildHighlightRe(markTerms), [markTerms]);
  const indexedMarks = useMemo(() => {
    const marks = data?.marks ?? [];
    return marks.map((m) => {
      const timeStr = multiDay ? fmt(m.t).slice(5) : fmtTime(m.t);
      const hay = `${timeStr} ${m.text}${m.source === "alert" ? " 平台告警" : ""}${m.alarm ? " 告警" : ""}`.toLowerCase();
      return { m, timeStr, hay };
    });
  }, [data, multiDay]);
  const filteredItems = useMemo(
    () => (markTerms.length ? indexedMarks.filter((x) => markTerms.every((t) => x.hay.includes(t))) : indexedMarks),
    [indexedMarks, markTerms],
  );
  const filteredMarks = useMemo(() => (markTerms.length ? filteredItems.map((x) => x.m) : (data?.marks ?? [])), [filteredItems, markTerms, data]);
  const totalAlarms = useMemo(() => (data?.marks ?? []).filter((m) => m.alarm).length, [data]);
  const filteredAlarms = useMemo(() => (markTerms.length ? filteredMarks.filter((m) => m.alarm).length : totalAlarms), [filteredMarks, markTerms, totalAlarms]);

  if (!roomId) return <Empty style={{ marginTop: 60 }} description="这台设备没有绑定房间，时间回溯按房间查询，绑定房间后才能使用" />;
  if (roomError) return <Empty style={{ marginTop: 60 }} description={`加载房间失败：${roomError}`} />;

  const devices = detail?.devices?.filter((d) => d.sn) ?? [];
  const en = engine.current;

  return (
    <div className={`replay${dark ? " dark" : ""}${fill ? " fill" : ""}`}>
      <div className="toolbar">
        <PlatformDatePicker.RangePicker
          showTime
          value={range}
          allowClear={false}
          disabledDate={(d) => d.isAfter(platformWall(), "day")}
          onChange={(v) => v?.[0] && v[1] && setRange([v[0], v[1]])}
        />
        <div className="quick">
          {QUICK.map((x) => (
            <button
              key={x.key}
              onClick={() => {
                const r = x.range();
                setRange([platformWall(r[0]), platformWall(r[1])]);
                query(r);
              }}
            >
              {x.label}
            </button>
          ))}
        </div>
        <Button type="primary" loading={loading} onClick={() => query()}>
          查询
        </Button>
      </div>
      {devices.length > 1 && (
        <div className="toolbar">
          <span className="muted small">同房间的设备</span>
          <Checkbox.Group
            value={sns}
            onChange={(v) => setSns(v as string[])}
            options={devices.map((d) => ({
              value: d.sn,
              label: (
                <span title={d.sn}>
                  {d.deviceName || d.sn}
                  {d.isOnline ? "" : <span className="muted">（离线）</span>}
                </span>
              ),
            }))}
          />
        </div>
      )}
      {msg && <div className={`rp-msg${msg.err ? " err" : ""}`}>{msg.text}</div>}

      <div className="rp-body">
        <div className="rp-stage" ref={stage}>
          <canvas ref={roomFloor} />
          <svg className={`rp-decor room-plan${dark ? " dark" : ""}`}>
            <g ref={decor}>
              {detail && decoratedInClient(detail.designElements) && (
                <RoomBackdrop
                  size={{ width: detail.background?.width || 400, height: detail.background?.height || 400 }}
                  elements={detail.designElements?.filter(isDecor)}
                  grid={false}
                />
              )}
            </g>
          </svg>
          <canvas ref={roomBase} />
          <canvas ref={roomDyn} />
          <StageAlerts clock={clock} data={data} />
          <div className="rp-stage-tools">
            <Tooltip title="自适应" placement="left">
              <Button size="small" icon={<CompressOutlined />} onClick={() => en?.fitRoom()} aria-label="自适应" />
            </Tooltip>
            <Tooltip title="放大" placement="left">
              <Button size="small" icon={<PlusOutlined />} onClick={() => en?.zoomRoom(1.25)} aria-label="放大" />
            </Tooltip>
            <Tooltip title="缩小" placement="left">
              <Button size="small" icon={<MinusOutlined />} onClick={() => en?.zoomRoom(1 / 1.25)} aria-label="缩小" />
            </Tooltip>
          </div>
          <div className={`rp-legend${activeStates.size ? " filtering" : ""}`} role="group" aria-label="按状态筛选时间线">
            {legend.postures.map((k) => {
              const key: StateKey = `p:${k}`;
              const on = activeStates.has(key);
              return (
                <button
                  key={k}
                  type="button"
                  className={`rp-legend-item${on ? " active" : ""}`}
                  aria-pressed={on}
                  title={on ? `取消筛选「${POSTURES[k].text}」` : `仅在时间线显示「${POSTURES[k].text}」（可多选）`}
                  onClick={() => toggleState(key)}
                >
                  <i style={{ background: POSTURES[k].color }} />
                  {POSTURES[k].text}
                </button>
              );
            })}
            {legend.sleeps.length > 0 && (
              <>
                {legend.postures.length > 0 && <span className="rp-legend-sep">在床睡眠</span>}
                {legend.sleeps.map((k) => {
                  const key: StateKey = `s:${k}`;
                  const on = activeStates.has(key);
                  return (
                    <button
                      key={`s${k}`}
                      type="button"
                      className={`rp-legend-item${on ? " active" : ""}`}
                      aria-pressed={on}
                      title={on ? `取消筛选「${SLEEP_STATES[k].short}」` : `仅在时间线显示「${SLEEP_STATES[k].short}」（可多选）`}
                      onClick={() => toggleState(key)}
                    >
                      <i style={{ background: SLEEP_STATES[k].color }} />
                      {SLEEP_STATES[k].short}
                    </button>
                  );
                })}
              </>
            )}
            {activeStates.size > 0 && (
              <button type="button" className="rp-legend-clear" onClick={() => setSelectedStates(EMPTY_STATES)}>
                全部
              </button>
            )}
          </div>
          {(!detail || (data && !hasVisualData(data))) && (
            <div className="rp-empty">{detail ? (backfilling ? "正在后台补查设备原始记录…" : "这段时间没有轨迹数据") : "加载房间…"}</div>
          )}
        </div>
        <aside className="rp-side">
          <h3>当前状态</h3>
          <StatusList clock={clock} data={data} />
          <h3>
            事件 / 告警
            {data && data.marks.length > 0 && (
              <span
                className="muted small"
                title={
                  markTerms.length
                    ? `${filteredAlarms} 告警 · 匹配 ${filteredMarks.length} 条 / 共 ${data.marks.length} 条`
                    : `${totalAlarms} 告警 / 共 ${data.marks.length} 条`
                }
              >
                {markTerms.length ? `匹配 ${filteredMarks.length} / ${data.marks.length} 条` : `${totalAlarms} 告警 / ${data.marks.length} 条`}
              </span>
            )}
          </h3>
          <div className="rp-marks-filter">
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined className="rp-marks-filter-icon" />}
              placeholder="搜索事件 / 告警 / 时间"
              value={markQuery}
              onChange={(e) => setMarkQuery(e.target.value)}
              aria-label="筛选事件"
            />
          </div>
          <MarkList
            clock={clock}
            items={filteredItems}
            marks={filteredMarks}
            total={data?.marks.length ?? 0}
            highlightRe={highlightRe}
            onGoto={(t) => en?.gotoMark(t)}
          />
        </aside>
      </div>

      <div className="rp-timeline">
        <div className="rp-tl-tools">
          <Button size="small" onClick={() => en?.zoomTimeline(0.5)}>
            放大
          </Button>
          <Button size="small" onClick={() => en?.zoomTimeline(2)}>
            缩小
          </Button>
          <Button size="small" onClick={() => en?.viewAll()}>
            全部
          </Button>
          <Button size="small" onClick={() => en?.fitData()}>
            适应数据
          </Button>
          <Checkbox checked={opts.follow} onChange={(e) => setOpts((o) => ({ ...o, follow: e.target.checked }))}>
            跟随播放
          </Checkbox>
          <span style={{ flex: 1 }} />
          <span className="muted small">视图跨度 {span}</span>
          <span className="muted small">滚轮缩放 · 拖动平移 · 单击定位 · 顶部细条为全局导航</span>
        </div>
        <div className="rp-tl-wrap" ref={tlWrap}>
          <canvas ref={tlBase} />
          <canvas ref={tlOver} className="overlay" />
          <div className="rp-tip" ref={tip} />
        </div>
      </div>

      <div className="rp-player">
        <Tooltip title="回到开始">
          <Button icon={<VerticalRightOutlined />} onClick={() => en?.toStart()} disabled={!data} aria-label="回到开始" />
        </Tooltip>
        <Tooltip title={markTerms.length ? "上一个筛选事件" : "上一个事件 / 告警"}>
          <Button icon={<StepBackwardOutlined />} onClick={() => en?.jumpMark(-1, filteredMarks)} disabled={!data || !filteredMarks.length} aria-label="上一个事件" />
        </Tooltip>
        <Tooltip title="播放 / 暂停（空格）">
          <Button type="primary" icon={playing ? <PauseOutlined /> : <CaretRightOutlined />} onClick={() => en?.toggle()} disabled={!data} aria-label="播放或暂停" />
        </Tooltip>
        <Tooltip title={markTerms.length ? "下一个筛选事件" : "下一个事件 / 告警"}>
          <Button icon={<StepForwardOutlined />} onClick={() => en?.jumpMark(1, filteredMarks)} disabled={!data || !filteredMarks.length} aria-label="下一个事件" />
        </Tooltip>
        <span className="rp-field">
          倍速
          <Select
            value={opts.speed}
            onChange={(v) => setOpts((o) => ({ ...o, speed: v }))}
            options={SPEEDS.map((s) => ({ value: s, label: `${s}x` }))}
            style={{ width: 84 }}
          />
        </span>
        <span className="rp-field">
          尾迹
          <Select
            value={opts.trail}
            onChange={(v) => setOpts((o) => ({ ...o, trail: v }))}
            options={TRAILS.map((s) => ({ value: s, label: s ? (s >= 60 ? `${s / 60} 分钟` : `${s} 秒`) : "无" }))}
            style={{ width: 96 }}
          />
        </span>
        <Checkbox checked={opts.skip} onChange={(e) => setOpts((o) => ({ ...o, skip: e.target.checked }))}>
          <Tooltip title="播放时自动跳过没有轨迹点的时段">跳过无人时段</Tooltip>
        </Checkbox>
        <Now clock={clock} data={data} />
      </div>
    </div>
  );
}

function hasVisualData(d: ReplayData) {
  return d.allTs.length > 0 || d.tracks.length > 0 || d.sleepLanes.length > 0;
}

function pendingLabel(p: ReplayPending): string | undefined {
  const parts: string[] = [];
  if (p.sleep) parts.push("睡眠状态");
  if (p.frames) parts.push("多人姿态");
  if (p.backfill) parts.push("断档数据");
  return parts.length ? `${parts.join("、")}后台补全中…` : undefined;
}

function summary(res: ReplayData, extra?: string) {
  const parts = [`${res.tracks.length} 个目标`, `${res.allTs.length} 个轨迹点`, `${res.marks.length} 个事件`];
  if (res.converted.length) parts.push(`已按安装方向换算坐标：${res.converted.join("、")}`);
  if (res.warnings.length) parts.push(`${res.warnings.length} 个请求失败：${res.warnings[0]}`);
  if (extra) parts.push(extra);
  return parts.join(" · ");
}

function Now({ clock, data }: { clock: Clock; data: ReplayData | null }) {
  const t = useClock(clock);
  return <span className="rp-now mono">{data ? `${fmt(t)}.${Math.floor((((t % 1000) + 1000) % 1000) / 100)}` : "--"}</span>;
}

function StatusList({ clock, data }: { clock: Clock; data: ReplayData | null }) {
  const t = useClock(clock);
  const status =
    data?.tracks.map((tr) => {
      const s = trackStateAt(tr, t);
      return { tr, s, pdef: s ? stateDisplay(s.posture, s.sleep) : undefined };
    }) ?? [];
  const sleepStatus =
    data?.sleepLanes.map((sl) => {
      const st = sleepAt(sl.segments, t);
      return { sl, sdef: st ? SLEEP_STATES[st] : undefined };
    }) ?? [];
  return (
    <div className="rp-status">
      {status.length || sleepStatus.length ? (
        <>
          {status.map(({ tr, s, pdef }) => (
            <div key={tr.key} className="rp-st">
              <i className="rp-dot" style={{ background: tr.color }} />
              <span className="name" title={tr.label}>
                {tr.label}
                {s && s.x != null && s.y != null && (
                  <small className="mono">
                    {(s.x / 100).toFixed(2)}, {(s.y / 100).toFixed(2)} m{s.stale ? "（最近）" : ""}
                  </small>
                )}
              </span>
              {pdef ? (
                <span className="rp-tag" style={{ background: pdef.color, opacity: s?.stale ? 0.6 : 1 }}>
                  {pdef.text}
                </span>
              ) : (
                <span className={`rp-tag ${s ? "unknown" : "absent"}`}>{s ? "未知姿态" : "不在场"}</span>
              )}
            </div>
          ))}
          {sleepStatus.map(({ sl, sdef }) => (
            <div key={`sl:${sl.sn}`} className="rp-st">
              <i className="rp-dot" style={{ background: sdef ? sdef.color : "#C9CDDC" }} />
              <span className="name" title={sl.label}>
                {sl.label}
              </span>
              {sdef ? (
                <span className="rp-tag" style={{ background: sdef.color }}>
                  {sdef.short}
                </span>
              ) : (
                <span className="rp-tag absent">无数据</span>
              )}
            </div>
          ))}
        </>
      ) : (
        <div className="muted small">无目标</div>
      )}
    </div>
  );
}

/** 平台告警记录在房间画面顶部的实时提示（姿态时间线漏记告警姿态或告警延迟触发时，画面与时间轴仍保持对应） */
function StageAlerts({ clock, data }: { clock: Clock; data: ReplayData | null }) {
  const t = useClock(clock);
  if (!data?.marks.length) return null;
  const active = activeAlertsAt(data.marks, t);
  if (!active.length) return null;
  return (
    <div className="rp-stage-alerts">
      {active.map((m, i) => {
        const hasAlarmPosture = data.tracks.some((tr) => {
          if (tr.sn !== m.sn) return false;
          const s = trackStateAt(tr, t);
          return s?.posture != null && !!POSTURES[s.posture]?.alarm;
        });
        return (
          <span
            key={`${m.t}:${m.sn}:${i}`}
            className="rp-stage-alert"
            style={{ borderColor: m.color }}
            title="来自平台告警记录（不含目标编号，触发/入库时刻可能与雷达瞬时姿态存在延迟，或姿态时间线未录到对应告警姿态）"
          >
            <i style={{ background: m.color }} />
            <b>平台告警</b>
            <span>{m.text}</span>
            <small className="mono">{fmtTime(m.t)}</small>
            {!hasAlarmPosture && <em className="rp-stage-alert-note">此时未录到对应告警姿态</em>}
          </span>
        );
      })}
    </div>
  );
}

/** 关键字按空格拆开，全部包含才算匹配，不区分大小写 */
function splitTerms(keyword: string) {
  return keyword.toLowerCase().split(/\s+/).filter(Boolean);
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildHighlightRe(terms: string[]) {
  if (!terms.length) return undefined;
  const sorted = [...terms].sort((a, b) => b.length - a.length);
  return new RegExp(`(${sorted.map(escapeRe).join("|")})`, "gi");
}

function highlight(text: string, re?: RegExp): ReactNode {
  if (!re) return text;
  return text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

/** 事件列表很长：只有当前事件变化时才更新，而且只重渲染前后两行 */
function MarkList({
  clock,
  items,
  marks,
  total,
  highlightRe,
  onGoto,
}: {
  clock: Clock;
  items: { m: Mark; timeStr: string }[];
  marks: Mark[];
  total: number;
  highlightRe?: RegExp;
  onGoto: (t: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scrollIdx = useSyncExternalStore(clock.subscribe, () => (marks.length ? markFocusAt(marks, clock.get()).scrollIdx : -1));
  const activeIdx = useSyncExternalStore(clock.subscribe, () => (marks.length ? markFocusAt(marks, clock.get()).activeIdx : -1));
  const goto = useRef(onGoto);
  goto.current = onGoto;
  const onClick = useCallback((t: number) => goto.current(t), []);
  useEffect(() => {
    ref.current?.querySelector(".rp-mark.current, .rp-mark.recent")?.scrollIntoView({ block: "nearest" });
  }, [scrollIdx]);
  return (
    <div className="rp-marks" ref={ref}>
      {items.length ? (
        items.map(({ m, timeStr }, i) => (
          <MarkItem
            key={`${m.t}:${m.sn}:${m.source}:${i}`}
            m={m}
            timeStr={timeStr}
            current={i === activeIdx}
            recent={activeIdx < 0 && i === scrollIdx}
            highlightRe={highlightRe}
            onClick={onClick}
          />
        ))
      ) : (
        <div className="muted small rp-marks-empty">{total > 0 ? "没有匹配的事件" : "无事件"}</div>
      )}
    </div>
  );
}

const MarkItem = memo(function MarkItem({
  m,
  timeStr,
  current,
  recent,
  highlightRe,
  onClick,
}: {
  m: Mark;
  timeStr: string;
  current: boolean;
  recent: boolean;
  highlightRe?: RegExp;
  onClick: (t: number) => void;
}) {
  return (
    <button
      className={`rp-mark${m.alarm ? " alarm" : ""}${current ? " current" : ""}${recent ? " recent" : ""}`}
      title={m.source === "alert" ? "平台告警记录（不含目标编号，触发/入库时刻可能与瞬时姿态有延迟）" : undefined}
      onClick={() => onClick(m.t)}
    >
      <i className="rp-dot" style={{ background: m.color }} />
      <span className="mono">{highlight(timeStr, highlightRe)}</span>
      <span className="txt">
        {highlight(m.text, highlightRe)}
        {m.source === "alert" && <em className="rp-mark-src">{highlight("平台告警", highlightRe)}</em>}
      </span>
    </button>
  );
});

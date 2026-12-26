import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Empty, Select, Slider, Spin, Switch, Tag } from "antd";
import {
  ArrowLeftOutlined,
  CameraOutlined,
  ControlOutlined,
  ExpandOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
} from "@ant-design/icons";
import { getAllGaitStepData, getGaitImuPage, getGaitReport, type GaitImuRow, type GaitReport, type GaitStepRow } from "../api/gait";
import { PaneActive } from "../workspace/dataChange";
import { Fallback2DView } from "./trajectory/Fallback2DView";
import { HoloScene } from "./trajectory/HoloScene";
import {
  buildTrajectoryTimeline,
  DEFAULT_TRAJ_HUDS,
  DEFAULT_TRAJ_LAYERS,
  sampleGaitPose,
  TRAJ_PRESETS,
  type FootFilter,
  type QualityTier,
  type StageMode,
  type TrajHuds,
  type TrajLayers,
  type TrajPresetKey,
} from "./trajectory/kinematics";
import { AnomalyEventsCard, GaitPhaseBar, ImuScopeCard, PlantarHeatmapCard, SymmetryRadarCard } from "./trajectory/TelemetryPanels";
import "./trajectory/trajectory.css";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const QUALITY_KEY = "ops:gait-3d-quality";
const DEFAULT_MODEL_URL = `${import.meta.env.BASE_URL}models/gait-human.glb`;

function loadSavedQuality(): QualityTier {
  try {
    const v = localStorage.getItem(QUALITY_KEY);
    if (v === "flagship" || v === "standard" || v === "low2d") return v;
  } catch {
    /* ignore */
  }
  return "standard";
}

function hasWebGLSupport(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

const LAYER_ITEMS: { key: keyof TrajLayers; name: string; desc: string }[] = [
  { key: "fresnel", name: "Fresnel 边缘辉光人体", desc: "解剖雕塑明暗 + 冰蓝轮廓光" },
  { key: "wire", name: "高密三角网线框", desc: "贴合人体拓扑的发光三角网格" },
  { key: "nodes", name: "网格交点星尘微光", desc: "人体表面拓扑节点闪烁微粒" },
  { key: "scanBeam", name: "全息上下扫描光束", desc: "沿全身巡扫的激光截面亮带" },
  { key: "pedestal", name: "科幻底座与体积光锥", desc: "8卡爪暗钛底座 + 上升光柱" },
  { key: "orbitUi", name: "3D 弯曲全息弧屏与轨道", desc: "环绕胸/腰/踝的透明波形弧屏" },
  { key: "particles", name: "上升全息能量微粒", desc: "空气中漂浮上升的发光尘埃" },
  { key: "callouts", name: "关节 3D 牵引线仪表卡", desc: "6 组实测步态悬浮指示卡" },
  { key: "gaitArc", name: "走廊 3D 摆动抛物线", desc: "走廊模式下显示每步抬脚轨迹" },
  { key: "heightPin", name: "步高标尺与低步高警示", desc: "标出 <3cm 易绊倒步态点" },
  { key: "heatmap", name: "地面足底着地热力垫", desc: "按冲击力着色的足底压力光斑" },
  { key: "forceVec", name: "冲击/推进 3D 力学矢量", desc: "红(冲击N) / 绿(推进N) 实时箭" },
];

const HUD_ITEMS: { key: keyof TrajHuds; name: string; desc: string }[] = [
  { key: "kpiBar", name: "顶部核心 KPI 悬浮条", desc: "评分/对称性/步幅/步高/步速" },
  { key: "stepList", name: "左侧单步时间轴面板", desc: "单步列表与异常徽标定位" },
  { key: "imuCard", name: "右侧 IMU 动力学波形", desc: "原始加速度/冲击力示波器" },
  { key: "radarCard", name: "右侧左右对称雷达图", desc: "五维指标左右脚面积对比" },
  { key: "plantarCard", name: "右侧足底压力鞋垫热图", desc: "足跟→前掌动态压力转移" },
  { key: "eventCard", name: "右侧单步异常捕获流", desc: "低步高/高冲击/大步角提醒" },
  { key: "phaseBar", name: "底部双脚步态周期相位条", desc: "左右脚支撑相/摆动相甘特条" },
];

/**
 * 3D 真实全息人影步态轨迹回放视图（通过 React.lazy 按需拆包加载）：
 * - 三档画质自适应：旗舰展厅 (UnrealBloom) / 标准临床 (低 GPU 消耗) / 轻量 2D 兼容；
 * - 切离标签自动冻结渲染循环，卸载时完整释放全部 WebGL 显存；
 * - 支持直接拖入本地任意 .glb 人体模型热替换预览。
 */
export default function TrajectoryView({
  segmentId,
  reportNo,
  memberName,
  onBack,
}: {
  segmentId: string;
  reportNo?: string;
  memberName?: string;
  onBack: () => void;
}) {
  const { message } = App.useApp();
  const paneActive = useContext(PaneActive);

  const [loading, setLoading] = useState(true);
  const [steps, setSteps] = useState<GaitStepRow[]>([]);
  const [report, setReport] = useState<GaitReport | null>(null);
  const [imuRows, setImuRows] = useState<GaitImuRow[]>([]);
  const imuLoadedRef = useRef(false);

  const [quality, setQuality] = useState<QualityTier>(() => (hasWebGLSupport() ? loadSavedQuality() : "low2d"));
  const [webglFailed, setWebglFailed] = useState(false);
  const [stageMode, setStageMode] = useState<StageMode>("pedestal");
  const [footFilter, setFootFilter] = useState<FootFilter>("both");
  const [autoOrbit, setAutoOrbit] = useState(true);
  const [followCam, setFollowCam] = useState(true);
  const [cleanMode, setCleanMode] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [presetKey, setPresetKey] = useState<TrajPresetKey>("flagship");
  const [layers, setLayers] = useState<TrajLayers>({ ...DEFAULT_TRAJ_LAYERS });
  const [huds, setHuds] = useState<TrajHuds>({ ...DEFAULT_TRAJ_HUDS });
  const [bloomStrength, setBloomStrength] = useState(0.42);
  const [wireOpacity, setWireOpacity] = useState(0.14);
  const [modelMeta, setModelMeta] = useState("正在加载 3D 全息人体模型…");
  const [dragOver, setDragOver] = useState(false);

  // 播放状态
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [timeSec, setTimeSec] = useState(0);
  const timeRef = useRef(0);
  const playingRef = useRef(true);
  const speedRef = useRef(1);
  const stageModeRef = useRef<StageMode>("pedestal");

  playingRef.current = playing;
  speedRef.current = speed;
  stageModeRef.current = stageMode;

  const loadData = useCallback(async () => {
    setLoading(true);
    imuLoadedRef.current = false;
    setImuRows([]);
    try {
      const [sRows, rep] = await Promise.all([
        getAllGaitStepData(segmentId),
        getGaitReport(segmentId).catch(() => null),
      ]);
      setSteps(sRows);
      setReport(rep ?? null);
      timeRef.current = 0;
      setTimeSec(0);
    } catch (e) {
      message.error(`加载轨迹数据失败：${errText(e)}`);
    } finally {
      setLoading(false);
    }
  }, [segmentId, message]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // 仅当打开 IMU 波形卡片时按需拉取前 200 帧原始 IMU 数据
  useEffect(() => {
    if (!huds.imuCard || imuLoadedRef.current || loading || !steps.length) return;
    imuLoadedRef.current = true;
    getGaitImuPage(segmentId, 1, 200)
      .then((r) => setImuRows(r.rows))
      .catch(() => {});
  }, [huds.imuCard, loading, steps.length, segmentId]);

  const timeline = useMemo(() => buildTrajectoryTimeline(steps, report), [steps, report]);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  const pose = useMemo(() => sampleGaitPose(timeline, timeSec, stageMode), [timeline, timeSec, stageMode]);

  // Three.js 场景实例管理
  const mountRef = useRef<HTMLDivElement>(null);
  const hudCanvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<HoloScene | null>(null);
  const use3D = quality !== "low2d" && !webglFailed;

  useEffect(() => {
    if (!use3D || loading || !steps.length || !mountRef.current || !hudCanvasRef.current) return;
    let instance: HoloScene;
    try {
      instance = new HoloScene(
        mountRef.current,
        hudCanvasRef.current,
        {
          quality: quality === "flagship" ? "flagship" : "standard",
          stageMode,
          footFilter,
          autoOrbit,
          followCam,
          layers,
          bloomStrength,
          wireOpacity,
        },
        {
          onLoaded: ({ triCount }) => setModelMeta(`3D 全息人体 · ${triCount.toLocaleString()} 三角面`),
          onError: (msg) => {
            setModelMeta(`模型加载异常：${msg}`);
            message.warning(`3D 模型加载失败：${msg}`);
          },
        },
      );
    } catch {
      setWebglFailed(true);
      message.warning("当前环境不支持 WebGL 硬件加速，已自动切换至轻量 2D 足迹模式");
      return;
    }

    sceneRef.current = instance;
    instance.setTimelineData(timelineRef.current, report);
    instance.loadModel(DEFAULT_MODEL_URL);

    return () => {
      instance.dispose();
      sceneRef.current = null;
    };
    // 仅在切换 2D/3D、重新加载数据或卸载时重建 WebGL 上下文，参数切换均走热更新！
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [use3D, loading, steps.length]);

  // 热更新数据、配置和标签激活状态（不重建 WebGL 上下文）
  useEffect(() => {
    if (sceneRef.current) sceneRef.current.setTimelineData(timeline, report);
  }, [timeline, report]);

  useEffect(() => {
    if (!sceneRef.current || quality === "low2d") return;
    sceneRef.current.applyConfig({
      quality,
      stageMode,
      footFilter,
      autoOrbit,
      followCam,
      layers,
      bloomStrength,
      wireOpacity,
    });
  }, [quality, stageMode, footFilter, autoOrbit, followCam, layers, bloomStrength, wireOpacity]);

  useEffect(() => {
    sceneRef.current?.setActive(paneActive);
  }, [paneActive]);

  // 统一动画主循环（切走 ops 标签时彻底停止 rAF，0 CPU/GPU 空转）
  useEffect(() => {
    if (!paneActive || loading || !steps.length) return;
    let rafId = 0;
    let lastTs = 0;
    let uiSyncAccum = 0;

    const tick = (ts: number) => {
      const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
      lastTs = ts;
      const tl = timelineRef.current;
      const anim = playingRef.current && stageModeRef.current !== "scan";
      if (anim && tl.totalDuration > 0) {
        let next = timeRef.current + dt * speedRef.current;
        if (next >= tl.totalDuration) next = 0;
        timeRef.current = next;
        uiSyncAccum += dt;
        // React 状态按约 30Hz 节流刷新，3D 画面仍以 60Hz 丝滑运行
        if (uiSyncAccum >= 0.033) {
          uiSyncAccum = 0;
          setTimeSec(next);
        }
      }
      if (sceneRef.current) {
        const curPose = sampleGaitPose(tl, timeRef.current, stageModeRef.current);
        sceneRef.current.stepFrame(curPose, dt, anim);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [paneActive, loading, steps.length]);

  // 键盘快捷键：Space 播放/暂停，H 纯享大屏，←/→ 切步
  useEffect(() => {
    if (!paneActive) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        setPlaying((v) => !v);
      } else if (e.key.toLowerCase() === "h") {
        setCleanMode((v) => !v);
      } else if (e.key === "ArrowLeft") {
        stepDelta(-1);
      } else if (e.key === "ArrowRight") {
        stepDelta(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneActive]);

  function seekTo(t: number) {
    const clamped = Math.max(0, Math.min(timeline.totalDuration, t));
    timeRef.current = clamped;
    setTimeSec(clamped);
  }

  function stepDelta(delta: number) {
    const list = timelineRef.current.steps;
    if (!list.length) return;
    const cur = sampleGaitPose(timelineRef.current, timeRef.current, stageModeRef.current).activeStep.index;
    const nextIdx = Math.max(0, Math.min(list.length - 1, cur + delta));
    const s = list[nextIdx]!;
    seekTo(s.t0 + (s.tLand - s.t0) * 0.5);
  }

  function changeQuality(q: QualityTier) {
    setQuality(q);
    if (q !== "low2d") setWebglFailed(false);
    try {
      localStorage.setItem(QUALITY_KEY, q);
    } catch {
      /* ignore */
    }
  }

  function applyPreset(key: TrajPresetKey) {
    setPresetKey(key);
    setLayers({ ...TRAJ_PRESETS[key].layers });
    setHuds({ ...TRAJ_PRESETS[key].huds });
    setCleanMode(false);
  }

  function captureSnapshot() {
    if (!sceneRef.current) return void message.info("请在 3D 模式下使用高清截屏");
    const url = sceneRef.current.capturePng();
    const a = document.createElement("a");
    a.href = url;
    a.download = `${memberName || report?.realName || "步态"}-${reportNo || segmentId.slice(0, 8)}-3D全息.png`.replace(/[\\/:*?"<>|]/g, "_");
    a.click();
    message.success("已导出 3D 高清截图");
  }

  function onDropGlb(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file || !/\.gl(b|tf)$/i.test(file.name)) return;
    if (!sceneRef.current) return void message.warning("请先切换到 3D 画质档再拖入模型");
    const blobUrl = URL.createObjectURL(file);
    setModelMeta(`正在加载自定义模型 ${file.name}…`);
    sceneRef.current.loadModel(blobUrl);
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15_000);
  }

  const activeSwitchCount =
    Object.values(layers).filter(Boolean).length + Object.values(huds).filter(Boolean).length;
  const displayName = report?.realName || memberName || "用户";
  const score = report?.gaitAnalysisResponse?.score;
  const visibleSteps = useMemo(
    () => timeline.steps.filter((s) => footFilter === "both" || String(s.foot) === footFilter),
    [timeline.steps, footFilter],
  );

  return (
    <div
      className="gt3d-root"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={onDropGlb}
    >
      {/* 3D 渲染层 或 轻量 2D 兼容层 */}
      {loading ? (
        <div className="gt3d-center">
          <Spin size="large" tip="正在加载步态单步数据与 3D 全息引擎…" />
        </div>
      ) : !steps.length ? (
        <div className="gt3d-center">
          <Empty description={<span style={{ color: "#9ec6e0" }}>这条采集记录没有单步步态帧，无法回放轨迹</span>} />
        </div>
      ) : use3D ? (
        <>
          <div ref={mountRef} className="gt3d-stage" />
          <canvas ref={hudCanvasRef} className="gt3d-hud2d" style={{ opacity: cleanMode ? 0 : 1 }} />
        </>
      ) : (
        <Fallback2DView timeline={timeline} pose={pose} footFilter={footFilter} onSelectStep={seekTo} />
      )}

      {dragOver && <div className="gt3d-drop-mask">松开鼠标即可将该 .glb 人体模型套上全息着色器预览</div>}

      {/* 顶部控制条 */}
      <header className="gt3d-glass gt3d-topbar">
        <Button size="small" icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回
        </Button>
        <div className="gt3d-brand">
          <span className="gt3d-brand-ico">◈</span>
          <span>3D 全息轨迹回放</span>
          <span className="gt3d-brand-sub">
            {displayName} · {reportNo || segmentId.slice(0, 8)}
          </span>
        </div>

        <Select<StageMode>
          size="small"
          style={{ width: 138 }}
          value={stageMode}
          onChange={setStageMode}
          options={[
            { value: "pedestal", label: "场景：全息展台" },
            { value: "runway", label: "场景：3D 走廊" },
            { value: "scan", label: "场景：体态扫描" },
          ]}
        />

        <Select<QualityTier>
          size="small"
          style={{ width: 152 }}
          value={use3D ? quality : "low2d"}
          onChange={changeQuality}
          options={[
            { value: "flagship", label: "画质：旗舰展厅 (Bloom)" },
            { value: "standard", label: "画质：标准临床 (省电)" },
            { value: "low2d", label: "画质：轻量 2D 兼容" },
          ]}
        />

        <span style={{ flex: 1 }} />

        {use3D && (
          <>
            <Button size="small" type={autoOrbit ? "primary" : "default"} ghost={autoOrbit} onClick={() => setAutoOrbit((v) => !v)}>
              环绕
            </Button>
            {stageMode === "runway" && (
              <Button size="small" type={followCam ? "primary" : "default"} ghost={followCam} onClick={() => setFollowCam((v) => !v)}>
                跟拍
              </Button>
            )}
            <Button size="small" onClick={() => sceneRef.current?.setCameraPreset("hero")}>
              斜角
            </Button>
            <Button size="small" onClick={() => sceneRef.current?.setCameraPreset("side")}>
              侧视
            </Button>
            <Button size="small" onClick={() => sceneRef.current?.setCameraPreset("top")}>
              俯视
            </Button>
            <Button size="small" icon={<CameraOutlined />} onClick={captureSnapshot} title="导出高清 3D 截图" />
          </>
        )}

        <Button size="small" icon={<ExpandOutlined />} type={cleanMode ? "primary" : "default"} onClick={() => setCleanMode((v) => !v)} title="快捷键 H：纯享模式">
          纯享
        </Button>
        <Button size="small" type="primary" icon={<ControlOutlined />} onClick={() => setDrawerOpen((v) => !v)}>
          图层开关 ({activeSwitchCount})
        </Button>
      </header>

      {/* 顶部悬浮核心 KPI 条 */}
      {!loading && steps.length > 0 && huds.kpiBar && !cleanMode && (
        <section className="gt3d-glass gt3d-kpibar">
          <div className="gt3d-kpi">
            <small>综合评分</small>
            <b>{score != null ? `${score} 分` : "-"}</b>
          </div>
          <div className="gt3d-kpi">
            <small>步数 / 距离</small>
            <b>
              {timeline.steps.length} 步 · {timeline.totalDistanceM} m
            </b>
          </div>
          <div className="gt3d-kpi">
            <small>平均步速</small>
            <b>{timeline.avgSpeedMs} m/s</b>
          </div>
          <div className="gt3d-kpi">
            <small>平均步幅</small>
            <b>{timeline.avgStrideCm} cm</b>
          </div>
          <div className="gt3d-kpi">
            <small>平均步高</small>
            <b style={{ color: timeline.avgHeightCm < 3.2 ? "#fbbf24" : undefined }}>{timeline.avgHeightCm} cm</b>
          </div>
          <div className="gt3d-kpi">
            <small>左右对称</small>
            <b>{timeline.symmetryPct.toFixed(1)}%</b>
          </div>
          <div className="gt3d-kpi">
            <small>步频</small>
            <b>{timeline.cadenceSpm} 步/分</b>
          </div>
        </section>
      )}

      {/* 左侧单步时间轴面板 */}
      {!loading && steps.length > 0 && huds.stepList && !cleanMode && (
        <aside className="gt3d-glass gt3d-left">
          <div className="gt3d-left-head">
            <b>单步时间轴 ({visibleSteps.length})</b>
            <div className="gt3d-foot-pills">
              {(
                [
                  ["both", "双"],
                  ["0", "左"],
                  ["1", "右"],
                ] as const
              ).map(([k, lbl]) => (
                <button key={k} type="button" className={footFilter === k ? "on" : ""} onClick={() => setFootFilter(k)}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>
          <div className="gt3d-step-scroll">
            {visibleSteps.map((s) => {
              const active = s.index === pose.activeStep.index;
              return (
                <div
                  key={s.index}
                  className={`gt3d-step-card${active ? " on" : ""}`}
                  onClick={() => seekTo(s.t0 + (s.tLand - s.t0) * 0.5)}
                >
                  <div className="gt3d-step-top">
                    <span style={{ color: s.foot === 0 ? "#38bdf8" : "#c084fc" }}>
                      ● {s.foot === 0 ? "左脚" : "右脚"} #{s.stepId}
                    </span>
                    <span className="gt3d-step-t">{s.t0.toFixed(2)}s</span>
                  </div>
                  <div className="gt3d-step-vals">
                    <span>步幅 {(s.strideM * 100).toFixed(0)}cm</span>
                    <span style={{ color: s.heightCm < 3 ? "#fbbf24" : undefined }}>步高 {s.heightCm.toFixed(1)}cm</span>
                    <span>{s.impactN}N</span>
                  </div>
                  {s.anomalies.length > 0 && (
                    <div className="gt3d-step-tags">
                      {s.anomalies.map((a) => (
                        <Tag key={a} color="warning" style={{ margin: 0, fontSize: 10, lineHeight: "15px" }}>
                          {a}
                        </Tag>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>
      )}

      {/* 右侧多维遥测面板（4 张独立可开关卡片） */}
      {!loading && steps.length > 0 && !cleanMode && (
        <aside className="gt3d-right">
          {huds.imuCard && <ImuScopeCard imuRows={imuRows} pose={pose} timeline={timeline} />}
          {huds.radarCard && <SymmetryRadarCard timeline={timeline} />}
          {huds.plantarCard && <PlantarHeatmapCard pose={pose} />}
          {huds.eventCard && <AnomalyEventsCard timeline={timeline} onJumpTime={seekTo} />}
        </aside>
      )}

      {/* 底部多轨相位条 + 播放主控舱 */}
      {!loading && steps.length > 0 && !cleanMode && (
        <footer className="gt3d-glass gt3d-dock">
          {huds.phaseBar && <GaitPhaseBar timeline={timeline} timeSec={timeSec} onSeek={seekTo} />}
          <div className="gt3d-play-row">
            <Button size="small" icon={<ReloadOutlined />} onClick={() => seekTo(0)} title="回到起点" />
            <Button size="small" icon={<StepBackwardOutlined />} onClick={() => stepDelta(-1)} title="上一步 (←)" />
            <Button
              size="small"
              type="primary"
              icon={playing ? <PauseOutlined /> : <PlayCircleOutlined />}
              onClick={() => setPlaying((v) => !v)}
            >
              {playing ? "暂停" : "播放"}
            </Button>
            <Button size="small" icon={<StepForwardOutlined />} onClick={() => stepDelta(1)} title="下一步 (→)" />
            <div style={{ flex: 1, minWidth: 140, padding: "0 6px" }}>
              <Slider
                min={0}
                max={Math.max(0.1, timeline.totalDuration)}
                step={0.01}
                tooltip={{ formatter: (v) => `${(v ?? 0).toFixed(2)}s` }}
                value={timeSec}
                onChange={(v) => seekTo(v)}
              />
            </div>
            <Select<number>
              size="small"
              style={{ width: 88 }}
              value={speed}
              onChange={setSpeed}
              options={[
                { value: 0.25, label: "0.25x" },
                { value: 0.5, label: "0.5x" },
                { value: 1, label: "1.0x" },
                { value: 1.6, label: "1.6x" },
              ]}
            />
            <span className="gt3d-meta-pill">
              第 {pose.activeStep.stepId} / {timeline.steps.length} 步 · {pose.phaseLabel}
            </span>
            {use3D && <span className="gt3d-model-meta">{modelMeta}</span>}
          </div>
        </footer>
      )}

      {/* 右侧图层与信息显示开关抽屉 */}
      <aside className={`gt3d-glass gt3d-drawer${drawerOpen ? "" : " closed"}`}>
        <div className="gt3d-drawer-head">
          <b>图层与信息显示控制中心</b>
          <Button size="small" type="text" style={{ color: "#9ec6e0" }} onClick={() => setDrawerOpen(false)}>
            收起
          </Button>
        </div>
        <div className="gt3d-drawer-body">
          <div className="gt3d-sec">一键情景预设</div>
          <div className="gt3d-preset-grid">
            {(Object.keys(TRAJ_PRESETS) as TrajPresetKey[]).map((k) => {
              const p = TRAJ_PRESETS[k];
              return (
                <button key={k} type="button" className={`gt3d-preset${presetKey === k ? " on" : ""}`} onClick={() => applyPreset(k)}>
                  <b>{p.label}</b>
                  <small>{p.desc}</small>
                </button>
              );
            })}
          </div>

          {use3D && (
            <>
              <div className="gt3d-sec">3D 全息空间图层</div>
              <div className="gt3d-sw-list">
                {LAYER_ITEMS.map((item) => (
                  <div key={item.key} className="gt3d-sw-row" onClick={() => setLayers((l) => ({ ...l, [item.key]: !l[item.key] }))}>
                    <div>
                      <b>{item.name}</b>
                      <small>{item.desc}</small>
                    </div>
                    <span onClick={(e) => e.stopPropagation()}>
                      <Switch size="small" checked={layers[item.key]} onChange={(checked) => setLayers((l) => ({ ...l, [item.key]: checked }))} />
                    </span>
                  </div>
                ))}
              </div>

              <div className="gt3d-sec">光影精细调节</div>
              {quality === "flagship" && (
                <div className="gt3d-slider-box">
                  <span>Bloom 光学泛光：{bloomStrength.toFixed(2)}</span>
                  <Slider min={0} max={1.2} step={0.02} value={bloomStrength} onChange={setBloomStrength} />
                </div>
              )}
              <div className="gt3d-slider-box">
                <span>三角网线框透明度：{wireOpacity.toFixed(2)}</span>
                <Slider min={0.04} max={0.55} step={0.01} value={wireOpacity} onChange={setWireOpacity} />
              </div>
            </>
          )}

          <div className="gt3d-sec">遥测卡片与 HUD 开关</div>
          <div className="gt3d-sw-list">
            {HUD_ITEMS.map((item) => (
              <div key={item.key} className="gt3d-sw-row" onClick={() => setHuds((h) => ({ ...h, [item.key]: !h[item.key] }))}>
                <div>
                  <b>{item.name}</b>
                  <small>{item.desc}</small>
                </div>
                <span onClick={(e) => e.stopPropagation()}>
                  <Switch size="small" checked={huds[item.key]} onChange={(checked) => setHuds((h) => ({ ...h, [item.key]: checked }))} />
                </span>
              </div>
            ))}
          </div>

          <div className="gt3d-drop-note">提示：可直接将本地任意 `.glb` 人体模型拖入窗口实时替换全息人影。</div>
        </div>
      </aside>
    </div>
  );
}

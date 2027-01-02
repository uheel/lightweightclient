import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  CloudUpload,
  FileCheck2,
  FolderKanban,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Wifi,
} from "lucide-react";
import type { RealtimeState } from "@radar/core/runtime";
import {
  buildProjectPoints,
  checkPointAcceptanceEligibility,
  DELIVERY_CONCLUSION_META,
  emptyDeliveryIndex,
  getFieldSurvey,
  getProjectAcceptance,
  NETWORK_TYPE_OPTIONS,
  PROJECT_STAGE_META,
  saveDeliveryProject,
  SURVEY_CONCLUSION_META,
  SURVEY_SCENE_OPTIONS,
  type DeliveryOrgIndex,
  type DeliveryProject,
  type DerivedProjectPoint,
  type FieldSurveyRecord,
  type FieldSurveySummary,
  type ProjectAcceptanceRecord,
  type ProjectStage,
  type SurveyConclusion,
} from "@radar/setup/api/delivery";
import type { Radar } from "@radar/setup/api/device";
import { ossFileUrl } from "@radar/setup/api/oss";
import { radarElements, roomSize } from "@radar/setup/api/room";
import type { QlConfig as RadarLayoutConfig } from "@radar/setup/rooms/qinglan";
import {
  fetchDeliveryIndexCached,
  fetchRadarsCached,
  fetchRoomDesignCached,
  fetchSpacesCached,
  invalidateDeliveryIndex,
  peekDeliveryIndex,
  peekRadars,
  peekSpaces,
  type SpaceSnapshot,
} from "../cache/dataCache";
import { BottomSheet } from "../components/BottomSheet";
import { DeliverySyncSheet } from "../components/delivery/DeliverySyncSheet";
import { PointAcceptanceSheet } from "../components/delivery/PointAcceptanceSheet";
import { ProjectAcceptanceView } from "../components/delivery/ProjectAcceptanceView";
import { SurveyFormView } from "../components/delivery/SurveyFormView";
import {
  PredictiveBackSurface,
  type PredictiveBackSurfaceHandle,
} from "../components/PredictiveBackSurface";
import { useToast } from "../components/Toast";
import type {
  OfflineDeliveryDraft,
  PointAcceptanceDraftPayload,
} from "../delivery/offlineStore";
import { deliverySync, subscribeDeliveryChanges } from "../delivery/syncEngine";
import { BACK_PRIORITY } from "../native/predictiveBack";

type SubView = "survey" | "point" | "acceptance";
type SurveyFilter = "all" | SurveyConclusion | "draft";
type PointFilter = "all" | "unaccepted" | "accepted" | "surveyed";

const EMPTY_SPACES: SpaceSnapshot = { buildings: [], floors: [], rooms: [], beds: [] };

export function ProjectsTab({
  orgId,
  orgName,
  refreshKey,
  active = true,
  canSwitchOrg = false,
  onOpenOrgPicker,
  userInitial,
  rtState,
  onOpenProfile,
  onDockVisibleChange,
  onConfigureDevice,
  onMutated,
}: {
  orgId: string;
  orgName: string;
  refreshKey: number;
  active?: boolean;
  canSwitchOrg?: boolean;
  onOpenOrgPicker?: () => void;
  userInitial: string;
  rtState: RealtimeState;
  onOpenProfile: () => void;
  onDockVisibleChange?: (visible: boolean) => void;
  onConfigureDevice: (d: Radar) => void;
  onMutated?: () => void;
}) {
  const toast = useToast();
  const listUnderlayRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const subSurfaceRef = useRef<PredictiveBackSurfaceHandle>(null);

  const [loading, setLoading] = useState(false);
  const [index, setIndex] = useState<DeliveryOrgIndex>(
    () => peekDeliveryIndex(orgId) ?? emptyDeliveryIndex(),
  );
  const [spaces, setSpaces] = useState<SpaceSnapshot>(() => peekSpaces(orgId) ?? EMPTY_SPACES);
  const [radars, setRadars] = useState<Radar[]>(() => peekRadars(orgId) ?? []);
  const [drafts, setDrafts] = useState<OfflineDeliveryDraft[]>([]);

  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [subView, setSubView] = useState<SubView>("survey");
  const [surveyFilter, setSurveyFilter] = useState<SurveyFilter>("all");
  const [pointFilter, setPointFilter] = useState<PointFilter>("all");
  const [keyword, setKeyword] = useState("");

  // 项目选择/新建弹窗
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<DeliveryProject | null>(null);
  const [projName, setProjName] = useState("");
  const [projBuildingIds, setProjBuildingIds] = useState<string[]>([]);
  const [projContact, setProjContact] = useState("");
  const [projAddress, setProjAddress] = useState("");
  const [projStage, setProjStage] = useState<ProjectStage>("survey");
  const [projRemarks, setProjRemarks] = useState("");
  const [savingProj, setSavingProj] = useState(false);

  // 离线同步抽屉
  const [syncOpen, setSyncOpen] = useState(false);

  // 勘察全屏页
  const [surveyEditor, setSurveyEditor] = useState<{
    record?: FieldSurveyRecord;
    draft?: OfflineDeliveryDraft;
  } | null>(null);
  const [loadingRecordId, setLoadingRecordId] = useState<string | null>(null);

  // 点位验收弹窗
  const [pointModal, setPointModal] = useState<{
    point?: DerivedProjectPoint;
    draft?: OfflineDeliveryDraft;
    qlConfig?: RadarLayoutConfig;
    roomWidthM?: number;
    roomLongM?: number;
  } | null>(null);

  // 项目总验收全屏页与已归档预览
  const [projectAccEditor, setProjectAccEditor] = useState<{
    record?: ProjectAcceptanceRecord;
    draft?: OfflineDeliveryDraft;
  } | null>(null);
  const [archivedProjectAcc, setArchivedProjectAcc] = useState<ProjectAcceptanceRecord | null>(null);
  const [loadingProjectAcc, setLoadingProjectAcc] = useState(false);

  const hasFullscreenChild = !!(surveyEditor || projectAccEditor);

  useLayoutEffect(() => {
    if (!active) return;
    onDockVisibleChange?.(!hasFullscreenChild);
    return () => onDockVisibleChange?.(true);
  }, [active, hasFullscreenChild, onDockVisibleChange]);

  async function refreshDrafts() {
    const list = await deliverySync.listCurrentOrgDrafts();
    setDrafts(list);
  }

  async function load(force = false) {
    setLoading(true);
    try {
      const [idx, sp, rd] = await Promise.all([
        fetchDeliveryIndexCached(orgId, force).catch(() => peekDeliveryIndex(orgId) ?? emptyDeliveryIndex()),
        fetchSpacesCached(orgId, force).catch(() => peekSpaces(orgId) ?? EMPTY_SPACES),
        fetchRadarsCached(orgId, force).catch(() => peekRadars(orgId) ?? []),
      ]);
      setIndex(idx);
      setSpaces(sp);
      setRadars(rd);
      await refreshDrafts();
    } catch (e) {
      toast(`加载项目数据失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setSurveyEditor(null);
    setProjectAccEditor(null);
    setPointModal(null);
    setSelectedProjectId("");
    setIndex(peekDeliveryIndex(orgId) ?? emptyDeliveryIndex());
    setSpaces(peekSpaces(orgId) ?? EMPTY_SPACES);
    setRadars(peekRadars(orgId) ?? []);
    void load(refreshKey > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, refreshKey]);

  useEffect(() => {
    return subscribeDeliveryChanges(() => {
      void refreshDrafts();
      void fetchDeliveryIndexCached(orgId, true)
        .then(setIndex)
        .catch(() => {});
    });
  }, [orgId]);

  const currentProject = useMemo(() => {
    if (!index.projects.length) return undefined;
    return index.projects.find((p) => p.id === selectedProjectId) ?? index.projects[0];
  }, [index.projects, selectedProjectId]);

  useEffect(() => {
    if (currentProject && currentProject.id !== selectedProjectId) {
      setSelectedProjectId(currentProject.id);
    }
  }, [currentProject, selectedProjectId]);

  const projectAccSummary = useMemo(
    () => (currentProject ? index.projectAcceptances.find((a) => a.projectId === currentProject.id) : undefined),
    [index.projectAcceptances, currentProject],
  );

  // 切到「项目验收」子视图时按需加载完整归档详情（含照片墙与双签预览）
  useEffect(() => {
    if (!active || subView !== "acceptance" || !currentProject || !projectAccSummary) {
      setArchivedProjectAcc(null);
      return;
    }
    let alive = true;
    setLoadingProjectAcc(true);
    void getProjectAcceptance(currentProject.id)
      .then((rec) => {
        if (alive) setArchivedProjectAcc(rec ?? null);
      })
      .catch(() => {
        if (alive) setArchivedProjectAcc(null);
      })
      .finally(() => {
        if (alive) setLoadingProjectAcc(false);
      });
    return () => {
      alive = false;
    };
  }, [active, subView, currentProject?.id, projectAccSummary?.updatedAt]);

  const { points, stats } = useMemo(() => {
    if (!currentProject) {
      return {
        points: [] as DerivedProjectPoint[],
        stats: {
          totalPoints: 0,
          acceptedPoints: 0,
          passedPoints: 0,
          unacceptedPoints: 0,
          onlinePoints: 0,
          surveyedCount: 0,
          completionRate: 0,
        },
      };
    }
    return buildProjectPoints(currentProject, spaces, radars, index);
  }, [currentProject, spaces, radars, index]);

  const projectSurveys = useMemo(
    () => (currentProject ? index.surveys.filter((s) => s.projectId === currentProject.id) : []),
    [index.surveys, currentProject],
  );

  const projectSurveyDrafts = useMemo(
    () => drafts.filter((d) => d.kind === "survey" && (!currentProject || d.projectId === currentProject.id)),
    [drafts, currentProject],
  );

  const pendingPointDraftByKey = useMemo(() => {
    const map = new Map<string, OfflineDeliveryDraft>();
    for (const d of drafts) {
      if (d.kind === "point_acceptance") map.set(d.targetKey, d);
    }
    return map;
  }, [drafts]);

  const queuedCount = drafts.filter((d) => d.status === "queued" || d.status === "error").length;
  const draftOnlyCount = drafts.filter((d) => d.status === "draft").length;

  const filteredSurveys = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return projectSurveys.filter((s) => {
      if (surveyFilter === "draft") return false;
      if (surveyFilter !== "all" && s.conclusion !== surveyFilter) return false;
      if (!q) return true;
      return `${s.recordNo} ${s.buildingName} ${s.floorName ?? ""} ${s.roomName} ${s.surveyorName}`.toLowerCase().includes(q);
    });
  }, [projectSurveys, surveyFilter, keyword]);

  const filteredPoints = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return points.filter((p) => {
      if (pointFilter === "unaccepted" && p.accepted) return false;
      if (pointFilter === "accepted" && !p.accepted) return false;
      if (pointFilter === "surveyed" && !p.survey) return false;
      if (!q) return true;
      return `${p.buildingName ?? ""} ${p.floorName ?? ""} ${p.roomName} ${p.sn ?? ""} ${p.deviceName ?? ""}`.toLowerCase().includes(q);
    });
  }, [points, pointFilter, keyword]);

  async function handleQuickInitOrgProject() {
    setSavingProj(true);
    try {
      const res = await saveDeliveryProject({
        name: `${orgName} 实施项目`,
        stage: "survey",
      });
      invalidateDeliveryIndex(orgId);
      setIndex(res.index);
      setSelectedProjectId(res.project.id);
      toast(`已创建项目「${res.project.name}」`, "ok");
    } catch (e) {
      toast(`创建项目失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setSavingProj(false);
    }
  }

  function openProjectModal(edit?: DeliveryProject) {
    setEditingProject(edit ?? null);
    setProjName(edit?.name ?? `${orgName} 实施项目`);
    setProjBuildingIds(edit?.buildingIds ? [...edit.buildingIds] : []);
    setProjContact(edit?.contactName ?? "");
    setProjAddress(edit?.address ?? "");
    setProjStage(edit?.stage ?? "survey");
    setProjRemarks(edit?.remarks ?? "");
    setProjectModalOpen(true);
  }

  async function handleSaveProject() {
    if (!projName.trim()) {
      toast("请输入实施项目名称", "warn");
      return;
    }
    setSavingProj(true);
    try {
      const res = await saveDeliveryProject({
        ...(editingProject
          ? {
              id: editingProject.id,
              code: editingProject.code,
              createdAt: editingProject.createdAt,
              createdBy: editingProject.createdBy,
            }
          : {}),
        name: projName.trim(),
        buildingIds: projBuildingIds.length ? projBuildingIds : undefined,
        stage: projStage,
        contactName: projContact.trim() || undefined,
        address: projAddress.trim() || undefined,
        remarks: projRemarks.trim() || undefined,
      });
      invalidateDeliveryIndex(orgId);
      setIndex(res.index);
      setSelectedProjectId(res.project.id);
      setProjectModalOpen(false);
      toast(editingProject ? "项目信息已更新" : `已新建项目「${res.project.name}」`, "ok");
    } catch (e) {
      toast(`保存项目失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setSavingProj(false);
    }
  }

  async function handleOpenSurveyDetail(s: FieldSurveySummary) {
    setLoadingRecordId(s.id);
    try {
      const rec = await getFieldSurvey(s.id);
      if (!rec) {
        toast("未读取到该勘察记录详情，可能已被删除", "warn");
        return;
      }
      setSurveyEditor({ record: rec });
    } catch (e) {
      toast(`读取勘察详情失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoadingRecordId(null);
    }
  }

  async function handleOpenPointAcceptance(pt: DerivedProjectPoint) {
    const elig = checkPointAcceptanceEligibility({
      sn: pt.sn,
      roomId: pt.roomId,
      isDisabled: pt.radar?.isDisabled,
      online: pt.online,
    });
    if (!elig.allowed && !pt.acceptance) {
      toast(elig.message || "设备未绑定或未安装，不允许点位拍照验收", "warn");
      return;
    }

    const localDraft = pendingPointDraftByKey.get(pt.pointKey);
    let qlConfig: RadarLayoutConfig | undefined;
    let roomWidthM: number | undefined;
    let roomLongM: number | undefined;

    if (pt.roomId) {
      try {
        const design = await fetchRoomDesignCached(orgId, pt.roomId);
        const roomObj = spaces.rooms.find((r) => r.id === pt.roomId);
        const sz = roomSize(design, roomObj);
        roomWidthM = Number((sz.width / 100).toFixed(1));
        roomLongM = Number((sz.height / 100).toFixed(1));
        if (pt.sn) {
          const snLower = pt.sn.toLowerCase();
          qlConfig = radarElements(design).find((e) => e.sn?.toLowerCase() === snLower)?.qingLanConfig;
        }
      } catch {
        /* 忽略房间设计读取失败 */
      }
    }

    setPointModal({
      point: pt,
      draft: localDraft,
      qlConfig,
      roomWidthM,
      roomLongM,
    });
  }

  function handleResumeOfflineDraft(draft: OfflineDeliveryDraft) {
    if (draft.projectId && index.projects.some((p) => p.id === draft.projectId)) {
      setSelectedProjectId(draft.projectId);
    }
    if (draft.kind === "survey") {
      setSurveyEditor({ draft });
    } else if (draft.kind === "point_acceptance") {
      const p = draft.payload as PointAcceptanceDraftPayload;
      const matched = points.find((x) => x.pointKey === draft.targetKey || (p.sn && x.sn === p.sn));
      setPointModal({
        point: matched,
        draft,
        qlConfig: p.radarLayoutConfig,
        roomWidthM: p.roomWidthM,
        roomLongM: p.roomLongM,
      });
    } else {
      setProjectAccEditor({ draft });
    }
  }

  async function handleOpenProjectAcceptanceEditor() {
    if (!currentProject) return;
    const localDraft = drafts.find((d) => d.kind === "project_acceptance" && d.projectId === currentProject.id);
    if (localDraft) {
      setProjectAccEditor({ draft: localDraft });
      return;
    }
    if (projectAccSummary && !archivedProjectAcc) {
      setLoadingProjectAcc(true);
      try {
        const rec = await getProjectAcceptance(currentProject.id);
        setProjectAccEditor({ record: rec });
      } finally {
        setLoadingProjectAcc(false);
      }
      return;
    }
    setProjectAccEditor({ record: archivedProjectAcc ?? undefined });
  }

  const rtOk = rtState === "connected";
  const rtWarn = rtState === "connecting" || rtState === "reconnecting";

  function buildingScopeText(p: DeliveryProject): string {
    if (!p.buildingIds || !p.buildingIds.length) return "全机构范围";
    const names = p.buildingIds
      .map((bid) => spaces.buildings.find((b) => b.id === bid)?.buildingName)
      .filter(Boolean);
    return names.length ? names.join("、") : `${p.buildingIds.length} 栋楼`;
  }

  return (
    <div className="m-pb-stack">
      <div
        ref={listUnderlayRef}
        className="m-scroll m-pro-devices"
        aria-hidden={hasFullscreenChild}
        style={hasFullscreenChild ? { pointerEvents: "none" } : undefined}
      >
        {/* 顶部栏 */}
        <div className="m-pro-bar">
          <div style={{ minWidth: 0 }}>
            <b>项目实施</b>
            <span className="m-pro-bar-sub">
              <i className={`m-rt-dot${rtOk ? " ok" : rtWarn ? " warn" : ""}`} />
              {canSwitchOrg && onOpenOrgPicker ? (
                <button
                  type="button"
                  className="m-org-trigger pro"
                  onClick={onOpenOrgPicker}
                  aria-label={`当前机构 ${orgName}，点击搜索切换`}
                >
                  <span>{orgName}</span>
                  <ChevronDown size={12} />
                </button>
              ) : (
                <span>{orgName}</span>
              )}
              <span>· 业务平台直存</span>
            </span>
          </div>
          <div className="m-row" style={{ gap: 8 }}>
            <button
              type="button"
              className={`m-bell-btn${queuedCount > 0 ? " has-alarm" : ""}`}
              onClick={() => setSyncOpen(true)}
              aria-label={`离线队列，${drafts.length} 条`}
              title="离线草稿与待回传队列"
            >
              <CloudUpload size={15} />
              {drafts.length > 0 && (
                <span className="m-bell-badge">{drafts.length > 99 ? "99+" : drafts.length}</span>
              )}
            </button>
            <button type="button" className="m-round-icon-btn" onClick={() => void load(true)} aria-label="刷新">
              <RefreshCw size={15} className={loading ? "spin" : undefined} />
            </button>
            <button type="button" className="m-avatar-btn" onClick={onOpenProfile} aria-label="工作台设置">
              {userInitial}
            </button>
          </div>
        </div>

        {/* 离线待传提示条 */}
        {(queuedCount > 0 || draftOnlyCount > 0) && (
          <button
            type="button"
            className="m-sync-strip"
            onClick={() => setSyncOpen(true)}
          >
            <div className="m-row" style={{ gap: 7, minWidth: 0 }}>
              <CloudUpload size={15} style={{ flexShrink: 0 }} />
              <span style={{ fontSize: 12.5 }}>
                本地离线档案：
                {queuedCount > 0 ? <b>{queuedCount} 份待回传</b> : null}
                {queuedCount > 0 && draftOnlyCount > 0 ? " · " : ""}
                {draftOnlyCount > 0 ? `${draftOnlyCount} 份草稿` : null}
              </span>
            </div>
            <span className="m-row small" style={{ gap: 2, fontWeight: 600 }}>
              管理/同步 <ChevronRight size={14} />
            </span>
          </button>
        )}

        {/* 空项目初始化引导 */}
        {!currentProject ? (
          <div className="m-card" style={{ padding: 20, textAlign: "center" }}>
            <div className="m-pro-reticle" style={{ width: 62, height: 62, margin: "0 auto 12px" }}>
              <FolderKanban size={28} />
            </div>
            <h3 style={{ margin: "0 0 6px", fontSize: 16 }}>建立机构实施项目档案</h3>
            <p className="small muted" style={{ margin: "0 0 14px", lineHeight: 1.5 }}>
              已同步当前机构 {spaces.buildings.length} 栋楼 · {spaces.rooms.length} 间房 · {radars.filter((r) => !r.isDisabled).length} 台雷达。
              创建项目后即可回传现场勘察记录、逐点核验并提交项目总验收。
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                className="m-btn m-btn-primary m-btn-block"
                disabled={savingProj}
                onClick={() => void handleQuickInitOrgProject()}
              >
                {savingProj ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
                一键初始化「{orgName} 实施项目」
              </button>
              <button
                type="button"
                className="m-btn m-btn-soft m-btn-block"
                onClick={() => openProjectModal()}
              >
                自定义分期 / 按楼栋建项
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* 当前项目选择卡 */}
            <div className="m-card m-project-banner">
              <div className="m-row" style={{ justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
                <button
                  type="button"
                  className="m-project-select-btn"
                  onClick={() => setProjectPickerOpen(true)}
                >
                  <FolderKanban size={15} color="var(--rc-primary)" style={{ flexShrink: 0 }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {currentProject.name}
                  </span>
                  <ChevronDown size={14} style={{ flexShrink: 0 }} />
                </button>
                <div className="m-row" style={{ gap: 6, flexShrink: 0 }}>
                  <span className={`m-chip ${PROJECT_STAGE_META[currentProject.stage].cls}`} style={{ fontSize: 10.5 }}>
                    {PROJECT_STAGE_META[currentProject.stage].label}
                  </span>
                  <button
                    type="button"
                    className="m-icon-btn"
                    aria-label="编辑项目"
                    onClick={() => openProjectModal(currentProject)}
                  >
                    <SlidersHorizontal size={14} />
                  </button>
                </div>
              </div>

              <div className="small muted m-row" style={{ gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <span className="mono">{currentProject.code}</span>
                <span>· {buildingScopeText(currentProject)}</span>
                {currentProject.contactName && <span>· 对接人 {currentProject.contactName}</span>}
              </div>

              {/* 4 列进度 KPI */}
              <div className="m-grid-4" style={{ gap: 6, textAlign: "center", marginBottom: 8 }}>
                <div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: 15 }}>{stats.surveyedCount}</div>
                  <div className="small muted" style={{ fontSize: 10.5 }}>勘察记录</div>
                </div>
                <div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: 15 }}>{stats.totalPoints}</div>
                  <div className="small muted" style={{ fontSize: 10.5 }}>项目点位</div>
                </div>
                <div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: 15, color: "var(--md-ok-fg, #059669)" }}>
                    {stats.passedPoints}
                  </div>
                  <div className="small muted" style={{ fontSize: 10.5 }}>已验收</div>
                </div>
                <div>
                  <div
                    className="mono"
                    style={{
                      fontWeight: 700,
                      fontSize: 13,
                      color: projectAccSummary?.passed ? "var(--md-ok-fg, #059669)" : "var(--rc-primary)",
                    }}
                  >
                    {projectAccSummary ? (projectAccSummary.passed ? "已归档" : "待整改") : `${stats.completionRate}%`}
                  </div>
                  <div className="small muted" style={{ fontSize: 10.5 }}>总验收</div>
                </div>
              </div>

              <div className="m-progress">
                <i
                  className={stats.completionRate === 100 && stats.totalPoints > 0 ? "ok" : ""}
                  style={{ width: `${stats.completionRate}%` }}
                />
              </div>
            </div>

            {/* 三段子视图切换 */}
            <div className="m-seg" style={{ marginBottom: 10 }}>
              <button
                type="button"
                className={`m-seg-btn${subView === "survey" ? " active" : ""}`}
                onClick={() => setSubView("survey")}
              >
                现场勘察 ({projectSurveys.length})
              </button>
              <button
                type="button"
                className={`m-seg-btn${subView === "point" ? " active" : ""}`}
                onClick={() => setSubView("point")}
              >
                点位验收 ({stats.passedPoints}/{stats.totalPoints})
              </button>
              <button
                type="button"
                className={`m-seg-btn${subView === "acceptance" ? " active" : ""}`}
                onClick={() => setSubView("acceptance")}
              >
                项目验收
              </button>
            </div>

            {/* ============== 子视图 1：现场勘察记录档案 ============== */}
            {subView === "survey" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <button
                  type="button"
                  className="m-btn m-btn-primary m-btn-block"
                  onClick={() => setSurveyEditor({})}
                >
                  <Plus size={16} /> 新增现场勘察记录
                </button>

                <div style={{ position: "relative" }}>
                  <Search size={15} color="#71717A" style={{ position: "absolute", left: 12, top: 13 }} />
                  <input
                    className="m-input"
                    style={{ height: 40, paddingLeft: 34, fontSize: 13, borderRadius: 12 }}
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="搜索楼栋、房间、勘察单号或勘察人"
                  />
                </div>

                <div className="m-filter-row" style={{ marginBottom: 0 }}>
                  {(
                    [
                      ["all", `全部 ${projectSurveys.length}`],
                      ["ready", `可实施 ${projectSurveys.filter((s) => s.conclusion === "ready").length}`],
                      ["conditional", `需整改 ${projectSurveys.filter((s) => s.conclusion === "conditional").length}`],
                      ["blocked", `暂不具备 ${projectSurveys.filter((s) => s.conclusion === "blocked").length}`],
                      ...(projectSurveyDrafts.length
                        ? ([["draft", `本地草稿 ${projectSurveyDrafts.length}`]] as [SurveyFilter, string][])
                        : []),
                    ] as [SurveyFilter, string][]
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      className={`m-filter-pill${surveyFilter === k ? " active" : ""}`}
                      onClick={() => setSurveyFilter(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* 本地未回传勘察草稿 */}
                {(surveyFilter === "all" || surveyFilter === "draft") &&
                  projectSurveyDrafts.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className="m-survey-card"
                      onClick={() => setSurveyEditor({ draft: d })}
                    >
                      <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                        <div className="m-row" style={{ gap: 6, marginBottom: 4 }}>
                          <span className={`m-chip ${d.status === "error" ? "err" : "warn"}`} style={{ fontSize: 10 }}>
                            {d.status === "draft" ? "本地草稿" : d.status === "error" ? "待重试" : "离线待传"}
                          </span>
                          <span className="small muted">{d.updatedAt.slice(5, 16).replace("T", " ")}</span>
                        </div>
                        <b style={{ display: "block", fontSize: 14 }}>{d.title}</b>
                        <div className="small muted" style={{ marginTop: 2 }}>
                          {d.subtitle} · 照片 {d.payload.photos.length} 张
                        </div>
                      </div>
                      <ChevronRight size={15} className="muted" />
                    </button>
                  ))}

                {/* 已归档勘察记录列表 */}
                {filteredSurveys.length === 0 && (surveyFilter !== "draft" || projectSurveyDrafts.length === 0) ? (
                  <div className="m-card small muted" style={{ textAlign: "center", padding: 26 }}>
                    <ClipboardList size={26} style={{ marginBottom: 6, opacity: 0.55 }} />
                    <div>暂无已回传的现场勘察记录，点击上方按钮开始采集</div>
                  </div>
                ) : (
                  filteredSurveys.map((s) => {
                    const meta = SURVEY_CONCLUSION_META[s.conclusion];
                    const sceneLabel = SURVEY_SCENE_OPTIONS.find((o) => o.value === s.scenePreset)?.label ?? s.scenePreset;
                    const netLabel = NETWORK_TYPE_OPTIONS.find((o) => o.value === s.networkType)?.label ?? s.networkType;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className="m-survey-card"
                        disabled={loadingRecordId === s.id}
                        onClick={() => void handleOpenSurveyDetail(s)}
                      >
                        {s.coverPhotoFileId && (
                          <img
                            src={ossFileUrl(s.coverPhotoFileId, 160)}
                            alt="勘察封面"
                            className="m-survey-cover"
                          />
                        )}
                        <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                          <div className="m-row" style={{ justifyContent: "space-between", gap: 6, marginBottom: 4 }}>
                            <b style={{ fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {[s.buildingName, s.floorName, s.roomName].filter(Boolean).join(" / ")}
                            </b>
                            <span className={`m-chip ${meta.cls}`} style={{ fontSize: 10, flexShrink: 0 }}>
                              {meta.label}
                            </span>
                          </div>
                          <div className="m-row small muted" style={{ gap: 6, flexWrap: "wrap" }}>
                            <span>{sceneLabel}</span>
                            <span>· {s.mountType === "top" ? "顶装" : "侧装"}{s.recommendedMountHeightM ? ` ${s.recommendedMountHeightM}m` : ""}</span>
                            <span>· <Wifi size={11} style={{ verticalAlign: -1 }} /> {netLabel}</span>
                            {s.interferenceCount > 0 && (
                              <span style={{ color: "var(--md-warn-fg, #d97706)" }}>· 干扰源 {s.interferenceCount} 项</span>
                            )}
                          </div>
                          <div className="m-row small muted" style={{ justifyContent: "space-between", marginTop: 6, fontSize: 11 }}>
                            <span className="mono">{s.recordNo}</span>
                            <span>{s.photoCount} 图 · {s.surveyorName} · {s.surveyedAt.slice(5, 16).replace("T", " ")}</span>
                          </div>
                        </div>
                        {loadingRecordId === s.id ? <Loader2 size={15} className="spin" /> : <ChevronRight size={15} className="muted" />}
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {/* ============== 子视图 2：点位验收清单 ============== */}
            {subView === "point" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ position: "relative" }}>
                  <Search size={15} color="#71717A" style={{ position: "absolute", left: 12, top: 13 }} />
                  <input
                    className="m-input"
                    style={{ height: 40, paddingLeft: 34, fontSize: 13, borderRadius: 12 }}
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="搜房间、楼栋、设备名或雷达 SN"
                  />
                </div>

                <div className="m-filter-row" style={{ marginBottom: 0 }}>
                  {(
                    [
                      ["all", `全部 ${points.length}`],
                      ["unaccepted", `未验收 ${stats.unacceptedPoints}`],
                      ["accepted", `已验收 ${stats.passedPoints}`],
                      ["surveyed", `已勘察 ${points.filter((p) => !!p.survey).length}`],
                    ] as [PointFilter, string][]
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      className={`m-filter-pill${pointFilter === k ? " active" : ""}`}
                      onClick={() => setPointFilter(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {filteredPoints.length === 0 ? (
                  <div className="m-card small muted" style={{ textAlign: "center", padding: 26 }}>
                    <MapPin size={26} style={{ marginBottom: 6, opacity: 0.55 }} />
                    <div>当前筛选条件下暂无项目点位</div>
                  </div>
                ) : (
                  filteredPoints.map((pt) => {
                    const localDraft = pendingPointDraftByKey.get(pt.pointKey);
                    const accMeta = pt.acceptance ? DELIVERY_CONCLUSION_META[pt.acceptance.result] : undefined;
                    const elig = checkPointAcceptanceEligibility({
                      sn: pt.sn,
                      roomId: pt.roomId,
                      isDisabled: pt.radar?.isDisabled,
                      online: pt.online,
                    });
                    const canOpen = elig.allowed || !!pt.acceptance;
                    return (
                      <div key={pt.pointKey} className="m-point-card">
                        <div className="m-row" style={{ justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
                          <div className="m-row" style={{ gap: 6, minWidth: 0 }}>
                            <span className={`m-status-dot${pt.online ? " online" : ""}`} />
                            <b style={{ fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {[pt.buildingName, pt.floorName, pt.roomName].filter(Boolean).join(" / ")}
                            </b>
                          </div>
                          <div className="m-row" style={{ gap: 4, flexShrink: 0 }}>
                            {localDraft && (
                              <span className={`m-chip ${localDraft.status === "error" ? "err" : "warn"}`} style={{ fontSize: 10 }}>
                                {localDraft.status === "error" ? "待重试" : "离线待传"}
                              </span>
                            )}
                            {accMeta ? (
                              <span className={`m-chip ${accMeta.cls}`} style={{ fontSize: 10 }}>
                                {accMeta.label}
                              </span>
                            ) : !elig.allowed ? (
                              <span className="m-chip warn" style={{ fontSize: 10 }}>{elig.shortLabel}</span>
                            ) : (
                              <span className="m-chip" style={{ fontSize: 10 }}>待验收</span>
                            )}
                          </div>
                        </div>

                        <div className="m-row small muted" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                          <span className="mono">{pt.sn ? `SN ${pt.sn}` : "尚未绑定雷达"}</span>
                          {pt.sn && !pt.roomId && <span>· 未绑定房间</span>}
                          {pt.deviceType ? <span>· {pt.deviceType}型</span> : null}
                          {pt.survey && <span className="m-chip primary" style={{ fontSize: 10, padding: "1px 6px" }}>已勘察</span>}
                          {pt.acceptance && (
                            <span className="mono" style={{ fontSize: 11 }}>
                              · {pt.acceptance.reportNo} ({pt.acceptance.photoCount}图)
                            </span>
                          )}
                        </div>

                        <div className="m-row" style={{ gap: 8 }}>
                          {pt.radar && (
                            <button
                              type="button"
                              className="m-btn m-btn-sm"
                              style={{ flex: 0.9 }}
                              onClick={() => onConfigureDevice(pt.radar!)}
                            >
                              <SlidersHorizontal size={13} /> 区域配置
                            </button>
                          )}
                          <button
                            type="button"
                            className={`m-btn m-btn-sm ${!canOpen ? "" : pt.accepted ? "m-btn-soft" : "m-btn-primary"}`}
                            style={{ flex: 1.3 }}
                            disabled={!canOpen}
                            onClick={() => void handleOpenPointAcceptance(pt)}
                          >
                            <ClipboardCheck size={14} />
                            {!canOpen
                              ? `${elig.shortLabel} · 不可验收`
                              : !elig.allowed && pt.acceptance
                                ? "查看验收档案"
                                : localDraft
                                  ? "继续/回传验收"
                                  : pt.accepted
                                    ? "查看/补录验收"
                                    : "点位拍照验收"}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* ============== 子视图 3：项目总验收归档 ============== */}
            {subView === "acceptance" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="m-card" style={{ marginBottom: 0 }}>
                  <div className="m-card-head">
                    <h3>整体验收准备度</h3>
                    <span className={`m-chip ${stats.unacceptedPoints === 0 && stats.totalPoints > 0 ? "ok" : "warn"}`}>
                      {stats.passedPoints} / {stats.totalPoints} 点位已通过
                    </span>
                  </div>
                  <div className="m-progress" style={{ marginBottom: 10 }}>
                    <i
                      className={stats.unacceptedPoints === 0 && stats.totalPoints > 0 ? "ok" : ""}
                      style={{ width: `${stats.completionRate}%` }}
                    />
                  </div>
                  <div className="m-grid-3" style={{ gap: 8, textAlign: "center", marginBottom: 12 }}>
                    <div className="m-stat-box">
                      <b className="mono">{stats.surveyedCount}</b>
                      <span className="small muted">勘察档案</span>
                    </div>
                    <div className="m-stat-box">
                      <b className="mono">{stats.passedPoints}</b>
                      <span className="small muted">已验点位</span>
                    </div>
                    <div className="m-stat-box">
                      <b className="mono" style={{ color: stats.unacceptedPoints ? "var(--md-warn-fg, #d97706)" : undefined }}>
                        {stats.unacceptedPoints}
                      </b>
                      <span className="small muted">待验点位</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="m-btn m-btn-primary m-btn-block"
                    disabled={loadingProjectAcc}
                    onClick={() => void handleOpenProjectAcceptanceEditor()}
                  >
                    {loadingProjectAcc ? <Loader2 size={15} className="spin" /> : <FileCheck2 size={15} />}
                    {projectAccSummary ? "更新 / 补录项目总验收档案" : "发起项目总验收回传"}
                  </button>
                </div>

                {projectAccSummary && (
                  <div className="m-card" style={{ marginBottom: 0 }}>
                    <div className="m-card-head">
                      <div className="m-row" style={{ gap: 6 }}>
                        <CheckCircle2 size={16} color={projectAccSummary.passed ? "#10b981" : "#d97706"} />
                        <h3>已归档项目验收单</h3>
                      </div>
                      <span className={`m-chip ${DELIVERY_CONCLUSION_META[projectAccSummary.result].cls}`}>
                        {DELIVERY_CONCLUSION_META[projectAccSummary.result].label}
                      </span>
                    </div>

                    <div className="m-info-banner small" style={{ marginBottom: 10 }}>
                      <div className="mono" style={{ fontWeight: 700 }}>单号：{projectAccSummary.reportNo}</div>
                      <div>归档时间：{projectAccSummary.acceptedAt.slice(0, 16).replace("T", " ")}</div>
                      <div>实施负责人：{projectAccSummary.installerName} · 客户签收：{projectAccSummary.customerName}</div>
                      <div>提交时点位：{projectAccSummary.passedPoints} / {projectAccSummary.totalPoints} 通过</div>
                    </div>

                    {loadingProjectAcc ? (
                      <div className="small muted">正在加载归档凭证与签名…</div>
                    ) : archivedProjectAcc ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {archivedProjectAcc.remarks && (
                          <div className="small">
                            <span className="muted">交接备注：</span>
                            {archivedProjectAcc.remarks}
                          </div>
                        )}
                        {archivedProjectAcc.photos.length > 0 && (
                          <div>
                            <div className="small muted" style={{ marginBottom: 6 }}>验收照片凭证 ({archivedProjectAcc.photos.length})</div>
                            <div className="m-photo-strip">
                              {archivedProjectAcc.photos.map((ph) => (
                                <img
                                  key={ph.id}
                                  src={ossFileUrl(ph.fileId, 240)}
                                  alt="项目验收凭证"
                                  className="m-photo-strip-item"
                                />
                              ))}
                            </div>
                          </div>
                        )}
                        {(archivedProjectAcc.installerSignatureFileId || archivedProjectAcc.customerSignatureFileId) && (
                          <div className="m-grid-2" style={{ gap: 8 }}>
                            {archivedProjectAcc.installerSignatureFileId && (
                              <div className="m-sig-preview">
                                <img src={ossFileUrl(archivedProjectAcc.installerSignatureFileId)} alt="实施方签名" />
                                <span className="m-sig-badge">实施方签名</span>
                              </div>
                            )}
                            {archivedProjectAcc.customerSignatureFileId && (
                              <div className="m-sig-preview">
                                <img src={ossFileUrl(archivedProjectAcc.customerSignatureFileId)} alt="客户方签名" />
                                <span className="m-sig-badge">客户签收</span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 压暗遮罩 */}
      {hasFullscreenChild && <div ref={scrimRef} className="m-pb-underlay-scrim" aria-hidden="true" />}

      {/* 全屏现场勘察记录采集/详情页 */}
      {surveyEditor && currentProject && (
        <PredictiveBackSurface
          enabled={active}
          priority={BACK_PRIORITY.SUBVIEW}
          hasUnderlay={true}
          underlayRef={listUnderlayRef}
          scrimRef={scrimRef}
          surfaceRef={subSurfaceRef}
          onBack={() => setSurveyEditor(null)}
          className="m-pb-fill m-pb-overlay"
        >
          <SurveyFormView
            project={currentProject}
            spaces={spaces}
            existingRecord={surveyEditor.record}
            existingDraft={surveyEditor.draft}
            onBack={() => (subSurfaceRef.current ? subSurfaceRef.current.triggerBack() : setSurveyEditor(null))}
            onSaved={() => {
              void load(true);
              onMutated?.();
            }}
            onDeleted={() => {
              void load(true);
              onMutated?.();
            }}
          />
        </PredictiveBackSurface>
      )}

      {/* 全屏项目总验收归档页 */}
      {projectAccEditor && currentProject && (
        <PredictiveBackSurface
          enabled={active}
          priority={BACK_PRIORITY.SUBVIEW}
          hasUnderlay={true}
          underlayRef={listUnderlayRef}
          scrimRef={scrimRef}
          surfaceRef={subSurfaceRef}
          onBack={() => setProjectAccEditor(null)}
          className="m-pb-fill m-pb-overlay"
        >
          <ProjectAcceptanceView
            project={currentProject}
            points={points}
            stats={stats}
            existingRecord={projectAccEditor.record}
            existingDraft={projectAccEditor.draft}
            onBack={() => (subSurfaceRef.current ? subSurfaceRef.current.triggerBack() : setProjectAccEditor(null))}
            onJumpToPoint={(pt) => {
              setProjectAccEditor(null);
              setSubView("point");
              void handleOpenPointAcceptance(pt);
            }}
            onSaved={() => {
              void load(true);
              onMutated?.();
            }}
          />
        </PredictiveBackSurface>
      )}

      {/* 点位验收抽屉 */}
      {pointModal && (() => {
        const draftPayload =
          pointModal.draft?.kind === "point_acceptance"
            ? (pointModal.draft.payload as PointAcceptanceDraftPayload)
            : undefined;
        return (
          <PointAcceptanceSheet
            open={true}
            onClose={() => setPointModal(null)}
            projectId={currentProject?.id ?? draftPayload?.projectId}
            sn={pointModal.point?.sn ?? draftPayload?.sn ?? ""}
            deviceName={pointModal.point?.deviceName ?? draftPayload?.deviceName}
            deviceType={pointModal.point?.deviceType ?? draftPayload?.deviceType}
            firmwareVersion={pointModal.point?.radar?.firmwareVersion ?? draftPayload?.firmwareVersion}
            externalDeviceId={pointModal.point?.radar?.id ?? draftPayload?.deviceId}
            externalRoomId={pointModal.point?.roomId ?? draftPayload?.roomId}
            buildingId={pointModal.point?.buildingId ?? draftPayload?.buildingId}
            buildingName={pointModal.point?.buildingName ?? draftPayload?.buildingName}
            floorId={pointModal.point?.floorId ?? draftPayload?.floorId}
            floorName={pointModal.point?.floorName ?? draftPayload?.floorName}
            roomName={pointModal.point?.roomName ?? draftPayload?.roomName}
            roomWidthM={pointModal.roomWidthM ?? draftPayload?.roomWidthM}
            roomLongM={pointModal.roomLongM ?? draftPayload?.roomLongM}
            qlConfig={pointModal.qlConfig ?? draftPayload?.radarLayoutConfig}
            online={pointModal.point?.online ?? draftPayload?.onlineAtAccept}
            isDisabled={pointModal.point?.radar?.isDisabled}
            rssi={pointModal.point?.radar?.rssi ?? draftPayload?.rssi}
            linkedSurvey={pointModal.point?.survey}
            existingSummary={pointModal.point?.acceptance}
            existingDraft={pointModal.draft}
            onSubmitted={() => {
              void load(true);
              onMutated?.();
            }}
          />
        );
      })()}

      {/* 项目列表切换抽屉 */}
      <BottomSheet open={projectPickerOpen} title="切换或新建实施项目" onClose={() => setProjectPickerOpen(false)}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-block"
            onClick={() => {
              setProjectPickerOpen(false);
              openProjectModal();
            }}
          >
            <Plus size={15} /> 新建实施项目
          </button>
          {index.projects.map((p) => {
            const activeProj = p.id === currentProject?.id;
            return (
              <button
                key={p.id}
                type="button"
                className={`m-dev-card${activeProj ? " active" : ""}`}
                style={{ width: "100%", textAlign: "left" }}
                onClick={() => {
                  setSelectedProjectId(p.id);
                  setProjectPickerOpen(false);
                }}
              >
                <div className="m-dev-top">
                  <b style={{ fontSize: 14 }}>{p.name}</b>
                  <span className={`m-chip ${PROJECT_STAGE_META[p.stage].cls}`} style={{ fontSize: 10 }}>
                    {PROJECT_STAGE_META[p.stage].label}
                  </span>
                </div>
                <div className="m-dev-meta">
                  <span className="mono">{p.code}</span>
                  <span>{buildingScopeText(p)}</span>
                </div>
              </button>
            );
          })}
        </div>
      </BottomSheet>

      {/* 新建 / 编辑项目抽屉 */}
      <BottomSheet
        open={projectModalOpen}
        title={editingProject ? "编辑实施项目" : "新建实施项目"}
        onClose={() => setProjectModalOpen(false)}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="m-field" style={{ marginBottom: 0 }}>
            <div className="m-label">项目名称（必填）</div>
            <input
              type="text"
              className="m-input"
              value={projName}
              onChange={(e) => setProjName(e.target.value)}
              placeholder={`例如：${orgName} 一期雷达实施`}
            />
          </div>

          <div className="m-field" style={{ marginBottom: 0 }}>
            <div className="m-label">实施阶段</div>
            <div className="m-chip-wrap">
              {(["survey", "installing", "point_accepting", "accepted"] as ProjectStage[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`m-filter-pill${projStage === st ? " active" : ""}`}
                  onClick={() => setProjStage(st)}
                >
                  {PROJECT_STAGE_META[st].label}
                </button>
              ))}
            </div>
          </div>

          {spaces.buildings.length > 0 && (
            <div className="m-field" style={{ marginBottom: 0 }}>
              <div className="m-label">
                <Building2 size={12} style={{ verticalAlign: -1, marginRight: 4 }} />
                项目覆盖楼栋（不选则默认全机构）
              </div>
              <div className="m-chip-wrap">
                {spaces.buildings.map((b) => {
                  const picked = projBuildingIds.includes(b.id);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      className={`m-filter-pill${picked ? " active" : ""}`}
                      onClick={() =>
                        setProjBuildingIds((prev) =>
                          prev.includes(b.id) ? prev.filter((id) => id !== b.id) : [...prev, b.id],
                        )
                      }
                    >
                      {b.buildingName}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="m-grid-2" style={{ gap: 8 }}>
            <div>
              <div className="m-label">客户对接人</div>
              <input
                type="text"
                className="m-input"
                value={projContact}
                onChange={(e) => setProjContact(e.target.value)}
                placeholder="选填"
              />
            </div>
            <div>
              <div className="m-label">实施地址</div>
              <input
                type="text"
                className="m-input"
                value={projAddress}
                onChange={(e) => setProjAddress(e.target.value)}
                placeholder="选填"
              />
            </div>
          </div>

          <textarea
            className="m-input m-textarea"
            rows={2}
            value={projRemarks}
            onChange={(e) => setProjRemarks(e.target.value)}
            placeholder="项目备注（选填）"
          />

          <button
            type="button"
            className="m-btn m-btn-primary m-btn-block"
            disabled={savingProj}
            onClick={() => void handleSaveProject()}
          >
            {savingProj ? "保存中…" : editingProject ? "保存修改" : "创建项目"}
          </button>
        </div>
      </BottomSheet>

      {/* 离线草稿与同步抽屉 */}
      <DeliverySyncSheet
        open={syncOpen}
        onClose={() => setSyncOpen(false)}
        onEditDraft={handleResumeOfflineDraft}
        onSynced={() => {
          void load(true);
          onMutated?.();
        }}
      />
    </div>
  );
}

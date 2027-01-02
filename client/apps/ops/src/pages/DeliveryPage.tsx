import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Empty, Input, Popconfirm, Select, Space, Spin, Table, Tabs, Tag, Tooltip } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  AuditOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  FolderOpenOutlined,
  HddOutlined,
  MedicineBoxOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { isAbortError, session } from "@radar/core";
import {
  buildProjectPoints,
  checkPointAcceptanceEligibility,
  deleteDeliveryProject,
  deleteFieldSurvey,
  deletePointAcceptance,
  deleteProjectAcceptance,
  type DeliveryConclusion,
  type DeliveryProject,
  type DerivedProjectPoint,
  type FieldSurveySummary,
  type PointAcceptanceSummary,
  type ProjectAcceptanceRecord,
  type ProjectAcceptanceSummary,
  type SurveyConclusion,
} from "@radar/setup/api/delivery";
import { getRadars, type Radar } from "../api/device";
import { getSpaces, type BedRow, type Building, type Floor } from "../api/space";
import type { Room } from "../api/room";
import { ossFileUrl } from "@radar/setup/api/oss";
import {
  DeliveryDetailDrawer,
  ProjectAcceptanceDetailBody,
  type DetailTarget,
} from "../delivery/DeliveryDetailDrawer";
import { DeliveryReportView, type DeliveryReportDoc } from "../delivery/DeliveryReportView";
import { exportDeliveryWorkbook } from "../delivery/exportXlsx";
import {
  DELIVERY_MANAGE_PERM,
  deliveryConclusionTag,
  formatDateTime,
  formatPlace,
  formatProjectScope,
  formatSyncClock,
  mountTypeLabel,
  networkLabel,
  powerLabel,
  projectStageTag,
  sceneLabel,
  surveyConclusionTag,
} from "../delivery/labels";
import { ProjectFormModal } from "../delivery/ProjectFormModal";
import {
  commitDeliveryIndex,
  downloadOssImage,
  loadFieldSurveyCached,
  loadPointAcceptanceCached,
  loadProjectAcceptanceCached,
  useDeliveryIndex,
} from "../delivery/store";
import "../delivery/delivery.css";
import { useGuide, useGuideFocus } from "../guide/GuideContext";
import { PaneActive, useRefreshOn, type Topic } from "../workspace/dataChange";
import { MasterDetailLayout } from "../workspace/MasterDetailLayout";
import { ModuleName } from "../workspace/ModuleName";
import { PermButton } from "../workspace/Perm";
import { STORAGE_KEYS } from "../workspace/storage";

const ALL_KEY = "__all__";
const INFRA_TOPICS: Topic[] = ["device", "space"];

interface InfraSnapshot {
  buildings: Building[];
  floors: Floor[];
  rooms: Room[];
  beds: BedRow[];
  radars: Radar[];
}

const EMPTY_INFRA: InfraSnapshot = {
  buildings: [],
  floors: [],
  rooms: [],
  beds: [],
  radars: [],
};

interface PointRow {
  rowKey: string;
  place: string;
  buildingId?: string;
  roomId?: string;
  roomName?: string;
  sn?: string;
  deviceName?: string;
  radar?: Radar;
  online?: boolean;
  survey?: FieldSurveySummary;
  acceptance?: PointAcceptanceSummary;
  status: DeliveryConclusion | "pending";
}

type SubTab = "surveys" | "points" | "projectAcceptance";
type SurveyFilter = "all" | SurveyConclusion;
type PointFilter = "all" | DeliveryConclusion | "pending";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 实施验收独立模块：
 * - 左侧：全机构汇总入口 + 项目列表（支持新建/编辑项目、搜索、↑↓ 切换、验收进度条）；
 * - 右侧：项目概况与 KPI、现场勘察、点位验收（含平台雷达聚合）、项目总验收、Excel 导出；
 * - 抽屉与覆盖层：完整档案详情（照片灯箱/原图下载/双电子签名）与 A4 正式报告（打印/下载 PDF）；
 * - 自动同步：切回标签页或切回应用窗口时静默拉取手机端最新回传数据。
 */
export default function DeliveryPage() {
  const { message } = App.useApp();
  const guide = useGuide();
  const paneActive = useContext(PaneActive);
  const s = session.get();

  const { index, loaded, loading: indexLoading, syncing, syncedAt, error: indexError, refresh } = useDeliveryIndex();

  const [infra, setInfra] = useState<InfraSnapshot>(EMPTY_INFRA);
  const [infraLoading, setInfraLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string>(ALL_KEY);
  const [userPicked, setUserPicked] = useState(false);
  const [projQ, setProjQ] = useState("");
  const [subTab, setSubTab] = useState<SubTab>("points");

  // 子页签筛选
  const [surveyQ, setSurveyQ] = useState("");
  const [surveyConclusion, setSurveyConclusion] = useState<SurveyFilter>("all");
  const [pointQ, setPointQ] = useState("");
  const [pointFilter, setPointFilter] = useState<PointFilter>("all");
  const [buildingFilter, setBuildingFilter] = useState<string>();

  // 弹窗、抽屉、全屏报告覆盖层
  const [projectModal, setProjectModal] = useState<{ open: boolean; editing?: DeliveryProject }>({ open: false });
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [reportDoc, setReportDoc] = useState<DeliveryReportDoc | null>(null);
  const [openingReportKey, setOpeningReportKey] = useState<string>();

  // 单项目总验收内嵌详情
  const [inlineProjectAcc, setInlineProjectAcc] = useState<ProjectAcceptanceRecord | null>(null);
  const [loadingInlinePa, setLoadingInlinePa] = useState(false);
  const [downloadingImgId, setDownloadingImgId] = useState<string>();

  // 跨模块跳转待消费聚焦（例如从设备详情点“查看验收单”时索引尚未返回）
  const pendingFocus = useRef<{ filter?: string; id?: string } | null>(null);

  const loadInfra = useCallback(
    async (quiet = false) => {
      if (!quiet) setInfraLoading(true);
      try {
        const [spaces, radars] = await Promise.all([getSpaces(), getRadars()]);
        setInfra({ ...spaces, radars });
      } catch (e) {
        if (!isAbortError(e) && !quiet) {
          message.error(`读取楼宇与雷达数据失败：${errText(e)}`);
        }
      } finally {
        if (!quiet) setInfraLoading(false);
      }
    },
    [message],
  );

  useEffect(() => {
    void loadInfra(false);
  }, [loadInfra]);

  useRefreshOn(INFRA_TOPICS, () => void loadInfra(true));

  // 切回标签页时静默刷新手机端最新回传数据（3 秒节流）
  const firstActive = useRef(true);
  useEffect(() => {
    if (!paneActive) return;
    if (firstActive.current) {
      firstActive.current = false;
      return;
    }
    refresh({ quiet: true, minGapMs: 3000 }).catch(() => {});
  }, [paneActive, refresh]);

  // 切回桌面应用窗口时静默同步（5 秒节流）
  useEffect(() => {
    if (!paneActive) return;
    const syncOnReturn = () => {
      if (document.visibilityState === "hidden") return;
      refresh({ quiet: true, minGapMs: 5000 }).catch(() => {});
    };
    window.addEventListener("focus", syncOnReturn);
    document.addEventListener("visibilitychange", syncOnReturn);
    return () => {
      window.removeEventListener("focus", syncOnReturn);
      document.removeEventListener("visibilitychange", syncOnReturn);
    };
  }, [paneActive, refresh]);

  // 首次加载完成后默认选中最近活跃项目；无项目时保留在“全部机构档案”
  useEffect(() => {
    if (!loaded) return;
    if (selectedId !== ALL_KEY && !index.projects.some((p) => p.id === selectedId)) {
      const next = index.projects[0]?.id ?? ALL_KEY;
      setSelectedId(next);
      return;
    }
    if (!userPicked && selectedId === ALL_KEY && index.projects.length > 0 && !pendingFocus.current) {
      const preferred = index.projects.find((p) => p.stage !== "accepted") ?? index.projects[0];
      if (preferred) setSelectedId(preferred.id);
    }
  }, [loaded, index.projects, selectedId, userPicked]);

  const projById = useMemo(() => new Map(index.projects.map((p) => [p.id, p])), [index.projects]);
  const radarBySn = useMemo(() => {
    const map = new Map<string, Radar>();
    for (const r of infra.radars) {
      if (r.sn) map.set(r.sn.trim().toLowerCase(), r);
    }
    return map;
  }, [infra.radars]);

  // 为左侧每个项目计算点位验收进度
  const projectPointMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof buildProjectPoints>>();
    for (const p of index.projects) {
      map.set(p.id, buildProjectPoints(p, infra, infra.radars, index));
    }
    return map;
  }, [index, infra]);

  const applyFocus = useCallback(
    (f: { filter?: string; id?: string }) => {
      if (f.filter === "point" && f.id) {
        const acc =
          index.pointAcceptances.find((a) => a.id === f.id) ??
          index.pointAcceptances.find((a) => a.sn.toLowerCase() === f.id!.toLowerCase());
        if (acc) {
          const pid = acc.projectId && projById.has(acc.projectId) ? acc.projectId : ALL_KEY;
          setUserPicked(true);
          setSelectedId(pid);
          setSubTab("points");
          setPointFilter("all");
          setPointQ("");
          setDetailTarget({
            kind: "point",
            summary: acc,
            projectName: acc.projectId ? projById.get(acc.projectId)?.name : undefined,
          });
          return true;
        }
      }
      if (f.filter === "survey" && f.id) {
        const srv = index.surveys.find((x) => x.id === f.id);
        if (srv) {
          setUserPicked(true);
          setSelectedId(projById.has(srv.projectId) ? srv.projectId : ALL_KEY);
          setSubTab("surveys");
          setDetailTarget({
            kind: "survey",
            summary: srv,
            projectName: projById.get(srv.projectId)?.name,
          });
          return true;
        }
      }
      if (f.id && projById.has(f.id)) {
        setUserPicked(true);
        setSelectedId(f.id);
        return true;
      }
      return false;
    },
    [index.pointAcceptances, index.surveys, projById],
  );

  useGuideFocus("delivery", (f) => {
    if (!loaded) {
      pendingFocus.current = { filter: f.filter, id: f.id };
      refresh({ force: true, quiet: true }).catch(() => {});
      return;
    }
    if (!applyFocus(f)) {
      // 刚在手机端上传、本地索引尚未刷新时补刷一次再定位
      pendingFocus.current = { filter: f.filter, id: f.id };
      refresh({ force: true, quiet: true }).catch(() => {});
    }
  });

  useEffect(() => {
    if (!loaded || !pendingFocus.current) return;
    const f = pendingFocus.current;
    pendingFocus.current = null;
    applyFocus(f);
  }, [loaded, index, applyFocus]);

  const selectedProject = selectedId === ALL_KEY ? undefined : projById.get(selectedId);
  const selectedDerived = selectedProject ? projectPointMap.get(selectedProject.id) : undefined;
  const selectedProjectAcc = selectedProject
    ? index.projectAcceptances.find((a) => a.projectId === selectedProject.id)
    : undefined;

  // 切到“项目验收”页签或选中项目变化时按需加载该项目总验收完整详情
  useEffect(() => {
    if (!selectedProject || !selectedProjectAcc || subTab !== "projectAcceptance") {
      setInlineProjectAcc(null);
      return;
    }
    let alive = true;
    setLoadingInlinePa(true);
    void loadProjectAcceptanceCached(selectedProject.id, selectedProjectAcc.updatedAt)
      .then((rec) => {
        if (alive) setInlineProjectAcc(rec ?? null);
      })
      .catch((e) => {
        if (alive) message.error(`加载项目总验收详情失败：${errText(e)}`);
      })
      .finally(() => {
        if (alive) setLoadingInlinePa(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedProject, selectedProjectAcc, subTab, message]);

  // 左侧过滤后的项目列表
  const filteredProjects = useMemo(() => {
    const kw = projQ.trim().toLowerCase();
    if (!kw) return index.projects;
    return index.projects.filter((p) =>
      [p.name, p.code, p.contactName, p.address].some((v) => v?.toLowerCase().includes(kw)),
    );
  }, [index.projects, projQ]);

  const navKeys = useMemo(() => [ALL_KEY, ...filteredProjects.map((p) => p.id)], [filteredProjects]);

  // 当前视图下的勘察列表
  const scopedSurveys = useMemo(
    () => (selectedProject ? index.surveys.filter((x) => x.projectId === selectedProject.id) : index.surveys),
    [index.surveys, selectedProject],
  );

  const visibleSurveys = useMemo(() => {
    const kw = surveyQ.trim().toLowerCase();
    return scopedSurveys.filter((x) => {
      if (surveyConclusion !== "all" && x.conclusion !== surveyConclusion) return false;
      if (buildingFilter && x.buildingId !== buildingFilter) return false;
      if (!kw) return true;
      return [x.recordNo, x.buildingName, x.floorName, x.roomName, x.surveyorName].some((v) =>
        v?.toLowerCase().includes(kw),
      );
    });
  }, [scopedSurveys, surveyConclusion, buildingFilter, surveyQ]);

  // 当前视图下的点位列表（单项目模式含全部应验收点位 + 该项目历史孤立验收单；全机构模式显示全部点位验收单）
  const scopedPointRows = useMemo<PointRow[]>(() => {
    if (selectedProject && selectedDerived) {
      const rows: PointRow[] = [];
      const coveredAccIds = new Set<string>();
      for (const pt of selectedDerived.points) {
        if (pt.acceptance) coveredAccIds.add(pt.acceptance.id);
        rows.push({
          rowKey: pt.pointKey,
          place: formatPlace(pt),
          buildingId: pt.buildingId,
          roomId: pt.roomId,
          roomName: pt.roomName,
          sn: pt.sn,
          deviceName: pt.deviceName,
          radar: pt.radar,
          online: pt.sn ? pt.online : undefined,
          survey: pt.survey,
          acceptance: pt.acceptance,
          status: pt.acceptance ? pt.acceptance.result : "pending",
        });
      }
      // 保留曾归属该项目但设备已迁移/拆除的历史验收单
      for (const acc of index.pointAcceptances) {
        if (acc.projectId !== selectedProject.id || coveredAccIds.has(acc.id)) continue;
        const radar = acc.sn ? radarBySn.get(acc.sn.toLowerCase()) : undefined;
        rows.push({
          rowKey: `acc:${acc.id}`,
          place: formatPlace(acc),
          buildingId: acc.buildingId,
          roomId: acc.roomId ?? radar?.roomId,
          roomName: acc.roomName,
          sn: acc.sn,
          deviceName: acc.deviceName ?? radar?.deviceName,
          radar,
          online: radar ? !!radar.isOnline : undefined,
          acceptance: acc,
          status: acc.result,
        });
      }
      return rows;
    }

    return index.pointAcceptances.map((acc) => {
      const radar = acc.sn ? radarBySn.get(acc.sn.toLowerCase()) : undefined;
      return {
        rowKey: `acc:${acc.id}`,
        place: formatPlace(acc),
        buildingId: acc.buildingId,
        roomId: acc.roomId ?? radar?.roomId,
        roomName: acc.roomName,
        sn: acc.sn,
        deviceName: acc.deviceName ?? radar?.deviceName,
        radar,
        online: radar ? !!radar.isOnline : undefined,
        acceptance: acc,
        status: acc.result,
      };
    });
  }, [selectedProject, selectedDerived, index.pointAcceptances, radarBySn]);

  const visiblePoints = useMemo(() => {
    const kw = pointQ.trim().toLowerCase();
    return scopedPointRows.filter((r) => {
      if (pointFilter !== "all" && r.status !== pointFilter) return false;
      if (buildingFilter && r.buildingId !== buildingFilter) return false;
      if (!kw) return true;
      return [
        r.place,
        r.sn,
        r.deviceName,
        r.acceptance?.reportNo,
        r.acceptance?.installerName,
        r.acceptance?.customerName,
      ].some((v) => v?.toLowerCase().includes(kw));
    });
  }, [scopedPointRows, pointFilter, buildingFilter, pointQ]);

  // 顶部 KPI 统计
  const kpi = useMemo(() => {
    const readySurveys = scopedSurveys.filter((x) => x.conclusion === "ready").length;
    const condSurveys = scopedSurveys.filter((x) => x.conclusion === "conditional").length;
    if (selectedProject && selectedDerived) {
      const st = selectedDerived.stats;
      return {
        surveyMain: `${scopedSurveys.length} 份`,
        surveySub: scopedSurveys.length ? `可直接实施 ${readySurveys} · 需整改 ${condSurveys}` : "暂无勘察记录",
        pointMain: `${st.passedPoints} / ${st.totalPoints}`,
        pointRate: st.completionRate,
        pointSub: st.totalPoints ? `已验收 ${st.acceptedPoints} · 待完成 ${st.unacceptedPoints}` : "范围内暂无点位",
        onlineMain: `${st.onlinePoints} / ${st.totalPoints}`,
        onlineSub: "当前平台在线雷达点位",
        paMain: selectedProjectAcc ? deliveryConclusionTag(selectedProjectAcc.result).label : "待总验收",
        paSub: selectedProjectAcc
          ? `${selectedProjectAcc.reportNo} · ${formatDateTime(selectedProjectAcc.acceptedAt)}`
          : "点位核验完成后由现场回传",
      };
    }
    const passed = index.pointAcceptances.filter((a) => a.passed).length;
    const totalActiveRadars = infra.radars.filter((d) => !d.isDisabled).length;
    const onlineRadars = infra.radars.filter((d) => !d.isDisabled && d.isOnline).length;
    const rate = totalActiveRadars > 0 ? Math.min(100, Math.round((passed / totalActiveRadars) * 100)) : 0;
    return {
      surveyMain: `${index.surveys.length} 份`,
      surveySub: `${index.projects.length} 个项目 · 可直接实施 ${readySurveys}`,
      pointMain: `${passed} / ${index.pointAcceptances.length}`,
      pointRate: rate,
      pointSub: `全机构共 ${totalActiveRadars} 台有效雷达`,
      onlineMain: `${onlineRadars} / ${totalActiveRadars}`,
      onlineSub: "当前机构在线雷达总数",
      paMain: `${index.projectAcceptances.length} 份`,
      paSub: index.projects.length ? `共 ${index.projects.length} 个实施项目` : "尚未创建实施项目",
    };
  }, [scopedSurveys, selectedProject, selectedDerived, selectedProjectAcc, index, infra.radars]);

  // 动作处理
  async function handleManualRefresh() {
    try {
      await Promise.all([refresh({ force: true, quiet: true }), loadInfra(true)]);
      message.success("已同步最新实施验收资料");
    } catch (e) {
      message.error(`同步失败：${errText(e)}`);
    }
  }

  function handleExportExcel() {
    const projectPoints: DerivedProjectPoint[] | undefined = selectedProject ? selectedDerived?.points : undefined;
    const scopedPa = selectedProject
      ? index.projectAcceptances.filter((a) => a.projectId === selectedProject.id)
      : index.projectAcceptances;
    const scopedPts = selectedProject
      ? index.pointAcceptances.filter((a) => a.projectId === selectedProject.id)
      : index.pointAcceptances;
    const fileName = exportDeliveryWorkbook({
      orgName: s?.orgName || "机构",
      project: selectedProject,
      projects: index.projects,
      spaces: infra,
      surveys: scopedSurveys,
      projectPoints,
      pointAcceptances: scopedPts,
      projectAcceptances: scopedPa,
      stats: selectedDerived?.stats,
    });
    message.success(`已导出 ${fileName}`);
  }

  async function openReportForSummary(target: DetailTarget) {
    const key =
      target.kind === "survey"
        ? `s:${target.summary.id}`
        : target.kind === "point"
          ? `p:${target.summary.id}`
          : `pa:${target.summary.projectId}`;
    setOpeningReportKey(key);
    try {
      if (target.kind === "survey") {
        const rec = await loadFieldSurveyCached(target.summary.id, target.summary.updatedAt);
        if (!rec) return message.warning("未读取到该勘察记录的完整详情");
        setReportDoc({ kind: "survey", record: rec, projectName: target.projectName });
      } else if (target.kind === "point") {
        const rec = await loadPointAcceptanceCached(target.summary.id, target.summary.updatedAt);
        if (!rec) return message.warning("未读取到该点位验收单的完整详情");
        setReportDoc({ kind: "point", record: rec, projectName: target.projectName });
      } else {
        const rec = await loadProjectAcceptanceCached(target.summary.projectId, target.summary.updatedAt);
        if (!rec) return message.warning("未读取到该项目总验收报告的完整详情");
        setReportDoc({ kind: "project", record: rec });
      }
    } catch (e) {
      message.error(`加载报告失败：${errText(e)}`);
    } finally {
      setOpeningReportKey((cur) => (cur === key ? undefined : cur));
    }
  }

  async function handleDeleteTarget(target: DetailTarget) {
    try {
      if (target.kind === "survey") {
        const next = await deleteFieldSurvey(target.summary.id, { cleanOss: true });
        commitDeliveryIndex(next);
        message.success("已删除现场勘察记录");
      } else if (target.kind === "point") {
        const next = await deletePointAcceptance(target.summary.id, { cleanOss: true });
        commitDeliveryIndex(next);
        message.success("已删除点位验收单");
      } else {
        const next = await deleteProjectAcceptance(target.summary.projectId, { cleanOss: true });
        commitDeliveryIndex(next);
        setInlineProjectAcc(null);
        message.success("已删除项目总验收记录");
      }
    } catch (e) {
      message.error(`删除失败：${errText(e)}`);
      throw e;
    }
  }

  async function handleDeleteProject(project: DeliveryProject) {
    try {
      const next = await deleteDeliveryProject(project.id, { cleanOss: true });
      commitDeliveryIndex(next);
      setDetailTarget(null);
      setSelectedId(next.projects[0]?.id ?? ALL_KEY);
      message.success(`已删除项目「${project.name}」`);
    } catch (e) {
      message.error(`删除项目失败：${errText(e)}`);
    }
  }

  async function handleInlineImgDownload(fileId: string, baseName: string) {
    setDownloadingImgId(fileId);
    try {
      await downloadOssImage(fileId, baseName);
      message.success("已开始下载原图");
    } catch (e) {
      message.error(`下载失败：${errText(e)}`);
    } finally {
      setDownloadingImgId((cur) => (cur === fileId ? undefined : cur));
    }
  }

  // ---------- 表格列定义 ----------

  const surveyColumns: ColumnsType<FieldSurveySummary> = [
    {
      title: "档案编号",
      dataIndex: "recordNo",
      width: 162,
      render: (no: string, r) => (
        <div>
          <span className="mono">{no}</span>
          <div className="muted" style={{ fontSize: 11 }}>
            {formatDateTime(r.surveyedAt)}
          </div>
        </div>
      ),
    },
    {
      title: "位置与场景",
      render: (_, r) => (
        <div>
          <b>{formatPlace(r)}</b>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {sceneLabel(r.scenePreset)}
            {!selectedProject && projById.get(r.projectId) ? ` · ${projById.get(r.projectId)!.name}` : ""}
          </div>
        </div>
      ),
    },
    {
      title: "安装与条件",
      width: 210,
      render: (_, r) => (
        <div style={{ fontSize: 12 }}>
          <div>
            {mountTypeLabel(r.mountType)}
            {r.recommendedMountHeightM != null ? ` ${r.recommendedMountHeightM}m` : ""} · {networkLabel(r.networkType)}
          </div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {powerLabel(r.powerCondition)}
            {r.interferenceCount > 0 ? ` · ${r.interferenceCount} 项干扰风险` : ""}
          </div>
        </div>
      ),
    },
    {
      title: "结论",
      dataIndex: "conclusion",
      width: 118,
      render: (c: SurveyConclusion) => {
        const tag = surveyConclusionTag(c);
        return <Tag color={tag.color}>{tag.label}</Tag>;
      },
    },
    {
      title: "现场照",
      width: 86,
      render: (_, r) =>
        r.photoCount > 0 ? (
          <span
            className="dlv-thumb-cell"
            onClick={() =>
              setDetailTarget({ kind: "survey", summary: r, projectName: projById.get(r.projectId)?.name })
            }
          >
            {r.coverPhotoFileId && (
              <img className="dlv-thumb-img" src={ossFileUrl(r.coverPhotoFileId, 120)} alt="" loading="lazy" />
            )}
            <span className="dlv-thumb-count">{r.photoCount}</span>
          </span>
        ) : (
          <span className="muted">0</span>
        ),
    },
    { title: "勘察人", dataIndex: "surveyorName", width: 92, ellipsis: true },
    {
      title: "操作",
      width: 196,
      render: (_, r) => {
        const projectName = projById.get(r.projectId)?.name;
        const target: DetailTarget = { kind: "survey", summary: r, projectName };
        return (
          <Space size={2}>
            <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => setDetailTarget(target)}>
              详情
            </Button>
            <Button
              type="link"
              size="small"
              icon={<FilePdfOutlined />}
              loading={openingReportKey === `s:${r.id}`}
              onClick={() => void openReportForSummary(target)}
            >
              PDF
            </Button>
            {r.roomId && (
              <Tooltip title="前往房间诊断">
                <Button
                  type="text"
                  size="small"
                  icon={<MedicineBoxOutlined />}
                  onClick={() => guide?.go({ nav: "rooms", id: r.roomId })}
                />
              </Tooltip>
            )}
            <Popconfirm
              title="删除该现场勘察记录？"
              description="将同步清理关联的照片与签字附件。"
              okText="删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() => void handleDeleteTarget(target)}
            >
              <PermButton perm={DELIVERY_MANAGE_PERM} type="text" size="small" danger icon={<DeleteOutlined />} title="删除记录" />
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  const pointColumns: ColumnsType<PointRow> = [
    {
      title: "点位 / 房间",
      render: (_, r) => (
        <div>
          <b>{r.place}</b>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {r.deviceName || (r.sn ? "雷达点位" : "已勘察 · 待装机")}
            {!selectedProject && r.acceptance?.projectId && projById.get(r.acceptance.projectId)
              ? ` · ${projById.get(r.acceptance.projectId)!.name}`
              : ""}
          </div>
        </div>
      ),
    },
    {
      title: "雷达 SN",
      width: 162,
      render: (_, r) =>
        r.sn ? (
          <div>
            <Space size={6}>
              {r.online !== undefined && <span className={`dot ${r.online ? "online" : "offline"}`} />}
              <span className="mono">{r.sn}</span>
            </Space>
            {r.acceptance && (
              <div className="muted" style={{ fontSize: 11 }}>
                {r.acceptance.reportNo}
              </div>
            )}
          </div>
        ) : (
          <span className="muted">尚未绑定雷达</span>
        ),
    },
    {
      title: "验收状态",
      width: 114,
      render: (_, r) => {
        if (!r.acceptance) return <Tag>待验收</Tag>;
        const tag = deliveryConclusionTag(r.acceptance.result);
        return <Tag color={tag.color}>{tag.label}</Tag>;
      },
    },
    {
      title: "倾角",
      width: 78,
      render: (_, r) =>
        r.acceptance?.anglePass === true ? (
          <Tag color="success">达标</Tag>
        ) : r.acceptance?.anglePass === false ? (
          <Tag color="error">超差</Tag>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      title: "照片",
      width: 82,
      render: (_, r) =>
        r.acceptance && r.acceptance.photoCount > 0 ? (
          <span
            className="dlv-thumb-cell"
            onClick={() =>
              setDetailTarget({
                kind: "point",
                summary: r.acceptance!,
                projectName: r.acceptance!.projectId ? projById.get(r.acceptance!.projectId)?.name : undefined,
              })
            }
          >
            {r.acceptance.coverPhotoFileId && (
              <img className="dlv-thumb-img" src={ossFileUrl(r.acceptance.coverPhotoFileId, 120)} alt="" loading="lazy" />
            )}
            <span className="dlv-thumb-count">{r.acceptance.photoCount}</span>
          </span>
        ) : (
          <span className="muted">0</span>
        ),
    },
    {
      title: "实施 / 签收",
      width: 146,
      render: (_, r) =>
        r.acceptance ? (
          <div style={{ fontSize: 12 }}>
            <div>
              {r.acceptance.installerName}
              {r.acceptance.customerName ? ` / ${r.acceptance.customerName}` : ""}
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              {formatDateTime(r.acceptance.acceptedAt)}
            </div>
          </div>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      title: "操作",
      width: 214,
      render: (_, r) => {
        const acc = r.acceptance;
        const projectName = acc?.projectId ? projById.get(acc.projectId)?.name : selectedProject?.name;
        const target: DetailTarget | undefined = acc ? { kind: "point", summary: acc, projectName } : undefined;
        return (
          <Space size={2}>
            {target ? (
              <>
                <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => setDetailTarget(target)}>
                  验收单
                </Button>
                <Button
                  type="link"
                  size="small"
                  icon={<FilePdfOutlined />}
                  loading={openingReportKey === `p:${acc!.id}`}
                  onClick={() => void openReportForSummary(target)}
                >
                  PDF
                </Button>
              </>
            ) : r.survey ? (
              <Button
                type="link"
                size="small"
                onClick={() =>
                  setDetailTarget({
                    kind: "survey",
                    summary: r.survey!,
                    projectName: projById.get(r.survey!.projectId)?.name,
                  })
                }
              >
                看勘察
              </Button>
            ) : (
              <span className="muted small" style={{ padding: "0 6px" }}>
                {checkPointAcceptanceEligibility({
                  sn: r.sn,
                  roomId: r.roomId,
                  isDisabled: r.radar?.isDisabled,
                  online: r.online,
                }).shortLabel ?? "待现场验收"}
              </span>
            )}
            {r.radar && (
              <Tooltip title="前往设备管理查看该雷达">
                <Button
                  type="text"
                  size="small"
                  icon={<HddOutlined />}
                  onClick={() => guide?.go({ nav: "devices", id: r.radar!.id })}
                />
              </Tooltip>
            )}
            {r.roomId && (
              <Tooltip title="前往房间诊断">
                <Button
                  type="text"
                  size="small"
                  icon={<MedicineBoxOutlined />}
                  onClick={() => guide?.go({ nav: "rooms", id: r.roomId })}
                />
              </Tooltip>
            )}
            {target && (
              <Popconfirm
                title="删除该点位验收单？"
                description="将同步清理关联的照片与签字附件。"
                okText="删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={() => void handleDeleteTarget(target)}
              >
                <PermButton perm={DELIVERY_MANAGE_PERM} type="text" size="small" danger icon={<DeleteOutlined />} title="删除验收单" />
              </Popconfirm>
            )}
          </Space>
        );
      },
    },
  ];

  const allPaColumns: ColumnsType<ProjectAcceptanceSummary> = [
    {
      title: "总验收编号",
      dataIndex: "reportNo",
      width: 170,
      render: (no: string, r) => (
        <div>
          <span className="mono">{no}</span>
          <div className="muted" style={{ fontSize: 11 }}>
            {formatDateTime(r.acceptedAt)}
          </div>
        </div>
      ),
    },
    {
      title: "所属项目",
      render: (_, r) => <b>{projById.get(r.projectId)?.name ?? r.projectId}</b>,
    },
    {
      title: "点位通过",
      width: 130,
      render: (_, r) => {
        const rate = r.totalPoints > 0 ? Math.round((r.passedPoints / r.totalPoints) * 100) : 0;
        return `${r.passedPoints} / ${r.totalPoints}（${rate}%）`;
      },
    },
    {
      title: "结论",
      dataIndex: "result",
      width: 110,
      render: (c: DeliveryConclusion) => {
        const tag = deliveryConclusionTag(c);
        return <Tag color={tag.color}>{tag.label}</Tag>;
      },
    },
    {
      title: "签字方",
      width: 160,
      render: (_, r) => `${r.installerName} / ${r.customerName}`,
    },
    {
      title: "操作",
      width: 170,
      render: (_, r) => {
        const target: DetailTarget = {
          kind: "project",
          summary: r,
          projectName: projById.get(r.projectId)?.name,
        };
        return (
          <Space size={2}>
            <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => setDetailTarget(target)}>
              详情
            </Button>
            <Button
              type="link"
              size="small"
              icon={<FilePdfOutlined />}
              loading={openingReportKey === `pa:${r.projectId}`}
              onClick={() => void openReportForSummary(target)}
            >
              PDF
            </Button>
            <Popconfirm
              title="删除该项目总验收记录？"
              description="将同步清理关联附件，项目阶段回退为点位验收中。"
              okText="删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() => void handleDeleteTarget(target)}
            >
              <PermButton perm={DELIVERY_MANAGE_PERM} type="text" size="small" danger icon={<DeleteOutlined />} title="删除总验收" />
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  const buildingOptions = useMemo(
    () => infra.buildings.map((b) => ({ value: b.id, label: b.buildingName })),
    [infra.buildings],
  );

  // ---------- 主区渲染 ----------

  const detailPane = (
    <div className="dlv-main">
      <div className="dlv-head">
        <div className="dlv-head-left">
          <div className="dlv-head-title">
            <h1>{selectedProject ? selectedProject.name : "全机构实施验收档案"}</h1>
            {selectedProject ? (
              <>
                <Tag className="mono" style={{ margin: 0 }}>
                  {selectedProject.code}
                </Tag>
                <Tag color={projectStageTag(selectedProject.stage).color} style={{ margin: 0 }}>
                  {projectStageTag(selectedProject.stage).label}
                </Tag>
              </>
            ) : (
              <Tag color="cyan" style={{ margin: 0 }}>
                {s?.orgName}
              </Tag>
            )}
          </div>
          <div className="dlv-head-meta">
            {selectedProject ? (
              <>
                <span>范围：{formatProjectScope(selectedProject, infra)}</span>
                {selectedProject.contactName && (
                  <span>
                    联系人：{selectedProject.contactName}
                    {selectedProject.contactPhone ? `（${selectedProject.contactPhone}）` : ""}
                  </span>
                )}
                {selectedProject.address && <span>地址：{selectedProject.address}</span>}
                <span>更新：{formatDateTime(selectedProject.updatedAt)}</span>
              </>
            ) : (
              <span>汇总展示手机端回传的全部现场勘察、点位验收（含未归属项目的独立验收）与项目总验收记录</span>
            )}
          </div>
        </div>

        <div className="dlv-head-actions">
          <Tooltip title="切回标签或窗口时也会自动静默同步手机端新回传记录">
            <span className="dlv-sync-time">上次同步 {formatSyncClock(syncedAt)}</span>
          </Tooltip>
          <Button size="small" icon={<ReloadOutlined spin={syncing} />} loading={syncing} onClick={handleManualRefresh}>
            刷新
          </Button>
          <Button size="small" icon={<FileExcelOutlined />} onClick={handleExportExcel}>
            导出 Excel
          </Button>
          {selectedProject && (
            <>
              <PermButton
                perm={DELIVERY_MANAGE_PERM}
                size="small"
                icon={<EditOutlined />}
                onClick={() => setProjectModal({ open: true, editing: selectedProject })}
              >
                编辑项目
              </PermButton>
              <Popconfirm
                title={`删除项目「${selectedProject.name}」？`}
                description="将同时删除该项目下的现场勘察记录与项目总验收档案，已归档的单设备点位验收单将保留在全机构档案中。"
                okText="确认删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={() => void handleDeleteProject(selectedProject)}
              >
                <PermButton perm={DELIVERY_MANAGE_PERM} size="small" danger icon={<DeleteOutlined />}>
                  删除
                </PermButton>
              </Popconfirm>
            </>
          )}
        </div>
      </div>

      {indexError && (
        <div className="ops-card" style={{ borderColor: "var(--rc-alert-fg)", color: "var(--rc-alert-fg)" }}>
          同步实施档案失败：{indexError}
          <Button type="link" size="small" onClick={handleManualRefresh}>
            重试
          </Button>
        </div>
      )}

      <div className="kpis">
        <div>
          <small>现场勘察档案</small>
          <b>{kpi.surveyMain}</b>
          <span className="dlv-kpi-sub">{kpi.surveySub}</span>
        </div>
        <div>
          <small>点位验收通过</small>
          <b>{kpi.pointMain}</b>
          <div className="dlv-kpi-bar">
            <i style={{ width: `${kpi.pointRate}%` }} />
          </div>
          <span className="dlv-kpi-sub">{kpi.pointSub}</span>
        </div>
        <div>
          <small>在线雷达点位</small>
          <b>{kpi.onlineMain}</b>
          <span className="dlv-kpi-sub">{kpi.onlineSub}</span>
        </div>
        <div>
          <small>项目总验收</small>
          <b>{kpi.paMain}</b>
          <span className="dlv-kpi-sub">{kpi.paSub}</span>
        </div>
      </div>

      <div className="ops-card">
        <Tabs
          className="dlv-tabs"
          activeKey={subTab}
          onChange={(k) => setSubTab(k as SubTab)}
          items={[
            {
              key: "points",
              label: `点位验收（${scopedPointRows.length}）`,
              children: (
                <>
                  <div className="dlv-toolbar">
                    <Input
                      allowClear
                      size="small"
                      style={{ width: 230 }}
                      prefix={<SearchOutlined />}
                      placeholder="搜房间 / SN / 验收单号 / 实施人"
                      value={pointQ}
                      onChange={(e) => setPointQ(e.target.value)}
                    />
                    <Select
                      size="small"
                      style={{ width: 130 }}
                      value={pointFilter}
                      onChange={setPointFilter}
                      options={[
                        { value: "all", label: "全部状态" },
                        ...(selectedProject ? [{ value: "pending", label: "待验收" }] : []),
                        { value: "pass", label: "验收通过" },
                        { value: "conditional_pass", label: "有条件通过" },
                        { value: "fail", label: "未通过" },
                      ]}
                    />
                    {buildingOptions.length > 0 && (
                      <Select
                        size="small"
                        allowClear
                        placeholder="按楼栋筛选"
                        style={{ width: 150 }}
                        value={buildingFilter}
                        onChange={setBuildingFilter}
                        options={buildingOptions}
                      />
                    )}
                    <span className="muted small" style={{ marginLeft: "auto" }}>
                      共 {visiblePoints.length} 条点位记录
                    </span>
                  </div>
                  <Table
                    size="small"
                    rowKey="rowKey"
                    loading={indexLoading || infraLoading}
                    columns={pointColumns}
                    dataSource={visiblePoints}
                    locale={{
                      emptyText: (
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description="暂无点位验收记录，手机端完成验收回传后将自动同步显示"
                        />
                      ),
                    }}
                    pagination={visiblePoints.length > 15 ? { pageSize: 15, showSizeChanger: false } : false}
                  />
                </>
              ),
            },
            {
              key: "surveys",
              label: `现场勘察（${scopedSurveys.length}）`,
              children: (
                <>
                  <div className="dlv-toolbar">
                    <Input
                      allowClear
                      size="small"
                      style={{ width: 230 }}
                      prefix={<SearchOutlined />}
                      placeholder="搜档案号 / 房间 / 勘察人"
                      value={surveyQ}
                      onChange={(e) => setSurveyQ(e.target.value)}
                    />
                    <Select
                      size="small"
                      style={{ width: 140 }}
                      value={surveyConclusion}
                      onChange={setSurveyConclusion}
                      options={[
                        { value: "all", label: "全部结论" },
                        { value: "ready", label: "可直接实施" },
                        { value: "conditional", label: "需整改后实施" },
                        { value: "blocked", label: "暂不具备条件" },
                      ]}
                    />
                    {buildingOptions.length > 0 && (
                      <Select
                        size="small"
                        allowClear
                        placeholder="按楼栋筛选"
                        style={{ width: 150 }}
                        value={buildingFilter}
                        onChange={setBuildingFilter}
                        options={buildingOptions}
                      />
                    )}
                    <span className="muted small" style={{ marginLeft: "auto" }}>
                      共 {visibleSurveys.length} 份勘察记录
                    </span>
                  </div>
                  <Table
                    size="small"
                    rowKey="id"
                    loading={indexLoading}
                    columns={surveyColumns}
                    dataSource={visibleSurveys}
                    locale={{
                      emptyText: (
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description="暂无现场勘察记录，手机端勘察上传后将自动同步显示"
                        />
                      ),
                    }}
                    pagination={visibleSurveys.length > 15 ? { pageSize: 15, showSizeChanger: false } : false}
                  />
                </>
              ),
            },
            {
              key: "projectAcceptance",
              label: selectedProject
                ? `项目验收${selectedProjectAcc ? " · 已归档" : ""}`
                : `项目验收（${index.projectAcceptances.length}）`,
              children: selectedProject ? (
                selectedProjectAcc ? (
                  loadingInlinePa ? (
                    <Spin style={{ display: "block", margin: "60px auto" }} />
                  ) : inlineProjectAcc ? (
                    <div className="dlv-pa-wrap">
                      <div className="dlv-pa-banner">
                        <div className="dlv-pa-banner-main">
                          <div className="dlv-pa-banner-title">
                            <AuditOutlined style={{ color: "#0F766E" }} />
                            <b>{inlineProjectAcc.projectName} · 总验收档案</b>
                            <Tag color={deliveryConclusionTag(inlineProjectAcc.result).color} style={{ margin: 0 }}>
                              {deliveryConclusionTag(inlineProjectAcc.result).label}
                            </Tag>
                          </div>
                          <span className="muted small">
                            报告编号 {inlineProjectAcc.reportNo} · 验收时间 {formatDateTime(inlineProjectAcc.acceptedAt)}
                          </span>
                        </div>
                        <Space>
                          <Button
                            type="primary"
                            size="small"
                            icon={<DownloadOutlined />}
                            onClick={() => setReportDoc({ kind: "project", record: inlineProjectAcc })}
                          >
                            A4 报告 / 打印 / PDF
                          </Button>
                          <Popconfirm
                            title="删除该项目总验收档案？"
                            description="将同步清理关联附件，项目阶段回退为点位验收中。"
                            okText="确认删除"
                            okButtonProps={{ danger: true }}
                            cancelText="取消"
                            onConfirm={() =>
                              void handleDeleteTarget({
                                kind: "project",
                                summary: selectedProjectAcc,
                                projectName: selectedProject.name,
                              })
                            }
                          >
                            <PermButton perm={DELIVERY_MANAGE_PERM} size="small" danger icon={<DeleteOutlined />}>
                              删除总验收
                            </PermButton>
                          </Popconfirm>
                        </Space>
                      </div>
                      <ProjectAcceptanceDetailBody
                        rec={inlineProjectAcc}
                        downloadingId={downloadingImgId}
                        onDownload={(fid, name) => void handleInlineImgDownload(fid, name)}
                      />
                    </div>
                  ) : (
                    <Empty description="未读取到项目总验收详情" />
                  )
                ) : (
                  <Empty
                    style={{ padding: "48px 0" }}
                    description={
                      <div>
                        <div>该项目尚未完成总验收归档</div>
                        <div className="muted small" style={{ marginTop: 4 }}>
                          当前点位通过进度：{selectedDerived?.stats.passedPoints ?? 0} /{" "}
                          {selectedDerived?.stats.totalPoints ?? 0}（{selectedDerived?.stats.completionRate ?? 0}%），
                          现场人员在移动端完成点位核验后可提交项目总验收签字归档。
                        </div>
                      </div>
                    }
                  >
                    <Button size="small" onClick={() => setSubTab("points")}>
                      查看点位验收进度
                    </Button>
                  </Empty>
                )
              ) : (
                <Table
                  size="small"
                  rowKey="id"
                  loading={indexLoading}
                  columns={allPaColumns}
                  dataSource={index.projectAcceptances}
                  locale={{
                    emptyText: (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无项目总验收档案" />
                    ),
                  }}
                  pagination={index.projectAcceptances.length > 15 ? { pageSize: 15, showSizeChanger: false } : false}
                />
              ),
            },
          ]}
        />
      </div>
    </div>
  );

  return (
    <MasterDetailLayout
      className="dlv-workbench"
      storageKey={STORAGE_KEYS.deliveryListWidth}
      defaultWidth={310}
      minWidth={250}
      maxWidth={460}
      overlay={reportDoc ? <DeliveryReportView doc={reportDoc} onBack={() => setReportDoc(null)} /> : undefined}
      hidePanes={!!reportDoc}
      title={<ModuleName k="delivery" />}
      subtitle={`${index.projects.length} 项目`}
      actions={
        <>
          <PermButton
            perm={DELIVERY_MANAGE_PERM}
            type="primary"
            size="small"
            icon={<PlusOutlined />}
            title="新建实施项目"
            onClick={() => setProjectModal({ open: true })}
          />
          <Button
            type="text"
            size="small"
            icon={<ReloadOutlined spin={syncing} />}
            title={`同步最新资料（上次 ${formatSyncClock(syncedAt)}）`}
            onClick={handleManualRefresh}
          />
        </>
      }
      controls={
        <Input
          allowClear
          size="small"
          prefix={<SearchOutlined />}
          placeholder="搜索项目名 / 编号 / 联系人"
          value={projQ}
          onChange={(e) => setProjQ(e.target.value)}
        />
      }
      beforeList={
        <div
          className={`dlv-all-row${selectedId === ALL_KEY ? " on" : ""}`}
          data-id={ALL_KEY}
          role="option"
          aria-selected={selectedId === ALL_KEY}
          onClick={() => {
            setUserPicked(true);
            setSelectedId(ALL_KEY);
          }}
        >
          <span className="dlv-all-ico">
            <FolderOpenOutlined />
          </span>
          <div className="dev-row-main">
            <b>全部机构档案</b>
            <small>
              {index.surveys.length} 勘察 · {index.pointAcceptances.length} 点位 · {index.projectAcceptances.length} 总验收
            </small>
          </div>
        </div>
      }
      listAriaLabel="实施项目列表"
      loading={indexLoading && !loaded}
      empty={loaded && filteredProjects.length === 0}
      emptyDescription={
        projQ.trim() ? (
          "没有匹配的项目"
        ) : (
          <div>
            <div>尚未创建实施项目</div>
            <div className="muted small" style={{ marginTop: 4 }}>
              可点击右上角 + 预先建项，或在「全部机构档案」直接查看手机端回传记录
            </div>
          </div>
        )
      }
      navKeys={navKeys}
      selectedKey={selectedId}
      onSelectKey={(k) => {
        setUserPicked(true);
        setSelectedId(k);
      }}
      footer={`上次同步 ${formatSyncClock(syncedAt)} · 切回窗口自动更新`}
      detail={detailPane}
      extra={
        <>
          <ProjectFormModal
            open={projectModal.open}
            project={projectModal.editing}
            spaces={infra}
            onClose={() => setProjectModal({ open: false })}
            onSaved={(saved, nextIdx) => {
              commitDeliveryIndex(nextIdx);
              setProjectModal({ open: false });
              setUserPicked(true);
              setSelectedId(saved.id);
            }}
          />
          <DeliveryDetailDrawer
            target={detailTarget}
            radarBySn={radarBySn}
            onClose={() => setDetailTarget(null)}
            onOpenReport={(doc) => {
              setDetailTarget(null);
              setReportDoc(doc);
            }}
            onOpenSurveyById={(surveyId) => {
              const hit = index.surveys.find((x) => x.id === surveyId);
              if (!hit) {
                message.info("未找到对应的现场勘察摘要");
                return;
              }
              setDetailTarget({
                kind: "survey",
                summary: hit,
                projectName: projById.get(hit.projectId)?.name,
              });
            }}
            onJumpDevice={(radarId) => {
              setDetailTarget(null);
              guide?.go({ nav: "devices", id: radarId });
            }}
            onJumpRoom={(roomId) => {
              setDetailTarget(null);
              guide?.go({ nav: "rooms", id: roomId });
            }}
            onDelete={handleDeleteTarget}
          />
        </>
      }
    >
      {filteredProjects.map((p) => {
        const derived = projectPointMap.get(p.id);
        const st = derived?.stats;
        const rate = st?.completionRate ?? 0;
        const srvCount = index.surveys.filter((x) => x.projectId === p.id).length;
        const stageTag = projectStageTag(p.stage);
        return (
          <div
            key={p.id}
            data-id={p.id}
            role="option"
            aria-selected={selectedId === p.id}
            className={`dev-row${selectedId === p.id ? " on" : ""}`}
            onClick={() => {
              setUserPicked(true);
              setSelectedId(p.id);
            }}
          >
            <span className={`dot stage-${p.stage}`} title={stageTag.label} />
            <div className="dev-row-main">
              <b>{p.name}</b>
              <small>
                <span className="mono">{p.code}</span> · {srvCount} 勘察 · {stageTag.label}
              </small>
            </div>
            <div className="dlv-proj-right">
              <span className={`dlv-proj-rate${rate >= 100 && (st?.totalPoints ?? 0) > 0 ? " done" : ""}`}>
                {st ? `${st.passedPoints}/${st.totalPoints}` : "—"}
              </span>
              <span className="dlv-proj-bar">
                <i style={{ width: `${rate}%` }} />
              </span>
            </div>
          </div>
        );
      })}
    </MasterDetailLayout>
  );
}

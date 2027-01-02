import { useEffect, useState } from "react";
import { App, Button, Descriptions, Drawer, Empty, Image, Popconfirm, Space, Spin, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FilePdfOutlined,
  HddOutlined,
  LinkOutlined,
  MedicineBoxOutlined,
} from "@ant-design/icons";
import type {
  DeliveryCheckItem,
  FieldSurveyRecord,
  FieldSurveySummary,
  PointAcceptanceRecord,
  PointAcceptanceSummary,
  ProjectAcceptanceRecord,
  ProjectAcceptanceSummary,
  ProjectPointSnapshotItem,
  TaggedPhoto,
} from "@radar/setup/api/delivery";
import type { Radar } from "@radar/setup/api/device";
import { ossFileUrl } from "@radar/setup/api/oss";
import { PermButton } from "../workspace/Perm";
import type { DeliveryReportDoc } from "./DeliveryReportView";
import {
  DELIVERY_MANAGE_PERM,
  deliveryConclusionTag,
  formatDateTime,
  formatMountLayout,
  formatPlace,
  formatRoomDimensions,
  mountSurfaceLabel,
  mountTypeLabel,
  networkLabel,
  photoCategoryLabel,
  powerLabel,
  riskLabel,
  sceneLabel,
  signalLabel,
  surveyConclusionTag,
} from "./labels";
import {
  downloadOssImage,
  loadFieldSurveyCached,
  loadPointAcceptanceCached,
  loadProjectAcceptanceCached,
} from "./store";

export type DetailTarget =
  | { kind: "survey"; summary: FieldSurveySummary; projectName?: string }
  | { kind: "point"; summary: PointAcceptanceSummary; projectName?: string }
  | { kind: "project"; summary: ProjectAcceptanceSummary; projectName?: string };

const CHECK_COLS: ColumnsType<DeliveryCheckItem> = [
  {
    title: "检查项",
    dataIndex: "label",
    render: (text: string, r) => (
      <span>
        {text}
        {r.required && <Tag style={{ marginLeft: 6, fontSize: 10.5 }}>必检</Tag>}
      </span>
    ),
  },
  {
    title: "结果",
    dataIndex: "passed",
    width: 86,
    render: (ok: boolean) =>
      ok ? (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          通过
        </Tag>
      ) : (
        <Tag color="error" icon={<CloseCircleOutlined />}>
          未通过
        </Tag>
      ),
  },
  { title: "核验值", dataIndex: "value", width: 120, render: (v: string) => v || "—" },
  { title: "备注", dataIndex: "note", width: 160, render: (v: string) => v || "—" },
];

const SNAPSHOT_COLS: ColumnsType<ProjectPointSnapshotItem> = [
  { title: "位置", render: (_, r) => formatPlace(r) },
  { title: "雷达 SN", dataIndex: "sn", width: 150, render: (v?: string) => (v ? <span className="mono">{v}</span> : "—") },
  {
    title: "状态",
    width: 100,
    render: (_, r) =>
      r.result ? (
        <Tag color={deliveryConclusionTag(r.result).color}>{deliveryConclusionTag(r.result).label}</Tag>
      ) : r.accepted ? (
        <Tag color="success">已验收</Tag>
      ) : (
        <Tag>待验收</Tag>
      ),
  },
  { title: "验收单号", dataIndex: "reportNo", width: 160, render: (v?: string) => (v ? <span className="mono">{v}</span> : "—") },
  { title: "验收时间", dataIndex: "acceptedAt", width: 145, render: (v?: string) => formatDateTime(v) },
];

export function DeliveryDetailDrawer({
  target,
  radarBySn,
  onClose,
  onOpenReport,
  onOpenSurveyById,
  onJumpDevice,
  onJumpRoom,
  onDelete,
}: {
  target: DetailTarget | null;
  radarBySn: Map<string, Radar>;
  onClose: () => void;
  onOpenReport: (doc: DeliveryReportDoc) => void;
  onOpenSurveyById?: (surveyId: string) => void;
  onJumpDevice?: (radarId: string) => void;
  onJumpRoom?: (roomId: string) => void;
  onDelete?: (target: DetailTarget) => Promise<void>;
}) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string>();
  const [survey, setSurvey] = useState<FieldSurveyRecord | null>(null);
  const [point, setPoint] = useState<PointAcceptanceRecord | null>(null);
  const [projectAcc, setProjectAcc] = useState<ProjectAcceptanceRecord | null>(null);

  useEffect(() => {
    setSurvey(null);
    setPoint(null);
    setProjectAcc(null);
    if (!target) return;

    let alive = true;
    setLoading(true);
    const run = async () => {
      try {
        if (target.kind === "survey") {
          const rec = await loadFieldSurveyCached(target.summary.id, target.summary.updatedAt);
          if (alive) setSurvey(rec ?? null);
        } else if (target.kind === "point") {
          const rec = await loadPointAcceptanceCached(target.summary.id, target.summary.updatedAt);
          if (alive) setPoint(rec ?? null);
        } else {
          const rec = await loadProjectAcceptanceCached(target.summary.projectId, target.summary.updatedAt);
          if (alive) setProjectAcc(rec ?? null);
        }
      } catch (e) {
        if (alive) message.error(`加载档案详情失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        if (alive) setLoading(false);
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [target, message]);

  async function handleDownloadPhoto(fileId: string, baseName: string) {
    setDownloadingId(fileId);
    try {
      await downloadOssImage(fileId, baseName);
      message.success("已开始下载原图");
    } catch (e) {
      message.error(`下载失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDownloadingId((cur) => (cur === fileId ? undefined : cur));
    }
  }

  async function handleDelete() {
    if (!target || !onDelete) return;
    setDeleting(true);
    try {
      await onDelete(target);
      onClose();
    } finally {
      setDeleting(false);
    }
  }

  const title = !target
    ? ""
    : target.kind === "survey"
      ? `现场勘察记录 · ${target.summary.recordNo}`
      : target.kind === "point"
        ? `点位验收单 · ${target.summary.reportNo}`
        : `项目总验收报告 · ${target.summary.reportNo}`;

  const matchedRadar =
    target?.kind === "point"
      ? radarBySn.get((point?.sn ?? target.summary.sn).toLowerCase())
      : undefined;
  const linkedRoomId =
    target?.kind === "survey"
      ? survey?.roomId ?? target.summary.roomId
      : target?.kind === "point"
        ? point?.roomId ?? target.summary.roomId ?? matchedRadar?.roomId
        : undefined;

  const canReport =
    (target?.kind === "survey" && !!survey) ||
    (target?.kind === "point" && !!point) ||
    (target?.kind === "project" && !!projectAcc);

  function openReport() {
    if (!target) return;
    if (target.kind === "survey" && survey) onOpenReport({ kind: "survey", record: survey, projectName: target.projectName });
    else if (target.kind === "point" && point) onOpenReport({ kind: "point", record: point, projectName: target.projectName });
    else if (target.kind === "project" && projectAcc) onOpenReport({ kind: "project", record: projectAcc });
  }

  return (
    <Drawer
      open={!!target}
      onClose={onClose}
      title={title}
      width={780}
      destroyOnHidden
      extra={
        target && (
          <Space size={6}>
            <Button size="small" type="primary" ghost icon={<FilePdfOutlined />} disabled={!canReport} onClick={openReport}>
              A4 报告 / PDF
            </Button>
            {matchedRadar && onJumpDevice && (
              <Button size="small" icon={<HddOutlined />} onClick={() => onJumpDevice(matchedRadar.id)}>
                设备详情
              </Button>
            )}
            {linkedRoomId && onJumpRoom && (
              <Button size="small" icon={<MedicineBoxOutlined />} onClick={() => onJumpRoom(linkedRoomId)}>
                房间诊断
              </Button>
            )}
            {onDelete && (
              <Popconfirm
                title="确认删除该档案？"
                description="将同时清理关联的现场照片与签字附件，删除后无法恢复。"
                okText="确认删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={handleDelete}
              >
                <PermButton perm={DELIVERY_MANAGE_PERM} size="small" danger icon={<DeleteOutlined />} loading={deleting}>
                  删除
                </PermButton>
              </Popconfirm>
            )}
          </Space>
        )
      }
    >
      {loading ? (
        <Spin style={{ display: "block", margin: "80px auto" }} />
      ) : target?.kind === "survey" ? (
        survey ? (
          <SurveyDetailBody
            rec={survey}
            projectName={target.projectName}
            downloadingId={downloadingId}
            onDownload={handleDownloadPhoto}
          />
        ) : (
          <Empty description="未读取到完整勘察档案详情（可能已被清理）" />
        )
      ) : target?.kind === "point" ? (
        point ? (
          <PointDetailBody
            rec={point}
            projectName={target.projectName}
            downloadingId={downloadingId}
            onDownload={handleDownloadPhoto}
            onOpenSurveyById={onOpenSurveyById}
          />
        ) : (
          <Empty description="未读取到完整点位验收单详情（可能已被清理）" />
        )
      ) : target?.kind === "project" ? (
        projectAcc ? (
          <ProjectAcceptanceDetailBody
            rec={projectAcc}
            downloadingId={downloadingId}
            onDownload={handleDownloadPhoto}
          />
        ) : (
          <Empty description="未读取到完整项目总验收详情（可能已被清理）" />
        )
      ) : null}
    </Drawer>
  );
}

function SurveyDetailBody({
  rec,
  projectName,
  downloadingId,
  onDownload,
}: {
  rec: FieldSurveyRecord;
  projectName?: string;
  downloadingId?: string;
  onDownload: (fileId: string, baseName: string) => void;
}) {
  const tag = surveyConclusionTag(rec.conclusion);
  return (
    <div className="dlv-drawer-body">
      <div className="dlv-drawer-head">
        <div className="dlv-drawer-head-meta">
          <Tag color={tag.color} style={{ margin: 0 }}>
            {tag.label}
          </Tag>
          <span>档案号 <b className="mono">{rec.recordNo}</b></span>
          {projectName && <span>项目：{projectName}</span>}
        </div>
        <span className="muted small">勘察时间：{formatDateTime(rec.surveyedAt)}</span>
      </div>

      <Descriptions size="small" bordered column={2}>
        <Descriptions.Item label="所属机构">{rec.orgName || "—"}</Descriptions.Item>
        <Descriptions.Item label="空间位置">{formatPlace(rec)}</Descriptions.Item>
        <Descriptions.Item label="空间场景">{sceneLabel(rec.scenePreset)}</Descriptions.Item>
        <Descriptions.Item label="房间尺寸">{formatRoomDimensions(rec.roomWidthM, rec.roomLongM, rec.ceilingHeightM)}</Descriptions.Item>
        <Descriptions.Item label="床位数">{rec.bedCount != null ? `${rec.bedCount} 张` : "—"}</Descriptions.Item>
        <Descriptions.Item label="推荐安装">
          {mountTypeLabel(rec.mountType)}
          {rec.recommendedMountHeightM != null ? ` · 建议高度 ${rec.recommendedMountHeightM}m` : ""}
        </Descriptions.Item>
        <Descriptions.Item label="安装面材质">{mountSurfaceLabel(rec.mountSurface)}</Descriptions.Item>
        <Descriptions.Item label="供电条件">
          {powerLabel(rec.powerCondition)}
          {rec.powerDistanceM != null ? `（距点位约 ${rec.powerDistanceM}m）` : ""}
        </Descriptions.Item>
        <Descriptions.Item label="网络环境">
          {networkLabel(rec.networkType)}
          {rec.wifiSsid ? `（SSID: ${rec.wifiSsid}）` : ""}
        </Descriptions.Item>
        <Descriptions.Item label="信号质量">{signalLabel(rec.signalQuality)}</Descriptions.Item>
        <Descriptions.Item label="干扰风险" span={2}>
          {rec.interferenceRisks.length ? (
            <Space size={[4, 4]} wrap>
              {rec.interferenceRisks.map((k) => (
                <Tag key={k} color="warning">
                  {riskLabel(k)}
                </Tag>
              ))}
            </Space>
          ) : (
            "未发现明显干扰源"
          )}
        </Descriptions.Item>
        {rec.rectificationNote && (
          <Descriptions.Item label="整改要求" span={2}>
            {rec.rectificationNote}
          </Descriptions.Item>
        )}
        <Descriptions.Item label="勘察人员">{rec.surveyorName || "—"}</Descriptions.Item>
        <Descriptions.Item label="客户确认人">{rec.customerName || "—"}</Descriptions.Item>
        {rec.remarks && (
          <Descriptions.Item label="补充说明" span={2}>
            {rec.remarks}
          </Descriptions.Item>
        )}
      </Descriptions>

      <ChecklistSection items={rec.checklist} />
      <PhotoGallerySection
        kind="survey"
        prefix={rec.recordNo}
        photos={rec.photos}
        downloadingId={downloadingId}
        onDownload={onDownload}
      />
      <SignaturesSection
        prefix={rec.recordNo}
        left={{ title: "勘察人员签字", name: rec.surveyorName, fileId: rec.surveyorSignatureFileId }}
        right={{ title: "客户确认签字", name: rec.customerName, fileId: rec.customerSignatureFileId }}
        downloadingId={downloadingId}
        onDownload={onDownload}
      />
    </div>
  );
}

function PointDetailBody({
  rec,
  projectName,
  downloadingId,
  onDownload,
  onOpenSurveyById,
}: {
  rec: PointAcceptanceRecord;
  projectName?: string;
  downloadingId?: string;
  onDownload: (fileId: string, baseName: string) => void;
  onOpenSurveyById?: (surveyId: string) => void;
}) {
  const tag = deliveryConclusionTag(rec.result);
  return (
    <div className="dlv-drawer-body">
      <div className="dlv-drawer-head">
        <div className="dlv-drawer-head-meta">
          <Tag color={tag.color} style={{ margin: 0 }}>
            {tag.label}
          </Tag>
          <span>验收单号 <b className="mono">{rec.reportNo}</b></span>
          {projectName && <span>项目：{projectName}</span>}
        </div>
        <span className="muted small">验收时间：{formatDateTime(rec.acceptedAt)}</span>
      </div>

      <Descriptions size="small" bordered column={2}>
        <Descriptions.Item label="所属机构">{rec.orgName || "—"}</Descriptions.Item>
        <Descriptions.Item label="安装位置">{formatPlace(rec)}</Descriptions.Item>
        <Descriptions.Item label="雷达 SN">
          <span className="mono">{rec.sn}</span>
        </Descriptions.Item>
        <Descriptions.Item label="设备名称">{rec.deviceName || "—"}</Descriptions.Item>
        <Descriptions.Item label="固件版本">
          <span className="mono">{rec.firmwareVersion || "—"}</span>
        </Descriptions.Item>
        <Descriptions.Item label="验收时在线">
          {rec.onlineAtAccept === true ? "在线" : rec.onlineAtAccept === false ? "离线" : "—"}
          {rec.rssi != null ? ` · RSSI ${rec.rssi} dBm` : ""}
        </Descriptions.Item>
        <Descriptions.Item label="房间尺寸">{formatRoomDimensions(rec.roomWidthM, rec.roomLongM)}</Descriptions.Item>
        <Descriptions.Item label="布局配置快照">{formatMountLayout(rec.radarLayoutConfig)}</Descriptions.Item>
        <Descriptions.Item label="三轴安装倾角" span={2}>
          {rec.angle ? (
            <Space size={8} wrap>
              <span className="mono">
                x {rec.angle.x.toFixed(1)}° · y {rec.angle.y.toFixed(1)}° · z {rec.angle.z.toFixed(1)}°
              </span>
              {rec.angleDriftDeg != null && <span>最大偏差 {rec.angleDriftDeg.toFixed(1)}°</span>}
              {rec.anglePass != null && (
                <Tag color={rec.anglePass ? "success" : "error"}>{rec.anglePass ? "±2° 达标" : "超出 ±2°"}</Tag>
              )}
            </Space>
          ) : (
            "—"
          )}
        </Descriptions.Item>
        <Descriptions.Item label="实施人员">{rec.installerName || "—"}</Descriptions.Item>
        <Descriptions.Item label="客户签收人">{rec.customerName || "—"}</Descriptions.Item>
        {rec.linkedSurveyId && (
          <Descriptions.Item label="关联勘察档案" span={2}>
            {onOpenSurveyById ? (
              <Button
                type="link"
                size="small"
                icon={<LinkOutlined />}
                style={{ padding: 0, height: "auto" }}
                onClick={() => onOpenSurveyById(rec.linkedSurveyId!)}
              >
                查看对应现场勘察记录
              </Button>
            ) : (
              <span className="mono">{rec.linkedSurveyId}</span>
            )}
          </Descriptions.Item>
        )}
        {rec.remarks && (
          <Descriptions.Item label="验收备注" span={2}>
            {rec.remarks}
          </Descriptions.Item>
        )}
      </Descriptions>

      <ChecklistSection items={rec.checklist} />
      <PhotoGallerySection
        kind="point"
        prefix={rec.reportNo}
        photos={rec.photos}
        downloadingId={downloadingId}
        onDownload={onDownload}
      />
      <SignaturesSection
        prefix={rec.reportNo}
        left={{ title: "实施人员签字", name: rec.installerName, fileId: rec.installerSignatureFileId }}
        right={{ title: "客户签收签字", name: rec.customerName, fileId: rec.customerSignatureFileId }}
        downloadingId={downloadingId}
        onDownload={onDownload}
      />
    </div>
  );
}

export function ProjectAcceptanceDetailBody({
  rec,
  downloadingId,
  onDownload,
}: {
  rec: ProjectAcceptanceRecord;
  downloadingId?: string;
  onDownload: (fileId: string, baseName: string) => void;
}) {
  const tag = deliveryConclusionTag(rec.result);
  const rate = rec.totalPoints > 0 ? Math.round((rec.passedPoints / rec.totalPoints) * 100) : 0;
  return (
    <div className="dlv-drawer-body">
      <div className="dlv-drawer-head">
        <div className="dlv-drawer-head-meta">
          <Tag color={tag.color} style={{ margin: 0 }}>
            {tag.label}
          </Tag>
          <span>总验收编号 <b className="mono">{rec.reportNo}</b></span>
          <span>点位通过率 <b>{rate}%</b>（{rec.passedPoints} / {rec.totalPoints}）</span>
        </div>
        <span className="muted small">验收时间：{formatDateTime(rec.acceptedAt)}</span>
      </div>

      <Descriptions size="small" bordered column={2}>
        <Descriptions.Item label="所属机构">{rec.orgName || "—"}</Descriptions.Item>
        <Descriptions.Item label="项目名称">{rec.projectName}</Descriptions.Item>
        <Descriptions.Item label="点位汇总">
          总计 {rec.totalPoints} · 已验收 {rec.acceptedPoints} · 通过 {rec.passedPoints} · 未完成 {rec.unacceptedPoints}
        </Descriptions.Item>
        <Descriptions.Item label="勘察归档数">{rec.surveyedCount} 间</Descriptions.Item>
        <Descriptions.Item label="实施负责人">{rec.installerName || "—"}</Descriptions.Item>
        <Descriptions.Item label="客户签收人">
          {[rec.customerName, rec.customerTitle].filter(Boolean).join(" · ") || "—"}
        </Descriptions.Item>
        {rec.customerOrg && (
          <Descriptions.Item label="签收单位" span={2}>
            {rec.customerOrg}
          </Descriptions.Item>
        )}
        {rec.remarks && (
          <Descriptions.Item label="验收说明" span={2}>
            {rec.remarks}
          </Descriptions.Item>
        )}
      </Descriptions>

      <ChecklistSection items={rec.checklist} />

      <div className="dlv-section">
        <h3 className="dlv-section-title">点位验收快照（{rec.pointSnapshots.length} 个点位）</h3>
        <Table
          size="small"
          rowKey={(r) => r.pointKey}
          columns={SNAPSHOT_COLS}
          dataSource={rec.pointSnapshots}
          pagination={rec.pointSnapshots.length > 10 ? { pageSize: 10, size: "small" } : false}
        />
      </div>

      <PhotoGallerySection
        kind="project"
        prefix={rec.reportNo}
        photos={rec.photos}
        downloadingId={downloadingId}
        onDownload={onDownload}
      />
      <SignaturesSection
        prefix={rec.reportNo}
        left={{ title: "实施方签字", name: rec.installerName, fileId: rec.installerSignatureFileId }}
        right={{ title: "客户方签字", name: rec.customerName, fileId: rec.customerSignatureFileId }}
        downloadingId={downloadingId}
        onDownload={onDownload}
      />
    </div>
  );
}

function ChecklistSection({ items }: { items: DeliveryCheckItem[] }) {
  const passed = items.filter((x) => x.passed).length;
  return (
    <div className="dlv-section">
      <h3 className="dlv-section-title">
        核验清单
        <span className="muted small">
          通过 {passed} / {items.length}
        </span>
      </h3>
      <Table
        size="small"
        rowKey={(r, i) => `${r.key}-${i}`}
        columns={CHECK_COLS}
        dataSource={items}
        pagination={false}
      />
    </div>
  );
}

function PhotoGallerySection({
  kind,
  prefix,
  photos,
  downloadingId,
  onDownload,
}: {
  kind: "survey" | "point" | "project";
  prefix: string;
  photos: TaggedPhoto[];
  downloadingId?: string;
  onDownload: (fileId: string, baseName: string) => void;
}) {
  return (
    <div className="dlv-section">
      <h3 className="dlv-section-title">
        现场照片与附件
        <span className="muted small">{photos.length} 张</span>
      </h3>
      {!photos.length ? (
        <span className="muted small">未上传照片</span>
      ) : (
        <Image.PreviewGroup>
          <div className="dlv-photo-grid">
            {photos.map((p, i) => {
              const cat = photoCategoryLabel(kind, p.category);
              const name = `${prefix}-${cat}-${i + 1}`;
              return (
                <div key={p.id || p.fileId} className="dlv-photo-card">
                  <div className="dlv-photo-box">
                    <span className="dlv-photo-cat">{cat}</span>
                    <Image
                      src={ossFileUrl(p.fileId, 480)}
                      preview={{ src: ossFileUrl(p.fileId) }}
                      alt={p.caption || cat}
                    />
                  </div>
                  <div className="dlv-photo-foot">
                    <span className="dlv-photo-cap" title={p.caption || formatDateTime(p.takenAt)}>
                      {p.caption || formatDateTime(p.takenAt)}
                    </span>
                    <Button
                      type="text"
                      size="small"
                      icon={<DownloadOutlined />}
                      loading={downloadingId === p.fileId}
                      title="下载原图"
                      onClick={() => onDownload(p.fileId, name)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Image.PreviewGroup>
      )}
    </div>
  );
}

function SignaturesSection({
  prefix,
  left,
  right,
  downloadingId,
  onDownload,
}: {
  prefix: string;
  left: { title: string; name?: string; fileId?: string };
  right: { title: string; name?: string; fileId?: string };
  downloadingId?: string;
  onDownload: (fileId: string, baseName: string) => void;
}) {
  return (
    <div className="dlv-section">
      <h3 className="dlv-section-title">电子签字确认</h3>
      <div className="dlv-sig-grid">
        {[left, right].map((side) => (
          <div key={side.title} className="dlv-sig-card">
            <div className="dlv-sig-head">
              <span>
                <b>{side.title}</b>
                {side.name ? ` · ${side.name}` : ""}
              </span>
              {side.fileId && (
                <Button
                  type="text"
                  size="small"
                  icon={<DownloadOutlined />}
                  loading={downloadingId === side.fileId}
                  onClick={() => onDownload(side.fileId!, `${prefix}-${side.title}`)}
                >
                  下载
                </Button>
              )}
            </div>
            <div className="dlv-sig-frame">
              {side.fileId ? (
                <Image src={ossFileUrl(side.fileId)} alt={side.title} />
              ) : (
                <span className="dlv-sig-empty">未签字</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

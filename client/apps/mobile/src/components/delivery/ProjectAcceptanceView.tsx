import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  CloudOff,
  FileCheck2,
  Loader2,
  Save,
} from "lucide-react";
import { session } from "@radar/core/runtime";
import {
  checkPointAcceptanceEligibility,
  defaultProjectChecklist,
  DELIVERY_CONCLUSION_META,
  DELIVERY_SCHEMA_VERSION,
  generateArchiveNo,
  generateRecordId,
  PROJECT_PHOTO_CATEGORIES,
  type DeliveryCheckItem,
  type DeliveryConclusion,
  type DeliveryProject,
  type DerivedProjectPoint,
  type ProjectAcceptanceRecord,
  type ProjectPointSnapshotItem,
  type ProjectPointStats,
} from "@radar/setup/api/delivery";
import type {
  OfflineBlobEntry,
  OfflineDeliveryDraft,
  ProjectAcceptanceDraftPayload,
} from "../../delivery/offlineStore";
import { deliverySync } from "../../delivery/syncEngine";
import { useToast } from "../Toast";
import {
  materializePhotosForDraft,
  PhotoEvidencePicker,
  type EditablePhoto,
} from "./PhotoEvidencePicker";
import {
  materializeSignatureForDraft,
  SignaturePad,
  type EditableSignature,
} from "./SignaturePad";

export function ProjectAcceptanceView({
  project,
  points,
  stats,
  existingRecord,
  existingDraft,
  onBack,
  onJumpToPoint,
  onSaved,
}: {
  project: DeliveryProject;
  points: DerivedProjectPoint[];
  stats: ProjectPointStats;
  existingRecord?: ProjectAcceptanceRecord;
  existingDraft?: OfflineDeliveryDraft;
  onBack: () => void;
  onJumpToPoint?: (point: DerivedProjectPoint) => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const cur = session.get();
  const actor = cur?.realName || cur?.nickName || cur?.userName || "实施负责人";

  const draftPayload =
    existingDraft?.kind === "project_acceptance"
      ? (existingDraft.payload as ProjectAcceptanceDraftPayload)
      : undefined;
  const seed = draftPayload ?? existingRecord;

  const [recordId] = useState(() => seed?.id ?? generateRecordId("pa"));
  const [reportNo] = useState(() => seed?.reportNo ?? generateArchiveNo("PA"));
  const [draftId] = useState(() => existingDraft?.id ?? `draft_pa_${project.id}`);

  const [showPointList, setShowPointList] = useState(stats.unacceptedPoints > 0);
  const [checklist, setChecklist] = useState<DeliveryCheckItem[]>(() =>
    seed?.checklist?.length ? seed.checklist : defaultProjectChecklist(),
  );
  const [photos, setPhotos] = useState<EditablePhoto[]>(() => {
    if (draftPayload) return draftPayload.photos.map((p) => ({ ...p }));
    if (existingRecord) return existingRecord.photos.map((p) => ({ ...p }));
    return [];
  });
  const [result, setResult] = useState<DeliveryConclusion>(() =>
    seed?.result ?? (stats.unacceptedPoints > 0 ? "conditional_pass" : "pass"),
  );
  const [installerName, setInstallerName] = useState(seed?.installerName ?? actor);
  const [installerSig, setInstallerSig] = useState<EditableSignature | undefined>(() =>
    draftPayload?.installerSignature
      ? { ...draftPayload.installerSignature }
      : existingRecord?.installerSignatureFileId
        ? { fileId: existingRecord.installerSignatureFileId }
        : undefined,
  );
  const [customerOrg, setCustomerOrg] = useState(seed?.customerOrg ?? project.orgName);
  const [customerName, setCustomerName] = useState(seed?.customerName ?? project.contactName ?? "");
  const [customerTitle, setCustomerTitle] = useState(seed?.customerTitle ?? "");
  const [customerSig, setCustomerSig] = useState<EditableSignature | undefined>(() =>
    draftPayload?.customerSignature
      ? { ...draftPayload.customerSignature }
      : existingRecord?.customerSignatureFileId
        ? { fileId: existingRecord.customerSignatureFileId }
        : undefined,
  );
  const [remarks, setRemarks] = useState(seed?.remarks ?? "");
  const [busyMode, setBusyMode] = useState<"draft" | "queue" | "submit" | null>(null);
  const [progressMsg, setProgressMsg] = useState("");

  async function handleAction(mode: "draft" | "queue" | "submit") {
    if (mode !== "draft" && !customerName.trim()) {
      toast("请填写客户签收人姓名", "warn");
      return;
    }

    setBusyMode(mode);
    setProgressMsg("");
    try {
      const { items: photoItems, newBlobs } = materializePhotosForDraft(draftId, "pa", photos);
      const blobs: OfflineBlobEntry[] = [...newBlobs];
      const iSig = materializeSignatureForDraft(draftId, "pa_eng", installerSig);
      if (iSig.blob) blobs.push(iSig.blob);
      const cSig = materializeSignatureForDraft(draftId, "pa_cust", customerSig);
      if (cSig.blob) blobs.push(cSig.blob);

      const nowIso = new Date().toISOString();
      const pointSnapshots: ProjectPointSnapshotItem[] = points.map((p) => ({
        pointKey: p.pointKey,
        roomName: p.roomName,
        buildingName: p.buildingName,
        floorName: p.floorName,
        sn: p.sn,
        deviceName: p.deviceName,
        accepted: p.accepted,
        reportNo: p.acceptance?.reportNo,
        result: p.acceptance?.result,
        acceptedAt: p.acceptance?.acceptedAt,
      }));

      const payload: ProjectAcceptanceDraftPayload = {
        schemaVersion: DELIVERY_SCHEMA_VERSION,
        id: recordId,
        reportNo,
        projectId: project.id,
        orgId: cur?.orgId ?? project.orgId,
        orgName: cur?.orgName ?? project.orgName,
        projectName: project.name,
        totalPoints: stats.totalPoints,
        acceptedPoints: stats.acceptedPoints,
        passedPoints: stats.passedPoints,
        unacceptedPoints: stats.unacceptedPoints,
        surveyedCount: stats.surveyedCount,
        pointSnapshots,
        checklist,
        result,
        photos: photoItems,
        installerName: installerName.trim() || actor,
        installerSignature: iSig.slot,
        customerOrg: customerOrg.trim() || project.orgName,
        customerName: customerName.trim() || "待补充签收人",
        customerTitle: customerTitle.trim() || undefined,
        customerSignature: cSig.slot,
        remarks: remarks.trim() || undefined,
        acceptedAt: seed?.acceptedAt ?? nowIso,
        updatedAt: nowIso,
      };

      const title = `${project.name} 项目总验收`;
      const subtitle = `点位 ${stats.passedPoints}/${stats.totalPoints} · ${DELIVERY_CONCLUSION_META[result].label}`;

      const res = await deliverySync.persistAndMaybeSync(
        {
          id: draftId,
          kind: "project_acceptance",
          projectId: project.id,
          targetKey: `project:${project.id}`,
          title,
          subtitle,
          payload,
        },
        blobs,
        mode,
        (p) => setProgressMsg(p.message),
      );

      if (res.synced) {
        toast(`项目总验收单 ${res.result.archiveNo} 已回传归档`, "ok");
        onSaved();
        onBack();
      } else if (mode === "draft") {
        toast("已保存项目验收本地草稿", "ok");
        onSaved();
        onBack();
      } else if (mode === "queue") {
        toast("项目总验收已加入离线待回传队列", "ok");
        onSaved();
        onBack();
      } else {
        toast(`回传失败（${res.error}），已保留在待回传队列中`, "warn");
        onSaved();
      }
    } catch (e) {
      toast(`保存项目总验收失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusyMode(null);
      setProgressMsg("");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--md-surface)" }}>
      {/* 顶部栏 */}
      <div className="m-delivery-topbar">
        <button type="button" className="m-round-icon-btn" onClick={onBack} aria-label="返回项目页">
          <ChevronLeft size={18} />
        </button>
        <div style={{ minWidth: 0, flex: 1 }}>
          <b style={{ fontSize: 16, display: "block" }}>项目总验收回传</b>
          <div className="small muted mono" style={{ fontSize: 11 }}>
            {reportNo} · {project.name}
          </div>
        </div>
      </div>

      {/* 表单滚动区 */}
      <div className="m-scroll has-sticky" style={{ flex: 1, padding: "12px 14px 104px" }}>
        {progressMsg && (
          <div className="m-info-banner" style={{ marginBottom: 10 }}>
            <div className="m-row small" style={{ gap: 6 }}>
              <Loader2 size={14} className="spin" />
              <span>{progressMsg}</span>
            </div>
          </div>
        )}

        {/* 1. 点位验收完成度汇总 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>1. 点位完成度汇总</h3>
            <span className={`m-chip ${stats.unacceptedPoints === 0 && stats.totalPoints > 0 ? "ok" : "warn"}`}>
              {stats.passedPoints} / {stats.totalPoints} 点位通过 ({stats.completionRate}%)
            </span>
          </div>

          <div className="m-progress" style={{ marginBottom: 10 }}>
            <i className={stats.unacceptedPoints === 0 && stats.totalPoints > 0 ? "ok" : ""} style={{ width: `${stats.completionRate}%` }} />
          </div>

          {stats.unacceptedPoints > 0 ? (
            <div className="m-info-banner small" style={{ borderColor: "var(--md-warn-dot, #f59e0b)", marginBottom: 8 }}>
              <div className="m-row" style={{ gap: 6 }}>
                <AlertTriangle size={14} color="#d97706" style={{ flexShrink: 0 }} />
                <span>当前仍有 <b>{stats.unacceptedPoints}</b> 个点位未验收通过，建议补验或选择「有条件通过」。</span>
              </div>
            </div>
          ) : (
            <div className="m-info-banner small" style={{ borderColor: "var(--md-ok-dot, #10b981)", marginBottom: 8 }}>
              <div className="m-row" style={{ gap: 6 }}>
                <CheckCircle2 size={14} color="#10b981" style={{ flexShrink: 0 }} />
                <span>范围内全部点位已完成验收，已勘察归档 {stats.surveyedCount} 条。</span>
              </div>
            </div>
          )}

          <button
            type="button"
            className="m-btn m-btn-ghost m-btn-block m-btn-sm"
            style={{ justifyContent: "space-between", background: "var(--rc-subtle-bg)", borderRadius: 10 }}
            onClick={() => setShowPointList((v) => !v)}
          >
            <span>查看点位清单快照 ({points.length} 处)</span>
            {showPointList ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>

          {showPointList && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
              {points.length === 0 ? (
                <div className="small muted">当前项目范围内暂无点位设备或勘察房间</div>
              ) : (
                points.map((pt) => {
                  const elig = checkPointAcceptanceEligibility({
                    sn: pt.sn,
                    roomId: pt.roomId,
                    isDisabled: pt.radar?.isDisabled,
                    online: pt.online,
                  });
                  return (
                    <div
                      key={pt.pointKey}
                      className="m-row"
                      style={{
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "7px 10px",
                        borderRadius: 9,
                        background: "var(--rc-subtle-bg)",
                        fontSize: 12,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <b style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {[pt.buildingName, pt.floorName, pt.roomName].filter(Boolean).join(" / ")}
                        </b>
                        <span className="small muted mono">
                          {pt.sn ? `SN ${pt.sn}` : "待绑雷达"}
                          {pt.acceptance?.reportNo ? ` · ${pt.acceptance.reportNo}` : ""}
                        </span>
                      </div>
                      {pt.accepted ? (
                        <span className="m-chip ok" style={{ fontSize: 10 }}>已验收</span>
                      ) : onJumpToPoint && elig.allowed ? (
                        <button
                          type="button"
                          className="m-btn m-btn-soft m-btn-sm"
                          style={{ height: 26, fontSize: 11 }}
                          onClick={() => onJumpToPoint(pt)}
                        >
                          去验收
                        </button>
                      ) : (
                        <span className="m-chip warn" style={{ fontSize: 10 }}>{elig.shortLabel ?? "未验收"}</span>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* 2. 项目级验收核验项 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>2. 项目整体验收核验</h3>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {checklist.map((item, idx) => (
              <label key={item.key} className="m-check-row">
                <input
                  type="checkbox"
                  checked={item.passed}
                  onChange={(e) => {
                    const next = [...checklist];
                    next[idx] = { ...item, passed: e.target.checked };
                    setChecklist(next);
                  }}
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* 3. 验收凭证与签收单拍照 */}
        <div className="m-card">
          <PhotoEvidencePicker
            title="3. 签收单与项目现场凭证"
            categories={PROJECT_PHOTO_CATEGORIES}
            photos={photos}
            maxCount={10}
            hint="建议拍摄纸质盖章签收单、护士站/值班大屏运行实拍及现场培训留影。"
            onChange={setPhotos}
          />
        </div>

        {/* 4. 双方签收确认 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>4. 双方签收与结论</h3>
          </div>

          <div className="m-field">
            <div className="m-label">项目总验收结论</div>
            <div className="m-seg m-seg-sm">
              {(["pass", "conditional_pass", "fail"] as DeliveryConclusion[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`m-seg-btn${result === k ? " active" : ""}`}
                  onClick={() => setResult(k)}
                >
                  {DELIVERY_CONCLUSION_META[k].label}
                </button>
              ))}
            </div>
          </div>

          <div className="m-field">
            <div className="m-label">实施负责人</div>
            <input
              type="text"
              className="m-input"
              value={installerName}
              onChange={(e) => setInstallerName(e.target.value)}
              placeholder="实施负责人姓名"
            />
          </div>
          <SignaturePad label="实施负责人手写签名" value={installerSig} onChange={setInstallerSig} />

          <div className="m-field">
            <div className="m-label">客户单位名称</div>
            <input
              type="text"
              className="m-input"
              value={customerOrg}
              onChange={(e) => setCustomerOrg(e.target.value)}
              placeholder="单位名称"
            />
          </div>
          <div className="m-grid-2" style={{ gap: 8, marginBottom: 10 }}>
            <div>
              <div className="m-label">签收人姓名（必填）</div>
              <input
                type="text"
                className="m-input"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="如 张主任"
              />
            </div>
            <div>
              <div className="m-label">职务 / 部门</div>
              <input
                type="text"
                className="m-input"
                value={customerTitle}
                onChange={(e) => setCustomerTitle(e.target.value)}
                placeholder="选填，如 院长/运维主管"
              />
            </div>
          </div>
          <SignaturePad label="客户代表电子签名" value={customerSig} onChange={setCustomerSig} />

          <div className="m-field" style={{ marginBottom: 0 }}>
            <div className="m-label">交接说明与遗留事项</div>
            <textarea
              className="m-input m-textarea"
              rows={2}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="记录培训情况、备件交付、待整改项及维保起算说明（选填）"
            />
          </div>
        </div>
      </div>

      {/* 吸底操作栏 */}
      <div className="m-sticky-cta" style={{ gap: 6 }}>
        <button
          type="button"
          className="m-btn m-btn-sm"
          style={{ flex: 0.9, height: 42 }}
          disabled={!!busyMode}
          onClick={() => void handleAction("draft")}
        >
          <Save size={14} /> 存草稿
        </button>
        <button
          type="button"
          className="m-btn m-btn-sm"
          style={{ flex: 1, height: 42 }}
          disabled={!!busyMode}
          onClick={() => void handleAction("queue")}
        >
          <CloudOff size={14} /> 离线待传
        </button>
        <button
          type="button"
          className="m-btn m-btn-primary m-btn-sm"
          style={{ flex: 1.4, height: 42 }}
          disabled={!!busyMode}
          onClick={() => void handleAction("submit")}
        >
          {busyMode === "submit" ? <Loader2 size={14} className="spin" /> : <FileCheck2 size={14} />}
          {busyMode === "submit" ? "回传中…" : "提交项目总验收"}
        </button>
      </div>
    </div>
  );
}

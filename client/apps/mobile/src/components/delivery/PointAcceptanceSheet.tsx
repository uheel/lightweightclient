import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudOff,
  FileCheck2,
  Loader2,
} from "lucide-react";
import { session } from "@radar/core/runtime";
import { getLatestAngle } from "@radar/setup/api/device";
import {
  checkPointAcceptanceEligibility,
  defaultPointChecklist,
  DELIVERY_CONCLUSION_META,
  DELIVERY_SCHEMA_VERSION,
  evaluateMountAngle,
  generateArchiveNo,
  generateRecordId,
  getPointAcceptance,
  matchProjectForLocation,
  POINT_PHOTO_CATEGORIES,
  pointKeyForSn,
  type DeliveryCheckItem,
  type DeliveryConclusion,
  type FieldSurveySummary,
  type PointAcceptanceRecord,
  type PointAcceptanceSummary,
} from "@radar/setup/api/delivery";
import { mountOf, type QlConfig as RadarLayoutConfig } from "@radar/setup/rooms/qinglan";
import { fetchDeliveryIndexCached, peekDeliveryIndex } from "../../cache/dataCache";
import type {
  OfflineBlobEntry,
  OfflineDeliveryDraft,
  PointAcceptanceDraftPayload,
} from "../../delivery/offlineStore";
import { deliverySync } from "../../delivery/syncEngine";
import { BottomSheet } from "../BottomSheet";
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

export function PointAcceptanceSheet({
  open,
  onClose,
  projectId,
  sn,
  deviceName,
  deviceType,
  firmwareVersion,
  externalDeviceId,
  externalRoomId,
  buildingId,
  buildingName,
  floorId,
  floorName,
  roomName,
  bedName,
  roomWidthM,
  roomLongM,
  qlConfig,
  angle,
  online,
  isDisabled,
  rssi,
  linkedSurvey,
  existingSummary,
  existingDraft,
  onSubmitted,
}: {
  open: boolean;
  onClose: () => void;
  projectId?: string;
  sn: string;
  deviceName?: string;
  deviceType?: number;
  firmwareVersion?: string;
  externalDeviceId?: string;
  externalRoomId?: string;
  buildingId?: string;
  buildingName?: string;
  floorId?: string;
  floorName?: string;
  roomName?: string;
  bedName?: string;
  roomWidthM?: number;
  roomLongM?: number;
  qlConfig?: RadarLayoutConfig;
  angle?: { x: number; y: number; z: number };
  online?: boolean;
  isDisabled?: boolean;
  rssi?: number;
  linkedSurvey?: FieldSurveySummary;
  existingSummary?: PointAcceptanceSummary;
  existingDraft?: OfflineDeliveryDraft;
  onSubmitted?: (info: { reportNo: string; recordId: string }) => void;
}) {
  const toast = useToast();
  const cur = session.get();
  const actor = cur?.realName || cur?.nickName || cur?.userName || "现场工程师";

  const [resolvedProjectId, setResolvedProjectId] = useState<string | undefined>(projectId);
  const [resolvedAngle, setResolvedAngle] = useState<{ x: number; y: number; z: number } | undefined>(angle);
  const [loadingPrev, setLoadingPrev] = useState(false);
  const [prevRecord, setPrevRecord] = useState<PointAcceptanceRecord | null>(null);

  const [recordId, setRecordId] = useState("");
  const [reportNo, setReportNo] = useState("");
  const [draftId, setDraftId] = useState("");
  const [checklist, setChecklist] = useState<DeliveryCheckItem[]>([]);
  const [photos, setPhotos] = useState<EditablePhoto[]>([]);
  const [result, setResult] = useState<DeliveryConclusion>("pass");
  const [remarks, setRemarks] = useState("");
  const [showSignatures, setShowSignatures] = useState(false);
  const [installerSig, setInstallerSig] = useState<EditableSignature | undefined>();
  const [customerName, setCustomerName] = useState("");
  const [customerSig, setCustomerSig] = useState<EditableSignature | undefined>();
  const [busyMode, setBusyMode] = useState<"queue" | "submit" | null>(null);
  const [progressMsg, setProgressMsg] = useState("");
  const [doneInfo, setDoneInfo] = useState<{ reportNo: string; angleSummary?: string } | null>(null);

  const installType: 0 | 1 = qlConfig && mountOf(qlConfig) === 0 ? 0 : 1;
  const angleEval = evaluateMountAngle(resolvedAngle, installType);
  const eligibility = checkPointAcceptanceEligibility({
    sn,
    roomId: externalRoomId,
    isDisabled,
    online,
  });
  const readOnly = !eligibility.allowed;

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setDoneInfo(null);
    setProgressMsg("");
    setBusyMode(null);
    setPrevRecord(null);
    setResolvedAngle(angle);

    // 解析归属项目（外部未指定时自动按机构/楼栋/楼层匹配）
    if (projectId) {
      setResolvedProjectId(projectId);
    } else if (cur?.orgId) {
      const cached = peekDeliveryIndex(cur.orgId);
      if (cached) {
        setResolvedProjectId(matchProjectForLocation(cached.projects, { buildingId, floorId })?.id);
      } else {
        void fetchDeliveryIndexCached(cur.orgId)
          .then((idx) => {
            if (alive) setResolvedProjectId(matchProjectForLocation(idx.projects, { buildingId, floorId })?.id);
          })
          .catch(() => {});
      }
    }

    // 未传入角度时尝试自动拉取最新安装角度
    if (!angle && sn) {
      void getLatestAngle(sn, deviceType)
        .then((hb) => {
          if (alive && hb) setResolvedAngle({ x: hb.x, y: hb.y, z: hb.z });
        })
        .catch(() => {});
    }

    // 若从离线草稿恢复
    if (existingDraft && existingDraft.kind === "point_acceptance") {
      const p = existingDraft.payload as PointAcceptanceDraftPayload;
      setRecordId(p.id);
      setReportNo(p.reportNo);
      setDraftId(existingDraft.id);
      setChecklist(p.checklist.length ? p.checklist : defaultPointChecklist({ hasLayout: !!qlConfig, online }));
      setPhotos(p.photos.map((x) => ({ ...x })));
      setResult(p.result);
      setRemarks(p.remarks ?? "");
      setInstallerSig(p.installerSignature ? { ...p.installerSignature } : undefined);
      setCustomerName(p.customerName ?? "");
      setCustomerSig(p.customerSignature ? { ...p.customerSignature } : undefined);
      setShowSignatures(Boolean(p.installerSignature || p.customerSignature || p.customerName));
      return () => {
        alive = false;
      };
    }

    const newId = existingSummary?.id ?? generateRecordId("pt");
    const newNo = existingSummary?.reportNo ?? generateArchiveNo("PT");
    setRecordId(newId);
    setReportNo(newNo);
    setDraftId(`draft_pt_${newId}`);
    setPhotos([]);
    setResult("pass");
    setRemarks("");
    setInstallerSig(undefined);
    setCustomerName("");
    setCustomerSig(undefined);
    setShowSignatures(false);

    const angleText = angle ? `${angle.x.toFixed(1)}°/${angle.y.toFixed(1)}°/${angle.z.toFixed(1)}°` : undefined;
    const initEval = evaluateMountAngle(angle, installType);
    setChecklist(
      defaultPointChecklist({
        angleText,
        anglePass: initEval?.pass,
        hasLayout: !!qlConfig,
        online,
      }),
    );

    if (existingSummary?.id) {
      setLoadingPrev(true);
      void getPointAcceptance(existingSummary.id)
        .then((rec) => {
          if (!alive || !rec) return;
          setPrevRecord(rec);
          setRecordId(rec.id);
          setReportNo(rec.reportNo);
          setDraftId(`draft_pt_${rec.id}`);
          setChecklist(rec.checklist.length ? rec.checklist : defaultPointChecklist({ angleText, hasLayout: !!qlConfig, online }));
          setPhotos(rec.photos.map((x) => ({ ...x })));
          setResult(rec.result);
          setRemarks(rec.remarks ?? "");
          setInstallerSig(rec.installerSignatureFileId ? { fileId: rec.installerSignatureFileId } : undefined);
          setCustomerName(rec.customerName ?? "");
          setCustomerSig(rec.customerSignatureFileId ? { fileId: rec.customerSignatureFileId } : undefined);
          setShowSignatures(Boolean(rec.installerSignatureFileId || rec.customerSignatureFileId));
          if (rec.projectId && !projectId) setResolvedProjectId(rec.projectId);
        })
        .catch(() => {})
        .finally(() => {
          if (alive) setLoadingPrev(false);
        });
    }

    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sn, existingSummary?.id, existingDraft?.id]);

  // 角度异步到达后同步刷新核验项中的实测角读数
  useEffect(() => {
    if (!open || !resolvedAngle || prevRecord || existingDraft) return;
    const txt = `${resolvedAngle.x.toFixed(1)}°/${resolvedAngle.y.toFixed(1)}°/${resolvedAngle.z.toFixed(1)}°`;
    const ev = evaluateMountAngle(resolvedAngle, installType);
    setChecklist((prev) =>
      prev.map((item) =>
        item.key === "mount_angle"
          ? { ...item, value: txt, passed: ev ? ev.pass : item.passed }
          : item,
      ),
    );
  }, [open, resolvedAngle, installType, prevRecord, existingDraft]);

  async function handleCommit(mode: "queue" | "submit") {
    if (!eligibility.allowed) {
      toast(eligibility.message || "设备未绑定或未安装，不允许点位拍照验收", "warn");
      return;
    }
    const cleanSn = sn.trim();

    setBusyMode(mode);
    setProgressMsg("");
    try {
      const { items: photoItems, newBlobs } = materializePhotosForDraft(draftId, "pt", photos);
      const blobs: OfflineBlobEntry[] = [...newBlobs];
      const iSig = materializeSignatureForDraft(draftId, "pt_eng", installerSig);
      if (iSig.blob) blobs.push(iSig.blob);
      const cSig = materializeSignatureForDraft(draftId, "pt_cust", customerSig);
      if (cSig.blob) blobs.push(cSig.blob);

      const nowIso = new Date().toISOString();
      const pointKey = pointKeyForSn(cleanSn);
      const payload: PointAcceptanceDraftPayload = {
        schemaVersion: DELIVERY_SCHEMA_VERSION,
        id: recordId || generateRecordId("pt"),
        reportNo: reportNo || generateArchiveNo("PT"),
        projectId: resolvedProjectId,
        pointKey,
        linkedSurveyId: linkedSurvey?.id ?? prevRecord?.linkedSurveyId,
        orgId: cur?.orgId ?? prevRecord?.orgId ?? "",
        orgName: cur?.orgName ?? prevRecord?.orgName ?? "",
        buildingId: buildingId ?? prevRecord?.buildingId,
        buildingName: buildingName ?? prevRecord?.buildingName,
        floorId: floorId ?? prevRecord?.floorId,
        floorName: floorName ?? prevRecord?.floorName,
        roomId: externalRoomId ?? prevRecord?.roomId,
        roomName: roomName ?? prevRecord?.roomName,
        bedName: bedName ?? prevRecord?.bedName,
        sn: cleanSn,
        deviceId: externalDeviceId ?? prevRecord?.deviceId,
        deviceName: deviceName ?? prevRecord?.deviceName,
        deviceType: deviceType ?? prevRecord?.deviceType,
        firmwareVersion: firmwareVersion ?? prevRecord?.firmwareVersion,
        roomWidthM: roomWidthM ?? prevRecord?.roomWidthM,
        roomLongM: roomLongM ?? prevRecord?.roomLongM,
        radarLayoutConfig: qlConfig ?? prevRecord?.radarLayoutConfig,
        angle: resolvedAngle ?? prevRecord?.angle,
        angleDriftDeg: angleEval?.maxDriftDeg ?? prevRecord?.angleDriftDeg,
        anglePass: angleEval?.pass ?? prevRecord?.anglePass,
        onlineAtAccept: online ?? prevRecord?.onlineAtAccept,
        rssi: rssi ?? prevRecord?.rssi,
        checklist,
        result,
        photos: photoItems,
        installerName: prevRecord?.installerName || actor,
        installerSignature: iSig.slot,
        customerName: customerName.trim() || "现场快速验收",
        customerSignature: cSig.slot,
        remarks: remarks.trim() || undefined,
        acceptedAt: prevRecord?.acceptedAt ?? nowIso,
        updatedAt: nowIso,
      };

      const title = `${roomName || deviceName || cleanSn} 点位验收`;
      const subtitle = `${cleanSn ? `SN ${cleanSn}` : "待绑雷达"} · ${DELIVERY_CONCLUSION_META[result].label}`;

      const res = await deliverySync.persistAndMaybeSync(
        {
          id: draftId || `draft_pt_${payload.id}`,
          kind: "point_acceptance",
          projectId: resolvedProjectId,
          targetKey: pointKey,
          title,
          subtitle,
          payload,
        },
        blobs,
        mode,
        (p) => setProgressMsg(p.message),
      );

      if (res.synced) {
        setDoneInfo({ reportNo: res.result.archiveNo, angleSummary: angleEval?.summary });
        onSubmitted?.({ reportNo: res.result.archiveNo, recordId: res.result.recordId });
        toast(`点位验收单 ${res.result.archiveNo} 已归档至业务平台`, "ok");
      } else if (mode === "queue") {
        toast("点位验收已离线暂存，联网后可在「项目」或「设置」一键同步", "ok");
        onClose();
      } else {
        toast(`在线回传失败（${res.error}），已保留在待回传队列中`, "warn");
      }
    } catch (e) {
      toast(`提交点位验收失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusyMode(null);
      setProgressMsg("");
    }
  }

  const locationText = [buildingName, floorName, roomName].filter(Boolean).join(" / ") || "未绑定房间";

  return (
    <BottomSheet
      open={open}
      title={readOnly && existingSummary ? "点位验收档案（只读查看）" : existingSummary ? "点位验收档案（查看/更新）" : "点位拍照验收回传"}
      onClose={onClose}
      canDismiss={!busyMode}
    >
      {doneInfo ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="m-info-banner" style={{ borderColor: "var(--md-ok-dot, #10b981)" }}>
            <div className="m-row" style={{ gap: 6, fontWeight: 700, fontSize: 15 }}>
              <CheckCircle2 size={18} color="#10b981" /> 点位验收归档完成
            </div>
            <div className="mono" style={{ marginTop: 4 }}>单号：{doneInfo.reportNo}</div>
            <div>点位：{locationText}{sn ? ` · SN ${sn}` : ""}</div>
            {doneInfo.angleSummary && <div className="small muted" style={{ marginTop: 4 }}>{doneInfo.angleSummary}</div>}
          </div>
          <button type="button" className="m-btn m-btn-primary m-btn-block" onClick={onClose}>
            完成返回
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {/* 点位与平台实时快照 */}
          <div className="m-info-banner">
            <div className="m-row" style={{ justifyContent: "space-between", gap: 6 }}>
              <span className="mono" style={{ fontWeight: 600 }}>{sn ? `SN: ${sn}` : "尚未绑定雷达"}</span>
              {angleEval && (
                <span className={`m-chip ${angleEval.pass ? "ok" : "warn"}`} style={{ fontSize: 10 }}>
                  {angleEval.pass ? "倾角达标" : "倾角偏大"}
                </span>
              )}
            </div>
            <div style={{ marginTop: 2 }}>
              位置：{locationText}
              {roomWidthM && roomLongM ? ` · ${roomWidthM}×${roomLongM}m` : ""}
            </div>
            <div className="small muted" style={{ marginTop: 2 }}>
              {resolvedAngle
                ? `实测倾角 ${resolvedAngle.x.toFixed(1)}° / ${resolvedAngle.y.toFixed(1)}° / ${resolvedAngle.z.toFixed(1)}°`
                : "暂未读到倾角心跳"}
              {qlConfig ? " · 已带入房间区域快照" : ""}
              {rssi ? ` · ${rssi}dBm` : ""}
            </div>
            {prevRecord && (
              <div className="small" style={{ marginTop: 4, color: "var(--md-ok-fg, #059669)" }}>
                已归档单号：<b className="mono">{prevRecord.reportNo}</b>（{prevRecord.acceptedAt.slice(0, 16).replace("T", " ")}）
              </div>
            )}
            {linkedSurvey && (
              <div className="small muted" style={{ marginTop: 2 }}>
                关联勘察：{linkedSurvey.recordNo}（{linkedSurvey.mountType === "top" ? "顶装" : "侧装"}
                {linkedSurvey.recommendedMountHeightM ? ` ${linkedSurvey.recommendedMountHeightM}m` : ""}）
              </div>
            )}
          </div>

          {loadingPrev && (
            <div className="small muted m-row" style={{ gap: 6 }}>
              <Loader2 size={13} className="spin" /> 正在载入历史点位验收档案…
            </div>
          )}

          {progressMsg && (
            <div className="m-info-banner small">
              <div className="m-row" style={{ gap: 6 }}>
                <Loader2 size={13} className="spin" />
                <span>{progressMsg}</span>
              </div>
            </div>
          )}

          {readOnly && (
            <div className="m-info-banner small" style={{ borderColor: "var(--md-warn-dot, #f59e0b)" }}>
              <div className="m-row" style={{ gap: 6, alignItems: "flex-start" }}>
                <AlertTriangle size={15} color="#d97706" style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  {existingSummary
                    ? `当前${eligibility.shortLabel}，仅支持查看历史验收档案，暂不允许重新拍照或提交。`
                    : eligibility.message}
                </span>
              </div>
            </div>
          )}

          {/* 1. 分类照片 */}
          <PhotoEvidencePicker
            title="1. 点位验收照片"
            categories={POINT_PHOTO_CATEGORIES}
            photos={photos}
            maxCount={8}
            readOnly={readOnly}
            hint="建议拍摄雷达安装近照、房间全景与实时定位调试画面。"
            onChange={setPhotos}
          />

          {/* 2. 验收核验清单 */}
          <div>
            <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>2. 点位验收核验项</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {checklist.map((item, idx) => (
                <label key={item.key} className="m-check-row">
                  <input
                    type="checkbox"
                    disabled={readOnly}
                    checked={item.passed}
                    onChange={(e) => {
                      if (readOnly) return;
                      const next = [...checklist];
                      next[idx] = { ...item, passed: e.target.checked };
                      setChecklist(next);
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <span>{item.label}</span>
                    {item.value && <span className="small muted mono" style={{ marginLeft: 6 }}>({item.value})</span>}
                  </div>
                </label>
              ))}
            </div>
          </div>

          {/* 3. 验收结论与备注 */}
          <div>
            <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>3. 点位验收结论</div>
            <div className="m-seg m-seg-sm" style={{ marginBottom: 8 }}>
              {(["pass", "conditional_pass", "fail"] as DeliveryConclusion[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  disabled={readOnly}
                  className={`m-seg-btn${result === k ? " active" : ""}`}
                  onClick={() => !readOnly && setResult(k)}
                >
                  {DELIVERY_CONCLUSION_META[k].label}
                </button>
              ))}
            </div>
            <input
              type="text"
              className="m-input"
              disabled={readOnly}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder={readOnly ? "无验收备注" : "验收备注（选填，如支架安装位置或遗留说明）"}
            />
          </div>

          {/* 4. 可选双签 */}
          <div>
            <button
              type="button"
              className="m-btn m-btn-ghost m-btn-block m-btn-sm"
              style={{ justifyContent: "space-between", padding: "6px 10px", background: "var(--rc-subtle-bg)", borderRadius: 10 }}
              onClick={() => setShowSignatures((v) => !v)}
            >
              <span>{readOnly ? "查看电子签名" : "附加电子签名（选填，正式交付可展开）"}</span>
              {showSignatures ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
            {showSignatures && (
              <div style={{ marginTop: 8 }}>
                <SignaturePad label={`现场实施工程师签名（${prevRecord?.installerName || actor}）`} value={installerSig} readOnly={readOnly} onChange={setInstallerSig} />
                <input
                  type="text"
                  className="m-input"
                  disabled={readOnly}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="客户签收人姓名（选填）"
                  style={{ marginBottom: 8 }}
                />
                <SignaturePad label="客户代表电子签名" value={customerSig} readOnly={readOnly} onChange={setCustomerSig} />
              </div>
            )}
          </div>

          {readOnly ? (
            <button type="button" className="m-btn m-btn-block" style={{ marginTop: 4 }} onClick={onClose}>
              关闭返回
            </button>
          ) : (
            <div className="m-row" style={{ gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="m-btn"
                style={{ flex: 1 }}
                disabled={!!busyMode}
                onClick={() => void handleCommit("queue")}
              >
                <CloudOff size={15} /> 离线待传
              </button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                style={{ flex: 1.5 }}
                disabled={!!busyMode}
                onClick={() => void handleCommit("submit")}
              >
                {busyMode === "submit" ? <Loader2 size={15} className="spin" /> : <FileCheck2 size={15} />}
                {busyMode === "submit" ? "回传中…" : existingSummary ? "更新验收归档" : "提交点位验收"}
              </button>
            </div>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

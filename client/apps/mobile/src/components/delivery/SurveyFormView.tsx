import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  CloudOff,
  FileCheck2,
  Loader2,
  Save,
  Trash2,
} from "lucide-react";
import { session } from "@radar/core/runtime";
import {
  defaultSurveyChecklist,
  DELIVERY_SCHEMA_VERSION,
  deleteFieldSurvey,
  generateArchiveNo,
  generateRecordId,
  INTERFERENCE_RISK_OPTIONS,
  isLocationInProjectScope,
  MOUNT_SURFACE_OPTIONS,
  NETWORK_TYPE_OPTIONS,
  POWER_CONDITION_OPTIONS,
  SIGNAL_QUALITY_OPTIONS,
  SURVEY_CONCLUSION_META,
  SURVEY_PHOTO_CATEGORIES,
  SURVEY_SCENE_OPTIONS,
  type DeliveryCheckItem,
  type DeliveryProject,
  type FieldSurveyRecord,
  type MountSurfaceKey,
  type NetworkTypeKey,
  type PowerConditionKey,
  type SignalQualityKey,
  type SurveyConclusion,
  type SurveySceneKey,
} from "@radar/setup/api/delivery";
import type { Room } from "@radar/setup/api/room";
import type { BedRow, Building, Floor } from "@radar/setup/api/space";
import { invalidateDeliveryIndex } from "../../cache/dataCache";
import type { OfflineBlobEntry, OfflineDeliveryDraft, SurveyDraftPayload } from "../../delivery/offlineStore";
import { deliverySync, emitDeliveryChanged } from "../../delivery/syncEngine";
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

function parseNum(raw: string): number | undefined {
  const n = Number(raw.trim());
  return raw.trim() !== "" && Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : undefined;
}

export function SurveyFormView({
  project,
  spaces,
  existingRecord,
  existingDraft,
  initialRoom,
  onBack,
  onSaved,
  onDeleted,
}: {
  project: DeliveryProject;
  spaces: { buildings: Building[]; floors: Floor[]; rooms: Room[]; beds: BedRow[] };
  existingRecord?: FieldSurveyRecord;
  existingDraft?: OfflineDeliveryDraft;
  initialRoom?: Room;
  onBack: () => void;
  onSaved: () => void;
  onDeleted?: () => void;
}) {
  const toast = useToast();
  const cur = session.get();
  const actor = cur?.realName || cur?.nickName || cur?.userName || "现场工程师";

  const draftPayload = existingDraft?.kind === "survey" ? (existingDraft.payload as SurveyDraftPayload) : undefined;
  const seed = draftPayload ?? existingRecord;

  const [recordId] = useState(() => seed?.id ?? generateRecordId("srv"));
  const [recordNo] = useState(() => seed?.recordNo ?? generateArchiveNo("SRV"));
  const [draftId] = useState(() => existingDraft?.id ?? `draft_srv_${recordId}`);

  const scopedRooms = useMemo(() => {
    const matched = spaces.rooms.filter((r) =>
      isLocationInProjectScope(project, { buildingId: r.buildingId, floorId: r.floorId }),
    );
    return matched.length ? matched : spaces.rooms;
  }, [spaces.rooms, project]);

  const bedsByRoom = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of spaces.beds) {
      map.set(b.roomId, (map.get(b.roomId) ?? 0) + 1);
    }
    return map;
  }, [spaces.beds]);

  const initialRoomObj = useMemo(() => {
    if (initialRoom) return initialRoom;
    if (seed?.roomId) return spaces.rooms.find((r) => r.id === seed.roomId);
    return undefined;
  }, [initialRoom, seed?.roomId, spaces.rooms]);

  const [locMode, setLocMode] = useState<"platform" | "custom">(() =>
    seed ? (seed.roomId ? "platform" : "custom") : scopedRooms.length ? "platform" : "custom",
  );
  const [roomKeyword, setRoomKeyword] = useState("");
  const [selectedRoomId, setSelectedRoomId] = useState<string>(initialRoomObj?.id ?? seed?.roomId ?? "");
  const [buildingName, setBuildingName] = useState(seed?.buildingName ?? initialRoomObj?.buildingName ?? "");
  const [floorName, setFloorName] = useState(seed?.floorName ?? initialRoomObj?.floorName ?? "");
  const [roomName, setRoomName] = useState(seed?.roomName ?? initialRoomObj?.roomName ?? "");
  const [bedCount, setBedCount] = useState<string>(
    seed?.bedCount !== undefined
      ? String(seed.bedCount)
      : initialRoomObj
        ? String(bedsByRoom.get(initialRoomObj.id) ?? initialRoomObj.bedCount ?? "")
        : "",
  );

  const [scenePreset, setScenePreset] = useState<SurveySceneKey>(seed?.scenePreset ?? "bedroom");
  const [roomWidth, setRoomWidth] = useState<string>(
    seed?.roomWidthM !== undefined
      ? String(seed.roomWidthM)
      : initialRoomObj?.roomWidth
        ? String(initialRoomObj.roomWidth)
        : "",
  );
  const [roomLong, setRoomLong] = useState<string>(
    seed?.roomLongM !== undefined
      ? String(seed.roomLongM)
      : initialRoomObj?.roomLong
        ? String(initialRoomObj.roomLong)
        : "",
  );
  const [ceilingHeight, setCeilingHeight] = useState<string>(
    seed?.ceilingHeightM !== undefined ? String(seed.ceilingHeightM) : "2.8",
  );
  const [mountType, setMountType] = useState<"top" | "side">(seed?.mountType ?? "side");
  const [mountHeight, setMountHeight] = useState<string>(
    seed?.recommendedMountHeightM !== undefined ? String(seed.recommendedMountHeightM) : "1.8",
  );
  const [mountSurface, setMountSurface] = useState<MountSurfaceKey>(seed?.mountSurface ?? "concrete");
  const [powerCondition, setPowerCondition] = useState<PowerConditionKey>(seed?.powerCondition ?? "ready");
  const [powerDistance, setPowerDistance] = useState<string>(
    seed?.powerDistanceM !== undefined ? String(seed.powerDistanceM) : "",
  );
  const [networkType, setNetworkType] = useState<NetworkTypeKey>(seed?.networkType ?? "wifi_24g");
  const [wifiSsid, setWifiSsid] = useState<string>(seed?.wifiSsid ?? "");
  const [signalQuality, setSignalQuality] = useState<SignalQualityKey>(seed?.signalQuality ?? "good");
  const [interferenceRisks, setInterferenceRisks] = useState<string[]>(seed?.interferenceRisks ?? []);
  const [checklist, setChecklist] = useState<DeliveryCheckItem[]>(() =>
    seed?.checklist?.length ? seed.checklist : defaultSurveyChecklist(),
  );
  const [conclusion, setConclusion] = useState<SurveyConclusion>(seed?.conclusion ?? "ready");
  const [rectificationNote, setRectificationNote] = useState(seed?.rectificationNote ?? "");
  const [remarks, setRemarks] = useState(seed?.remarks ?? "");

  const [photos, setPhotos] = useState<EditablePhoto[]>(() => {
    if (draftPayload) return draftPayload.photos.map((p) => ({ ...p }));
    if (existingRecord) return existingRecord.photos.map((p) => ({ ...p }));
    return [];
  });
  const [showSignatures, setShowSignatures] = useState(() =>
    Boolean(
      draftPayload?.surveyorSignature ||
        draftPayload?.customerSignature ||
        existingRecord?.surveyorSignatureFileId ||
        existingRecord?.customerSignatureFileId,
    ),
  );
  const [surveyorSig, setSurveyorSig] = useState<EditableSignature | undefined>(() =>
    draftPayload?.surveyorSignature
      ? { ...draftPayload.surveyorSignature }
      : existingRecord?.surveyorSignatureFileId
        ? { fileId: existingRecord.surveyorSignatureFileId }
        : undefined,
  );
  const [customerName, setCustomerName] = useState(seed?.customerName ?? "");
  const [customerSig, setCustomerSig] = useState<EditableSignature | undefined>(() =>
    draftPayload?.customerSignature
      ? { ...draftPayload.customerSignature }
      : existingRecord?.customerSignatureFileId
        ? { fileId: existingRecord.customerSignatureFileId }
        : undefined,
  );

  const [busyMode, setBusyMode] = useState<"draft" | "queue" | "submit" | "delete" | null>(null);
  const [progressMsg, setProgressMsg] = useState("");

  useEffect(() => {
    if (mountType === "top" && mountHeight === "1.8") setMountHeight("2.6");
    if (mountType === "side" && mountHeight === "2.6") setMountHeight("1.8");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountType]);

  const filteredRooms = useMemo(() => {
    const q = roomKeyword.trim().toLowerCase();
    if (!q) return scopedRooms.slice(0, 60);
    return scopedRooms
      .filter((r) =>
        `${r.buildingName ?? ""} ${r.floorName ?? ""} ${r.roomName}`.toLowerCase().includes(q),
      )
      .slice(0, 60);
  }, [scopedRooms, roomKeyword]);

  const selectedRoom = useMemo(
    () => spaces.rooms.find((r) => r.id === selectedRoomId),
    [spaces.rooms, selectedRoomId],
  );

  function selectPlatformRoom(r: Room) {
    setSelectedRoomId(r.id);
    setBuildingName(r.buildingName ?? "");
    setFloorName(r.floorName ?? "");
    setRoomName(r.roomName);
    const beds = bedsByRoom.get(r.id) ?? r.bedCount;
    if (beds !== undefined) setBedCount(String(beds));
    if (r.roomWidth) setRoomWidth(String(r.roomWidth));
    if (r.roomLong) setRoomLong(String(r.roomLong));
  }

  function toggleRisk(key: string) {
    setInterferenceRisks((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  async function handleAction(mode: "draft" | "queue" | "submit") {
    const finalRoom = (locMode === "platform" ? selectedRoom?.roomName || roomName : roomName).trim();
    const finalBuilding = (locMode === "platform" ? selectedRoom?.buildingName || buildingName : buildingName).trim();
    const finalFloor = (locMode === "platform" ? selectedRoom?.floorName || floorName : floorName).trim();

    if (!finalRoom) {
      toast("请选择业务平台房间或填写待勘察房间/点位名称", "warn");
      return;
    }

    setBusyMode(mode);
    setProgressMsg("");
    try {
      const { items: photoItems, newBlobs } = materializePhotosForDraft(draftId, "srv", photos);
      const blobs: OfflineBlobEntry[] = [...newBlobs];
      const sSig = materializeSignatureForDraft(draftId, "srv_eng", surveyorSig);
      if (sSig.blob) blobs.push(sSig.blob);
      const cSig = materializeSignatureForDraft(draftId, "srv_cust", customerSig);
      if (cSig.blob) blobs.push(cSig.blob);

      const nowIso = new Date().toISOString();
      const payload: SurveyDraftPayload = {
        schemaVersion: DELIVERY_SCHEMA_VERSION,
        id: recordId,
        recordNo,
        projectId: project.id,
        orgId: cur?.orgId ?? project.orgId,
        orgName: cur?.orgName ?? project.orgName,
        buildingId: locMode === "platform" ? selectedRoom?.buildingId : undefined,
        buildingName: finalBuilding || "未分楼栋",
        floorId: locMode === "platform" ? selectedRoom?.floorId : undefined,
        floorName: finalFloor || undefined,
        roomId: locMode === "platform" ? selectedRoom?.id : undefined,
        roomName: finalRoom,
        bedCount: bedCount.trim() ? Math.max(0, Math.round(Number(bedCount))) : undefined,
        scenePreset,
        roomWidthM: parseNum(roomWidth),
        roomLongM: parseNum(roomLong),
        ceilingHeightM: parseNum(ceilingHeight),
        mountType,
        recommendedMountHeightM: parseNum(mountHeight),
        mountSurface,
        powerCondition,
        powerDistanceM: parseNum(powerDistance),
        networkType,
        wifiSsid: networkType === "wifi_24g" ? wifiSsid.trim() || undefined : undefined,
        signalQuality,
        interferenceRisks,
        checklist,
        conclusion,
        rectificationNote: rectificationNote.trim() || undefined,
        remarks: remarks.trim() || undefined,
        photos: photoItems,
        surveyorName: seed?.surveyorName || actor,
        surveyorSignature: sSig.slot,
        customerName: customerName.trim() || undefined,
        customerSignature: cSig.slot,
        surveyedAt: seed?.surveyedAt ?? nowIso,
        updatedAt: nowIso,
      };

      const title = `${[finalBuilding, finalFloor, finalRoom].filter(Boolean).join(" / ")} 勘察记录`;
      const subtitle = `${project.name} · ${SURVEY_CONCLUSION_META[conclusion].label}`;
      const targetKey = payload.roomId ? `room:${payload.roomId}` : `survey:${recordId}`;

      const res = await deliverySync.persistAndMaybeSync(
        {
          id: draftId,
          kind: "survey",
          projectId: project.id,
          targetKey,
          title,
          subtitle,
          payload,
        },
        blobs,
        mode,
        (p) => setProgressMsg(p.message),
      );

      if (res.synced) {
        toast(`勘察档案 ${res.result.archiveNo} 已回传归档`, "ok");
        onSaved();
        onBack();
      } else if (mode === "draft") {
        toast("已保存为本地勘察草稿", "ok");
        onSaved();
        onBack();
      } else if (mode === "queue") {
        toast("已加入离线待回传队列，联网后可一键同步", "ok");
        onSaved();
        onBack();
      } else {
        toast(`回传失败（${res.error}），已保留在待回传队列中`, "warn");
        onSaved();
      }
    } catch (e) {
      toast(`保存勘察记录失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusyMode(null);
      setProgressMsg("");
    }
  }

  async function handleDelete() {
    if (!window.confirm("确认删除这条现场勘察记录吗？")) return;
    setBusyMode("delete");
    try {
      if (existingDraft) {
        await deliverySync.deleteLocalDraft(existingDraft.id);
      }
      if (existingRecord && cur?.orgId) {
        await deleteFieldSurvey(existingRecord.id);
        invalidateDeliveryIndex(cur.orgId);
        emitDeliveryChanged();
      }
      toast("勘察记录已删除", "info");
      onDeleted?.();
      onBack();
    } catch (e) {
      toast(`删除失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusyMode(null);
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
          <b style={{ fontSize: 16, display: "block" }}>现场实施勘察记录</b>
          <div className="small muted mono" style={{ fontSize: 11 }}>
            {recordNo} · {project.name}
          </div>
        </div>
        {(existingRecord || existingDraft) && (
          <button
            type="button"
            className="m-round-icon-btn"
            aria-label="删除勘察记录"
            disabled={!!busyMode}
            onClick={() => void handleDelete()}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>

      {/* 表单主体 */}
      <div className="m-scroll has-sticky" style={{ flex: 1, padding: "12px 14px 104px" }}>
        {progressMsg && (
          <div className="m-info-banner" style={{ marginBottom: 10 }}>
            <div className="m-row small" style={{ gap: 6 }}>
              <Loader2 size={14} className="spin" />
              <span>{progressMsg}</span>
            </div>
          </div>
        )}

        {/* 1. 点位与空间位置 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>1. 勘察点位位置</h3>
            <div className="m-seg m-seg-sm" style={{ width: 170 }}>
              <button
                type="button"
                className={`m-seg-btn${locMode === "platform" ? " active" : ""}`}
                onClick={() => setLocMode("platform")}
              >
                平台房间
              </button>
              <button
                type="button"
                className={`m-seg-btn${locMode === "custom" ? " active" : ""}`}
                onClick={() => setLocMode("custom")}
              >
                手填点位
              </button>
            </div>
          </div>

          {locMode === "platform" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <input
                type="text"
                className="m-input"
                value={roomKeyword}
                onChange={(e) => setRoomKeyword(e.target.value)}
                placeholder="搜索楼栋 / 楼层 / 房间名（自动带入尺寸与床位）"
              />
              {selectedRoom && (
                <div className="m-info-banner small">
                  已选房间：<b>{[selectedRoom.buildingName, selectedRoom.floorName, selectedRoom.roomName].filter(Boolean).join(" / ")}</b>
                  {selectedRoom.roomWidth && selectedRoom.roomLong ? ` · ${selectedRoom.roomWidth}m × ${selectedRoom.roomLong}m` : ""}
                </div>
              )}
              <div className="m-room-chip-scroll">
                {filteredRooms.length === 0 ? (
                  <div className="small muted">暂无匹配房间，可切换为「手填点位」</div>
                ) : (
                  filteredRooms.map((r) => {
                    const active = r.id === selectedRoomId;
                    const label = [r.buildingName, r.floorName, r.roomName].filter(Boolean).join(" / ");
                    return (
                      <button
                        key={r.id}
                        type="button"
                        className={`m-filter-pill${active ? " active" : ""}`}
                        onClick={() => selectPlatformRoom(r)}
                      >
                        {label}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="m-grid-2" style={{ gap: 8 }}>
                <input
                  type="text"
                  className="m-input"
                  value={buildingName}
                  onChange={(e) => setBuildingName(e.target.value)}
                  placeholder="楼栋名称（如 1号楼）"
                />
                <input
                  type="text"
                  className="m-input"
                  value={floorName}
                  onChange={(e) => setFloorName(e.target.value)}
                  placeholder="楼层（如 3层）"
                />
              </div>
              <div className="m-grid-2" style={{ gap: 8 }}>
                <input
                  type="text"
                  className="m-input"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder="房间/点位名称（必填）"
                />
                <input
                  type="number"
                  className="m-input"
                  min={0}
                  value={bedCount}
                  onChange={(e) => setBedCount(e.target.value)}
                  placeholder="床位数（选填）"
                />
              </div>
            </div>
          )}
        </div>

        {/* 2. 房间尺寸与安装条件 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>2. 空间与安装条件</h3>
          </div>

          <div className="m-field">
            <div className="m-label">空间场景</div>
            <div className="m-chip-wrap">
              {SURVEY_SCENE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`m-filter-pill${scenePreset === opt.value ? " active" : ""}`}
                  onClick={() => setScenePreset(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="m-grid-3" style={{ gap: 8, marginBottom: 10 }}>
            <div>
              <div className="m-label">房宽 (m)</div>
              <input
                type="number"
                step="0.1"
                className="m-input mono"
                value={roomWidth}
                onChange={(e) => setRoomWidth(e.target.value)}
                placeholder="3.6"
              />
            </div>
            <div>
              <div className="m-label">房长 (m)</div>
              <input
                type="number"
                step="0.1"
                className="m-input mono"
                value={roomLong}
                onChange={(e) => setRoomLong(e.target.value)}
                placeholder="4.2"
              />
            </div>
            <div>
              <div className="m-label">层高 (m)</div>
              <input
                type="number"
                step="0.1"
                className="m-input mono"
                value={ceilingHeight}
                onChange={(e) => setCeilingHeight(e.target.value)}
                placeholder="2.8"
              />
            </div>
          </div>

          <div className="m-grid-2" style={{ gap: 8, marginBottom: 10 }}>
            <div>
              <div className="m-label">推荐安装方式</div>
              <div className="m-seg m-seg-sm">
                <button
                  type="button"
                  className={`m-seg-btn${mountType === "side" ? " active" : ""}`}
                  onClick={() => setMountType("side")}
                >
                  侧装
                </button>
                <button
                  type="button"
                  className={`m-seg-btn${mountType === "top" ? " active" : ""}`}
                  onClick={() => setMountType("top")}
                >
                  顶装
                </button>
              </div>
            </div>
            <div>
              <div className="m-label">建议装高 (m)</div>
              <input
                type="number"
                step="0.1"
                className="m-input mono"
                value={mountHeight}
                onChange={(e) => setMountHeight(e.target.value)}
                placeholder={mountType === "top" ? "2.6" : "1.8"}
              />
            </div>
          </div>

          <div className="m-field">
            <div className="m-label">安装面材质</div>
            <div className="m-chip-wrap">
              {MOUNT_SURFACE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`m-filter-pill${mountSurface === opt.value ? " active" : ""}`}
                  onClick={() => setMountSurface(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 3. 供电、网络与干扰源评估 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>3. 供电、网络与干扰源</h3>
          </div>

          <div className="m-field">
            <div className="m-label">供电条件</div>
            <div className="m-chip-wrap">
              {POWER_CONDITION_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`m-filter-pill${powerCondition === opt.value ? " active" : ""}`}
                  onClick={() => setPowerCondition(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {powerCondition === "needs_wiring" && (
            <div className="m-field">
              <div className="m-label">预计拉线距离 (m)</div>
              <input
                type="number"
                step="0.5"
                className="m-input mono"
                value={powerDistance}
                onChange={(e) => setPowerDistance(e.target.value)}
                placeholder="如 3.5"
              />
            </div>
          )}

          <div className="m-field">
            <div className="m-label">网络接入条件</div>
            <div className="m-chip-wrap">
              {NETWORK_TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`m-filter-pill${networkType === opt.value ? " active" : ""}`}
                  onClick={() => setNetworkType(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="m-grid-2" style={{ gap: 8, marginBottom: 10 }}>
            <div>
              <div className="m-label">现场信号质量</div>
              <div className="m-seg m-seg-sm">
                {SIGNAL_QUALITY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`m-seg-btn${signalQuality === opt.value ? " active" : ""}`}
                    onClick={() => setSignalQuality(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            {networkType === "wifi_24g" && (
              <div>
                <div className="m-label">2.4G Wi-Fi 名称</div>
                <input
                  type="text"
                  className="m-input"
                  value={wifiSsid}
                  onChange={(e) => setWifiSsid(e.target.value)}
                  placeholder="选填 SSID"
                />
              </div>
            )}
          </div>

          <div className="m-field" style={{ marginBottom: 0 }}>
            <div className="m-label">
              现场干扰源风险（可多选，已选 {interferenceRisks.length} 项）
            </div>
            <div className="m-chip-wrap">
              {INTERFERENCE_RISK_OPTIONS.map((opt) => {
                const picked = interferenceRisks.includes(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    className={`m-filter-pill${picked ? " active" : ""}`}
                    onClick={() => toggleRisk(opt.key)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 4. 现场勘察照片 */}
        <div className="m-card">
          <PhotoEvidencePicker
            title="4. 现场勘察照片档案"
            categories={SURVEY_PHOTO_CATEGORIES}
            photos={photos}
            maxCount={10}
            hint="建议拍摄房间全景、拟安装墙面/顶面、插座/电源点位及潜在干扰物。"
            onChange={setPhotos}
          />
        </div>

        {/* 5. 勘察核验与结论 */}
        <div className="m-card">
          <div className="m-card-head">
            <h3>5. 勘察核验与结论</h3>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 }}>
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

          <div className="m-field">
            <div className="m-label">实施可行性结论</div>
            <div className="m-seg m-seg-sm">
              {(["ready", "conditional", "blocked"] as SurveyConclusion[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`m-seg-btn${conclusion === k ? " active" : ""}`}
                  onClick={() => setConclusion(k)}
                >
                  {SURVEY_CONCLUSION_META[k].label}
                </button>
              ))}
            </div>
          </div>

          {conclusion !== "ready" && (
            <div className="m-field">
              <div className="m-label">整改建议 / 阻塞原因</div>
              <textarea
                className="m-input m-textarea"
                rows={2}
                value={rectificationNote}
                onChange={(e) => setRectificationNote(e.target.value)}
                placeholder="例如：床头左侧需补装 220V 五孔插座；吊扇需加设干扰排除区"
              />
            </div>
          )}

          <div className="m-field">
            <div className="m-label">现场勘察备注</div>
            <textarea
              className="m-input m-textarea"
              rows={2}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="补充点位特殊说明、施工时段要求等（选填）"
            />
          </div>

          <button
            type="button"
            className="m-btn m-btn-ghost m-btn-block m-btn-sm"
            style={{ justifyContent: "space-between", background: "var(--rc-subtle-bg)", borderRadius: 10 }}
            onClick={() => setShowSignatures((v) => !v)}
          >
            <span>附加勘察确认签名（选填）</span>
            {showSignatures ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>

          {showSignatures && (
            <div style={{ marginTop: 10 }}>
              <SignaturePad label={`勘察工程师签名（${seed?.surveyorName || actor}）`} value={surveyorSig} onChange={setSurveyorSig} />
              <input
                type="text"
                className="m-input"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="客户/现场对接人姓名（选填）"
                style={{ marginBottom: 8 }}
              />
              <SignaturePad label="客户/现场对接人签名" value={customerSig} onChange={setCustomerSig} />
            </div>
          )}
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
          {busyMode === "submit" ? "回传中…" : "回传勘察档案"}
        </button>
      </div>
    </div>
  );
}

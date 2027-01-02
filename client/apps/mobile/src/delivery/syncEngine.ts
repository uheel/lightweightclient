import { session, type Session } from "@radar/core/runtime";
import {
  DELIVERY_SCHEMA_VERSION,
  saveFieldSurvey,
  savePointAcceptance,
  saveProjectAcceptance,
  type DeliveryOrgIndex,
  type FieldSurveyRecord,
  type PointAcceptanceRecord,
  type ProjectAcceptanceRecord,
  type TaggedPhoto,
} from "@radar/setup/api/delivery";
import {
  DELIVERY_OSS_FOLDERS,
  uploadOssBlob,
  type OssFolderSpec,
} from "@radar/setup/api/oss";
import { invalidateDeliveryIndex } from "../cache/dataCache";
import {
  getDefaultOfflineStore,
  type DraftPhotoItem,
  type DraftSignatureSlot,
  type OfflineBlobEntry,
  type OfflineDeliveryDraft,
  type OfflineDraftKind,
  type OfflineDraftStatus,
  type OfflineStoreAdapter,
  type PointAcceptanceDraftPayload,
  type ProjectAcceptanceDraftPayload,
  type SurveyDraftPayload,
} from "./offlineStore";

export interface SyncProgressInfo {
  draftId: string;
  title: string;
  stage: "uploading_media" | "saving_record" | "done" | "error";
  mediaDone: number;
  mediaTotal: number;
  message: string;
}

export interface SyncDraftResult {
  draftId: string;
  kind: OfflineDraftKind;
  recordId: string;
  archiveNo: string;
  index: DeliveryOrgIndex;
}

export interface FlushQueueResult {
  synced: number;
  failed: number;
  skipped: number;
  errors: Array<{ draftId: string; title: string; error: string }>;
}

export interface DeliverySyncDeps {
  store: OfflineStoreAdapter;
  getSession: () => Session | null;
  uploadBlob: (blob: Blob, fileName: string, folder: OssFolderSpec) => Promise<string>;
  saveSurvey: (rec: FieldSurveyRecord) => Promise<{ record: FieldSurveyRecord; index: DeliveryOrgIndex }>;
  savePoint: (rec: PointAcceptanceRecord) => Promise<{ record: PointAcceptanceRecord; index: DeliveryOrgIndex }>;
  saveProject: (rec: ProjectAcceptanceRecord) => Promise<{ record: ProjectAcceptanceRecord; index: DeliveryOrgIndex }>;
  onIndexMutated?: (orgId: string) => void;
}

const changeListeners = new Set<() => void>();

export function subscribeDeliveryChanges(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => {
    changeListeners.delete(fn);
  };
}

export function emitDeliveryChanged(): void {
  for (const fn of changeListeners) {
    try {
      fn();
    } catch {
      /* 忽略监听异常 */
    }
  }
}

const defaultDeps: DeliverySyncDeps = {
  store: getDefaultOfflineStore(),
  getSession: () => session.get(),
  uploadBlob: uploadOssBlob,
  saveSurvey: saveFieldSurvey,
  savePoint: savePointAcceptance,
  saveProject: saveProjectAcceptance,
  onIndexMutated: (orgId) => invalidateDeliveryIndex(orgId),
};

function folderForKind(kind: OfflineDraftKind): OssFolderSpec {
  if (kind === "survey") return DELIVERY_OSS_FOLDERS.survey;
  if (kind === "point_acceptance") return DELIVERY_OSS_FOLDERS.point;
  return DELIVERY_OSS_FOLDERS.project;
}

function countPendingBlobs(draft: OfflineDeliveryDraft): number {
  let n = 0;
  for (const p of draft.payload.photos) {
    if (!p.fileId && p.localBlobId) n++;
  }
  if ("surveyorSignature" in draft.payload) {
    if (draft.payload.surveyorSignature && !draft.payload.surveyorSignature.fileId && draft.payload.surveyorSignature.localBlobId) n++;
  }
  if ("installerSignature" in draft.payload) {
    if (draft.payload.installerSignature && !draft.payload.installerSignature.fileId && draft.payload.installerSignature.localBlobId) n++;
  }
  if (draft.payload.customerSignature && !draft.payload.customerSignature.fileId && draft.payload.customerSignature.localBlobId) n++;
  return n;
}

async function resolveBlobToFileId(
  blobId: string,
  folder: OssFolderSpec,
  deps: DeliverySyncDeps,
): Promise<string> {
  const entry = await deps.store.getBlob(blobId);
  if (!entry) throw new Error("本地缓存图片已失效，请重新拍摄或选择");
  if (entry.uploadedFileId) return entry.uploadedFileId;
  const fileId = await deps.uploadBlob(entry.blob, entry.fileName, folder);
  await deps.store.markBlobUploaded(blobId, fileId);
  return fileId;
}

async function resolveMediaSlots(
  draft: OfflineDeliveryDraft,
  deps: DeliverySyncDeps,
  onProgress?: (p: SyncProgressInfo) => void,
): Promise<OfflineDeliveryDraft> {
  const folder = folderForKind(draft.kind);
  const total = countPendingBlobs(draft);
  let done = 0;

  const updatedPhotos: DraftPhotoItem[] = [];
  let working: OfflineDeliveryDraft = {
    ...draft,
    payload: { ...draft.payload, photos: [...draft.payload.photos] } as OfflineDeliveryDraft["payload"],
  };

  for (const photo of working.payload.photos) {
    if (photo.fileId || !photo.localBlobId) {
      updatedPhotos.push(photo);
      continue;
    }
    onProgress?.({
      draftId: draft.id,
      title: draft.title,
      stage: "uploading_media",
      mediaDone: done,
      mediaTotal: total,
      message: `正在上传照片 (${done + 1}/${Math.max(1, total)})…`,
    });
    const fileId = await resolveBlobToFileId(photo.localBlobId, folder, deps);
    done++;
    const resolvedPhoto: DraftPhotoItem = { ...photo, fileId };
    updatedPhotos.push(resolvedPhoto);
    working = {
      ...working,
      payload: {
        ...working.payload,
        photos: [...updatedPhotos, ...working.payload.photos.slice(updatedPhotos.length)],
      } as OfflineDeliveryDraft["payload"],
      updatedAt: new Date().toISOString(),
    };
    await deps.store.saveDraft(working);
  }

  async function resolveSig(
    slot: DraftSignatureSlot | undefined,
    label: string,
  ): Promise<DraftSignatureSlot | undefined> {
    if (!slot || slot.fileId || !slot.localBlobId) return slot;
    onProgress?.({
      draftId: draft.id,
      title: draft.title,
      stage: "uploading_media",
      mediaDone: done,
      mediaTotal: total,
      message: `正在上传${label} (${done + 1}/${Math.max(1, total)})…`,
    });
    const fileId = await resolveBlobToFileId(slot.localBlobId, folder, deps);
    done++;
    return { ...slot, fileId };
  }

  if (working.kind === "survey") {
    const p = working.payload as SurveyDraftPayload;
    const surveyorSignature = await resolveSig(p.surveyorSignature, "勘察人签名");
    const customerSignature = await resolveSig(p.customerSignature, "客户签名");
    working = {
      ...working,
      payload: { ...p, photos: updatedPhotos, surveyorSignature, customerSignature },
      updatedAt: new Date().toISOString(),
    };
  } else if (working.kind === "point_acceptance") {
    const p = working.payload as PointAcceptanceDraftPayload;
    const installerSignature = await resolveSig(p.installerSignature, "实施人员签名");
    const customerSignature = await resolveSig(p.customerSignature, "客户签名");
    working = {
      ...working,
      payload: { ...p, photos: updatedPhotos, installerSignature, customerSignature },
      updatedAt: new Date().toISOString(),
    };
  } else {
    const p = working.payload as ProjectAcceptanceDraftPayload;
    const installerSignature = await resolveSig(p.installerSignature, "实施负责人签名");
    const customerSignature = await resolveSig(p.customerSignature, "客户代表签名");
    working = {
      ...working,
      payload: { ...p, photos: updatedPhotos, installerSignature, customerSignature },
      updatedAt: new Date().toISOString(),
    };
  }

  await deps.store.saveDraft(working);
  return working;
}

function finalizeTaggedPhotos(items: DraftPhotoItem[]): TaggedPhoto[] {
  return items
    .filter((p): p is DraftPhotoItem & { fileId: string } => !!p.fileId)
    .map((p) => ({
      id: p.id,
      fileId: p.fileId,
      category: p.category,
      caption: p.caption,
      width: p.width,
      height: p.height,
      takenAt: p.takenAt,
    }));
}

export function createDeliverySyncEngine(customDeps?: Partial<DeliverySyncDeps>) {
  const deps: DeliverySyncDeps = { ...defaultDeps, ...customDeps };

  function currentScope(): { server: string; orgId: string; orgName: string } {
    const cur = deps.getSession();
    if (!cur) throw new Error("请先登录业务平台账号");
    return { server: cur.server, orgId: cur.orgId, orgName: cur.orgName };
  }

  async function saveLocalDraft(
    draft: Omit<OfflineDeliveryDraft, "server" | "orgId" | "orgName" | "createdAt" | "updatedAt"> & {
      createdAt?: string;
    },
    newBlobs: OfflineBlobEntry[] = [],
  ): Promise<OfflineDeliveryDraft> {
    const scope = currentScope();
    const nowIso = new Date().toISOString();
    const existing = await deps.store.getDraft(draft.id);
    const full: OfflineDeliveryDraft = {
      ...draft,
      server: existing?.server ?? scope.server,
      orgId: existing?.orgId ?? scope.orgId,
      orgName: existing?.orgName ?? scope.orgName,
      createdAt: draft.createdAt ?? existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    await deps.store.saveDraft(full, newBlobs);
    emitDeliveryChanged();
    return full;
  }

  async function syncDraftById(
    draftId: string,
    onProgress?: (p: SyncProgressInfo) => void,
  ): Promise<SyncDraftResult> {
    const scope = currentScope();
    const draft = await deps.store.getDraft(draftId);
    if (!draft) throw new Error("离线草稿不存在或已同步");
    if (draft.server !== scope.server || draft.orgId !== scope.orgId) {
      throw new Error(`该离线记录属于机构「${draft.orgName}」，请切换回原机构后再回传`);
    }

    const syncingDraft: OfflineDeliveryDraft = {
      ...draft,
      status: "syncing",
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    };
    await deps.store.saveDraft(syncingDraft);

    try {
      const resolved = await resolveMediaSlots(syncingDraft, deps, onProgress);
      const totalMedia = resolved.payload.photos.length;
      onProgress?.({
        draftId: draft.id,
        title: draft.title,
        stage: "saving_record",
        mediaDone: totalMedia,
        mediaTotal: totalMedia,
        message: "正在写入业务平台档案索引…",
      });

      let recordId = "";
      let archiveNo = "";
      let index: DeliveryOrgIndex;

      if (resolved.kind === "survey") {
        const p = resolved.payload as SurveyDraftPayload;
        const { surveyorSignature, customerSignature, photos, ...rest } = p;
        const rec: FieldSurveyRecord = {
          ...rest,
          schemaVersion: DELIVERY_SCHEMA_VERSION,
          photos: finalizeTaggedPhotos(photos),
          surveyorSignatureFileId: surveyorSignature?.fileId,
          customerSignatureFileId: customerSignature?.fileId,
        };
        const saved = await deps.saveSurvey(rec);
        recordId = saved.record.id;
        archiveNo = saved.record.recordNo;
        index = saved.index;
      } else if (resolved.kind === "point_acceptance") {
        const p = resolved.payload as PointAcceptanceDraftPayload;
        const { installerSignature, customerSignature, photos, ...rest } = p;
        const rec: PointAcceptanceRecord = {
          ...rest,
          schemaVersion: DELIVERY_SCHEMA_VERSION,
          photos: finalizeTaggedPhotos(photos),
          installerSignatureFileId: installerSignature?.fileId,
          customerSignatureFileId: customerSignature?.fileId,
        };
        const saved = await deps.savePoint(rec);
        recordId = saved.record.id;
        archiveNo = saved.record.reportNo;
        index = saved.index;
      } else {
        const p = resolved.payload as ProjectAcceptanceDraftPayload;
        const { installerSignature, customerSignature, photos, ...rest } = p;
        const rec: ProjectAcceptanceRecord = {
          ...rest,
          schemaVersion: DELIVERY_SCHEMA_VERSION,
          photos: finalizeTaggedPhotos(photos),
          installerSignatureFileId: installerSignature?.fileId,
          customerSignatureFileId: customerSignature?.fileId,
        };
        const saved = await deps.saveProject(rec);
        recordId = saved.record.id;
        archiveNo = saved.record.reportNo;
        index = saved.index;
      }

      await deps.store.deleteDraft(draft.id);
      deps.onIndexMutated?.(scope.orgId);
      emitDeliveryChanged();

      onProgress?.({
        draftId: draft.id,
        title: draft.title,
        stage: "done",
        mediaDone: totalMedia,
        mediaTotal: totalMedia,
        message: `已归档 ${archiveNo}`,
      });

      return { draftId: draft.id, kind: resolved.kind, recordId, archiveNo, index };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const latest = (await deps.store.getDraft(draftId)) ?? syncingDraft;
      await deps.store.saveDraft({
        ...latest,
        status: "error",
        lastError: msg,
        updatedAt: new Date().toISOString(),
      });
      emitDeliveryChanged();
      onProgress?.({
        draftId: draft.id,
        title: draft.title,
        stage: "error",
        mediaDone: 0,
        mediaTotal: 0,
        message: msg,
      });
      throw new Error(msg);
    }
  }

  /**
   * 统一提交入口：
   * - mode="draft"：仅保存本地草稿（不自动同步）；
   * - mode="queue"：加入待回传队列；
   * - mode="submit"：先落盘防丢再立即回传，失败则自动保留在待回传队列中供重试。
   */
  async function persistAndMaybeSync(
    draftInput: Omit<OfflineDeliveryDraft, "server" | "orgId" | "orgName" | "status" | "createdAt" | "updatedAt"> & {
      createdAt?: string;
    },
    newBlobs: OfflineBlobEntry[],
    mode: "draft" | "queue" | "submit",
    onProgress?: (p: SyncProgressInfo) => void,
  ): Promise<{ synced: true; result: SyncDraftResult } | { synced: false; draft: OfflineDeliveryDraft; error?: string }> {
    const status: OfflineDraftStatus = mode === "draft" ? "draft" : "queued";
    const saved = await saveLocalDraft({ ...draftInput, status, lastError: undefined }, newBlobs);
    if (mode !== "submit") {
      return { synced: false, draft: saved };
    }
    try {
      const result = await syncDraftById(saved.id, onProgress);
      return { synced: true, result };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const failedDraft = (await deps.store.getDraft(saved.id)) ?? { ...saved, status: "error", lastError: msg };
      return { synced: false, draft: failedDraft, error: msg };
    }
  }

  async function listCurrentOrgDrafts(): Promise<OfflineDeliveryDraft[]> {
    const cur = deps.getSession();
    if (!cur) return [];
    return deps.store.listDrafts({ server: cur.server, orgId: cur.orgId });
  }

  async function deleteLocalDraft(draftId: string): Promise<void> {
    await deps.store.deleteDraft(draftId);
    emitDeliveryChanged();
  }

  /** 批量回传当前机构下所有 queued / error 状态档案（draft 草稿不自动发送） */
  async function flushCurrentOrgQueue(
    onProgress?: (p: SyncProgressInfo) => void,
  ): Promise<FlushQueueResult> {
    const cur = deps.getSession();
    if (!cur) return { synced: 0, failed: 0, skipped: 0, errors: [] };
    const all = await deps.store.listDrafts({ server: cur.server, orgId: cur.orgId });
    const pending = all
      .filter((d) => d.status === "queued" || d.status === "error")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const skipped = all.length - pending.length;

    let synced = 0;
    let failed = 0;
    const errors: FlushQueueResult["errors"] = [];

    for (const item of pending) {
      try {
        await syncDraftById(item.id, onProgress);
        synced++;
      } catch (e) {
        failed++;
        errors.push({
          draftId: item.id,
          title: item.title,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return { synced, failed, skipped, errors };
  }

  return {
    saveLocalDraft,
    syncDraftById,
    persistAndMaybeSync,
    listCurrentOrgDrafts,
    deleteLocalDraft,
    flushCurrentOrgQueue,
  };
}

export const deliverySync = createDeliverySyncEngine();

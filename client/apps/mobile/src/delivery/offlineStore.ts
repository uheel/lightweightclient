import type {
  FieldSurveyRecord,
  PointAcceptanceRecord,
  ProjectAcceptanceRecord,
} from "@radar/setup/api/delivery";

export type OfflineDraftKind = "survey" | "point_acceptance" | "project_acceptance";
export type OfflineDraftStatus = "draft" | "queued" | "syncing" | "error";

export interface DraftPhotoItem {
  id: string;
  category: string;
  caption?: string;
  takenAt: string;
  width?: number;
  height?: number;
  /** 已上传至业务平台 OSS 的文件 ID */
  fileId?: string;
  /** 尚未上传时对应的本地 IndexedDB Blob ID */
  localBlobId?: string;
}

export interface DraftSignatureSlot {
  fileId?: string;
  localBlobId?: string;
}

export type SurveyDraftPayload = Omit<
  FieldSurveyRecord,
  "photos" | "surveyorSignatureFileId" | "customerSignatureFileId"
> & {
  photos: DraftPhotoItem[];
  surveyorSignature?: DraftSignatureSlot;
  customerSignature?: DraftSignatureSlot;
};

export type PointAcceptanceDraftPayload = Omit<
  PointAcceptanceRecord,
  "photos" | "installerSignatureFileId" | "customerSignatureFileId"
> & {
  photos: DraftPhotoItem[];
  installerSignature?: DraftSignatureSlot;
  customerSignature?: DraftSignatureSlot;
};

export type ProjectAcceptanceDraftPayload = Omit<
  ProjectAcceptanceRecord,
  "photos" | "installerSignatureFileId" | "customerSignatureFileId"
> & {
  photos: DraftPhotoItem[];
  installerSignature?: DraftSignatureSlot;
  customerSignature?: DraftSignatureSlot;
};

export type OfflineDraftPayload =
  | SurveyDraftPayload
  | PointAcceptanceDraftPayload
  | ProjectAcceptanceDraftPayload;

export interface OfflineDeliveryDraft {
  id: string;
  kind: OfflineDraftKind;
  server: string;
  orgId: string;
  orgName: string;
  projectId?: string;
  targetKey: string;
  title: string;
  subtitle: string;
  status: OfflineDraftStatus;
  lastError?: string;
  payload: OfflineDraftPayload;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineBlobEntry {
  id: string;
  draftId: string;
  blob: Blob;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  /** 断点续传标记：单张上传成功后立刻写入，避免整单重试时重复上传 */
  uploadedFileId?: string;
  createdAt: string;
}

export interface OfflineStoreAdapter {
  listDrafts(scope?: { server: string; orgId: string }): Promise<OfflineDeliveryDraft[]>;
  getDraft(id: string): Promise<OfflineDeliveryDraft | undefined>;
  saveDraft(draft: OfflineDeliveryDraft, blobs?: OfflineBlobEntry[]): Promise<void>;
  deleteDraft(id: string): Promise<void>;
  getBlob(blobId: string): Promise<OfflineBlobEntry | undefined>;
  markBlobUploaded(blobId: string, fileId: string): Promise<void>;
  listBlobsForDraft(draftId: string): Promise<OfflineBlobEntry[]>;
}

const DB_NAME = "rc_delivery_offline_v1";
const DB_VERSION = 1;
const STORE_DRAFTS = "drafts";
const STORE_BLOBS = "blobs";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
        const drafts = db.createObjectStore(STORE_DRAFTS, { keyPath: "id" });
        drafts.createIndex("by_org", ["server", "orgId"], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        const blobs = db.createObjectStore(STORE_BLOBS, { keyPath: "id" });
        blobs.createIndex("by_draft", "draftId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("无法打开本地离线数据库"));
    };
  });
  return dbPromise;
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("离线数据读写失败"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("离线事务已中止"));
    tx.onerror = () => reject(tx.error ?? new Error("离线事务执行失败"));
  });
}

function collectReferencedBlobIds(payload: OfflineDraftPayload): Set<string> {
  const ids = new Set<string>();
  for (const p of payload.photos) {
    if (p.localBlobId) ids.add(p.localBlobId);
  }
  if ("surveyorSignature" in payload && payload.surveyorSignature?.localBlobId) {
    ids.add(payload.surveyorSignature.localBlobId);
  }
  if ("installerSignature" in payload && payload.installerSignature?.localBlobId) {
    ids.add(payload.installerSignature.localBlobId);
  }
  if (payload.customerSignature?.localBlobId) {
    ids.add(payload.customerSignature.localBlobId);
  }
  return ids;
}

function createIndexedDbAdapter(): OfflineStoreAdapter {
  return {
    async listDrafts(scope) {
      const db = await openDb();
      const tx = db.transaction(STORE_DRAFTS, "readonly");
      const store = tx.objectStore(STORE_DRAFTS);
      const list = scope
        ? ((await reqPromise(store.index("by_org").getAll(IDBKeyRange.only([scope.server, scope.orgId])))) as OfflineDeliveryDraft[])
        : ((await reqPromise(store.getAll())) as OfflineDeliveryDraft[]);
      return list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async getDraft(id) {
      const db = await openDb();
      const tx = db.transaction(STORE_DRAFTS, "readonly");
      return (await reqPromise(tx.objectStore(STORE_DRAFTS).get(id))) as OfflineDeliveryDraft | undefined;
    },

    async saveDraft(draft, blobs = []) {
      const db = await openDb();
      const tx = db.transaction([STORE_DRAFTS, STORE_BLOBS], "readwrite");
      const draftStore = tx.objectStore(STORE_DRAFTS);
      const blobStore = tx.objectStore(STORE_BLOBS);

      draftStore.put(draft);
      for (const b of blobs) {
        blobStore.put(b);
      }

      // 清理本草稿已移除的孤儿 Blob，避免占用存储空间
      const keep = collectReferencedBlobIds(draft.payload);
      const existing = (await reqPromise(
        blobStore.index("by_draft").getAll(IDBKeyRange.only(draft.id)),
      )) as OfflineBlobEntry[];
      for (const entry of existing) {
        if (!keep.has(entry.id)) {
          blobStore.delete(entry.id);
        }
      }
      await txDone(tx);
    },

    async deleteDraft(id) {
      const db = await openDb();
      const tx = db.transaction([STORE_DRAFTS, STORE_BLOBS], "readwrite");
      const draftStore = tx.objectStore(STORE_DRAFTS);
      const blobStore = tx.objectStore(STORE_BLOBS);
      draftStore.delete(id);
      const existing = (await reqPromise(
        blobStore.index("by_draft").getAll(IDBKeyRange.only(id)),
      )) as OfflineBlobEntry[];
      for (const entry of existing) {
        blobStore.delete(entry.id);
      }
      await txDone(tx);
    },

    async getBlob(blobId) {
      const db = await openDb();
      const tx = db.transaction(STORE_BLOBS, "readonly");
      return (await reqPromise(tx.objectStore(STORE_BLOBS).get(blobId))) as OfflineBlobEntry | undefined;
    },

    async markBlobUploaded(blobId, fileId) {
      const db = await openDb();
      const tx = db.transaction(STORE_BLOBS, "readwrite");
      const store = tx.objectStore(STORE_BLOBS);
      const existing = (await reqPromise(store.get(blobId))) as OfflineBlobEntry | undefined;
      if (existing) {
        store.put({ ...existing, uploadedFileId: fileId });
      }
      await txDone(tx);
    },

    async listBlobsForDraft(draftId) {
      const db = await openDb();
      const tx = db.transaction(STORE_BLOBS, "readonly");
      return (await reqPromise(
        tx.objectStore(STORE_BLOBS).index("by_draft").getAll(IDBKeyRange.only(draftId)),
      )) as OfflineBlobEntry[];
    },
  };
}

/** 内存适配层（供非 IndexedDB 环境与单元测试使用） */
export function createMemoryOfflineStore(): OfflineStoreAdapter {
  const drafts = new Map<string, OfflineDeliveryDraft>();
  const blobs = new Map<string, OfflineBlobEntry>();
  return {
    async listDrafts(scope) {
      const all = [...drafts.values()].filter(
        (d) => !scope || (d.server === scope.server && d.orgId === scope.orgId),
      );
      return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async getDraft(id) {
      return drafts.get(id);
    },
    async saveDraft(draft, newBlobs = []) {
      drafts.set(draft.id, draft);
      for (const b of newBlobs) blobs.set(b.id, b);
      const keep = collectReferencedBlobIds(draft.payload);
      for (const [bid, entry] of [...blobs.entries()]) {
        if (entry.draftId === draft.id && !keep.has(bid)) {
          blobs.delete(bid);
        }
      }
    },
    async deleteDraft(id) {
      drafts.delete(id);
      for (const [bid, entry] of [...blobs.entries()]) {
        if (entry.draftId === id) blobs.delete(bid);
      }
    },
    async getBlob(blobId) {
      return blobs.get(blobId);
    },
    async markBlobUploaded(blobId, fileId) {
      const cur = blobs.get(blobId);
      if (cur) blobs.set(blobId, { ...cur, uploadedFileId: fileId });
    },
    async listBlobsForDraft(draftId) {
      return [...blobs.values()].filter((b) => b.draftId === draftId);
    },
  };
}

const defaultAdapter: OfflineStoreAdapter =
  typeof indexedDB !== "undefined" ? createIndexedDbAdapter() : createMemoryOfflineStore();

export function getDefaultOfflineStore(): OfflineStoreAdapter {
  return defaultAdapter;
}

export function createOfflineBlobEntry(
  draftId: string,
  blob: Blob,
  fileName: string,
  id?: string,
): OfflineBlobEntry {
  return {
    id: id || `blob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    draftId,
    blob,
    mimeType: blob.type || "image/jpeg",
    fileName,
    sizeBytes: blob.size,
    createdAt: new Date().toISOString(),
  };
}

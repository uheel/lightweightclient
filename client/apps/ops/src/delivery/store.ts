import { useCallback, useEffect, useSyncExternalStore } from "react";
import { fetchAssetBytes, isAbortError, session } from "@radar/core";
import {
  emptyDeliveryIndex,
  getDeliveryIndex,
  getFieldSurvey,
  getPointAcceptance,
  getProjectAcceptance,
  type DeliveryOrgIndex,
  type FieldSurveyRecord,
  type PointAcceptanceRecord,
  type ProjectAcceptanceRecord,
} from "@radar/setup/api/delivery";
import { clearOssFolderCache } from "@radar/setup/api/oss";
import { saveBlob } from "../members/xlsx";
import { sanitizeFileName } from "./labels";

/**
 * 桌面运维端「实施验收」机构级共享缓存与静默同步层：
 * - 按 `${server}|${orgId}` 严格隔离，切换机构或登出时自动重置；
 * - 供「实施验收」模块、「设备管理」详情页与「工作台」共享同一份索引，避免重复请求 `/sapi/setting`；
 * - 分片详情按 `updatedAt` 校验有效性，手机端覆盖修改同一条记录后自动失效并拉取最新版。
 */

export interface DeliveryStoreState {
  scopeKey: string;
  index: DeliveryOrgIndex;
  loaded: boolean;
  loading: boolean;
  syncing: boolean;
  syncedAt?: number;
  error?: string;
}

function currentScopeKey(): string {
  const s = session.get();
  return s ? `${s.server}|${s.orgId}` : "";
}

function makeInitialState(scopeKey: string): DeliveryStoreState {
  return {
    scopeKey,
    index: emptyDeliveryIndex(),
    loaded: false,
    loading: false,
    syncing: false,
  };
}

let state: DeliveryStoreState = makeInitialState(currentScopeKey());
let inflight: Promise<DeliveryOrgIndex> | null = null;
let inflightScope = "";
const listeners = new Set<() => void>();

const detailCache = new Map<string, { updatedAt: string; data: FieldSurveyRecord | PointAcceptanceRecord | ProjectAcceptanceRecord }>();
const dataUrlCache = new Map<string, string>();
const DATA_URL_MAX = 80;

function emit() {
  listeners.forEach((fn) => fn());
}

function resetIfScopeChanged() {
  const key = currentScopeKey();
  if (key === state.scopeKey) return;
  state = makeInitialState(key);
  inflight = null;
  inflightScope = "";
  detailCache.clear();
  dataUrlCache.clear();
  clearOssFolderCache();
  emit();
}

session.subscribe(() => {
  resetIfScopeChanged();
});

export function getDeliveryStoreState(): DeliveryStoreState {
  resetIfScopeChanged();
  return state;
}

export function subscribeDeliveryStore(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 拉取当前机构的交付档案索引（并发自动合并）。
 * - `minGapMs`：静默同步的最小冷却时间（例如切回标签 3s、切回窗口 5s），避免频繁重复拉取；
 * - `quiet`：静默同步不触发首屏 loading 骨架。
 */
export async function refreshDeliveryIndex(opts?: {
  force?: boolean;
  quiet?: boolean;
  minGapMs?: number;
}): Promise<DeliveryOrgIndex> {
  resetIfScopeChanged();
  const scope = state.scopeKey;
  if (!scope) return emptyDeliveryIndex();

  if (!opts?.force && state.loaded && opts?.minGapMs && state.syncedAt && Date.now() - state.syncedAt < opts.minGapMs) {
    return state.index;
  }
  if (inflight && inflightScope === scope) return inflight;

  const isFirst = !state.loaded && !opts?.quiet;
  state = { ...state, loading: isFirst, syncing: true, error: undefined };
  emit();

  const p = getDeliveryIndex({ priority: isFirst ? "high" : "normal" })
    .then((idx) => {
      if (state.scopeKey !== scope) return idx;
      state = {
        ...state,
        index: idx,
        loaded: true,
        loading: false,
        syncing: false,
        syncedAt: Date.now(),
        error: undefined,
      };
      emit();
      return idx;
    })
    .catch((e) => {
      if (state.scopeKey === scope && !isAbortError(e)) {
        state = {
          ...state,
          loading: false,
          syncing: false,
          error: e instanceof Error ? e.message : String(e),
        };
        emit();
      }
      throw e;
    })
    .finally(() => {
      if (inflight === p) {
        inflight = null;
        inflightScope = "";
      }
    });

  inflight = p;
  inflightScope = scope;
  return p;
}

/** 本地写操作（建项目、删记录）完成后立即广播最新索引并清理失效详情缓存 */
export function commitDeliveryIndex(next: DeliveryOrgIndex): void {
  resetIfScopeChanged();
  if (!state.scopeKey) return;
  state = {
    ...state,
    index: next,
    loaded: true,
    loading: false,
    syncing: false,
    syncedAt: Date.now(),
    error: undefined,
  };
  const validSurveyIds = new Set(next.surveys.map((x) => `survey:${x.id}`));
  const validPointIds = new Set(next.pointAcceptances.map((x) => `point:${x.id}`));
  const validProjAccIds = new Set(next.projectAcceptances.map((x) => `project:${x.projectId}`));
  for (const k of [...detailCache.keys()]) {
    if (!validSurveyIds.has(k) && !validPointIds.has(k) && !validProjAccIds.has(k)) {
      detailCache.delete(k);
    }
  }
  emit();
}

export function useDeliveryIndex(opts?: { autoLoad?: boolean }) {
  const snap = useSyncExternalStore(subscribeDeliveryStore, getDeliveryStoreState);
  const autoLoad = opts?.autoLoad ?? true;

  useEffect(() => {
    if (autoLoad && snap.scopeKey && !snap.loaded && !snap.syncing) {
      refreshDeliveryIndex({ quiet: false }).catch(() => {});
    }
  }, [autoLoad, snap.scopeKey, snap.loaded, snap.syncing]);

  const refresh = useCallback(
    (refreshOpts?: { force?: boolean; quiet?: boolean; minGapMs?: number }) =>
      refreshDeliveryIndex(refreshOpts),
    [],
  );

  return { ...snap, refresh };
}

// ---------- 分片详情缓存 ----------

export async function loadFieldSurveyCached(
  id: string,
  expectedUpdatedAt?: string,
  force = false,
): Promise<FieldSurveyRecord | undefined> {
  resetIfScopeChanged();
  const key = `survey:${id}`;
  const hit = detailCache.get(key);
  if (!force && hit && (!expectedUpdatedAt || hit.updatedAt === expectedUpdatedAt)) {
    return hit.data as FieldSurveyRecord;
  }
  const rec = await getFieldSurvey(id);
  if (rec) detailCache.set(key, { updatedAt: rec.updatedAt, data: rec });
  else detailCache.delete(key);
  return rec;
}

export async function loadPointAcceptanceCached(
  id: string,
  expectedUpdatedAt?: string,
  force = false,
): Promise<PointAcceptanceRecord | undefined> {
  resetIfScopeChanged();
  const key = `point:${id}`;
  const hit = detailCache.get(key);
  if (!force && hit && (!expectedUpdatedAt || hit.updatedAt === expectedUpdatedAt)) {
    return hit.data as PointAcceptanceRecord;
  }
  const rec = await getPointAcceptance(id);
  if (rec) detailCache.set(key, { updatedAt: rec.updatedAt, data: rec });
  else detailCache.delete(key);
  return rec;
}

export async function loadProjectAcceptanceCached(
  projectId: string,
  expectedUpdatedAt?: string,
  force = false,
): Promise<ProjectAcceptanceRecord | undefined> {
  resetIfScopeChanged();
  const key = `project:${projectId}`;
  const hit = detailCache.get(key);
  if (!force && hit && (!expectedUpdatedAt || hit.updatedAt === expectedUpdatedAt)) {
    return hit.data as ProjectAcceptanceRecord;
  }
  const rec = await getProjectAcceptance(projectId);
  if (rec) detailCache.set(key, { updatedAt: rec.updatedAt, data: rec });
  else detailCache.delete(key);
  return rec;
}

// ---------- OSS 图片二进制读取、Data URL 缓存与原图下载 ----------

export function detectImageMime(bytes: Uint8Array): { mime: string; ext: string } {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mime: "image/png", ext: "png" };
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { mime: "image/gif", ext: "gif" };
  }
  return { mime: "image/jpeg", ext: "jpg" };
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** 读取 OSS 图片并转为 Data URL（用于 PDF 导出规避 Tauri WebView 跨域画布污染） */
export async function fetchOssDataUrl(fileId: string, w?: number): Promise<string> {
  resetIfScopeChanged();
  const key = `${fileId}|${w ?? 0}`;
  const hit = dataUrlCache.get(key);
  if (hit) return hit;

  const bytes = await fetchAssetBytes(`/sapi/oss/${fileId}${w ? `?w=${w}` : ""}`);
  const { mime } = detectImageMime(bytes);
  const url = `data:${mime};base64,${bytesToBase64(bytes)}`;
  if (dataUrlCache.size >= DATA_URL_MAX) {
    const first = dataUrlCache.keys().next().value;
    if (first !== undefined) dataUrlCache.delete(first);
  }
  dataUrlCache.set(key, url);
  return url;
}

/** 下载 OSS 原图到本地（绕过跨域 <a download> 失效问题） */
export async function downloadOssImage(fileId: string, baseName: string): Promise<void> {
  const bytes = await fetchAssetBytes(`/sapi/oss/${fileId}`);
  const { mime, ext } = detectImageMime(bytes);
  const safe = sanitizeFileName(baseName);
  const fileName = /\.(jpg|jpeg|png|webp|gif)$/i.test(safe) ? safe : `${safe}.${ext}`;
  saveBlob(new Blob([bytes as BlobPart], { type: mime }), fileName);
}

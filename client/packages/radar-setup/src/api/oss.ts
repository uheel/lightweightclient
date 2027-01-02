import { api, assetUrl, session } from "@radar/core/runtime";

/**
 * 业务平台文件管理（/sapi/oss/*）封装。
 * 按当前机构隔离（filter[platform]=false），通过 serviceKey 定位目录，
 * 上传返回 32 位十六进制文件 ID。
 */

export interface OssFolderSpec {
  serviceKey: string;
  folderName: string;
  parent?: OssFolderSpec;
}

export const DELIVERY_OSS_ROOT: OssFolderSpec = {
  serviceKey: "ops-delivery",
  folderName: "现场实施档案",
};

export const DELIVERY_OSS_FOLDERS = {
  survey: {
    serviceKey: "ops-delivery-survey",
    folderName: "现场勘察照片",
    parent: DELIVERY_OSS_ROOT,
  },
  point: {
    serviceKey: "ops-delivery-point",
    folderName: "点位验收附件",
    parent: DELIVERY_OSS_ROOT,
  },
  project: {
    serviceKey: "ops-delivery-project",
    folderName: "项目验收归档",
    parent: DELIVERY_OSS_ROOT,
  },
} as const satisfies Record<string, OssFolderSpec>;

interface OssItem {
  id: string;
  osName: string;
  /** 1 文件夹，2 文件 */
  osType: number;
  serviceKey?: string;
  createdAt?: string;
}

const folderCache = new Map<string, Promise<string>>();

function cacheKey(serviceKey: string): string {
  const s = session.get();
  return `${s?.server ?? ""}|${s?.orgId ?? ""}|${serviceKey}`;
}

export function clearOssFolderCache(): void {
  folderCache.clear();
}

async function resolveFolder(spec: OssFolderSpec): Promise<string> {
  const parentFolderId = spec.parent ? await ensureOssFolder(spec.parent) : undefined;
  const filter: Record<string, string | boolean> = { platform: false };
  if (parentFolderId) filter.folderId = parentFolderId;

  const list = (
    await api.getAll<OssItem>("/sapi/oss/pages", {
      filter,
      pageSize: 200,
      max: 2000,
      priority: "high",
    })
  ).data ?? [];

  const hit = list
    .filter((x) => x.osType === 1 && x.serviceKey === spec.serviceKey)
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))[0];
  if (hit) return hit.id;

  const created = await api.post<string>(
    "/sapi/oss/folder",
    {
      ...(parentFolderId ? { parentFolderId } : {}),
      osName: spec.folderName,
      serviceKey: spec.serviceKey,
    },
    { priority: "high" },
  );
  if (!created.data) throw new Error(`创建文件目录「${spec.folderName}」失败`);
  return created.data;
}

/** 按 serviceKey 获取或创建机构私有 OSS 目录并缓存 ID */
export function ensureOssFolder(spec: OssFolderSpec): Promise<string> {
  const key = cacheKey(spec.serviceKey);
  let pending = folderCache.get(key);
  if (!pending) {
    pending = resolveFolder(spec);
    folderCache.set(key, pending);
    pending.catch(() => folderCache.delete(key));
  }
  return pending;
}

function invalidateFolderTree(spec: OssFolderSpec): void {
  folderCache.delete(cacheKey(spec.serviceKey));
  if (spec.parent) invalidateFolderTree(spec.parent);
}

/** 上传二进制文件至指定 OSS 目录，返回 32 位文件 ID（缓存目录被外部删除时自动重建并重试一次） */
export async function uploadOssBlob(
  blob: Blob,
  asciiFileName: string,
  spec: OssFolderSpec,
): Promise<string> {
  const send = async () => {
    const fd = new FormData();
    fd.append("file", blob, asciiFileName);
    fd.append("folderId", await ensureOssFolder(spec));
    const res = await api.upload<string>("/sapi/oss/upload", fd, { priority: "high", timeoutMs: 60_000 });
    if (!res.data) throw new Error("文件上传未返回文件 ID");
    return res.data;
  };
  try {
    return await send();
  } catch {
    invalidateFolderTree(spec);
    return send();
  }
}

/** 删除 OSS 文件；文件不存在时静默忽略 */
export async function deleteOssFile(fileId: string): Promise<void> {
  if (!fileId) return;
  await api.del("/sapi/oss", { params: { id: fileId } }).catch(() => {});
}

/** 构造 OSS 图片/文件访问地址（w 用于服务端按宽缩图） */
export function ossFileUrl(fileId: string, w?: number): string {
  return assetUrl(`/sapi/oss/${fileId}${w ? `?w=${w}` : ""}`);
}

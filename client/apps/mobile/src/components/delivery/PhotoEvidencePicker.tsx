import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Camera, ImagePlus, ShieldAlert, Trash2, X } from "lucide-react";
import { ossFileUrl } from "@radar/setup/api/oss";
import { buildAsciiMediaFilename, compressPhotoToBlob } from "../../delivery/media";
import {
  createOfflineBlobEntry,
  getDefaultOfflineStore,
  type DraftPhotoItem,
  type OfflineBlobEntry,
} from "../../delivery/offlineStore";
import { useToast } from "../Toast";

export interface EditablePhoto extends DraftPhotoItem {
  pendingBlob?: Blob;
  pendingExt?: string;
  previewUrl?: string;
}

export interface PhotoCategoryOption {
  key: string;
  label: string;
}

/** 将界面编辑态照片集合转换为离线草稿条目与待落盘 Blob 列表 */
export function materializePhotosForDraft(
  draftId: string,
  prefix: string,
  photos: EditablePhoto[],
): { items: DraftPhotoItem[]; newBlobs: OfflineBlobEntry[] } {
  const items: DraftPhotoItem[] = [];
  const newBlobs: OfflineBlobEntry[] = [];
  for (const p of photos) {
    let localBlobId = p.localBlobId;
    if (!p.fileId && p.pendingBlob) {
      const entry = createOfflineBlobEntry(
        draftId,
        p.pendingBlob,
        buildAsciiMediaFilename(prefix, p.id, p.pendingExt || "webp"),
        localBlobId,
      );
      localBlobId = entry.id;
      newBlobs.push(entry);
    }
    items.push({
      id: p.id,
      category: p.category,
      caption: p.caption?.trim() || undefined,
      takenAt: p.takenAt,
      width: p.width,
      height: p.height,
      fileId: p.fileId,
      localBlobId,
    });
  }
  return { items, newBlobs };
}

export function PhotoEvidencePicker({
  title,
  categories,
  photos,
  maxCount = 8,
  hint,
  readOnly = false,
  onChange,
}: {
  title: string;
  categories: ReadonlyArray<PhotoCategoryOption>;
  photos: EditablePhoto[];
  maxCount?: number;
  hint?: string;
  readOnly?: boolean;
  onChange: (next: EditablePhoto[]) => void;
}) {
  const toast = useToast();
  const [activeCategory, setActiveCategory] = useState(categories[0]?.key ?? "other");
  const [processing, setProcessing] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [blobUrls, setBlobUrls] = useState<Record<string, string>>({});
  const createdUrlsRef = useRef<Set<string>>(new Set());

  // 恢复 IndexedDB 离线草稿中的本地图片预览
  useEffect(() => {
    let alive = true;
    const missingIds = photos
      .map((p) => p.localBlobId)
      .filter((id): id is string => !!id && !blobUrls[id]);
    if (!missingIds.length) return;

    const store = getDefaultOfflineStore();
    void Promise.all(
      missingIds.map(async (bid) => {
        const entry = await store.getBlob(bid);
        if (!entry || !alive) return null;
        const url = URL.createObjectURL(entry.blob);
        createdUrlsRef.current.add(url);
        return [bid, url] as const;
      }),
    ).then((pairs) => {
      if (!alive) return;
      const patch: Record<string, string> = {};
      for (const pair of pairs) {
        if (pair) patch[pair[0]] = pair[1];
      }
      if (Object.keys(patch).length) {
        setBlobUrls((prev) => ({ ...prev, ...patch }));
      }
    });

    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photos]);

  useEffect(() => {
    const urls = createdUrlsRef.current;
    return () => {
      for (const u of urls) URL.revokeObjectURL(u);
      urls.clear();
    };
  }, []);

  function thumbOf(p: EditablePhoto): string {
    if (p.previewUrl) return p.previewUrl;
    if (p.localBlobId && blobUrls[p.localBlobId]) return blobUrls[p.localBlobId];
    if (p.fileId) return ossFileUrl(p.fileId, 320);
    return "";
  }

  function fullOf(p: EditablePhoto): string {
    if (p.previewUrl) return p.previewUrl;
    if (p.localBlobId && blobUrls[p.localBlobId]) return blobUrls[p.localBlobId];
    if (p.fileId) return ossFileUrl(p.fileId);
    return "";
  }

  function labelOf(catKey: string): string {
    return categories.find((c) => c.key === catKey)?.label ?? "其他";
  }

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || !fileList.length) return;
    const remain = maxCount - photos.length;
    if (remain <= 0) {
      toast(`最多可添加 ${maxCount} 张照片`, "warn");
      return;
    }
    const picked = Array.from(fileList).slice(0, remain);
    setProcessing(true);
    try {
      const added: EditablePhoto[] = [];
      for (const file of picked) {
        const compressed = await compressPhotoToBlob(file);
        const url = URL.createObjectURL(compressed.blob);
        createdUrlsRef.current.add(url);
        added.push({
          id: `ph_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          category: activeCategory,
          takenAt: new Date().toISOString(),
          width: compressed.width,
          height: compressed.height,
          pendingBlob: compressed.blob,
          pendingExt: compressed.ext,
          previewUrl: url,
        });
      }
      onChange([...photos, ...added]);
    } catch (e) {
      toast(`处理照片失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setProcessing(false);
    }
  }

  function removePhoto(id: string) {
    const target = photos.find((p) => p.id === id);
    if (target?.previewUrl && createdUrlsRef.current.has(target.previewUrl)) {
      URL.revokeObjectURL(target.previewUrl);
      createdUrlsRef.current.delete(target.previewUrl);
    }
    onChange(photos.filter((p) => p.id !== id));
  }

  function updateCaption(id: string, caption: string) {
    onChange(photos.map((p) => (p.id === id ? { ...p, caption } : p)));
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="m-row" style={{ justifyContent: "space-between", gap: 8 }}>
        <span className="small" style={{ fontWeight: 600 }}>
          {title} ({photos.length}/{maxCount})
        </span>
        {!readOnly && (
          <div className="m-row" style={{ gap: 6 }}>
            <label
              className="m-btn m-btn-soft m-btn-sm"
              style={{ cursor: processing || photos.length >= maxCount ? "not-allowed" : "pointer", opacity: photos.length >= maxCount ? 0.5 : 1 }}
            >
              <Camera size={13} /> {processing ? "处理中…" : "拍照"}
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={processing || photos.length >= maxCount}
                style={{ display: "none" }}
                onChange={(e) => {
                  const files = e.target.files;
                  void handleFiles(files).finally(() => {
                    e.target.value = "";
                  });
                }}
              />
            </label>
            <label
              className="m-btn m-btn-sm"
              style={{ cursor: processing || photos.length >= maxCount ? "not-allowed" : "pointer", opacity: photos.length >= maxCount ? 0.5 : 1 }}
            >
              <ImagePlus size={13} /> 相册
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={processing || photos.length >= maxCount}
                style={{ display: "none" }}
                onChange={(e) => {
                  const files = e.target.files;
                  void handleFiles(files).finally(() => {
                    e.target.value = "";
                  });
                }}
              />
            </label>
          </div>
        )}
      </div>

      {/* 拍摄分类选择 */}
      {!readOnly && (
        <div className="m-filter-row" style={{ marginBottom: 0 }}>
          {categories.map((cat) => {
            const count = photos.filter((p) => p.category === cat.key).length;
            return (
              <button
                key={cat.key}
                type="button"
                className={`m-filter-pill${activeCategory === cat.key ? " active" : ""}`}
                onClick={() => setActiveCategory(cat.key)}
              >
                {cat.label}
                {count > 0 ? ` (${count})` : ""}
              </button>
            );
          })}
        </div>
      )}

      {photos.length > 0 ? (
        <div className="m-photo-grid">
          {photos.map((p) => {
            const src = thumbOf(p);
            const full = fullOf(p);
            return (
              <div key={p.id} className="m-photo-card">
                <div className="m-photo-thumb-wrap" onClick={() => full && setLightboxSrc(full)}>
                  {src ? (
                    <img src={src} alt={labelOf(p.category)} className="m-photo-thumb" />
                  ) : (
                    <div className="m-photo-thumb m-photo-placeholder">加载中</div>
                  )}
                  <span className="m-photo-tag">{labelOf(p.category)}</span>
                  {p.fileId && !p.pendingBlob && <span className="m-photo-synced">已传</span>}
                  {!readOnly && (
                    <button
                      type="button"
                      className="m-photo-del"
                      aria-label="删除照片"
                      onClick={(e) => {
                        e.stopPropagation();
                        removePhoto(p.id);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
                {readOnly ? (
                  p.caption ? <div className="m-photo-caption">{p.caption}</div> : null
                ) : (
                  <input
                    type="text"
                    className="m-photo-caption"
                    value={p.caption ?? ""}
                    onChange={(e) => updateCaption(p.id, e.target.value)}
                    placeholder="补充说明（选填）"
                  />
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="small muted">
          {readOnly ? "暂无照片记录" : hint || "先选上方分类标签再拍照或从相册批量选图，上传前自动压缩并移除拍摄位置 EXIF。"}
        </div>
      )}

      <div className="m-row small muted" style={{ gap: 5, fontSize: 11, alignItems: "flex-start" }}>
        <ShieldAlert size={13} style={{ flexShrink: 0, marginTop: 1 }} />
        <span>照片归档至当前机构文件管理，请勿拍摄身份证号、住户隐私清单等敏感证件。</span>
      </div>

      {lightboxSrc &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="m-lightbox" onClick={() => setLightboxSrc(null)}>
            <button type="button" className="m-lightbox-close" aria-label="关闭大图" onClick={() => setLightboxSrc(null)}>
              <X size={20} />
            </button>
            <img src={lightboxSrc} alt="照片大图" onClick={(e) => e.stopPropagation()} />
          </div>,
          document.body,
        )}
    </div>
  );
}

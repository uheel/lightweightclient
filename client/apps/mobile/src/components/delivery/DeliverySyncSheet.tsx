import { useEffect, useState } from "react";
import { AlertCircle, CloudUpload, Edit3, FileText, Loader2, Trash2 } from "lucide-react";
import {
  deliverySync,
  subscribeDeliveryChanges,
  type SyncProgressInfo,
} from "../../delivery/syncEngine";
import type { OfflineDeliveryDraft, OfflineDraftKind } from "../../delivery/offlineStore";
import { BottomSheet } from "../BottomSheet";
import { useToast } from "../Toast";

const KIND_LABEL: Record<OfflineDraftKind, string> = {
  survey: "现场勘察",
  point_acceptance: "点位验收",
  project_acceptance: "项目总验收",
};

export function DeliverySyncSheet({
  open,
  onClose,
  onEditDraft,
  onSynced,
}: {
  open: boolean;
  onClose: () => void;
  onEditDraft?: (draft: OfflineDeliveryDraft) => void;
  onSynced?: () => void;
}) {
  const toast = useToast();
  const [drafts, setDrafts] = useState<OfflineDeliveryDraft[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [flushingAll, setFlushingAll] = useState(false);
  const [progressText, setProgressText] = useState("");

  async function refresh() {
    setLoading(true);
    try {
      setDrafts(await deliverySync.listCurrentOrgDrafts());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    void refresh();
    return subscribeDeliveryChanges(() => {
      void refresh();
    });
  }, [open]);

  const queuedItems = drafts.filter((d) => d.status === "queued" || d.status === "error" || d.status === "syncing");
  const editableDrafts = drafts.filter((d) => d.status === "draft");

  function handleProgress(p: SyncProgressInfo) {
    setProgressText(`${p.title}：${p.message}`);
  }

  async function handleSyncOne(item: OfflineDeliveryDraft) {
    setSyncingId(item.id);
    setProgressText("");
    try {
      const res = await deliverySync.syncDraftById(item.id, handleProgress);
      toast(`已回传归档：${res.archiveNo}`, "ok");
      onSynced?.();
      await refresh();
    } catch (e) {
      toast(`回传失败：${e instanceof Error ? e.message : String(e)}`, "err");
      await refresh();
    } finally {
      setSyncingId(null);
      setProgressText("");
    }
  }

  async function handleFlushAll() {
    if (!queuedItems.length) return;
    setFlushingAll(true);
    setProgressText("");
    try {
      const res = await deliverySync.flushCurrentOrgQueue(handleProgress);
      toast(
        `批量回传完成：成功 ${res.synced} 份${res.failed ? `，失败 ${res.failed} 份` : ""}`,
        res.failed ? "warn" : "ok",
      );
      if (res.synced > 0) onSynced?.();
      await refresh();
    } finally {
      setFlushingAll(false);
      setProgressText("");
    }
  }

  async function handleDelete(item: OfflineDeliveryDraft) {
    await deliverySync.deleteLocalDraft(item.id);
    toast(`已删除本地记录「${item.title}」`, "info");
    await refresh();
  }

  return (
    <BottomSheet open={open} title="离线草稿与待回传队列" onClose={onClose} canDismiss={!flushingAll && !syncingId}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {queuedItems.length > 0 && (
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-block"
            disabled={flushingAll || !!syncingId}
            onClick={() => void handleFlushAll()}
          >
            {flushingAll ? <Loader2 size={15} className="spin" /> : <CloudUpload size={15} />}
            {flushingAll ? "正在批量回传…" : `一键回传全部待传档案 (${queuedItems.length})`}
          </button>
        )}

        {progressText && (
          <div className="m-info-banner small">
            <div className="m-row" style={{ gap: 6 }}>
              <Loader2 size={14} className="spin" />
              <span>{progressText}</span>
            </div>
          </div>
        )}

        {loading && drafts.length === 0 ? (
          <div className="small muted" style={{ textAlign: "center", padding: 20 }}>
            正在读取本地离线档案…
          </div>
        ) : drafts.length === 0 ? (
          <div className="small muted" style={{ textAlign: "center", padding: 24 }}>
            当前机构没有未同步的离线草稿或待回传档案
          </div>
        ) : (
          <>
            {queuedItems.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="small muted" style={{ fontWeight: 600 }}>待回传 / 失败重试 ({queuedItems.length})</div>
                {queuedItems.map((item) => {
                  const busy = syncingId === item.id || flushingAll;
                  const photoCount = item.payload.photos.length;
                  const uploadedCount = item.payload.photos.filter((p) => !!p.fileId).length;
                  return (
                    <div key={item.id} className="m-card" style={{ marginBottom: 0, padding: 12 }}>
                      <div className="m-row" style={{ justifyContent: "space-between", gap: 6, marginBottom: 4 }}>
                        <span className="m-chip primary">{KIND_LABEL[item.kind]}</span>
                        <span className={`m-chip ${item.status === "error" ? "err" : "warn"}`}>
                          {item.status === "error" ? "待重试" : item.status === "syncing" ? "回传中" : "待回传"}
                        </span>
                      </div>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>{item.title}</div>
                      <div className="small muted" style={{ marginTop: 2 }}>
                        {item.subtitle} · 照片 {uploadedCount}/{photoCount} 已传 · {item.updatedAt.slice(5, 16).replace("T", " ")}
                      </div>
                      {item.lastError && (
                        <div className="m-row small" style={{ color: "var(--md-error, #dc2626)", gap: 4, marginTop: 6 }}>
                          <AlertCircle size={13} style={{ flexShrink: 0 }} />
                          <span>{item.lastError}</span>
                        </div>
                      )}
                      <div className="m-row" style={{ gap: 6, marginTop: 10 }}>
                        {onEditDraft && (
                          <button
                            type="button"
                            className="m-btn m-btn-sm"
                            disabled={busy}
                            onClick={() => {
                              onClose();
                              onEditDraft(item);
                            }}
                          >
                            <Edit3 size={13} /> 编辑
                          </button>
                        )}
                        <button
                          type="button"
                          className="m-btn m-btn-soft m-btn-sm"
                          style={{ flex: 1 }}
                          disabled={busy}
                          onClick={() => void handleSyncOne(item)}
                        >
                          {busy ? <Loader2 size={13} className="spin" /> : <CloudUpload size={13} />} 立即回传
                        </button>
                        <button
                          type="button"
                          className="m-icon-btn"
                          aria-label="删除"
                          disabled={busy}
                          onClick={() => void handleDelete(item)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {editableDrafts.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="small muted" style={{ fontWeight: 600 }}>编辑中草稿 ({editableDrafts.length})</div>
                {editableDrafts.map((item) => (
                  <div key={item.id} className="m-card" style={{ marginBottom: 0, padding: 12 }}>
                    <div className="m-row" style={{ justifyContent: "space-between", gap: 6, marginBottom: 4 }}>
                      <span className="m-chip">{KIND_LABEL[item.kind]}</span>
                      <span className="small muted">{item.updatedAt.slice(5, 16).replace("T", " ")}</span>
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{item.title}</div>
                    <div className="small muted" style={{ marginTop: 2 }}>
                      {item.subtitle} · 照片 {item.payload.photos.length} 张
                    </div>
                    <div className="m-row" style={{ gap: 6, marginTop: 10 }}>
                      {onEditDraft && (
                        <button
                          type="button"
                          className="m-btn m-btn-soft m-btn-sm"
                          style={{ flex: 1 }}
                          onClick={() => {
                            onClose();
                            onEditDraft(item);
                          }}
                        >
                          <FileText size={13} /> 继续填写
                        </button>
                      )}
                      <button
                        type="button"
                        className="m-icon-btn"
                        aria-label="删除草稿"
                        onClick={() => void handleDelete(item)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </BottomSheet>
  );
}

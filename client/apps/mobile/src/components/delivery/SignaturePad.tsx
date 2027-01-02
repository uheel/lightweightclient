import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { ossFileUrl } from "@radar/setup/api/oss";
import { buildAsciiMediaFilename, exportSignatureBlob } from "../../delivery/media";
import {
  createOfflineBlobEntry,
  getDefaultOfflineStore,
  type DraftSignatureSlot,
  type OfflineBlobEntry,
} from "../../delivery/offlineStore";

export interface EditableSignature {
  fileId?: string;
  localBlobId?: string;
  pendingBlob?: Blob;
}

/** 将编辑态签名转为草稿槽位与待落盘 Blob */
export function materializeSignatureForDraft(
  draftId: string,
  prefix: string,
  sig?: EditableSignature,
): { slot?: DraftSignatureSlot; blob?: OfflineBlobEntry } {
  if (!sig) return {};
  if (sig.pendingBlob) {
    const entry = createOfflineBlobEntry(
      draftId,
      sig.pendingBlob,
      buildAsciiMediaFilename(prefix, `${draftId}_${prefix}`, "jpg"),
      sig.localBlobId,
    );
    return { slot: { localBlobId: entry.id }, blob: entry };
  }
  if (sig.fileId || sig.localBlobId) {
    return { slot: { fileId: sig.fileId, localBlobId: sig.localBlobId } };
  }
  return {};
}

export function SignaturePad({
  label,
  value,
  readOnly = false,
  onChange,
}: {
  label: string;
  value?: EditableSignature;
  readOnly?: boolean;
  onChange: (next: EditableSignature | undefined) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const [hasStroke, setHasStroke] = useState(false);
  const [savedPreviewUrl, setSavedPreviewUrl] = useState<string>("");

  // 若存在已归档 fileId 或离线草稿 localBlobId，且用户未重新绘制，直接展示预览图
  useEffect(() => {
    let alive = true;
    let objUrl: string | undefined;

    if (value?.pendingBlob) {
      setSavedPreviewUrl("");
      return;
    }
    if (value?.fileId) {
      setSavedPreviewUrl(ossFileUrl(value.fileId));
      return;
    }
    if (value?.localBlobId) {
      void getDefaultOfflineStore()
        .getBlob(value.localBlobId)
        .then((entry) => {
          if (!alive || !entry) return;
          objUrl = URL.createObjectURL(entry.blob);
          setSavedPreviewUrl(objUrl);
        });
      return () => {
        alive = false;
        if (objUrl) URL.revokeObjectURL(objUrl);
      };
    }
    setSavedPreviewUrl("");
    return () => {
      alive = false;
    };
  }, [value?.fileId, value?.localBlobId, value?.pendingBlob]);

  function pointOf(e: React.PointerEvent<HTMLCanvasElement>) {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * c.width,
      y: ((e.clientY - r.top) / r.height) * c.height,
    };
  }

  function handleReset(e: React.MouseEvent<HTMLButtonElement>) {
    e.currentTarget.blur();
    const c = canvasRef.current;
    if (c) c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
    setHasStroke(false);
    setSavedPreviewUrl("");
    onChange(undefined);
  }

  const hasAny = !!(savedPreviewUrl || value?.pendingBlob || hasStroke);
  const canReset = !readOnly && hasAny;

  return (
    <div style={{ marginBottom: 10 }}>
      <div className="m-row m-sig-head">
        <span className="small" style={{ fontWeight: 600 }}>{label}</span>
        <button
          type="button"
          className="m-btn m-btn-ghost m-btn-sm"
          disabled={!canReset}
          aria-hidden={!canReset}
          tabIndex={canReset ? 0 : -1}
          style={{ visibility: canReset ? "visible" : "hidden" }}
          onClick={handleReset}
        >
          <RotateCcw size={12} /> 重签
        </button>
      </div>

      {savedPreviewUrl ? (
        <div className="m-sig-preview">
          <img src={savedPreviewUrl} alt={label} />
          <span className="m-sig-badge">{value?.fileId ? "已归档签名" : "本地已签"}</span>
        </div>
      ) : readOnly ? (
        <div className="m-sig-preview">
          <span className="small muted">未签字</span>
        </div>
      ) : (
        <div style={{ position: "relative" }}>
          <canvas
            ref={canvasRef}
            width={520}
            height={140}
            className="m-sig-canvas"
            onPointerDown={(e) => {
              const c = canvasRef.current;
              if (!c) return;
              const ctx = c.getContext("2d")!;
              const p = pointOf(e);
              drawingRef.current = true;
              if (!hasStroke) setHasStroke(true);
              ctx.strokeStyle = "#0f172a";
              ctx.lineWidth = 3;
              ctx.lineCap = "round";
              ctx.lineJoin = "round";
              ctx.beginPath();
              ctx.moveTo(p.x, p.y);
              c.setPointerCapture?.(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!drawingRef.current || !canvasRef.current) return;
              const ctx = canvasRef.current.getContext("2d")!;
              const p = pointOf(e);
              ctx.lineTo(p.x, p.y);
              ctx.stroke();
            }}
            onPointerUp={() => {
              if (!drawingRef.current || !canvasRef.current) return;
              drawingRef.current = false;
              const c = canvasRef.current;
              void exportSignatureBlob(c).then((blob) => {
                onChange({ pendingBlob: blob });
              });
            }}
            onPointerCancel={() => {
              drawingRef.current = false;
            }}
          />
          <span className="m-sig-placeholder" style={{ opacity: hasStroke ? 0 : 1 }}>
            请在此区域手写签名
          </span>
        </div>
      )}
    </div>
  );
}

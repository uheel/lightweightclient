export interface CompressedImageResult {
  blob: Blob;
  width: number;
  height: number;
  mimeType: string;
  ext: "webp" | "jpg";
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function decodeImageSource(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        source: bmp,
        width: bmp.width || 1,
        height: bmp.height || 1,
        cleanup: () => bmp.close(),
      };
    } catch {
      /* 回退至 HTMLImageElement 解码 */
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("图片解码失败"));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width || 1,
      height: img.naturalHeight || img.height || 1,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * 现场照片客户端压缩：
 * - 纠正方向并按最长边等比缩放（默认 ≤ 1600px）；
 * - 经 Canvas 重绘自动剥离 EXIF 位置等元数据；
 * - 优先导出 WebP，兼容性不足时回退 JPEG。
 */
export async function compressPhotoToBlob(
  file: File,
  opts?: { maxEdge?: number; quality?: number },
): Promise<CompressedImageResult> {
  const maxEdge = opts?.maxEdge ?? 1600;
  const quality = opts?.quality ?? 0.8;
  const decoded = await decodeImageSource(file);
  try {
    const ratio = Math.min(1, maxEdge / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * ratio));
    const height = Math.max(1, Math.round(decoded.height * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("无法创建图片压缩上下文");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(decoded.source, 0, 0, width, height);

      const webp = await canvasToBlob(canvas, "image/webp", quality);
      if (webp && webp.type === "image/webp") {
        return { blob: webp, width, height, mimeType: "image/webp", ext: "webp" };
      }
      const jpeg = await canvasToBlob(canvas, "image/jpeg", quality);
      if (!jpeg) throw new Error("图片压缩编码失败");
      return { blob: jpeg, width, height, mimeType: "image/jpeg", ext: "jpg" };
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    decoded.cleanup();
  }
}

/**
 * 导出白底手写签名图：
 * 先合成至不透明白底画布再编码为 JPEG，避免业务平台 OSS 缩图接口将透明底渲染为黑色。
 */
export async function exportSignatureBlob(sourceCanvas: HTMLCanvasElement): Promise<Blob> {
  const out = document.createElement("canvas");
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  try {
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("无法导出手写签名");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(sourceCanvas, 0, 0);
    const blob = await canvasToBlob(out, "image/jpeg", 0.88);
    if (!blob) throw new Error("签名图片编码失败");
    return blob;
  } finally {
    out.width = 0;
    out.height = 0;
  }
}

export function buildAsciiMediaFilename(prefix: string, id: string, ext: string): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20) || "media";
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 28) || Date.now().toString(36);
  const safeExt = ext.replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "jpg";
  return `${safePrefix}-${safeId}.${safeExt}`;
}

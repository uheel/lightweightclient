export type CapacitorFormDataEntry =
  | { type: "string"; key: string; value: string }
  | { type: "base64File"; key: string; value: string; fileName: string; contentType: string };

/**
 * 将文件名规整为 ASCII 安全字符。
 * Android CapacitorHttpUrlConnection 写 Content-Disposition 文件名时使用 DataOutputStream.writeBytes，
 * 非 ASCII 字符会被截断，因此上传前需确保文件名仅包含安全 ASCII 字符。
 */
export function sanitizeAsciiFilename(rawName?: string, fallbackExt = "bin"): string {
  const trimmed = (rawName ?? "").trim();
  const dot = trimmed.lastIndexOf(".");
  const rawBase = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  const rawExt = dot > 0 ? trimmed.slice(dot + 1) : "";
  const safeBase = rawBase
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 64);
  const safeExt = rawExt.replace(/[^a-zA-Z0-9]+/g, "").toLowerCase().slice(0, 12) || fallbackExt;
  return `${safeBase || "upload"}.${safeExt}`;
}

function extFromMime(mime?: string): string {
  if (!mime) return "bin";
  const lower = mime.toLowerCase();
  if (lower.includes("webp")) return "webp";
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("png")) return "png";
  if (lower.includes("gif")) return "gif";
  if (lower.includes("pdf")) return "pdf";
  return "bin";
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let s = "";
    for (let j = 0; j < slice.length; j++) {
      s += String.fromCharCode(slice[j]);
    }
    parts.push(s);
  }
  return btoa(parts.join(""));
}

/** 读取 Blob 为纯 Base64 字符串（不含 data:*;base64, 前缀） */
export async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof blob.arrayBuffer === "function") {
    const buf = await blob.arrayBuffer();
    return bytesToBase64(new Uint8Array(buf));
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("读取上传文件失败"));
    reader.readAsDataURL(blob);
  });
}

/**
 * 将标准 FormData 序列化为 CapacitorHttp dataType="formData" 所需的条目数组。
 */
export async function serializeFormDataForCapacitor(form: FormData): Promise<CapacitorFormDataEntry[]> {
  const entries: CapacitorFormDataEntry[] = [];
  let fileIdx = 0;
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") {
      entries.push({ type: "string", key, value });
      continue;
    }
    fileIdx++;
    const contentType = value.type || "application/octet-stream";
    const rawName = "name" in value && typeof value.name === "string" ? value.name : `file_${fileIdx}`;
    const fileName = sanitizeAsciiFilename(rawName, extFromMime(contentType));
    const base64 = await blobToBase64(value);
    entries.push({
      type: "base64File",
      key,
      value: base64,
      fileName,
      contentType,
    });
  }
  return entries;
}

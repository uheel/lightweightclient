import { describe, expect, it } from "vitest";
import { sanitizeAsciiFilename, serializeFormDataForCapacitor } from "../formData";

describe("@radar/mobile Capacitor FormData bridge", () => {
  it("sanitizes Chinese and special-character filenames into ASCII-safe multipart names", () => {
    expect(sanitizeAsciiFilename("301房 现场勘察照片.webp")).toBe("301.webp");
    expect(sanitizeAsciiFilename("全中文名字.jpg")).toBe("upload.jpg");
    expect(sanitizeAsciiFilename("survey_01-room.PNG")).toBe("survey_01-room.png");
    expect(sanitizeAsciiFilename("", "webp")).toBe("upload.webp");
  });

  it("serializes string fields and Blob files into CapacitorHttp formData entries", async () => {
    const fd = new FormData();
    fd.append("folderId", "abc123folder");
    const sample = new Blob([new Uint8Array([72, 101, 108, 108, 111])], { type: "image/webp" });
    fd.append("file", sample, "现场照-01.webp");

    const entries = await serializeFormDataForCapacitor(fd);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      type: "string",
      key: "folderId",
      value: "abc123folder",
    });
    expect(entries[1]).toEqual({
      type: "base64File",
      key: "file",
      value: "SGVsbG8=",
      fileName: "01.webp",
      contentType: "image/webp",
    });
  });
});

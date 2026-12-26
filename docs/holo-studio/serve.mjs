import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DOCS_ROOT = path.resolve(ROOT, "..");
const PORT = Number(process.env.PORT || 5179);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  let filePath;
  if (urlPath === "/") filePath = path.join(ROOT, "index.html");
  else if (urlPath.startsWith("/models/")) filePath = path.join(DOCS_ROOT, urlPath.slice(1));
  else filePath = path.join(ROOT, urlPath.slice(1));

  // 防止路径越权
  const abs = path.resolve(filePath);
  if (!abs.startsWith(DOCS_ROOT)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    res.writeHead(404);
    res.end("Not Found: " + urlPath);
    return;
  }
  const ext = path.extname(abs).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Cache-Control": "no-cache",
  });
  fs.createReadStream(abs).pipe(res);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`HOLO_STUDIO_READY http://127.0.0.1:${PORT}/`);
});

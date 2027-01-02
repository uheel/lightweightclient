import { invoke, type InvokeArgs } from "@tauri-apps/api/core";
import { session } from "./session";
import { formatBytes, perfLog } from "./perf";
import { resetServerClock, syncServerClock } from "./time";

/** 平台统一的响应格式 */
export interface ApiResult<T> {
  succeeded: boolean;
  data: T;
  total?: number;
  message?: string;
  /** 这次请求各阶段的耗时（毫秒），见 ReqPerf */
  perf?: ReqPerf;
}

/**
 * 一次请求的耗时拆分。queue / ttfb / body 是 Rust 层测的（排队等连接名额 / 发出到收到响应头，含平台处理 / 下载响应体）；
 * ipc = invoke 往返总时间减去 Rust 层的部分（响应体按原始字节经 IPC 传到 WebView）；parse = WebView 里解码 UTF-8 + JSON.parse。
 * 浏览器调试时没有 Rust 层，只有 fetch（含代理）和 parse。pages 是 getAll 一次取回的页数。
 */
export interface ReqPerf {
  queue?: number;
  ttfb?: number;
  body?: number;
  ipc?: number;
  fetch?: number;
  parse: number;
  bytes: number;
  pages?: number;
  total: number;
}

interface RustTiming {
  queue: number;
  ttfb: number;
  body: number;
  bytes: number;
  pages: number;
}

interface Fetched {
  status: number;
  text: string;
  date?: string;
  timing?: RustTiming;
  /** Tauri 里解码原始字节的耗时，算进 parse */
  decode: number;
}

export class ApiError extends Error {
  constructor(message: string, readonly status?: number, readonly aborted?: boolean) {
    super(message);
  }
}

export function isAbortError(e: unknown): boolean {
  return (e instanceof ApiError && !!e.aborted) || (e instanceof DOMException && e.name === "AbortError") || (e instanceof Error && e.name === "AbortError");
}

function abortedError() {
  return new ApiError("请求已取消", undefined, true);
}

export type RequestPriority = "high" | "normal" | "low";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const utf8 = new TextDecoder();

/**
 * 前端请求调度（优先级 + 并发上限 + 取消）：
 * - Windows WebView2 上 Tauri invoke 经 http://ipc.localhost 发出，同源最多 6 个并发 fetch。
 *   总并发压到 5，永远留出 1 个 IPC 通道给 api_cancel、窗口控制、保活等命令，避免慢请求把整个 IPC 堵死。
 * - low 优先级（快速开始后台检查、设备详情慢日志）最多同时 2 个且总在途不超过 4，
 *   始终给页面正常交互（high / normal）留出通道，排队按 high > normal > low 优先放行。
 */
const MAX_ACTIVE = 5;
const MAX_LOW_ACTIVE = 2;
const LOW_TOTAL_CAP = 4;

interface QueuedTask {
  priority: RequestPriority;
  start: () => void;
  cancel: () => void;
}

const queues: Record<RequestPriority, QueuedTask[]> = { high: [], normal: [], low: [] };
const activeCancels = new Set<() => void>();
let activeTotal = 0;
let activeLow = 0;
let reqSeq = 0;

function nextRequestId() {
  return `r${++reqSeq}`;
}

function cancelRust(requestId: string) {
  if (isTauri) invoke("api_cancel", { requestId }).catch(() => {});
}

/** 退出登录 / 会话失效时中止所有排队中和在途的请求，避免旧会话的慢请求拖住下次登录 */
export function cancelAllRequests() {
  for (const p of ["high", "normal", "low"] as const) {
    const list = queues[p].splice(0);
    for (const t of list) t.cancel();
  }
  for (const cancel of [...activeCancels]) cancel();
}

session.subscribe((s) => {
  if (!s) cancelAllRequests();
});

function pump() {
  while (activeTotal < MAX_ACTIVE) {
    let task: QueuedTask | undefined;
    if (queues.high.length) task = queues.high.shift();
    else if (queues.normal.length) task = queues.normal.shift();
    else if (queues.low.length && activeTotal < LOW_TOTAL_CAP && activeLow < MAX_LOW_ACTIVE) task = queues.low.shift();
    if (!task) break;
    task.start();
  }
}

function schedule<T>(priority: RequestPriority, signal: AbortSignal | undefined, fn: (innerSignal: AbortSignal) => Promise<T>): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortedError());
  return new Promise<T>((resolve, reject) => {
    const ac = new AbortController();
    let settled = false;
    let started = false;
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      if (!started) {
        const q = queues[priority];
        const i = q.indexOf(task);
        if (i >= 0) q.splice(i, 1);
        settled = true;
        cleanup();
        reject(abortedError());
      } else {
        ac.abort();
      }
    };
    const task: QueuedTask = {
      priority,
      cancel: onAbort,
      start() {
        if (settled) return;
        started = true;
        activeTotal++;
        if (priority === "low") activeLow++;
        const abortActive = () => ac.abort();
        activeCancels.add(abortActive);
        fn(ac.signal)
          .then(
            (v) => {
              if (!settled) {
                settled = true;
                resolve(v);
              }
            },
            (e) => {
              if (!settled) {
                settled = true;
                reject(ac.signal.aborted ? abortedError() : e);
              }
            },
          )
          .finally(() => {
            cleanup();
            activeCancels.delete(abortActive);
            activeTotal--;
            if (priority === "low") activeLow--;
            pump();
          });
      },
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    queues[priority].push(task);
    pump();
  });
}

/**
 * 调用 Rust 的请求命令（请求由 Rust 层发出，绕开 WebView 的 CORS，共用连接池，开了 gzip，见 rust/api_http.rs）。
 * 返回的是原始字节：第一行是状态码和耗时的 JSON，换行后是响应体。
 */
async function tauriInvoke(
  cmd: string,
  args: InvokeArgs,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  requestId?: string,
): Promise<Fetched> {
  if (signal?.aborted) throw abortedError();
  const onAbort = requestId ? () => cancelRust(requestId) : undefined;
  if (onAbort) signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const buf = await invoke<ArrayBuffer>(cmd, args, headers && { headers });
    const t = performance.now();
    const bytes = new Uint8Array(buf);
    const nl = bytes.indexOf(10);
    const meta = JSON.parse(utf8.decode(bytes.subarray(0, nl))) as { status: number; timing: RustTiming; date?: string };
    const text = utf8.decode(bytes.subarray(nl + 1));
    return { status: meta.status, text, date: meta.date, timing: meta.timing, decode: performance.now() - t };
  } catch (e) {
    if (signal?.aborted || String(e) === "ABORTED") throw abortedError();
    throw e;
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * 上传：浏览器先把 FormData 编码成 multipart 字节（借 Request 拿到带 boundary 的 content-type），
 * 原始字节作为 IPC 请求体交给 Rust 的 api_upload，地址和请求头放在 IPC 请求头里
 */
async function tauriUpload(
  method: string,
  url: string,
  headers: Record<string, string>,
  form: FormData,
  signal?: AbortSignal,
): Promise<Fetched> {
  if (signal?.aborted) throw abortedError();
  const encoded = new Request("http://upload.invalid/", { method: "POST", body: form });
  const body = new Uint8Array(await encoded.arrayBuffer());
  const all = { ...headers, "content-type": encoded.headers.get("content-type")! };
  const requestId = nextRequestId();
  return tauriInvoke("api_upload", body, { "x-url": url, "x-method": method, "x-headers": JSON.stringify(all), "x-request-id": requestId }, signal, requestId);
}

export interface NativeFetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string | FormData;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface NativeFetchResult {
  status: number;
  text: string;
  date?: string;
}

export type NativeFetchFn = (url: string, init: NativeFetchInit) => Promise<NativeFetchResult>;

let nativeTransport: NativeFetchFn | null = null;

/** 注册原生 HTTP 传输层（如手机端 CapacitorHttp），绕过 WebView CORS 且不劫持全局 fetch / SignalR WebSocket */
export function registerNativeTransport(fn: NativeFetchFn | null): void {
  nativeTransport = fn;
}

/** 普通浏览器调试时走 vite 的 /__proxy 代理，目标服务器见 vite.js */
async function doFetch(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string | FormData; timeoutMs?: number; signal?: AbortSignal },
): Promise<Fetched> {
  if (nativeTransport) {
    if (init.signal?.aborted) throw abortedError();
    const res = await nativeTransport(url, init);
    return { status: res.status, text: res.text, date: res.date, decode: 0 };
  }
  if (isTauri) {
    if (init.body instanceof FormData) return tauriUpload(init.method, url, init.headers, init.body, init.signal);
    const requestId = nextRequestId();
    return tauriInvoke(
      "api_request",
      {
        method: init.method,
        url,
        headers: init.headers,
        body: init.body ?? null,
        timeoutMs: init.timeoutMs ?? null,
        requestId,
      },
      undefined,
      init.signal,
      requestId,
    );
  }
  const ac = init.timeoutMs || init.signal ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const onAbort = () => ac?.abort();
  if (ac) {
    if (init.signal?.aborted) throw abortedError();
    init.signal?.addEventListener("abort", onAbort, { once: true });
    if (init.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, init.timeoutMs);
    }
  }
  try {
    const res = await window.fetch(url, { method: init.method, headers: init.headers, body: init.body, signal: ac?.signal });
    return { status: res.status, text: await res.text(), date: res.headers.get("date") ?? undefined, decode: 0 };
  } catch (e) {
    if (timedOut) throw new Error("timeout");
    if (init.signal?.aborted) throw abortedError();
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    init.signal?.removeEventListener("abort", onAbort);
  }
}

let warmedServer: string | undefined;

/**
 * 让 Rust 层提前建好并保持到服务器的连接（平台只支持 HTTP/1.1，新建连接在丢包网络下握手常卡 3–19 秒，见 rust/api_http.rs）。
 * 地址没变时前端直接跳过，不再每次请求都发一条无意义的 IPC。浏览器调试时不需要。
 */
export function warmUp(server: string) {
  if (!isTauri || server === warmedServer) return;
  warmedServer = server;
  invoke("api_warm", { server }).catch(() => {
    if (warmedServer === server) warmedServer = undefined;
  });
}

export function apiBase(server: string) {
  const clean = server.replace(/\/+$/, "");
  if (isTauri || nativeTransport) return clean;
  const m = /^(https?):\/\/(.+)$/i.exec(clean);
  return m ? `/__proxy/${m[1].toLowerCase()}/${m[2]}` : "/__proxy";
}

/**
 * 平台返回的图片等资源地址（房间平面图的底图、家具图标等）常是相对路径，网页端在平台域名下能直接用，
 * 客户端里要补上服务器地址（浏览器调试时走 vite 代理）。完整地址、data: / blob: 原样返回。
 */
export function assetUrl(src: string) {
  if (/^(https?:|data:|blob:)/i.test(src)) return src;
  const server = session.get()?.server;
  if (src.startsWith("//")) {
    const proto = server && /^http:\/\//i.test(server) ? "http:" : "https:";
    return proto + src;
  }
  if (!server) return src;
  return apiBase(server) + (src.startsWith("/") ? src : "/" + src);
}

/**
 * 以二进制字节读取静态资源（如 /sapi/oss/<fileId> 图片）：
 * - Tauri 桌面端复用 Rust api_request 绕过 WebView CORS，支持 PDF 截屏内联与原图下载；
 * - 浏览器环境通过同源代理直接 fetch。
 */
export async function fetchAssetBytes(
  src: string,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<Uint8Array> {
  const url = assetUrl(src);
  if (isTauri) {
    return schedule("normal", opts?.signal, async (innerSignal) => {
      if (innerSignal.aborted) throw abortedError();
      const requestId = nextRequestId();
      const onAbort = () => cancelRust(requestId);
      innerSignal.addEventListener("abort", onAbort, { once: true });
      try {
        const buf = await invoke<ArrayBuffer>("api_request", {
          method: "GET",
          url,
          headers: {},
          body: null,
          timeoutMs: opts?.timeoutMs ?? 30_000,
          requestId,
        });
        const bytes = new Uint8Array(buf);
        const nl = bytes.indexOf(10);
        if (nl < 0) throw new ApiError("资源响应格式异常");
        const meta = JSON.parse(utf8.decode(bytes.subarray(0, nl))) as { status: number };
        if (meta.status < 200 || meta.status >= 300) throw new ApiError(`HTTP ${meta.status}`, meta.status);
        return bytes.slice(nl + 1);
      } catch (e) {
        if (innerSignal.aborted || String(e) === "ABORTED") throw abortedError();
        throw e;
      } finally {
        innerSignal.removeEventListener("abort", onAbort);
      }
    });
  }
  const ac = opts?.timeoutMs || opts?.signal ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => ac?.abort();
  if (ac) {
    if (opts?.signal?.aborted) throw abortedError();
    opts?.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts?.timeoutMs) timer = setTimeout(() => ac.abort(), opts.timeoutMs);
  }
  try {
    const res = await window.fetch(url, { signal: ac?.signal });
    if (!res.ok) throw new ApiError(`HTTP ${res.status}`, res.status);
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    if (opts?.signal?.aborted) throw abortedError();
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onAbort);
  }
}

export interface PingResult {
  ok: boolean;
  latencyMs?: number;
  message: string;
}

/**
 * 测试服务器地址和端口是否连通且为有效的平台服务。
 * 通过请求未鉴权的 /sapi/permission/resources 探测：平台正常会返回 401（或含 succeeded 字段的 JSON），
 * 不会影响当前登录态；若连到无关网页或返回 404/5xx 会给出明确提示。
 */
let lastClockServer: string | undefined;
function syncClockFromFetch(server: string, res: Fetched, netElapsedMs: number) {
  if (!res.date) return;
  if (lastClockServer && lastClockServer !== server) resetServerClock();
  lastClockServer = server;
  const rtt = res.timing ? res.timing.ttfb : netElapsedMs;
  const afterHeaderMs = res.timing ? res.timing.body + res.decode : undefined;
  syncServerClock(res.date, rtt, afterHeaderMs);
}

export async function pingServer(server: string): Promise<PingResult> {
  const url = apiBase(server) + "/sapi/permission/resources";
  const t0 = performance.now();
  let res: Fetched;
  try {
    res = await doFetch(url, {
      method: "GET",
      headers: { locale: "zh-CN", accept: "application/json" },
      timeoutMs: 6000,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/timeout|aborted/i.test(msg)) {
      return { ok: false, message: "连接超时，请检查服务器地址、端口和网络连接" };
    }
    return { ok: false, message: msg.startsWith("无法连接") ? msg : `无法连接到服务器：${msg}` };
  }
  const latencyMs = Math.max(1, Math.round(performance.now() - t0));
  syncClockFromFetch(server, res, latencyMs);
  if (res.status === 401) {
    return { ok: true, latencyMs, message: `连接成功（${latencyMs} ms）` };
  }
  if (res.status >= 200 && res.status < 300) {
    try {
      const parsed = JSON.parse(res.text) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && "succeeded" in parsed) {
        return { ok: true, latencyMs, message: `连接成功（${latencyMs} ms）` };
      }
    } catch {
      /* 非 JSON */
    }
    return { ok: false, latencyMs, message: "地址可连通，但返回的不是平台接口，请核对地址和端口" };
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return { ok: false, latencyMs, message: `无法连接到目标服务器（HTTP ${res.status}），请检查地址和端口` };
  }
  if (res.status === 404 || res.status >= 500) {
    return { ok: false, latencyMs, message: `服务器响应异常（HTTP ${res.status}），请核对地址和端口` };
  }
  return { ok: true, latencyMs, message: `服务器已连通（HTTP ${res.status}，${latencyMs} ms）` };
}

type ParamValue = string | number | boolean | undefined | null;

export interface RequestOptions {
  /** 普通查询参数，如 current / pageSize */
  params?: Record<string, ParamValue>;
  /** 会被写成 filter[key]=value */
  filter?: Record<string, ParamValue>;
  body?: unknown;
  /** 覆盖当前会话的 token / 服务器（登录时用） */
  token?: string;
  server?: string;
  /** 覆盖当前机构（跨机构查询时用） */
  org?: { orgId: string; orgType: number };
  /** 调度优先级：high（写操作、登录登出）> normal（页面交互，默认）> low（后台检查、慢日志） */
  priority?: RequestPriority;
  /** 取消信号：组件卸载或切换设备时中止排队及在途请求 */
  signal?: AbortSignal;
  /** 单次请求超时（毫秒），不传时 Tauri 默认 60 秒 */
  timeoutMs?: number;
}

function buildQuery(o: RequestOptions) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o.params ?? {})) {
    if (v !== undefined && v !== null && v !== "") q.append(k, String(v));
  }
  for (const [k, v] of Object.entries(o.filter ?? {})) {
    if (v !== undefined && v !== null && v !== "") q.append(`filter[${k}]`, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** 分页参数：Tauri 里交给 Rust 的 api_request_pages 并发取完，见 getAll */
interface PagesOptions {
  pageSize: number;
  max: number;
}

const writeListeners = new Set<(path: string) => void>();

/** 监听成功的写请求（GET 以外的都算），客户端据此知道哪些数据变了 */
export function onApiWrite(f: (path: string) => void) {
  writeListeners.add(f);
  return () => void writeListeners.delete(f);
}

export async function request<T>(method: string, path: string, o: RequestOptions = {}, pages?: PagesOptions): Promise<ApiResult<T>> {
  const s = session.get();
  const server = o.server ?? s?.server;
  if (!server) throw new ApiError("未选择服务器");
  warmUp(server);
  const token = o.token ?? s?.token;
  const org = o.org ?? (s ? { orgId: s.orgId, orgType: s.orgType } : undefined);

  const headers: Record<string, string> = { locale: "zh-CN", accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (org) {
    headers.orgid = org.orgId;
    headers.orgtype = String(org.orgType);
  }
  // FormData 的 content-type（带 boundary）由编码时生成
  const form = o.body instanceof FormData ? o.body : undefined;
  if (o.body !== undefined && !form) headers["content-type"] = "application/json";

  const t0 = performance.now();
  let tSend = t0;
  const priority: RequestPriority = o.priority ?? (method === "GET" ? "normal" : "high");
  let res: Fetched;
  try {
    const url = apiBase(server) + path + buildQuery(o);
    res = await schedule(priority, o.signal, (innerSignal) => {
      tSend = performance.now();
      if (pages) {
        const requestId = nextRequestId();
        return tauriInvoke("api_request_pages", { url, headers, pageSize: pages.pageSize, maxRows: pages.max, requestId }, undefined, innerSignal, requestId);
      }
      return doFetch(url, {
        method,
        headers,
        body: form ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
        timeoutMs: o.timeoutMs,
        signal: innerSignal,
      });
    });
  } catch (e) {
    if (isAbortError(e)) throw e;
    perfLog({ label: `${method} ${path}`, total: performance.now() - t0, stages: {}, info: { error: e instanceof Error ? e.message : String(e) } });
    throw new ApiError(`网络请求失败：${e instanceof Error ? e.message : String(e)}`);
  }
  syncClockFromFetch(server, res, performance.now() - tSend);

  if (res.status === 401) {
    // 只有用当前会话的 token 请求时才认为是会话过期
    if (!o.token && s) session.expire();
    throw new ApiError("登录已失效，请重新登录", 401);
  }
  if (res.status < 200 || res.status >= 300) throw new ApiError(`HTTP ${res.status}`, res.status);

  const t1 = performance.now();
  let json: ApiResult<T>;
  try {
    json = JSON.parse(res.text) as ApiResult<T>;
  } catch {
    throw new ApiError("服务器返回的内容不是有效的平台接口数据，请检查服务器地址和端口", res.status);
  }
  const t2 = performance.now();
  const tm = res.timing;
  const parse = t2 - t1 + res.decode;
  const perf: ReqPerf = tm
    ? { queue: tm.queue, ttfb: tm.ttfb, body: tm.body, ipc: t1 - res.decode - t0 - tm.queue - tm.ttfb - tm.body, parse, bytes: tm.bytes, pages: tm.pages, total: t2 - t0 }
    : { fetch: t1 - t0, parse, bytes: res.text.length, total: t2 - t0 };
  json.perf = perf;
  const { bytes, total, pages: pageCount, ...stages } = perf;
  perfLog({
    label: `${method} ${path}`,
    total,
    stages: Object.fromEntries(Object.entries(stages).filter((e): e is [string, number] => e[1] !== undefined)),
    info: { size: formatBytes(bytes), rows: Array.isArray(json.data) ? json.data.length : -1, ...(pageCount && pageCount > 1 ? { pages: pageCount } : {}) },
  });
  if (!json.succeeded) throw new ApiError(json.message || "请求失败", res.status);
  if (method !== "GET") writeListeners.forEach((f) => f(path));
  return json;
}

/**
 * 取一个分页 GET 接口的全部数据（最多 max 条），返回合并后的 data 和平台的 total。
 * Tauri 里由 Rust 先取第 1 页拿到 total，其余页并发取再拼好返回（一次 IPC）；浏览器调试时在这里同样先取第 1 页再并发取其余页。
 * 分页之间有新数据写入时页边界可能重复或遗漏，时间范围固定的查询没有这个问题。
 */
export async function getAll<T>(path: string, o: RequestOptions & { pageSize: number; max: number }): Promise<ApiResult<T[]>> {
  const { pageSize, max, ...rest } = o;
  if (isTauri) return request<T[]>("GET", path, rest, { pageSize, max });
  const t0 = performance.now();
  const page = (current: number) => request<T[]>("GET", path, { ...rest, params: { ...rest.params, current, pageSize } });
  const first = await page(1);
  const n = Math.max(1, Math.ceil(Math.min(first.total ?? 0, max) / pageSize));
  const others = await Promise.all(Array.from({ length: n - 1 }, (_, i) => page(i + 2)));
  const all = [first, ...others];
  const perf: ReqPerf = { fetch: 0, parse: 0, bytes: 0, pages: n, total: performance.now() - t0 };
  for (const r of all) {
    perf.parse += r.perf?.parse ?? 0;
    perf.bytes += r.perf?.bytes ?? 0;
  }
  perf.fetch = perf.total - perf.parse;
  return { ...first, data: all.flatMap((r) => r.data ?? []), perf };
}

export const api = {
  get: <T>(path: string, o?: RequestOptions) => request<T>("GET", path, o),
  getAll,
  post: <T>(path: string, body?: unknown, o?: RequestOptions) => request<T>("POST", path, { ...o, body }),
  put: <T>(path: string, body?: unknown, o?: RequestOptions) => request<T>("PUT", path, { ...o, body }),
  del: <T>(path: string, o?: RequestOptions) => request<T>("DELETE", path, o),
  /** multipart 上传（平台文件管理 /sapi/oss/upload 等） */
  upload: <T>(path: string, form: FormData, o?: RequestOptions & { method?: string }) => request<T>(o?.method ?? "POST", path, { ...o, body: form }),
};

/**
 * 服务器地址解析、校验与展示工具。
 * 支持预设云端地址，以及内网自定义服务器（协议 + IP/域名 + 可选端口）。
 */

export type ServerProtocol = "http" | "https";

export interface ServerParts {
  protocol: ServerProtocol;
  host: string;
  port: string;
}

export interface ServerPreset {
  label: string;
  value: string;
}

export const SERVERS: ServerPreset[] = [
  { label: "正式环境 rd.igoodlife.com", value: "https://rd.igoodlife.com" },
  { label: "海外 global.igoodlife.com", value: "https://global.igoodlife.com" },
  { label: "预发布 preprod.igoodlife.com", value: "https://preprod.igoodlife.com" },
];

/**
 * 打包版只展示正式环境预设（加上自定义内网服务器和最近使用），避免把内部预发布环境暴露给客户；
 * 开发版额外保留海外与预发布预设，方便调试。
 */
export const PRESET_SERVERS: ServerPreset[] = import.meta.env.DEV ? SERVERS : [SERVERS[0]];

/** 判断地址是否为当前可见的预设服务器 */
export function isPresetServer(url: string): boolean {
  return PRESET_SERVERS.some((s) => s.value === url);
}

/** 规范化常见误输入（首尾空白、全角冒号/斜杠） */
function cleanRaw(raw: string): string {
  return raw.trim().replace(/：/g, ":").replace(/／/g, "/");
}

/**
 * 把完整地址或省略协议的地址拆成 { protocol, host, port }。
 * 例如：
 * - "http://192.168.1.100:8080" → { protocol: "http", host: "192.168.1.100", port: "8080" }
 * - "https://rd.igoodlife.com/login" → { protocol: "https", host: "rd.igoodlife.com", port: "" }
 * - "192.168.1.100:8080" → { protocol: defaultProtocol, host: "192.168.1.100", port: "8080" }
 * - "[::1]:8080" → { protocol: defaultProtocol, host: "[::1]", port: "8080" }
 */
export function parseServerUrl(input: string, defaultProtocol: ServerProtocol = "http"): ServerParts | null {
  const cleaned = cleanRaw(input);
  if (!cleaned) return null;

  const hasProto = /^https?:\/\//i.test(cleaned);
  // 非 http/https 协议直接拒绝（如 ftp://）
  if (!hasProto && /^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned)) return null;

  const withProto = hasProto ? cleaned : `${defaultProtocol}://${cleaned}`;
  try {
    const u = new URL(withProto);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname || u.username || u.password) return null;
    return {
      protocol: u.protocol === "https:" ? "https" : "http",
      host: u.hostname,
      port: u.port,
    };
  } catch {
    return null;
  }
}

/**
 * 根据协议、地址（IP 或域名，也可直接粘贴完整 URL 或 host:port）和端口拼出规范的服务器源地址（origin）。
 * 端口留空时使用协议默认端口（http 80 / https 443）；填了默认端口也会按标准 URL 规范化。
 */
export function buildServerUrl(parts: {
  protocol: ServerProtocol;
  host: string;
  port?: string;
}): { url: string } | { error: string } {
  let protocol: ServerProtocol = parts.protocol;
  let rawHost = cleanRaw(parts.host);
  let rawPort = cleanRaw(parts.port ?? "");

  if (!rawHost) return { error: "请输入服务器地址（IP 或域名）" };

  // 如果在地址栏输入或粘贴了带协议的完整网址，从中提取协议并去掉路径
  const protoMatch = /^(https?):\/\//i.exec(rawHost);
  if (protoMatch) {
    protocol = protoMatch[1].toLowerCase() === "https" ? "https" : "http";
    rawHost = rawHost.slice(protoMatch[0].length);
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawHost)) {
    return { error: "仅支持 http:// 或 https:// 协议" };
  }

  // 去掉粘贴时可能附带的路径、查询串、锚点
  rawHost = rawHost.replace(/[/?#].*$/, "").trim();
  if (!rawHost) return { error: "请输入有效的服务器地址" };

  // 如果地址栏里同时写了 host:port（含 IPv6 的 [::1]:8080），提取内嵌端口
  let embeddedPort = "";
  if (rawHost.startsWith("[")) {
    const m = /^(\[[^\]]+\])(?::(.*))?$/.exec(rawHost);
    if (!m) return { error: "IPv6 地址格式不正确，请使用 [地址] 格式" };
    rawHost = m[1];
    embeddedPort = (m[2] ?? "").trim();
  } else {
    const colonCount = (rawHost.match(/:/g) ?? []).length;
    if (colonCount === 1) {
      const idx = rawHost.indexOf(":");
      embeddedPort = rawHost.slice(idx + 1).trim();
      rawHost = rawHost.slice(0, idx).trim();
    } else if (colonCount > 1) {
      // 未加方括号的 IPv6 地址，自动补齐方括号
      rawHost = `[${rawHost}]`;
    }
  }

  if (!rawHost) return { error: "请输入有效的服务器地址" };
  if (/^\d+$/.test(rawHost)) return { error: "请输入有效的 IP 地址或域名" };

  const port = rawPort || embeddedPort;
  if (port) {
    if (!/^\d+$/.test(port)) return { error: "端口需为 1–65535 之间的数字" };
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return { error: "端口需为 1–65535 之间的数字" };
  }

  if (/\s/.test(rawHost)) return { error: "服务器地址不能包含空格" };

  const candidate = `${protocol}://${rawHost}${port ? `:${port}` : ""}`;
  try {
    const u = new URL(candidate);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname || u.username || u.password) {
      return { error: "服务器地址格式不正确" };
    }
    return { url: u.origin };
  } catch {
    return { error: "服务器地址或端口格式不正确" };
  }
}

/** 规范化已保存的服务器地址；无效则返回 undefined */
export function normalizeServerUrl(input?: string): string | undefined {
  if (!input) return undefined;
  const cleaned = cleanRaw(input);
  if (!/^https?:\/\//i.test(cleaned)) return undefined;
  try {
    const u = new URL(cleaned);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

/** 去掉协议前缀，如 "https://rd.igoodlife.com" → "rd.igoodlife.com"、"http://192.168.1.10:8080" → "192.168.1.10:8080" */
export function serverHost(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

/** 登录页按钮、菜单里的简短名称：预设用中文名，自定义地址保留协议与地址端口 */
export function serverDisplayName(url: string): string {
  const preset = SERVERS.find((s) => s.value === url);
  return preset ? preset.label.split(" ")[0] : url.replace(/\/+$/, "");
}

// 两个客户端共用的 vite 配置。
// 用纯 JS 写：vite 加载配置时会把 workspace 包当作外部模块交给 Node 直接执行，不会编译 .ts。
import http from "node:http";
import https from "node:https";
import react from "@vitejs/plugin-react";

// 代理复用到平台的连接：每个请求新建 TLS 连接时，网络丢包会让握手卡住数秒到数十秒
const keepAliveHttp = new http.Agent({ keepAlive: true, maxSockets: 8 });
const keepAliveHttps = new https.Agent({ keepAlive: true, maxSockets: 8 });
const DEFAULT_TARGET = "https://rd.igoodlife.com";

/**
 * 解析动态代理路径：/__proxy/<http|https>/<host[:port]>/... → { target, agent }。
 * 未带协议段时回退到默认正式环境。
 */
function routeProxyReq(req) {
  const raw = req.url ?? "/";
  const m = /^\/(https?)\/([^/?#]+)(\/.*|\?.*)?$/i.exec(raw);
  if (!m) return { target: DEFAULT_TARGET, agent: keepAliveHttps };
  const proto = m[1].toLowerCase();
  const host = m[2];
  req.url = m[3] ? (m[3].startsWith("/") ? m[3] : `/${m[3]}`) : "/";
  return {
    target: `${proto}://${host}`,
    agent: proto === "http" ? keepAliveHttp : keepAliveHttps,
  };
}

/**
 * 每个客户端用自己的固定端口（Tauri 要求），HMR 端口为 port + 1。
 * @param {number} port
 * @returns {import("vite").UserConfig}
 */
export function createViteConfig(port) {
  const host = process.env.TAURI_DEV_HOST;
  return {
    plugins: [react()],
    clearScreen: false,
    server: {
      port,
      strictPort: true,
      host: host || false,
      hmr: host ? { protocol: "ws", host, port: port + 1 } : undefined,
      // 浏览器调试用：普通浏览器受 CORS 限制，经 vite 转发到所选服务器（Tauri 里不走这里）
      proxy: {
        "/__proxy": {
          target: DEFAULT_TARGET,
          changeOrigin: true,
          agent: keepAliveHttps,
          ws: true,
          rewrite: (p) => p.replace(/^\/__proxy/, ""),
          configure(proxy) {
            const rawWeb = proxy.web.bind(proxy);
            const rawWs = proxy.ws.bind(proxy);
            proxy.web = (req, res, opts, ...rest) => rawWeb(req, res, { ...opts, ...routeProxyReq(req), changeOrigin: true }, ...rest);
            proxy.ws = (req, socket, head, opts, ...rest) => {
              const { target } = routeProxyReq(req);
              // WebSocket 升级不使用 HTTP keep-alive agent，避免与不同协议的目标冲突
              return rawWs(req, socket, head, { ...opts, target, agent: false, changeOrigin: true }, ...rest);
            };
          },
        },
      },
      watch: { ignored: ["**/src-tauri/**"] },
    },
  };
}

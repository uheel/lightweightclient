import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.igoodlife.radar.setup",
  appName: "雷达快配",
  webDir: "dist",
  server: {
    // 使用 http scheme 以避免连接客户内网 http/ws 自定义服务器时触发 WebView 混合内容拦截
    androidScheme: "http",
    cleartext: true,
  },
  ios: {
    // 预留 iOS 工程配置，后续在 macOS / CI 上执行 npx cap add ios 即可出包
    contentInset: "automatic",
    scheme: "RadarSetup",
  },
  plugins: {
    CapacitorHttp: {
      // 关闭全局 fetch 劫持，改由 @radar/core 中显式注册 CapacitorHttp.request()，
      // 既绕过 CORS，又完全不干扰 SignalR WebSocket
      enabled: false,
    },
    StatusBar: {
      backgroundColor: "#111441",
      style: "DARK",
    },
  },
};

export default config;

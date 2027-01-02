import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.igoodlife.radar.setup",
  appName: "Radar Config",
  webDir: "dist",
  server: {
    // 保持 http scheme 以支持现场运维连接客户内网无证书 http/ws 自定义服务器，避免 WebView 混合内容拦截
    androidScheme: "http",
    cleartext: true,
  },
  ios: {
    // 预留 iOS 工程配置，后续在 macOS / CI 上执行 npx cap add ios 即可出包
    contentInset: "automatic",
    scheme: "RadarConfig",
  },
  plugins: {
    App: {
      // 关闭 @capacitor/app 的常驻返回拦截，交由 PredictiveBackPlugin 动态启停以支持 Android 预见性返回
      disableBackButtonHandler: true,
    },
    CapacitorHttp: {
      // 关闭全局 fetch 劫持，改由 @radar/core 中显式注册 CapacitorHttp.request()，
      // 既绕过 CORS，又完全不干扰 SignalR WebSocket
      enabled: false,
    },
    SystemBars: {
      // 搭配 index.html 的 viewport-fit=cover：现代 WebView(>=140) 走原生 env(safe-area-inset-*)，
      // 旧版 WebView 自动由原生安全内边距兜底，消除冷启动闪跳与双倍边距
      insetsHandling: "native",
      initialViewportFitValueHint: "cover",
      style: "DEFAULT",
      hidden: false,
    },
  },
};

export default config;

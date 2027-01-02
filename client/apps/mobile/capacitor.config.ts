import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.igoodlife.radar.setup",
  appName: "Radar Config",
  webDir: "dist",
  server: {
    // 使用 http scheme 以避免连接客户内网 http/ws 自定义服务器时触发 WebView 混合内容拦截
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
    StatusBar: {
      backgroundColor: "#111B25",
      style: "DARK",
    },
  },
};

export default config;

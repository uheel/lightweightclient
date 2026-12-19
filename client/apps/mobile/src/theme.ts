import { applyStatusBarTheme } from "./native/bridge";
import { loadInstallerPrefs, type AppThemeMode } from "./storage/installerPrefs";

export function resolveTheme(mode: AppThemeMode): "light" | "dark" {
  if (mode === "dark" || mode === "light") return mode;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function applyAppTheme(mode?: AppThemeMode): "light" | "dark" {
  const effectiveMode = mode ?? loadInstallerPrefs().themeMode ?? "system";
  const resolved = resolveTheme(effectiveMode);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", resolved === "dark" ? "#0E1514" : "#F7F9FC");
    }
  }
  applyStatusBarTheme(resolved === "dark");
  return resolved;
}

export function subscribeSystemTheme(onChange: (isDark: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = (e: MediaQueryListEvent) => onChange(e.matches);
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }
  return () => {};
}

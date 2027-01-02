import { useCallback, useEffect, useRef, useState } from "react";
import { realtime } from "@radar/core/runtime";
import { getPendingAlerts, getRecentAlerts, isUrgentAlert, type MobileAlert } from "./api";

export interface MobileAlertsState {
  pending: MobileAlert[];
  pendingTotal: number;
  urgentCount: number;
  recent: MobileAlert[];
  loaded: boolean;
  loading: boolean;
  error: string;
  incoming: MobileAlert | null;
  dismissIncoming: () => void;
  reload: (opts?: { includeRecent?: boolean }) => Promise<void>;
  loadRecent: () => Promise<void>;
}

/**
 * 手机端联动告警实时监听：
 * - 订阅 SignalR Alert / AlertClose / AlertCount，短时间多条合并防抖拉取
 * - 每 60 秒兜底拉取一次，防止切后台或弱网重连期间漏推
 * - 用 watermark + knownIds 区分「新到达告警」，首次加载的历史告警不弹顶部提醒
 */
export function useMobileAlerts(
  orgId: string | undefined,
  enabled: boolean,
  onFreshAlert?: (alerts: MobileAlert[]) => void,
): MobileAlertsState {
  const [pending, setPending] = useState<MobileAlert[]>([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [recent, setRecent] = useState<MobileAlert[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [incoming, setIncoming] = useState<MobileAlert | null>(null);

  const knownRef = useRef<Set<string> | null>(null);
  const watermarkRef = useRef("");
  const toastTimerRef = useRef<number | null>(null);
  const recentLoadedRef = useRef(false);
  const recentInflightRef = useRef<Promise<void> | null>(null);
  const epochRef = useRef(0);
  const onFreshRef = useRef(onFreshAlert);
  onFreshRef.current = onFreshAlert;

  const dismissIncoming = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setIncoming(null);
  }, []);

  const loadRecent = useCallback(async () => {
    if (!enabled) return;
    if (recentInflightRef.current) return recentInflightRef.current;
    const epoch = epochRef.current;
    const p = getRecentAlerts(20)
      .then((rList) => {
        if (epochRef.current !== epoch) return;
        recentLoadedRef.current = true;
        setRecent(rList);
      })
      .catch(() => {
        /* 静默保留现有历史列表 */
      })
      .finally(() => {
        if (recentInflightRef.current === p) recentInflightRef.current = null;
      });
    recentInflightRef.current = p;
    return p;
  }, [enabled]);

  const reload = useCallback(async (opts?: { includeRecent?: boolean }) => {
    if (!enabled) return;
    const epoch = epochRef.current;
    setLoading(true);
    try {
      const pRes = await getPendingAlerts(30);
      if (epochRef.current !== epoch) return;
      const ids = new Set(pRes.list.map((x) => x.id));
      if (knownRef.current) {
        const fresh = pRes.list.filter((x) => !knownRef.current!.has(x.id) && (x.createdAt || "") >= watermarkRef.current);
        if (fresh.length > 0) {
          const top = fresh.find(isUrgentAlert) ?? fresh[0]!;
          setIncoming(top);
          if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
          toastTimerRef.current = window.setTimeout(() => {
            setIncoming(null);
            toastTimerRef.current = null;
          }, 4200);
          onFreshRef.current?.(fresh);
        }
      }
      for (const x of pRes.list) {
        if ((x.createdAt || "") > watermarkRef.current) watermarkRef.current = x.createdAt;
      }
      knownRef.current = new Set([...(knownRef.current ?? []), ...ids]);
      setPending(pRes.list);
      setPendingTotal(pRes.total);
      setError("");
      setLoaded(true);
      // 仅在抽屉实际打开过时间线时才同步刷新近期历史，启动阶段少发 3 个请求
      if (opts?.includeRecent || recentLoadedRef.current) {
        void loadRecent();
      }
    } catch (e) {
      if (epochRef.current !== epoch) return;
      setError(e instanceof Error ? e.message : "加载告警失败");
    } finally {
      if (epochRef.current === epoch) setLoading(false);
    }
  }, [enabled, loadRecent]);

  useEffect(() => {
    epochRef.current += 1;
    knownRef.current = null;
    watermarkRef.current = "";
    recentLoadedRef.current = false;
    recentInflightRef.current = null;
    setPending([]);
    setPendingTotal(0);
    setRecent([]);
    setLoaded(false);
    setLoading(false);
    setError("");
    dismissIncoming();
    if (!enabled || !orgId) return;

    // 首屏优先让位给雷达与房间列表，延迟 250ms 再拉低优先级告警
    const initTimer = window.setTimeout(() => void reload(), 250);
    let timer: number | undefined;
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void reload(), 700);
    };
    const offs = [
      realtime.on("Alert", soon),
      realtime.on("AlertClose", soon),
      realtime.on("AlertCount", soon),
    ];
    const poll = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void reload();
    }, 60_000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void reload();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      window.clearTimeout(initTimer);
      offs.forEach((off) => off());
      window.clearTimeout(timer);
      window.clearInterval(poll);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [orgId, enabled, reload, dismissIncoming]);

  const urgentCount = pending.filter(isUrgentAlert).length;

  return {
    pending,
    pendingTotal,
    urgentCount,
    recent,
    loaded,
    loading,
    error,
    incoming,
    dismissIncoming,
    reload,
    loadRecent,
  };
}

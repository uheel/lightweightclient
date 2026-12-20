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
  reload: () => Promise<void>;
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
  const onFreshRef = useRef(onFreshAlert);
  onFreshRef.current = onFreshAlert;

  const dismissIncoming = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setIncoming(null);
  }, []);

  const reload = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const [pRes, rList] = await Promise.all([
        getPendingAlerts(30),
        getRecentAlerts(20).catch(() => [] as MobileAlert[]),
      ]);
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
      setRecent(rList);
      setError("");
      setLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载告警失败");
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    knownRef.current = null;
    watermarkRef.current = "";
    setPending([]);
    setPendingTotal(0);
    setRecent([]);
    setLoaded(false);
    setError("");
    dismissIncoming();
    if (!enabled || !orgId) return;

    void reload();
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
    const poll = window.setInterval(() => void reload(), 60_000);
    return () => {
      offs.forEach((off) => off());
      window.clearTimeout(timer);
      window.clearInterval(poll);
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
  };
}

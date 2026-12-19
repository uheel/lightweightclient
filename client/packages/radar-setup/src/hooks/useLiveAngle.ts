import { useCallback, useEffect, useRef, useState } from "react";
import { isAbortError, platformNow, realtime } from "@radar/core/runtime";
import {
  getHeartbeatsSince,
  getLatestAngle,
  isResponseOk,
  isSlim,
  updateSlimAngleCache,
  writeDeviceProperties,
  type DeviceResponse,
  type Heartbeat,
} from "../api/device";
import { BUSY } from "../devices/busy";

const CONTINUOUS_PROP = "QL_radar_install";
const CONTINUOUS_MS = 70_000;
const RECENT_WINDOW_MS = 15 * 60_000;
const FAST_POLL_MS = 1500;
const NORMAL_POLL_MS = 5000;
const BUSY_RETRY_DELAY_MS = 3500;

const sameSn = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** 监听一次 set-property 的设备应答（最多等 timeoutMs，超时不抛错，避免漏推时卡住界面） */
function waitSetPropAck(sn: string, seq: string | undefined, timeoutMs = 6000): Promise<DeviceResponse | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r?: DeviceResponse) => {
      if (settled) return;
      settled = true;
      off();
      clearTimeout(timer);
      resolve(r);
    };
    const off = realtime.on("DeviceResponse", (payload) => {
      const r = payload as DeviceResponse;
      if (!sameSn(r?.sn, sn) || !/set-?property/i.test(r.command ?? "")) return;
      if (seq && r.seq !== undefined && r.seq !== null && String(r.seq) !== seq) return;
      finish(r);
    });
    const timer = setTimeout(() => finish(undefined), timeoutMs);
  });
}

export interface UseLiveAngleOptions {
  sn?: string;
  deviceType?: number;
  active?: boolean;
  onNewSample?: (hb: Heartbeat, prev?: Heartbeat) => void;
}

export interface LiveAngleState {
  hb?: Heartbeat;
  loading: boolean;
  error?: string;
  slim: boolean;
  continuousLeft: number;
  starting: boolean;
  ackNote?: string;
  /** 本次打开或本轮 70s 持续上报期间收到的新采样帧数 */
  liveCount: number;
  startContinuous: () => Promise<{ ok: boolean; message: string }>;
  refreshNow: () => Promise<void>;
}

/**
 * 实时安装角度轮询与持续上报控制（手机端与桌面端向导共用）：
 * - 绕开 getDeviceReport / getLatestSlimAngle 的 15 秒缓存与 5 分钟冷却，直接通过 getHeartbeatsSince 实时拉取最新 [10, ...] 帧；
 * - 仅在首轮最近 15 分钟为空时，再兜底查询一次历史最近角度（slim 设备默认静止时不主动上报）；
 * - 开启 QL_radar_install=1 时监听 SignalR DeviceResponse，遇 code 103 自动短延迟重试一次并立即加速轮询（1.5s）。
 */
export function useLiveAngle({ sn, deviceType, active = true, onNewSample }: UseLiveAngleOptions): LiveAngleState {
  const slim = isSlim(deviceType);
  const [hb, setHb] = useState<Heartbeat>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [continuousUntil, setContinuousUntil] = useState(0);
  const [starting, setStarting] = useState(false);
  const [ackNote, setAckNote] = useState<string>();
  const [liveCount, setLiveCount] = useState(0);
  const [tick, setTick] = useState(() => platformNow());
  const [pollTrigger, setPollTrigger] = useState(0);

  const hbRef = useRef<Heartbeat | undefined>(undefined);
  const continuousStartRef = useRef<number>(0);
  const onNewSampleRef = useRef(onNewSample);
  onNewSampleRef.current = onNewSample;

  const continuousLeft = Math.max(0, Math.ceil((continuousUntil - tick) / 1000));

  useEffect(() => {
    if (!continuousLeft) return;
    const t = setTimeout(() => setTick(platformNow()), 1000);
    return () => clearTimeout(t);
  }, [continuousLeft, tick]);

  // 切换设备时重置状态
  useEffect(() => {
    hbRef.current = undefined;
    continuousStartRef.current = 0;
    setHb(undefined);
    setError(undefined);
    setContinuousUntil(0);
    setAckNote(undefined);
    setLiveCount(0);
  }, [sn, deviceType]);

  const applyLatest = useCallback(
    (rows: Heartbeat[], countLive: boolean) => {
      if (!rows.length || !sn) return;
      const latest = rows[rows.length - 1]!;
      const prev = hbRef.current;
      const isNew =
        !prev ||
        latest.t > prev.t ||
        (latest.t === prev.t && (latest.x !== prev.x || latest.y !== prev.y || latest.z !== prev.z));
      if (!isNew) return;
      hbRef.current = latest;
      setHb(latest);
      if (slim) updateSlimAngleCache(sn, latest);
      if (countLive && prev) setLiveCount((c) => c + 1);
      else if (countLive && !prev && continuousStartRef.current > 0 && latest.t >= continuousStartRef.current - 15_000) {
        setLiveCount((c) => c + 1);
      }
      onNewSampleRef.current?.(latest, prev);
    },
    [sn, slim],
  );

  // 首轮直拉近 15 分钟（绕开缓存）；若为空且为 slim，再兜底拉一次历史最新角度
  useEffect(() => {
    if (!active || !sn) return;
    const ac = new AbortController();
    let alive = true;
    setLoading(true);
    setError(undefined);

    (async () => {
      try {
        const now = platformNow();
        const recent = await getHeartbeatsSince(sn, now - RECENT_WINDOW_MS, slim ? 30 : 8, deviceType, {
          signal: ac.signal,
          priority: "high",
        });
        if (!alive || ac.signal.aborted) return;
        if (recent.length) {
          applyLatest(recent, false);
          return;
        }
        if (slim) {
          const hist = await getLatestAngle(sn, deviceType, { signal: ac.signal, priority: "normal" }).catch((e) => {
            if (isAbortError(e)) throw e;
            return undefined;
          });
          if (!alive || ac.signal.aborted) return;
          if (hist) applyLatest([hist], false);
        }
      } catch (e) {
        if (!alive || ac.signal.aborted || isAbortError(e)) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive && !ac.signal.aborted) setLoading(false);
      }
    })();

    return () => {
      alive = false;
      ac.abort();
    };
  }, [active, sn, deviceType, slim, applyLatest]);

  // 实时轮询：持续上报期间 1.5s，常规 5s；完全绕开 15 秒缓存
  useEffect(() => {
    if (!active || !sn) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const fast = continuousLeft > 0;

    const poll = async () => {
      try {
        const now = platformNow();
        const last = hbRef.current;
        const baseFrom = last ? Math.max(last.t - 15_000, now - RECENT_WINDOW_MS) : now - RECENT_WINDOW_MS;
        const from = fast && continuousStartRef.current
          ? Math.max(Math.min(baseFrom, continuousStartRef.current - 15_000), now - RECENT_WINDOW_MS)
          : baseFrom;
        const rows = await getHeartbeatsSince(sn, from, slim ? 30 : 8, deviceType, {
          signal: ac.signal,
          priority: fast ? "high" : "normal",
        });
        if (!ac.signal.aborted) {
          setError(undefined);
          if (rows.length) {
            const latest = rows[rows.length - 1]!;
            const freshSinceStart = fast && continuousStartRef.current > 0
              ? rows.filter((r) => r.t >= continuousStartRef.current - 5_000).length
              : 0;
            if (fast && freshSinceStart > 0) setLiveCount(freshSinceStart);
            if (!last || latest.t > last.t || latest.x !== last.x || latest.y !== last.y || latest.z !== last.z) {
              applyLatest(rows, !fast);
            }
          }
        }
      } catch (e) {
        if (!ac.signal.aborted && !isAbortError(e)) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
      if (!ac.signal.aborted) {
        timer = setTimeout(poll, fast ? FAST_POLL_MS : NORMAL_POLL_MS);
      }
    };

    timer = setTimeout(poll, pollTrigger > 0 ? 0 : fast ? FAST_POLL_MS : NORMAL_POLL_MS);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [active, sn, deviceType, slim, continuousLeft > 0, pollTrigger, applyLatest]);

  const refreshNow = useCallback(async () => {
    if (!sn) return;
    setLoading(true);
    setError(undefined);
    try {
      const now = platformNow();
      const rows = await getHeartbeatsSince(sn, now - RECENT_WINDOW_MS, slim ? 30 : 8, deviceType, { priority: "high" });
      if (rows.length) {
        applyLatest(rows, true);
      } else if (slim) {
        const hist = await getLatestAngle(sn, deviceType, { priority: "high" });
        if (hist) applyLatest([hist], false);
      }
    } catch (e) {
      if (!isAbortError(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [sn, deviceType, slim, applyLatest]);

  const startContinuous = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (!sn) return { ok: false, message: "缺少设备 SN" };
    setStarting(true);
    setAckNote(undefined);
    setError(undefined);
    try {
      const sendOnce = async () => {
        const data = await writeDeviceProperties(sn, [{ propertyName: CONTINUOUS_PROP, value: 1 }], false);
        const seq = data !== undefined && data !== null && data !== -1 && data !== "-1" ? String(data) : undefined;
        return { seq, ack: await waitSetPropAck(sn, seq, 5000) };
      };

      const startAt = platformNow();
      continuousStartRef.current = startAt;
      setContinuousUntil(startAt + CONTINUOUS_MS);
      setTick(startAt);
      setLiveCount(0);
      setPollTrigger((n) => n + 1);

      let { ack } = await sendOnce();
      if (ack && ack.code === BUSY) {
        setAckNote("设备正忙（code 103），3.5 秒后自动重试…");
        await new Promise((r) => setTimeout(r, BUSY_RETRY_DELAY_MS));
        const retryAt = platformNow();
        continuousStartRef.current = retryAt;
        setContinuousUntil(retryAt + CONTINUOUS_MS);
        setTick(retryAt);
        ({ ack } = await sendOnce());
      }

      if (ack && !isResponseOk(ack.code)) {
        const msg = `${ack.message || "设备拒绝指令"}（code ${ack.code}）`;
        setAckNote(msg);
        setContinuousUntil(0);
        return { ok: false, message: msg };
      }

      if (ack && isResponseOk(ack.code)) {
        setAckNote("设备已确认开启，正在实时接收角度（约每秒 1 帧）");
      } else {
        setAckNote("指令已下发，正在持续拉取最新上报…");
      }
      setTimeout(() => setPollTrigger((n) => n + 1), 1500);
      return { ok: true, message: "已开启 70 秒实时角度上报，边调支架边看变化" };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setAckNote(`开启失败：${msg}`);
      setContinuousUntil(0);
      return { ok: false, message: `开启失败：${msg}` };
    } finally {
      setStarting(false);
    }
  }, [sn]);

  return {
    hb,
    loading,
    error,
    slim,
    continuousLeft,
    starting,
    ackNote,
    liveCount,
    startContinuous,
    refreshNow,
  };
}

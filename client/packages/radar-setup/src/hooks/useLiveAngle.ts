import { useCallback, useEffect, useRef, useState } from "react";
import { installationChannel, isAbortError, platformNow, realtime, subscribeChannels } from "@radar/core/runtime";
import {
  getHeartbeatsSince,
  getLatestAngle,
  getLatestInstallationAngle,
  getRadars,
  isResponseOk,
  isSlim,
  parseInstallationSample,
  requestAioInstallationAngle,
  supportsContinuousAngle,
  updateSlimAngleCache,
  writeDeviceProperties,
  type DeviceResponse,
  type Heartbeat,
} from "../api/device";
import { BUSY } from "../devices/busy";

const CONTINUOUS_PROP = "QL_radar_install";
const ULTRA_CONTINUOUS_MS = 70_000;
const AIO_CONTINUOUS_MS = 50_000;
const RECENT_WINDOW_MS = 15 * 60_000;
const FAST_POLL_MS = 1500;
const AIO_FALLBACK_POLL_MS = 2000;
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
  /** 设备 ID（AIO 6 型触发实时姿态上报 /latest /request 接口需要） */
  deviceId?: string;
  /** 已绑定的房间 ID（AIO 6 型触发实时姿态上报接口需要；未传时会按 SN 自动尝试查一次） */
  roomId?: string;
  active?: boolean;
  onNewSample?: (hb: Heartbeat, prev?: Heartbeat) => void;
}

export interface LiveAngleState {
  hb?: Heartbeat;
  loading: boolean;
  error?: string;
  slim: boolean;
  /** 是否支持开启实时姿态上报（AIO 6 型走 Service_radar_install，Ultra 13/15 型写 QL_radar_install=1） */
  canContinuous: boolean;
  /** 本型号单次实时上报持续秒数（AIO 约 50s，Ultra 约 70s） */
  continuousDurationSec: number;
  continuousLeft: number;
  starting: boolean;
  ackNote?: string;
  /** 本次打开或本轮持续上报期间收到的新采样帧数 */
  liveCount: number;
  startContinuous: () => Promise<{ ok: boolean; message: string }>;
  refreshNow: () => Promise<void>;
}

/**
 * 实时安装角度轮询与持续上报控制（手机端与桌面端向导共用）：
 * - AIO(6 型)：通过 POST /api/room-view/radar-installation/request 下发 Service_radar_install(start)，
 *   设备持续约 50 秒上报 QL_radar_intall，经 SignalR "radar-installation" 频道实时推送（并辅以 /latest 2s 兜底轮询）；
 * - Ultra(13/15 型)：写 QL_radar_install=1（遇 code 103 自动重试），持续约 70 秒每秒上报 [10, ...] 帧，
 *   同时订阅 SignalR "radar-installation" 与 1.5s 实时拉取（绕开 15 秒缓存与 5 分钟冷却）。
 */
export function useLiveAngle({ sn, deviceType, deviceId, roomId, active = true, onNewSample }: UseLiveAngleOptions): LiveAngleState {
  const slim = isSlim(deviceType);
  const isAio = deviceType === 6;
  const canContinuous = supportsContinuousAngle(deviceType);
  const continuousDurationSec = isAio ? Math.round(AIO_CONTINUOUS_MS / 1000) : Math.round(ULTRA_CONTINUOUS_MS / 1000);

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
  const resolvedRef = useRef<{ deviceId?: string; roomId?: string }>({ deviceId, roomId });
  resolvedRef.current = {
    deviceId: deviceId || resolvedRef.current.deviceId,
    roomId: roomId || resolvedRef.current.roomId,
  };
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
    resolvedRef.current = { deviceId, roomId };
    setHb(undefined);
    setError(undefined);
    setContinuousUntil(0);
    setAckNote(undefined);
    setLiveCount(0);
  }, [sn, deviceType]);

  // 同步外部更新后的 deviceId / roomId（如重新选择了绑定房间）
  useEffect(() => {
    if (deviceId) resolvedRef.current.deviceId = deviceId;
    if (roomId) resolvedRef.current.roomId = roomId;
  }, [deviceId, roomId]);

  const applyLatest = useCallback(
    (rows: Heartbeat[], countLive: boolean) => {
      if (!rows.length || !sn) return false;
      const latest = rows[rows.length - 1]!;
      const prev = hbRef.current;
      const isNew =
        !prev ||
        latest.t > prev.t ||
        (latest.t === prev.t && (latest.x !== prev.x || latest.y !== prev.y || latest.z !== prev.z));
      if (!isNew) return false;
      hbRef.current = latest;
      setHb(latest);
      if (slim) updateSlimAngleCache(sn, latest);
      if (countLive && prev) setLiveCount((c) => c + 1);
      else if (countLive && !prev && continuousStartRef.current > 0 && latest.t >= continuousStartRef.current - 15_000) {
        setLiveCount((c) => c + 1);
      }
      onNewSampleRef.current?.(latest, prev);
      return true;
    },
    [sn, slim],
  );

  // 订阅平台 SignalR "radar-installation:{sn}" 频道，接收 AIO / Ultra 的实时姿态推送
  useEffect(() => {
    if (!active || !sn || !canContinuous) return;
    const unsubCh = subscribeChannels([installationChannel(sn)]);
    const offMsg = realtime.on("radar-installation", (payload) => {
      const msg = payload as { sn?: string; sample?: unknown } | undefined;
      if (!msg || !sameSn(msg.sn, sn)) return;
      const parsed = parseInstallationSample(msg.sample);
      if (!parsed) return;
      const updated = applyLatest([parsed], true);
      if (updated && continuousStartRef.current > 0 && parsed.t >= continuousStartRef.current - 5_000) {
        setAckNote("实时上报中（约每秒 1 帧）");
      }
    });
    return () => {
      offMsg();
      unsubCh();
    };
  }, [active, sn, canContinuous, applyLatest]);

  // 首轮直拉近 15 分钟（绕开缓存）；AIO 有 roomId+deviceId 时优先走 /radar-installation/latest
  useEffect(() => {
    if (!active || !sn) return;
    const ac = new AbortController();
    let alive = true;
    setLoading(true);
    setError(undefined);

    (async () => {
      try {
        const rid = resolvedRef.current.roomId;
        const did = resolvedRef.current.deviceId;
        if (isAio && rid && did) {
          const latest = await getLatestInstallationAngle(rid, did, { signal: ac.signal, priority: "high" }).catch((e) => {
            if (isAbortError(e)) throw e;
            return undefined;
          });
          if (!alive || ac.signal.aborted) return;
          if (latest) {
            applyLatest([latest], false);
            return;
          }
        }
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
  }, [active, sn, deviceType, slim, isAio, deviceId, roomId, applyLatest]);

  // 实时轮询：AIO 持续上报期间用 /latest 做 2s 兜底（主通道为 SignalR）；Ultra 持续上报期间 1.5s 拉日志；常规 5s
  useEffect(() => {
    if (!active || !sn) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const fast = continuousLeft > 0;

    const poll = async () => {
      try {
        const rid = resolvedRef.current.roomId;
        const did = resolvedRef.current.deviceId;
        if (isAio && rid && did) {
          const latest = await getLatestInstallationAngle(rid, did, {
            signal: ac.signal,
            priority: fast ? "high" : "normal",
          });
          if (!ac.signal.aborted) {
            setError(undefined);
            if (latest) {
              const updated = applyLatest([latest], true);
              if (updated && fast && continuousStartRef.current > 0 && latest.t >= continuousStartRef.current - 5_000) {
                setAckNote("实时上报中（约每秒 1 帧）");
              }
            }
          }
        } else {
          const now = platformNow();
          const last = hbRef.current;
          const baseFrom = last ? Math.max(last.t - 15_000, now - RECENT_WINDOW_MS) : now - RECENT_WINDOW_MS;
          const from = fast && continuousStartRef.current
            ? Math.max(Math.min(baseFrom, continuousStartRef.current - 15_000), now - RECENT_WINDOW_MS)
            : baseFrom;
          const rows = await getHeartbeatsSince(sn, from, fast ? 40 : slim ? 30 : 8, deviceType, {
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
              if (fast && freshSinceStart > 0) setLiveCount((c) => Math.max(c, freshSinceStart));
              if (!last || latest.t > last.t || latest.x !== last.x || latest.y !== last.y || latest.z !== last.z) {
                applyLatest(rows, !fast);
              }
            }
          }
        }
      } catch (e) {
        if (!ac.signal.aborted && !isAbortError(e)) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
      if (!ac.signal.aborted) {
        const nextDelay = fast ? (isAio ? AIO_FALLBACK_POLL_MS : FAST_POLL_MS) : NORMAL_POLL_MS;
        timer = setTimeout(poll, nextDelay);
      }
    };

    const initialDelay = pollTrigger > 0 ? 0 : fast ? (isAio ? AIO_FALLBACK_POLL_MS : FAST_POLL_MS) : NORMAL_POLL_MS;
    timer = setTimeout(poll, initialDelay);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [active, sn, deviceType, slim, isAio, continuousLeft > 0, pollTrigger, applyLatest]);

  const refreshNow = useCallback(async () => {
    if (!sn) return;
    setLoading(true);
    setError(undefined);
    try {
      const rid = resolvedRef.current.roomId;
      const did = resolvedRef.current.deviceId;
      if (isAio && rid && did) {
        const latest = await getLatestInstallationAngle(rid, did, { priority: "high" });
        if (latest) {
          applyLatest([latest], true);
          return;
        }
      }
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
  }, [sn, deviceType, slim, isAio, applyLatest]);

  const startContinuous = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (!sn) return { ok: false, message: "缺少设备 SN" };
    setStarting(true);
    setAckNote(undefined);
    setError(undefined);
    try {
      // AIO(6 型)：调用房间安装姿态请求接口（下发 Service_radar_install start，持续约 50 秒）
      if (isAio) {
        let did = resolvedRef.current.deviceId;
        let rid = resolvedRef.current.roomId;
        if (!did || !rid) {
          const list = await getRadars({ priority: "high" }).catch(() => []);
          const hit = list.find((d) => sameSn(d.sn, sn));
          if (hit) {
            did = did || hit.id;
            rid = rid || hit.roomId;
            resolvedRef.current = { deviceId: did, roomId: rid };
          }
        }
        if (!did || !rid) {
          const msg = "AIO 雷达需先绑定房间后才能开启实时姿态上报";
          setAckNote(msg);
          return { ok: false, message: msg };
        }

        const startAt = platformNow();
        continuousStartRef.current = startAt;
        setLiveCount(0);

        const res = await requestAioInstallationAngle(rid, did, { priority: "high" });
        const reqMs = res.requestedAt ? Date.parse(res.requestedAt) : NaN;
        const effectiveStart = Number.isFinite(reqMs) && reqMs > 1e12 ? reqMs : platformNow();
        continuousStartRef.current = effectiveStart;
        setContinuousUntil(effectiveStart + AIO_CONTINUOUS_MS);
        setTick(platformNow());
        setAckNote("指令已发送，等待雷达上报实时姿态（持续约 50 秒）");
        setTimeout(() => setPollTrigger((n) => n + 1), 1800);
        return { ok: true, message: "已开启 50 秒实时姿态上报，边调支架边看变化" };
      }

      // Ultra(13/15 型)：写属性 QL_radar_install=1（持续约 70 秒）
      const sendOnce = async () => {
        const data = await writeDeviceProperties(sn, [{ propertyName: CONTINUOUS_PROP, value: 1 }], false);
        const seq = data !== undefined && data !== null && data !== -1 && data !== "-1" ? String(data) : undefined;
        return { seq, ack: await waitSetPropAck(sn, seq, 5000) };
      };

      const startAt = platformNow();
      continuousStartRef.current = startAt;
      setContinuousUntil(startAt + ULTRA_CONTINUOUS_MS);
      setTick(startAt);
      setLiveCount(0);
      setPollTrigger((n) => n + 1);

      let { ack } = await sendOnce();
      if (ack && ack.code === BUSY) {
        setAckNote("设备正忙（code 103），3.5 秒后自动重试…");
        await new Promise((r) => setTimeout(r, BUSY_RETRY_DELAY_MS));
        const retryAt = platformNow();
        continuousStartRef.current = retryAt;
        setContinuousUntil(retryAt + ULTRA_CONTINUOUS_MS);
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
  }, [sn, isAio]);

  return {
    hb,
    loading,
    error,
    slim,
    canContinuous,
    continuousDurationSec,
    continuousLeft,
    starting,
    ackNote,
    liveCount,
    startContinuous,
    refreshNow,
  };
}

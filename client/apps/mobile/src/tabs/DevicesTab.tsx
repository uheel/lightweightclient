import { useEffect, useMemo, useState } from "react";
import { Bell, Compass, Eye, RefreshCw, Search, Send, SlidersHorizontal } from "lucide-react";
import { ALARM_POSTURES, BED_POSTURES, freshVitals, POSTURE, type RealtimeState } from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import { radarElements, roomSize, type Room } from "@radar/setup/api/room";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import { mountOf, type QlConfig } from "@radar/setup/rooms/qinglan";
import { reissueRadarConfig } from "@radar/setup/setup/engine";
import { alertLocationText, type MobileAlert } from "../alerts/api";
import { fetchRadarsCached, fetchRoomDesignCached, fetchRoomsCached, peekRadars, peekRooms } from "../cache/dataCache";
import { BottomSheet } from "../components/BottomSheet";
import { LiveVerifyCanvas } from "../components/LiveVerifyCanvas";
import { MobileAngleCalibrator } from "../components/MobileAngleCalibrator";
import { useToast } from "../components/Toast";

type FilterKey = "all" | "online" | "offline" | "pending";

interface RadarRow extends Radar {
  roomObj?: Room;
  pendingReason?: string;
}

function buildRadarRows(list: Radar[], rooms: Room[]): RadarRow[] {
  const roomMap = new Map(rooms.map((r) => [r.id, r]));
  return list
    .filter((d) => !d.isDisabled)
    .map((d) => {
      const roomObj = d.roomId ? roomMap.get(d.roomId) : undefined;
      let pendingReason: string | undefined;
      if (!d.roomId) pendingReason = "未绑定房间";
      else if (!d.isOnline) pendingReason = "设备离线";
      return { ...d, roomObj, pendingReason };
    });
}

/** 运维端「非对称 Bento 空间网格」设备总览 */
export function DevicesTab({
  orgId,
  refreshKey,
  active = true,
  orgName,
  userInitial,
  rtState,
  alertCount,
  urgentAlertCount,
  onOpenAlerts,
  jumpAlert,
  onJumpAlertConsumed,
  onOpenProfile,
  onConfigureDevice,
}: {
  orgId: string;
  refreshKey: number;
  active?: boolean;
  orgName: string;
  userInitial: string;
  rtState: RealtimeState;
  alertCount: number;
  urgentAlertCount: number;
  onOpenAlerts: () => void;
  jumpAlert?: MobileAlert | null;
  onJumpAlertConsumed?: () => void;
  onOpenProfile: () => void;
  onConfigureDevice: (d: Radar) => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [radars, setRadars] = useState<RadarRow[]>(() =>
    buildRadarRows(peekRadars(orgId) ?? [], peekRooms(orgId) ?? []),
  );
  const [filter, setFilter] = useState<FilterKey>("all");
  const [keyword, setKeyword] = useState("");
  const [busySn, setBusySn] = useState<string>();
  const [batching, setBatching] = useState(false);

  const [selected, setSelected] = useState<RadarRow>();
  const [selectedCfg, setSelectedCfg] = useState<QlConfig>();
  const [selectedSize, setSelectedSize] = useState<{ w: number; l: number }>({ w: 3.6, l: 4.0 });
  const [sheetMode, setSheetMode] = useState<"menu" | "angle" | "live">("menu");

  const sns = useMemo(() => radars.slice(0, 40).map((d) => d.sn), [radars]);
  const liveMap = useLiveMap(sns, !active);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(t);
  }, [active]);

  async function load(force = false) {
    setLoading(true);
    try {
      let latestRadars = peekRadars(orgId) ?? [];
      let latestRooms = peekRooms(orgId) ?? [];
      // 雷达列表先到先渲染，不等待房间列表完成；跳过无用的楼栋/楼层/床位查询
      const pRadars = fetchRadarsCached(orgId, force).then((list) => {
        latestRadars = list;
        setRadars(buildRadarRows(latestRadars, latestRooms));
      });
      const pRooms = fetchRoomsCached(orgId, force)
        .then((rList) => {
          latestRooms = rList;
          if (latestRadars.length) setRadars(buildRadarRows(latestRadars, latestRooms));
        })
        .catch(() => {});
      await Promise.all([pRadars, pRooms]);
    } catch (e) {
      toast(`加载设备失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const cachedR = peekRadars(orgId);
    if (cachedR) setRadars(buildRadarRows(cachedR, peekRooms(orgId) ?? []));
    void load(refreshKey > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, refreshKey]);

  // 从告警中心点击「查看点位」时，自动定位对应设备并打开实时点位图
  useEffect(() => {
    if (!jumpAlert || !radars.length) return;
    const hit =
      (jumpAlert.roomId && radars.find((r) => r.roomId === jumpAlert.roomId)) ||
      (jumpAlert.roomName && radars.find((r) => r.roomName === jumpAlert.roomName)) ||
      (jumpAlert.roomName && radars.find((r) => r.roomName?.includes(jumpAlert.roomName!) || r.deviceName?.includes(jumpAlert.roomName!)));
    onJumpAlertConsumed?.();
    if (hit) {
      void openDevice(hit, "live");
    } else {
      toast(`未找到「${alertLocationText(jumpAlert)}」对应的在线雷达`, "info");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpAlert, radars]);

  const enriched = useMemo(() => {
    return radars.map((d) => {
      const live = liveMap[d.sn];
      const online = live?.online ?? d.isOnline;
      const vitals = online ? freshVitals(live, now) : { active: false };
      const isAlarm = live?.posture !== undefined && ALARM_POSTURES.has(live.posture);
      const isBed = live?.posture !== undefined && BED_POSTURES.has(live.posture);
      const isActive = isAlarm || isBed || live?.presence === 1;
      const stateCls: "alarm" | "bed" | "ok" | "empty" | "online" | "offline" = !online
        ? "offline"
        : isAlarm
          ? "alarm"
          : isBed
            ? "bed"
            : live?.presence === 1
              ? "ok"
              : live?.presence === 0
                ? "empty"
                : "online";
      const postureText =
        !online
          ? "离线"
          : isAlarm
            ? POSTURE[live!.posture!] ?? "告警"
            : isBed
              ? "在床"
              : live?.presence === 1
                ? POSTURE[live!.posture!] ?? "有人"
                : live?.presence === 0
                  ? "无人"
                  : "在线";
      const priority = isAlarm ? 0 : isBed ? 1 : live?.presence === 1 ? 2 : online ? (live?.presence === 0 ? 4 : 3) : 5;
      return { ...d, live, vitals, liveOnline: online, isAlarm, isBed, isActive, postureText, stateCls, priority };
    });
  }, [radars, liveMap, now]);

  const counts = useMemo(
    () => ({
      all: enriched.length,
      online: enriched.filter((d) => d.liveOnline).length,
      offline: enriched.filter((d) => !d.liveOnline).length,
      pending: enriched.filter((d) => !d.roomId || !d.liveOnline).length,
    }),
    [enriched],
  );

  const visible = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return enriched
      .filter((d) => {
        if (filter === "online" && !d.liveOnline) return false;
        if (filter === "offline" && d.liveOnline) return false;
        if (filter === "pending" && d.roomId && d.liveOnline) return false;
        if (!q) return true;
        return d.sn.toLowerCase().includes(q) || (d.deviceName ?? "").toLowerCase().includes(q) || (d.roomName ?? "").toLowerCase().includes(q);
      })
      .sort((a, b) => a.priority - b.priority);
  }, [enriched, filter, keyword]);

  // 决定哪些卡片升级为跨两列暗色 Hero Bento 卡
  const heroIds = useMemo(() => {
    const set = new Set<string>();
    const active = visible.filter((d) => d.isActive);
    for (const d of active.slice(0, 2)) set.add(d.id);
    if (set.size === 0) {
      const firstOnline = visible.find((d) => d.liveOnline);
      if (firstOnline) set.add(firstOnline.id);
    }
    return set;
  }, [visible]);

  async function openDevice(d: RadarRow, initialMode: "menu" | "angle" | "live" = "menu") {
    setSelected(d);
    setSheetMode(initialMode);
    setSelectedCfg(undefined);
    if (d.roomId) {
      try {
        const design = await fetchRoomDesignCached(orgId, d.roomId);
        const sz = roomSize(design, d.roomObj);
        setSelectedSize({ w: Math.max(1.5, Number((sz.width / 100).toFixed(1))), l: Math.max(1.5, Number((sz.height / 100).toFixed(1))) });
        const el = radarElements(design).find((e) => e.sn?.toLowerCase() === d.sn.toLowerCase());
        setSelectedCfg(el?.qingLanConfig);
      } catch {
        /* 忽略 */
      }
    }
  }

  async function handleReissueOne(d: RadarRow, cfgOverride?: QlConfig) {
    if (!d.roomId) return toast("该设备还未绑定房间，请先点「进入快配重配」", "warn");
    if (!ZONE_TYPES.has(d.deviceType ?? 0)) return toast("该型号无需下发区域参数", "info");
    setBusySn(d.sn);
    try {
      let cfg = cfgOverride;
      if (!cfg) {
        const design = await fetchRoomDesignCached(orgId, d.roomId);
        cfg = radarElements(design).find((e) => e.sn?.toLowerCase() === d.sn.toLowerCase())?.qingLanConfig;
      }
      if (!cfg) throw new Error("房间布置中尚未找到该雷达的区域配置，请先快配保存");
      await reissueRadarConfig(d.sn, cfg);
      toast(`${d.deviceName || d.sn} 配置已补发成功`, "ok");
    } catch (e) {
      toast(`补发失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusySn(undefined);
    }
  }

  async function handleBatchReissue() {
    const targets = enriched.filter((d) => d.liveOnline && d.roomId && ZONE_TYPES.has(d.deviceType ?? 0));
    if (!targets.length) return toast("当前没有可补发的在线已绑房雷达", "info");
    setBatching(true);
    let ok = 0;
    let fail = 0;
    for (const d of targets) {
      try {
        const design = await fetchRoomDesignCached(orgId, d.roomId!);
        const cfg = radarElements(design).find((e) => e.sn?.toLowerCase() === d.sn.toLowerCase())?.qingLanConfig;
        if (!cfg) continue;
        await reissueRadarConfig(d.sn, cfg);
        ok++;
      } catch {
        fail++;
      }
    }
    setBatching(false);
    toast(`批量补发完成：成功 ${ok} 台${fail ? `，失败 ${fail} 台` : ""}`, fail ? "warn" : "ok");
  }

  const rtOk = rtState === "connected";
  const rtWarn = rtState === "connecting" || rtState === "reconnecting";

  return (
    <div className="m-scroll m-pro-devices">
      {/* 轻量顶部栏 */}
      <div className="m-pro-bar">
        <div>
          <b>全部设备</b>
          <span className="m-pro-bar-sub">
            <i className={`m-rt-dot${rtOk ? " ok" : rtWarn ? " warn" : ""}`} />
            {orgName} · {counts.online} 在线 / {counts.all} 总计
          </span>
        </div>
        <div className="m-row" style={{ gap: 8 }}>
          <button
            type="button"
            className={`m-bell-btn${urgentAlertCount > 0 ? " has-alarm" : ""}`}
            onClick={onOpenAlerts}
            aria-label={`告警中心，${alertCount} 条待处理`}
          >
            <Bell size={15} />
            {alertCount > 0 && (
              <span className="m-bell-badge">{alertCount > 99 ? "99+" : alertCount}</span>
            )}
          </button>
          <button type="button" className="m-round-icon-btn" onClick={() => void load(true)} aria-label="刷新">
            <RefreshCw size={15} className={loading ? "spin" : undefined} />
          </button>
          <button type="button" className="m-avatar-btn" onClick={onOpenProfile} aria-label="工作台设置">
            {userInitial}
          </button>
        </div>
      </div>

      {/* 紧凑搜索与筛选 */}
      <div style={{ position: "relative", marginBottom: 10 }}>
        <Search size={15} color="#71717A" style={{ position: "absolute", left: 12, top: 13 }} />
        <input
          className="m-input"
          style={{ height: 40, paddingLeft: 34, fontSize: 13, borderRadius: 12 }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜房间、设备名或 SN"
        />
      </div>

      <div className="m-filter-row" style={{ marginBottom: 10 }}>
        {(
          [
            ["all", `全部 ${counts.all}`],
            ["online", `在线 ${counts.online}`],
            ["offline", `离线 ${counts.offline}`],
            ["pending", `待处理 ${counts.pending}`],
          ] as [FilterKey, string][]
        ).map(([k, label]) => (
          <button key={k} type="button" className={`m-filter-pill${filter === k ? " active" : ""}`} onClick={() => setFilter(k)}>
            {label}
          </button>
        ))}
      </div>

      {counts.online > 0 && (
        <button
          type="button"
          className="m-btn m-btn-soft m-btn-block m-btn-sm"
          style={{ marginBottom: 12, borderRadius: 12 }}
          disabled={batching}
          onClick={() => void handleBatchReissue()}
        >
          <Send size={13} /> {batching ? "正在批量补发…" : "批量补发当前在线已绑房雷达配置"}
        </button>
      )}

      {/* 非对称 Bento 空间网格 */}
      {visible.length === 0 ? (
        <div className="m-card" style={{ textAlign: "center", padding: 28, color: "var(--rc-text-muted)" }}>
          {loading ? "正在加载空间设备…" : "没有符合筛选条件的雷达"}
        </div>
      ) : (
        <div className="m-bento-grid">
          {visible.map((d) => {
            const isHero = heroIds.has(d.id);
            if (isHero) {
              return (
                <button
                  key={d.id}
                  type="button"
                  className={`m-bento-hero${d.isAlarm ? " alarm" : ""}`}
                  onClick={() => void openDevice(d)}
                >
                  <div className="m-bento-hero-top">
                    <div style={{ textAlign: "left", minWidth: 0 }}>
                      <b>{d.roomName || d.deviceName || "未命名房间"}</b>
                      <span className="mono">{d.sn}</span>
                    </div>
                    <span className={`m-bento-badge ${d.stateCls}`}>
                      {d.postureText}
                    </span>
                  </div>

                  <div className="m-bento-hero-metrics">
                    <div>
                      <small>心率 BPM</small>
                      <b className="mono">{d.vitals.heartRate ?? "—"}</b>
                    </div>
                    <div>
                      <small>呼吸 RPM</small>
                      <b className="mono">{d.vitals.respiratoryRate ?? "—"}</b>
                    </div>
                    <div style={{ marginLeft: "auto", textAlign: "right" }}>
                      <small>操作</small>
                      <span className="m-bento-cta">进入控制台 →</span>
                    </div>
                  </div>
                </button>
              );
            }

            return (
              <button key={d.id} type="button" className={`m-bento-tile${!d.liveOnline ? " offline" : ""}`} onClick={() => void openDevice(d)}>
                <div className="m-bento-tile-top">
                  <span className={`m-status-dot ${d.stateCls}`} />
                  <span className="mono small muted">…{d.sn.slice(-4)}</span>
                </div>
                <div className="m-bento-tile-body">
                  <b>{d.roomName || d.deviceName || "未命名"}</b>
                  <small className={`m-state-text ${d.stateCls}`}>
                    {!d.roomId ? "未绑房间" : d.postureText}
                    {d.firmwareVersion ? ` · FW ${d.firmwareVersion}` : ""}
                  </small>
                </div>
              </button>
            );
          })}
        </div>
      )}

      <BottomSheet
        open={!!selected}
        title={
          sheetMode === "angle"
            ? `${selected?.deviceName || selected?.sn} · 实时角度`
            : sheetMode === "live"
              ? `${selected?.deviceName || selected?.sn} · 实时验收`
              : selected?.deviceName || selected?.sn || "设备操作"
        }
        onClose={() => setSelected(undefined)}
      >
        {selected && sheetMode === "menu" && (
          <div>
            <div className="m-info-banner" style={{ marginBottom: 12 }}>
              <div className="mono">SN: {selected.sn}</div>
              <div>房间：{selected.roomName || "未绑定"} · 状态：{selected.isOnline ? "在线" : "离线"}</div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                className="m-btn m-btn-primary m-btn-block"
                onClick={() => {
                  const target = selected;
                  setSelected(undefined);
                  onConfigureDevice(target);
                }}
              >
                <SlidersHorizontal size={16} /> 重新配置设备
              </button>
              <button type="button" className="m-btn m-btn-block" onClick={() => setSheetMode("angle")}>
                <Compass size={16} /> 实时安装角度校准
              </button>
              <button type="button" className="m-btn m-btn-block" onClick={() => setSheetMode("live")}>
                <Eye size={16} /> 实时平面图查看
              </button>
              {ZONE_TYPES.has(selected.deviceType ?? 0) && selected.roomId && (
                <button
                  type="button"
                  className="m-btn m-btn-soft m-btn-block"
                  disabled={busySn === selected.sn}
                  onClick={() => void handleReissueOne(selected, selectedCfg)}
                >
                  <Send size={16} /> {busySn === selected.sn ? "正在补发…" : "一键补发区域配置"}
                </button>
              )}
            </div>
          </div>
        )}

        {selected && sheetMode === "angle" && (
          <>
            <MobileAngleCalibrator
              sn={selected.sn}
              deviceType={selected.deviceType}
              deviceId={selected.id}
              roomId={selected.roomId}
              installType={selectedCfg && mountOf(selectedCfg) === 0 ? 0 : 1}
              online={!!(liveMap[selected.sn]?.online ?? selected.isOnline)}
            />
            <button type="button" className="m-btn m-btn-block" style={{ marginTop: 12 }} onClick={() => setSheetMode("menu")}>
              返回设备菜单
            </button>
          </>
        )}

        {selected && sheetMode === "live" && (
          <>
            <LiveVerifyCanvas sn={selected.sn} roomWidthM={selectedSize.w} roomLongM={selectedSize.l} config={selectedCfg} />
            <button type="button" className="m-btn m-btn-block" style={{ marginTop: 12 }} onClick={() => setSheetMode("menu")}>
              返回设备菜单
            </button>
          </>
        )}
      </BottomSheet>
    </div>
  );
}

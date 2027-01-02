import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BedDouble,
  Bell,
  ChevronDown,
  ChevronRight,
  Heart,
  LayoutGrid,
  MoonStar,
  RefreshCw,
  Rows2,
  Search,
  Send,
  User,
  Wind,
  Wrench,
} from "lucide-react";
import { platformNow, type RealtimeState } from "@radar/core/runtime";
import {
  emptyDeliveryIndex,
  findLatestPointAcceptanceBySn,
  type DeliveryOrgIndex,
} from "@radar/setup/api/delivery";
import type { Radar } from "@radar/setup/api/device";
import { radarElements, roomSize, type Room } from "@radar/setup/api/room";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import type { QlConfig as RadarLayoutConfig } from "@radar/setup/rooms/qinglan";
import { reissueRadarConfig } from "@radar/setup/setup/engine";
import { alertLocationText, type MobileAlert } from "../alerts/api";
import {
  fetchDeliveryIndexCached,
  fetchRadarsCached,
  fetchRoomDesignCached,
  fetchRoomsCached,
  peekDeliveryIndex,
  peekRadars,
  peekRooms,
} from "../cache/dataCache";
import { subscribeDeliveryChanges } from "../delivery/syncEngine";
import { DeviceOpsDetailView, type OpsDetailTab } from "../components/DeviceOpsDetailView";
import { OpsWorkOrderRmaSheet } from "../components/OpsWorkOrderRmaSheet";
import { PredictiveBackSurface, type PredictiveBackSurfaceHandle } from "../components/PredictiveBackSurface";
import { useToast } from "../components/Toast";
import { BACK_PRIORITY } from "../native/predictiveBack";
import { loadInstallerPrefs, setProDevicesLayout, type ProDevicesLayout } from "../storage/installerPrefs";
import { deriveDeviceTelemetry } from "./proDeviceMetrics";

type FilterKey = "all" | "online" | "offline" | "unaccepted" | "pending";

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

/** 运维端设备台账总览（实时状态 + 资产验收台账合一，点击进入 4 分栏全屏设备运维页） */
export function DevicesTab({
  orgId,
  refreshKey,
  active = true,
  orgName,
  canSwitchOrg = false,
  onOpenOrgPicker,
  userInitial,
  rtState,
  alertCount,
  urgentAlertCount,
  onOpenAlerts,
  jumpAlert,
  onJumpAlertConsumed,
  onOpenProfile,
  onDockVisibleChange,
  keepDetailWhileInactive = false,
  onConfigureDevice,
}: {
  orgId: string;
  refreshKey: number;
  active?: boolean;
  orgName: string;
  canSwitchOrg?: boolean;
  onOpenOrgPicker?: () => void;
  userInitial: string;
  rtState: RealtimeState;
  alertCount: number;
  urgentAlertCount: number;
  onOpenAlerts: () => void;
  jumpAlert?: MobileAlert | null;
  onJumpAlertConsumed?: () => void;
  onOpenProfile: () => void;
  onDockVisibleChange?: (visible: boolean) => void;
  keepDetailWhileInactive?: boolean;
  onConfigureDevice: (d: Radar) => void;
}) {
  const toast = useToast();
  const listUnderlayRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const detailSurfaceRef = useRef<PredictiveBackSurfaceHandle>(null);

  const [loading, setLoading] = useState(false);
  const [radars, setRadars] = useState<RadarRow[]>(() =>
    buildRadarRows(peekRadars(orgId) ?? [], peekRooms(orgId) ?? []),
  );
  const [deliveryIndex, setDeliveryIndex] = useState<DeliveryOrgIndex>(
    () => peekDeliveryIndex(orgId) ?? emptyDeliveryIndex(),
  );
  const [filter, setFilter] = useState<FilterKey>("all");
  const [keyword, setKeyword] = useState("");
  const [layout, setLayout] = useState<ProDevicesLayout>(
    () => loadInstallerPrefs().proDevicesLayout ?? "double",
  );
  const [batching, setBatching] = useState(false);

  const [selected, setSelected] = useState<RadarRow>();
  const [detailInitialTab, setDetailInitialTab] = useState<OpsDetailTab>("debug");
  const [selectedCfg, setSelectedCfg] = useState<RadarLayoutConfig>();
  const [selectedSize, setSelectedSize] = useState<{ w: number; l: number }>({ w: 3.6, l: 4.0 });
  const [opsRmaOpen, setOpsRmaOpen] = useState(false);
  const designSeqRef = useRef(0);

  const activeSelected = useMemo(
    () => (selected ? (radars.find((r) => r.id === selected.id) ?? selected) : undefined),
    [selected, radars],
  );

  const sns = useMemo(() => radars.slice(0, 60).map((d) => d.sn), [radars]);
  const liveMap = useLiveMap(sns, !active);
  const [now, setNow] = useState(() => platformNow());

  useLayoutEffect(() => {
    if (!active) return;
    onDockVisibleChange?.(!activeSelected);
    return () => onDockVisibleChange?.(true);
  }, [active, activeSelected, onDockVisibleChange]);

  useEffect(() => {
    setSelected(undefined);
    setSelectedCfg(undefined);
    designSeqRef.current++;
  }, [orgId]);

  useEffect(() => {
    if (!active && !keepDetailWhileInactive) {
      setSelected(undefined);
    }
  }, [active, keepDetailWhileInactive]);

  useEffect(() => {
    if (!active || !activeSelected) return;
    const roomId = activeSelected.roomId;
    if (!roomId) {
      designSeqRef.current++;
      setSelectedCfg(undefined);
      setSelectedSize({ w: 3.6, l: 4.0 });
      return;
    }
    const seq = ++designSeqRef.current;
    const snLower = activeSelected.sn.toLowerCase();
    const roomObj = activeSelected.roomObj;
    fetchRoomDesignCached(orgId, roomId)
      .then((design) => {
        if (seq !== designSeqRef.current) return;
        const sz = roomSize(design, roomObj);
        setSelectedSize({
          w: Math.max(1.5, Number((sz.width / 100).toFixed(1))),
          l: Math.max(1.5, Number((sz.height / 100).toFixed(1))),
        });
        const el = radarElements(design).find((e) => e.sn?.toLowerCase() === snLower);
        setSelectedCfg(el?.qingLanConfig);
      })
      .catch(() => {
        /* 忽略 */
      });
  }, [active, orgId, refreshKey, activeSelected?.id, activeSelected?.sn, activeSelected?.roomId]);

  useEffect(() => {
    if (!active) return;
    setNow(platformNow());
    const t = window.setInterval(() => setNow(platformNow()), 5000);
    return () => window.clearInterval(t);
  }, [active]);

  async function load(force = false) {
    setLoading(true);
    try {
      let latestRadars = peekRadars(orgId) ?? [];
      let latestRooms = peekRooms(orgId) ?? [];
      const pRadars = fetchRadarsCached(orgId, force).then((list) => {
        latestRadars = list;
        const rows = buildRadarRows(latestRadars, latestRooms);
        setRadars(rows);
      });
      const pRooms = fetchRoomsCached(orgId, force)
        .then((rList) => {
          latestRooms = rList;
          if (latestRadars.length) setRadars(buildRadarRows(latestRadars, latestRooms));
        })
        .catch(() => {});
      const pDelivery = fetchDeliveryIndexCached(orgId, force)
        .then(setDeliveryIndex)
        .catch(() => {});
      await Promise.all([pRadars, pRooms, pDelivery]);
    } catch (e) {
      toast(`加载设备失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const cachedR = peekRadars(orgId);
    if (cachedR) setRadars(buildRadarRows(cachedR, peekRooms(orgId) ?? []));
    setDeliveryIndex(peekDeliveryIndex(orgId) ?? emptyDeliveryIndex());
    void load(refreshKey > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, refreshKey]);

  useEffect(() => {
    return subscribeDeliveryChanges(() => {
      void fetchDeliveryIndexCached(orgId, true)
        .then(setDeliveryIndex)
        .catch(() => {});
    });
  }, [orgId]);

  // 从告警中心点击「查看点位」时，定位对应设备并打开详情页「调试」分栏
  useEffect(() => {
    if (!jumpAlert || !radars.length) return;
    const hit =
      (jumpAlert.roomId && radars.find((r) => r.roomId === jumpAlert.roomId)) ||
      (jumpAlert.roomName && radars.find((r) => r.roomName === jumpAlert.roomName)) ||
      (jumpAlert.roomName && radars.find((r) => r.roomName?.includes(jumpAlert.roomName!) || r.deviceName?.includes(jumpAlert.roomName!)));
    onJumpAlertConsumed?.();
    if (hit) {
      void openDevice(hit, "debug");
    } else {
      toast(`未找到「${alertLocationText(jumpAlert)}」对应的在线雷达`, "info");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpAlert, radars]);

  const enriched = useMemo(() => {
    return radars.map((d) => {
      const live = liveMap[d.sn];
      const telemetry = deriveDeviceTelemetry(d, live, now);
      const platformPointAcc = findLatestPointAcceptanceBySn(deliveryIndex, d.sn);
      const linkedSurvey = d.roomId
        ? deliveryIndex.surveys.find((s) => s.roomId === d.roomId)
        : undefined;
      return {
        ...d,
        live,
        platformPointAcc,
        linkedSurvey,
        accepted: !!platformPointAcc?.passed,
        telemetry,
        liveOnline: telemetry.online,
        isAlarm: telemetry.isAlarm,
        isBed: telemetry.isBed,
        isActive: telemetry.isActive,
        postureText: telemetry.badgeText,
        stateCls: telemetry.stateCls,
        priority: telemetry.priority,
      };
    });
  }, [radars, liveMap, now, deliveryIndex]);

  const counts = useMemo(
    () => ({
      all: enriched.length,
      online: enriched.filter((d) => d.liveOnline).length,
      offline: enriched.filter((d) => !d.liveOnline).length,
      accepted: enriched.filter((d) => d.accepted).length,
      unaccepted: enriched.filter((d) => !d.accepted).length,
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
        if (filter === "unaccepted" && d.accepted) return false;
        if (filter === "pending" && d.roomId && d.liveOnline) return false;
        if (!q) return true;
        return (
          d.sn.toLowerCase().includes(q) ||
          (d.deviceName ?? "").toLowerCase().includes(q) ||
          (d.roomName ?? "").toLowerCase().includes(q) ||
          (d.firmwareVersion ?? "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.priority - b.priority);
  }, [enriched, filter, keyword]);

  function handleToggleLayout() {
    const next: ProDevicesLayout = layout === "double" ? "single" : "double";
    setLayout(next);
    setProDevicesLayout(next);
    toast(next === "single" ? "已切换为单列详细视图" : "已切换为双列网格视图", "info");
  }

  function openDevice(d: RadarRow, initialTab: OpsDetailTab = "debug") {
    setSelected((prev) => {
      if (prev?.id !== d.id) {
        setSelectedCfg(undefined);
        setSelectedSize({ w: 3.6, l: 4.0 });
      }
      return d;
    });
    setDetailInitialTab(initialTab);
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
    <div className="m-pb-stack">
      <div
        ref={listUnderlayRef}
        className="m-scroll m-pro-devices"
        aria-hidden={!!activeSelected}
        style={activeSelected ? { pointerEvents: "none" } : undefined}
      >
        {/* 顶部栏 */}
        <div className="m-pro-bar">
          <div style={{ minWidth: 0 }}>
            <b>设备台账</b>
            <span className="m-pro-bar-sub">
              <i className={`m-rt-dot${rtOk ? " ok" : rtWarn ? " warn" : ""}`} />
              {canSwitchOrg && onOpenOrgPicker ? (
                <button
                  type="button"
                  className="m-org-trigger pro"
                  onClick={onOpenOrgPicker}
                  aria-label={`当前机构 ${orgName}，点击搜索切换`}
                >
                  <span>{orgName}</span>
                  <ChevronDown size={12} />
                </button>
              ) : (
                <span>{orgName}</span>
              )}
              <span>· {counts.online}/{counts.all} 在线</span>
            </span>
          </div>
          <div className="m-row" style={{ gap: 8 }}>
            <button
              type="button"
              className="m-round-icon-btn"
              onClick={() => setOpsRmaOpen(true)}
              aria-label="一键扫码换机"
              title="一键扫码换机"
            >
              <Wrench size={15} />
            </button>
            <button
              type="button"
              className={`m-round-icon-btn${layout === "single" ? " active" : ""}`}
              onClick={handleToggleLayout}
              aria-label={layout === "double" ? "切换为单列详细视图" : "切换为双列网格视图"}
              title={layout === "double" ? "切换为单列详细视图" : "切换为双列网格视图"}
            >
              {layout === "double" ? <Rows2 size={15} /> : <LayoutGrid size={15} />}
            </button>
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

        {/* 轻量资产统计条 */}
        <div
          className="m-grid-4"
          style={{
            gap: 6,
            marginBottom: 10,
            padding: "8px 10px",
            borderRadius: 12,
            background: "var(--md-surface-card)",
            border: "1px solid var(--rc-border)",
            textAlign: "center",
          }}
        >
          <div>
            <div className="mono" style={{ fontWeight: 700, fontSize: 15 }}>{counts.all}</div>
            <div className="small muted" style={{ fontSize: 10.5 }}>总资产</div>
          </div>
          <div>
            <div className="mono" style={{ fontWeight: 700, fontSize: 15, color: "var(--md-ok-fg, #059669)" }}>{counts.online}</div>
            <div className="small muted" style={{ fontSize: 10.5 }}>在线</div>
          </div>
          <div>
            <div className="mono" style={{ fontWeight: 700, fontSize: 15, color: "var(--rc-primary)" }}>
              {counts.accepted}
            </div>
            <div className="small muted" style={{ fontSize: 10.5 }}>已验收</div>
          </div>
          <div>
            <div className="mono" style={{ fontWeight: 700, fontSize: 15, color: counts.pending ? "var(--md-warn-fg, #d97706)" : undefined }}>
              {counts.pending}
            </div>
            <div className="small muted" style={{ fontSize: 10.5 }}>待处理</div>
          </div>
        </div>

        {/* 搜索与筛选 */}
        <div style={{ position: "relative", marginBottom: 10 }}>
          <Search size={15} color="#71717A" style={{ position: "absolute", left: 12, top: 13 }} />
          <input
            className="m-input"
            style={{ height: 40, paddingLeft: 34, fontSize: 13, borderRadius: 12 }}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜房间、设备名、SN 或固件版本"
          />
        </div>

        <div className="m-filter-row" style={{ marginBottom: 10 }}>
          {(
            [
              ["all", `全部 ${counts.all}`],
              ["online", `在线 ${counts.online}`],
              ["offline", `离线 ${counts.offline}`],
              ["unaccepted", `未验收 ${counts.unaccepted}`],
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

        {/* 设备台账列表 */}
        {visible.length === 0 ? (
          <div className="m-card" style={{ textAlign: "center", padding: 28, color: "var(--rc-text-muted)" }}>
            {loading ? "正在加载空间设备…" : "没有符合筛选条件的雷达"}
          </div>
        ) : layout === "double" ? (
          <div className="m-bento-grid">
            {visible.map((d) => (
              <button
                key={d.id}
                type="button"
                className={`m-bento-tile${d.isAlarm ? " alarm" : ""}${!d.liveOnline ? " offline" : ""}`}
                onClick={() => void openDevice(d, "debug")}
              >
                <div className="m-bento-tile-top">
                  <div className="m-row" style={{ gap: 5 }}>
                    <span className={`m-status-dot ${d.stateCls}`} />
                    {d.accepted && <span className="m-chip ok" style={{ fontSize: 9.5, padding: "0 5px" }}>已验</span>}
                  </div>
                  <span className="mono small muted">…{d.sn.slice(-4)}</span>
                </div>
                <div className="m-bento-tile-body">
                  <b>{d.roomName || d.deviceName || "未命名"}</b>
                  <small className={`m-state-text ${d.stateCls}`}>
                    {!d.roomId ? "未绑房间" : d.postureText}
                    {d.firmwareVersion ? ` · ${d.firmwareVersion}` : ""}
                  </small>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="m-pro-single-list">
            {visible.map((d) => {
              const tm = d.telemetry;
              const title = d.roomName || d.deviceName || "未命名";
              const showDevSub = !!(d.roomName && d.deviceName && d.deviceName !== d.roomName);
              const presenceText =
                tm.presence.kind === "present" && tm.presence.targets && tm.presence.targets > 1
                  ? `${tm.presence.label} · ${tm.presence.targets}人`
                  : tm.presence.label;
              const bedText =
                tm.bed.duration && tm.bed.kind !== "unknown"
                  ? `${tm.bed.label} ${tm.bed.duration}`
                  : tm.bed.label;
              return (
                <button
                  key={d.id}
                  type="button"
                  className={`m-pro-single-card${tm.isAlarm ? " alarm" : ""}${!tm.online ? " offline" : ""}`}
                  onClick={() => void openDevice(d, "debug")}
                >
                  <span className={`m-pro-single-rail ${tm.stateCls}`} aria-hidden="true" />

                  <div className="m-pro-single-head">
                    <div className="m-pro-single-title">
                      <span className={`m-status-dot ${tm.stateCls}`} />
                      <b>{title}</b>
                      <span className="m-pro-single-sub mono">
                        …{d.sn.slice(-4)}
                        {showDevSub ? ` · ${d.deviceName}` : ""}
                      </span>
                    </div>
                    <div className="m-pro-single-badges">
                      {d.accepted && <span className="m-care-badge ok m-pro-mini-badge">已验收</span>}
                      {!d.roomId && <span className="m-care-badge warn m-pro-mini-badge">未绑房</span>}
                      <span className={`m-care-badge ${tm.stateCls} m-pro-mini-badge`}>{tm.badgeText}</span>
                    </div>
                  </div>

                  <div className="m-pro-single-strip">
                    <div className="m-pro-single-metric">
                      <span className="m-pro-single-metric-label">
                        <Heart size={12} /> 心率
                      </span>
                      <div className="m-pro-single-metric-val">
                        <b className={`mono${tm.heartRate === undefined ? " muted" : ""}`}>
                          {tm.heartRate ?? "—"}
                        </b>
                        {tm.heartRate !== undefined && <small>bpm</small>}
                      </div>
                    </div>

                    <div className="m-pro-single-metric divider">
                      <span className="m-pro-single-metric-label">
                        <Wind size={12} /> 呼吸
                        {tm.breathIssue && (
                          <em className={`m-pro-breath-tag ${tm.breathIssue.level}`}>{tm.breathIssue.text}</em>
                        )}
                      </span>
                      <div className="m-pro-single-metric-val">
                        <b
                          className={`mono${
                            tm.breathIssue
                              ? ` issue-${tm.breathIssue.level}`
                              : tm.respiratoryRate === undefined
                                ? " muted"
                                : ""
                          }`}
                        >
                          {tm.respiratoryRate ?? "—"}
                        </b>
                        {tm.respiratoryRate !== undefined && <small>rpm</small>}
                      </div>
                    </div>

                    <div className="m-pro-single-metric divider sleep">
                      <span className="m-pro-single-metric-label">
                        <MoonStar size={12} /> 睡眠
                      </span>
                      <div className="m-pro-single-sleep-val">
                        {tm.sleep.label && tm.sleep.kind ? (
                          <span className={`m-sleep-stage ${tm.sleep.kind}`}>{tm.sleep.label}</span>
                        ) : (
                          <b className="mono muted">—</b>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="m-pro-single-foot">
                    <div className="m-pro-single-states">
                      <span className="m-pro-single-state">
                        <User size={12} />
                        <b className={`m-pro-state-val ${tm.presence.kind}`}>{presenceText}</b>
                      </span>
                      <span className="m-pro-single-state">
                        <BedDouble size={12} />
                        <b className={`m-pro-state-val bed-${tm.bed.kind}`}>{bedText}</b>
                      </span>
                      <span className="m-pro-single-state">
                        <Activity size={12} />
                        <span>姿态</span>
                        <b
                          className={`m-pro-state-val${
                            tm.posture.alarm
                              ? " alarm"
                              : tm.posture.label
                                ? " posture"
                                : " muted"
                          }`}
                        >
                          {tm.posture.label ?? "—"}
                        </b>
                      </span>
                    </div>
                    <ChevronRight size={14} className="m-pro-single-arrow" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 压暗遮罩 */}
      {activeSelected && <div ref={scrimRef} className="m-pb-underlay-scrim" aria-hidden="true" />}

      {/* 全屏 4 分栏设备运维详情页 */}
      {activeSelected && (
        <PredictiveBackSurface
          enabled={active}
          priority={BACK_PRIORITY.SUBVIEW}
          hasUnderlay={true}
          underlayRef={listUnderlayRef}
          scrimRef={scrimRef}
          surfaceRef={detailSurfaceRef}
          onBack={() => setSelected(undefined)}
          className="m-pb-fill m-pb-overlay"
        >
          <DeviceOpsDetailView
            device={activeSelected}
            roomObj={activeSelected.roomObj}
            online={!!(liveMap[activeSelected.sn]?.online ?? activeSelected.isOnline)}
            layoutCfg={selectedCfg}
            roomSizeM={selectedSize}
            deliveryPointSummary={findLatestPointAcceptanceBySn(deliveryIndex, activeSelected.sn)}
            linkedSurvey={
              activeSelected.roomId
                ? deliveryIndex.surveys.find((s) => s.roomId === activeSelected.roomId)
                : undefined
            }
            initialTab={detailInitialTab}
            onBack={() => (detailSurfaceRef.current ? detailSurfaceRef.current.triggerBack() : setSelected(undefined))}
            onConfigureDevice={(d) => onConfigureDevice(d)}
            onMutated={() => void load(true)}
          />
        </PredictiveBackSurface>
      )}

      <OpsWorkOrderRmaSheet
        open={opsRmaOpen}
        onClose={() => setOpsRmaOpen(false)}
        onCompleted={() => void load(true)}
      />
    </div>
  );
}

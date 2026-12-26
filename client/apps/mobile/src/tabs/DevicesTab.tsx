import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  BedDouble,
  Bell,
  Bluetooth,
  ChevronDown,
  ChevronRight,
  Compass,
  Eye,
  Heart,
  LayoutGrid,
  MoonStar,
  RefreshCw,
  Rows2,
  Search,
  Send,
  SlidersHorizontal,
  User,
  Wind,
} from "lucide-react";
import { platformNow, session, type RealtimeState } from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import { radarElements, roomSize, type Room } from "@radar/setup/api/room";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import { classifyRadarSn, networkTypeLabel } from "@radar/setup/qr";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import { mountOf, type QlConfig } from "@radar/setup/rooms/qinglan";
import { reissueRadarConfig } from "@radar/setup/setup/engine";
import { alertLocationText, type MobileAlert } from "../alerts/api";
import { fetchRadarsCached, fetchRoomDesignCached, fetchRoomsCached, peekRadars, peekRooms } from "../cache/dataCache";
import { BottomSheet } from "../components/BottomSheet";
import { LiveVerifyCanvas } from "../components/LiveVerifyCanvas";
import { MobileAngleCalibrator } from "../components/MobileAngleCalibrator";
import { ProvisioningSheet } from "../components/ProvisioningSheet";
import { useToast } from "../components/Toast";
import {
  getCachedBtInfo,
  loadInstallerPrefs,
  setProDevicesLayout,
  type ProDevicesLayout,
} from "../storage/installerPrefs";
import { deriveDeviceTelemetry } from "./proDeviceMetrics";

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

/** 运维端设备总览（支持双列网格与单列详细体征卡切换） */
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
  onConfigureDevice: (d: Radar) => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [radars, setRadars] = useState<RadarRow[]>(() =>
    buildRadarRows(peekRadars(orgId) ?? [], peekRooms(orgId) ?? []),
  );
  const [filter, setFilter] = useState<FilterKey>("all");
  const [keyword, setKeyword] = useState("");
  const [layout, setLayout] = useState<ProDevicesLayout>(
    () => loadInstallerPrefs().proDevicesLayout ?? "double",
  );
  const [busySn, setBusySn] = useState<string>();
  const [batching, setBatching] = useState(false);

  const [selected, setSelected] = useState<RadarRow>();
  const [selectedCfg, setSelectedCfg] = useState<QlConfig>();
  const [selectedSize, setSelectedSize] = useState<{ w: number; l: number }>({ w: 3.6, l: 4.0 });
  const [sheetMode, setSheetMode] = useState<"menu" | "angle" | "live">("menu");
  const [provTarget, setProvTarget] = useState<RadarRow>();

  const sns = useMemo(() => radars.slice(0, 60).map((d) => d.sn), [radars]);
  const liveMap = useLiveMap(sns, !active);
  const [now, setNow] = useState(() => platformNow());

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
      const telemetry = deriveDeviceTelemetry(d, live, now);
      return {
        ...d,
        live,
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

  function handleToggleLayout() {
    const next: ProDevicesLayout = layout === "double" ? "single" : "double";
    setLayout(next);
    setProDevicesLayout(next);
    toast(next === "single" ? "已切换为单列详细视图" : "已切换为双列网格视图", "info");
  }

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
        <div style={{ minWidth: 0 }}>
          <b>全部设备</b>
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
            <span>· {counts.online} 在线 / {counts.all} 总计</span>
          </span>
        </div>
        <div className="m-row" style={{ gap: 8 }}>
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

      {/* 设备列表：双列统一网格 / 单列方案 A 仪表条形卡 */}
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
              onClick={() => void openDevice(d)}
            >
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
                onClick={() => void openDevice(d)}
              >
                <span className={`m-pro-single-rail ${tm.stateCls}`} aria-hidden="true" />

                {/* 行 1：房间标题 + 短 SN/设备名 + 主状态徽标 */}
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
                    {!d.roomId && <span className="m-care-badge warn m-pro-mini-badge">未绑房</span>}
                    <span className={`m-care-badge ${tm.stateCls} m-pro-mini-badge`}>{tm.badgeText}</span>
                  </div>
                </div>

                {/* 行 2：核心体征 + 睡眠三列条 */}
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

                {/* 行 3：存在 / 在床离床 / 人员姿态 三联状态行 */}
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
        {selected && sheetMode === "menu" && (() => {
          const netType = classifyRadarSn(selected.sn).networkType;
          return (
            <div>
              <div className="m-info-banner" style={{ marginBottom: 12 }}>
                <div className="mono">SN: {selected.sn}</div>
                <div>
                  房间：{selected.roomName || "未绑定"} · 状态：{selected.isOnline ? "在线" : "离线"}
                  {netType !== "unknown" ? ` · ${networkTypeLabel(netType)}` : ""}
                </div>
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
                {netType !== "4g" && (
                  <button
                    type="button"
                    className={selected.isOnline ? "m-btn m-btn-block" : "m-btn m-btn-soft m-btn-block"}
                    onClick={() => {
                      const target = selected;
                      setSelected(undefined);
                      setProvTarget(target);
                    }}
                  >
                    <Bluetooth size={16} /> {selected.isOnline ? "蓝牙重新配网（换 Wi-Fi / 服务器）" : "蓝牙一键配网"}
                  </button>
                )}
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
                {netType === "4g" && (
                  <button
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm m-btn-block"
                    style={{ marginTop: 2, color: "var(--rc-text-muted)" }}
                    onClick={() => {
                      const target = selected;
                      setSelected(undefined);
                      setProvTarget(target);
                    }}
                  >
                    <Bluetooth size={14} /> 蓝牙高级配置（4G 无需 Wi-Fi，仅改服务器）
                  </button>
                )}
              </div>
            </div>
          );
        })()}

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

      <ProvisioningSheet
        open={!!provTarget}
        onClose={() => {
          setProvTarget(undefined);
          void load(true);
        }}
        sn={provTarget?.sn}
        deviceType={provTarget?.deviceType}
        online={!!(provTarget && (liveMap[provTarget.sn]?.online ?? provTarget.isOnline))}
        btName={provTarget ? getCachedBtInfo(provTarget.sn)?.btName : undefined}
        btMac={provTarget ? getCachedBtInfo(provTarget.sn)?.btMac : undefined}
        serverUrl={session.get()?.server}
        snRegistered={true}
        onOnlineDetected={() => void load(true)}
      />
    </div>
  );
}

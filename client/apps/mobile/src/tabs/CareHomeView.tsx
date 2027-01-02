import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  ChevronDown,
  GalleryHorizontalEnd,
  LayoutList,
  RefreshCw,
} from "lucide-react";
import { onPlatformTimeZone, platformNow, type RealtimeState } from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import type { Room } from "@radar/setup/api/room";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import { alertLocationText, type MobileAlert } from "../alerts/api";
import type { MobileAlertsState } from "../alerts/useMobileAlerts";
import {
  fetchMembersCached,
  fetchRadarsCached,
  fetchRoomsCached,
  peekMembers,
  peekRadars,
  peekRooms,
  type CareMember,
} from "../cache/dataCache";
import { buildCareRooms, findRoomForAlert } from "../care/roomModel";
import { CareRoomList } from "../components/care/CareRoomList";
import { CareRoomPager } from "../components/care/CareRoomPager";
import {
  PredictiveBackSurface,
  type PredictiveBackSurfaceHandle,
} from "../components/PredictiveBackSurface";
import { useToast } from "../components/Toast";
import { BACK_PRIORITY } from "../native/predictiveBack";
import type { UserHomeViewMode } from "../storage/installerPrefs";

/**
 * 新版用户端主视图（版本 A：单房全景画卷 · 无底栏）
 * - 纯看护定位：查看房间实时状态、平面图、昨夜睡眠、守护动态，以及针对单个设备开关已配置的告警
 * - 支持首页展示方式在「卡片式滑动」与「列表总览」之间即时切换并持久化
 */
export function CareHomeView({
  orgId,
  orgName,
  canSwitchOrg = false,
  onOpenOrgPicker,
  userInitial,
  rtState,
  homeView,
  onChangeHomeView,
  alerts,
  onOpenAlerts,
  jumpAlert,
  onJumpAlertConsumed,
  onOpenProfile,
}: {
  orgId: string;
  orgName: string;
  canSwitchOrg?: boolean;
  onOpenOrgPicker?: () => void;
  userInitial: string;
  rtState: RealtimeState;
  homeView: UserHomeViewMode;
  onChangeHomeView: (mode: UserHomeViewMode) => void;
  alerts: MobileAlertsState;
  onOpenAlerts: () => void;
  jumpAlert?: MobileAlert | null;
  onJumpAlertConsumed?: () => void;
  onOpenProfile: () => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [radars, setRadars] = useState<Radar[]>(() => (peekRadars(orgId) ?? []).filter((d) => !d.isDisabled));
  const [rooms, setRooms] = useState<Room[]>(() => peekRooms(orgId) ?? []);
  const [members, setMembers] = useState<CareMember[]>(() => peekMembers(orgId) ?? []);
  const [activeRoomId, setActiveRoomId] = useState<string>();
  /** 列表模式下点进单房详情时为 true，左上角展示「返回列表」 */
  const [listDetailOpen, setListDetailOpen] = useState(false);
  /** 手动刷新时递增，通知卡片页按最新优先级重排房间顺序 */
  const [pagerOrderVersion, setPagerOrderVersion] = useState(0);
  const listUnderlayRef = useRef<HTMLDivElement>(null);
  const listScrimRef = useRef<HTMLDivElement>(null);
  const detailSurfaceRef = useRef<PredictiveBackSurfaceHandle>(null);

  const sns = useMemo(() => radars.slice(0, 60).map((d) => d.sn), [radars]);
  const liveMap = useLiveMap(sns, false);
  const [now, setNow] = useState(() => platformNow());

  useEffect(() => {
    setNow(platformNow());
    const offTz = onPlatformTimeZone(() => setNow(platformNow()));
    const onVisibility = () => {
      if (document.visibilityState === "visible") setNow(platformNow());
    };
    document.addEventListener("visibilitychange", onVisibility);
    const t = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      setNow(platformNow());
    }, 5000);
    return () => {
      offTz();
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(t);
    };
  }, [orgId]);

  useEffect(() => {
    if (alerts.pending.length > 0) setNow(platformNow());
  }, [alerts.pending]);

  // 首次告警基线就绪后，低优先级补拉近期守护动态，让单房卡底部的「本房近期动态」直接可见
  useEffect(() => {
    if (alerts.loaded && alerts.recent.length === 0) {
      void alerts.loadRecent();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alerts.loaded, orgId]);

  // 切回卡片模式时自动复位列表详情覆盖状态
  useEffect(() => {
    if (homeView === "card") setListDetailOpen(false);
  }, [homeView]);

  async function load(force = false) {
    setLoading(true);
    try {
      const pRadars = fetchRadarsCached(orgId, force).then((list) => {
        setRadars(list.filter((d) => !d.isDisabled));
      });
      const pRooms = fetchRoomsCached(orgId, force)
        .then((rList) => setRooms(rList))
        .catch(() => {});
      const pMembers = fetchMembersCached(orgId, force)
        .then((mList) => setMembers(mList))
        .catch(() => {});
      await Promise.all([pRadars, pRooms, pMembers]);
    } catch (e) {
      toast(`刷新失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const cachedR = peekRadars(orgId);
    if (cachedR) setRadars(cachedR.filter((d) => !d.isDisabled));
    const cachedRm = peekRooms(orgId);
    if (cachedRm) setRooms(cachedRm);
    const cachedM = peekMembers(orgId);
    if (cachedM) setMembers(cachedM);
    setListDetailOpen(false);
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId]);

  const careRooms = useMemo(
    () =>
      buildCareRooms({
        radars,
        rooms,
        members,
        liveMap,
        pendingAlerts: alerts.pending,
        recentAlerts: alerts.recent,
        now,
      }),
    [radars, rooms, members, liveMap, alerts.pending, alerts.recent, now],
  );

  // 保持当前房间有效；无选中时默认选中排序首位（异常告警房优先）
  useEffect(() => {
    if (!careRooms.length) {
      setActiveRoomId(undefined);
      return;
    }
    if (!activeRoomId || !careRooms.some((r) => r.id === activeRoomId)) {
      setActiveRoomId(careRooms[0]!.id);
    }
  }, [careRooms, activeRoomId]);

  // 从告警抽屉点击「查看点位」时，自动定位到对应房间
  useEffect(() => {
    if (!jumpAlert || !careRooms.length) return;
    const hit = findRoomForAlert(careRooms, jumpAlert);
    onJumpAlertConsumed?.();
    if (hit) {
      setActiveRoomId(hit.id);
      if (homeView === "list") setListDetailOpen(true);
    } else {
      toast(`未找到「${alertLocationText(jumpAlert)}」对应的房间`, "info");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpAlert, careRooms, homeView]);

  const rtOk = rtState === "connected";
  const isListDetail = homeView === "list" && listDetailOpen && careRooms.length > 0;

  function handleToggleView() {
    const next: UserHomeViewMode = homeView === "card" ? "list" : "card";
    setListDetailOpen(false);
    onChangeHomeView(next);
    toast(next === "card" ? "已切换为卡片式滑动首页" : "已切换为列表式首页", "info");
  }

  function renderTopActions(showViewToggle: boolean) {
    return (
      <div className="m-row" style={{ gap: 8 }}>
        {showViewToggle && (
          <button
            type="button"
            className="m-round-icon-btn"
            onClick={handleToggleView}
            aria-label={homeView === "card" ? "切换为列表视图" : "切换为卡片视图"}
            title={homeView === "card" ? "切换为列表视图" : "切换为卡片视图"}
          >
            {homeView === "card" ? <LayoutList size={16} /> : <GalleryHorizontalEnd size={16} />}
          </button>
        )}

        <button
          type="button"
          className={`m-round-icon-btn m-icon-badge-wrap${alerts.urgentCount > 0 ? " alarm" : ""}`}
          onClick={onOpenAlerts}
          aria-label="告警动态"
        >
          <Bell size={15} />
          {alerts.pendingTotal > 0 && (
            <span className="m-icon-badge">
              {alerts.pendingTotal > 99 ? "99+" : alerts.pendingTotal}
            </span>
          )}
        </button>

        <button
          type="button"
          className="m-round-icon-btn"
          onClick={() => {
            setPagerOrderVersion((v) => v + 1);
            void load(true);
            void alerts.reload({ includeRecent: true });
          }}
          aria-label="刷新"
        >
          <RefreshCw size={15} className={loading ? "spin" : undefined} />
        </button>

        <button
          type="button"
          className="m-avatar-btn"
          onClick={onOpenProfile}
          aria-label="个人与设置"
        >
          {userInitial}
        </button>
      </div>
    );
  }

  return (
    <div className="m-pb-stack">
      <div
        ref={listUnderlayRef}
        className="m-care-shell"
        aria-hidden={isListDetail}
        style={isListDetail ? { pointerEvents: "none" } : undefined}
      >
        {/* 极简吸顶顶栏（无底部导航栏） */}
        <header className="m-care-topbar">
          <div className="m-simple-org">
            {canSwitchOrg && onOpenOrgPicker ? (
              <button
                type="button"
                className="m-org-trigger simple"
                onClick={onOpenOrgPicker}
                aria-label={`当前机构 ${orgName}，点击搜索切换`}
              >
                <span>{orgName}</span>
                <ChevronDown size={14} />
              </button>
            ) : (
              <span>{orgName}</span>
            )}
            <span className={`m-simple-rt${rtOk ? " ok" : ""}`}>
              <i /> {rtOk ? "实时守护中" : "同步中"}
            </span>
          </div>
          {renderTopActions(true)}
        </header>

        {/* 内容主体 */}
        {careRooms.length === 0 ? (
          <div className="m-care-empty-wrap">
            <div className="m-care-empty-card">
              <h3>{loading ? "正在加载房间数据…" : "暂无守护中的房间"}</h3>
              <p>
                {loading
                  ? "请稍候，正在同步当前机构的房间与设备状态"
                  : "当前账号下还没有已启用的看护房间，请联系运维人员完成设备安装与绑定。"}
              </p>
              {!loading && (
                <button
                  type="button"
                  className="m-btn m-btn-soft"
                  onClick={() => void load(true)}
                >
                  <RefreshCw size={14} /> 重新加载
                </button>
              )}
            </div>
          </div>
        ) : homeView === "card" ? (
          <CareRoomPager
            key={orgId}
            orgId={orgId}
            rooms={careRooms}
            orderResetKey={`${orgId}:${pagerOrderVersion}`}
            activeRoomId={activeRoomId}
            now={now}
            onSelectRoom={setActiveRoomId}
            onOpenAlerts={onOpenAlerts}
          />
        ) : (
          <CareRoomList
            rooms={careRooms}
            urgentAlertCount={alerts.urgentCount}
            onSelectRoom={(id) => {
              setActiveRoomId(id);
              setListDetailOpen(true);
            }}
            onOpenAlerts={onOpenAlerts}
          />
        )}
      </div>

      {/* 列表模式点进单房详情时作为覆盖层挂载，侧滑/点击返回均执行双层曲线过渡且保留列表滚动位置 */}
      {isListDetail && (
        <>
          <div ref={listScrimRef} className="m-pb-underlay-scrim" aria-hidden="true" />
          <PredictiveBackSurface
            enabled={true}
            priority={BACK_PRIORITY.SUBVIEW}
            hasUnderlay={true}
            underlayRef={listUnderlayRef}
            scrimRef={listScrimRef}
            surfaceRef={detailSurfaceRef}
            onBack={() => setListDetailOpen(false)}
            className="m-care-shell m-pb-overlay"
          >
            <header className="m-care-topbar">
              <button
                type="button"
                className="m-care-back-btn"
                onClick={() => detailSurfaceRef.current?.triggerBack()}
              >
                <ArrowLeft size={17} />
                <span>返回列表</span>
              </button>
              {renderTopActions(false)}
            </header>
            <CareRoomPager
              key={`${orgId}:detail`}
              orgId={orgId}
              rooms={careRooms}
              orderResetKey={`${orgId}:${pagerOrderVersion}`}
              activeRoomId={activeRoomId}
              now={now}
              onSelectRoom={setActiveRoomId}
              onOpenAlerts={onOpenAlerts}
            />
          </PredictiveBackSurface>
        </>
      )}
    </div>
  );
}

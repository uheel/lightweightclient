import { useEffect, useMemo, useState } from "react";
import { BellRing, ChevronRight, Compass, Eye, Heart, RefreshCw, Settings2, Wind } from "lucide-react";
import { ALARM_POSTURES, BED_POSTURES, freshVitals, POSTURE, type RealtimeState } from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import { radarElements, roomSize, type Room } from "@radar/setup/api/room";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import { mountOf, type QlConfig } from "@radar/setup/rooms/qinglan";
import { alertLocationText, alertShortTime, isUrgentAlert, type MobileAlert } from "../alerts/api";
import type { MobileAlertsState } from "../alerts/useMobileAlerts";
import { fetchRadarsCached, fetchRoomDesignCached, fetchRoomsCached, peekRadars, peekRooms } from "../cache/dataCache";
import { BottomSheet } from "../components/BottomSheet";
import { LiveVerifyCanvas } from "../components/LiveVerifyCanvas";
import { MobileAngleCalibrator } from "../components/MobileAngleCalibrator";
import { useToast } from "../components/Toast";

/** 家属 / 护理端「守护头条 + 杂志大卡」首页 */
export function SimpleRoomsTab({
  orgId,
  refreshKey,
  active = true,
  orgName,
  userInitial,
  rtState,
  alerts,
  onOpenAlerts,
  jumpAlert,
  onJumpAlertConsumed,
  onOpenProfile,
  onGoSetup,
  onReconfigure,
}: {
  orgId: string;
  refreshKey: number;
  active?: boolean;
  orgName: string;
  userInitial: string;
  rtState: RealtimeState;
  alerts: MobileAlertsState;
  onOpenAlerts: () => void;
  jumpAlert?: MobileAlert | null;
  onJumpAlertConsumed?: () => void;
  onOpenProfile: () => void;
  onGoSetup: () => void;
  onReconfigure: (d: Radar) => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [radars, setRadars] = useState<Radar[]>(() => (peekRadars(orgId) ?? []).filter((d) => !d.isDisabled));
  const [rooms, setRooms] = useState<Room[]>(() => peekRooms(orgId) ?? []);
  const [activeId, setActiveId] = useState<string>();

  const [selected, setSelected] = useState<Radar>();
  const [selectedCfg, setSelectedCfg] = useState<QlConfig>();
  const [selectedSize, setSelectedSize] = useState({ w: 3.6, l: 4.0 });
  const [sheetMode, setSheetMode] = useState<"live" | "angle">("live");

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
      // 仅按需并行拉取雷达与房间（跳过无用的楼栋/楼层/床位），且雷达先到先渲染不互相阻塞
      const pRadars = fetchRadarsCached(orgId, force).then((list) => {
        setRadars(list.filter((d) => !d.isDisabled));
      });
      const pRooms = fetchRoomsCached(orgId, force)
        .then((rList) => setRooms(rList))
        .catch(() => {});
      await Promise.all([pRadars, pRooms]);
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
    void load(refreshKey > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, refreshKey]);

  // 从告警抽屉点击「查看点位」时，自动定位对应房间并打开实时点位图
  useEffect(() => {
    if (!jumpAlert || !radars.length) return;
    const hit =
      (jumpAlert.roomId && radars.find((r) => r.roomId === jumpAlert.roomId)) ||
      (jumpAlert.roomName && radars.find((r) => r.roomName === jumpAlert.roomName)) ||
      (jumpAlert.roomName && radars.find((r) => r.roomName?.includes(jumpAlert.roomName!) || r.deviceName?.includes(jumpAlert.roomName!)));
    onJumpAlertConsumed?.();
    if (hit) {
      setActiveId(hit.id);
      void openRoom(hit, "live");
    } else {
      toast(`未找到「${alertLocationText(jumpAlert)}」对应的在线雷达`, "info");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpAlert, radars]);

  const items = useMemo(() => {
    const mapped = radars.map((d) => {
      const live = liveMap[d.sn];
      const online = live?.online ?? d.isOnline;
      const vitals = online ? freshVitals(live, now) : { active: false };
      const isAlarm = live?.posture !== undefined && ALARM_POSTURES.has(live.posture);
      const isBed = live?.posture !== undefined && BED_POSTURES.has(live.posture);
      let badgeText = "守护中";
      let badgeCls: "ok" | "online" | "bed" | "empty" | "offline" | "alarm" = "online";
      let summary = "雷达在线守护中，状态正常";
      let priority = 3;

      if (!online) {
        badgeText = "未连网";
        badgeCls = "offline";
        summary = "设备暂未连上网，请检查电源或 Wi-Fi";
        priority = 5;
      } else if (isAlarm) {
        badgeText = POSTURE[live!.posture!] ?? "需要关注";
        badgeCls = "alarm";
        summary = "检测到异常姿态提醒，请尽快确认房间情况";
        priority = 0;
      } else if (isBed) {
        badgeText = "在床安睡";
        badgeCls = "bed";
        summary =
          vitals.heartRate || vitals.respiratoryRate
            ? "呼吸与心率稳定在床上，一切安稳"
            : "当前正在床上休息，状态平稳";
        priority = 1;
      } else if (live?.presence === 1) {
        badgeText = live.posture !== undefined ? POSTURE[live.posture] ?? "有人活动" : "有人活动";
        badgeCls = "ok";
        summary = "检测到房间内有人正常活动";
        priority = 2;
      } else if (live?.presence === 0) {
        badgeText = "房间无人";
        badgeCls = "empty";
        summary = "设备在线，当前房间无人";
        priority = 4;
      }
      return { d, live, vitals, online, isAlarm, badgeText, badgeCls, summary, priority };
    });
    return mapped.sort((a, b) => a.priority - b.priority);
  }, [radars, liveMap, now]);

  useEffect(() => {
    if (!items.length) {
      setActiveId(undefined);
      return;
    }
    if (!activeId || !items.some((x) => x.d.id === activeId)) {
      setActiveId(items[0].d.id);
    }
  }, [items, activeId]);

  async function openRoom(d: Radar, mode: "live" | "angle") {
    setSelected(d);
    setSheetMode(mode);
    setSelectedCfg(undefined);
    if (d.roomId) {
      try {
        const design = await fetchRoomDesignCached(orgId, d.roomId);
        const r = rooms.find((x) => x.id === d.roomId);
        const sz = roomSize(design, r);
        setSelectedSize({
          w: Math.max(1.5, Number((sz.width / 100).toFixed(1))),
          l: Math.max(1.5, Number((sz.height / 100).toFixed(1))),
        });
        const el = radarElements(design).find((e) => e.sn?.toLowerCase() === d.sn.toLowerCase());
        setSelectedCfg(el?.qingLanConfig);
      } catch {
        /* 忽略 */
      }
    }
  }

  const onlineCnt = items.filter((x) => x.online).length;
  const alarmCnt = items.filter((x) => x.isAlarm).length;
  const topAlert = alerts.pending.find(isUrgentAlert) ?? alerts.pending[0];
  const topAlertUrgent = topAlert ? isUrgentAlert(topAlert) : false;
  const alertRoomNames = useMemo(
    () => new Set(alerts.pending.filter(isUrgentAlert).map((a) => a.roomName).filter(Boolean) as string[]),
    [alerts.pending],
  );
  const focus = items.find((x) => x.d.id === activeId) ?? items[0];
  const rtOk = rtState === "connected";

  return (
    <div className="m-scroll m-simple-home">
      {/* 极简留白顶栏 */}
      <div className="m-simple-bar">
        <div className="m-simple-org">
          <span>{orgName}</span>
          <span className={`m-simple-rt${rtOk ? " ok" : ""}`}>
            <i /> {rtOk ? "实时守护中" : "同步中"}
          </span>
        </div>
        <div className="m-row" style={{ gap: 8 }}>
          <button type="button" className="m-round-icon-btn" onClick={() => void load(true)} aria-label="刷新">
            <RefreshCw size={15} className={loading ? "spin" : undefined} />
          </button>
          <button type="button" className="m-avatar-btn" onClick={onOpenProfile} aria-label="个人与设置">
            {userInitial}
          </button>
        </div>
      </div>

      {/* 自然语言守护头条 */}
      <h1 className="m-ed-headline">
        {alarmCnt > 0 || alerts.urgentCount > 0 ? (
          <>
            需要立即关注，
            <br />
            <span className="alarm">
              {alerts.urgentCount > 0
                ? `${alerts.urgentCount} 条紧急提醒。`
                : `${alarmCnt} 间房有异常提醒。`}
            </span>
          </>
        ) : onlineCnt > 0 ? (
          <>
            此刻一切安稳，
            <br />
            <span>{onlineCnt} 间房正在守护。</span>
          </>
        ) : loading ? (
          <>
            正在读取
            <br />
            <span>各房间实时状态…</span>
          </>
        ) : (
          <>
            还没有守护中的房间，
            <br />
            <span>去装第一台雷达吧。</span>
          </>
        )}
      </h1>

      {!focus ? (
        <div className="m-ed-hero empty">
          <p className="muted" style={{ margin: "0 0 16px", fontSize: 14, lineHeight: 1.6 }}>
            只需 4 步图文引导，扫码贴墙即可开始守护家人安全。
          </p>
          <button type="button" className="m-btn m-btn-primary m-btn-lg m-btn-block" onClick={onGoSetup}>
            去添加第一台雷达
          </button>
        </div>
      ) : (
        <>
          {/* 横向房间切换胶囊 */}
          {items.length > 1 && (
            <div className="m-ed-pills" role="tablist">
              {items.map((item) => {
                const label = item.d.roomName || item.d.deviceName || `尾号${item.d.sn.slice(-4)}`;
                const hasUrgentAlert = !!(item.d.roomName && alertRoomNames.has(item.d.roomName));
                return (
                  <button
                    key={item.d.id}
                    type="button"
                    role="tab"
                    aria-selected={focus.d.id === item.d.id}
                    className={`m-ed-pill${focus.d.id === item.d.id ? " active" : ""}${item.isAlarm || hasUrgentAlert ? " alarm" : ""}`}
                    onClick={() => setActiveId(item.d.id)}
                  >
                    {(item.isAlarm || hasUrgentAlert) && <i />}
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {/* 杂志式焦点守护大卡 */}
          <article className={`m-ed-hero${focus.isAlarm ? " alarm" : ""}`}>
            <div className="m-ed-hero-top">
              <span className="small muted">{focus.d.deviceName || `编号尾号 …${focus.d.sn.slice(-6)}`}</span>
              <span className={`m-care-badge ${focus.badgeCls}`}>{focus.badgeText}</span>
            </div>

            <div className="m-ed-hero-title">{focus.d.roomName || focus.d.deviceName || "未命名房间"}</div>

            <div className="m-ed-vitals">
              <div className="m-ed-vital">
                <span className="m-ed-vital-label">
                  <Heart size={12} /> 心率
                </span>
                <div className="m-ed-vital-val">
                  <b className="m-ed-vital-num">{focus.vitals.heartRate ?? "—"}</b>
                  <small>bpm</small>
                </div>
              </div>
              <div className="m-ed-vital">
                <span className="m-ed-vital-label">
                  <Wind size={12} /> 呼吸
                </span>
                <div className="m-ed-vital-val">
                  <b className="m-ed-vital-num">{focus.vitals.respiratoryRate ?? "—"}</b>
                  <small>rpm</small>
                </div>
              </div>
            </div>

            <div className="m-ed-actions">
              <button type="button" className="m-ed-act-btn" onClick={() => void openRoom(focus.d, "live")}>
                <Eye size={15} /> 查看实时点位
              </button>
              <button type="button" className="m-ed-act-btn" onClick={() => void openRoom(focus.d, "angle")}>
                <Compass size={15} /> 校准角度
              </button>
            </div>
          </article>

          {/* 方案 A：底部轻提醒条（点击打开方案 D 动态时间线抽屉） */}
          {topAlert ? (
            <button
              type="button"
              className={`m-alert-bar${topAlertUrgent ? "" : " warn"}`}
              onClick={onOpenAlerts}
            >
              <span className="m-alert-bar-left">
                <BellRing size={14} style={{ flexShrink: 0 }} />
                <span>
                  {alertLocationText(topAlert)} · {topAlert.alertTypeName}（{alertShortTime(topAlert.createdAt)}）
                </span>
              </span>
              <span className="m-alert-bar-count">
                {alerts.pendingTotal > 1 ? `共 ${alerts.pendingTotal} 条` : "查看"}
                <ChevronRight size={13} />
              </span>
            </button>
          ) : alerts.loaded && alerts.recent.length > 0 ? (
            <button
              type="button"
              className="m-alert-bar calm"
              onClick={onOpenAlerts}
            >
              <span className="m-alert-bar-left">
                <BellRing size={14} style={{ flexShrink: 0 }} />
                <span>暂无待处理告警 · 查看近期守护动态</span>
              </span>
              <span className="m-alert-bar-count">
                {alerts.recent.length} 条
                <ChevronRight size={13} />
              </span>
            </button>
          ) : null}

          {/* 其余房间极简细线总览 */}
          {items.length > 1 && (
            <div className="m-ed-list">
              <div className="m-ed-list-head">全部房间（{items.length}）</div>
              {items.map((item) => (
                <button
                  key={item.d.id}
                  type="button"
                  className={`m-ed-list-row${focus.d.id === item.d.id ? " active" : ""}${!item.online ? " offline" : ""}`}
                  onClick={() => setActiveId(item.d.id)}
                >
                  <div className="m-ed-list-left">
                    <span className={`m-ed-dot ${item.badgeCls}`} />
                    <div>
                      <b>{item.d.roomName || item.d.deviceName || "未命名房间"}</b>
                      <small>
                        {item.vitals.heartRate ? `心率 ${item.vitals.heartRate}` : ""}
                        {item.vitals.heartRate && item.vitals.respiratoryRate ? " · " : ""}
                        {item.vitals.respiratoryRate ? `呼吸 ${item.vitals.respiratoryRate}` : ""}
                        {!item.vitals.heartRate && !item.vitals.respiratoryRate ? (item.online ? "在线" : "未连网") : ""}
                      </small>
                    </div>
                  </div>
                  <span className={`m-care-badge ${item.badgeCls}`}>{item.badgeText}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <BottomSheet
        open={!!selected}
        title={selected?.roomName || selected?.deviceName || "房间详情"}
        onClose={() => setSelected(undefined)}
      >
        {selected && (
          <div>
            <div className="m-seg" style={{ marginBottom: 12 }}>
              <button type="button" className={`m-seg-btn${sheetMode === "live" ? " active" : ""}`} onClick={() => setSheetMode("live")}>
                <Eye size={14} style={{ verticalAlign: -2, marginRight: 4 }} /> 实时位置
              </button>
              <button type="button" className={`m-seg-btn${sheetMode === "angle" ? " active" : ""}`} onClick={() => setSheetMode("angle")}>
                <Compass size={14} style={{ verticalAlign: -2, marginRight: 4 }} /> 校准角度
              </button>
            </div>

            {sheetMode === "live" ? (
              <LiveVerifyCanvas sn={selected.sn} roomWidthM={selectedSize.w} roomLongM={selectedSize.l} config={selectedCfg} />
            ) : (
              <MobileAngleCalibrator
                sn={selected.sn}
                deviceType={selected.deviceType}
                deviceId={selected.id}
                roomId={selected.roomId}
                installType={selectedCfg && mountOf(selectedCfg) === 0 ? 0 : 1}
                online={!!(liveMap[selected.sn]?.online ?? selected.isOnline)}
              />
            )}

            <button
              type="button"
              className="m-btn m-btn-soft m-btn-block"
              style={{ marginTop: 14 }}
              onClick={() => {
                const target = selected;
                setSelected(undefined);
                onReconfigure(target);
              }}
            >
              <Settings2 size={16} /> 重新设置这台雷达
            </button>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}

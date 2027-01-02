import { BellRing, ChevronRight, Heart, MapPin, Wind } from "lucide-react";
import { alertShortTime, formatAlertAge, isUrgentAlert } from "../../alerts/api";
import type { CareRoom } from "../../care/roomModel";
import { RoomAlarmSwitches } from "./RoomAlarmSwitches";
import { RoomLivePlan } from "./RoomLivePlan";
import { RoomSleepCard } from "./RoomSleepCard";

/** 单个房间的全景画卷详情（纵向滚动，一屏直达体征、实时平面图、已配置告警开关、昨夜睡眠、近期动态） */
export function RoomDetailCard({
  orgId,
  room,
  active,
  now,
  onOpenAlerts,
}: {
  orgId: string;
  room: CareRoom;
  active: boolean;
  now?: number;
  onOpenAlerts: () => void;
}) {
  const topPending = room.pendingAlerts.find(isUrgentAlert) ?? room.pendingAlerts[0];
  const topUrgent = topPending ? isUrgentAlert(topPending) : false;

  // 本房近期动态：待处理在前，近期已处理在后，最多显示 3 条
  const recentPreview = (() => {
    const seen = new Set(room.pendingAlerts.map((a) => a.id));
    const handled = room.recentAlerts.filter((a) => !seen.has(a.id));
    return [...room.pendingAlerts, ...handled].slice(0, 3);
  })();

  const residentLabel = room.members
    .map((m) => (m.bedName ? `${m.realName} · ${m.bedName}` : m.realName))
    .join(" / ");

  return (
    <div className="m-care-room-page">
      {/* 1. 本房未处理告警置顶条 */}
      {topPending && (
        <button
          type="button"
          className={`m-alert-bar${topUrgent ? "" : " warn"}`}
          style={{ marginTop: 0, marginBottom: 12 }}
          onClick={onOpenAlerts}
        >
          <span className="m-alert-bar-left">
            <BellRing size={15} style={{ flexShrink: 0 }} />
            <span>
              {topPending.alertTypeName} · 已持续 {formatAlertAge(topPending.createdAt, now)}
            </span>
          </span>
          <span className="m-alert-bar-count">
            {room.pendingAlerts.length > 1 ? `共 ${room.pendingAlerts.length} 条` : "去处理"}
            <ChevronRight size={13} />
          </span>
        </button>
      )}

      {/* 2. 房间状态与实时体征主卡 */}
      <article className={`m-care-hero${room.isAlarm ? " alarm" : ""}`}>
        <div className="m-care-hero-head">
          <div className="m-care-hero-meta">
            <h2>{room.roomName}</h2>
            {(room.placeText || residentLabel) && (
              <div className="m-care-hero-sub">
                {room.placeText && <span>{room.placeText}</span>}
                {room.placeText && residentLabel && <span className="m-care-sep">·</span>}
                {residentLabel && <span>{residentLabel}</span>}
              </div>
            )}
          </div>
          <span className={`m-care-badge ${room.badgeCls}`}>{room.badgeText}</span>
        </div>

        <p className="m-care-hero-summary">
          {room.where && (
            <span className="m-care-where-tag">
              <MapPin size={11} /> {room.where}
            </span>
          )}
          {room.summary}
        </p>

        <div className="m-care-vitals">
          <div className="m-care-vital">
            <span className="m-care-vital-label">
              <Heart size={13} /> 实时心率
              {room.vitals.active && room.vitals.heartRate ? <i className="m-vital-pulse" /> : null}
            </span>
            <div className="m-care-vital-val">
              <b>{room.vitals.heartRate ?? "—"}</b>
              <small>bpm</small>
            </div>
          </div>
          <div className="m-care-vital">
            <span className="m-care-vital-label">
              <Wind size={13} /> 实时呼吸
              {room.vitals.active && room.vitals.respiratoryRate ? <i className="m-vital-pulse" /> : null}
            </span>
            <div className="m-care-vital-val">
              <b>{room.vitals.respiratoryRate ?? "—"}</b>
              <small>rpm</small>
            </div>
          </div>
        </div>
      </article>

      {/* 3. 内嵌实时房间平面图 */}
      <RoomLivePlan
        orgId={orgId}
        roomId={room.roomId}
        roomName={room.roomName}
        room={room.room}
        devices={room.devices}
        active={active}
        presence={room.presence}
        posture={room.posture}
        targetsCount={room.targets}
      />

      {/* 4. 本房单个设备已配置告警开关（未配置不可见） */}
      <RoomAlarmSwitches orgId={orgId} devices={room.devices} active={active} />

      {/* 5. 昨夜睡眠健康摘要 */}
      <RoomSleepCard orgId={orgId} members={room.members} active={active} />

      {/* 6. 本房近期守护动态 */}
      <section className="m-care-section">
        <div className="m-care-sec-head">
          <h3>本房近期动态</h3>
          <button type="button" className="m-care-link-btn" onClick={onOpenAlerts}>
            全部动态 <ChevronRight size={13} />
          </button>
        </div>
        {recentPreview.length === 0 ? (
          <div className="m-care-alarm-empty">近期暂无异常提醒，一切安稳</div>
        ) : (
          <div className="m-care-recent-list">
            {recentPreview.map((a) => {
              const pending = a.alertStatus === 1;
              const urgent = isUrgentAlert(a);
              return (
                <button
                  key={a.id}
                  type="button"
                  className="m-care-recent-row"
                  onClick={onOpenAlerts}
                >
                  <i className={`m-care-recent-dot ${pending ? (urgent ? "alarm" : "warn") : "ok"}`} />
                  <div className="m-care-recent-body">
                    <b>{a.alertTypeName}</b>
                    <small>
                      {alertShortTime(a.createdAt, now)}
                      {pending ? ` · 待处理` : a.alertProcessTypeName ? ` · ${a.alertProcessTypeName}` : " · 已处理"}
                    </small>
                  </div>
                  <ChevronRight size={14} color="var(--md-outline)" />
                </button>
              );
            })}
          </div>
        )}
      </section>

      <p className="m-care-disclaimer">
        体征、睡眠及告警信息仅供日常看护参考，不作为医疗诊断或临床急救依据。
      </p>
    </div>
  );
}

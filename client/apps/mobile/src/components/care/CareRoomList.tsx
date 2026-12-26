import { useMemo, useState } from "react";
import { BellRing, ChevronRight, Heart, Wind } from "lucide-react";
import type { CareRoom } from "../../care/roomModel";

type StatusFilter = "all" | "alarm" | "bed" | "active" | "empty" | "offline";

/** 列表式首页：支持状态与楼层筛选，点击任意房间进入同款单房滑动详情 */
export function CareRoomList({
  rooms,
  urgentAlertCount,
  onSelectRoom,
  onOpenAlerts,
}: {
  rooms: CareRoom[];
  urgentAlertCount: number;
  onSelectRoom: (roomId: string) => void;
  onOpenAlerts: () => void;
}) {
  const [status, setStatus] = useState<StatusFilter>("all");
  const [floor, setFloor] = useState<string>("all");

  const floors = useMemo(() => {
    const set = new Set<string>();
    for (const r of rooms) {
      const f = [r.buildingName, r.floorName].filter(Boolean).join(" · ");
      if (f) set.add(f);
    }
    return [...set];
  }, [rooms]);

  const counts = useMemo(() => {
    let alarm = 0;
    let bed = 0;
    let active = 0;
    let empty = 0;
    let offline = 0;
    for (const r of rooms) {
      if (!r.online) offline++;
      else if (r.isAlarm || r.pendingAlerts.length > 0) alarm++;
      else if (r.isBed) bed++;
      else if (r.presence === 1) active++;
      else empty++;
    }
    return { all: rooms.length, alarm, bed, active, empty, offline };
  }, [rooms]);

  const filtered = useMemo(() => {
    return rooms.filter((r) => {
      if (floor !== "all") {
        const f = [r.buildingName, r.floorName].filter(Boolean).join(" · ");
        if (f !== floor) return false;
      }
      if (status === "alarm") return r.isAlarm || r.pendingAlerts.length > 0;
      if (status === "bed") return r.online && r.isBed;
      if (status === "active") return r.online && !r.isBed && r.presence === 1;
      if (status === "empty") return r.online && r.presence === 0;
      if (status === "offline") return !r.online;
      return true;
    });
  }, [rooms, status, floor]);

  const onlineCnt = rooms.filter((r) => r.online).length;

  return (
    <div className="m-care-list-scroll">
      {/* 轻量全局概览 */}
      <div className={`m-care-overview${counts.alarm > 0 || urgentAlertCount > 0 ? " alarm" : ""}`}>
        <div>
          <b>
            {counts.alarm > 0 || urgentAlertCount > 0
              ? `${Math.max(counts.alarm, urgentAlertCount)} 项需要立即关注`
              : `此刻一切安稳`}
          </b>
          <small>
            共 {rooms.length} 间房 · {onlineCnt} 间在线 · {counts.bed} 间在床
          </small>
        </div>
        {(counts.alarm > 0 || urgentAlertCount > 0) && (
          <button type="button" className="m-btn m-btn-danger-solid m-btn-sm" onClick={onOpenAlerts}>
            <BellRing size={13} /> 处理告警
          </button>
        )}
      </div>

      {/* 状态筛选 */}
      <div className="m-care-filters">
        {(
          [
            ["all", `全部 ${counts.all}`],
            ...(counts.alarm > 0 ? [["alarm", `需关注 ${counts.alarm}`] as const] : []),
            ["bed", `在床 ${counts.bed}`],
            ["active", `活动 ${counts.active}`],
            ["empty", `无人 ${counts.empty}`],
            ...(counts.offline > 0 ? [["offline", `离线 ${counts.offline}`] as const] : []),
          ] as readonly [StatusFilter, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`m-filter-pill${status === key ? " active" : ""}${key === "alarm" ? " alarm" : ""}`}
            onClick={() => setStatus(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 楼栋楼层筛选（>= 2 个楼层时自动显示） */}
      {floors.length >= 2 && (
        <div className="m-care-filters sub">
          <button
            type="button"
            className={`m-quick-chip${floor === "all" ? " active" : ""}`}
            onClick={() => setFloor("all")}
          >
            全部区域
          </button>
          {floors.map((f) => (
            <button
              key={f}
              type="button"
              className={`m-quick-chip${floor === f ? " active" : ""}`}
              onClick={() => setFloor(f)}
            >
              {f}
            </button>
          ))}
        </div>
      )}

      {/* 房间卡片列表 */}
      {filtered.length === 0 ? (
        <div className="m-care-list-empty">当前筛选条件下没有房间</div>
      ) : (
        <div className="m-care-list-cards">
          {filtered.map((r) => {
            const who = r.members.map((m) => m.realName).join("、");
            const hasVitals = !!(r.vitals.heartRate || r.vitals.respiratoryRate);
            return (
              <button
                key={r.id}
                type="button"
                className={`m-care-list-card${r.isAlarm ? " alarm" : ""}${!r.online ? " offline" : ""}`}
                onClick={() => onSelectRoom(r.id)}
              >
                <div className="m-care-list-card-top">
                  <div className="m-care-list-title">
                    <span className={`m-ed-dot ${r.badgeCls}`} />
                    <b>{r.roomName}</b>
                    {who && <span className="m-care-list-who">{who}</span>}
                  </div>
                  <span className={`m-care-badge ${r.badgeCls}`}>{r.badgeText}</span>
                </div>

                <div className="m-care-list-card-mid">
                  <div className="m-care-list-metrics">
                    {hasVitals ? (
                      <>
                        {r.vitals.heartRate !== undefined && (
                          <span>
                            <Heart size={12} /> {r.vitals.heartRate} bpm
                          </span>
                        )}
                        {r.vitals.respiratoryRate !== undefined && (
                          <span>
                            <Wind size={12} /> {r.vitals.respiratoryRate} rpm
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="muted">{r.summary}</span>
                    )}
                  </div>
                  <ChevronRight size={16} color="var(--md-outline)" />
                </div>

                {(r.placeText || r.pendingAlerts.length > 0) && (
                  <div className="m-care-list-card-foot">
                    <small>{r.placeText || `${r.devices.length} 台设备守护`}</small>
                    {r.pendingAlerts.length > 0 && (
                      <span className="m-care-list-alert-tag">
                        <BellRing size={11} /> {r.pendingAlerts.length} 条待处理
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

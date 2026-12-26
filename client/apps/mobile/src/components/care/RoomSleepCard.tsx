import { useEffect, useRef, useState } from "react";
import { MoonStar } from "lucide-react";
import type { CareMember } from "../../cache/dataCache";
import {
  getMemberSleepSummary,
  peekMemberSleepSummary,
  type MobileSleepSummary,
} from "../../care/sleepApi";

/** 单房内「昨夜睡眠健康摘要」卡片（按需懒加载并缓存，支持双人房切换长者） */
export function RoomSleepCard({
  orgId,
  members,
  active,
}: {
  orgId: string;
  members: CareMember[];
  active: boolean;
}) {
  const [memberIdx, setMemberIdx] = useState(0);
  const current = members[memberIdx] ?? members[0];
  const memberId = current?.memberId;
  const currentRef = useRef(current);
  currentRef.current = current;

  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<MobileSleepSummary | null | undefined>(() =>
    memberId ? peekMemberSleepSummary(orgId, memberId) : undefined,
  );

  const memberIdsKey = members.map((m) => m.memberId).join(",");

  useEffect(() => {
    setMemberIdx(0);
  }, [orgId, memberIdsKey]);

  useEffect(() => {
    const member = currentRef.current;
    if (!active || !memberId || !member) return;
    const cached = peekMemberSleepSummary(orgId, memberId);
    if (cached !== undefined) {
      setSummary(cached);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    getMemberSleepSummary(orgId, member)
      .then((res) => {
        if (!cancelled) setSummary(res);
      })
      .catch(() => {
        if (!cancelled) setSummary(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active, orgId, memberId]);

  if (!members.length || !current) return null;

  return (
    <section className="m-care-section">
      <div className="m-care-sec-head">
        <div className="m-row" style={{ gap: 6 }}>
          <MoonStar size={16} color="var(--md-primary)" />
          <h3>昨夜睡眠</h3>
        </div>
        {members.length > 1 ? (
          <div className="m-care-member-pills">
            {members.map((m, idx) => (
              <button
                key={m.memberId}
                type="button"
                className={`m-care-member-pill${idx === memberIdx ? " active" : ""}`}
                onClick={() => setMemberIdx(idx)}
              >
                {m.realName}
              </button>
            ))}
          </div>
        ) : (
          <span className="small muted">{current.realName}</span>
        )}
      </div>

      {loading ? (
        <div className="m-care-alarm-empty">正在加载昨夜睡眠报告…</div>
      ) : !summary ? (
        <div className="m-care-alarm-empty">暂无昨夜睡眠记录</div>
      ) : (
        <div className="m-care-sleep-body">
          <div className="m-care-sleep-top">
            <div className="m-care-sleep-score">
              <b>{summary.sleepScore ?? "—"}</b>
              <span>{summary.sleepScore ? "分" : ""}</span>
              <em className={`m-sleep-tone ${summary.levelTone}`}>{summary.levelText}</em>
            </div>
            <div className="m-care-sleep-time">
              <b>{summary.totalText}</b>
              <small>
                {summary.fallAsleep} 入睡 · {summary.wakeUp} 醒来
              </small>
            </div>
          </div>

          <div className="m-care-sleep-stats">
            <div className="m-care-sleep-stat">
              <small>离床次数</small>
              <b>{summary.leaveBedCount !== undefined ? `${summary.leaveBedCount} 次` : "—"}</b>
            </div>
            <div className="m-care-sleep-stat">
              <small>夜间平均心率</small>
              <b>{summary.avgHeartRate ? `${summary.avgHeartRate} bpm` : "—"}</b>
            </div>
            <div className="m-care-sleep-stat">
              <small>夜间平均呼吸</small>
              <b>{summary.avgBreathingRate ? `${summary.avgBreathingRate} rpm` : "—"}</b>
            </div>
          </div>

          {summary.stages.length > 0 && (
            <div className="m-care-sleep-stages">
              <div className="m-sleep-bar" aria-label="睡眠分期比例">
                {summary.stages.map((st) => (
                  <span
                    key={st.key}
                    style={{ width: `${Math.max(st.pct, 2)}%`, background: st.color }}
                    title={`${st.label} ${st.minutes}分钟`}
                  />
                ))}
              </div>
              <div className="m-sleep-legend">
                {summary.stages.map((st) => (
                  <span key={st.key}>
                    <i style={{ background: st.color }} />
                    {st.label} {Math.round(st.pct)}%
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

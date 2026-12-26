import { useEffect, useMemo, useState } from "react";
import { Check, CheckCircle2, Eye, RefreshCw } from "lucide-react";
import { onPlatformTimeZone, platformNow } from "@radar/core/runtime";
import {
  alertLocationText,
  alertShortTime,
  formatAlertAge,
  getProcessTypes,
  isUrgentAlert,
  processAlert,
  type MobileAlert,
  type ProcessTypeOption,
} from "../alerts/api";
import type { MobileAlertsState } from "../alerts/useMobileAlerts";
import { BottomSheet } from "./BottomSheet";
import { useToast } from "./Toast";

type CenterFilter = "all" | "urgent" | "warn";

export function AlertSheet({
  open,
  orgId,
  variant,
  alerts,
  onClose,
  onViewRoom,
}: {
  open: boolean;
  orgId?: string;
  /** timeline: 家属/护理端动态时间线（方案 D）；center: 运维端告警中心（方案 C） */
  variant: "timeline" | "center";
  alerts: MobileAlertsState;
  onClose: () => void;
  onViewRoom: (a: MobileAlert) => void;
}) {
  const toast = useToast();
  const [filter, setFilter] = useState<CenterFilter>("all");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [types, setTypes] = useState<ProcessTypeOption[] | null>(null);
  const [typeErr, setTypeErr] = useState("");
  const [typeId, setTypeId] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [now, setNow] = useState(() => platformNow());

  useEffect(() => {
    setTypes(null);
    setTypeErr("");
    setActiveId(null);
    setTypeId("");
    setNote("");
  }, [orgId]);

  useEffect(() => {
    if (!open) return;
    setNow(platformNow());
    const offTz = onPlatformTimeZone(() => setNow(platformNow()));
    const t = window.setInterval(() => setNow(platformNow()), 5000);
    return () => {
      offTz();
      window.clearInterval(t);
    };
  }, [open, orgId]);

  useEffect(() => {
    if (!open) {
      setActiveId(null);
      setTypeId("");
      setNote("");
      return;
    }
    if (variant === "timeline") {
      void alerts.loadRecent();
    }
    if (!types) {
      let cancelled = false;
      getProcessTypes()
        .then((opts) => {
          if (cancelled) return;
          setTypes(opts);
          setTypeErr("");
        })
        .catch((e) => {
          if (!cancelled) setTypeErr(e instanceof Error ? e.message : "加载处理类型失败");
        });
      return () => {
        cancelled = true;
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, types, variant, orgId]);

  function openProcess(a: MobileAlert) {
    if (activeId === a.id) {
      setActiveId(null);
      return;
    }
    setActiveId(a.id);
    setTypeId("");
    setNote("");
  }

  async function submitProcess(a: MobileAlert) {
    if (!typeId) {
      toast("请先选择处理结果类型", "warn");
      return;
    }
    setSubmitting(true);
    try {
      await processAlert(a.id, typeId, note.trim());
      toast("已记录处理结果", "ok");
      setActiveId(null);
      setTypeId("");
      setNote("");
      await alerts.reload();
    } catch (e) {
      toast(`提交失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setSubmitting(false);
    }
  }

  const urgentCnt = useMemo(() => alerts.pending.filter(isUrgentAlert).length, [alerts.pending]);
  const warnCnt = alerts.pending.length - urgentCnt;

  const filteredCenter = useMemo(() => {
    if (filter === "urgent") return alerts.pending.filter(isUrgentAlert);
    if (filter === "warn") return alerts.pending.filter((a) => !isUrgentAlert(a));
    return alerts.pending;
  }, [alerts.pending, filter]);

  /** 方案 D 动态时间线：待处理告警在前，近期已处理记录紧随其后（去重） */
  const timelineItems = useMemo(() => {
    const seen = new Set(alerts.pending.map((a) => a.id));
    const handled = alerts.recent.filter((a) => !seen.has(a.id));
    return [...alerts.pending, ...handled];
  }, [alerts.pending, alerts.recent]);

  function renderProcessPanel(a: MobileAlert) {
    return (
      <div className="m-alert-process">
        <div className="m-label" style={{ marginBottom: 6 }}>实际情况</div>
        {typeErr ? (
          <div className="m-err-banner" style={{ marginBottom: 8 }}>{typeErr}</div>
        ) : !types ? (
          <div className="small muted" style={{ marginBottom: 8 }}>正在加载处理类型…</div>
        ) : types.length === 0 ? (
          <div className="small muted" style={{ marginBottom: 8 }}>平台暂未配置处理类型，请先在网页端维护。</div>
        ) : (
          <div className="m-alert-type-grid">
            {types.map((t) => {
              const selected = typeId === t.value;
              return (
                <button
                  key={t.value}
                  type="button"
                  aria-pressed={selected}
                  className={`m-alert-type-btn${selected ? " active" : ""}`}
                  onClick={() => setTypeId(t.value)}
                >
                  {selected && <Check size={13} strokeWidth={2.6} />}
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        )}
        <textarea
          className="m-input m-alert-note"
          rows={2}
          maxLength={200}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="处理说明（选填，例如：已现场查看，长者已扶起）"
        />
        <div className="m-row" style={{ gap: 8, marginTop: 8 }}>
          <button
            type="button"
            className="m-btn m-btn-sm"
            style={{ flex: 1 }}
            disabled={submitting}
            onClick={() => setActiveId(null)}
          >
            取消
          </button>
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-sm"
            style={{ flex: 1.5 }}
            disabled={submitting || !types?.length}
            onClick={() => void submitProcess(a)}
          >
            {submitting ? "提交中…" : "确认处理"}
          </button>
        </div>
      </div>
    );
  }

  const title =
    variant === "timeline"
      ? `守护动态${alerts.pendingTotal > 0 ? `（${alerts.pendingTotal} 待处理）` : ""}`
      : `告警中心（${alerts.pendingTotal}）`;

  return (
    <BottomSheet open={open} title={title} onClose={onClose}>
      <div className="m-alert-sheet-top">
        {variant === "center" ? (
          <div className="m-filter-row" style={{ marginBottom: 0 }}>
            <button type="button" className={`m-filter-pill${filter === "all" ? " active" : ""}`} onClick={() => setFilter("all")}>
              全部 {alerts.pending.length}
            </button>
            <button type="button" className={`m-filter-pill${filter === "urgent" ? " active" : ""}`} onClick={() => setFilter("urgent")}>
              紧急 {urgentCnt}
            </button>
            <button type="button" className={`m-filter-pill${filter === "warn" ? " active" : ""}`} onClick={() => setFilter("warn")}>
              提醒 {warnCnt}
            </button>
          </div>
        ) : (
          <span className="small muted">含当前待处理告警与近期守护记录</span>
        )}
        <button
          type="button"
          className="m-round-icon-btn"
          style={{ width: 32, height: 32, flexShrink: 0 }}
          onClick={() => void alerts.reload({ includeRecent: variant === "timeline" })}
          aria-label="刷新告警"
        >
          <RefreshCw size={14} className={alerts.loading ? "spin" : undefined} />
        </button>
      </div>

      {alerts.error && <div className="m-err-banner" style={{ marginTop: 10 }}>{alerts.error}</div>}

      {variant === "timeline" ? (
        timelineItems.length === 0 ? (
          <div className="m-alert-empty">
            <CheckCircle2 size={28} />
            <b>暂无异常动态</b>
            <small>所有房间目前一切安稳，收到新告警时会第一时间提醒。</small>
          </div>
        ) : (
          <div className="m-tl-list">
            {timelineItems.map((a, idx) => {
              const isPending = a.alertStatus === 1;
              const urgent = isUrgentAlert(a);
              const dotCls = isPending ? (urgent ? "err" : "warn") : "ok";
              const who = a.members?.map((m) => m.realName).filter(Boolean).join("、");
              const loc = alertLocationText(a);
              return (
                <div key={a.id} className={`m-tl-row${isPending ? " pending" : ""}`}>
                  <div className="m-tl-rail">
                    <span className={`m-tl-dot ${dotCls}`} />
                    {idx < timelineItems.length - 1 && <span className="m-tl-line" />}
                  </div>
                  <div className="m-tl-body">
                    <div className="m-tl-top">
                      <b>
                        {loc} · {a.alertTypeName}
                      </b>
                      <span className={`m-care-badge ${isPending ? (urgent ? "alarm" : "warn") : "online"}`}>
                        {isPending ? (urgent ? "紧急" : "待处理") : a.alertProcessTypeName || "已处理"}
                      </span>
                    </div>
                    <small className="m-tl-meta">
                      {alertShortTime(a.createdAt, now)}
                      {isPending ? ` · 已持续 ${formatAlertAge(a.createdAt, now)}` : ""}
                      {who ? ` · ${who}` : ""}
                      {!isPending && a.processingResults ? ` · ${a.processingResults}` : ""}
                    </small>
                    {isPending && (
                      <div className="m-alert-acts">
                        <button type="button" className="m-btn m-btn-sm" onClick={() => onViewRoom(a)}>
                          <Eye size={13} /> 查看点位
                        </button>
                        <button
                          type="button"
                          className={`m-btn m-btn-sm ${urgent ? "m-btn-danger-solid" : "m-btn-primary"}`}
                          onClick={() => openProcess(a)}
                        >
                          {activeId === a.id ? "收起" : "处理告警"}
                        </button>
                      </div>
                    )}
                    {isPending && activeId === a.id && renderProcessPanel(a)}
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : filteredCenter.length === 0 ? (
        <div className="m-alert-empty">
          <CheckCircle2 size={28} />
          <b>当前筛选下无待处理告警</b>
          <small>收到新的场景或事件告警推送时会自动刷新。</small>
        </div>
      ) : (
        <div className="m-alert-cards">
          {filteredCenter.map((a) => {
            const urgent = isUrgentAlert(a);
            const who = a.members?.map((m) => m.realName).filter(Boolean).join("、");
            return (
              <div key={a.id} className={`m-alert-card ${urgent ? "err" : "warn"}`}>
                <div className="m-alert-card-top">
                  <b>
                    {alertLocationText(a)} · {a.alertTypeName}
                  </b>
                  <span className={`m-care-badge ${urgent ? "alarm" : "warn"}`}>
                    {urgent ? "紧急" : "提醒"}
                  </span>
                </div>
                <small className="m-tl-meta">
                  {alertShortTime(a.createdAt, now)} · 已持续 {formatAlertAge(a.createdAt, now)}
                  {who ? ` · ${who}` : ""}
                </small>
                <div className="m-alert-acts">
                  <button type="button" className="m-btn m-btn-sm" onClick={() => onViewRoom(a)}>
                    <Eye size={13} /> 查看点位
                  </button>
                  <button
                    type="button"
                    className={`m-btn m-btn-sm ${urgent ? "m-btn-danger-solid" : "m-btn-primary"}`}
                    onClick={() => openProcess(a)}
                  >
                    {activeId === a.id ? "收起" : "处理告警"}
                  </button>
                </div>
                {activeId === a.id && renderProcessPanel(a)}
              </div>
            );
          })}
        </div>
      )}
    </BottomSheet>
  );
}

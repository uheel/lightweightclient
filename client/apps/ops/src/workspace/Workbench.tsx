import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Spin } from "antd";
import { CheckCircleFilled, RightOutlined, RocketOutlined } from "@ant-design/icons";
import { platformParts, type Session } from "@radar/core";
import { getUnprocessedAlertCount } from "../api/device";
import { useDeliveryIndex } from "../delivery/store";
import { useGuide } from "../guide/GuideContext";
import { useSetupWizard } from "../setup/SetupContext";
import { MODULES, moduleAllowed, type ModuleKey } from "./modules";
import { isLink, linkUrl, useNames, type ItemKey } from "./names";
import { ItemIcon, itemStyle } from "./icons";
import { useRefreshOn, type Topic } from "./dataChange";

const ALERT_TOPIC: Topic[] = ["alert"];

/**
 * 登录后的工作台：
 * - 顶部突出「实时监控」Hero 入口（当日常值守分组仅含实时监控时收拢为横幅，减少单格碎片）；
 * - 左侧按工作类型分组的模块方块；
 * - 右侧栏双态切换：上线配置未完成时显示快速开始待办；配置完成后自动切为「当前运维关注」（待处理告警、离线雷达、未绑房间、房间诊断直达）。
 */
export function Workbench({ s, unread, onOpen }: { s: Session; unread: number; onOpen: (k: ItemKey) => void }) {
  const g = useGuide();
  const setup = useSetupWizard();
  const d = g?.data;
  const names = useNames();
  const canAlerts = moduleAllowed(s, "alerts");
  const canDevices = moduleAllowed(s, "devices");
  const canRooms = moduleAllowed(s, "rooms");
  const canDelivery = moduleAllowed(s, "delivery");
  const delivery = useDeliveryIndex({ autoLoad: canDelivery });
  const [pendingAlerts, setPendingAlerts] = useState<number>();

  // 快速开始全部完成的机构进来时不检查，工作台的数字就没有：补一次（只取楼栋和雷达列表，大机构不做逐台检查）
  useEffect(() => {
    if (g && !g.data && !g.loading) g.refresh(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchAlerts = useCallback(() => {
    if (!canAlerts) return;
    getUnprocessedAlertCount().then(setPendingAlerts, () => {});
  }, [canAlerts]);

  useEffect(() => {
    fetchAlerts();
  }, [fetchAlerts]);

  useRefreshOn(ALERT_TOPIC, fetchAlerts, { whileVisible: true });

  const radarSummary = useMemo(() => {
    if (!d) return undefined;
    const active = d.radars.filter((x) => !x.isDisabled);
    return {
      total: active.length,
      offline: active.filter((x) => !x.isOnline).length,
      unbound: active.filter((x) => !x.roomId).length,
    };
  }, [d]);

  const stats = useMemo<Partial<Record<ModuleKey, string>>>(() => {
    const out: Partial<Record<ModuleKey, string>> = {};
    if (d && radarSummary) {
      out.devices = `${radarSummary.total} 台雷达${radarSummary.offline ? ` · ${radarSummary.offline} 台离线` : radarSummary.unbound ? ` · ${radarSummary.unbound} 台未绑` : ""}`;
      out.spaces = `${d.buildings.length} 栋 · ${d.rooms.length} 间房 · ${d.beds.length} 张床`;
      out.rooms = `${d.rooms.length} 间房`;
    }
    if (pendingAlerts !== undefined) {
      out.alerts = pendingAlerts > 0 ? `${pendingAlerts} 条待处理` : "暂无未处理告警";
    }
    if (canDelivery && delivery.loaded) {
      const idx = delivery.index;
      const parts = [
        idx.projects.length ? `${idx.projects.length} 个项目` : "",
        idx.pointAcceptances.length ? `${idx.pointAcceptances.length} 份点位验收` : "",
        idx.surveys.length ? `${idx.surveys.length} 份勘察` : "",
      ].filter(Boolean);
      if (parts.length) out.delivery = parts.join(" · ");
    }
    return out;
  }, [d, radarSummary, pendingAlerts, canDelivery, delivery.loaded, delivery.index]);

  const flags: Partial<Record<ModuleKey, string>> = {
    ...(unread ? { realtime: `${unread > 99 ? "99+" : unread} 条新` } : {}),
    ...(pendingAlerts && pendingAlerts > 0 ? { alerts: `${pendingAlerts > 99 ? "99+" : pendingAlerts} 待处理` } : {}),
  };

  // 日常值守分组默认仅含“实时监控”一项：提升为顶部横幅入口，避免单格碎片分组
  const heroMonitor = useMemo(() => {
    const duty = names.desk.find((grp) => grp.key === "duty");
    return !!duty && duty.keys.length === 1 && duty.keys[0] === "monitor";
  }, [names.desk]);
  const visibleGroups = useMemo(() => (heroMonitor ? names.desk.filter((grp) => grp.key !== "duty") : names.desk), [names.desk, heroMonitor]);

  const todo = (g?.steps ?? []).filter((x) => x.status === "todo" || x.status === "doing");
  const onboardDone = !!g?.steps.length && todo.length === 0;
  const nowP = platformParts();
  const hour = nowP.hour;
  const hello = hour < 6 ? "夜深了" : hour < 12 ? "上午好" : hour < 18 ? "下午好" : "晚上好";

  return (
    <div className="desk">
      <div className="desk-main">
        <div className="desk-hello">
          <h1>
            {hello}，{s.realName || s.nickName || s.userName}
          </h1>
          <span className="muted">
            {s.orgName} · {nowP.month} 月 {nowP.day} 日 星期{"日一二三四五六"[nowP.weekday]}
          </span>
        </div>

        {(heroMonitor || (canDevices && setup)) && (
          <div className={heroMonitor && canDevices && setup ? "desk-hero-row" : undefined}>
            {heroMonitor && (
              <button type="button" className="desk-hero" onClick={() => onOpen("monitor")}>
                <span className="desk-tile-icon">
                  <ItemIcon k="monitor" />
                </span>
                <span className="desk-hero-body">
                  <b>{names.module("monitor")}</b>
                  <small>{MODULES.monitor.desc}</small>
                </span>
                <span className="desk-hero-cta">
                  进入值守 <RightOutlined />
                </span>
              </button>
            )}
            {canDevices && setup && (
              <button type="button" className="desk-hero setup" onClick={() => setup.openNew()}>
                <span className="desk-tile-icon">
                  <RocketOutlined />
                </span>
                <span className="desk-hero-body">
                  <b>一键配置新雷达</b>
                  <small>从添加、配网检测、区域校准到告警启用，全自动引导完成</small>
                </span>
                <span className="desk-hero-cta">
                  开始配置 <RightOutlined />
                </span>
              </button>
            )}
          </div>
        )}

        {visibleGroups.map((grp) => (
          <section key={grp.key} className="desk-group">
            <h2>{names.group(grp.key)}</h2>
            <div className="desk-tiles">
              {grp.keys.map((k) => {
                const m = itemStyle(k);
                // 链接模块不写说明（网址也不显示），只在没填好网址时提醒
                const desc = isLink(k) ? (linkUrl(names.link(k)?.url) ? undefined : "还没填网址") : (stats[k] ?? MODULES[k].desc);
                return (
                  <button key={k} className={`desk-tile${k === "monitor" ? " dark wide" : ""}`} onClick={() => onOpen(k)}>
                    <span className="desk-tile-icon" style={{ background: m.tint, color: m.color }}>
                      <ItemIcon k={k} />
                    </span>
                    <b>{names.module(k)}</b>
                    {desc && <small>{desc}</small>}
                    {!isLink(k) && flags[k] && <span className="desk-flag">{flags[k]}</span>}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      <aside className="desk-side">
        {onboardDone ? (
          <>
            <h2>当前运维关注</h2>
            <div className="desk-todo desk-focus">
              {canAlerts && (
                <button onClick={() => g?.go({ nav: "alerts", filter: "pending" })}>
                  <span className={`dot ${pendingAlerts ? "alert" : "ok"}`} />
                  <span className="desk-todo-text">
                    <b>待处理告警</b>
                    <small>{pendingAlerts === undefined ? "读取中…" : pendingAlerts > 0 ? `有 ${pendingAlerts} 条告警等待处理` : "当前无未处理告警"}</small>
                  </span>
                  {pendingAlerts !== undefined && pendingAlerts > 0 && <span className="desk-count bad">{pendingAlerts}</span>}
                  <RightOutlined className="muted" />
                </button>
              )}
              {canDevices && (
                <button onClick={() => g?.go({ nav: "devices", filter: "offline" })}>
                  <span className={`dot ${radarSummary?.offline ? "todo" : "ok"}`} />
                  <span className="desk-todo-text">
                    <b>离线雷达</b>
                    <small>
                      {!radarSummary ? "读取中…" : radarSummary.offline > 0 ? `${radarSummary.offline} / ${radarSummary.total} 台当前离线` : `${radarSummary.total} 台雷达全部在线`}
                    </small>
                  </span>
                  {radarSummary && radarSummary.offline > 0 && <span className="desk-count warn">{radarSummary.offline}</span>}
                  <RightOutlined className="muted" />
                </button>
              )}
              {canDevices && radarSummary && radarSummary.unbound > 0 && (
                <button onClick={() => g?.go({ nav: "devices", filter: "unbound" })}>
                  <span className="dot todo" />
                  <span className="desk-todo-text">
                    <b>未绑定房间雷达</b>
                    <small>{radarSummary.unbound} 台雷达尚未分配房间</small>
                  </span>
                  <span className="desk-count warn">{radarSummary.unbound}</span>
                  <RightOutlined className="muted" />
                </button>
              )}
              {canRooms && (
                <button onClick={() => g?.go({ nav: "rooms" })}>
                  <span className="dot doing" />
                  <span className="desk-todo-text">
                    <b>房间配置诊断</b>
                    <small>{d ? `共 ${d.rooms.length} 间房，支持单间或按楼栋核对` : "检查房间布置与下发一致性"}</small>
                  </span>
                  <RightOutlined className="muted" />
                </button>
              )}
            </div>
            <div className="desk-done-foot">
              <span className="muted small">
                <CheckCircleFilled style={{ color: "var(--rc-online-dot)", marginRight: 5 }} />
                上线配置已完成
              </span>
              <Button type="link" size="small" onClick={() => g.setOpen(true)} style={{ padding: 0 }}>
                快速开始清单
              </Button>
            </div>
          </>
        ) : (
          <>
            <h2>需要处理</h2>
            <div className="desk-todo">
              {!g?.steps.length ? (
                <div className="desk-todo-empty">{g?.loading ? <Spin size="small" /> : g?.error ? `检查失败：${g.error}` : "还没有检查结果"}</div>
              ) : (
                todo.map((x) => (
                  <button key={x.key} onClick={() => g.go(x.action.target)}>
                    <span className={`dot ${x.status === "doing" ? "doing" : "todo"}`} />
                    <span className="desk-todo-text">
                      <b>{x.title}</b>
                      <small>{x.summary}</small>
                    </span>
                    <RightOutlined className="muted" />
                  </button>
                ))
              )}
            </div>
            {!!g?.steps.length && (
              <Button type="link" size="small" onClick={() => g.setOpen(true)} style={{ padding: 0 }}>
                打开快速开始清单
              </Button>
            )}
            {((pendingAlerts ?? 0) > 0 || (radarSummary?.offline ?? 0) > 0) && (
              <div className="desk-live-mini">
                <h2>运行提醒</h2>
                <div className="desk-todo desk-focus">
                  {canAlerts && (pendingAlerts ?? 0) > 0 && (
                    <button onClick={() => g?.go({ nav: "alerts", filter: "pending" })}>
                      <span className="dot alert" />
                      <span className="desk-todo-text">
                        <b>{pendingAlerts} 条待处理告警</b>
                        <small>前往告警记录处理</small>
                      </span>
                      <RightOutlined className="muted" />
                    </button>
                  )}
                  {canDevices && (radarSummary?.offline ?? 0) > 0 && (
                    <button onClick={() => g?.go({ nav: "devices", filter: "offline" })}>
                      <span className="dot todo" />
                      <span className="desk-todo-text">
                        <b>{radarSummary!.offline} 台离线雷达</b>
                        <small>前往设备管理排查</small>
                      </span>
                      <RightOutlined className="muted" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { App, Spin } from "antd";
import { LogoutOutlined, SettingOutlined } from "@ant-design/icons";
import { AppShell, OrgPicker, session, signOut, stopRealtime, useRealtime, type RealtimeEvent, type Session } from "@radar/core";
import type { RecordFocus } from "./pages/GaitRecordsPage";
import { logEvent, STATE_TEXT } from "./workspace/realtimeLog";
import { ProcessDialog } from "./alerts/ProcessDialog";
import { useAlertCenter } from "./alerts/useAlertCenter";
import { usePopupSettings } from "./alerts/popupSettings";
import { GuideProvider } from "./guide/GuideContext";
import { GuideBanner, GuideDrawer, GuideEntry } from "./guide/GuideDrawer";
import type { NavKey } from "./guide/steps";
import { SetupProvider } from "./setup/SetupContext";
import { WorkTabs, type OpenKey, type TabKey } from "./workspace/WorkTabs";
import { Workbench } from "./workspace/Workbench";
import { isLink, useNames, type ItemKey } from "./workspace/names";
import { BrandLogo, refreshBrand, useBrand } from "./workspace/brand";
import { moduleAllowed } from "./workspace/modules";
import { PaneActive } from "./workspace/dataChange";
import { ErrorBoundary } from "./workspace/ErrorBoundary";
import { CommandPalette, CommandTrigger } from "./workspace/CommandPalette";
import "./workspace/workspace.css";

// 17 个重型模块与监控模式按需拆包加载，缩短冷启动解析耗时
const DevicesPage = lazy(() => import("./pages/DevicesPage"));
const DeliveryPage = lazy(() => import("./pages/DeliveryPage"));
const RoomsPage = lazy(() => import("./pages/RoomsPage"));
const SpacesPage = lazy(() => import("./pages/SpacesPage"));
const AlertsPage = lazy(() => import("./pages/AlertsPage"));
const ProcessTypesPage = lazy(() => import("./pages/ProcessTypesPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const MenuSettingsPage = lazy(() => import("./pages/MenuSettingsPage"));
const DataWallPage = lazy(() => import("./pages/DataWallPage"));
const WallSettingsPage = lazy(() => import("./pages/WallSettingsPage"));
const ScenesPage = lazy(() => import("./pages/ScenesPage"));
const MembersPage = lazy(() => import("./pages/MembersPage"));
const CaregiversPage = lazy(() => import("./pages/CaregiversPage"));
const GaitSensorsPage = lazy(() => import("./pages/GaitSensorsPage"));
const GaitUsersPage = lazy(() => import("./pages/GaitUsersPage"));
const GaitRecordsPage = lazy(() => import("./pages/GaitRecordsPage"));
const RealtimePage = lazy(() => import("./pages/RealtimePage"));
const LinkPage = lazy(() => import("./pages/LinkPage"));
const MonitorMode = lazy(() => import("./monitor/MonitorMode"));

function PaneFallback() {
  return (
    <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <Spin />
    </div>
  );
}

const PANE_ORDER: NavKey[] = ["devices", "spaces", "delivery", "rooms", "scenes", "members", "caregivers", "alerts", "processTypes", "realtime", "settings", "menus", "dataWall", "wallSettings", "gaitSensors", "gaitUsers", "gaitRecords"];

async function logout() {
  await stopRealtime();
  await signOut();
  session.set(null);
}

/** 运维端外壳（与用户端共用 core 的 AppShell）：没有左侧模块栏，登录后是工作台，模块在标题栏里以标签打开 */
export default function Shell({ s }: { s: Session }) {
  const { notification } = App.useApp();
  /** 打开的模块标签（顺序即标签顺序）；每次登录都从工作台开始 */
  const [tabs, setTabs] = useState<OpenKey[]>([]);
  const [active, setActive] = useState<TabKey>("home");
  const [unread, setUnread] = useState(0);
  const [monitor, setMonitor] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  /** 从数据魔墙点房间进监控模式时，选中那个房间 */
  const [monitorRoom, setMonitorRoom] = useState<string>();
  /** 从传感器、用户跳到采集记录时带的筛选 */
  const [recordFocus, setRecordFocus] = useState<RecordFocus>();
  // 告警弹窗（系统设置里打开）；监控模式有自己的告警列表，开着时不在应用内弹提醒
  const alertCenter = useAlertCenter(s.orgId, usePopupSettings(), monitor);

  const onEvent = useCallback(
    (e: RealtimeEvent) => {
      // 设备数据推送量很大（几十台设备每秒十几条），这里不能改 state，否则每条推送所有标签都重新渲染一遍
      logEvent(e);
      if (e.method !== "DeviceData") setUnread((n) => n + 1);
      if (e.method === "AntNotification" && e.payload && typeof e.payload === "object") {
        const p = e.payload as { message?: string; description?: string };
        notification.open({ message: p.message ?? "平台通知", description: p.description, placement: "bottomRight" });
      }
    },
    [notification],
  );
  const rt = useRealtime(s.orgId, onEvent);
  const names = useNames();
  const brand = useBrand();

  // 名称和 Logo 按机构：登录、切换机构时读一次
  useEffect(() => {
    refreshBrand();
  }, [s.orgId]);

  /** 打开模块：已经开着就切过去；监控不开标签，打开全屏监控模式 */
  const go = useCallback((k: ItemKey | "home") => {
    if (k === "monitor") return setMonitor(true);
    if (k !== "home") setTabs((t) => (t.includes(k) ? t : [...t, k]));
    setActive(k);
  }, []);

  const openRecords = useCallback(
    (f: Omit<RecordFocus, "seq">) => {
      setRecordFocus((old) => ({ ...f, seq: (old?.seq ?? 0) + 1 }));
      go("gaitRecords");
    },
    [go],
  );

  // 权限按机构算：切到没有权限的机构时，关掉已经打开的步态模块
  useEffect(() => {
    const denied = tabs.filter((k) => !isLink(k) && !moduleAllowed(s, k));
    if (denied.length) {
      setTabs((t) => t.filter((k) => !denied.includes(k)));
      if (active !== "home" && denied.includes(active)) setActive("home");
    }
  }, [s, tabs, active]);

  // 推送页开着时新消息直接算已读
  useEffect(() => {
    if (active === "realtime" && unread) setUnread(0);
  }, [active, unread]);

  /** 关掉的是当前标签时，切到它左边的那个（没有就回工作台） */
  const close = useCallback(
    (keys: OpenKey[]) => {
      const i = active === "home" ? -1 : tabs.indexOf(active);
      const rest = tabs.filter((t) => !keys.includes(t));
      setTabs(rest);
      if (active !== "home" && keys.includes(active)) setActive(tabs.slice(0, i).reverse().find((t) => rest.includes(t)) ?? rest[0] ?? "home");
    },
    [tabs, active],
  );

  // Ctrl+K 全局命令面板，Ctrl+W 关闭当前标签，Ctrl+Tab / Ctrl+Shift+Tab 切换，Ctrl+1 回工作台（监控模式开着时不处理）
  useEffect(() => {
    if (monitor) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if (!e.ctrlKey) return;
      const all: TabKey[] = ["home", ...tabs];
      if (e.key === "Tab") {
        const i = all.indexOf(active);
        go(all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length]);
      } else if (key === "w") {
        if (active !== "home") close([active]);
      } else if (e.key === "1") go("home");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [monitor, tabs, active, go, close]);

  const displayName = s.realName || s.nickName || s.userName;
  const st = STATE_TEXT[rt];

  return (
    // 以 orgId 作为 key：切换机构时快速开始的检查结果和本机记录都换成新机构的
    <GuideProvider key={s.orgId} orgId={s.orgId} nav={isLink(active) ? "home" : active} onNav={go}>
      <SetupProvider
        s={s}
        onOpenMonitor={(roomId) => {
          setMonitorRoom(roomId);
          setMonitor(true);
        }}
      >
      <AppShell
        appName={brand.name}
        logo={<BrandLogo size={24} />}
        org={<OrgPicker s={s} className="shell-org" fallback={<span className="shell-pill">{s.orgName}</span>} />}
        live={{ text: `实时${st.text}`, color: st.dot, title: "SignalR /hub/message" }}
        user={{
          name: displayName,
          sub: s.isSa ? "超管" : undefined,
          menu: [
            { key: "info", label: s.userName, disabled: true },
            { type: "divider" },
            // 工作台上可以把系统设置隐藏，这里总能进
            { key: "settings", label: names.module("settings"), icon: <SettingOutlined />, onClick: () => go("settings") },
            { key: "logout", label: "退出登录", icon: <LogoutOutlined />, danger: true, onClick: logout },
          ],
        }}
        tabs={<WorkTabs tabs={tabs} active={active} badges={{ realtime: unread }} onSelect={go} onClose={close} onReorder={setTabs} />}
        actions={
          <span className="shell-actions-group">
            <CommandTrigger onClick={() => setCmdOpen(true)} />
            <GuideEntry />
          </span>
        }
      >
        {/* 以 orgId 作为 key：切换机构时页面整体重新挂载、重新请求。快速开始清单浮在页面右上角，可以拖动、收起 */}
        <div key={s.orgId} className="guide-layout">
          <div className="guide-page">
            <GuideBanner />
            {/* 打开的标签都保持挂载、只是隐藏，切回来时筛选、选中、滚动位置都还在 */}
            <div className="guide-page-body">
              <div className="tab-pane" hidden={active !== "home"} style={{ overflow: "auto" }}>
                <ErrorBoundary title="工作台" resetKey={s.orgId}>
                  <Workbench s={s} unread={unread} onOpen={go} />
                </ErrorBoundary>
              </div>
              {/* 按固定顺序渲染，拖动标签排序时页面的 DOM 不移动（移动会丢滚动位置） */}
              {PANE_ORDER.filter((k) => tabs.includes(k)).map((k) => (
                <div key={k} className="tab-pane" hidden={active !== k}>
                  <ErrorBoundary title={names.module(k)} resetKey={s.orgId} onClose={() => close([k])}>
                    <PaneActive.Provider value={active === k && !monitor}>
                      <Suspense fallback={<PaneFallback />}>
                        {k === "devices" ? (
                          <DevicesPage />
                        ) : k === "spaces" ? (
                          <SpacesPage />
                        ) : k === "delivery" ? (
                          <DeliveryPage />
                        ) : k === "rooms" ? (
                          <RoomsPage />
                        ) : k === "scenes" ? (
                          <ScenesPage />
                        ) : k === "members" ? (
                          <MembersPage />
                        ) : k === "caregivers" ? (
                          <CaregiversPage />
                        ) : k === "gaitSensors" ? (
                          <GaitSensorsPage onOpenRecords={openRecords} />
                        ) : k === "gaitUsers" ? (
                          <GaitUsersPage onOpenRecords={openRecords} />
                        ) : k === "gaitRecords" ? (
                          <GaitRecordsPage focus={recordFocus} />
                        ) : k === "alerts" ? (
                          <AlertsPage />
                        ) : k === "processTypes" ? (
                          <ProcessTypesPage />
                        ) : k === "settings" ? (
                          <SettingsPage onOpen={go} />
                        ) : k === "menus" ? (
                          <MenuSettingsPage />
                        ) : k === "wallSettings" ? (
                          <WallSettingsPage onOpen={go} />
                        ) : k === "dataWall" ? (
                          <DataWallPage
                            active={active === "dataWall" && !monitor}
                            onOpenSettings={() => go("wallSettings")}
                            rt={rt}
                            onOpenRoom={(id) => {
                              setMonitorRoom(id);
                              setMonitor(true);
                            }}
                          />
                        ) : (
                          <RealtimePage state={rt} />
                        )}
                      </Suspense>
                    </PaneActive.Provider>
                  </ErrorBoundary>
                </div>
              ))}
              {/* 菜单设置里新增的链接模块，按打开先后 */}
              {tabs.filter(isLink).map((k) => (
                <div key={k} className="tab-pane" hidden={active !== k}>
                  <ErrorBoundary title={names.module(k)} resetKey={s.orgId} onClose={() => close([k])}>
                    <Suspense fallback={<PaneFallback />}>
                      <LinkPage k={k} active={active === k && !monitor} />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              ))}
            </div>
          </div>
          <GuideDrawer orgName={s.orgName} />
        </div>
        {monitor && (
          <ErrorBoundary
            title="实时监控"
            resetKey={s.orgId}
            onClose={() => {
              setMonitor(false);
              setMonitorRoom(undefined);
            }}
          >
            <Suspense fallback={<PaneFallback />}>
              <MonitorMode
                key={`monitor-${s.orgId}`}
                s={s}
                rt={rt}
                initialRoom={monitorRoom}
                onExit={(to) => {
                  setMonitor(false);
                  setMonitorRoom(undefined);
                  if (to) go(to);
                }}
              />
            </Suspense>
          </ErrorBoundary>
        )}
        <ProcessDialog alerts={alertCenter.processing && [alertCenter.processing]} onClose={alertCenter.closeProcessing} onDone={alertCenter.done} />
        <CommandPalette s={s} open={cmdOpen && !monitor} onClose={() => setCmdOpen(false)} onOpen={go} />
      </AppShell>
      </SetupProvider>
    </GuideProvider>
  );
}

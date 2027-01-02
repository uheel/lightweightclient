import { useEffect, useRef, useState } from "react";
import { BellRing, ChevronRight, QrCode } from "lucide-react";
import {
  getOrgTree,
  isServerClockSynced,
  realtime,
  refreshOrgTimeZone,
  session,
  startRealtime,
  stopRealtime,
  type RealtimeState,
  type Session,
} from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import { alertLocationText, isUrgentAlert, type MobileAlert } from "./alerts/api";
import { useMobileAlerts } from "./alerts/useMobileAlerts";
import { clearMobileCache } from "./cache/dataCache";
import { clearSleepSummaryCache } from "./care/sleepApi";
import { AlertSheet } from "./components/AlertSheet";
import { BottomSheet } from "./components/BottomSheet";
import { flattenOrgTree, OrgPickerSheet, type FlatOrgItem } from "./components/OrgPickerSheet";
import { ToastProvider } from "./components/Toast";
import { hapticAlert } from "./native/bridge";
import { LoginPage } from "./pages/LoginPage";
import { RoleSelectPage } from "./pages/RoleSelectPage";
import {
  loadInstallerPrefs,
  setRoleMode,
  setThemeMode,
  setUserHomeView,
  type AppRoleMode,
  type AppThemeMode,
  type UserHomeViewMode,
} from "./storage/installerPrefs";
import { applyAppTheme, subscribeSystemTheme } from "./theme";
import { CareHomeView } from "./tabs/CareHomeView";
import { DevicesTab } from "./tabs/DevicesTab";
import { ProfileTab } from "./tabs/ProfileTab";
import { ProjectsTab } from "./tabs/ProjectsTab";
import { QuickSetupTab } from "./tabs/QuickSetupTab";
import { deliverySync, subscribeDeliveryChanges } from "./delivery/syncEngine";

type TabKey = "setup" | "devices" | "projects";

export default function App({ initialSession }: { initialSession: Session | null }) {
  const [roleMode, setRoleModeState] = useState<AppRoleMode | undefined>(() => loadInstallerPrefs().roleMode);
  const [themeMode, setThemeModeState] = useState<AppThemeMode>(() => loadInstallerPrefs().themeMode ?? "system");
  const [userHomeView, setUserHomeViewState] = useState<UserHomeViewMode>(() => loadInstallerPrefs().userHomeView ?? "card");
  const [cur, setCur] = useState<Session | null>(initialSession);
  const [expired, setExpired] = useState(false);
  const [tab, setTab] = useState<TabKey>("setup");
  const [visited, setVisited] = useState<Record<TabKey, boolean>>({ setup: true, devices: false, projects: false });
  const [rt, setRt] = useState<RealtimeState>(realtime.state);
  const [pendingDevice, setPendingDevice] = useState<Radar | null>(null);
  const [configureOrigin, setConfigureOrigin] = useState<"devices" | "projects" | null>(null);
  const [devicesRefresh, setDevicesRefresh] = useState(0);
  const [pendingDeliveryCount, setPendingDeliveryCount] = useState(0);
  const [profileOpen, setProfileOpen] = useState(false);
  const [orgPickerOpen, setOrgPickerOpen] = useState(false);
  const [orgs, setOrgs] = useState<FlatOrgItem[]>([]);
  const [orgsLoading, setOrgsLoading] = useState(false);
  const [alertSheetOpen, setAlertSheetOpen] = useState(false);
  const [jumpAlert, setJumpAlert] = useState<MobileAlert | null>(null);
  const [dockVisible, setDockVisible] = useState(true);
  const [pendingScan, setPendingScan] = useState(false);
  const roleUnderlayRef = useRef<HTMLDivElement>(null);
  const authScrimRef = useRef<HTMLDivElement>(null);
  const devicesUnderlayRef = useRef<HTMLDivElement>(null);
  const projectsUnderlayRef = useRef<HTMLDivElement>(null);
  const externalScrimRef = useRef<HTMLDivElement>(null);

  const alerts = useMobileAlerts(cur?.orgId, !!(roleMode && cur), () => hapticAlert());

  useEffect(() => {
    const offS = session.subscribe((next, reason) => {
      setCur(next);
      if (reason === "expired") setExpired(true);
      else if (next) setExpired(false);
    });
    const offR = realtime.onState((st) => setRt(st));
    return () => {
      offS();
      offR();
    };
  }, []);

  useEffect(() => {
    if (cur) {
      void startRealtime();
      if (!cur.timeZone || !isServerClockSynced()) {
        void refreshOrgTimeZone();
      }
    } else {
      void stopRealtime();
    }
  }, [cur?.token, cur?.orgId]);

  const rootOrgId = cur?.rawOrgId || cur?.orgId;
  useEffect(() => {
    if (!cur) {
      setOrgs([]);
      setOrgsLoading(false);
      setOrgPickerOpen(false);
      return;
    }
    let active = true;
    setOrgsLoading(true);
    getOrgTree()
      .then((tree) => {
        if (active) setOrgs(flattenOrgTree(tree));
      })
      .catch(() => {
        if (active) setOrgs([]);
      })
      .finally(() => {
        if (active) setOrgsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [cur?.server, cur?.userId, rootOrgId]);

  useEffect(() => {
    if (!cur || roleMode === "simple") {
      setPendingDeliveryCount(0);
      return;
    }
    const refreshCount = () => {
      void deliverySync
        .listCurrentOrgDrafts()
        .then((list) => setPendingDeliveryCount(list.length))
        .catch(() => {});
    };
    refreshCount();
    return subscribeDeliveryChanges(refreshCount);
  }, [cur?.server, cur?.orgId, roleMode]);

  useEffect(() => {
    applyAppTheme(themeMode);
    if (themeMode !== "system") return;
    return subscribeSystemTheme(() => {
      applyAppTheme("system");
    });
  }, [themeMode]);

  function handleSelectTheme(mode: AppThemeMode) {
    setThemeMode(mode);
    setThemeModeState(mode);
  }

  function handleSelectUserHomeView(mode: UserHomeViewMode) {
    setUserHomeView(mode);
    setUserHomeViewState(mode);
  }

  function handleSelectRole(mode: AppRoleMode) {
    setRoleMode(mode);
    setRoleModeState(mode);
    setTab("setup");
    setVisited({ setup: true, devices: false, projects: false });
    setPendingDevice(null);
    setConfigureOrigin(null);
    setPendingScan(false);
    setProfileOpen(false);
    setOrgPickerOpen(false);
    setAlertSheetOpen(false);
    setJumpAlert(null);
    setDockVisible(true);
  }

  function handleViewAlertRoom(a: MobileAlert) {
    setAlertSheetOpen(false);
    alerts.dismissIncoming();
    setJumpAlert(a);
    if (roleMode !== "simple") {
      switchTab("devices");
    }
  }

  function switchTab(next: TabKey) {
    setConfigureOrigin(null);
    setVisited((v) => (v[next] ? v : { ...v, [next]: true }));
    setTab(next);
    setPendingScan(false);
  }

  // 1 & 2. 身份选择页 + 登录页（同栈叠层：从登录页返回选身份页时执行双层曲线过渡）
  if (!roleMode || !cur) {
    return (
      <ToastProvider>
        <div className="m-pb-stack m-pb-auth-stack">
          <div
            ref={roleUnderlayRef}
            className="m-pb-auth-underlay"
            aria-hidden={!!(roleMode && !cur)}
            style={roleMode && !cur ? { pointerEvents: "none" } : undefined}
          >
            <RoleSelectPage onSelect={handleSelectRole} />
          </div>
          {roleMode && !cur && (
            <>
              <div ref={authScrimRef} className="m-pb-underlay-scrim" aria-hidden="true" />
              <LoginPage
                roleMode={roleMode}
                underlayRef={roleUnderlayRef}
                scrimRef={authScrimRef}
                onSwitchRole={() => setRoleModeState(undefined)}
                onLoggedIn={(s) => setCur(s)}
                expiredHint={expired}
              />
            </>
          )}
        </div>
      </ToastProvider>
    );
  }

  const isSimple = roleMode === "simple";
  const editingFromDevices = tab === "setup" && configureOrigin === "devices";
  const editingFromProjects = tab === "setup" && configureOrigin === "projects";
  const editingFromExternal = editingFromDevices || editingFromProjects;
  const canSwitchOrg = orgs.length > 1;
  const displayName = cur.realName || cur.nickName || cur.userName || "我";
  const userInitial = displayName.trim().slice(0, 1).toUpperCase();

  return (
    <ToastProvider>
      <div className="m-app" data-role={roleMode}>
        {/* 任意页面收到新联动告警时的顶部轻量推送条 */}
        {alerts.incoming && (
          <button
            type="button"
            className={`m-alert-toast${isUrgentAlert(alerts.incoming) ? "" : " warn"}`}
            onClick={() => {
              alerts.dismissIncoming();
              setAlertSheetOpen(true);
            }}
          >
            <span className="m-alert-bar-left">
              <BellRing size={15} style={{ flexShrink: 0 }} />
              <span>
                新告警：{alertLocationText(alerts.incoming)} · {alerts.incoming.alertTypeName}
              </span>
            </span>
            <span className="m-alert-bar-count">
              查看
              <ChevronRight size={13} />
            </span>
          </button>
        )}

        {isSimple ? (
          <CareHomeView
            orgId={cur.orgId}
            orgName={cur.orgName}
            canSwitchOrg={canSwitchOrg}
            onOpenOrgPicker={() => setOrgPickerOpen(true)}
            userInitial={userInitial}
            rtState={rt}
            homeView={userHomeView}
            onChangeHomeView={handleSelectUserHomeView}
            alerts={alerts}
            onOpenAlerts={() => setAlertSheetOpen(true)}
            jumpAlert={jumpAlert}
            onJumpAlertConsumed={() => setJumpAlert(null)}
            onOpenProfile={() => setProfileOpen(true)}
          />
        ) : (
          <>
            {visited.setup && (
              <div
                style={
                  editingFromExternal
                    ? { position: "absolute", inset: 0, zIndex: 35, display: "flex", flexDirection: "column", minHeight: 0 }
                    : { display: tab === "setup" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }
                }
              >
                <QuickSetupTab
                  s={cur}
                  active={tab === "setup"}
                  orgName={cur.orgName}
                  canSwitchOrg={canSwitchOrg}
                  onOpenOrgPicker={() => setOrgPickerOpen(true)}
                  userInitial={userInitial}
                  rtState={rt}
                  autoScan={pendingScan}
                  onAutoScanConsumed={() => setPendingScan(false)}
                  onOpenProfile={() => setProfileOpen(true)}
                  onDockVisibleChange={setDockVisible}
                  externalDevice={pendingDevice}
                  externalOrigin={editingFromExternal}
                  externalUnderlayRef={
                    editingFromDevices
                      ? devicesUnderlayRef
                      : editingFromProjects
                        ? projectsUnderlayRef
                        : undefined
                  }
                  externalScrimRef={editingFromExternal ? externalScrimRef : undefined}
                  onClearExternal={() => setPendingDevice(null)}
                  onReturnToOrigin={() => {
                    const target = configureOrigin ?? "devices";
                    setConfigureOrigin(null);
                    setTab(target);
                  }}
                  onClearOrigin={() => setConfigureOrigin(null)}
                  onRefreshTrigger={() => setDevicesRefresh((n) => n + 1)}
                />
              </div>
            )}

            {visited.devices && (
              <div
                ref={devicesUnderlayRef}
                aria-hidden={editingFromDevices || undefined}
                style={
                  editingFromDevices
                    ? { display: "flex", flexDirection: "column", flex: 1, minHeight: 0, position: "relative", zIndex: 25, pointerEvents: "none" }
                    : { display: tab === "devices" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }
                }
              >
                <DevicesTab
                  orgId={cur.orgId}
                  refreshKey={devicesRefresh}
                  active={tab === "devices"}
                  orgName={cur.orgName}
                  canSwitchOrg={canSwitchOrg}
                  onOpenOrgPicker={() => setOrgPickerOpen(true)}
                  userInitial={userInitial}
                  rtState={rt}
                  alertCount={alerts.pendingTotal}
                  urgentAlertCount={alerts.urgentCount}
                  onOpenAlerts={() => setAlertSheetOpen(true)}
                  jumpAlert={jumpAlert}
                  onJumpAlertConsumed={() => setJumpAlert(null)}
                  onOpenProfile={() => setProfileOpen(true)}
                  onDockVisibleChange={setDockVisible}
                  keepDetailWhileInactive={configureOrigin === "devices"}
                  onConfigureDevice={(d) => {
                    setConfigureOrigin("devices");
                    setPendingDevice(d);
                    setVisited((v) => (v.setup ? v : { ...v, setup: true }));
                    setTab("setup");
                    setPendingScan(false);
                    setDockVisible(false);
                  }}
                />
              </div>
            )}

            {visited.projects && (
              <div
                ref={projectsUnderlayRef}
                aria-hidden={editingFromProjects || undefined}
                style={
                  editingFromProjects
                    ? { display: "flex", flexDirection: "column", flex: 1, minHeight: 0, position: "relative", zIndex: 25, pointerEvents: "none" }
                    : { display: tab === "projects" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }
                }
              >
                <ProjectsTab
                  orgId={cur.orgId}
                  orgName={cur.orgName}
                  refreshKey={devicesRefresh}
                  active={tab === "projects"}
                  canSwitchOrg={canSwitchOrg}
                  onOpenOrgPicker={() => setOrgPickerOpen(true)}
                  userInitial={userInitial}
                  rtState={rt}
                  onOpenProfile={() => setProfileOpen(true)}
                  onDockVisibleChange={setDockVisible}
                  onConfigureDevice={(d) => {
                    setConfigureOrigin("projects");
                    setPendingDevice(d);
                    setVisited((v) => (v.setup ? v : { ...v, setup: true }));
                    setTab("setup");
                    setPendingScan(false);
                    setDockVisible(false);
                  }}
                  onMutated={() => setDevicesRefresh((n) => n + 1)}
                />
              </div>
            )}

            {editingFromExternal && (
              <div
                ref={externalScrimRef}
                className="m-pb-underlay-scrim"
                style={{ zIndex: 30 }}
                aria-hidden="true"
              />
            )}

            {/* 底栏常驻渲染于 m-pb-overlay (z-index:25) 之下，从配置页侧滑返回时自然透出、零卸载重建闪烁 */}
            <nav
              className={dockVisible ? "m-pro-dock" : "m-pro-dock behind"}
              aria-label="主导航"
              aria-hidden={!dockVisible}
            >
              <div className="m-pro-dock-pill">
                <button type="button" className={tab === "setup" ? "active" : ""} onClick={() => switchTab("setup")}>
                  快配
                </button>
                <button type="button" className={tab === "devices" ? "active" : ""} onClick={() => switchTab("devices")}>
                  设备
                </button>
                <button type="button" className={tab === "projects" ? "active" : ""} onClick={() => switchTab("projects")}>
                  项目
                  {pendingDeliveryCount > 0 && <span className="m-dock-badge-dot" aria-hidden="true" />}
                </button>
              </div>
              <button
                type="button"
                className="m-scan-shutter"
                aria-label="扫码添加或配置设备"
                onClick={() => {
                  setConfigureOrigin(null);
                  setVisited((v) => (v.setup ? v : { ...v, setup: true }));
                  setTab("setup");
                  setDockVisible(true);
                  setPendingScan(true);
                }}
              >
                <QrCode size={21} />
              </button>
            </nav>
          </>
        )}

        <BottomSheet
          open={profileOpen}
          title={isSimple ? "个人与设置" : "工作台设置"}
          onClose={() => setProfileOpen(false)}
        >
          <ProfileTab
            s={cur}
            roleMode={roleMode}
            themeMode={themeMode}
            onChangeThemeMode={handleSelectTheme}
            userHomeView={userHomeView}
            onChangeUserHomeView={handleSelectUserHomeView}
            canSwitchOrg={canSwitchOrg}
            onOpenOrgPicker={() => setOrgPickerOpen(true)}
            inSheet
            onChangeRoleMode={handleSelectRole}
            onSessionChange={(next) => {
              if (!next) {
                clearMobileCache();
                clearSleepSummaryCache();
                setConfigureOrigin(null);
                setPendingScan(false);
                setProfileOpen(false);
                setOrgPickerOpen(false);
                setAlertSheetOpen(false);
                setJumpAlert(null);
              }
              setCur(next);
            }}
          />
        </BottomSheet>

        <OrgPickerSheet
          open={orgPickerOpen}
          onClose={() => setOrgPickerOpen(false)}
          orgs={orgs}
          loading={orgsLoading}
          currentOrgId={cur.orgId}
          isSimple={isSimple}
          onSwitched={(next) => {
            if (next) setCur(next);
          }}
        />

        <AlertSheet
          open={alertSheetOpen}
          orgId={cur.orgId}
          variant={isSimple ? "timeline" : "center"}
          alerts={alerts}
          onClose={() => setAlertSheetOpen(false)}
          onViewRoom={handleViewAlertRoom}
        />
      </div>
    </ToastProvider>
  );
}

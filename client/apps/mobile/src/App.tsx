import { useEffect, useState } from "react";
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
import { QuickSetupTab } from "./tabs/QuickSetupTab";

type TabKey = "setup" | "devices";

export default function App({ initialSession }: { initialSession: Session | null }) {
  const [roleMode, setRoleModeState] = useState<AppRoleMode | undefined>(() => loadInstallerPrefs().roleMode);
  const [themeMode, setThemeModeState] = useState<AppThemeMode>(() => loadInstallerPrefs().themeMode ?? "system");
  const [userHomeView, setUserHomeViewState] = useState<UserHomeViewMode>(() => loadInstallerPrefs().userHomeView ?? "card");
  const [cur, setCur] = useState<Session | null>(initialSession);
  const [expired, setExpired] = useState(false);
  const [tab, setTab] = useState<TabKey>("setup");
  const [visited, setVisited] = useState<Record<TabKey, boolean>>({ setup: true, devices: false });
  const [rt, setRt] = useState<RealtimeState>(realtime.state);
  const [pendingDevice, setPendingDevice] = useState<Radar | null>(null);
  const [devicesRefresh, setDevicesRefresh] = useState(0);
  const [profileOpen, setProfileOpen] = useState(false);
  const [orgPickerOpen, setOrgPickerOpen] = useState(false);
  const [orgs, setOrgs] = useState<FlatOrgItem[]>([]);
  const [orgsLoading, setOrgsLoading] = useState(false);
  const [alertSheetOpen, setAlertSheetOpen] = useState(false);
  const [jumpAlert, setJumpAlert] = useState<MobileAlert | null>(null);
  const [dockVisible, setDockVisible] = useState(true);
  const [pendingScan, setPendingScan] = useState(false);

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
    setVisited({ setup: true, devices: false });
    setPendingDevice(null);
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
    setVisited((v) => (v[next] ? v : { ...v, [next]: true }));
    setTab(next);
    setPendingScan(false);
    setDockVisible(true);
  }

  // 1. 首次打开 App：先弹出双身份架构引导页
  if (!roleMode) {
    return (
      <ToastProvider>
        <RoleSelectPage onSelect={handleSelectRole} />
      </ToastProvider>
    );
  }

  // 2. 登录页（按身份模式适配主题与服务器入口）
  if (!cur) {
    return (
      <ToastProvider>
        <LoginPage
          roleMode={roleMode}
          onSwitchRole={() => setRoleModeState(undefined)}
          onLoggedIn={(s) => setCur(s)}
          expiredHint={expired}
        />
      </ToastProvider>
    );
  }

  const isSimple = roleMode === "simple";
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
              <div style={{ display: tab === "setup" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }}>
                <QuickSetupTab
                  s={cur}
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
                  onClearExternal={() => setPendingDevice(null)}
                  onRefreshTrigger={() => setDevicesRefresh((n) => n + 1)}
                />
              </div>
            )}

            {visited.devices && (
              <div style={{ display: tab === "devices" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }}>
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
                  onConfigureDevice={(d) => {
                    setPendingDevice(d);
                    switchTab("setup");
                  }}
                />
              </div>
            )}

            {dockVisible && (
              <nav className="m-pro-dock" aria-label="主导航">
                <div className="m-pro-dock-pill">
                  <button type="button" className={tab === "setup" ? "active" : ""} onClick={() => switchTab("setup")}>
                    快配
                  </button>
                  <button type="button" className={tab === "devices" ? "active" : ""} onClick={() => switchTab("devices")}>
                    设备
                  </button>
                </div>
                <button
                  type="button"
                  className="m-scan-shutter"
                  aria-label="扫码添加或配置设备"
                  onClick={() => {
                    setVisited((v) => (v.setup ? v : { ...v, setup: true }));
                    setTab("setup");
                    setDockVisible(true);
                    setPendingScan(true);
                  }}
                >
                  <QrCode size={21} />
                </button>
              </nav>
            )}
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

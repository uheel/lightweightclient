import { useEffect, useState } from "react";
import { BellRing, ChevronRight, QrCode } from "lucide-react";
import { realtime, session, startRealtime, stopRealtime, type RealtimeState, type Session } from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import { alertLocationText, isUrgentAlert, type MobileAlert } from "./alerts/api";
import { useMobileAlerts } from "./alerts/useMobileAlerts";
import { clearMobileCache } from "./cache/dataCache";
import { AlertSheet } from "./components/AlertSheet";
import { BottomSheet } from "./components/BottomSheet";
import { ToastProvider } from "./components/Toast";
import { hapticAlert } from "./native/bridge";
import { LoginPage } from "./pages/LoginPage";
import { RoleSelectPage } from "./pages/RoleSelectPage";
import { loadInstallerPrefs, setRoleMode, setThemeMode, type AppRoleMode, type AppThemeMode } from "./storage/installerPrefs";
import { applyAppTheme, subscribeSystemTheme } from "./theme";
import { DevicesTab } from "./tabs/DevicesTab";
import { ProfileTab } from "./tabs/ProfileTab";
import { QuickSetupTab } from "./tabs/QuickSetupTab";
import { SimpleRoomsTab } from "./tabs/SimpleRoomsTab";
import { SimpleSetupTab } from "./tabs/SimpleSetupTab";

type TabKey = "setup" | "devices";

export default function App({ initialSession }: { initialSession: Session | null }) {
  const [roleMode, setRoleModeState] = useState<AppRoleMode | undefined>(() => loadInstallerPrefs().roleMode);
  const [themeMode, setThemeModeState] = useState<AppThemeMode>(() => loadInstallerPrefs().themeMode ?? "system");
  const [cur, setCur] = useState<Session | null>(initialSession);
  const [expired, setExpired] = useState(false);
  const [tab, setTab] = useState<TabKey>(() => (loadInstallerPrefs().roleMode === "simple" ? "devices" : "setup"));
  const [visited, setVisited] = useState<Record<TabKey, boolean>>(() => {
    const first: TabKey = loadInstallerPrefs().roleMode === "simple" ? "devices" : "setup";
    return { setup: first === "setup", devices: first === "devices" };
  });
  const [rt, setRt] = useState<RealtimeState>(realtime.state);
  const [pendingDevice, setPendingDevice] = useState<Radar | null>(null);
  const [devicesRefresh, setDevicesRefresh] = useState(0);
  const [profileOpen, setProfileOpen] = useState(false);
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
    } else {
      void stopRealtime();
    }
  }, [cur?.token, cur?.orgId]);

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

  function handleSelectRole(mode: AppRoleMode) {
    const first: TabKey = mode === "simple" ? "devices" : "setup";
    setRoleMode(mode);
    setRoleModeState(mode);
    setTab(first);
    setVisited({ setup: first === "setup", devices: first === "devices" });
    setPendingDevice(null);
    setPendingScan(false);
    setProfileOpen(false);
    setAlertSheetOpen(false);
    setJumpAlert(null);
    setDockVisible(true);
  }

  function handleViewAlertRoom(a: MobileAlert) {
    setAlertSheetOpen(false);
    alerts.dismissIncoming();
    setJumpAlert(a);
    switchTab("devices");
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

        {visited.setup && (
          <div style={{ display: tab === "setup" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }}>
            {isSimple ? (
              <SimpleSetupTab
                s={cur}
                orgName={cur.orgName}
                userInitial={userInitial}
                rtState={rt}
                onOpenProfile={() => setProfileOpen(true)}
                onDockVisibleChange={setDockVisible}
                externalDevice={pendingDevice}
                onClearExternal={() => setPendingDevice(null)}
                onGoRooms={() => {
                  setDevicesRefresh((n) => n + 1);
                  switchTab("devices");
                }}
              />
            ) : (
              <QuickSetupTab
                s={cur}
                orgName={cur.orgName}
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
            )}
          </div>
        )}

        {visited.devices && (
          <div style={{ display: tab === "devices" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }}>
            {isSimple ? (
              <SimpleRoomsTab
                orgId={cur.orgId}
                refreshKey={devicesRefresh}
                active={tab === "devices"}
                orgName={cur.orgName}
                userInitial={userInitial}
                rtState={rt}
                alerts={alerts}
                onOpenAlerts={() => setAlertSheetOpen(true)}
                jumpAlert={jumpAlert}
                onJumpAlertConsumed={() => setJumpAlert(null)}
                onOpenProfile={() => setProfileOpen(true)}
                onGoSetup={() => switchTab("setup")}
                onReconfigure={(d) => {
                  setPendingDevice(d);
                  switchTab("setup");
                }}
              />
            ) : (
              <DevicesTab
                orgId={cur.orgId}
                refreshKey={devicesRefresh}
                active={tab === "devices"}
                orgName={cur.orgName}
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
            )}
          </div>
        )}

        {/* 悬浮底部导航：家属端居中双胶囊，运维端双胶囊 + 独立圆快门扫码键 */}
        {dockVisible && isSimple && (
          <nav className="m-simple-dock" aria-label="主导航">
            <button type="button" className={tab === "devices" ? "active" : ""} onClick={() => switchTab("devices")}>
              守护
            </button>
            <button type="button" className={tab === "setup" ? "active" : ""} onClick={() => switchTab("setup")}>
              装机
            </button>
          </nav>
        )}

        {dockVisible && !isSimple && (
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
              aria-label="扫码快配雷达"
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
            inSheet
            onChangeRoleMode={handleSelectRole}
            onSessionChange={(next) => {
              if (!next) {
                clearMobileCache();
                setPendingScan(false);
                setProfileOpen(false);
                setAlertSheetOpen(false);
                setJumpAlert(null);
              }
              setCur(next);
            }}
          />
        </BottomSheet>

        <AlertSheet
          open={alertSheetOpen}
          variant={isSimple ? "timeline" : "center"}
          alerts={alerts}
          onClose={() => setAlertSheetOpen(false)}
          onViewRoom={handleViewAlertRoom}
        />
      </div>
    </ToastProvider>
  );
}

import { useEffect, useState } from "react";
import { Cpu, QrCode, Radio, User } from "lucide-react";
import { realtime, session, startRealtime, stopRealtime, type RealtimeState, type Session } from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import { ToastProvider } from "./components/Toast";
import { LoginPage } from "./pages/LoginPage";
import { DevicesTab } from "./tabs/DevicesTab";
import { ProfileTab } from "./tabs/ProfileTab";
import { QuickSetupTab } from "./tabs/QuickSetupTab";

type TabKey = "setup" | "devices" | "profile";

export default function App({ initialSession }: { initialSession: Session | null }) {
  const [cur, setCur] = useState<Session | null>(initialSession);
  const [expired, setExpired] = useState(false);
  const [tab, setTab] = useState<TabKey>("setup");
  const [rt, setRt] = useState<RealtimeState>(realtime.state);
  const [pendingDevice, setPendingDevice] = useState<Radar | null>(null);
  const [devicesRefresh, setDevicesRefresh] = useState(0);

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

  if (!cur) {
    return (
      <ToastProvider>
        <LoginPage onLoggedIn={(s) => setCur(s)} expiredHint={expired} />
      </ToastProvider>
    );
  }

  const rtOk = rt === "connected";
  const rtWarn = rt === "connecting" || rt === "reconnecting";

  return (
    <ToastProvider>
      <div className="m-app">
        <header className="m-topbar">
          <div className="m-topbar-left">
            <div className="m-logo-mark">
              <Radio size={17} />
            </div>
            <div className="m-topbar-title">
              <b>雷达快配</b>
              <span>{cur.orgName}</span>
            </div>
          </div>
          <span className="m-rt-pill">
            <span className={`m-rt-dot${rtOk ? " ok" : rtWarn ? " warn" : ""}`} />
            {rtOk ? "实时已连" : rtWarn ? "连接中" : "未连接"}
          </span>
        </header>

        {tab === "setup" && (
          <QuickSetupTab
            s={cur}
            externalDevice={pendingDevice}
            onClearExternal={() => setPendingDevice(null)}
            onRefreshTrigger={() => setDevicesRefresh((n) => n + 1)}
          />
        )}
        {tab === "devices" && (
          <DevicesTab
            orgId={cur.orgId}
            refreshKey={devicesRefresh}
            onConfigureDevice={(d) => {
              setPendingDevice(d);
              setTab("setup");
            }}
          />
        )}
        {tab === "profile" && <ProfileTab s={cur} onSessionChange={setCur} />}

        <nav className="m-tabbar">
          <button type="button" className={`m-tab-btn${tab === "setup" ? " active" : ""}`} onClick={() => setTab("setup")}>
            <QrCode size={21} />
            <span>快配</span>
          </button>
          <button type="button" className={`m-tab-btn${tab === "devices" ? " active" : ""}`} onClick={() => setTab("devices")}>
            <Cpu size={21} />
            <span>设备</span>
          </button>
          <button type="button" className={`m-tab-btn${tab === "profile" ? " active" : ""}`} onClick={() => setTab("profile")}>
            <User size={21} />
            <span>我的</span>
          </button>
        </nav>
      </div>
    </ToastProvider>
  );
}

import { useEffect, useState } from "react";
import {
  Bluetooth,
  Building2,
  CloudUpload,
  GalleryHorizontalEnd,
  HeartHandshake,
  LayoutList,
  LogOut,
  Moon,
  RotateCcw,
  Server,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  UserCircle2,
  Wifi,
  Wrench,
} from "lucide-react";
import { serverDisplayName, session, signOut, type Session } from "@radar/core/runtime";
import { getBleProvisioningAdapter } from "@radar/setup/provisioning";
import {
  clearInstallerMemory,
  loadInstallerPrefs,
  removeWifiProfile,
  saveInstallerPrefs,
  type AppRoleMode,
  type AppThemeMode,
  type InstallerPrefs,
  type UserHomeViewMode,
} from "../storage/installerPrefs";
import { APP_NAME } from "../components/BrandLogo";
import { DeliverySyncSheet } from "../components/delivery/DeliverySyncSheet";
import { PrivacyComplianceSheet } from "../components/PrivacyComplianceSheet";
import { useToast } from "../components/Toast";
import { deliverySync, subscribeDeliveryChanges } from "../delivery/syncEngine";
import { getAppVersionInfo } from "../native/bridge";

export function ProfileTab({
  s,
  roleMode,
  themeMode,
  onChangeThemeMode,
  userHomeView = "card",
  onChangeUserHomeView,
  canSwitchOrg = false,
  onOpenOrgPicker,
  inSheet,
  onChangeRoleMode,
  onSessionChange,
}: {
  s: Session;
  roleMode: AppRoleMode;
  themeMode: AppThemeMode;
  onChangeThemeMode: (m: AppThemeMode) => void;
  userHomeView?: UserHomeViewMode;
  onChangeUserHomeView?: (m: UserHomeViewMode) => void;
  canSwitchOrg?: boolean;
  onOpenOrgPicker?: () => void;
  inSheet?: boolean;
  onChangeRoleMode: (m: AppRoleMode) => void;
  onSessionChange: (next: Session | null) => void;
}) {
  const isSimple = roleMode === "simple";
  const toast = useToast();
  const [prefs, setPrefs] = useState<InstallerPrefs>(() => loadInstallerPrefs());
  const [bleSupported, setBleSupported] = useState(false);
  const [deliveryQueuedCount, setDeliveryQueuedCount] = useState(0);
  const [deliveryDraftCount, setDeliveryDraftCount] = useState(0);
  const [deliverySyncOpen, setDeliverySyncOpen] = useState(false);
  const [flushingDelivery, setFlushingDelivery] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [appVer, setAppVer] = useState<{ version: string; build: string }>({ version: "0.3.0", build: "" });

  useEffect(() => {
    void getAppVersionInfo().then(setAppVer);
  }, []);

  useEffect(() => {
    const adapter = getBleProvisioningAdapter();
    if (!adapter) return;
    void adapter.isSupported().then(setBleSupported, () => setBleSupported(false));
  }, []);

  useEffect(() => {
    if (!isSimple) {
      const refreshDelivery = () => {
        void deliverySync.listCurrentOrgDrafts().then((list) => {
          setDeliveryQueuedCount(list.filter((d) => d.status === "queued" || d.status === "error").length);
          setDeliveryDraftCount(list.filter((d) => d.status === "draft").length);
        });
      };
      refreshDelivery();
      return subscribeDeliveryChanges(refreshDelivery);
    }
  }, [isSimple, s.orgId]);

  async function handleFlushDeliveryQueue() {
    setFlushingDelivery(true);
    try {
      const res = await deliverySync.flushCurrentOrgQueue();
      toast(
        `实施档案回传完成：成功 ${res.synced} 份${res.failed ? `，待重试 ${res.failed} 份` : ""}`,
        res.failed ? "warn" : "ok",
      );
    } finally {
      setFlushingDelivery(false);
    }
  }

  function togglePref(key: "hapticOnAngleOk" | "soundOnAngleOk" | "autoScanNext") {
    const next = saveInstallerPrefs({ [key]: !prefs[key] });
    setPrefs(next);
  }

  const btEntries = Object.entries(prefs.btCache)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, 6);

  return (
    <div className={inSheet ? "m-profile-in-sheet" : "m-scroll"}>
      {/* 账号卡片 */}
      <div className="m-card">
        <div className="m-row" style={{ gap: 12 }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: "50%",
              background: isSimple ? "var(--rc-online-bg)" : "var(--rc-selected-bg)",
              color: isSimple ? "var(--rc-online-fg)" : "var(--rc-primary)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <UserCircle2 size={28} />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <b style={{ fontSize: 16, display: "block" }}>{s.realName || s.nickName || s.userName}</b>
            <div className="small muted">{s.userName}</div>
          </div>
        </div>
        {!isSimple && (
          <div className="m-list-item" style={{ marginTop: 10 }}>
            <div className="m-row small"><Server size={15} color="#5B6078" /> 服务器</div>
            <span className="small muted">{serverDisplayName(s.server)}</span>
          </div>
        )}
        <div className="m-list-item" style={{ borderBottom: "none", paddingBottom: 0, marginTop: isSimple ? 10 : 0 }}>
          <div className="m-row small"><Building2 size={15} color="#5B6078" /> {isSimple ? "当前家庭 / 机构" : "当前机构"}</div>
          {canSwitchOrg && onOpenOrgPicker ? (
            <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={onOpenOrgPicker}>
              {s.orgName} · 切换
            </button>
          ) : (
            <span className="small" style={{ fontWeight: 600, color: "var(--rc-text)" }}>{s.orgName}</span>
          )}
        </div>
      </div>

      {/* 随时切换使用身份模式 */}
      <div className="m-card">
        <div className="m-card-head">
          <h3>使用身份模式</h3>
        </div>
        <div className="m-grid-2">
          <button
            type="button"
            className={`m-role-switch-btn${isSimple ? " active" : ""}`}
            onClick={() => {
              if (!isSimple) {
                onChangeRoleMode("simple");
                toast("已切换为用户看护模式", "ok");
              }
            }}
          >
            <div className="m-row" style={{ gap: 6 }}>
              <HeartHandshake size={16} color={isSimple ? "var(--rc-primary)" : "var(--rc-text-secondary)"} />
              <b>普通用户 / 护理</b>
            </div>
            <small>看护数据与告警开关</small>
          </button>
          <button
            type="button"
            className={`m-role-switch-btn${!isSimple ? " active" : ""}`}
            onClick={() => {
              if (isSimple) {
                onChangeRoleMode("pro");
                toast("已切换为专业运维模式", "ok");
              }
            }}
          >
            <div className="m-row" style={{ gap: 6 }}>
              <Wrench size={15} color={!isSimple ? "var(--rc-primary)" : "var(--rc-text-secondary)"} />
              <b>安装 / 运维人员</b>
            </div>
            <small>完整参数，现场安装</small>
          </button>
        </div>
      </div>

      {/* 用户端专属：首页展示方式（卡片式滑动 / 列表总览） */}
      {isSimple && onChangeUserHomeView && (
        <div className="m-card">
          <div className="m-card-head">
            <h3>首页展示方式</h3>
            <span className="small muted">{userHomeView === "card" ? "卡片式滑动" : "列表总览"}</span>
          </div>
          <div className="m-seg">
            {(
              [
                ["card", "卡片式", GalleryHorizontalEnd],
                ["list", "列表式", LayoutList],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                className={`m-seg-btn${userHomeView === key ? " active" : ""}`}
                style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 5 }}
                onClick={() => {
                  onChangeUserHomeView(key);
                  toast(key === "card" ? "默认首页已设为卡片式" : "默认首页已设为列表式", "ok");
                }}
              >
                <Icon size={14} /> {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 外观模式（浅色岩石蓝灰 / 深色夜间 / 跟随系统） */}
      <div className="m-card">
        <div className="m-card-head">
          <h3>外观模式</h3>
          <span className="small muted">
            {themeMode === "system" ? "随系统" : themeMode === "dark" ? "夜间深色" : "岩石蓝灰"}
          </span>
        </div>
        <div className="m-seg">
          {([
            ["system", "跟随系统", Smartphone],
            ["light", "浅色", Sun],
            ["dark", "深色", Moon],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              className={`m-seg-btn${themeMode === key ? " active" : ""}`}
              style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 5 }}
              onClick={() => onChangeThemeMode(key)}
            >
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
      </div>

      {/* 仅运维模式展示：现场装机偏好 */}
      {!isSimple && (
        <div className="m-card">
          <div className="m-card-head">
            <h3>现场装机偏好</h3>
            <button
              type="button"
              className="m-btn m-btn-ghost m-btn-sm"
              style={{ color: "var(--rc-primary)" }}
              onClick={() => {
                setPrefs(clearInstallerMemory());
                toast("已清除记住的楼栋、楼层和主机", "ok");
              }}
            >
              <RotateCcw size={13} /> 清除默认记忆
            </button>
          </div>

          <div className="m-list-item">
            <div>
              <b style={{ fontSize: 13 }}>角度达标震动提醒</b>
              <div className="small muted">支架进入 ±2° 绿圈时手机自动震动</div>
            </div>
            <button type="button" className={`m-switch${prefs.hapticOnAngleOk ? " on" : ""}`} onClick={() => togglePref("hapticOnAngleOk")} aria-label="震动提醒" />
          </div>
          <div className="m-list-item">
            <div>
              <b style={{ fontSize: 13 }}>角度达标提示音</b>
              <div className="small muted">不盯屏幕也能听到合格提示</div>
            </div>
            <button type="button" className={`m-switch${prefs.soundOnAngleOk ? " on" : ""}`} onClick={() => togglePref("soundOnAngleOk")} aria-label="提示音" />
          </div>
          <div className="m-list-item" style={{ borderBottom: "none", paddingBottom: 2 }}>
            <div>
              <b style={{ fontSize: 13 }}>连拍自动拉起扫码</b>
              <div className="small muted">点「继续配下一台」直接打开摄像头</div>
            </div>
            <button type="button" className={`m-switch${prefs.autoScanNext ? " on" : ""}`} onClick={() => togglePref("autoScanNext")} aria-label="连拍自动扫码" />
          </div>
        </div>
      )}

      {/* 仅运维模式展示：内置蓝牙 BLE 配网与已存 Wi-Fi */}
      {!isSimple && (
        <div className="m-card">
          <div className="m-card-head">
            <h3><Bluetooth size={16} color="var(--rc-primary)" /> 内置蓝牙 BLE 配网</h3>
            <span className={`m-chip ${bleSupported ? "ok" : ""}`}>
              {bleSupported ? "原生已就绪" : "App 内可用"}
            </span>
          </div>
          <div className="small muted" style={{ marginBottom: prefs.wifiProfiles.length || btEntries.length ? 10 : 0 }}>
            支持 App 内一键下发 2.4GHz Wi-Fi、企业认证、静态 IP 与 MQTT 服务器配置。
          </div>

          {prefs.wifiProfiles.length > 0 && (
            <div style={{ marginBottom: btEntries.length ? 10 : 0 }}>
              <div className="small muted" style={{ marginBottom: 6, display: "flex", alignItems: "center", gap: 5 }}>
                <Wifi size={13} /> 已记住的现场 Wi-Fi（{prefs.wifiProfiles.length}）
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {prefs.wifiProfiles.map((w) => (
                  <div
                    key={w.ssid}
                    className="m-row"
                    style={{ justifyContent: "space-between", fontSize: 12, padding: "6px 8px", background: "var(--rc-subtle-bg)", borderRadius: 8 }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <b style={{ display: "block" }}>{w.ssid}</b>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {w.password ? w.security : "开放式（无密码）"} · {w.dhcpEnabled ? "DHCP" : `静态 ${w.localIp || ""}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="m-icon-btn"
                      aria-label={`删除 ${w.ssid}`}
                      onClick={() => {
                        setPrefs(removeWifiProfile(w.ssid));
                        toast(`已移除 Wi-Fi「${w.ssid}」`, "ok");
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {btEntries.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="small muted">已缓存蓝牙信息的雷达（最近 {btEntries.length} 台）</div>
              {btEntries.map(([sn, info]) => (
                <div key={sn} className="m-row" style={{ justifyContent: "space-between", fontSize: 12, padding: "6px 8px", background: "var(--rc-subtle-bg)", borderRadius: 8 }}>
                  <span className="mono">{sn}</span>
                  <span className="mono muted">{info.btMac || info.btName}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 仅运维模式展示：业务平台现场实施档案离线队列 */}
      {!isSimple && (
        <div className="m-card">
          <div className="m-card-head">
            <h3><CloudUpload size={15} color="var(--rc-primary)" /> 现场实施档案队列</h3>
            <span className={`m-chip ${deliveryQueuedCount > 0 ? "warn" : "ok"}`}>
              {deliveryQueuedCount > 0 ? `${deliveryQueuedCount} 份待传` : "已同步"}
            </span>
          </div>
          <div className="small muted" style={{ marginBottom: 8 }}>
            现场勘察记录、点位验收与项目总验收直接归档至当前业务平台机构，支持弱网离线缓存与断点续传。
          </div>
          <div className="m-row" style={{ justifyContent: "space-between", gap: 8 }}>
            <span className="small">
              待回传 <b>{deliveryQueuedCount}</b> 份 · 本地草稿 <b>{deliveryDraftCount}</b> 份
            </span>
            <div className="m-row" style={{ gap: 6 }}>
              <button
                type="button"
                className="m-btn m-btn-soft m-btn-sm"
                onClick={() => setDeliverySyncOpen(true)}
              >
                管理队列
              </button>
              {deliveryQueuedCount > 0 && (
                <button
                  type="button"
                  className="m-btn m-btn-primary m-btn-sm"
                  disabled={flushingDelivery}
                  onClick={() => void handleFlushDeliveryQueue()}
                >
                  {flushingDelivery ? "回传中…" : "一键同步"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="m-card">
        <button
          type="button"
          className="m-acc-row"
          style={{ borderBottom: "none", padding: "2px 0" }}
          onClick={() => setPrivacyOpen(true)}
        >
          <span className="m-acc-main">
            <span className="m-acc-icon">
              <ShieldCheck size={16} />
            </span>
            <span className="m-acc-text">
              <b>隐私政策与合规说明</b>
              <small>非医疗声明、权限用途、数据安全与账号管理</small>
            </span>
          </span>
          <span className="small muted">查看</span>
        </button>
      </div>

      <button
        type="button"
        className="m-btn m-btn-danger m-btn-block"
        onClick={async () => {
          await signOut();
          session.set(null);
          onSessionChange(null);
        }}
      >
        <LogOut size={16} /> 退出登录
      </button>

      <div className="small muted" style={{ textAlign: "center", marginTop: 14 }}>
        {APP_NAME} v{appVer.version}
        {appVer.build ? ` (${appVer.build})` : ""}
        {!isSimple ? " · com.igoodlife.radar.setup" : ""}
      </div>

      <DeliverySyncSheet open={deliverySyncOpen} onClose={() => setDeliverySyncOpen(false)} />
      <PrivacyComplianceSheet open={privacyOpen} onClose={() => setPrivacyOpen(false)} />
    </div>
  );
}

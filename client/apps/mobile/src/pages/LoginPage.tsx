import { useRef, useState, type RefObject } from "react";
import { Server, Trash2 } from "lucide-react";
import {
  addRecentServer,
  buildServerUrl,
  isPresetServer,
  loadPrefs,
  PRESET_SERVERS,
  removeRecentServer,
  savePrefs,
  serverDisplayName,
  session,
  signIn,
  type ServerProtocol,
  type Session,
} from "@radar/core/runtime";
import { BottomSheet } from "../components/BottomSheet";
import { APP_NAME, BrandLogo } from "../components/BrandLogo";
import {
  PredictiveBackSurface,
  type PredictiveBackSurfaceHandle,
} from "../components/PredictiveBackSurface";
import { BACK_PRIORITY } from "../native/predictiveBack";
import type { AppRoleMode } from "../storage/installerPrefs";

export function LoginPage({
  roleMode,
  underlayRef,
  scrimRef,
  onSwitchRole,
  onLoggedIn,
  expiredHint,
}: {
  roleMode: AppRoleMode;
  underlayRef?: RefObject<HTMLElement | null>;
  scrimRef?: RefObject<HTMLDivElement | null>;
  onSwitchRole: () => void;
  onLoggedIn: (s: Session) => void;
  expiredHint?: boolean;
}) {
  const surfaceRef = useRef<PredictiveBackSurfaceHandle>(null);
  const isSimple = roleMode === "simple";
  const saved = loadPrefs();
  const initialSrv = isSimple
    ? isPresetServer(saved.server || "") ? saved.server! : PRESET_SERVERS[0].value
    : saved.server || PRESET_SERVERS[0].value;
  const [server, setServer] = useState(initialSrv);
  const [recent, setRecent] = useState<string[]>(saved.recentServers ?? []);
  const [username, setUsername] = useState(saved.username || "");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(expiredHint ? "登录已过期，请重新登录" : "");

  const [serverSheet, setServerSheet] = useState(false);
  const [customProto, setCustomProto] = useState<ServerProtocol>("http");
  const [customHost, setCustomHost] = useState("");
  const [customPort, setCustomPort] = useState("");
  const [customErr, setCustomErr] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError("请输入账号和密码");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const targetServer = isSimple ? PRESET_SERVERS[0].value : server;
      savePrefs({ server: targetServer, username: username.trim() });
      const s = await signIn(targetServer, username.trim(), password);
      session.set(s);
      onLoggedIn(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败，请检查账号密码或网络");
    } finally {
      setLoading(false);
    }
  }

  function applyCustomServer() {
    const res = buildServerUrl({ protocol: customProto, host: customHost, port: customPort });
    if ("error" in res) {
      setCustomErr(res.error);
      return;
    }
    setServer(res.url);
    savePrefs({ server: res.url });
    if (!isPresetServer(res.url)) setRecent(addRecentServer(res.url));
    setCustomErr("");
    setServerSheet(false);
  }

  return (
    <PredictiveBackSurface
      enabled={true}
      priority={BACK_PRIORITY.TAB_OR_PAGE}
      hasUnderlay={!!underlayRef}
      underlayRef={underlayRef}
      scrimRef={scrimRef}
      surfaceRef={surfaceRef}
      onBack={onSwitchRole}
      className={underlayRef ? "m-login-page m-pb-overlay" : "m-login-page"}
      dataRole={roleMode}
    >
      <div className="m-login-brand">
        <div className="m-login-brand-row">
          <div className="m-login-logo">
            <BrandLogo size={44} />
          </div>
          <h1>{APP_NAME}</h1>
        </div>
        <p>{isSimple ? "智慧康养守护 · 实时看护、睡眠数据与告警管理" : "现场装机工具 · 扫码配网、建房与调试"}</p>
      </div>

      <form className="m-login-card" onSubmit={handleSubmit}>
        {!isSimple && (
          <div className="m-field">
            <div className="m-label">
              <span>平台服务器</span>
              <button
                type="button"
                className="m-btn m-btn-ghost m-btn-sm"
                style={{ height: 24, padding: "0 6px", color: "var(--rc-primary)" }}
                onClick={() => setServerSheet(true)}
              >
                切换 / 自定义内网
              </button>
            </div>
            <button
              type="button"
              className="m-input"
              style={{ display: "flex", alignItems: "center", gap: 8, textAlign: "left", cursor: "pointer" }}
              onClick={() => setServerSheet(true)}
            >
              <Server size={16} color="var(--rc-primary)" />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {serverDisplayName(server)}
              </span>
            </button>
          </div>
        )}

        <div className="m-field">
          <div className="m-label">账号</div>
          <input
            className="m-input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={isSimple ? "请输入您的登录账号" : "平台登录账号"}
            autoComplete="username"
          />
        </div>

        <div className="m-field">
          <div className="m-label">密码</div>
          <input
            className="m-input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="请输入密码"
            autoComplete="current-password"
          />
        </div>

        {error && <div className="m-err-banner">{error}</div>}

        <button type="submit" className="m-btn m-btn-primary m-btn-lg m-btn-block" disabled={loading}>
          {loading ? "正在登录…" : "登录"}
        </button>

        <div style={{ textAlign: "center", marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--rc-divider)" }}>
          <button
            type="button"
            className="m-btn m-btn-ghost m-btn-sm"
            style={{ color: "var(--rc-primary)", fontWeight: 500 }}
            onClick={() => (surfaceRef.current ? surfaceRef.current.triggerBack() : onSwitchRole())}
          >
            当前：{isSimple ? "家属 / 护理模式" : "安装 / 运维模式"} · 切换身份
          </button>
        </div>
      </form>

      {!isSimple && (
        <BottomSheet open={serverSheet} title="选择平台服务器" onClose={() => setServerSheet(false)}>
          <div className="m-label">预设环境</div>
          <div style={{ marginBottom: 14 }}>
            {PRESET_SERVERS.map((p) => (
              <button
                key={p.value}
                type="button"
                className={`m-btn m-btn-block ${server === p.value ? "m-btn-soft" : ""}`}
                style={{ justifyContent: "flex-start", marginBottom: 8 }}
                onClick={() => {
                  setServer(p.value);
                  savePrefs({ server: p.value });
                  setServerSheet(false);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          {recent.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div className="m-label">最近使用的自定义服务器</div>
              {recent.map((u) => (
                <div key={u} className="m-row" style={{ marginBottom: 6 }}>
                  <button
                    type="button"
                    className={`m-btn ${server === u ? "m-btn-soft" : ""}`}
                    style={{ flex: 1, justifyContent: "flex-start", fontSize: 13 }}
                    onClick={() => {
                      setServer(u);
                      savePrefs({ server: u });
                      setServerSheet(false);
                    }}
                  >
                    {u}
                  </button>
                  <button
                    type="button"
                    className="m-icon-btn"
                    aria-label="删除"
                    onClick={() => setRecent(removeRecentServer(u))}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="m-label">自定义内网服务器</div>
          <div className="m-seg" style={{ marginBottom: 8 }}>
            <button type="button" className={`m-seg-btn${customProto === "http" ? " active" : ""}`} onClick={() => setCustomProto("http")}>
              http://
            </button>
            <button type="button" className={`m-seg-btn${customProto === "https" ? " active" : ""}`} onClick={() => setCustomProto("https")}>
              https://
            </button>
          </div>
          <div className="m-row" style={{ marginBottom: 10 }}>
            <input
              className="m-input"
              style={{ flex: 2 }}
              value={customHost}
              onChange={(e) => setCustomHost(e.target.value)}
              placeholder="IP 或域名，如 192.168.1.10"
            />
            <input
              className="m-input"
              style={{ flex: 1 }}
              value={customPort}
              onChange={(e) => setCustomPort(e.target.value)}
              placeholder="端口"
              inputMode="numeric"
            />
          </div>
          {customErr && <div className="m-err-banner">{customErr}</div>}
          <button type="button" className="m-btn m-btn-primary m-btn-block" onClick={applyCustomServer}>
            使用此服务器
          </button>
        </BottomSheet>
      )}
    </PredictiveBackSurface>
  );
}

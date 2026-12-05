import { useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { Button, Checkbox, Form, Input, Popover, Select } from "antd";
import { CheckCircleOutlined, CloseCircleOutlined, CloseOutlined, CloudServerOutlined, DownOutlined } from "@ant-design/icons";
import { isTauri, pingServer, warmUp, type PingResult } from "../http";
import { addRecentServer, loadPrefs, removeRecentServer, savePrefs, session } from "../session";
import { CAN_PICK_SERVER, initialServer, signIn } from "../auth";
import {
  buildServerUrl,
  isPresetServer,
  normalizeServerUrl,
  parseServerUrl,
  PRESET_SERVERS,
  serverDisplayName,
  serverHost,
  type ServerProtocol,
} from "../server";
import { brand } from "../theme";
import { BreathTrace, type BreathTraceHandle } from "./BreathTrace";
import { revealFromLine } from "./SessionGate";
import { WindowControls } from "./WindowControls";
import "./LoginPage.css";

export interface LoginPageProps {
  /** 客户端名称，例如"Radar Config" / "Health Guardian" */
  appName: string;
  /** 名称下方的一句话介绍 */
  tagline: string;
  logo: ReactNode;
  /** 表单上方的提示，例如"登录已失效" */
  notice?: string;
}

interface FormValues {
  username: string;
  password: string;
  remember: boolean;
}

const PROTOCOL_OPTIONS: { label: string; value: ServerProtocol }[] = [
  { label: "http://", value: "http" },
  { label: "https://", value: "https" },
];

/** 服务器切换与内网自定义地址/端口配置（收进登录页右上角） */
function ServerSwitch({
  value,
  recent,
  onChange,
  onRemoveRecent,
}: {
  value: string;
  recent: string[];
  onChange: (v: string) => void;
  onRemoveRecent: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const initialCustom = !isPresetServer(value) ? parseServerUrl(value, "http") : null;
  const [protocol, setProtocol] = useState<ServerProtocol>(initialCustom?.protocol ?? "http");
  const [host, setHost] = useState(initialCustom?.host ?? "");
  const [port, setPort] = useState(initialCustom?.port ?? "");
  const [formError, setFormError] = useState<string>();
  const [testing, setTesting] = useState(false);
  const [pingResult, setPingResult] = useState<PingResult>();
  const testSeq = useRef(0);

  const customActive = !isPresetServer(value);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setFormError(undefined);
      setPingResult(undefined);
      testSeq.current++;
      setTesting(false);
      if (!isPresetServer(value)) {
        const parsed = parseServerUrl(value, "http");
        if (parsed) {
          setProtocol(parsed.protocol);
          setHost(parsed.host);
          setPort(parsed.port);
        }
      }
    }
  };

  const pick = (v: string) => {
    setFormError(undefined);
    setPingResult(undefined);
    onChange(v);
    setOpen(false);
  };

  const clearFeedback = () => {
    setFormError(undefined);
    setPingResult(undefined);
  };

  /** 在地址框粘贴完整 URL（如 http://192.168.1.100:8080/login 或 192.168.1.100:8080）时自动拆出协议、地址和端口 */
  const handleHostPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const raw = e.clipboardData.getData("text").trim();
    if (!raw || (!/https?:\/\//i.test(raw) && !/[:：]\d+/.test(raw) && !raw.includes("/"))) return;
    const parsed = parseServerUrl(raw, protocol);
    if (!parsed) return;
    e.preventDefault();
    setProtocol(parsed.protocol);
    setHost(parsed.host);
    setPort(parsed.port);
    clearFeedback();
  };

  const resolveCustom = (): string | undefined => {
    const res = buildServerUrl({ protocol, host, port });
    if ("error" in res) {
      setFormError(res.error);
      setPingResult(undefined);
      return undefined;
    }
    setFormError(undefined);
    return res.url;
  };

  const handleApply = () => {
    const url = resolveCustom();
    if (!url) return;
    const parsed = parseServerUrl(url, protocol);
    if (parsed) {
      setProtocol(parsed.protocol);
      setHost(parsed.host);
      setPort(parsed.port);
    }
    pick(url);
  };

  const handleTest = async () => {
    const url = resolveCustom();
    if (!url) return;
    const seq = ++testSeq.current;
    setTesting(true);
    setPingResult(undefined);
    const res = await pingServer(url);
    if (seq !== testSeq.current) return;
    setTesting(false);
    setPingResult(res);
  };

  const content = (
    <div className="lp-pop" role="radiogroup" aria-label="服务器">
      {PRESET_SERVERS.map((s) => (
        <button
          key={s.value}
          type="button"
          role="radio"
          aria-checked={s.value === value}
          className="lp-pop-opt"
          onClick={() => pick(s.value)}
        >
          {s.label.split(" ")[0]}
          <span>{serverHost(s.value)}</span>
        </button>
      ))}

      {recent.length > 0 && (
        <div className="lp-pop-section">
          <div className="lp-pop-sec-title">最近使用的自定义服务器</div>
          {recent.map((u) => (
            <div key={u} className="lp-pop-recent-row">
              <button
                type="button"
                role="radio"
                aria-checked={u === value}
                className="lp-pop-opt lp-pop-opt-mono"
                onClick={() => pick(u)}
                title={u}
              >
                <span className="lp-pop-url">{u}</span>
              </button>
              <button
                type="button"
                className="lp-pop-del"
                aria-label={`移除 ${u}`}
                title="从历史记录移除"
                onClick={() => onRemoveRecent(u)}
              >
                <CloseOutlined />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="lp-pop-custom">
        <div className="lp-pop-sec-title">自定义服务器（内网地址与端口）</div>
        <div className="lp-pop-inputs">
          <Select<ServerProtocol>
            aria-label="协议"
            className="lp-pop-proto"
            value={protocol}
            options={PROTOCOL_OPTIONS}
            getPopupContainer={(n) => n.parentElement || document.body}
            onChange={(v) => {
              setProtocol(v);
              clearFeedback();
            }}
          />
          <Input
            id="lp-server-host"
            aria-label="服务器地址"
            className="lp-pop-host"
            placeholder="IP 或域名，如 192.168.1.100"
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
              clearFeedback();
            }}
            onPaste={handleHostPaste}
            onPressEnter={handleApply}
          />
          <span className="lp-pop-colon" aria-hidden="true">
            :
          </span>
          <Input
            id="lp-server-port"
            aria-label="端口"
            className="lp-pop-port"
            placeholder="端口"
            inputMode="numeric"
            maxLength={5}
            value={port}
            onChange={(e) => {
              setPort(e.target.value.replace(/[^\d]/g, ""));
              clearFeedback();
            }}
            onPressEnter={handleApply}
          />
        </div>
        <div className="lp-pop-hint">端口留空使用默认端口（80 / 443），支持粘贴完整地址</div>

        {formError && (
          <div className="lp-pop-msg lp-pop-msg-err" role="alert">
            <CloseCircleOutlined />
            <span>{formError}</span>
          </div>
        )}
        {!formError && pingResult && (
          <div className={`lp-pop-msg ${pingResult.ok ? "lp-pop-msg-ok" : "lp-pop-msg-err"}`} role="status">
            {pingResult.ok ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
            <span>{pingResult.message}</span>
          </div>
        )}

        <div className="lp-pop-actions">
          <Button size="small" loading={testing} onClick={handleTest}>
            测试连接
          </Button>
          <Button size="small" type="primary" onClick={handleApply}>
            使用此地址
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <Popover content={content} trigger="click" placement="bottomRight" open={open} onOpenChange={handleOpenChange} arrow={false}>
      <button
        type="button"
        className={customActive ? "lp-server lp-server-custom" : "lp-server"}
        aria-haspopup="dialog"
        title={`当前服务器：${value}（点击切换或自定义内网地址与端口）`}
      >
        <CloudServerOutlined className="lp-server-ico" />
        <span className="lp-server-lbl">服务器</span>
        <b>{serverDisplayName(value)}</b>
        <DownOutlined style={{ fontSize: 10 }} />
      </button>
    </Popover>
  );
}

/** 两个客户端共用的登录页：一条呼吸波形横贯窗口，名称在线上，表单在线下 */
export function LoginPage({ appName, tagline, logo, notice }: LoginPageProps) {
  const prefs = loadPrefs();
  const [server, setServer] = useState(initialServer);
  const [recentServers, setRecentServers] = useState<string[]>(() =>
    (prefs.recentServers ?? [])
      .map((u) => normalizeServerUrl(u))
      .filter((u): u is string => !!u && !isPresetServer(u)),
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const trace = useRef<BreathTraceHandle>(null);

  const handleServerChange = (next: string) => {
    setServer(next);
    setError(undefined);
    warmUp(next);
  };

  const handleRemoveRecent = (target: string) => {
    setRecentServers(removeRecentServer(target).filter((u) => !isPresetServer(u)));
  };

  async function onFinish(v: FormValues) {
    setLoading(true);
    setError(undefined);
    let s;
    try {
      s = await signIn(server, v.username.trim(), v.password);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
      trace.current?.shake();
      return;
    }
    savePrefs({ server, username: v.remember ? v.username.trim() : "" });
    if (!isPresetServer(server)) {
      setRecentServers(addRecentServer(server).filter((u) => !isPresetServer(u)));
    }
    // 线先深吸一口气、拉直，再从这条线拉开进入主界面
    setLeaving(true);
    const y = (await trace.current?.settle()) ?? 0;
    revealFromLine(y);
    session.set(s);
  }

  return (
    <div className={leaving ? "lp lp-leaving" : "lp"}>
      {/* 关掉系统标题栏时，顶部这条用来拖动窗口 */}
      <div className="lp-bar" data-tauri-drag-region>
        <WindowControls />
      </div>
      <div className="lp-top" data-tauri-drag-region>
        {logo}
        {CAN_PICK_SERVER && (
          <ServerSwitch
            value={server}
            recent={recentServers}
            onChange={handleServerChange}
            onRemoveRecent={handleRemoveRecent}
          />
        )}
      </div>

      <div className="lp-head">
        <h1 className="lp-name">
          {appName.includes(" ") ? (
            <>
              {appName.slice(0, appName.lastIndexOf(" ") + 1)}
              <em>{appName.slice(appName.lastIndexOf(" ") + 1)}</em>
            </>
          ) : (
            appName
          )}
        </h1>
        <p className="lp-tagline">{tagline}</p>
      </div>

      <div className="lp-trace">
        <BreathTrace ref={trace} color={brand.primary} />
      </div>

      <Form<FormValues>
        className="lp-form"
        requiredMark={false}
        initialValues={{ username: prefs.username, remember: true }}
        onFinish={onFinish}
        onFinishFailed={() => trace.current?.shake(0.45)}
      >
        {notice && <p className="lp-notice" role="status">{notice}</p>}
        <div className="lp-row">
          <div className="lp-field" style={{ position: "relative" }}>
            <label htmlFor="lp-username">用户名</label>
            <Form.Item name="username" rules={[{ required: true, message: "请输入用户名" }]}>
              <Input id="lp-username" autoComplete="username" autoFocus={!prefs.username} />
            </Form.Item>
          </div>
          <div className="lp-field" style={{ position: "relative" }}>
            <label htmlFor="lp-password">密码</label>
            <Form.Item name="password" rules={[{ required: true, message: "请输入密码" }]}>
              <Input.Password id="lp-password" autoComplete="current-password" autoFocus={!!prefs.username} />
            </Form.Item>
          </div>
          <Button className="lp-submit" type="primary" htmlType="submit" loading={loading}>
            登录
          </Button>
        </div>
        <div className="lp-under">
          <Form.Item name="remember" valuePropName="checked">
            <Checkbox>记住用户名，密码不保存</Checkbox>
          </Form.Item>
          {error && (
            <p className="lp-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </Form>

      <div className="lp-foot">
        <p>登录用平台账号，与网页端相同。登录状态只保存在本机内存里，关闭客户端即退出。</p>
        {!isTauri && <p>浏览器调试模式：请求经 vite 代理转发到所选服务器。</p>}
      </div>
    </div>
  );
}

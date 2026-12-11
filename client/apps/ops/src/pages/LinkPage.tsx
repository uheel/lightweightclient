import { useEffect, useRef, useState } from "react";
import { App, Button, Empty, Space } from "antd";
import { ReloadOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import { isTauri, session } from "@radar/core";
import { linkUrl, useNames, type LinkKey } from "../workspace/names";
import { useChildWebview, useOverlayOpen } from "../workspace/childWebview";
import { isPlatformOrigin, isTrustedLinkOrigin, onLinkAction, originOf, trustLinkOrigin } from "../workspace/linkBus";

/** 在单独的窗口里打开（再次校验协议为 http/https） */
async function openWindow(k: LinkKey, url: string, title: string) {
  if (!originOf(url)) throw new Error("仅支持打开 http:// 或 https:// 网址");
  if (!isTauri) return void window.open(url, "_blank", "noopener,noreferrer");
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const label = `link-${k}`;
  const old = await WebviewWindow.getByLabel(label);
  if (old) {
    await old.setFocus();
    return;
  }
  new WebviewWindow(label, { url, title, width: 1200, height: 800, center: true });
}

/** 链接模块：在标签里显示菜单设置里填的第三方网址（桌面端用子 webview，浏览器里用受限 iframe）；非平台域名首次打开需确认或加入白名单 */
export default function LinkPage({ k, active }: { k: LinkKey; active: boolean }) {
  const { message, modal } = App.useApp();
  const names = useNames();
  const link = names.link(k);
  const url = linkUrl(link?.url);
  const origin = url ? originOf(url) : undefined;
  const server = session.get()?.server;
  const [allowOnce, setAllowOnce] = useState(false);
  const [trustTick, setTrustTick] = useState(0);
  // 网址变化时重新校验一次性放行状态
  useEffect(() => {
    setAllowOnce(false);
  }, [url]);

  const trusted = !!url && (isPlatformOrigin(url, server) || isTrustedLinkOrigin(url) || allowOnce || trustTick < 0);
  const activeUrl = trusted ? url : undefined;

  // 改了 key 就重新加载
  const [reload, setReload] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const overlay = useOverlayOpen(isTauri && active && !!activeUrl);
  const { error } = useChildWebview(box, `link-${k}`, activeUrl, reload, active && !overlay);
  const title = names.module(k);

  useEffect(() => {
    if (!url) return;
    const offReload = onLinkAction("reload", (id) => {
      if (id === k) setReload((n) => n + 1);
    });
    const offWindow = onLinkAction("window", (id) => {
      if (id !== k) return;
      const run = () =>
        openWindow(k, url, title).catch((err) => message.error(`打开窗口失败：${err instanceof Error ? err.message : String(err)}`));
      if (trusted) {
        void run();
      } else {
        modal.confirm({
          title: "确认打开外部网址？",
          content: `即将打开非平台域名 ${origin ?? url}，请确认来源可信。`,
          okText: "继续打开",
          onOk: run,
        });
      }
    });
    return () => {
      offReload();
      offWindow();
    };
  }, [k, url, origin, title, trusted, message, modal]);

  if (!link) return <Empty style={{ marginTop: 80 }} description="这个链接模块已经在菜单设置里删掉了，关掉这个标签就行" />;
  if (!url)
    return (
      <Empty
        style={{ marginTop: 80 }}
        description={link.url.trim() ? `"${link.url}" 不是有效的 http:// 或 https:// 网址，请到菜单设置里修改` : "还没填网址，到菜单设置里填"}
      />
    );

  if (!trusted) {
    return (
      <div className="link-page" style={{ display: "grid", placeItems: "center", padding: 24 }}>
        <div className="ops-card" style={{ maxWidth: 480, width: "100%" }}>
          <h2>
            <SafetyCertificateOutlined style={{ color: "var(--rc-warn)" }} />
            外部网址安全提示
          </h2>
          <p style={{ marginBottom: 8 }}>即将加载非当前平台服务器的外部网址：</p>
          <div className="mono" style={{ padding: "8px 10px", background: "var(--rc-surface-subtle)", borderRadius: "var(--rc-radius)", wordBreak: "break-all", marginBottom: 10 }}>
            {url}
          </div>
          <p className="muted small" style={{ marginBottom: 14 }}>
            该域名（<span className="mono">{origin}</span>）未在平台白名单中。外部页面运行在独立视图中，无法访问客户端本地接口，但请确认链接来源可信后再继续。
          </p>
          <Space>
            <Button
              type="primary"
              onClick={() => {
                trustLinkOrigin(url);
                setTrustTick((n) => n + 1);
              }}
            >
              信任此域名并打开
            </Button>
            <Button onClick={() => setAllowOnce(true)}>仅本次打开</Button>
          </Space>
        </div>
      </div>
    );
  }

  return (
    <div className="link-page">
      {isTauri ? (
        // 占位：子 webview 盖在这块上面；没建成时这里显示原因
        <div ref={box} className="link-frame">
          {error && (
            <Empty
              style={{ marginTop: 80 }}
              description={
                <>
                  打不开：{error}
                  <br />
                  <Button size="small" type="link" icon={<ReloadOutlined />} onClick={() => setReload((n) => n + 1)}>
                    重新加载
                  </Button>
                </>
              }
            />
          )}
        </div>
      ) : (
        <iframe
          key={`${url}#${reload}`}
          className="link-frame"
          src={url}
          title={names.module(k)}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
        />
      )}
    </div>
  );
}

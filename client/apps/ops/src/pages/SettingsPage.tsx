import { useEffect, useState } from "react";
import { App, Checkbox, Input, Radio, Spin, Switch } from "antd";
import { MenuOutlined, UploadOutlined } from "@ant-design/icons";
import { RES } from "@radar/core";
import { ModuleName } from "../workspace/ModuleName";
import { ScopeBadge, HelpTip } from "../workspace/ScopeBadge";
import { PermButton, ReadOnlyHint, usePerm } from "../workspace/Perm";
import { BRAND_NAME_MAX, BrandLogo, DEFAULT_NAME, resetBrandLogo, saveBrandLogo, saveBrandName, useBrand } from "../workspace/brand";
import { IMAGE_ACCEPT } from "../api/files";
import { ALERT_GROUPS } from "../api/device";
import { setPopupSettings, usePopupSettings } from "../alerts/popupSettings";
import { getOrgSettings, onWatchPushChanged, setNotifyWatch } from "../api/orgSettings";
import { getAlertTypeConfig, getAlertTypes, isOurAlertType, setWatchPush, watchPushOn, type AlertType, type AlertTypeConfig } from "../api/alertType";

/** 系统设置：名称和 Logo（机构设置，存在平台）；告警弹窗开关；推送告警到护工手表（机构设置，存在平台）。工作台的类别和模块在"菜单设置"里改 */
export default function SettingsPage({ onOpen }: { onOpen: (k: "menus") => void }) {
  return (
    <div className="page">
      <div className="page-head">
        <h1><ModuleName k="settings" /></h1>
        {/* 菜单设置在工作台上隐藏后从这里进；仅管理员或有菜单配置权限可调整 */}
        <PermButton perm={{ orgAdmin: true, anyOf: RES.menuConfig }} size="small" icon={<MenuOutlined />} onClick={() => onOpen("menus")} style={{ marginLeft: "auto" }}>
          <ModuleName k="menus" />
        </PermButton>
      </div>
      <BrandCard />
      <AlertPopupCard />
      <WatchPushCard />
    </div>
  );
}

/** 客户端名称和 Logo：存在平台、按机构；切换机构时外壳重新读，这里跟着变 */
function BrandCard() {
  const { message } = App.useApp();
  const brandPerm = { orgAdmin: true, anyOf: RES.systemTheme } as const;
  const { allowed: canBrand } = usePerm(brandPerm, "需机构管理员或主题设置权限");
  const b = useBrand();
  const [draft, setDraft] = useState(b.customName ?? "");
  const [busy, setBusy] = useState<"name" | "logo">();
  const nameChanged = draft.trim() !== (b.customName ?? "");

  useEffect(() => setDraft(b.customName ?? ""), [b.customName]);

  async function run(kind: "name" | "logo", f: () => Promise<void>) {
    setBusy(kind);
    try {
      await f();
    } catch (e) {
      message.error(`保存失败：${(e as Error).message}`);
    } finally {
      setBusy(undefined);
    }
  }

  function pickLogo() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_ACCEPT;
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) run("logo", () => saveBrandLogo(file));
    };
    input.click();
  }

  return (
    <div className="ops-card settings-popup">
      <h2>
        名称和 Logo
        <ScopeBadge scope="org" />
        <span className="settings-sub">自定义客户端标题栏、登录页与监控模式的品牌展示</span>
        <HelpTip
          title="名称和 Logo 说明"
          content="修改后保存在平台，对当前机构的所有账号生效；显示在登录页、标题栏、监控模式、告警弹窗和窗口标题上。登录页展示本机上次登录机构的品牌，安装包和桌面快捷方式图标保持不变。"
        />
        {!canBrand && <ReadOnlyHint reason="需机构管理员或主题设置权限" />}
      </h2>
      <div className="settings-popup-row">
        <span style={{ width: 64, flex: "none" }}>名称</span>
        <Input
          style={{ width: 240 }}
          maxLength={BRAND_NAME_MAX}
          showCount
          disabled={!canBrand}
          placeholder={DEFAULT_NAME}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPressEnter={() => canBrand && nameChanged && run("name", () => saveBrandName(draft))}
        />
        <PermButton perm={brandPerm} denyReason="需机构管理员或主题设置权限" type="primary" loading={busy === "name"} disabled={!nameChanged} onClick={() => run("name", () => saveBrandName(draft))}>
          保存
        </PermButton>
        <span className="muted">留空用默认名称</span>
      </div>
      <div className="settings-popup-row">
        <span style={{ width: 64, flex: "none" }}>Logo</span>
        <BrandLogo size={48} />
        <PermButton perm={brandPerm} denyReason="需机构管理员或主题设置权限" icon={<UploadOutlined />} loading={busy === "logo"} onClick={pickLogo}>
          更换
        </PermButton>
        {b.customLogo && (
          <PermButton perm={brandPerm} denyReason="需机构管理员或主题设置权限" disabled={busy === "logo"} onClick={() => run("logo", resetBrandLogo)}>
            恢复默认
          </PermButton>
        )}
        <span className="muted">建议用正方形、透明底的 PNG</span>
      </div>
    </div>
  );
}

/** 告警弹窗：默认关闭；打开后有新告警时应用内右下角提醒，窗口不在前台时屏幕右下角弹窗、响提示音、任务栏闪烁 */
function AlertPopupCard() {
  const p = usePopupSettings();
  return (
    <div className="ops-card settings-popup">
      <h2>
        告警弹窗
        <ScopeBadge scope="local" />
        <span className="settings-sub">新告警到达时在右下角弹窗提醒并响铃闪烁</span>
        <HelpTip
          title="告警弹窗机制"
          content="开启后，当前机构有新告警时在应用内右下角提醒；窗口最小化或切到其他程序时，在屏幕右下角弹出独立提醒窗口、响提示音并闪烁任务栏。开启前已积压的旧告警不会补弹。此开关仅保存在当前电脑。"
        />
      </h2>
      <div className="settings-popup-row">
        <Switch checked={p.enabled} onChange={(enabled) => setPopupSettings({ enabled })} />
        <span>{p.enabled ? "已开启" : "已关闭"}</span>
      </div>
      <div className="settings-popup-row">
        <span>提醒哪些告警</span>
        <Checkbox.Group
          disabled={!p.enabled}
          value={p.groups}
          options={ALERT_GROUPS}
          onChange={(groups) => setPopupSettings({ groups: groups as number[] })}
        />
        {p.enabled && !p.groups.length && <span className="muted">一类都没选，不会提醒</span>}
      </div>
    </div>
  );
}

type WatchMode = "off" | "all" | "some";

/**
 * 推送告警到护工手表，三选一：不推送 / 全部告警（机构总开关）/ 指定告警（总开关关，在下面直接勾告警类型，
 * 写到各告警类型的配置里，不用再去平台的告警事件类型一个个开）。只列备注带 goodlife 的告警类型。
 * 存在平台、按机构；切换机构时页面重新挂载、重新读
 */
function WatchPushCard() {
  const { message, modal } = App.useApp();
  const { allowed: canOrg } = usePerm({ orgAdmin: true, anyOf: RES.systemOrg });
  const { allowed: canAlertType } = usePerm({ orgAdmin: true, anyOf: RES.alertTypeUpdate });
  const [all, setAll] = useState<boolean>();
  const [types, setTypes] = useState<AlertType[]>([]);
  const [cfg, setCfg] = useState<Map<string, AlertTypeConfig>>(new Map());
  /** 选了"指定告警"但还没勾任何一种：只是界面状态 */
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<string>();

  useEffect(() => {
    // 连着改几次会连着重读，只用最后一次的结果，免得先发的读取后回来盖掉新的勾选
    let seq = 0;
    const load = () =>
      (async () => {
        const my = ++seq;
        const [s, list] = await Promise.all([getOrgSettings(), getAlertTypes()]);
        const ours = list.filter(isOurAlertType);
        const cfgs = await Promise.all(ours.map((t) => getAlertTypeConfig(t.id).catch(() => undefined)));
        if (my !== seq) return;
        setTypes(ours);
        setCfg(new Map(cfgs.filter((c): c is AlertTypeConfig => !!c).map((c) => [c.alertTypeId, c])));
        setAll(!!s.alertSettings?.enableNotifyWatch);
      })().catch((e) => message.error(`读取推送设置失败：${e.message}`));
    load();
    // 设备的告警配置里也能勾，那边改了这里重新读
    return onWatchPushChanged(load);
  }, []);

  const picked = types.filter((t) => watchPushOn(cfg.get(t.id)));
  const mode: WatchMode | undefined = all === undefined ? undefined : all ? "all" : picked.length || picking ? "some" : "off";

  /** 关掉所有单独开的告警类型 */
  async function clearPicked() {
    for (const t of picked) {
      const c = await setWatchPush(t.id, false);
      setCfg((m) => new Map(m).set(t.id, c));
    }
  }

  async function changeMode(m: WatchMode) {
    if (m === mode) return;
    const run = async () => {
      setBusy("mode");
      try {
        if (m === "all") await setNotifyWatch(true);
        else {
          if (all) await setNotifyWatch(false);
          if (m === "off") await clearPicked();
        }
        setAll(m === "all");
        setPicking(m === "some");
        message.success(m === "off" ? "已关闭推送告警到护工手表" : m === "all" ? "所有告警都会推送到护工手表" : "在下面勾选要推送到护工手表的告警");
      } catch (e) {
        message.error(`保存失败：${(e as Error).message}`);
      } finally {
        setBusy(undefined);
      }
    };
    if (m === "off" && picked.length)
      modal.confirm({ title: "不推送告警到护工手表？", content: `已勾选的 ${picked.length} 种告警会一起取消。`, okText: "不推送", onOk: run });
    else run();
  }

  async function toggle(t: AlertType, on: boolean) {
    setBusy(t.id);
    try {
      const c = await setWatchPush(t.id, on);
      setCfg((m) => new Map(m).set(t.id, c));
      setPicking(true);
    } catch (e) {
      message.error(`保存失败：${(e as Error).message}`);
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="ops-card settings-popup">
      <h2>
        推送告警到护工手表
        <ScopeBadge scope="org" />
        <span className="settings-sub">控制当前机构哪些告警在护工手表上弹窗提醒</span>
        <HelpTip
          title="护工手表推送规则"
          content="此配置保存在平台（与网页端系统设置、告警事件类型共用同一份），按机构生效。选择「指定告警」并勾选某类告警时，该告警的微信/App/Web 弹窗渠道会复制一份当前机构配置独立保存；后续修改机构总开关不会影响已单独勾选的类型，取消勾选后自动恢复跟随机构设置。"
        />
        {!canOrg && !canAlertType && <ReadOnlyHint reason="需机构管理员或项目设置权限" />}
      </h2>
      <div className="settings-popup-row">
        <Radio.Group
          optionType="button"
          value={mode}
          disabled={!canOrg || mode === undefined || !!busy}
          onChange={(e) => changeMode(e.target.value)}
          options={[
            { value: "off", label: "不推送" },
            { value: "all", label: "全部告警" },
            { value: "some", label: "指定告警" },
          ]}
        />
        {(mode === undefined || busy === "mode") && <Spin size="small" />}
        {mode === "some" && <span className="muted">已选 {picked.length} 种{picked.length ? "" : "，勾选前不会推送"}</span>}
      </div>
      {mode === "some" && (
        <>
          {ALERT_GROUPS.map((g) => {
            const list = types.filter((t) => t.alertTypeGroup === g.value);
            if (!list.length) return null;
            return (
              <div key={g.value} className="settings-popup-row" style={{ alignItems: "flex-start" }}>
                <span className="muted" style={{ width: 64, flex: "none" }}>{g.label}</span>
                <span style={{ flex: 1, display: "flex", flexWrap: "wrap", rowGap: 6 }}>
                  {list.map((t) => (
                    <Checkbox key={t.id} checked={watchPushOn(cfg.get(t.id))} disabled={!canAlertType || !!busy || !cfg.has(t.id)} onChange={(e) => toggle(t, e.target.checked)}>
                      {t.alertTypeName}
                      {busy === t.id && <Spin size="small" style={{ marginLeft: 4 }} />}
                    </Checkbox>
                  ))}
                </span>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

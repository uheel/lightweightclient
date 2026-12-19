import { useEffect, useState } from "react";
import { Bluetooth, Building2, LogOut, RotateCcw, Server, UserCircle2 } from "lucide-react";
import { getOrgTree, serverDisplayName, session, signOut, switchOrg, type OrgNode, type Session } from "@radar/core/runtime";
import { clearInstallerMemory, loadInstallerPrefs, saveInstallerPrefs, type InstallerPrefs } from "../storage/installerPrefs";
import { BottomSheet } from "../components/BottomSheet";
import { useToast } from "../components/Toast";

function flattenOrgs(nodes: OrgNode[], depth = 0): { node: OrgNode; depth: number }[] {
  const out: { node: OrgNode; depth: number }[] = [];
  for (const n of nodes) {
    out.push({ node: n, depth });
    if (n.children?.length) out.push(...flattenOrgs(n.children, depth + 1));
  }
  return out;
}

export function ProfileTab({ s, onSessionChange }: { s: Session; onSessionChange: (next: Session | null) => void }) {
  const toast = useToast();
  const [prefs, setPrefs] = useState<InstallerPrefs>(() => loadInstallerPrefs());
  const [orgSheet, setOrgSheet] = useState(false);
  const [orgs, setOrgs] = useState<{ node: OrgNode; depth: number }[]>([]);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    if (!orgSheet) return;
    getOrgTree()
      .then((tree) => setOrgs(flattenOrgs(tree)))
      .catch(() => toast("获取机构列表失败", "err"));
  }, [orgSheet, toast]);

  function togglePref(key: "hapticOnAngleOk" | "soundOnAngleOk" | "autoScanNext") {
    const next = saveInstallerPrefs({ [key]: !prefs[key] });
    setPrefs(next);
  }

  async function pickOrg(org: OrgNode) {
    if (org.value === s.orgId) return setOrgSheet(false);
    setSwitching(true);
    try {
      await switchOrg(org);
      onSessionChange(session.get());
      setOrgSheet(false);
      toast(`已切换到「${org.title}」`, "ok");
    } catch (e) {
      toast(`切换机构失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setSwitching(false);
    }
  }

  const btEntries = Object.entries(prefs.btCache)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, 6);

  return (
    <div className="m-scroll">
      {/* 账号卡片 */}
      <div className="m-card">
        <div className="m-row" style={{ gap: 12 }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: "50%",
              background: "var(--rc-selected-bg)",
              color: "var(--rc-primary)",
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
        <div className="m-list-item" style={{ marginTop: 10 }}>
          <div className="m-row small"><Server size={15} color="#5B6078" /> 服务器</div>
          <span className="small muted">{serverDisplayName(s.server)}</span>
        </div>
        <div className="m-list-item" style={{ borderBottom: "none", paddingBottom: 0 }}>
          <div className="m-row small"><Building2 size={15} color="#5B6078" /> 当前机构</div>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => setOrgSheet(true)}>
            {s.orgName} · 切换
          </button>
        </div>
      </div>

      {/* 装机偏好 */}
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
            <div className="small muted">站梯子上不用盯屏也能听到合格提示</div>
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

      {/* 二期 BLE 配网预留 */}
      <div className="m-card">
        <div className="m-card-head">
          <h3><Bluetooth size={16} color="var(--rc-primary)" /> 蓝牙配网模块（二期预留）</h3>
          <span className="m-chip">已留接口</span>
        </div>
        <div className="small muted" style={{ marginBottom: btEntries.length ? 10 : 0 }}>
          第一期使用微信配网小程序引导；每次扫码已自动缓存设备的蓝牙名称和 MAC，二期接入硬件 BLE 协议后即可在 App 内一键配网。
        </div>
        {btEntries.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {btEntries.map(([sn, info]) => (
              <div key={sn} className="m-row" style={{ justifyContent: "space-between", fontSize: 12, padding: "6px 8px", background: "var(--rc-subtle-bg)", borderRadius: 8 }}>
                <span className="mono">{sn}</span>
                <span className="mono muted">{info.btMac || info.btName}</span>
              </div>
            ))}
          </div>
        )}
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
        雷达快配 v0.1.0 · com.igoodlife.radar.setup
      </div>

      <BottomSheet open={orgSheet} title="切换机构" onClose={() => setOrgSheet(false)}>
        {orgs.length === 0 ? (
          <div className="small muted" style={{ textAlign: "center", padding: 16 }}>加载机构中…</div>
        ) : (
          orgs.map(({ node, depth }) => (
            <button
              key={node.value}
              type="button"
              disabled={switching}
              className={`m-btn m-btn-block ${node.value === s.orgId ? "m-btn-soft" : ""}`}
              style={{ justifyContent: "flex-start", marginBottom: 6, paddingLeft: 12 + Math.min(depth, 4) * 14 }}
              onClick={() => void pickOrg(node)}
            >
              {node.title}
            </button>
          ))
        )}
      </BottomSheet>
    </div>
  );
}

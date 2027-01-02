import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, DownloadCloud, RefreshCw, Search, X } from "lucide-react";
import { realtime } from "@radar/core/runtime";
import {
  getUpgradeDeviceStatuses,
  getUpgradePackages,
  ISSUE_STATUS_META,
  issueDeviceUpgrade,
  isWithinQuietHours,
  UPGRADE_TYPE_LABEL,
  type UpgradeDeviceStatus,
  type UpgradePackage,
} from "@radar/setup/api/upgrade";
import { BottomSheet } from "./BottomSheet";
import { useToast } from "./Toast";

function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

export function formatUpgradeFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export function formatUpgradePackageMeta(pkg: UpgradePackage): string {
  const typeLabel = UPGRADE_TYPE_LABEL[pkg.upgradeType] || `类型${pkg.upgradeType}`;
  const sizeLabel = formatUpgradeFileSize(pkg.fileSize);
  const fileName = asText(pkg.fileName);
  const upgradeName = asText(pkg.upgradeName);
  const distinctFile = fileName && fileName !== upgradeName ? fileName : "";
  const createdAt = asText(pkg.createdAt);
  const dateLabel = createdAt ? createdAt.slice(0, 10) : "";
  return [typeLabel, sizeLabel, distinctFile, dateLabel].filter(Boolean).join(" · ");
}

export function filterUpgradePackages(packages: UpgradePackage[], query: string): UpgradePackage[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return packages;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (!tokens.length) return packages;

  return packages.filter((pkg) => {
    const haystack = [
      asText(pkg.version),
      asText(pkg.upgradeName),
      asText(pkg.fileName),
      UPGRADE_TYPE_LABEL[pkg.upgradeType] || `类型${pkg.upgradeType}`,
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((t) => haystack.includes(t));
  });
}

const SEARCH_THRESHOLD = 6;

export function MobileOtaPanel({
  deviceId,
  sn,
  deviceType,
  firmwareVersion,
  online,
}: {
  deviceId: string;
  sn: string;
  deviceType?: number;
  firmwareVersion?: string;
  online: boolean;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [packages, setPackages] = useState<UpgradePackage[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pkgQuery, setPkgQuery] = useState("");
  const [statusLoading, setStatusLoading] = useState(false);
  const [deviceStatus, setDeviceStatus] = useState<UpgradeDeviceStatus | null>(null);
  const [forceIssue, setForceIssue] = useState(false);
  const [forceQuiet, setForceQuiet] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const pickerInputRef = useRef<HTMLInputElement>(null);
  const pickerBodyRef = useRef<HTMLDivElement>(null);

  const quietNow = isWithinQuietHours();
  const selectedPkg = packages.find((p) => p.id === selectedId);
  const currentFw = asText(deviceStatus?.firmwareVersion ?? firmwareVersion);
  const showPkgSearch = packages.length >= SEARCH_THRESHOLD;
  const filteredPackages = useMemo(() => filterUpgradePackages(packages, pkgQuery), [packages, pkgQuery]);

  async function loadPackages() {
    if (!deviceType) return;
    setLoading(true);
    try {
      const list = await getUpgradePackages(deviceType);
      setPackages(list);
      if (list.length && !list.some((p) => p.id === selectedId)) {
        setSelectedId(list[0].id);
      }
    } catch (e) {
      toast(`拉取升级包失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoading(false);
    }
  }

  async function loadDeviceStatus(pkgId: string) {
    if (!deviceType || !pkgId) return;
    setStatusLoading(true);
    try {
      const list = await getUpgradeDeviceStatuses(deviceType, pkgId);
      const hit = list.find((d) => d.id === deviceId || d.sn?.toLowerCase() === sn.toLowerCase()) ?? null;
      setDeviceStatus(hit);
    } catch {
      setDeviceStatus(null);
    } finally {
      setStatusLoading(false);
    }
  }

  useEffect(() => {
    setPackages([]);
    setSelectedId("");
    setPickerOpen(false);
    setPkgQuery("");
    setDeviceStatus(null);
    void loadPackages();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sn, deviceType]);

  useEffect(() => {
    if (selectedId) void loadDeviceStatus(selectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    const off = realtime.on("device-upgrade-refresh", (payload) => {
      const p = payload as { upgradeId?: string } | undefined;
      if (!selectedId) return;
      if (!p?.upgradeId || p.upgradeId === selectedId) {
        void loadDeviceStatus(selectedId);
      }
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, deviceType, deviceId, sn]);

  async function handleTriggerUpgrade() {
    if (!selectedPkg) return;
    if (!online) return toast("设备当前离线，请待设备上线后再下发 OTA", "warn");
    if (quietNow && !forceQuiet) return toast("当前处于夜间静默时段（22:00–07:00），请先勾选确认放行", "warn");
    setIssuing(true);
    try {
      const res = await issueDeviceUpgrade(selectedPkg.id, [deviceId], forceIssue);
      if (res.successCount > 0) {
        toast(`OTA 指令已下发（${selectedPkg.version}）`, "ok");
      } else if (res.errorCount > 0) {
        toast(`OTA 下发失败（${res.errorCount} 台）`, "err");
      } else {
        toast("设备当前版本已满足或无需升级（如需重刷可勾选「强制重刷」）", "info");
      }
      await loadDeviceStatus(selectedPkg.id);
    } catch (e) {
      toast(`触发 OTA 失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setIssuing(false);
    }
  }

  const statusMeta = deviceStatus?.issueStatus ? ISSUE_STATUS_META[deviceStatus.issueStatus] : undefined;
  const trimmedPkgQuery = pkgQuery.trim();

  const pickerSubHeader = showPkgSearch ? (
    <>
      <div className="m-org-search-wrap">
        <Search size={15} className="m-org-search-icon" />
        <input
          ref={pickerInputRef}
          type="search"
          enterKeyHint="search"
          className="m-input m-org-search-input"
          value={pkgQuery}
          onChange={(e) => {
            setPkgQuery(e.target.value);
            if (pickerBodyRef.current) pickerBodyRef.current.scrollTop = 0;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              pickerInputRef.current?.blur();
            }
          }}
          placeholder="搜索版本号、升级包名称或文件类型"
        />
        {pkgQuery && (
          <button
            type="button"
            className="m-org-search-clear"
            aria-label="清空搜索"
            onClick={() => {
              setPkgQuery("");
              if (pickerBodyRef.current) pickerBodyRef.current.scrollTop = 0;
              pickerInputRef.current?.focus();
            }}
          >
            <X size={15} />
          </button>
        )}
      </div>
      <div className="m-org-meta-bar">
        <span>
          {trimmedPkgQuery
            ? `找到 ${filteredPackages.length} / ${packages.length} 个升级包`
            : `已按 ${deviceType} 型过滤 · 共 ${packages.length} 个升级包`}
        </span>
      </div>
    </>
  ) : undefined;

  return (
    <div className="m-card" style={{ marginBottom: 0 }}>
      <div className="m-card-head">
        <h3><DownloadCloud size={15} color="var(--rc-primary)" /> 固件 OTA 升级（平台原生）</h3>
        <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => void loadPackages()}>
          <RefreshCw size={13} className={loading ? "spin" : undefined} /> 刷新
        </button>
      </div>

      <div className="m-row small" style={{ justifyContent: "space-between", marginBottom: 10 }}>
        <span className="muted">当前固件：<b className="mono" style={{ color: "var(--rc-text)" }}>{currentFw || "未知"}</b></span>
        <span className={`m-chip ${online ? "ok" : ""}`}>{online ? "在线可升级" : "离线"}</span>
      </div>

      {!deviceType ? (
        <div className="small muted">未识别设备型号，暂无法匹配升级包。</div>
      ) : loading ? (
        <div className="small muted">正在从业务平台拉取 {deviceType} 型升级包…</div>
      ) : packages.length === 0 ? (
        <div className="small muted">业务平台暂无适用于 {deviceType} 型的可用 OTA 升级包。</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <div className="m-label">选择目标升级包（已按 {deviceType} 型强过滤）</div>
            <button
              type="button"
              className="m-select-btn"
              style={{ height: 40, fontSize: 13 }}
              onClick={() => {
                setPkgQuery("");
                setPickerOpen(true);
              }}
            >
              <span className={`m-select-btn-text${!selectedPkg ? " m-select-btn-placeholder" : ""}`}>
                {selectedPkg ? `${selectedPkg.version} · ${selectedPkg.upgradeName}` : "请选择目标升级包"}
              </span>
              <ChevronDown size={16} color="var(--md-outline, #8A8FA8)" style={{ flexShrink: 0 }} />
            </button>
          </div>

          {selectedPkg && (
            <div className="m-info-banner" style={{ fontSize: 12 }}>
              <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                <b>{selectedPkg.upgradeName}</b>
                <span className="mono">{formatUpgradeFileSize(selectedPkg.fileSize)}</span>
              </div>
              <div className="m-row" style={{ justifyContent: "space-between" }}>
                <span className="muted">本机下发状态：</span>
                {statusLoading ? (
                  <span className="muted">查询中…</span>
                ) : statusMeta ? (
                  <span className={`m-chip ${statusMeta.tone === "info" ? "primary" : statusMeta.tone}`}>
                    {statusMeta.tone === "ok" && <CheckCircle2 size={11} />}
                    {statusMeta.text}
                  </span>
                ) : (
                  <span className="muted">尚未下发</span>
                )}
              </div>
              {deviceStatus?.issueAt && (
                <div className="small muted" style={{ marginTop: 4 }}>最近下发：{deviceStatus.issueAt}</div>
              )}
              {deviceStatus?.errorMessage && (
                <div className="small" style={{ marginTop: 4, color: "var(--md-error, #dc2626)" }}>
                  错误：{deviceStatus.errorMessage}
                </div>
              )}
            </div>
          )}

          {quietNow && (
            <label
              className="m-row small"
              style={{
                gap: 8,
                padding: "8px 10px",
                borderRadius: 10,
                background: "var(--rc-warn-bg, #fffbeb)",
                color: "var(--rc-warn-fg, #b45309)",
                alignItems: "flex-start",
              }}
            >
              <input type="checkbox" checked={forceQuiet} onChange={(e) => setForceQuiet(e.target.checked)} style={{ marginTop: 2 }} />
              <span>
                <AlertTriangle size={12} style={{ display: "inline", marginRight: 4 }} />
                当前处于夜间静默窗口（22:00–07:00），确认现在升级并重启雷达
              </span>
            </label>
          )}

          <label className="m-row small" style={{ gap: 8 }}>
            <input type="checkbox" checked={forceIssue} onChange={(e) => setForceIssue(e.target.checked)} />
            <span>强制重刷（忽略版本号相同检查）</span>
          </label>

          <button
            type="button"
            className="m-btn m-btn-primary m-btn-block"
            disabled={issuing || !selectedPkg || !online || (quietNow && !forceQuiet)}
            onClick={() => void handleTriggerUpgrade()}
          >
            <DownloadCloud size={15} /> {issuing ? "正在下发 OTA…" : `触发单机升级 (${selectedPkg?.version ?? ""})`}
          </button>
        </div>
      )}

      <BottomSheet
        open={pickerOpen}
        title={`选择目标升级包（${packages.length}）`}
        onClose={() => setPickerOpen(false)}
        zIndex={120}
        tall={showPkgSearch}
        bodyRef={pickerBodyRef}
        subHeader={pickerSubHeader}
      >
        {filteredPackages.length === 0 ? (
          <div className="m-org-empty">
            <DownloadCloud size={22} />
            <span>{trimmedPkgQuery ? `未找到与「${trimmedPkgQuery}」匹配的升级包` : "暂无可用升级包"}</span>
            {trimmedPkgQuery && (
              <button
                type="button"
                className="m-btn m-btn-soft m-btn-sm"
                onClick={() => {
                  setPkgQuery("");
                  pickerInputRef.current?.focus();
                }}
              >
                清空搜索
              </button>
            )}
          </div>
        ) : (
          <div className="m-org-list">
            {filteredPackages.map((pkg) => {
              const active = pkg.id === selectedId;
              const pkgVer = asText(pkg.version);
              const pkgName = asText(pkg.upgradeName) || asText(pkg.fileName) || "未命名升级包";
              const isCurrent = !!currentFw && !!pkgVer && pkgVer === currentFw;
              return (
                <button
                  key={pkg.id}
                  type="button"
                  className={`m-picker-row m-ota-pkg-row${active ? " active" : ""}`}
                  onClick={() => {
                    setSelectedId(pkg.id);
                    setPickerOpen(false);
                  }}
                >
                  <div className="m-picker-row-main">
                    <div className="m-ota-pkg-head">
                      <span className="m-ota-pkg-name">{pkgName}</span>
                      <span className="m-ota-pkg-badges">
                        {pkgVer && <span className="m-chip primary mono m-ota-ver-chip">{pkgVer}</span>}
                        {isCurrent && <span className="m-chip ok m-ota-ver-chip">当前</span>}
                      </span>
                    </div>
                    <div className="m-picker-row-sub">{formatUpgradePackageMeta(pkg)}</div>
                  </div>
                  {active && <Check size={17} color="var(--rc-primary)" style={{ flexShrink: 0 }} />}
                </button>
              );
            })}
          </div>
        )}
      </BottomSheet>
    </div>
  );
}

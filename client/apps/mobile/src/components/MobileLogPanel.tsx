import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Copy, RefreshCw, Search } from "lucide-react";
import { formatPlatformDateTime, platformNow } from "@radar/core/runtime";
import { getAllDeviceLogs, maskSensitiveLogRaw, type DeviceLog } from "@radar/setup/api/device";
import { useToast } from "./Toast";

type WindowKey = "15m" | "1h" | "6h" | "today";
type CmdPreset = "all" | "heartbeat" | "property" | "event" | "upgrade";

const WINDOWS: Array<{ key: WindowKey; label: string; ms: number }> = [
  { key: "15m", label: "近 15 分钟", ms: 15 * 60_000 },
  { key: "1h", label: "近 1 小时", ms: 60 * 60_000 },
  { key: "6h", label: "近 6 小时", ms: 6 * 60 * 60_000 },
  { key: "today", label: "近 24 小时", ms: 24 * 60 * 60_000 },
];

const CMD_PRESETS: Array<{ key: CmdPreset; label: string }> = [
  { key: "all", label: "全部命令" },
  { key: "heartbeat", label: "心跳/上报" },
  { key: "property", label: "属性读写" },
  { key: "event", label: "告警事件" },
  { key: "upgrade", label: "OTA升级" },
];

function prettyMasked(raw?: string): string {
  const masked = maskSensitiveLogRaw(raw);
  if (!masked) return "";
  try {
    return JSON.stringify(JSON.parse(masked), null, 2);
  } catch {
    return masked;
  }
}

export function MobileLogPanel({ sn }: { sn: string }) {
  const toast = useToast();
  const [win, setWin] = useState<WindowKey>("1h");
  const [direction, setDirection] = useState<0 | 1 | 2>(0);
  const [cmdPreset, setCmdPreset] = useState<CmdPreset>("all");
  const [keyword, setKeyword] = useState("");
  const [loading, setLoading] = useState(false);
  const [logs, setLogs] = useState<DeviceLog[]>([]);
  const [total, setTotal] = useState(0);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  async function loadLogs(targetWin = win) {
    setLoading(true);
    try {
      const now = platformNow();
      const span = WINDOWS.find((w) => w.key === targetWin)?.ms ?? 3600_000;
      const from = formatPlatformDateTime(now - span);
      const to = formatPlatformDateTime(now + 60_000);
      const res = await getAllDeviceLogs({ sn, range: [from, to], pageSize: 300, max: 300 });
      setLogs(res.list);
      setTotal(res.total);
    } catch (e) {
      toast(`拉取通信日志失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setExpandedKey(null);
    void loadLogs(win);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sn, win]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return logs.filter((r) => {
      if (direction && r.direction !== direction) return false;
      const cmd = (r.command ?? "").toLowerCase();
      if (cmdPreset === "heartbeat" && !(cmd.includes("heartbeat") || cmd === "post")) return false;
      if (cmdPreset === "property" && !cmd.includes("property")) return false;
      if (cmdPreset === "event" && !(cmd.includes("event") || cmd.includes("alarm"))) return false;
      if (cmdPreset === "upgrade" && !(cmd.includes("upgrade") || cmd.includes("ota"))) return false;
      if (!q) return true;
      return `${r.command ?? ""} ${r.topic ?? ""} ${maskSensitiveLogRaw(r.rawData)}`.toLowerCase().includes(q);
    });
  }, [logs, direction, cmdPreset, keyword]);

  const visible = filtered.slice(0, 80);

  function buildMaskedExport(rows: DeviceLog[]) {
    return rows.slice(0, 100).map((r) => ({
      createdAt: r.createdAt,
      direction: r.direction === 1 ? "up" : r.direction === 2 ? "down" : r.direction,
      command: r.command,
      topic: r.topic,
      rawData: maskSensitiveLogRaw(r.rawData),
    }));
  }

  async function handleCopyAll() {
    if (!filtered.length) return toast("当前没有可复制的日志", "info");
    const text = JSON.stringify(buildMaskedExport(filtered), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      toast(`已复制 ${Math.min(filtered.length, 100)} 条脱敏日志到剪贴板`, "ok");
    } catch {
      toast("复制失败，请展开单条日志手动选择", "warn");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Time Window + Refresh */}
      <div className="m-row" style={{ gap: 6 }}>
        <div className="m-filter-row" style={{ flex: 1, marginBottom: 0 }}>
          {WINDOWS.map((w) => (
            <button key={w.key} type="button" className={`m-filter-pill${win === w.key ? " active" : ""}`} onClick={() => setWin(w.key)}>
              {w.label}
            </button>
          ))}
        </div>
        <button type="button" className="m-round-icon-btn" onClick={() => void loadLogs(win)} aria-label="刷新日志">
          <RefreshCw size={14} className={loading ? "spin" : undefined} />
        </button>
      </div>

      {/* Direction + Search */}
      <div className="m-row" style={{ gap: 8 }}>
        <div className="m-seg m-seg-sm" style={{ width: 146, flexShrink: 0 }}>
          {([
            [0, "全部"],
            [1, "上报"],
            [2, "下发"],
          ] as const).map(([v, label]) => (
            <button key={v} type="button" className={`m-seg-btn${direction === v ? " active" : ""}`} onClick={() => setDirection(v)}>
              {label}
            </button>
          ))}
        </div>
        <div style={{ position: "relative", flex: 1 }}>
          <Search size={13} color="#71717A" style={{ position: "absolute", left: 10, top: 11 }} />
          <input
            className="m-input"
            style={{ height: 34, paddingLeft: 28, fontSize: 12 }}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="过滤命令或报文内容"
          />
        </div>
      </div>

      {/* Command Chips */}
      <div className="m-filter-row" style={{ marginBottom: 0 }}>
        {CMD_PRESETS.map((c) => (
          <button
            key={c.key}
            type="button"
            className={`m-filter-pill${cmdPreset === c.key ? " active" : ""}`}
            onClick={() => setCmdPreset(c.key)}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* Action bar */}
      <div className="m-row" style={{ justifyContent: "space-between", gap: 8 }}>
        <span className="small muted">
          命中 {filtered.length} / 拉取 {logs.length} 条{total > logs.length ? `（总 ${total}）` : ""} · 已自动脱敏
        </span>
        <div className="m-row" style={{ gap: 6 }}>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => void handleCopyAll()}>
            <Copy size={13} /> 复制脱敏日志
          </button>
        </div>
      </div>

      {/* Log entries */}
      {loading ? (
        <div className="m-card small muted" style={{ textAlign: "center", padding: 24 }}>
          正在拉取设备通信日志…
        </div>
      ) : visible.length === 0 ? (
        <div className="m-card small muted" style={{ textAlign: "center", padding: 24 }}>
          当前时间范围与筛选条件下暂无通信日志
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {visible.map((r, idx) => {
            const key = r.id ?? `${r.createdAt}-${idx}`;
            const expanded = expandedKey === key;
            const maskedLine = maskSensitiveLogRaw(r.rawData);
            return (
              <div key={key} className="m-card" style={{ marginBottom: 0, padding: "9px 11px" }}>
                <button
                  type="button"
                  style={{ width: "100%", textAlign: "left", background: "none", border: "none", padding: 0, color: "inherit", cursor: "pointer" }}
                  onClick={() => setExpandedKey(expanded ? null : key)}
                >
                  <div className="m-row" style={{ justifyContent: "space-between", gap: 6, marginBottom: 4 }}>
                    <div className="m-row" style={{ gap: 5, minWidth: 0 }}>
                      <span className={`m-chip ${r.direction === 2 ? "warn" : "primary"}`} style={{ fontSize: 10, padding: "1px 6px" }}>
                        {r.direction === 1 ? "上报" : r.direction === 2 ? "下发" : "日志"}
                      </span>
                      <b className="mono" style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {r.command || "—"}
                      </b>
                    </div>
                    <div className="m-row" style={{ gap: 4, flexShrink: 0 }}>
                      <span className="mono muted" style={{ fontSize: 10 }}>{r.createdAt?.slice(5, 19)}</span>
                      {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </div>
                  </div>
                  {!expanded && (
                    <div
                      className="mono muted"
                      style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    >
                      {maskedLine || r.topic || "（空消息）"}
                    </div>
                  )}
                </button>
                {expanded && (
                  <div style={{ marginTop: 8 }}>
                    {r.topic && <div className="mono muted" style={{ fontSize: 11, marginBottom: 4 }}>Topic: {r.topic}</div>}
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: 8,
                        borderRadius: 8,
                        background: "var(--rc-subtle-bg)",
                        fontSize: 11,
                        overflowX: "auto",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-all",
                      }}
                    >
                      {prettyMasked(r.rawData)}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

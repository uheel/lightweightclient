import { useEffect, useMemo, useState } from "react";
import { Compass, Eye, RefreshCw, Search, Send, SlidersHorizontal } from "lucide-react";
import { getRadars, type Radar } from "@radar/setup/api/device";
import { getRoomDesign, radarElements, roomSize, type Room } from "@radar/setup/api/room";
import { getSpaces } from "@radar/setup/api/space";
import { useLiveMap } from "@radar/setup/hooks/useLiveMap";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import { mountOf, type QlConfig } from "@radar/setup/rooms/qinglan";
import { reissueRadarConfig } from "@radar/setup/setup/engine";
import { BottomSheet } from "../components/BottomSheet";
import { LiveVerifyCanvas } from "../components/LiveVerifyCanvas";
import { MobileAngleCalibrator } from "../components/MobileAngleCalibrator";
import { useToast } from "../components/Toast";

type FilterKey = "all" | "online" | "offline" | "pending";

interface RadarRow extends Radar {
  roomObj?: Room;
  /** 是否未绑定房间或无区域配置 */
  pendingReason?: string;
}

export function DevicesTab({
  orgId,
  refreshKey,
  onConfigureDevice,
}: {
  orgId: string;
  refreshKey: number;
  onConfigureDevice: (d: Radar) => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [radars, setRadars] = useState<RadarRow[]>([]);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [keyword, setKeyword] = useState("");
  const [busySn, setBusySn] = useState<string>();
  const [batching, setBatching] = useState(false);

  // 操作抽屉
  const [selected, setSelected] = useState<RadarRow>();
  const [selectedCfg, setSelectedCfg] = useState<QlConfig>();
  const [selectedSize, setSelectedSize] = useState<{ w: number; l: number }>({ w: 3.6, l: 4.0 });
  const [sheetMode, setSheetMode] = useState<"menu" | "angle" | "live">("menu");

  const sns = useMemo(() => radars.slice(0, 40).map((d) => d.sn), [radars]);
  const liveMap = useLiveMap(sns);

  async function load() {
    setLoading(true);
    try {
      const [list, sp] = await Promise.all([getRadars(), getSpaces().catch(() => ({ buildings: [], floors: [], rooms: [] as Room[], beds: [] }))]);
      const roomMap = new Map(sp.rooms.map((r) => [r.id, r]));
      const rows: RadarRow[] = list
        .filter((d) => !d.isDisabled)
        .map((d) => {
          const roomObj = d.roomId ? roomMap.get(d.roomId) : undefined;
          let pendingReason: string | undefined;
          if (!d.roomId) pendingReason = "未绑定房间";
          else if (!d.isOnline) pendingReason = "设备离线";
          return { ...d, roomObj, pendingReason };
        });
      setRadars(rows);
    } catch (e) {
      toast(`加载设备失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, refreshKey]);

  const enriched = useMemo(
    () =>
      radars.map((d) => {
        const live = liveMap[d.sn];
        const online = live?.online ?? d.isOnline;
        return { ...d, liveOnline: online };
      }),
    [radars, liveMap],
  );

  const counts = useMemo(
    () => ({
      all: enriched.length,
      online: enriched.filter((d) => d.liveOnline).length,
      offline: enriched.filter((d) => !d.liveOnline).length,
      pending: enriched.filter((d) => !d.roomId || !d.liveOnline).length,
    }),
    [enriched],
  );

  const visible = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return enriched.filter((d) => {
      if (filter === "online" && !d.liveOnline) return false;
      if (filter === "offline" && d.liveOnline) return false;
      if (filter === "pending" && d.roomId && d.liveOnline) return false;
      if (!q) return true;
      return d.sn.toLowerCase().includes(q) || (d.deviceName ?? "").toLowerCase().includes(q) || (d.roomName ?? "").toLowerCase().includes(q);
    });
  }, [enriched, filter, keyword]);

  async function openDevice(d: RadarRow) {
    setSelected(d);
    setSheetMode("menu");
    setSelectedCfg(undefined);
    if (d.roomId) {
      try {
        const design = await getRoomDesign(d.roomId);
        const sz = roomSize(design, d.roomObj);
        setSelectedSize({ w: Math.max(1.5, Number((sz.width / 100).toFixed(1))), l: Math.max(1.5, Number((sz.height / 100).toFixed(1))) });
        const el = radarElements(design).find((e) => e.sn?.toLowerCase() === d.sn.toLowerCase());
        setSelectedCfg(el?.qingLanConfig);
      } catch {
        /* 忽略 */
      }
    }
  }

  async function handleReissueOne(d: RadarRow, cfgOverride?: QlConfig) {
    if (!d.roomId) return toast("该设备还未绑定房间，请先点「进入快配重配」", "warn");
    if (!ZONE_TYPES.has(d.deviceType ?? 0)) return toast("该型号无需下发区域参数", "info");
    setBusySn(d.sn);
    try {
      let cfg = cfgOverride;
      if (!cfg) {
        const design = await getRoomDesign(d.roomId);
        cfg = radarElements(design).find((e) => e.sn?.toLowerCase() === d.sn.toLowerCase())?.qingLanConfig;
      }
      if (!cfg) throw new Error("房间布置中尚未找到该雷达的区域配置，请先快配保存");
      await reissueRadarConfig(d.sn, cfg);
      toast(`${d.deviceName || d.sn} 配置已补发成功`, "ok");
    } catch (e) {
      toast(`补发失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusySn(undefined);
    }
  }

  async function handleBatchReissue() {
    const targets = enriched.filter((d) => d.liveOnline && d.roomId && ZONE_TYPES.has(d.deviceType ?? 0));
    if (!targets.length) return toast("当前没有可补发的在线已绑房雷达", "info");
    setBatching(true);
    let ok = 0;
    let fail = 0;
    for (const d of targets) {
      try {
        const design = await getRoomDesign(d.roomId!);
        const cfg = radarElements(design).find((e) => e.sn?.toLowerCase() === d.sn.toLowerCase())?.qingLanConfig;
        if (!cfg) continue;
        await reissueRadarConfig(d.sn, cfg);
        ok++;
      } catch {
        fail++;
      }
    }
    setBatching(false);
    toast(`批量补发完成：成功 ${ok} 台${fail ? `，失败 ${fail} 台` : ""}`, fail ? "warn" : "ok");
  }

  return (
    <div className="m-scroll">
      <div className="m-row" style={{ marginBottom: 10 }}>
        <div style={{ position: "relative", flex: 1 }}>
          <Search size={16} color="#8A8FA8" style={{ position: "absolute", left: 12, top: 14 }} />
          <input
            className="m-input"
            style={{ paddingLeft: 36 }}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜设备名、SN 或房间号"
          />
        </div>
        <button type="button" className="m-btn" style={{ width: 44, padding: 0 }} onClick={() => void load()} aria-label="刷新">
          <RefreshCw size={17} className={loading ? "spin" : undefined} />
        </button>
      </div>

      <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
        <div className="m-filter-row">
          {(
            [
              ["all", `全部 ${counts.all}`],
              ["online", `在线 ${counts.online}`],
              ["offline", `离线 ${counts.offline}`],
              ["pending", `待处理 ${counts.pending}`],
            ] as [FilterKey, string][]
          ).map(([k, label]) => (
            <button key={k} type="button" className={`m-filter-pill${filter === k ? " active" : ""}`} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {counts.online > 0 && (
        <button
          type="button"
          className="m-btn m-btn-soft m-btn-block m-btn-sm"
          style={{ marginBottom: 10 }}
          disabled={batching}
          onClick={() => void handleBatchReissue()}
        >
          <Send size={13} /> {batching ? "正在批量补发…" : "批量补发当前在线已绑房雷达配置"}
        </button>
      )}

      {visible.length === 0 ? (
        <div className="m-card" style={{ textAlign: "center", padding: 28, color: "var(--rc-text-muted)" }}>
          {loading ? "正在加载设备…" : "没有符合筛选条件的雷达"}
        </div>
      ) : (
        visible.map((d) => (
          <div key={d.id} className="m-dev-card" onClick={() => void openDevice(d)}>
            <div className="m-dev-top">
              <div className="m-dev-name">
                <span className={`m-status-dot${d.liveOnline ? " online" : ""}`} />
                <span>{d.deviceName || d.sn}</span>
              </div>
              <div className="m-row" style={{ gap: 6 }}>
                {!d.roomId && <span className="m-chip warn">未绑房</span>}
                <span className={`m-chip ${d.liveOnline ? "ok" : ""}`}>{d.liveOnline ? "在线" : "离线"}</span>
              </div>
            </div>
            <div className="m-dev-meta">
              <span className="mono">{d.sn}</span>
              <span>{d.roomName || "无房间"}</span>
              {d.firmwareVersion && <span>FW {d.firmwareVersion}</span>}
            </div>
          </div>
        ))
      )}

      <BottomSheet
        open={!!selected}
        title={
          sheetMode === "angle"
            ? `${selected?.deviceName || selected?.sn} · 实时角度`
            : sheetMode === "live"
              ? `${selected?.deviceName || selected?.sn} · 实时验收`
              : selected?.deviceName || selected?.sn || "设备操作"
        }
        onClose={() => setSelected(undefined)}
      >
        {selected && sheetMode === "menu" && (
          <div>
            <div className="m-info-banner" style={{ marginBottom: 12 }}>
              <div className="mono">SN: {selected.sn}</div>
              <div>房间：{selected.roomName || "未绑定"} · 状态：{selected.isOnline ? "在线" : "离线"}</div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                className="m-btn m-btn-primary m-btn-block"
                onClick={() => {
                  const target = selected;
                  setSelected(undefined);
                  onConfigureDevice(target);
                }}
              >
                <SlidersHorizontal size={16} /> 进入快配重配
              </button>
              <button type="button" className="m-btn m-btn-block" onClick={() => setSheetMode("angle")}>
                <Compass size={16} /> 实时安装角度校准
              </button>
              <button type="button" className="m-btn m-btn-block" onClick={() => setSheetMode("live")}>
                <Eye size={16} /> 实时平面图查看
              </button>
              {ZONE_TYPES.has(selected.deviceType ?? 0) && selected.roomId && (
                <button
                  type="button"
                  className="m-btn m-btn-soft m-btn-block"
                  disabled={busySn === selected.sn}
                  onClick={() => void handleReissueOne(selected, selectedCfg)}
                >
                  <Send size={16} /> {busySn === selected.sn ? "正在补发…" : "一键补发区域配置"}
                </button>
              )}
            </div>
          </div>
        )}

        {selected && sheetMode === "angle" && (
          <>
            <MobileAngleCalibrator
              sn={selected.sn}
              deviceType={selected.deviceType}
              installType={selectedCfg && mountOf(selectedCfg) === 0 ? 0 : 1}
              online={!!(liveMap[selected.sn]?.online ?? selected.isOnline)}
            />
            <button type="button" className="m-btn m-btn-block" style={{ marginTop: 12 }} onClick={() => setSheetMode("menu")}>
              返回设备菜单
            </button>
          </>
        )}

        {selected && sheetMode === "live" && (
          <>
            <LiveVerifyCanvas sn={selected.sn} roomWidthM={selectedSize.w} roomLongM={selectedSize.l} config={selectedCfg} />
            <button type="button" className="m-btn m-btn-block" style={{ marginTop: 12 }} onClick={() => setSheetMode("menu")}>
              返回设备菜单
            </button>
          </>
        )}
      </BottomSheet>
    </div>
  );
}

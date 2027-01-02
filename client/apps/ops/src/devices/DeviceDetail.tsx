import { useEffect, useMemo, useState } from "react";
import { App, Button, Tabs, Tooltip } from "antd";
import { AuditOutlined, DeleteOutlined, MenuFoldOutlined, MenuUnfoldOutlined, RocketOutlined } from "@ant-design/icons";
import { deviceLink, formatPlatformAgo, formatPlatformDateTime, formatPlatformTime, isAbortError, platformNow, POSTURE, session, type LiveData } from "@radar/core";
import { DELIVERY_CONCLUSION_META, findLatestPointAcceptanceBySn } from "@radar/setup/api/delivery";
import { getDeviceReport, getRoomInfo, INSTALL_DIR, INSTALL_TYPE, isSlim, supportsCall, WORKING_TYPE, type DeviceReport, type Radar, type RoomInfo } from "../api/device";
import { formatDateTime } from "../delivery/labels";
import { useDeliveryIndex } from "../delivery/store";
import { useGuide } from "../guide/GuideContext";
import { moduleAllowed } from "../workspace/modules";
import CallTab from "./CallTab";
import { lastSeen } from "../pages/DevicesPage";
import { evaluate, GRADE_TEXT } from "./angle";
import AlarmTab from "./AlarmTab";
import ExprTab from "./ExprTab";
import AngleTab from "./AngleTab";
import ReplayView from "./replay/ReplayView";
import LogTable from "./LogTable";
import PropertyTab from "./PropertyTab";
import LocationDialog from "./LocationDialog";
import DeleteDeviceDialog from "./DeleteDeviceDialog";
import NameEdit from "./NameEdit";
import { radarInRoom, zonesOf, type QlConfig, type Spot } from "../rooms/qinglan";
import { flashSpot } from "../guide/flash";
import AreaSelect from "../rooms/AreaSelect";
import { areaText, type InstallArea } from "../rooms/installArea";
import { setSlotArea } from "../rooms/radarSlot";
import { useRefreshOn, type Topic } from "../workspace/dataChange";
import { PermButton, usePerm } from "../workspace/Perm";
import { useSetupWizard } from "../setup/SetupContext";

/** 每个位置在哪个页签、闪哪个元素（按顺序取第一个找得到的）；prop 是属性页要切到的那个属性所在的分组 */
const ROOM_TOPICS: Topic[] = ["space", "design"];

const SPOTS: Record<Spot, { tab: string; sel: string[]; prop?: string }> = {
  room: { tab: "overview", sel: ['[data-spot="room"]'] },
  area: { tab: "overview", sel: ['[data-spot="area"]'] },
  angle: { tab: "overview", sel: ['[data-spot="angle"]'] },
  heartbeat: { tab: "overview", sel: ['[data-spot="heartbeat"]'] },
  mount: { tab: "props", sel: ['[data-spot="QL_radar_config"]'], prop: "QL_radar_config" },
  zones: { tab: "props", sel: ['[data-spot="QL_radar_area"]'], prop: "QL_radar_area" },
  layout: { tab: "props", sel: ['[data-spot="layout"]', '[data-spot="QL_radar_area"]'], prop: "QL_radar_area" },
  alarm: { tab: "alarm", sel: ['[data-spot="alarm"]'] },
};

export default function DeviceDetail({
  d,
  live,
  spot,
  typeName,
  listHidden,
  onToggleList,
  onMoved,
  onDeleted,
}: {
  d: Radar;
  /** 这台设备的实时推送（由设备列表统一订阅） */
  live?: LiveData;
  /** 从快速开始跳过来：打开对应页签，滚到那一项并闪一下 */
  spot?: { spot: Spot; seq: number };
  typeName?: string;
  listHidden: boolean;
  onToggleList: () => void;
  /** 改了安装位置，设备列表要重新取 */
  onMoved?: () => void;
  /** 设备删掉了，列表要去掉它 */
  onDeleted?: () => void;
}) {
  const { message } = App.useApp();
  const setup = useSetupWizard();
  const guide = useGuide();
  const canDelivery = moduleAllowed(session.get(), "delivery");
  const delivery = useDeliveryIndex({ autoLoad: canDelivery });
  const acceptance = useMemo(
    () => (canDelivery ? findLatestPointAcceptanceBySn(delivery.index, d.sn) : undefined),
    [canDelivery, delivery.index, d.sn],
  );
  const { allowed: canEditArea } = usePerm(["BASIC_INFO_ROOM:update", "DEVICE_RADAR_MANAGE:update"]);
  const [room, setRoom] = useState<RoomInfo>();
  const [roomError, setRoomError] = useState<string>();
  const [roomTick, setRoomTick] = useState(0);
  const [savingArea, setSavingArea] = useState(false);
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [rep, setRep] = useState<DeviceReport>({});
  const [hbLoading, setHbLoading] = useState(true);
  const [tab, setTab] = useState("overview");
  /** 这个型号能通话（有呼叫方式属性）才显示通话页、告警里的呼叫主机 */
  const [callable, setCallable] = useState(false);
  useEffect(() => {
    let alive = true;
    supportsCall(d.deviceType).then(
      (v) => alive && setCallable(v),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [d.deviceType]);
  const spotDef = spot && SPOTS[spot.spot];
  useEffect(() => {
    if (!spotDef) return;
    setTab(spotDef.tab);
    return flashSpot(spotDef.sel.map((s) => `.detail ${s}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spot?.seq]);
  // 每 30 秒更新一次"当前时间"，用来判断 10 分钟内有没有收到设备数据
  const [now, setNow] = useState(() => platformNow());
  useEffect(() => {
    const t = setInterval(() => setNow(platformNow()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    setRoom(undefined);
    setRoomError(undefined);
    if (!d.roomId) return;
    const ac = new AbortController();
    getRoomInfo(d.roomId, { signal: ac.signal }).then(
      (r) => !ac.signal.aborted && setRoom(r),
      (e) => {
        if (ac.signal.aborted || isAbortError(e)) return;
        setRoomError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => ac.abort();
  }, [d.roomId, roomTick]);

  useEffect(() => {
    // 最近一次心跳：先查最近 2 小时；心跳约每分钟一次，之后每分钟查上一条之后的，保持"最近心跳 / 在线"准确。
    // 来回切设备时防抖 200ms 再发并在切换时中止在途请求；走 low 优先级，避免和安装区域、楼宇、长者等页面抢通道。
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let lastT: number | undefined;
    setRep({});
    setHbLoading(true);
    const merge = (r: DeviceReport) =>
      setRep((cur) => ({
        lastReportAt: Math.max(cur.lastReportAt ?? 0, r.lastReportAt ?? 0) || undefined,
        rssi: r.rssi ?? cur.rssi,
        angle: cur.angle && r.angle && cur.angle.t >= r.angle.t ? cur.angle : (r.angle ?? cur.angle),
      }));
    const load = async () => {
      try {
        const r = await getDeviceReport(d.sn, d.deviceType, lastT, {
          signal: ac.signal,
          priority: "low",
          onPartial: (p) => {
            if (ac.signal.aborted) return;
            if (p.lastReportAt) lastT = Math.max(lastT ?? 0, p.lastReportAt);
            merge(p);
          },
        });
        if (!ac.signal.aborted) {
          if (r.lastReportAt) lastT = Math.max(lastT ?? 0, r.lastReportAt);
          merge(r);
        }
      } catch (e) {
        if (ac.signal.aborted || isAbortError(e)) return;
        /* 下次再试 */
      }
      if (ac.signal.aborted) return;
      setHbLoading(false);
      timer = setTimeout(load, 60_000);
    };
    timer = setTimeout(load, 200);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [d.sn, d.deviceType]);

  const cfg = room?.configs.get(d.sn);
  /** 布置里的这台雷达，以及同一个房间里的其他雷达（卧室、卫生间各一台这种） */
  const slot = room?.radars.find((x) => x.sn === d.sn);
  const peers = room?.radars.filter((x) => x.sn !== d.sn) ?? [];

  // 楼宇、房间诊断里改了房间或布置：重取房间信息（房间名、安装方式、区域）
  useRefreshOn(ROOM_TOPICS, () => {
    if (!d.roomId) return;
    getRoomInfo(d.roomId).then(
      (r) => {
        setRoomError(undefined);
        setRoom(r);
      },
      () => {},
    );
  });

  async function changeArea(a: InstallArea | null) {
    if (!d.roomId) return;
    setSavingArea(true);
    try {
      if (!(await setSlotArea(d.roomId, d.sn, a))) throw new Error("房间布置里没有这台雷达");
      setRoom(await getRoomInfo(d.roomId));
      message.success(a ? `已设为装在${areaText(a)}` : "已清除安装区域");
    } catch (e) {
      message.error(`保存安装区域失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingArea(false);
    }
  }
  // 区域画布按房间平面图的方向画，并画出房间的墙
  const plan = useMemo(
    () =>
      cfg
        ? {
            facing: cfg.installDirection,
            room: room?.size ? { ...room.size, radar: radarInRoom(cfg as QlConfig), roomStyle: room.roomStyle, elements: room.elements } : undefined,
            zones: Object.fromEntries(zonesOf(cfg as QlConfig).map((z) => [z.index, { text: z.text, spaceType: z.spaceType }])),
          }
        : undefined,
    [cfg, room],
  );
  const installType = cfg?.installType === 0 || cfg?.installType === 1 ? cfg.installType : undefined;
  // 在线状态和最近活动以设备数据（实时推送、心跳）为准，没收到时才用平台记录（规则见 core 的 deviceLink，与用户端一致）
  const hb = rep.angle;
  const link = deviceLink({ live, lastReportAt: rep.lastReportAt, platformOnline: d.isOnline, now: Math.max(now, live?.updatedAt ?? 0) });
  const statusCls = d.isDisabled ? "disabled" : link.online ? "online" : "offline";
  const statusText = (d.isDisabled ? "已停用" : link.online ? "在线" : "离线") + (link.source === "platform" && !d.isDisabled ? "（平台记录）" : "");
  const ev = hb ? evaluate(hb, installType ?? 1) : undefined;

  const rssi = rep.rssi ?? d.rssi;
  const slim = isSlim(d.deviceType);
  const install = [
    installType !== undefined ? INSTALL_TYPE[installType] : undefined,
    cfg?.installDirection ? INSTALL_DIR[cfg.installDirection] : undefined,
    cfg?.installHeight ? `高度 ${cfg.installHeight} m` : undefined,
  ].filter(Boolean);

  const overview = (
    <div className="detail-body">
      <div className="kpis">
        <div>
          <small>当前姿态</small>
          <b>{live?.posture !== undefined ? (POSTURE[live.posture] ?? live.posture) : live?.presence === 0 ? "无人" : "—"}</b>
        </div>
        <div>
          <small>检测到人数</small>
          <b>{live?.targets ?? (live?.presence === 0 ? 0 : "—")}</b>
        </div>
        <div>
          <small>信号强度</small>
          <b>{rssi !== undefined && rssi !== null ? `${rssi} dBm` : "—"}</b>
        </div>
        <div data-spot="heartbeat">
          <small>最近心跳</small>
          <b>{rep.lastReportAt ? formatPlatformAgo(rep.lastReportAt, now) : hbLoading ? "…" : "2 小时内无"}</b>
        </div>
      </div>
      <div className="ops-grid">
        <div className="ops-card">
          <h2>基本信息</h2>
          <dl className="kv">
            <dt>所属机构</dt>
            <dd>{d.orgName}</dd>
            <dt>房间</dt>
            <dd data-spot="room">
              {room?.place || d.roomName || "未绑定房间"}
              <PermButton perm="DEVICE_RADAR_MANAGE:update" type="link" size="small" onClick={() => setMoving(true)} style={{ height: "auto", padding: "0 6px" }}>
                {d.roomId ? "更改" : "设置"}
              </PermButton>
            </dd>
            {d.roomId && (
              <>
                <dt>安装区域</dt>
                <dd className="area-dd" data-spot="area">
                  {slot ? (
                    <AreaSelect size="small" value={slot.area} loading={savingArea} disabled={savingArea || !canEditArea} placeholder="未设置" onChange={changeArea} />
                  ) : roomError ? (
                    <span className="muted" title={roomError}>
                      加载失败
                      <Button type="link" size="small" onClick={() => setRoomTick((n) => n + 1)} style={{ height: "auto", padding: "0 6px" }}>
                        重试
                      </Button>
                    </span>
                  ) : (
                    <span className="muted">{room ? "房间布置里没有这台雷达" : "…"}</span>
                  )}
                  {peers.length > 0 && (
                    <span className="muted small">
                      同房间还有 {peers.map((x) => `${x.deviceName || x.sn.slice(-4)}${x.area ? `（${areaText(x.area)}）` : ""}`).join("、")}
                    </span>
                  )}
                </dd>
              </>
            )}
            <dt>长者</dt>
            <dd>{d.realName || (d.memberCount ? `${d.memberCount} 人` : "—")}</dd>
            <dt>设备类型</dt>
            <dd>{typeName ?? d.deviceType ?? "—"}</dd>
            <dt>固件版本</dt>
            <dd className="mono">{hb?.fw ?? d.firmwareVersion ?? "—"}</dd>
            <dt>安装</dt>
            <dd>{install.length ? install.join(" · ") : d.roomId ? "房间布局里未配置" : "—"}</dd>
            <dt>工作模式</dt>
            <dd>{cfg?.workingType !== undefined ? (WORKING_TYPE[cfg.workingType] ?? cfg.workingType) : "—"}</dd>
            <dt>IP</dt>
            <dd className="mono">{hb?.ip ?? "—"}</dd>
            <dt>最近活动</dt>
            <dd>
              {link.at ? (
                `${formatPlatformDateTime(link.at)}（${lastSeen(link.at, now)}）`
              ) : d.lastActivityTime ? (
                <span title="还没收到这台设备的数据，显示的是平台记录，可能有延迟">
                  {d.lastActivityTime}（平台记录）
                </span>
              ) : (
                "—"
              )}
            </dd>
            {canDelivery && (
              <>
                <dt>点位验收</dt>
                <dd>
                  {acceptance ? (
                    <>
                      <span className={`grade ${DELIVERY_CONCLUSION_META[acceptance.result].cls === "err" ? "bad" : DELIVERY_CONCLUSION_META[acceptance.result].cls}`}>
                        {DELIVERY_CONCLUSION_META[acceptance.result].label}
                      </span>{" "}
                      <span className="mono">{acceptance.reportNo}</span>
                      <span className="muted small"> · {formatDateTime(acceptance.acceptedAt)}</span>
                      <Button
                        type="link"
                        size="small"
                        style={{ height: "auto", padding: "0 6px" }}
                        onClick={() => guide?.go({ nav: "delivery", filter: "point", id: acceptance.id })}
                      >
                        查看验收单
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="muted">暂无验收档案</span>
                      <Button
                        type="link"
                        size="small"
                        style={{ height: "auto", padding: "0 6px" }}
                        onClick={() => guide?.go({ nav: "delivery" })}
                      >
                        实施验收
                      </Button>
                    </>
                  )}
                </dd>
              </>
            )}
          </dl>
        </div>
        <div className="ops-card" data-spot="angle">
          <h2>
            安装角度
            {ev && <span className={`grade ${ev.grade}`}>{GRADE_TEXT[ev.grade]}</span>}
          </h2>
          {ev ? (
            <>
              <div className="axes">
                {ev.axes.map((a) => {
                  const pos = Math.max(4, Math.min(96, 50 + (a.dev / ev.tol) * 15));
                  return (
                    <div key={a.k} className="axis">
                      <span className="mono">{a.k}</span>
                      <span className="axis-track">
                        <span className="axis-band" />
                        <span className={`axis-mark ${a.grade}`} style={{ left: `${pos}%` }} />
                      </span>
                      <span className="mono axis-val">
                        {a.value.toFixed(1)}° <em>/ {a.std}°</em>
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="muted small">
                {installType === undefined ? "房间布局里没有安装方式，按侧装标准判断。" : `${ev.name}标准，允许偏差 ±${ev.tol}°。`}
                绿色区间为允许偏差，
                {slim ? `角度来自 ${formatPlatformDateTime(hb!.t)} 的上报（这类设备只在姿态变化时上报角度）。` : `角度来自 ${formatPlatformTime(hb!.t)} 的心跳。`}
              </p>
              <Button size="small" onClick={() => setTab("angle")}>
                查看角度曲线
              </Button>
            </>
          ) : (
            <p className="muted small">
              {hbLoading ? "正在读取心跳…" : slim ? "最近半年没有上报过安装角度。这类设备只在姿态变化时上报，装好后动一下设备就会报。" : "最近 2 小时没有带安装角度的心跳。设备离线或固件不上报角度时会这样。"}
            </p>
          )}
        </div>
      </div>
      <div className="dev-danger">
        <PermButton perm="DEVICE_RADAR_MANAGE:delete" danger icon={<DeleteOutlined />} onClick={() => setDeleting(true)}>
          删除设备
        </PermButton>
        <span className="muted small">房间、床位、长者上的绑定会一起解除</span>
      </div>
    </div>
  );

  return (
    <div className="detail">
      <div className="detail-head">
        <div className="detail-title">
          <Tooltip title={listHidden ? "显示设备列表" : "收起设备列表"}>
            <Button
              type="text"
              size="small"
              aria-label={listHidden ? "显示设备列表" : "收起设备列表"}
              icon={listHidden ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={onToggleList}
            />
          </Tooltip>
          <NameEdit d={d} onRenamed={onMoved} />
          <span className={`status-tag ${statusCls}`}>{statusText}</span>
          {acceptance && (
            <Tooltip title={`验收单 ${acceptance.reportNo} · 点击查看完整验收资料`}>
              <button
                type="button"
                className={`dev-accept-tag ${DELIVERY_CONCLUSION_META[acceptance.result].cls}`}
                onClick={() => guide?.go({ nav: "delivery", filter: "point", id: acceptance.id })}
              >
                <AuditOutlined />
                {DELIVERY_CONCLUSION_META[acceptance.result].label}
              </button>
            </Tooltip>
          )}
          {setup && !d.isDisabled && (
            <PermButton
              perm="DEVICE_RADAR_MANAGE:update"
              size="small"
              type="primary"
              ghost
              icon={<RocketOutlined />}
              style={{ marginLeft: "auto" }}
              onClick={() => setup.openForDevice(d)}
            >
              一键自动配置
            </PermButton>
          )}
        </div>
        <div className="detail-sub">
          <span>
            SN <span className="mono">{d.sn}</span>
          </span>
          <span>{d.roomName || "未绑定房间"}</span>
          <span>{[typeName, install[0], cfg?.workingType !== undefined ? WORKING_TYPE[cfg.workingType] : undefined].filter(Boolean).join(" · ") || "雷达"}</span>
        </div>
      </div>
      <Tabs
        className="detail-tabs"
        activeKey={tab}
        onChange={setTab}
        destroyOnHidden
        items={[
          { key: "overview", label: "概览", children: overview },
          { key: "angle", label: "安装角度", children: <AngleTab sn={d.sn} deviceType={d.deviceType} deviceId={d.id} roomId={d.roomId} installType={installType} online={link.online} /> },
          { key: "replay", label: "时间回溯", children: <ReplayView roomId={d.roomId} sn={d.sn} /> },
          { key: "props", label: "设备属性", children: <PropertyTab sn={d.sn} online={link.online} focusProp={spotDef?.prop && spot ? { name: spotDef.prop, seq: spot.seq } : undefined} plan={plan} roomId={d.roomId} onGoCall={callable ? () => setTab("call") : undefined} layout={cfg as QlConfig | undefined} onLayoutSynced={() => d.roomId && getRoomInfo(d.roomId).then(setRoom, () => {})} /> },
          { key: "alarm", label: "告警配置", children: <AlarmTab d={d} online={link.online} callable={callable} onGoCall={() => setTab("call")} /> },
          ...(callable ? [{ key: "call", label: "通话", children: <CallTab d={d} online={link.online} onGoAlarm={() => setTab("alarm")} /> }] : []),
          // 表达式实验只在开发时用，打包发布的版本不显示
          ...(import.meta.env.DEV ? [{ key: "expr", label: "表达式", children: <ExprTab d={d} online={link.online} /> }] : []),
          { key: "log", label: "通信日志", children: <LogTable sn={d.sn} /> },
        ]}
      />
      <LocationDialog
        d={d}
        open={moving}
        onClose={() => setMoving(false)}
        onMoved={() => {
          setMoving(false);
          onMoved?.();
        }}
      />
      <DeleteDeviceDialog
        d={d}
        open={deleting}
        online={link.online && !d.isDisabled}
        place={room?.place}
        onClose={() => setDeleting(false)}
        onDeleted={() => {
          setDeleting(false);
          onDeleted?.();
        }}
      />
    </div>
  );
}

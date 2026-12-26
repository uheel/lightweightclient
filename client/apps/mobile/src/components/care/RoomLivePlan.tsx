import { useEffect, useMemo, useState } from "react";
import { Maximize2, Users } from "lucide-react";
import { ALARM_POSTURES, POSTURE } from "@radar/core/runtime";
import { radarElements, roomSize, type Room, type RoomDesign } from "@radar/setup/api/room";
import { useLiveTargets, type LiveTarget } from "@radar/setup/hooks/useLiveTargets";
import {
  liveToRoom,
  zoneRect,
  zonesOf,
  ZONE_TYPE,
  type QlConfig,
} from "@radar/setup/rooms/qinglan";
import { fetchRoomDesignCached } from "../../cache/dataCache";
import type { CareRoomDevice } from "../../care/roomModel";
import { BottomSheet } from "../BottomSheet";

function smoothPath(pts: [number, number][]): string {
  if (pts.length < 2) return "";
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[i + 2] ?? p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${p2[0]},${p2[1]}`;
  }
  return d;
}

/** 用户视角柔和配色：按区域类型区分床、门、感应区，不暴露干扰区与雷达技术框 */
function zoneTone(type: number): { fill: string; stroke: string; text: string } {
  if (type === 5) return { fill: "rgba(56, 96, 133, 0.14)", stroke: "var(--md-primary)", text: "var(--md-on-surface)" };
  if (type === 2) return { fill: "rgba(83, 95, 112, 0.10)", stroke: "var(--md-outline)", text: "var(--md-on-surface-variant)" };
  if (type === 4) return { fill: "rgba(29, 138, 85, 0.14)", stroke: "var(--md-ok-dot)", text: "var(--md-ok-fg)" };
  return { fill: "rgba(107, 87, 120, 0.10)", stroke: "var(--md-tertiary)", text: "var(--md-on-surface-variant)" };
}

function friendlyZoneLabel(type: number, text?: string): string {
  if (text?.trim()) return text.trim();
  if (type === 5) return "监护床";
  if (type === 2) return "床";
  if (type === 4) return "门";
  if (type === 6) return "活动区";
  return ZONE_TYPE[type] ?? "区域";
}

function PlanSvg({
  roomW,
  roomH,
  configs,
  targets,
  large,
}: {
  roomW: number;
  roomH: number;
  configs: Map<string, QlConfig>;
  targets: LiveTarget[];
  large?: boolean;
}) {
  const pad = 26;
  const vbW = roomW + pad * 2;
  const vbH = roomH + pad * 2;
  const baseFont = Math.max(12, Math.round(Math.max(roomW, roomH) / 28));

  const renderedZones = useMemo(() => {
    const list: { key: string; x: number; y: number; w: number; h: number; type: number; label: string }[] = [];
    let idx = 0;
    for (const [sn, cfg] of configs) {
      for (const z of zonesOf(cfg)) {
        // 屏蔽干扰区（type 3），用户端只展示有生活意义的区域
        if (z.type === 3) continue;
        const r = zoneRect(cfg, z);
        list.push({
          key: `${sn}-${z.id ?? idx++}`,
          x: r.x,
          y: r.y,
          w: Math.max(r.width, 8),
          h: Math.max(r.height, 8),
          type: z.type,
          label: friendlyZoneLabel(z.type, z.text),
        });
      }
    }
    return list;
  }, [configs]);

  return (
    <svg
      viewBox={`${-pad} ${-pad} ${vbW} ${vbH}`}
      className={`m-care-plan-svg${large ? " large" : ""}`}
      role="img"
      aria-label="房间实时位置图"
    >
      {/* 房间墙体外框 */}
      <rect
        x={0}
        y={0}
        width={roomW}
        height={roomH}
        rx={8}
        fill="var(--md-surface-card)"
        stroke="var(--md-outline-variant)"
        strokeWidth={4}
      />

      {/* 生活功能区域（床 / 门 / 沙发 / 马桶等） */}
      {renderedZones.map((z) => {
        const tone = zoneTone(z.type);
        const cx = z.x + z.w / 2;
        const cy = z.y + z.h / 2;
        return (
          <g key={z.key}>
            <rect
              x={z.x}
              y={z.y}
              width={z.w}
              height={z.h}
              rx={6}
              fill={tone.fill}
              stroke={tone.stroke}
              strokeWidth={2}
            />
            <text
              x={cx}
              y={cy + baseFont * 0.35}
              textAnchor="middle"
              fontSize={baseFont}
              fontWeight={600}
              fill={tone.text}
            >
              {z.label}
            </text>
          </g>
        );
      })}

      {/* 实时人员点位与柔和运动轨迹 */}
      {targets.map((t) => {
        const cfg = configs.get(t.sn.toLowerCase());
        if (!cfg) return null;
        const [x, y] = liveToRoom(cfg, t.x, t.y);
        const pts = t.trail.slice(0, -1).map(([ax, ay]) => liveToRoom(cfg, ax, ay));
        const alarm = t.posture !== undefined && ALARM_POSTURES.has(t.posture);
        const dotColor = alarm ? "var(--md-error)" : "var(--md-primary)";
        const label = t.posture !== undefined ? POSTURE[t.posture] ?? "有人" : "有人";
        const tagW = Math.max(46, label.length * baseFont + 14);
        const tagH = baseFont + 10;
        return (
          <g key={`${t.sn}-${t.id}`}>
            {pts.length > 1 && (
              <path
                d={smoothPath(pts)}
                fill="none"
                stroke={dotColor}
                strokeWidth={3.5}
                strokeOpacity={0.32}
                strokeLinecap="round"
              />
            )}
            <g
              className="m-target-g"
              style={{ transform: `translate(${x}px, ${y}px)`, transitionDuration: `${Math.round(t.dt)}ms` }}
            >
              {alarm && <circle r={20} fill="rgba(217,48,54,0.28)" className="m-alarm-ring" />}
              <circle r={11} fill={dotColor} stroke="#FFFFFF" strokeWidth={3} />
              <rect x={14} y={-tagH + 2} width={tagW} height={tagH} rx={7} fill={dotColor} />
              <text x={21} y={-tagH / 2 + baseFont * 0.42 + 2} fontSize={baseFont * 0.9} fill="#FFFFFF" fontWeight={700}>
                {label}
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

/** 用户端嵌入式实时房间平面图（支持单/多雷达房间） */
export function RoomLivePlan({
  orgId,
  roomId,
  roomName,
  room,
  devices,
  active,
  presence,
  posture,
  targetsCount,
}: {
  orgId: string;
  roomId?: string;
  roomName: string;
  room?: Room;
  devices: CareRoomDevice[];
  active: boolean;
  presence?: number;
  posture?: number;
  targetsCount?: number;
}) {
  const [design, setDesign] = useState<RoomDesign | undefined>();
  const [loaded, setLoaded] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);

  const sns = useMemo(
    () => (active ? devices.map((d) => d.radar.sn).filter(Boolean) : []),
    [active, devices],
  );
  const targets = useLiveTargets(sns);

  useEffect(() => {
    if (!active || !roomId) return;
    let cancelled = false;
    fetchRoomDesignCached(orgId, roomId)
      .then((d) => {
        if (!cancelled) {
          setDesign(d);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [active, orgId, roomId]);

  const configs = useMemo(() => {
    const map = new Map<string, QlConfig>();
    if (!design) return map;
    for (const el of radarElements(design)) {
      if (el.sn && el.qingLanConfig) {
        map.set(el.sn.toLowerCase(), el.qingLanConfig);
      }
    }
    return map;
  }, [design]);

  const sz = useMemo(() => roomSize(design, room), [design, room]);
  const roomW = Math.max(150, sz.width);
  const roomH = Math.max(150, sz.height);
  const hasPlan = configs.size > 0;

  const peopleCount =
    targets.length > 0
      ? targets.length
      : targetsCount !== undefined
        ? targetsCount
        : presence === 0
          ? 0
          : presence === 1
            ? 1
            : undefined;

  const postureLabel =
    posture !== undefined
      ? POSTURE[posture] ?? "有人"
      : presence === 1
        ? "有人"
        : presence === 0
          ? "当前无人"
          : "守护中";

  return (
    <section className="m-care-section">
      <div className="m-care-sec-head">
        <h3>房间实时位置</h3>
        <div className="m-row" style={{ gap: 8 }}>
          <span className="m-care-plan-pill">
            <Users size={12} />
            {peopleCount !== undefined ? `${peopleCount} 人` : "—"} · {postureLabel}
          </span>
          {hasPlan && (
            <button
              type="button"
              className="m-care-mini-btn"
              onClick={() => setZoomOpen(true)}
              aria-label="放大实时位置图"
            >
              <Maximize2 size={13} />
            </button>
          )}
        </div>
      </div>

      {hasPlan ? (
        <div className="m-care-plan-box" onClick={() => setZoomOpen(true)}>
          <PlanSvg roomW={roomW} roomH={roomH} configs={configs} targets={targets} />
        </div>
      ) : !roomId || loaded ? (
        <div className="m-care-plan-empty">
          <span>{presence === 0 ? "房间当前无人" : `当前状态：${postureLabel}`}</span>
          <small>该房间暂未绘制平面布局图，实时体征与告警监测不受影响</small>
        </div>
      ) : (
        <div className="m-care-plan-skeleton">正在加载房间布局…</div>
      )}

      <BottomSheet open={zoomOpen} title={`${roomName} · 实时位置`} onClose={() => setZoomOpen(false)}>
        <div className="m-care-plan-box large">
          <PlanSvg roomW={roomW} roomH={roomH} configs={configs} targets={targets} large />
        </div>
        <div className="m-care-plan-foot">
          <span>当前人数：{peopleCount !== undefined ? `${peopleCount} 人` : "—"}</span>
          <span>实时姿态：{postureLabel}</span>
        </div>
      </BottomSheet>
    </section>
  );
}

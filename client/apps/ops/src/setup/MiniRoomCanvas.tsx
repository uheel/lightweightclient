import { useMemo, useRef, useState } from "react";
import { Button, Dropdown, Input, InputNumber, Select, Tooltip } from "antd";
import {
  CheckCircleFilled,
  DeleteOutlined,
  ExclamationCircleFilled,
  PlusOutlined,
  RedoOutlined,
  RotateRightOutlined,
} from "@ant-design/icons";
import { SPACE_TYPE } from "../api/scene";
import {
  boundRect,
  containerRect,
  facingOf,
  mountOf,
  radarInRoom,
  supervisionSize,
  validate,
  ZONE_COLOR,
  ZONE_TYPE,
  zonesOf,
  type QlConfig,
  type QlRect,
  type QlZone,
} from "../rooms/qinglan";
import {
  ADD_ZONE_TEMPLATES,
  bedAllowedRect,
  createZoneForConfig,
  fixedSupervision,
  fixedSupervisionRect,
} from "./presets";

/**
 * 新手友好的极简房间平面画布：
 * - 监护区严格固定：侧装雷达正前方 2×2 m，顶装雷达正下方 3×3 m，不可移动；监护床只能在监护区内拖动和缩放。
 * - 支持直接拖动区域、拖 8 向手柄调整大小、新增/删除/改名/旋转任意区域（最多 16 个），门拖动时自动贴墙并转向。
 * - 底部实时校验 validate()，保证下发到设备时 0 报错。
 */

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const snap10 = (v: number) => Math.round(v / 10) * 10;

type HandleDir = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

const HANDLES: { dir: HandleDir; fx: number; fy: number; cursor: string }[] = [
  { dir: "nw", fx: 0, fy: 0, cursor: "nwse-resize" },
  { dir: "n", fx: 0.5, fy: 0, cursor: "ns-resize" },
  { dir: "ne", fx: 1, fy: 0, cursor: "nesw-resize" },
  { dir: "e", fx: 1, fy: 0.5, cursor: "ew-resize" },
  { dir: "se", fx: 1, fy: 1, cursor: "nwse-resize" },
  { dir: "s", fx: 0.5, fy: 1, cursor: "ns-resize" },
  { dir: "sw", fx: 0, fy: 1, cursor: "nesw-resize" },
  { dir: "w", fx: 0, fy: 0.5, cursor: "ew-resize" },
];

const SPACE_OPTIONS = Object.entries(SPACE_TYPE).map(([k, label]) => ({ value: Number(k), label }));

interface DragState {
  mode: "move" | "resize";
  handle?: HandleDir;
  idx: number;
  startX: number;
  startY: number;
  origRx: number;
  origRy: number;
  origW: number;
  origH: number;
  type: number;
  scale: number;
}

export default function MiniRoomCanvas({
  roomWidthM,
  roomLongM,
  config,
  onChange,
  onReset,
}: {
  roomWidthM: number;
  roomLongM: number;
  config: QlConfig;
  onChange: (next: QlConfig) => void;
  onReset: () => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [selected, setSelected] = useState<number>();
  const [dragging, setDragging] = useState<DragState>();

  const roomW = Math.max(150, Math.round(roomWidthM * 100));
  const roomH = Math.max(150, Math.round(roomLongM * 100));
  const pad = 42;
  const vbW = roomW + pad * 2;
  const vbH = roomH + pad * 2;

  const container = containerRect(config);
  const bound = boundRect(config);
  const radar = radarInRoom(config);
  const sup = fixedSupervisionRect(config);
  const supM = supervisionSize(config) / 100;
  const zones = zonesOf(config);

  const normalizedConfig = useMemo<QlConfig>(() => ({ ...config, supervision: fixedSupervision(config) }), [config]);
  const issues = useMemo(() => validate(normalizedConfig), [normalizedConfig]);
  const errors = issues.filter((i) => i.level === "error");
  const warns = issues.filter((i) => i.level === "warn");

  const selZone = selected !== undefined ? zones[selected] : undefined;
  const hasBed = zones.some((z) => z.type === 5);

  /** 返回某类型区域的合法外框（房间坐标）：监护床限定在固定监护区 ∩ 监测边界内；干扰区不限监测边界；其余限定在监测边界内 */
  function limitFor(type: number): QlRect {
    if (type === 5) return bedAllowedRect(normalizedConfig);
    if (type === 3) return { x: 0, y: 0, width: roomW, height: roomH };
    return bound;
  }

  function commitRanges(nextRanges: QlZone[]) {
    onChange({
      ...normalizedConfig,
      supervision: fixedSupervision(normalizedConfig),
      ranges: nextRanges.map((z, i) => ({ ...z, index: i })),
    });
  }

  function updateZone(idx: number, patch: Partial<QlZone>) {
    commitRanges(zones.map((z, i) => (i === idx ? { ...z, ...patch } : z)));
  }

  function addZone(key: string) {
    const tpl = ADD_ZONE_TEMPLATES.find((t) => t.key === key);
    if (!tpl || zones.length >= 16) return;
    if (tpl.type === 5 && hasBed) return;
    const z = createZoneForConfig(normalizedConfig, tpl);
    const next = [...zones, z];
    commitRanges(next);
    setSelected(next.length - 1);
  }

  function deleteSelected() {
    if (selected === undefined) return;
    const next = zones.filter((_, i) => i !== selected);
    commitRanges(next);
    setSelected(undefined);
  }

  function startDrag(e: React.PointerEvent, idx: number, z: QlZone, mode: "move" | "resize", handle?: HandleDir) {
    if (e.button !== 0 || !svgRef.current) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const rect = svgRef.current.getBoundingClientRect();
    const scale = Math.min(rect.width / vbW, rect.height / vbH) || 1;
    setSelected(idx);
    setDragging({
      mode,
      handle,
      idx,
      startX: e.clientX,
      startY: e.clientY,
      origRx: container.x + z.x,
      origRy: container.y + z.y,
      origW: z.width,
      origH: z.height,
      type: z.type,
      scale,
    });
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!dragging) return;
    const dx = (e.clientX - dragging.startX) / dragging.scale;
    const dy = (e.clientY - dragging.startY) / dragging.scale;
    const lim = limitFor(dragging.type);

    if (dragging.mode === "move") {
      let w = dragging.origW;
      let h = dragging.origH;
      let rx = snap10(dragging.origRx + dx);
      let ry = snap10(dragging.origRy + dy);

      if (dragging.type === 4) {
        // 门：自动吸附到监测边界的最近一面墙并自动横竖转向
        const longSide = Math.max(w, h);
        const thick = Math.min(w, h, 20);
        const cx = dragging.origRx + w / 2 + dx;
        const cy = dragging.origRy + h / 2 + dy;
        const dTop = Math.abs(cy - lim.y);
        const dBottom = Math.abs(cy - (lim.y + lim.height));
        const dLeft = Math.abs(cx - lim.x);
        const dRight = Math.abs(cx - (lim.x + lim.width));
        const minD = Math.min(dTop, dBottom, dLeft, dRight);
        if (minD === dTop || minD === dBottom) {
          w = snap10(Math.min(longSide, lim.width));
          h = thick;
          rx = snap10(clamp(cx - w / 2, lim.x, lim.x + lim.width - w));
          ry = minD === dTop ? lim.y : lim.y + lim.height - h;
        } else {
          w = thick;
          h = snap10(Math.min(longSide, lim.height));
          rx = minD === dLeft ? lim.x : lim.x + lim.width - w;
          ry = snap10(clamp(cy - h / 2, lim.y, lim.y + lim.height - h));
        }
      } else {
        w = Math.min(w, lim.width);
        h = Math.min(h, lim.height);
        rx = snap10(clamp(rx, lim.x, lim.x + lim.width - w));
        ry = snap10(clamp(ry, lim.y, lim.y + lim.height - h));
      }
      updateZone(dragging.idx, { x: rx - container.x, y: ry - container.y, width: w, height: h });
      return;
    }

    // 8 向拖曳调整大小
    const hDir = dragging.handle!;
    const minW = dragging.type === 4 ? 10 : 20;
    const minH = dragging.type === 4 ? 10 : 20;
    let x0 = dragging.origRx;
    let y0 = dragging.origRy;
    let x1 = dragging.origRx + dragging.origW;
    let y1 = dragging.origRy + dragging.origH;

    if (hDir.includes("w")) x0 = snap10(clamp(dragging.origRx + dx, lim.x, x1 - minW));
    if (hDir.includes("e")) x1 = snap10(clamp(dragging.origRx + dragging.origW + dx, x0 + minW, lim.x + lim.width));
    if (hDir.includes("n")) y0 = snap10(clamp(dragging.origRy + dy, lim.y, y1 - minH));
    if (hDir.includes("s")) y1 = snap10(clamp(dragging.origRy + dragging.origH + dy, y0 + minH, lim.y + lim.height));

    updateZone(dragging.idx, {
      x: x0 - container.x,
      y: y0 - container.y,
      width: Math.max(minW, x1 - x0),
      height: Math.max(minH, y1 - y0),
    });
  }

  function onPointerUp() {
    setDragging(undefined);
  }

  /** 一键旋转选中区域（横/竖互换），按类型限制在固定监护区或监测边界内 */
  function rotateSelected() {
    if (selected === undefined || !selZone) return;
    const lim = limitFor(selZone.type);
    const nw = snap10(Math.min(selZone.height, lim.width));
    const nh = snap10(Math.min(selZone.width, lim.height));
    const cx = container.x + selZone.x + selZone.width / 2;
    const cy = container.y + selZone.y + selZone.height / 2;
    const rx = snap10(clamp(cx - nw / 2, lim.x, lim.x + lim.width - nw));
    const ry = snap10(clamp(cy - nh / 2, lim.y, lim.y + lim.height - nh));
    updateZone(selected, { x: rx - container.x, y: ry - container.y, width: nw, height: nh });
  }

  /** 精确输入宽高（米） */
  function resizeSelectedByMeter(dim: "width" | "height", meters: number | null) {
    if (selected === undefined || !selZone || !meters || meters <= 0) return;
    const lim = limitFor(selZone.type);
    const minCm = selZone.type === 4 ? 10 : 20;
    const cm = snap10(clamp(meters * 100, minCm, dim === "width" ? lim.width : lim.height));
    const rx = container.x + selZone.x;
    const ry = container.y + selZone.y;
    if (dim === "width") {
      const nx = snap10(clamp(rx, lim.x, lim.x + lim.width - cm));
      updateZone(selected, { x: nx - container.x, width: cm });
    } else {
      const ny = snap10(clamp(ry, lim.y, lim.y + lim.height - cm));
      updateZone(selected, { y: ny - container.y, height: cm });
    }
  }

  const f = facingOf(config);
  const top = mountOf(config) === 0;
  const arrowAngle = top
    ? f === 1
      ? -90
      : f === 2
        ? 0
        : f === 3
          ? 90
          : 180
    : f === 1
      ? 90
      : f === 2
        ? 180
        : f === 3
          ? -90
          : 0;

  const showSupervision = config.workingType === 15 || hasBed;
  const handleR = Math.max(5, Math.min(8, Math.max(roomW, roomH) * 0.014));

  return (
    <div className="setup-canvas-wrap">
      <div className="setup-canvas-head">
        <span className="setup-canvas-tip">拖动区域移动，选中后拖边角缩放；监护床限在红框内</span>
        <span className="setup-canvas-actions">
          <Dropdown
            trigger={["click"]}
            disabled={zones.length >= 16}
            menu={{
              items: ADD_ZONE_TEMPLATES.map((t) => ({
                key: t.key,
                label: t.label,
                disabled: t.type === 5 && hasBed,
              })),
              onClick: ({ key }) => addZone(key),
            }}
          >
            <Button size="small" type="primary" ghost icon={<PlusOutlined />}>
              新增区域
            </Button>
          </Dropdown>
          <Button size="small" type="text" icon={<RedoOutlined />} onClick={() => { setSelected(undefined); onReset(); }}>
            恢复默认
          </Button>
        </span>
      </div>

      <svg
        ref={svgRef}
        className="setup-canvas-svg"
        viewBox={`${-pad} ${-pad} ${vbW} ${vbH}`}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={() => setSelected(undefined)}
      >
        <defs>
          <pattern id="setup-grid" width="50" height="50" patternUnits="userSpaceOnUse">
            <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#ECEEF5" strokeWidth="1" />
          </pattern>
        </defs>

        {/* 房间外框 */}
        <rect x={0} y={0} width={roomW} height={roomH} rx={6} fill="url(#setup-grid)" stroke="#98A0BE" strokeWidth={4} />
        <text x={roomW / 2} y={-14} textAnchor="middle" fontSize={16} fill="#5B6078" fontWeight={500}>
          宽 {roomWidthM.toFixed(1)} 米
        </text>
        <text x={-16} y={roomH / 2} textAnchor="middle" fontSize={16} fill="#5B6078" fontWeight={500} transform={`rotate(-90 ${-16} ${roomH / 2})`}>
          长 {roomLongM.toFixed(1)} 米
        </text>

        {/* 雷达有效监测边界 */}
        <rect
          x={bound.x}
          y={bound.y}
          width={bound.width}
          height={bound.height}
          fill="rgba(59, 79, 216, 0.05)"
          stroke="#7A8CEB"
          strokeWidth={2}
          strokeDasharray="8 6"
          rx={3}
        />

        {/* 固定监护区：侧装正前方 2×2m，顶装正下方 3×3m */}
        {showSupervision && (
          <g pointerEvents="none">
            <rect
              x={sup.x}
              y={sup.y}
              width={sup.width}
              height={sup.height}
              fill="rgba(229, 72, 77, 0.05)"
              stroke="#E5484D"
              strokeOpacity={0.6}
              strokeWidth={2.5}
              strokeDasharray="6 5"
              rx={4}
            />
            <text
              x={sup.x + 8}
              y={sup.y + sup.height - 8}
              fontSize={12}
              fill="#C93A3A"
              fontWeight={500}
              opacity={0.85}
            >
              固定监护区 {supM}×{supM}m
            </text>
          </g>
        )}

        {/* 各个可拖动/缩放的区域 */}
        {zones.map((z, idx) => {
          const rx = container.x + z.x;
          const ry = container.y + z.y;
          const color = ZONE_COLOR[z.type] ?? "#5B6078";
          const isSel = selected === idx;
          const isBed = z.type === 5;
          const isDoor = z.type === 4;
          const label = z.text || ZONE_TYPE[z.type] || `区域 ${idx}`;
          const fontSize = Math.max(12, Math.min(18, Math.min(z.width, z.height) * 0.22));
          const sizeLabel = `${(z.width / 100).toFixed(1)}×${(z.height / 100).toFixed(1)}m`;

          return (
            <g
              key={z.id ?? idx}
              className={`setup-zone${isSel ? " sel" : ""}`}
              onPointerDown={(e) => startDrag(e, idx, z, "move")}
              onClick={(e) => {
                e.stopPropagation();
                setSelected(idx);
              }}
              style={{ cursor: dragging?.idx === idx && dragging.mode === "move" ? "grabbing" : "grab" }}
            >
              <rect
                x={rx}
                y={ry}
                width={z.width}
                height={z.height}
                rx={isDoor ? 3 : 6}
                fill={color}
                fillOpacity={isDoor ? 0.85 : isSel ? 0.32 : 0.2}
                stroke={color}
                strokeWidth={isSel ? 3 : 2}
              />
              {/* 监护床画一个枕头示意 */}
              {isBed && (
                z.height >= z.width ? (
                  <rect x={rx + z.width * 0.14} y={ry + 10} width={z.width * 0.72} height={Math.min(26, z.height * 0.16)} rx={5} fill="#fff" fillOpacity={0.85} stroke={color} strokeWidth={1.5} />
                ) : (
                  <rect x={rx + 10} y={ry + z.height * 0.14} width={Math.min(26, z.width * 0.16)} height={z.height * 0.72} rx={5} fill="#fff" fillOpacity={0.85} stroke={color} strokeWidth={1.5} />
                )
              )}
              <text
                x={rx + z.width / 2}
                y={ry + z.height / 2 + (isDoor ? 4 : isSel && z.height >= 55 ? -2 : 5)}
                textAnchor="middle"
                fontSize={isDoor ? 12 : fontSize}
                fontWeight={600}
                fill={isDoor ? "#fff" : "#1B1D2E"}
                pointerEvents="none"
              >
                {label}
              </text>
              {isSel && !isDoor && z.height >= 55 && (
                <text
                  x={rx + z.width / 2}
                  y={ry + z.height / 2 + 16}
                  textAnchor="middle"
                  fontSize={12}
                  fill="#3B4FD8"
                  fontWeight={500}
                  pointerEvents="none"
                >
                  {sizeLabel}
                </text>
              )}

              {/* 选中时的 8 向拖曳缩放手柄 */}
              {isSel &&
                HANDLES.map((h) => (
                  <rect
                    key={h.dir}
                    x={rx + z.width * h.fx - handleR}
                    y={ry + z.height * h.fy - handleR}
                    width={handleR * 2}
                    height={handleR * 2}
                    rx={2}
                    fill="#fff"
                    stroke="#3B4FD8"
                    strokeWidth={2}
                    style={{ cursor: h.cursor }}
                    onPointerDown={(e) => startDrag(e, idx, z, "resize", h.dir)}
                    onClick={(e) => e.stopPropagation()}
                  />
                ))}
            </g>
          );
        })}

        {/* 雷达图标与探测朝向 */}
        <g transform={`translate(${radar.x}, ${radar.y})`} pointerEvents="none">
          <g transform={`rotate(${arrowAngle})`}>
            <path d="M 10 -12 L 42 -26 A 48 48 0 0 1 42 26 L 10 12 Z" fill="#3B4FD8" fillOpacity={0.18} />
            <path d="M 14 0 L 30 0 M 24 -6 L 31 0 L 24 6" fill="none" stroke="#3B4FD8" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <circle r={15} fill="#3B4FD8" stroke="#fff" strokeWidth={3} />
          <circle r={5} fill="#fff" />
        </g>
      </svg>

      {/* 选中区域的快捷编辑条（改名 / 空间类型 / 精确宽高 / 旋转 / 删除） */}
      {selZone && selected !== undefined && (
        <div className="setup-zone-bar">
          <span className="setup-zone-bar-tag" style={{ background: ZONE_COLOR[selZone.type] ?? "#5B6078" }} />
          <Input
            size="small"
            style={{ width: 108 }}
            value={selZone.text ?? ""}
            placeholder={ZONE_TYPE[selZone.type]}
            onChange={(e) => updateZone(selected, { text: e.target.value })}
          />
          {selZone.type === 6 && (
            <Select
              size="small"
              allowClear
              style={{ width: 96 }}
              placeholder="空间类型"
              value={selZone.spaceType}
              options={SPACE_OPTIONS}
              onChange={(v) => updateZone(selected, { spaceType: v })}
            />
          )}
          <span className="setup-zone-dim">
            <span className="muted small">宽</span>
            <InputNumber
              size="small"
              min={selZone.type === 4 ? 0.1 : 0.2}
              max={Number((limitFor(selZone.type).width / 100).toFixed(1))}
              step={0.1}
              style={{ width: 62 }}
              value={Number((selZone.width / 100).toFixed(1))}
              onChange={(v) => resizeSelectedByMeter("width", v)}
            />
            <span className="muted small">× 长</span>
            <InputNumber
              size="small"
              min={selZone.type === 4 ? 0.1 : 0.2}
              max={Number((limitFor(selZone.type).height / 100).toFixed(1))}
              step={0.1}
              style={{ width: 62 }}
              value={Number((selZone.height / 100).toFixed(1))}
              onChange={(v) => resizeSelectedByMeter("height", v)}
            />
            <span className="muted small">m</span>
          </span>
          <span className="grow" />
          <Tooltip title="横竖旋转">
            <Button size="small" icon={<RotateRightOutlined />} onClick={rotateSelected} />
          </Tooltip>
          <Tooltip title="删除该区域">
            <Button size="small" danger icon={<DeleteOutlined />} onClick={deleteSelected} />
          </Tooltip>
        </div>
      )}

      <div className={`setup-canvas-status ${errors.length ? "err" : warns.length ? "warn" : "ok"}`}>
        {errors.length ? (
          <>
            <ExclamationCircleFilled />
            <span>{errors[0]!.text}（请拖动或缩小区域至不重叠且在虚线框内）</span>
          </>
        ) : warns.length ? (
          <>
            <ExclamationCircleFilled />
            <span>{warns[0]!.text}</span>
          </>
        ) : (
          <>
            <CheckCircleFilled />
            <span>
              布局校验通过 · 共 {zones.length} 个区域{showSupervision ? ` · 监护区固定为${top ? "雷达正下方 3×3m" : "雷达正前方 2×2m"}` : ""}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Plus, RotateCcw, RotateCw, Trash2 } from "lucide-react";
import {
  boundRect,
  containerRect,
  facingOf,
  findZoneConflicts,
  modeOf,
  mountOf,
  radarInRoom,
  resolveMoveRect,
  resolveResizeRect,
  supervisionSize,
  validate,
  ZONE_COLOR,
  ZONE_TYPE,
  zonesOf,
  type QlConfig,
  type QlRect,
  type QlZone,
  type ZoneConflict,
} from "@radar/setup/rooms/qinglan";
import {
  ADD_ZONE_TEMPLATES,
  bedAllowedRect,
  fixedSupervision,
  fixedSupervisionRect,
  tryCreateZoneForConfig,
} from "@radar/setup/setup/presets";

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const snap10 = (v: number) => Math.round(v / 10) * 10;

type Corner = "nw" | "ne" | "se" | "sw";

interface DragState {
  mode: "move" | "resize";
  corner?: Corner;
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

interface CollisionState {
  message: string;
  zoneIndices: number[];
  supervision: boolean;
}

function conflictState(conflicts: ZoneConflict[], action?: string): CollisionState {
  const names = Array.from(new Set(conflicts.map((c) => `「${c.label}」`))).join("、");
  return {
    message: action ? `${action}后会与${names}重合，已阻止` : `不能与${names}重合`,
    zoneIndices: conflicts.flatMap((c) => (c.kind === "zone" && c.zoneIndex !== undefined ? [c.zoneIndex] : [])),
    supervision: conflicts.some((c) => c.kind === "supervision"),
  };
}

export function TouchRoomCanvas({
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
  const dragMovedRef = useRef(false);
  const lastValidRef = useRef<QlRect | null>(null);
  const startedOverlappingRef = useRef(false);
  const flashTimerRef = useRef<number | null>(null);
  const [selected, setSelected] = useState<number>();
  const [dragging, setDragging] = useState<DragState>();
  const [addOpen, setAddOpen] = useState(false);
  const [collision, setCollision] = useState<CollisionState | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  function clearCollisionFlash() {
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
  }

  function flashCollision(next: CollisionState) {
    clearCollisionFlash();
    setCollision(next);
    flashTimerRef.current = window.setTimeout(() => {
      setCollision(null);
      flashTimerRef.current = null;
    }, 2200);
  }

  const roomW = Math.max(150, Math.round(roomWidthM * 100));
  const roomH = Math.max(150, Math.round(roomLongM * 100));
  const pad = 42;
  const vbW = roomW + pad * 2;
  const vbH = roomH + pad * 2;

  const normalized = useMemo<QlConfig>(() => ({ ...config, supervision: fixedSupervision(config) }), [config]);
  const container = containerRect(normalized);
  const bound = boundRect(normalized);
  const radar = radarInRoom(normalized);
  const sup = fixedSupervisionRect(normalized);
  const supM = supervisionSize(normalized) / 100;
  const zones = zonesOf(normalized);
  const isBedCare = modeOf(normalized) === 15;

  const issues = useMemo(() => validate(normalized), [normalized]);
  const errors = issues.filter((i) => i.level === "error");
  const warns = issues.filter((i) => i.level === "warn");

  const selZone = selected !== undefined ? zones[selected] : undefined;
  const hasBed = zones.some((z) => z.type === 5);

  function limitFor(type: number): QlRect {
    if (type === 5) return bedAllowedRect(normalized);
    if (type === 3) return { x: 0, y: 0, width: roomW, height: roomH };
    return bound;
  }

  function commit(nextRanges: QlZone[]) {
    onChange({
      ...normalized,
      supervision: fixedSupervision(normalized),
      ranges: nextRanges.map((z, i) => ({ ...z, index: i })),
    });
  }

  function startDrag(e: React.PointerEvent, idx: number, z: QlZone, mode: "move" | "resize", corner?: Corner) {
    if (!svgRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const rect = svgRef.current.getBoundingClientRect();
    const scale = Math.min(rect.width / vbW, rect.height / vbH) || 1;
    const origRect: QlRect = {
      x: container.x + z.x,
      y: container.y + z.y,
      width: z.width,
      height: z.height,
    };
    const origConflicts = findZoneConflicts(normalized, origRect, z.type, idx);
    startedOverlappingRef.current = origConflicts.length > 0;
    lastValidRef.current = origRect;
    clearCollisionFlash();
    setCollision(null);
    dragMovedRef.current = false;
    setSelected(idx);
    setDragging({
      mode,
      corner,
      idx,
      startX: e.clientX,
      startY: e.clientY,
      origRx: origRect.x,
      origRy: origRect.y,
      origW: z.width,
      origH: z.height,
      type: z.type,
      scale,
    });
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!dragging) return;
    if (!dragMovedRef.current) {
      if (Math.hypot(e.clientX - dragging.startX, e.clientY - dragging.startY) < 6) {
        return;
      }
      dragMovedRef.current = true;
    }
    const dx = (e.clientX - dragging.startX) / dragging.scale;
    const dy = (e.clientY - dragging.startY) / dragging.scale;
    const lim = limitFor(dragging.type);

    let rx = dragging.origRx;
    let ry = dragging.origRy;
    let w = dragging.origW;
    let h = dragging.origH;

    if (dragging.mode === "move") {
      rx = snap10(dragging.origRx + dx);
      ry = snap10(dragging.origRy + dy);
      if (dragging.type === 4) {
        // 门拖动时按中心点到四条边界墙的距离吸附并转向，避免全宽水平门在边缘误翻转为竖门
        const cx = rx + w / 2;
        const cy = ry + h / 2;
        const dTop = Math.abs(cy - bound.y);
        const dBot = Math.abs(cy - (bound.y + bound.height));
        const dLeft = Math.abs(cx - bound.x);
        const dRight = Math.abs(cx - (bound.x + bound.width));
        const min = Math.min(dTop, dBot, dLeft, dRight);
        const len = Math.max(w, h);
        const thick = clamp(Math.min(w, h), 20, 40);
        if (min === dTop || min === dBot) {
          w = Math.min(len, bound.width);
          h = thick;
          rx = snap10(clamp(cx - w / 2, bound.x, bound.x + bound.width - w));
          ry = min === dTop ? bound.y : bound.y + bound.height - h;
        } else {
          w = thick;
          h = Math.min(len, bound.height);
          rx = min === dLeft ? bound.x : bound.x + bound.width - w;
          ry = snap10(clamp(cy - h / 2, bound.y, bound.y + bound.height - h));
        }
      } else {
        rx = snap10(clamp(rx, lim.x, lim.x + lim.width - w));
        ry = snap10(clamp(ry, lim.y, lim.y + lim.height - h));
      }
    } else if (dragging.corner) {
      const minSize = 20;
      const c = dragging.corner;
      if (c === "se" || c === "ne") w = snap10(clamp(dragging.origW + dx, minSize, lim.x + lim.width - dragging.origRx));
      if (c === "sw" || c === "nw") {
        const right = dragging.origRx + dragging.origW;
        rx = snap10(clamp(dragging.origRx + dx, lim.x, right - minSize));
        w = right - rx;
      }
      if (c === "se" || c === "sw") h = snap10(clamp(dragging.origH + dy, minSize, lim.y + lim.height - dragging.origRy));
      if (c === "ne" || c === "nw") {
        const bot = dragging.origRy + dragging.origH;
        ry = snap10(clamp(dragging.origRy + dy, lim.y, bot - minSize));
        h = bot - ry;
      }
    }

    const targetRect: QlRect = { x: rx, y: ry, width: w, height: h };
    const currentZone = zones[dragging.idx];
    const currentRect: QlRect =
      lastValidRef.current ??
      (currentZone
        ? { x: container.x + currentZone.x, y: container.y + currentZone.y, width: currentZone.width, height: currentZone.height }
        : targetRect);

    let finalRect = targetRect;
    if (startedOverlappingRef.current) {
      // 旧数据本身已有重合时，先允许拖出重合区；一旦脱离重合立即开启防碰撞
      const conflicts = findZoneConflicts(normalized, targetRect, dragging.type, dragging.idx);
      if (conflicts.length === 0) {
        startedOverlappingRef.current = false;
        lastValidRef.current = targetRect;
        setCollision(null);
      } else {
        setCollision(conflictState(conflicts));
      }
    } else {
      const resolved =
        dragging.mode === "move"
          ? resolveMoveRect(normalized, dragging.idx, dragging.type, currentRect, targetRect)
          : resolveResizeRect(normalized, dragging.idx, dragging.type, currentRect, targetRect);
      finalRect = resolved.rect;
      lastValidRef.current = finalRect;
      setCollision(resolved.conflicts.length > 0 ? conflictState(resolved.conflicts) : null);
    }

    commit(
      zones.map((z, i) =>
        i === dragging.idx
          ? { ...z, x: finalRect.x - container.x, y: finalRect.y - container.y, width: finalRect.width, height: finalRect.height }
          : z,
      ),
    );
  }

  function endDrag() {
    dragMovedRef.current = false;
    lastValidRef.current = null;
    startedOverlappingRef.current = false;
    setDragging(undefined);
    if (collision && flashTimerRef.current === null) {
      setCollision(null);
    }
  }

  function rotateSelected() {
    if (selected === undefined || !selZone) return;
    const lim = limitFor(selZone.type);
    const rx = container.x + selZone.x;
    const ry = container.y + selZone.y;
    const nw = snap10(Math.min(selZone.height, lim.width));
    const nh = snap10(Math.min(selZone.width, lim.height));
    const cx = rx + selZone.width / 2;
    const cy = ry + selZone.height / 2;
    const nrx = snap10(clamp(cx - nw / 2, lim.x, lim.x + lim.width - nw));
    const nry = snap10(clamp(cy - nh / 2, lim.y, lim.y + lim.height - nh));
    const target: QlRect = { x: nrx, y: nry, width: nw, height: nh };
    const conflicts = findZoneConflicts(normalized, target, selZone.type, selected);
    if (conflicts.length > 0) {
      flashCollision(conflictState(conflicts, "旋转"));
      return;
    }
    clearCollisionFlash();
    setCollision(null);
    commit(
      zones.map((z, i) =>
        i === selected ? { ...z, x: nrx - container.x, y: nry - container.y, width: nw, height: nh } : z,
      ),
    );
  }

  function resizeSelected(dw: number, dh: number) {
    if (selected === undefined || !selZone) return;
    const lim = limitFor(selZone.type);
    const rx = container.x + selZone.x;
    const ry = container.y + selZone.y;
    const nw = snap10(clamp(selZone.width + dw, 20, lim.width));
    const nh = snap10(clamp(selZone.height + dh, 20, lim.height));
    const nrx = snap10(clamp(rx, lim.x, lim.x + lim.width - nw));
    const nry = snap10(clamp(ry, lim.y, lim.y + lim.height - nh));
    const target: QlRect = { x: nrx, y: nry, width: nw, height: nh };
    const currConflicts = findZoneConflicts(normalized, { x: rx, y: ry, width: selZone.width, height: selZone.height }, selZone.type, selected);
    const conflicts = findZoneConflicts(normalized, target, selZone.type, selected);
    if (conflicts.length > 0 && currConflicts.length === 0) {
      flashCollision(conflictState(conflicts, "调整尺寸"));
      return;
    }
    clearCollisionFlash();
    setCollision(null);
    commit(
      zones.map((z, i) =>
        i === selected ? { ...z, x: nrx - container.x, y: nry - container.y, width: nw, height: nh } : z,
      ),
    );
  }

  function deleteSelected() {
    if (selected === undefined) return;
    clearCollisionFlash();
    setCollision(null);
    commit(zones.filter((_, i) => i !== selected));
    setSelected(undefined);
  }

  function addZone(key: string) {
    const tpl = ADD_ZONE_TEMPLATES.find((t) => t.key === key);
    if (!tpl || zones.length >= 16) return;
    if (tpl.type === 5 && hasBed) return;
    const z = tryCreateZoneForConfig(normalized, tpl);
    if (!z) {
      flashCollision({
        message: `当前空间不足，无法在不重合的情况下添加「${tpl.text}」`,
        zoneIndices: [],
        supervision: tpl.type === 2 && isBedCare,
      });
      return;
    }
    clearCollisionFlash();
    setCollision(null);
    const next = [...zones, z];
    commit(next);
    setSelected(next.length - 1);
    setAddOpen(false);
  }

  const mount = mountOf(normalized);
  const f = facingOf(normalized);
  const arrowPoints = (() => {
    const s = 14;
    if (mount === 1) {
      if (f === 1) return `${radar.x},${radar.y + s} ${radar.x - 8},${radar.y} ${radar.x + 8},${radar.y}`;
      if (f === 2) return `${radar.x - s},${radar.y} ${radar.x},${radar.y - 8} ${radar.x},${radar.y + 8}`;
      if (f === 3) return `${radar.x},${radar.y - s} ${radar.x - 8},${radar.y} ${radar.x + 8},${radar.y}`;
      return `${radar.x + s},${radar.y} ${radar.x},${radar.y - 8} ${radar.x},${radar.y + 8}`;
    }
    if (f === 1) return `${radar.x},${radar.y - s} ${radar.x - 7},${radar.y} ${radar.x + 7},${radar.y}`;
    if (f === 2) return `${radar.x + s},${radar.y} ${radar.x},${radar.y - 7} ${radar.x},${radar.y + 7}`;
    if (f === 3) return `${radar.x},${radar.y + s} ${radar.x - 7},${radar.y} ${radar.x + 7},${radar.y}`;
    return `${radar.x - s},${radar.y} ${radar.x},${radar.y - 7} ${radar.x},${radar.y + 7}`;
  })();

  const handleR = Math.max(12, Math.round(Math.max(vbW, vbH) * 0.028));

  return (
    <div>
      <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
        <div className="m-row" style={{ gap: 6 }}>
          <span className="small muted">
            {isBedCare ? "单指拖动区域，监护床限监护区内" : "单指拖动区域，当前为跌倒检测模式"}
          </span>
        </div>
        <div className="m-row" style={{ gap: 6 }}>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => setAddOpen((v) => !v)}>
            <Plus size={14} /> 添加
          </button>
          <button type="button" className="m-btn m-btn-sm" onClick={onReset}>
            <RotateCcw size={14} /> 重置
          </button>
        </div>
      </div>

      {addOpen && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
          {ADD_ZONE_TEMPLATES.map((t) => {
            const disabled = zones.length >= 16 || (t.type === 5 && (hasBed || !isBedCare));
            return (
              <button
                key={t.key}
                type="button"
                disabled={disabled}
                className="m-btn m-btn-sm"
                onClick={() => addZone(t.key)}
              >
                {t.text}
              </button>
            );
          })}
        </div>
      )}

      <div className="m-canvas-wrap">
        <svg
          ref={svgRef}
          viewBox={`${-pad} ${-pad} ${vbW} ${vbH}`}
          className="m-canvas-svg"
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerDown={() => setSelected(undefined)}
        >
          {/* 房间外框 */}
          <rect x={0} y={0} width={roomW} height={roomH} fill="var(--md-surface-card)" stroke="var(--md-on-surface)" strokeWidth={4} rx={4} />
          <text x={roomW / 2} y={-14} textAnchor="middle" fontSize={18} fill="var(--md-on-surface-variant)" fontWeight={600}>
            宽 {roomWidthM.toFixed(1)} m
          </text>
          <text
            x={-16}
            y={roomH / 2}
            textAnchor="middle"
            fontSize={18}
            fill="var(--md-on-surface-variant)"
            fontWeight={600}
            transform={`rotate(-90 -16 ${roomH / 2})`}
          >
            长 {roomLongM.toFixed(1)} m
          </text>

          {/* 监测边界 */}
          <rect
            x={bound.x}
            y={bound.y}
            width={bound.width}
            height={bound.height}
            fill="rgba(14,116,144,0.03)"
            stroke="var(--rc-primary)"
            strokeWidth={2}
            strokeDasharray="10 6"
          />

          {/* 固定监护区（仅床位监护模式显示） */}
          {isBedCare && (
            <>
              <rect
                x={sup.x}
                y={sup.y}
                width={sup.width}
                height={sup.height}
                fill={collision?.supervision ? "rgba(229,72,77,0.16)" : "rgba(229,72,77,0.06)"}
                stroke="#E5484D"
                strokeWidth={collision?.supervision ? 4 : 2}
                strokeDasharray="7 5"
              />
              <text x={sup.x + 6} y={sup.y + 18} fontSize={14} fill="#C92A2A" fontWeight={600}>
                固定监护区 {supM}×{supM}m
              </text>
            </>
          )}

          {/* 区域矩形 */}
          {zones.map((z, idx) => {
            const rx = container.x + z.x;
            const ry = container.y + z.y;
            const isSel = selected === idx;
            const isConflict = collision?.zoneIndices.includes(idx) ?? false;
            const color = ZONE_COLOR[z.type] ?? "#64748b";
            return (
              <g
                key={z.id ?? idx}
                style={{ cursor: "grab" }}
                onPointerDown={(e) => startDrag(e, idx, z, "move")}
                onClick={(e) => e.stopPropagation()}
              >
                <rect
                  x={rx}
                  y={ry}
                  width={z.width}
                  height={z.height}
                  fill={isConflict ? "rgba(229,72,77,0.28)" : `${color}45`}
                  stroke={isConflict ? "#E5484D" : isSel ? "var(--rc-navy)" : color}
                  strokeWidth={isConflict ? 4 : isSel ? 4 : 2}
                  strokeDasharray={isConflict ? "8 5" : undefined}
                  rx={4}
                />
                <text
                  x={rx + z.width / 2}
                  y={ry + z.height / 2 + 5}
                  textAnchor="middle"
                  fontSize={Math.max(14, Math.min(22, Math.min(z.width, z.height) * 0.28))}
                  fill="var(--rc-text)"
                  fontWeight={700}
                  pointerEvents="none"
                >
                  {z.text || ZONE_TYPE[z.type] || `区域${idx}`}
                </text>
                {isSel &&
                  (["nw", "ne", "se", "sw"] as Corner[]).map((c) => {
                    const hx = c === "nw" || c === "sw" ? rx : rx + z.width;
                    const hy = c === "nw" || c === "ne" ? ry : ry + z.height;
                    return (
                      <circle
                        key={c}
                        cx={hx}
                        cy={hy}
                        r={handleR}
                        fill="#FFFFFF"
                        stroke="var(--rc-primary)"
                        strokeWidth={4}
                        onPointerDown={(e) => startDrag(e, idx, z, "resize", c)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    );
                  })}
              </g>
            );
          })}

          {/* 雷达图标与朝向箭头 */}
          <g pointerEvents="none">
            <circle cx={radar.x} cy={radar.y} r={14} fill="var(--rc-navy)" stroke="#FFFFFF" strokeWidth={3} />
            <polygon points={arrowPoints} fill="var(--rc-accent)" />
          </g>
        </svg>
      </div>

      {/* 固定高度微调栏容器：选中区域时画布绝不上下跳动，杜绝误触「旋转」 */}
      <div
        className="m-card"
        style={{
          marginTop: 10,
          marginBottom: 8,
          background: "var(--rc-subtle-bg)",
          border: "none",
          padding: 10,
          minHeight: 112,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
        }}
      >
        {selZone && selected !== undefined ? (
          <>
            <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <b style={{ fontSize: 13 }}>
                {selZone.text || ZONE_TYPE[selZone.type]}（{(selZone.width / 100).toFixed(1)}×{(selZone.height / 100).toFixed(1)}m）
              </b>
              <div className="m-row" style={{ gap: 6 }}>
                <button type="button" className="m-btn m-btn-sm" onClick={rotateSelected}>
                  <RotateCw size={14} /> 旋转
                </button>
                <button type="button" className="m-btn m-btn-danger m-btn-sm" onClick={deleteSelected}>
                  <Trash2 size={14} /> 删除
                </button>
              </div>
            </div>
            <div className="m-grid-2">
              <div className="m-stepper">
                <div className="m-stepper-label">宽（cm）</div>
                <div className="m-stepper-box">
                  <button type="button" onClick={() => resizeSelected(-10, 0)}>−</button>
                  <span>{selZone.width}</span>
                  <button type="button" onClick={() => resizeSelected(10, 0)}>+</button>
                </div>
              </div>
              <div className="m-stepper">
                <div className="m-stepper-label">长（cm）</div>
                <div className="m-stepper-box">
                  <button type="button" onClick={() => resizeSelected(0, -10)}>−</button>
                  <span>{selZone.height}</span>
                  <button type="button" onClick={() => resizeSelected(0, 10)}>+</button>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="small muted" style={{ textAlign: "center" }}>
            点击上方任意区域可调整尺寸、旋转或删除
          </div>
        )}
      </div>

      {/* 校验状态 */}
      <div style={{ marginTop: 8 }}>
        {collision ? (
          <div className="m-err-banner" style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 0 }}>
            <AlertTriangle size={15} /> {collision.message}
          </div>
        ) : errors.length > 0 ? (
          <div className="m-err-banner" style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 0 }}>
            <AlertTriangle size={15} /> {errors[0].text}
          </div>
        ) : warns.length > 0 ? (
          <div className="m-warn-banner" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <AlertTriangle size={15} /> {warns[0].text}
          </div>
        ) : (
          <div className="m-info-banner" style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--rc-online-bg)", color: "var(--rc-online-fg)" }}>
            <CheckCircle2 size={15} /> 区域布置校验通过（共 {zones.length} 个区域，可直接下发）
          </div>
        )}
      </div>
    </div>
  );
}

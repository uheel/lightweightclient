import type { BedRow } from "../api/space";
import type { Tally } from "./model";

export const occupied = (b: BedRow) => b.bedStatus === 2 || !!b.realName;

/** 顶部面包屑：前面几级可以点回去 */
export function Crumbs({ items }: { items: { label: string; onClick: () => void }[] }) {
  return (
    <>
      {items.map((x, i) => (
        <button key={i} className="space-crumb" onClick={x.onClick}>
          {x.label} ›
        </button>
      ))}
    </>
  );
}

/** 入住进度条：已住 / 床位 */
export function Occupancy({ t }: { t: Tally }) {
  const pct = t.beds ? Math.round((t.occupied.length / t.beds) * 100) : 0;
  return (
    <span className="space-occ" title={`${t.occupied.length} / ${t.beds} 床已入住`}>
      <span className="space-occ-bar">
        <i style={{ width: `${pct}%` }} />
      </span>
      <span className="muted small">{t.beds ? `入住 ${t.occupied.length}/${t.beds}` : "没有床位"}</span>
    </span>
  );
}

/** 楼栋卡片上的示意图：按楼层数画几层窗户（最多 8 层） */
export function BuildingArt({ floors }: { floors: number }) {
  const n = Math.max(1, Math.min(floors, 8));
  const h = 9;
  const top = 80 - n * h;
  return (
    <svg className="space-art" viewBox="0 0 160 84" aria-hidden="true">
      <rect x="48" y={top - 6} width="64" height={n * h + 6} rx="3" />
      {Array.from({ length: n }, (_, i) =>
        [0, 1, 2, 3].map((j) => <rect key={`${i}-${j}`} className="win" x={55 + j * 14} y={top + i * h} width="8" height="5" rx="1" />),
      )}
      <line x1="24" x2="136" y1="80" y2="80" />
    </svg>
  );
}

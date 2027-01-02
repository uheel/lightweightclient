import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import type { Room } from "@radar/setup/api/room";
import type { Building, Floor } from "@radar/setup/api/space";
import { BottomSheet } from "./BottomSheet";

/**
 * 移动端房间选择器：
 * - 跨全部楼栋/楼层实时搜索（解决之前被隐式锁死在单一楼层的问题）
 * - 支持楼栋 + 楼层胶囊快速筛选
 * - 按「楼栋 · 楼层」分组标题展示，每行只留简洁的房号和尺寸，彻底告别系统灰弹窗的长文换行
 */
export function RoomPickerSheet({
  open,
  onClose,
  buildings,
  floors,
  rooms,
  selectedRoomId,
  initialBuildingId,
  onSelect,
  onSwitchToNew,
}: {
  open: boolean;
  onClose: () => void;
  buildings: Building[];
  floors: Floor[];
  rooms: Room[];
  selectedRoomId?: string;
  initialBuildingId?: string;
  onSelect: (room: Room) => void;
  onSwitchToNew?: (suggestedName: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [bFilter, setBFilter] = useState<string>("all");
  const [fFilter, setFFilter] = useState<string>("all");
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    // 如果已有选中的房间，默认展示全部楼栋以便切换；若楼栋多则仍可一点筛选
    setBFilter(initialBuildingId && buildings.length > 1 ? "all" : "all");
    setFFilter("all");
  }, [open, initialBuildingId, buildings.length]);

  const floorOptions = useMemo(
    () => (bFilter === "all" ? [] : floors.filter((f) => f.buildingId === bFilter)),
    [floors, bFilter],
  );

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = rooms.filter((r) => {
      if (bFilter !== "all" && r.buildingId !== bFilter) return false;
      if (fFilter !== "all" && r.floorId !== fFilter) return false;
      if (!q) return true;
      return (
        r.roomName.toLowerCase().includes(q) ||
        (r.buildingName ?? "").toLowerCase().includes(q) ||
        (r.floorName ?? "").toLowerCase().includes(q)
      );
    });

    const groups = new Map<string, { title: string; items: Room[] }>();
    for (const r of filtered) {
      const title = [r.buildingName, r.floorName].filter(Boolean).join(" · ") || "未分组房间";
      const key = `${r.buildingId ?? ""}|${r.floorId ?? ""}|${title}`;
      let g = groups.get(key);
      if (!g) {
        g = { title, items: [] };
        groups.set(key, g);
      }
      g.items.push(r);
    }
    return [...groups.values()];
  }, [rooms, query, bFilter, fFilter]);

  const totalCount = grouped.reduce((acc, g) => acc + g.items.length, 0);

  const filterHeader = (
    <>
      <div className="m-org-search-wrap">
        <Search size={15} className="m-org-search-icon" />
        <input
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          className="m-input m-org-search-input"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (bodyRef.current) bodyRef.current.scrollTop = 0;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              inputRef.current?.blur();
            }
          }}
          placeholder="搜索房号、楼栋或楼层"
        />
        {query && (
          <button
            type="button"
            className="m-org-search-clear"
            aria-label="清空搜索"
            onClick={() => {
              setQuery("");
              if (bodyRef.current) bodyRef.current.scrollTop = 0;
              inputRef.current?.focus();
            }}
          >
            <X size={15} />
          </button>
        )}
      </div>

      {buildings.length > 1 && (
        <div className="m-filter-row" style={{ marginTop: 8 }}>
          <button
            type="button"
            className={`m-filter-pill${bFilter === "all" ? " active" : ""}`}
            onClick={() => {
              setBFilter("all");
              setFFilter("all");
              if (bodyRef.current) bodyRef.current.scrollTop = 0;
            }}
          >
            全部楼栋
          </button>
          {buildings.map((b) => (
            <button
              key={b.id}
              type="button"
              className={`m-filter-pill${bFilter === b.id ? " active" : ""}`}
              onClick={() => {
                setBFilter(b.id);
                setFFilter("all");
                if (bodyRef.current) bodyRef.current.scrollTop = 0;
              }}
            >
              {b.buildingName}
            </button>
          ))}
        </div>
      )}

      {floorOptions.length > 1 && (
        <div className="m-filter-row" style={{ marginTop: 8 }}>
          <button
            type="button"
            className={`m-filter-pill${fFilter === "all" ? " active" : ""}`}
            style={{ padding: "4px 10px", fontSize: 11 }}
            onClick={() => {
              setFFilter("all");
              if (bodyRef.current) bodyRef.current.scrollTop = 0;
            }}
          >
            全部楼层
          </button>
          {floorOptions.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`m-filter-pill${fFilter === f.id ? " active" : ""}`}
              style={{ padding: "4px 10px", fontSize: 11 }}
              onClick={() => {
                setFFilter(f.id);
                if (bodyRef.current) bodyRef.current.scrollTop = 0;
              }}
            >
              {f.floorName}
            </button>
          ))}
        </div>
      )}
    </>
  );

  return (
    <BottomSheet
      open={open}
      title={`选择房间（${rooms.length}）`}
      onClose={onClose}
      zIndex={120}
      tall
      bodyRef={bodyRef}
      subHeader={filterHeader}
    >

      {totalCount === 0 ? (
        <div style={{ textAlign: "center", padding: "24px 8px" }}>
          <div className="small muted" style={{ marginBottom: 12 }}>
            没有找到匹配的房间
          </div>
          {onSwitchToNew && (
            <button
              type="button"
              className="m-btn m-btn-soft m-btn-sm"
              onClick={() => {
                onClose();
                onSwitchToNew(query.trim());
              }}
            >
              <Plus size={14} /> 新建「{query.trim() || "新房间"}」
            </button>
          )}
        </div>
      ) : (
        <div style={{ marginTop: 4 }}>
          {grouped.map((g) => (
            <div key={g.title}>
              <div className="m-picker-group-head">{g.title}</div>
              {g.items.map((r) => {
                const active = r.id === selectedRoomId;
                const sizeText =
                  r.roomWidth && r.roomLong ? `${Number(r.roomWidth).toFixed(1)}×${Number(r.roomLong).toFixed(1)}m` : undefined;
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={`m-picker-row${active ? " active" : ""}`}
                    onClick={() => {
                      onSelect(r);
                      onClose();
                    }}
                  >
                    <div className="m-picker-row-main">
                      <div className="m-picker-row-title">{r.roomName}</div>
                    </div>
                    <div className="m-row" style={{ gap: 6, flexShrink: 0 }}>
                      {sizeText && <span className="small muted mono">{sizeText}</span>}
                      {active && <Check size={17} color="var(--rc-primary)" />}
                    </div>
                  </button>
                );
              })}
            </div>
          ))}

          {onSwitchToNew && (
            <button
              type="button"
              className="m-btn m-btn-ghost m-btn-block m-btn-sm"
              style={{ marginTop: 10, color: "var(--rc-primary)" }}
              onClick={() => {
                onClose();
                onSwitchToNew(query.trim());
              }}
            >
              <Plus size={14} /> 没找到？切换到「一键新房」
            </button>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

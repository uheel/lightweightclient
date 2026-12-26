import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { CareRoom } from "../../care/roomModel";
import { RoomDetailCard } from "./RoomDetailCard";

const SUPPORTS_SCROLLEND = typeof window !== "undefined" && "onscrollend" in window;

function getSlideWidth(pager: HTMLDivElement): number {
  return pager.getBoundingClientRect().width || pager.clientWidth;
}

function getSlideOffsetLeft(pager: HTMLDivElement, index: number): number {
  const slide = pager.children[index] as HTMLElement | undefined;
  if (slide) {
    return Math.max(0, slide.getBoundingClientRect().left - pager.getBoundingClientRect().left + pager.scrollLeft);
  }
  return Math.max(0, index * getSlideWidth(pager));
}

/**
 * 在卡片滑动浏览期间保持房间顺序稳定，避免因实时在床/有人/无人状态变化导致卡片在手指下重排跳动；
 * 仅在切换机构、手动刷新或从列表重新进入（orderResetKey 变化）时按最新优先级重排。
 */
function useStableRoomOrder(rooms: CareRoom[], orderResetKey: string): CareRoom[] {
  const orderIdsRef = useRef<string[]>([]);
  const lastResetKeyRef = useRef(orderResetKey);

  return useMemo(() => {
    if (lastResetKeyRef.current !== orderResetKey || orderIdsRef.current.length === 0) {
      lastResetKeyRef.current = orderResetKey;
      orderIdsRef.current = rooms.map((r) => r.id);
      return rooms;
    }

    const byId = new Map<string, CareRoom>();
    for (const r of rooms) byId.set(r.id, r);

    const ordered: CareRoom[] = [];
    const seen = new Set<string>();
    for (const id of orderIdsRef.current) {
      const hit = byId.get(id);
      if (hit) {
        ordered.push(hit);
        seen.add(id);
      }
    }
    for (const r of rooms) {
      if (!seen.has(r.id)) {
        ordered.push(r);
        seen.add(r.id);
      }
    }

    if (
      ordered.length !== orderIdsRef.current.length ||
      ordered.some((r, i) => r.id !== orderIdsRef.current[i])
    ) {
      orderIdsRef.current = ordered.map((r) => r.id);
    }
    return ordered;
  }, [rooms, orderResetKey]);
}

/**
 * 版本 A 横向卡片滑动容器：
 * - 顶部横向房间胶囊与主滑动页双向联动
 * - 原生 CSS scroll-snap 实现 60fps 顺滑左右切房，单房内部独立纵向滚动互不冲突
 * - 仅当前激活页挂载重数据订阅（平面图轨迹、场景读写、睡眠报告），其余页轻量化渲染
 */
export function CareRoomPager({
  orgId,
  rooms,
  orderResetKey = orgId,
  activeRoomId,
  now,
  onSelectRoom,
  onOpenAlerts,
}: {
  orgId: string;
  rooms: CareRoom[];
  orderResetKey?: string;
  activeRoomId: string | undefined;
  now?: number;
  onSelectRoom: (roomId: string) => void;
  onOpenAlerts: () => void;
}) {
  const orderedRooms = useStableRoomOrder(rooms, orderResetKey);

  const pagerRef = useRef<HTMLDivElement>(null);
  const pillsRef = useRef<HTMLDivElement>(null);
  const pillRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const initializedRef = useRef(false);
  const draggingRef = useRef(false);
  const programmaticScrollRef = useRef(false);
  const scrollOriginatedIdRef = useRef<string | null>(null);
  const prevRoomIdRef = useRef<string | undefined>(undefined);
  const settleTimerRef = useRef<number | null>(null);
  const programmaticTimerRef = useRef<number | null>(null);

  const activeIndex = Math.max(
    0,
    orderedRooms.findIndex((r) => r.id === activeRoomId),
  );
  const currentRoom = orderedRooms[activeIndex];
  const currentRoomId = currentRoom?.id;

  const orderedRoomsRef = useRef(orderedRooms);
  orderedRoomsRef.current = orderedRooms;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const currentRoomIdRef = useRef(currentRoomId);
  currentRoomIdRef.current = currentRoomId;
  const onSelectRoomRef = useRef(onSelectRoom);
  onSelectRoomRef.current = onSelectRoom;

  function clearSettleTimer() {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }

  function clearProgrammaticTimer() {
    if (programmaticTimerRef.current !== null) {
      window.clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
  }

  function centerActivePill(roomId: string | undefined, instant: boolean) {
    if (!roomId) return;
    const strip = pillsRef.current;
    const pill = pillRefs.current[roomId];
    if (!strip || !pill) return;
    const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth);
    if (maxScroll <= 0) return;
    const stripRect = strip.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    const pillCenter = pillRect.left - stripRect.left + strip.scrollLeft + pillRect.width / 2;
    const targetLeft = Math.max(0, Math.min(maxScroll, pillCenter - stripRect.width / 2));
    if (Math.abs(strip.scrollLeft - targetLeft) <= 2) return;
    if (instant) {
      strip.scrollLeft = targetLeft;
    } else {
      strip.scrollTo({ left: targetLeft, behavior: "smooth" });
    }
  }

  function scrollPagerToIndex(index: number, instant: boolean) {
    const el = pagerRef.current;
    if (!el) return;
    const slideW = getSlideWidth(el);
    if (slideW <= 0) return;
    const targetLeft = getSlideOffsetLeft(el, index);
    if (Math.abs(el.scrollLeft - targetLeft) <= 2) return;

    clearSettleTimer();
    clearProgrammaticTimer();
    programmaticScrollRef.current = true;
    if (instant) {
      el.scrollLeft = targetLeft;
      programmaticTimerRef.current = window.setTimeout(() => {
        programmaticScrollRef.current = false;
        programmaticTimerRef.current = null;
      }, 150);
    } else {
      el.scrollTo({ left: targetLeft, behavior: "smooth" });
      programmaticTimerRef.current = window.setTimeout(() => {
        programmaticScrollRef.current = false;
        programmaticTimerRef.current = null;
      }, 700);
    }
  }

  // 仅在房间切换或索引漂移时同步滚动位置，绝不依赖每秒新建的 currentRoom 对象引用：
  // 1) 用户手动滑动触发的切换：原生 scroll-snap 已自然停稳，绝不二次调用 scrollTo 回拉，仅居中顶部胶囊；
  // 2) 首次挂载 / 同房重排锚定 / 跨多房跳转（>= 2 间）：直接瞬时到位；
  // 3) 点击相邻胶囊或告警跳转相邻房：平滑滚动到精确像素位置。
  useLayoutEffect(() => {
    const el = pagerRef.current;
    if (!el || !currentRoomId) return;
    const slideW = getSlideWidth(el);
    if (slideW <= 0) return;

    const isFirst = !initializedRef.current;
    const prevRoomId = prevRoomIdRef.current;
    initializedRef.current = true;
    prevRoomIdRef.current = currentRoomId;

    // 用户横向滑动停稳后回传的 activeRoomId：不再反向控制 pager，避免与原生 scroll-snap 互搏抖动
    if (scrollOriginatedIdRef.current === currentRoomId) {
      scrollOriginatedIdRef.current = null;
      centerActivePill(currentRoomId, false);
      return;
    }

    // 手指正在拖动时，绝不程序化抢占滚动位置
    if (draggingRef.current) {
      centerActivePill(currentRoomId, true);
      return;
    }

    const sameRoomIndexShift = !isFirst && prevRoomId === currentRoomId;
    const targetLeft = getSlideOffsetLeft(el, activeIndex);
    const diffPx = Math.abs(el.scrollLeft - targetLeft);
    const instant = isFirst || sameRoomIndexShift || diffPx > slideW * 1.5;

    if (diffPx > 2) {
      scrollPagerToIndex(activeIndex, instant);
    }
    centerActivePill(currentRoomId, instant);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, currentRoomId]);

  // 绑定原生被动触控、scrollend 与容器宽度变化监听，彻底避免拖动中提前触发状态切换
  useEffect(() => {
    const el = pagerRef.current;
    if (!el) return;

    const syncFromScroll = () => {
      clearSettleTimer();
      if (draggingRef.current) return;

      if (programmaticScrollRef.current) {
        programmaticScrollRef.current = false;
        clearProgrammaticTimer();
        return;
      }

      const slideW = getSlideWidth(el);
      const list = orderedRoomsRef.current;
      if (slideW <= 0 || !list.length) return;

      const idx = Math.max(0, Math.min(list.length - 1, Math.round(el.scrollLeft / slideW)));
      const hit = list[idx];
      if (hit && hit.id !== currentRoomIdRef.current) {
        scrollOriginatedIdRef.current = hit.id;
        onSelectRoomRef.current(hit.id);
      }
    };

    const handleTouchStart = () => {
      draggingRef.current = true;
      programmaticScrollRef.current = false;
      clearProgrammaticTimer();
      clearSettleTimer();
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length > 0) return;
      draggingRef.current = false;
      clearSettleTimer();
      // 若用户拖到目标页停住后再抬手（无惯性滚动事件），160ms 后兜底同步；
      // 若抬手后有惯性/吸附动画，后续 scroll 事件会自动延后该定时器直到 scrollend。
      settleTimerRef.current = window.setTimeout(syncFromScroll, 160);
    };

    const handleScroll = () => {
      if (draggingRef.current || programmaticScrollRef.current) return;
      clearSettleTimer();
      const delay = SUPPORTS_SCROLLEND ? 400 : 150;
      settleTimerRef.current = window.setTimeout(syncFromScroll, delay);
    };

    const handleScrollEnd = () => {
      if (draggingRef.current) return;
      syncFromScroll();
    };

    el.addEventListener("touchstart", handleTouchStart, { passive: true });
    el.addEventListener("touchend", handleTouchEnd, { passive: true });
    el.addEventListener("touchcancel", handleTouchEnd, { passive: true });
    el.addEventListener("scroll", handleScroll, { passive: true });
    if (SUPPORTS_SCROLLEND) {
      el.addEventListener("scrollend", handleScrollEnd, { passive: true });
    }

    let lastWidth = getSlideWidth(el);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        const nextWidth = getSlideWidth(el);
        if (nextWidth > 0 && Math.abs(nextWidth - lastWidth) > 0.5) {
          lastWidth = nextWidth;
          if (!draggingRef.current && initializedRef.current) {
            scrollPagerToIndex(activeIndexRef.current, true);
          }
        }
      });
      ro.observe(el);
    }

    return () => {
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("touchend", handleTouchEnd);
      el.removeEventListener("touchcancel", handleTouchEnd);
      el.removeEventListener("scroll", handleScroll);
      if (SUPPORTS_SCROLLEND) {
        el.removeEventListener("scrollend", handleScrollEnd);
      }
      ro?.disconnect();
      clearSettleTimer();
      clearProgrammaticTimer();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handlePillClick(roomId: string, idx: number) {
    scrollOriginatedIdRef.current = null;
    if (roomId === currentRoomId) {
      if (!draggingRef.current) {
        scrollPagerToIndex(idx, false);
        centerActivePill(roomId, false);
      }
      return;
    }
    onSelectRoom(roomId);
  }

  return (
    <div className="m-care-pager-wrap">
      {/* 顶部快速切房胶囊条（多房间时显示） */}
      {orderedRooms.length > 1 && (
        <div className="m-care-pills-bar">
          <div ref={pillsRef} className="m-care-pills" role="tablist" aria-label="切换房间">
            {orderedRooms.map((r, idx) => {
              const selected = currentRoomId === r.id;
              return (
                <button
                  key={r.id}
                  ref={(node) => {
                    pillRefs.current[r.id] = node;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`m-care-pill${selected ? " active" : ""}${r.isAlarm ? " alarm" : ""}`}
                  onClick={() => handlePillClick(r.id, idx)}
                >
                  <i className={`m-care-pill-dot ${r.badgeCls}`} />
                  <span>{r.roomName}</span>
                </button>
              );
            })}
          </div>
          <span className="m-care-pager-idx">
            {activeIndex + 1}/{orderedRooms.length}
          </span>
        </div>
      )}

      {/* 横向 Scroll-Snap 单房画卷 */}
      <div ref={pagerRef} className="m-care-pager">
        {orderedRooms.map((r, idx) => {
          const isActive = idx === activeIndex;
          const isNear = Math.abs(idx - activeIndex) <= 1;
          return (
            <div key={r.id} className="m-care-slide">
              {isNear ? (
                <RoomDetailCard
                  orgId={orgId}
                  room={r}
                  active={isActive}
                  now={now}
                  onOpenAlerts={onOpenAlerts}
                />
              ) : (
                <div className="m-care-room-page">
                  <article className="m-care-hero">
                    <div className="m-care-hero-head">
                      <div className="m-care-hero-meta">
                        <h2>{r.roomName}</h2>
                        {r.placeText && <div className="m-care-hero-sub">{r.placeText}</div>}
                      </div>
                      <span className={`m-care-badge ${r.badgeCls}`}>{r.badgeText}</span>
                    </div>
                  </article>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

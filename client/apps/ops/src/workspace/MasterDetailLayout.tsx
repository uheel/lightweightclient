import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Button, Empty, Spin } from "antd";
import { MenuFoldOutlined, MenuUnfoldOutlined } from "@ant-design/icons";
import { readNumber, writeString } from "./storage";

export interface VirtualListConfig<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  renderItem: (item: T, index: number) => ReactNode;
  /** 单行固定高度（px），默认 53（与 .dev-row 两行排版一致） */
  itemHeight?: number;
  /** 上下缓冲区行数，默认 8 */
  overscan?: number;
  /** 超过该条数自动启用虚拟滚动，默认 80（小列表保持原样以支持拖拽等交互） */
  threshold?: number;
  /** 虚拟列表顶部的固定前置项（如“全部用户”行） */
  prefix?: ReactNode;
  prefixHeight?: number;
}

export interface MasterDetailLayoutProps<T = unknown> {
  /** 持久化左侧列表宽度的 localStorage 键名 */
  storageKey: string;
  defaultWidth?: number;
  minWidth?: number;
  maxWidth?: number;
  /** 可选受控收起状态（如设备页详情内自带展开按钮时可与外部同步） */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** 收起后是否隐藏左侧细窄展开条（详情区已自带展开按钮的页面可设为 true） */
  hideExpandRail?: boolean;
  /** 是否在列表头部隐藏内置收起按钮 */
  hideCollapseButton?: boolean;
  /** 全屏覆盖层（如步态采集记录的报告页），存在时隐藏主从两栏 */
  overlay?: ReactNode;
  hidePanes?: boolean;
  className?: string;
  listClassName?: string;
  detailClassName?: string;
  /** 列表头部：标题、数量摘要、右侧动作按钮（主新建 / 次级 / 刷新） */
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** 搜索框、分段筛选、提示条等头部控件 */
  controls?: ReactNode;
  /** 位于列表滚动区上方、头部下方的固定入口（如房间诊断的“诊断结果”） */
  beforeList?: ReactNode;
  /** 列表滚动区 */
  listAriaLabel: string;
  listRef?: RefObject<HTMLDivElement | null>;
  loading?: boolean;
  empty?: boolean;
  emptyDescription?: ReactNode;
  /** 常规子节点（未传 virtual 时使用） */
  children?: ReactNode;
  /** 虚拟滚动配置：超过 threshold 条自动窗口化渲染，大机构上千条依然流畅 */
  virtual?: VirtualListConfig<T>;
  /** 程序化滚动定位（例如从工作台或 Ctrl+K 跳到某一项） */
  scrollToKey?: { key: string; seq: number };
  /** 键盘 ↑↓ 切换所用的有序键列表、当前选中键及选中回调 */
  navKeys?: string[];
  selectedKey?: string;
  onSelectKey?: (key: string) => void;
  /** 底部状态栏 */
  footer?: ReactNode;
  /** 右侧详情内容 */
  detail: ReactNode;
  /** 弹窗等附加节点 */
  extra?: ReactNode;
}

const DEFAULT_ROW_H = 53;
const DEFAULT_OVERSCAN = 8;
const DEFAULT_THRESHOLD = 80;

function readWidth(key: string, def: number, min: number, max: number) {
  const v = readNumber(key);
  return v ? Math.round(Math.min(max, Math.max(min, v))) : def;
}

function scrollRowIntoViewDom(container: HTMLDivElement | null, key: string) {
  if (!container) return;
  const rows = container.querySelectorAll<HTMLElement>("[data-id]");
  for (const el of rows) {
    if (el.dataset.id === key) {
      el.scrollIntoView({ block: "nearest" });
      return;
    }
  }
}

/**
 * 通用主从列表工作台骨架（设备、房间诊断、长者、护理班组、步态 3 页共用）：
 * - 可拖动调整左侧列表宽度（双击分隔条恢复默认），按页记在本机；
 * - 统一收起 / 展开左侧列表，释放右侧画布或表格空间；
 * - 统一键盘 ↑↓ 切换选中项并自动滚动定位（避开下拉菜单和多行输入框）；
 * - 内建长列表虚拟滚动（超过 threshold 自动启用，1500+ 条目恒定仅渲染视口附近节点）；
 * - 统一左侧头部排版：标题 + 统计 + 右对齐操作组。
 */
export function MasterDetailLayout<T = unknown>({
  storageKey,
  defaultWidth = 340,
  minWidth = 240,
  maxWidth = 560,
  collapsed: controlledCollapsed,
  onCollapsedChange,
  hideExpandRail = false,
  hideCollapseButton = false,
  overlay,
  hidePanes = false,
  className,
  listClassName,
  detailClassName,
  title,
  subtitle,
  actions,
  controls,
  beforeList,
  listAriaLabel,
  listRef: externalListRef,
  loading = false,
  empty = false,
  emptyDescription = "暂无数据",
  children,
  virtual,
  scrollToKey,
  navKeys,
  selectedKey,
  onSelectKey,
  footer,
  detail,
  extra,
}: MasterDetailLayoutProps<T>) {
  const [width, setWidth] = useState(() => readWidth(storageKey, defaultWidth, minWidth, maxWidth));
  const [dragging, setDragging] = useState(false);
  const [innerCollapsed, setInnerCollapsed] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(600);
  const internalListRef = useRef<HTMLDivElement>(null);
  const listRef = externalListRef ?? internalListRef;
  const rafRef = useRef(0);

  const collapsed = controlledCollapsed ?? innerCollapsed;
  const setCollapsed = (next: boolean) => {
    if (controlledCollapsed === undefined) setInnerCollapsed(next);
    onCollapsedChange?.(next);
  };

  useEffect(() => {
    setWidth(readWidth(storageKey, defaultWidth, minWidth, maxWidth));
  }, [storageKey, defaultWidth, minWidth, maxWidth]);

  const rowH = virtual?.itemHeight ?? DEFAULT_ROW_H;
  const overscan = virtual?.overscan ?? DEFAULT_OVERSCAN;
  const prefixH = virtual?.prefix ? (virtual.prefixHeight ?? 38) : 0;
  const useVirtual = !!virtual && virtual.items.length > (virtual.threshold ?? DEFAULT_THRESHOLD);

  // 监测列表容器高度变化（供虚拟滚动计算可见区间）
  useEffect(() => {
    if (!useVirtual) return;
    const el = listRef.current;
    if (!el) return;
    const sync = () => setViewportH(el.clientHeight || 600);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [useVirtual, listRef]);

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  // 筛选导致总高度骤减时把 scrollTop 拉回合理范围
  useEffect(() => {
    if (!useVirtual || !virtual) return;
    const el = listRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, prefixH + virtual.items.length * rowH - viewportH);
    if (el.scrollTop > maxScroll) {
      el.scrollTop = maxScroll;
      setScrollTop(maxScroll);
    }
  }, [useVirtual, virtual?.items.length, prefixH, rowH, viewportH, listRef]);

  function ensureKeyVisible(key: string) {
    const el = listRef.current;
    if (!el) return;
    if (!useVirtual || !virtual) {
      requestAnimationFrame(() => scrollRowIntoViewDom(el, key));
      return;
    }
    if (virtual.prefix && key === "") {
      el.scrollTop = 0;
      setScrollTop(0);
      return;
    }
    const idx = virtual.items.findIndex((item) => virtual.getKey(item) === key);
    if (idx < 0) return;
    const top = prefixH + idx * rowH;
    const bottom = top + rowH;
    if (top < el.scrollTop) {
      el.scrollTop = top;
      setScrollTop(top);
    } else if (bottom > el.scrollTop + el.clientHeight) {
      const next = Math.max(0, bottom - el.clientHeight);
      el.scrollTop = next;
      setScrollTop(next);
    }
  }

  useEffect(() => {
    if (!scrollToKey) return;
    ensureKeyVisible(scrollToKey.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollToKey?.seq]);

  function onListScroll() {
    if (!useVirtual) return;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const el = listRef.current;
      if (el) setScrollTop(el.scrollTop);
    });
  }

  function saveWidth(w: number) {
    const clamped = Math.round(Math.min(maxWidth, Math.max(minWidth, w)));
    setWidth(clamped);
    writeString(storageKey, String(clamped));
  }

  function onSplitDown(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const el = e.currentTarget;
    const x0 = e.clientX;
    const w0 = width;
    let w = w0;
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.min(maxWidth, Math.max(minWidth, w0 + ev.clientX - x0)));
      setWidth(w);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDragging(false);
      saveWidth(w);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.defaultPrevented || !navKeys?.length || !onSelectKey) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const target = e.target as HTMLElement | null;
    // 不抢占多行输入、富文本及展开的下拉选择器的方向键
    if (target?.closest("textarea, [contenteditable='true'], .ant-select-open")) return;
    e.preventDefault();
    const cur = selectedKey !== undefined ? navKeys.indexOf(selectedKey) : -1;
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const nextIdx = cur < 0 ? (delta > 0 ? 0 : navKeys.length - 1) : Math.max(0, Math.min(navKeys.length - 1, cur + delta));
    const nextKey = navKeys[nextIdx];
    if (nextKey !== undefined) {
      onSelectKey(nextKey);
      ensureKeyVisible(nextKey);
    }
  }

  const listHidden = hidePanes || collapsed;
  const showRail = !hidePanes && collapsed && !hideExpandRail;

  function renderRows() {
    if (!virtual) return children;
    if (!useVirtual) {
      return (
        <>
          {virtual.prefix}
          {virtual.items.map((item, idx) => virtual.renderItem(item, idx))}
        </>
      );
    }
    const total = virtual.items.length;
    const bodyScroll = Math.max(0, scrollTop - prefixH);
    const start = Math.max(0, Math.floor(bodyScroll / rowH) - overscan);
    const end = Math.min(total, Math.ceil((bodyScroll + viewportH) / rowH) + overscan);
    const slice = virtual.items.slice(start, end);
    const style = { height: total * rowH, "--md-row-h": `${rowH}px` } as CSSProperties;
    return (
      <>
        {virtual.prefix}
        <div className="md-vlist" style={style}>
          <div className="md-vslice" style={{ transform: `translateY(${start * rowH}px)` }}>
            {slice.map((item, i) => virtual.renderItem(item, start + i))}
          </div>
        </div>
      </>
    );
  }

  return (
    <div className={className ? `workbench ${className}` : "workbench"}>
      {overlay}
      <div className="md-expand-rail" hidden={!showRail}>
        <Button type="text" size="small" icon={<MenuUnfoldOutlined />} onClick={() => setCollapsed(false)} title="展开列表" />
      </div>
      <section className={listClassName ? `dev-list ${listClassName}` : "dev-list"} style={{ width }} onKeyDown={onKeyDown} hidden={listHidden}>
        <div className="dev-list-head">
          <div className="dev-list-title">
            <h1>{title}</h1>
            {subtitle && <span className="muted">{subtitle}</span>}
            <div className="dev-list-actions">
              {actions}
              {!hideCollapseButton && <Button type="text" size="small" icon={<MenuFoldOutlined />} onClick={() => setCollapsed(true)} title="收起列表" />}
            </div>
          </div>
          {controls}
        </div>
        {beforeList}
        <div className="dev-rows" ref={listRef} tabIndex={0} role="listbox" aria-label={listAriaLabel} onScroll={onListScroll}>
          {loading ? (
            <Spin style={{ margin: 40 }} />
          ) : empty ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDescription} />
          ) : (
            renderRows()
          )}
        </div>
        {footer && <div className="dev-list-foot muted">{footer}</div>}
      </section>
      <div
        className={`dev-split${dragging ? " dragging" : ""}`}
        hidden={listHidden}
        role="separator"
        aria-orientation="vertical"
        title="拖动调整列表宽度，双击恢复默认"
        onPointerDown={onSplitDown}
        onDoubleClick={() => saveWidth(defaultWidth)}
      />
      <section className={detailClassName ? `dev-detail ${detailClassName}` : "dev-detail"} hidden={hidePanes}>
        {detail}
      </section>
      {extra}
    </div>
  );
}

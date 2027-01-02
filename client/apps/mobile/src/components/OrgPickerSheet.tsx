import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Building2, Check, CornerUpLeft, Loader2, Search, X } from "lucide-react";
import { session, switchOrg, type OrgNode, type Session } from "@radar/core/runtime";
import { BottomSheet } from "./BottomSheet";
import { useToast } from "./Toast";

export interface FlatOrgItem {
  node: OrgNode;
  depth: number;
  /** 上级机构名称链（不含自身），用于在搜索结果中区分同名子机构 */
  ancestors: string[];
  /** 祖先路径拼接文本（用于多关键词检索与副标题展示） */
  pathText: string;
  isRoot: boolean;
}

/** 将机构树按先序遍历展平，附带层级深度与上级路径 */
export function flattenOrgTree(
  nodes: OrgNode[],
  depth = 0,
  ancestors: string[] = [],
): FlatOrgItem[] {
  const out: FlatOrgItem[] = [];
  for (const node of nodes) {
    out.push({
      node,
      depth,
      ancestors,
      pathText: ancestors.join(" / "),
      isRoot: depth === 0,
    });
    if (node.children?.length) {
      out.push(...flattenOrgTree(node.children, depth + 1, [...ancestors, node.title]));
    }
  }
  return out;
}

/**
 * 机构搜索过滤（对齐 ops 端树检索并增强移动端多词检索体验）：
 * - 支持空格分词（如「北京 朝阳」同时匹配上级与子级）
 * - 排序优先级：精确命中名称 > 名称命中全部关键词 > 上级路径+名称组合命中
 */
export function filterOrgItems(items: FlatOrgItem[], query: string): FlatOrgItem[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return items;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (!tokens.length) return items;

  const tier0: FlatOrgItem[] = [];
  const tier1: FlatOrgItem[] = [];
  const tier2: FlatOrgItem[] = [];

  for (const item of items) {
    const titleLower = item.node.title.toLowerCase();
    if (titleLower === trimmed) {
      tier0.push(item);
      continue;
    }
    if (tokens.every((t) => titleLower.includes(t))) {
      tier1.push(item);
      continue;
    }
    const fullLower = item.pathText ? `${item.pathText.toLowerCase()} ${titleLower}` : titleLower;
    if (tokens.every((t) => fullLower.includes(t))) {
      tier2.push(item);
    }
  }

  return [...tier0, ...tier1, ...tier2];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderHighlighted(text: string, tokens: string[]) {
  if (!tokens.length || !text) return text;
  const pattern = tokens
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  if (!pattern) return text;
  const re = new RegExp(`(${pattern})`, "gi");
  const parts = text.split(re);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx} className="m-org-hl">
        {part}
      </mark>
    ) : (
      <Fragment key={idx}>{part}</Fragment>
    ),
  );
}

const PAGE_STEP = 100;

/**
 * 移动端机构搜索与切换抽屉：
 * - 吸顶实时搜索框，支持单/多关键词与上级路径检索、命中高亮
 * - 未搜索时保留机构树层级缩进；已切换至下级机构时提供一键「回到本级」
 * - 针对超多机构账号分批渲染，确保打开与滚动流畅不卡顿
 */
export function OrgPickerSheet({
  open,
  onClose,
  orgs,
  loading,
  currentOrgId,
  isSimple,
  zIndex = 130,
  onSwitched,
}: {
  open: boolean;
  onClose: () => void;
  orgs: FlatOrgItem[];
  loading?: boolean;
  currentOrgId: string;
  isSimple?: boolean;
  zIndex?: number;
  onSwitched?: (next: Session | null) => void;
}) {
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const activeRowRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSwitchingId(null);
    setVisibleLimit(PAGE_STEP);
    // 打开后如当前机构已在首屏渲染范围内，平滑定位到视野内
    const timer = window.setTimeout(() => {
      activeRowRef.current?.scrollIntoView({ block: "nearest", behavior: "auto" });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open]);

  const trimmed = query.trim();
  const tokens = useMemo(
    () =>
      trimmed
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [trimmed],
  );

  const filtered = useMemo(() => filterOrgItems(orgs, trimmed), [orgs, trimmed]);
  const shown = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);
  const remaining = Math.max(0, filtered.length - shown.length);
  const rootItem = orgs[0];
  const canJumpRoot = !!rootItem && rootItem.node.value !== currentOrgId && !trimmed;

  async function handlePick(node: OrgNode) {
    if (switchingId) return;
    if (node.value === currentOrgId) {
      onClose();
      return;
    }
    setSwitchingId(node.value);
    try {
      await switchOrg(node);
      onSwitched?.(session.get());
      onClose();
      toast(`已切换到「${node.title}」`, "ok");
    } catch (e) {
      toast(`切换机构失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setSwitchingId(null);
    }
  }

  const baseTitle = isSimple ? "切换家庭 / 机构" : "切换机构";
  const title = orgs.length > 0 ? `${baseTitle}（${orgs.length}）` : baseTitle;

  const searchHeader = (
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
            setVisibleLimit(PAGE_STEP);
            if (bodyRef.current) bodyRef.current.scrollTop = 0;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              inputRef.current?.blur();
            }
          }}
          placeholder="搜索机构名称（支持空格多关键词）"
        />
        {query && (
          <button
            type="button"
            className="m-org-search-clear"
            aria-label="清空搜索"
            onClick={() => {
              setQuery("");
              setVisibleLimit(PAGE_STEP);
              if (bodyRef.current) bodyRef.current.scrollTop = 0;
              inputRef.current?.focus();
            }}
          >
            <X size={15} />
          </button>
        )}
      </div>

      <div className="m-org-meta-bar">
        <span>
          {loading
            ? "正在加载机构列表…"
            : trimmed
              ? `找到 ${filtered.length} / ${orgs.length} 个匹配机构`
              : `仅展示本级及下级 · 共 ${orgs.length} 个`}
        </span>
        {canJumpRoot && (
          <button
            type="button"
            className="m-org-root-btn"
            disabled={!!switchingId}
            onClick={() => void handlePick(rootItem.node)}
          >
            <CornerUpLeft size={12} /> 回到本级
          </button>
        )}
      </div>
    </>
  );

  return (
    <BottomSheet
      open={open}
      title={title}
      onClose={onClose}
      zIndex={zIndex}
      tall
      bodyRef={bodyRef}
      subHeader={searchHeader}
    >
      {/* 机构列表 */}
      {loading && orgs.length === 0 ? (
        <div className="m-org-empty">
          <Loader2 size={18} className="spin" />
          <span>正在加载机构列表…</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="m-org-empty">
          <Building2 size={22} />
          <span>{trimmed ? `未找到与「${trimmed}」匹配的机构` : "暂无可切换的机构"}</span>
          {trimmed && (
            <button
              type="button"
              className="m-btn m-btn-soft m-btn-sm"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              清空搜索
            </button>
          )}
        </div>
      ) : (
        <div className="m-org-list">
          {shown.map((item) => {
            const { node, depth, pathText, isRoot } = item;
            const active = node.value === currentOrgId;
            const isBusy = switchingId === node.value;
            const indentPx = trimmed ? 0 : Math.min(depth, 5) * 16;

            return (
              <button
                key={node.value}
                ref={active ? activeRowRef : undefined}
                type="button"
                disabled={!!switchingId}
                className={`m-picker-row m-org-row${active ? " active" : ""}`}
                style={indentPx > 0 ? { paddingLeft: 12 + indentPx } : undefined}
                onClick={() => void handlePick(node)}
              >
                {!trimmed && depth > 0 && <span className="m-org-branch" aria-hidden="true" />}
                <div className="m-picker-row-main">
                  <div className="m-picker-row-title">
                    {trimmed ? renderHighlighted(node.title, tokens) : node.title}
                  </div>
                  {trimmed && pathText && (
                    <div className="m-picker-row-sub">
                      {renderHighlighted(pathText, tokens)}
                    </div>
                  )}
                </div>
                <div className="m-org-row-right">
                  {isRoot && <span className="m-chip primary">本级</span>}
                  {isBusy ? (
                    <Loader2 size={15} className="spin" color="var(--rc-primary)" />
                  ) : active ? (
                    <Check size={16} color="var(--rc-primary)" />
                  ) : null}
                </div>
              </button>
            );
          })}

          {remaining > 0 && (
            <button
              type="button"
              className="m-btn m-btn-soft m-btn-block m-btn-sm"
              style={{ marginTop: 8 }}
              onClick={() => setVisibleLimit((n) => n + PAGE_STEP)}
            >
              展开更多机构（剩余 {remaining} 个，建议直接搜索定位）
            </button>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

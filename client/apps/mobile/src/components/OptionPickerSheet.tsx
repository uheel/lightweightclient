import { useMemo, useState } from "react";
import { Check, ChevronDown, Plus, Search, X } from "lucide-react";
import { BottomSheet } from "./BottomSheet";

export interface PickerOption {
  value: string;
  label: string;
  sub?: string;
  disabled?: boolean;
}

export interface PickerCreateConfig {
  /** 如 "新建楼栋" / "新建楼层" */
  label: string;
  /** 搜索输入框提示 */
  placeholder: string;
  /** 用户确认新建时回调；若用户直接点「手动输入新建」而未填搜索词则传空字符串 */
  onCreate: (name: string) => void;
}

/** 品牌蓝白风格的底部抽屉单选器（可选支持手动输入新建自定义项） */
export function SelectField({
  title,
  value,
  placeholder = "请选择",
  options,
  disabled,
  compact,
  searchable,
  zIndex = 120,
  allowCreate,
  onChange,
}: {
  title: string;
  value: string;
  placeholder?: string;
  options: PickerOption[];
  disabled?: boolean;
  compact?: boolean;
  searchable?: boolean;
  zIndex?: number;
  allowCreate?: PickerCreateConfig;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const current = options.find((o) => o.value === value);
  const showSearch = !!allowCreate || (searchable ?? options.length >= 8);
  const trimmed = query.trim();

  const filtered = useMemo(() => {
    const q = trimmed.toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || (o.sub ?? "").toLowerCase().includes(q));
  }, [options, trimmed]);

  const exactMatch = trimmed ? options.some((o) => o.label.trim().toLowerCase() === trimmed.toLowerCase()) : false;

  return (
    <>
      <button
        type="button"
        className="m-select-btn"
        style={compact ? { height: 40, fontSize: 13 } : undefined}
        disabled={disabled}
        onClick={() => {
          setQuery("");
          setOpen(true);
        }}
      >
        <span className={`m-select-btn-text${!current ? " m-select-btn-placeholder" : ""}`}>
          {current ? current.label : placeholder}
        </span>
        <ChevronDown size={16} color="#8A8FA8" style={{ flexShrink: 0 }} />
      </button>

      <BottomSheet open={open} title={title} onClose={() => setOpen(false)} zIndex={zIndex}>
        {showSearch && (
          <div style={{ position: "relative", marginBottom: 10 }}>
            <Search size={15} color="#8A8FA8" style={{ position: "absolute", left: 12, top: 14 }} />
            <input
              className="m-input"
              style={{ paddingLeft: 34, paddingRight: query ? 34 : 12 }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={allowCreate?.placeholder ?? "输入关键词筛选"}
            />
            {query && (
              <button
                type="button"
                aria-label="清空"
                onClick={() => setQuery("")}
                style={{
                  position: "absolute",
                  right: 8,
                  top: 10,
                  border: "none",
                  background: "transparent",
                  color: "#8A8FA8",
                  padding: 4,
                  cursor: "pointer",
                }}
              >
                <X size={16} />
              </button>
            )}
          </div>
        )}

        {allowCreate && trimmed && !exactMatch && (
          <button
            type="button"
            className="m-btn m-btn-soft m-btn-block"
            style={{ justifyContent: "flex-start", marginBottom: 10 }}
            onClick={() => {
              allowCreate.onCreate(trimmed);
              setOpen(false);
            }}
          >
            <Plus size={16} /> 新建「{trimmed}」并使用
          </button>
        )}

        {allowCreate && !trimmed && (
          <button
            type="button"
            className="m-btn m-btn-soft m-btn-block"
            style={{ justifyContent: "flex-start", marginBottom: 10 }}
            onClick={() => {
              allowCreate.onCreate("");
              setOpen(false);
            }}
          >
            <Plus size={16} /> 手动输入{allowCreate.label}
          </button>
        )}

        {filtered.length === 0 ? (
          <div className="small muted" style={{ textAlign: "center", padding: 20 }}>
            {allowCreate ? "无已有匹配项，点上方按钮即可直接新建" : "没有匹配选项"}
          </div>
        ) : (
          filtered.map((o) => {
            const active = o.value === value;
            return (
              <button
                key={o.value || "__empty__"}
                type="button"
                disabled={o.disabled}
                className={`m-picker-row${active ? " active" : ""}`}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                <div className="m-picker-row-main">
                  <div className="m-picker-row-title">{o.label}</div>
                  {o.sub && <div className="m-picker-row-sub">{o.sub}</div>}
                </div>
                {active && <Check size={17} color="var(--rc-primary)" style={{ flexShrink: 0 }} />}
              </button>
            );
          })
        )}
      </BottomSheet>
    </>
  );
}

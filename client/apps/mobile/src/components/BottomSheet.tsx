import { type ReactNode } from "react";
import { X } from "lucide-react";

export function BottomSheet({
  open,
  title,
  onClose,
  zIndex = 100,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  zIndex?: number;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="m-sheet-mask" style={{ zIndex }} onClick={onClose}>
      <div className="m-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="m-sheet-grab" />
        <div className="m-sheet-head">
          <h3>{title}</h3>
          <button type="button" className="m-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>
        <div className="m-sheet-body">{children}</div>
      </div>
    </div>
  );
}

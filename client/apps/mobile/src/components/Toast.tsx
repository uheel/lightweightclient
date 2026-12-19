import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

type ToastKind = "info" | "ok" | "warn" | "err";
interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
}

const ToastCtx = createContext<(text: string, kind?: ToastKind) => void>(() => {});

let seq = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((text: string, kind: ToastKind = "info") => {
    const id = seq++;
    setItems((prev) => [...prev.slice(-2), { id, text, kind }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((x) => x.id !== id));
    }, kind === "err" ? 3600 : 2400);
  }, []);

  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="m-toast-wrap" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`m-toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  return useContext(ToastCtx);
}

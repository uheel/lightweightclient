import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { Session } from "@radar/core";
import type { Radar } from "../api/device";
import { useGuide } from "../guide/GuideContext";

const RadarSetupWizard = lazy(() => import("./RadarSetupWizard"));

interface SetupCtx {
  /** 从 0 开始引导配网、添加雷达并一键自动配置 */
  openNew: () => void;
  /** 对已有雷达打开一键自动配置向导 */
  openForDevice: (d: Radar) => void;
}

const Ctx = createContext<SetupCtx | null>(null);

export const useSetupWizard = () => useContext(Ctx);

/**
 * 全局一键配置向导宿主：挂在 Shell 里，工作台、设备管理、设备详情、快速开始清单和 Ctrl+K 都能直接拉起。
 * 向导本体按需懒加载，不影响冷启动速度。
 */
export function SetupProvider({
  s,
  onOpenMonitor,
  children,
}: {
  s: Session;
  onOpenMonitor: (roomId: string) => void;
  children: ReactNode;
}) {
  const guide = useGuide();
  const [open, setOpen] = useState(false);
  const [device, setDevice] = useState<Radar>();

  const openNew = useCallback(() => {
    setDevice(undefined);
    setOpen(true);
  }, []);

  const openForDevice = useCallback((d: Radar) => {
    setDevice(d);
    setOpen(true);
  }, []);

  const value = useMemo(() => ({ openNew, openForDevice }), [openNew, openForDevice]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {open && (
        <Suspense fallback={null}>
          <RadarSetupWizard
            open={open}
            s={s}
            initialDevice={device}
            onClose={() => setOpen(false)}
            onOpenMonitor={onOpenMonitor}
            onOpenDevice={(id) => guide?.go({ nav: "devices", id })}
            onCompleted={() => guide?.refresh(true)}
          />
        </Suspense>
      )}
    </Ctx.Provider>
  );
}

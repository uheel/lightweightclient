import { useContext } from "react";
import { useLiveMap as useSharedLiveMap } from "@radar/setup/hooks/useLiveMap";
import { PaneActive } from "../workspace/dataChange";

/**
 * 订阅一组设备的实时推送，按 SN 合并成最新状态（薄封装：结合桌面端页签可见状态 PaneActive）。
 */
export function useLiveMap(sns: string[], pausedByCaller = false) {
  const paused = pausedByCaller || !useContext(PaneActive);
  return useSharedLiveMap(sns, paused);
}

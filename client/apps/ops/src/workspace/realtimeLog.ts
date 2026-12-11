import { status, type RealtimeEvent, type RealtimeState } from "@radar/core";

/** 实时推送页只留最近这么多条 */
const LOG_SIZE = 500;
/** 推送记录放在 React 外面，收到推送不触发渲染；实时推送页显示着时才每秒取一次 */
let log: RealtimeEvent[] = [];

export function logEvent(e: RealtimeEvent) {
  log.push(e);
  if (log.length > LOG_SIZE * 2) log = log.slice(-LOG_SIZE);
}

export const latestEvents = () => log.slice(-LOG_SIZE).reverse();

export function clearEvents() {
  log = [];
}

export const STATE_TEXT: Record<RealtimeState, { text: string; color: string; dot: string }> = {
  connected: { text: "已连接", color: "success", dot: status.online.dot },
  connecting: { text: "连接中", color: "processing", dot: status.warning.dot },
  reconnecting: { text: "重连中", color: "warning", dot: status.warning.dot },
  disconnected: { text: "未连接", color: "default", dot: status.alert.dot },
};

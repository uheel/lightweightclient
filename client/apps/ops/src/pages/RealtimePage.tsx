import { useContext, useEffect, useState } from "react";
import { Alert, Button, Empty, Tag, Typography } from "antd";
import { formatPlatformTime, realtime, startRealtime, type RealtimeState } from "@radar/core";
import { PaneActive } from "../workspace/dataChange";
import { clearEvents, latestEvents, STATE_TEXT } from "../workspace/realtimeLog";

export { logEvent, STATE_TEXT } from "../workspace/realtimeLog";

export default function RealtimePage({ state }: { state: RealtimeState }) {
  const active = useContext(PaneActive);
  const [events, setEvents] = useState(latestEvents);
  useEffect(() => {
    if (!active) return;
    setEvents(latestEvents());
    const t = setInterval(() => setEvents(latestEvents()), 1000);
    return () => clearInterval(t);
  }, [active]);
  const onClear = () => {
    clearEvents();
    setEvents([]);
  };
  return (
    <div className="page">
      <div className="ops-card">
        <div className="realtime-head">
          <span>
            SignalR <Typography.Text code>/hub/message</Typography.Text>
            <Tag color={STATE_TEXT[state].color} style={{ marginLeft: 8 }}>
              {STATE_TEXT[state].text}
            </Tag>
          </span>
          <span>
            <Button size="small" onClick={() => startRealtime()} disabled={state === "connecting"}>
              重新连接
            </Button>
            <Button size="small" onClick={onClear} style={{ marginLeft: 8 }}>
              清空
            </Button>
          </span>
        </div>
        {state === "disconnected" && realtime.lastError && (
          <Alert type="error" showIcon message={realtime.lastError} style={{ marginTop: 12 }} />
        )}
        <Typography.Paragraph type="secondary" style={{ margin: "12px 0 0" }}>
          连接后会加入当前机构的消息组，这里按时间倒序列出服务器推送的所有消息（包括尚未识别的推送方法），用来摸清实时通道的消息格式。
        </Typography.Paragraph>
      </div>

      <div className="ops-card table-card">
        <h2>推送消息（{events.length}）</h2>
        {events.length === 0 ? (
          <Empty description="暂无推送，等待服务器消息…" />
        ) : (
          <div className="event-list">
            {events.map((e, i) => (
              <div key={events.length - i} className="event-item">
                <div>
                  <Tag color="blue">{e.method}</Tag>
                  <Typography.Text type="secondary">{formatPlatformTime(e.time)}</Typography.Text>
                </div>
                <pre>{typeof e.payload === "string" ? e.payload : JSON.stringify(e.payload, null, 2)}</pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

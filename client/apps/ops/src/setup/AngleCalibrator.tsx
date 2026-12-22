import { useEffect } from "react";
import { App, Button, Tag } from "antd";
import { CheckCircleFilled, CompassOutlined, ReloadOutlined, SyncOutlined } from "@ant-design/icons";
import { formatPlatformAgo } from "@radar/core";
import { useLiveAngle } from "@radar/setup/hooks/useLiveAngle";
import type { Heartbeat } from "../api/device";
import { evaluate, GRADE_TEXT, signed } from "../devices/angle";
import { BubbleLevel, PitchView } from "../devices/angleviews/Gauges";

/**
 * 向导内嵌的实时安装角度校准器：
 * - 复用 @radar/setup 的 useLiveAngle，直接绕开 getDeviceReport 的 15 秒缓存与 5 分钟冷却实时拉取最新 [10, ...] 帧；
 * - Ultra (13/15 型) 支持一键开启 70 秒连续角度上报，自动监听 DeviceResponse 并在 code 103 时自动重试。
 */

function adjustmentTips(hb: Heartbeat, installType: number): string[] {
  const ev = evaluate(hb, installType);
  if (ev.grade === "ok") return ["安装角度非常标准（三轴均在 ±2° 以内），可以直接下一步"];
  const tips: string[] = [];
  const ax = ev.axes.find((a) => a.k === "x")!;
  const ay = ev.axes.find((a) => a.k === "y")!;

  if (installType === 1) {
    if (Math.abs(ay.dev) > ev.tol) {
      const pitch = 90 - ay.value;
      tips.push(
        pitch > 22
          ? `俯角偏大（当前 ${pitch.toFixed(1)}°，标准 22°）：请把雷达微微往上抬约 ${(pitch - 22).toFixed(1)}°`
          : `俯角偏小（当前 ${pitch.toFixed(1)}°，标准 22°）：请把雷达微微往下压约 ${(22 - pitch).toFixed(1)}°`,
      );
    }
    if (Math.abs(ax.dev) > ev.tol) {
      tips.push(
        ax.dev > 0 ? `机身左右倾斜（x ${signed(ax.dev)}）：请向左稍微调平` : `机身左右倾斜（x ${signed(ax.dev)}）：请向右稍微调平`,
      );
    }
  } else {
    if (Math.abs(ax.dev) > ev.tol || Math.abs(ay.dev) > ev.tol || Math.abs(azDev(ev)) > ev.tol) {
      tips.push(`顶装未完全水平（x ${signed(ax.dev)}，y ${signed(ay.dev)}）：请调平天花板支架，让气泡落入绿色圆圈内`);
    }
  }
  return tips.length ? tips : ["有轴接近临界值，可略微调正以获得最佳精度"];
}

function azDev(ev: ReturnType<typeof evaluate>) {
  return ev.axes.find((a) => a.k === "z")?.dev ?? 0;
}

export default function AngleCalibrator({
  sn,
  deviceType,
  deviceId,
  roomId,
  installType,
  online,
  onGrade,
}: {
  sn?: string;
  deviceType?: number;
  deviceId?: string;
  roomId?: string;
  installType: 0 | 1;
  online: boolean;
  onGrade?: (grade: "ok" | "warn" | "bad" | "none") => void;
}) {
  const { message } = App.useApp();
  const { hb, loading, error, slim, canContinuous, continuousLeft, starting, ackNote, liveCount, startContinuous } = useLiveAngle({
    sn,
    deviceType,
    deviceId,
    roomId,
    active: !!sn,
  });

  useEffect(() => {
    if (!hb) {
      onGrade?.("none");
      return;
    }
    onGrade?.(evaluate(hb, installType).grade);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hb?.t, installType]);

  async function handleStart() {
    const res = await startContinuous();
    if (res.ok) message.success(res.message);
    else message.error(res.message);
  }

  if (!sn) {
    return (
      <div className="setup-angle-box offline">
        <div className="setup-angle-head">
          <span>
            <CompassOutlined /> 安装角度校准
          </span>
          <Tag>未选设备</Tag>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          标准要求：{installType === 1 ? "侧装向下俯角 22°（±2°）" : "顶装完全水平（±2°）"}。
        </p>
      </div>
    );
  }

  const ev = hb ? evaluate(hb, installType) : undefined;
  const tips = hb ? adjustmentTips(hb, installType) : [];

  return (
    <div className={`setup-angle-box ${ev?.grade ?? "none"}`}>
      <div className="setup-angle-head">
        <span>
          <CompassOutlined /> 实时安装角度
          {!online && <Tag style={{ marginLeft: 8 }}>平台显示离线</Tag>}
          {ev && (
            <Tag color={ev.grade === "ok" ? "success" : ev.grade === "warn" ? "warning" : "error"} style={{ marginLeft: 8 }}>
              {ev.grade === "ok" && <CheckCircleFilled style={{ marginRight: 4 }} />}
              {GRADE_TEXT[ev.grade]}
            </Tag>
          )}
        </span>
        <span className="setup-angle-btns">
          {canContinuous && (
            <Button
              size="small"
              type={continuousLeft ? "default" : "primary"}
              ghost={!continuousLeft}
              loading={starting}
              icon={continuousLeft ? <SyncOutlined spin /> : undefined}
              onClick={() => void handleStart()}
            >
              {continuousLeft ? `实时上报中 ${continuousLeft}s${liveCount > 0 ? ` (${liveCount}帧)` : ""}` : "开启实时调角度"}
            </Button>
          )}
          <span className="muted small">{hb ? `${formatPlatformAgo(hb.t)}更新` : loading ? "读取中…" : "等待上报"}</span>
        </span>
      </div>

      {ackNote && <div className="muted small" style={{ marginBottom: 8 }}>{ackNote}</div>}
      {error && <div className="small" style={{ color: "#D93036", marginBottom: 8 }}>读取失败：{error}</div>}

      {ev ? (
        <div className="setup-angle-body">
          <div className="setup-angle-gauges">
            <PitchView ev={ev} type={installType} />
            <BubbleLevel ev={ev} type={installType} />
          </div>
          <div className="setup-angle-tips">
            {tips.map((t, i) => (
              <div key={i} className={`setup-angle-tip ${ev.grade}`}>
                {t}
              </div>
            ))}
            <div className="setup-angle-axes mono">
              {ev.axes.map((a) => (
                <span key={a.k} className={a.grade}>
                  {a.k.toUpperCase()} {a.value.toFixed(1)}° ({signed(a.dev)})
                </span>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="setup-angle-empty">
          <ReloadOutlined spin={loading} />{" "}
          {slim
            ? "未收到该设备的角度上报，点击右上角「开启实时调角度」或轻晃设备即可立即上报。"
            : "正在等待雷达心跳上报安装角度（通常每分钟自动上报一次）…"}
        </div>
      )}
    </div>
  );
}

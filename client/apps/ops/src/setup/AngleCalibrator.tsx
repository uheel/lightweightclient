import { useEffect, useState } from "react";
import { App, Button, Tag } from "antd";
import { CheckCircleFilled, CompassOutlined, ReloadOutlined, SyncOutlined } from "@ant-design/icons";
import { formatPlatformAgo, isAbortError, platformNow } from "@radar/core";
import { getDeviceReport, isSlim, writeDeviceProperties, type Heartbeat } from "../api/device";
import { evaluate, GRADE_TEXT, signed } from "../devices/angle";
import { BubbleLevel, PitchView } from "../devices/angleviews/Gauges";

/**
 * 向导内嵌的实时安装角度校准器：
 * - 自动轮询最新角度心跳，并用自然语言告诉安装员怎么微调支架（抬头/低头/向左/向右）；
 * - Ultra (13/15 型) 支持一键开启 70 秒连续角度上报，边拧支架边看气泡进绿圈。
 */

const CONTINUOUS_MS = 70_000;

function adjustmentTips(hb: Heartbeat, installType: number): string[] {
  const ev = evaluate(hb, installType);
  if (ev.grade === "ok") return ["安装角度非常标准（三轴均在 ±2° 以内），可以直接下一步"];
  const tips: string[] = [];
  const ax = ev.axes.find((a) => a.k === "x")!;
  const ay = ev.axes.find((a) => a.k === "y")!;
  const az = ev.axes.find((a) => a.k === "z")!;

  if (installType === 1) {
    // 侧装：标准 x=0°, y=68° (俯角 22°), z=22°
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
        ax.dev > 0
          ? `机身左右倾斜（x ${signed(ax.dev)}）：请向左稍微调平`
          : `机身左右倾斜（x ${signed(ax.dev)}）：请向右稍微调平`,
      );
    }
  } else {
    // 顶装：标准 x=0°, y=0°, z=90°
    if (Math.abs(ax.dev) > ev.tol || Math.abs(ay.dev) > ev.tol || Math.abs(az.dev) > ev.tol) {
      tips.push(`顶装未完全水平（x ${signed(ax.dev)}，y ${signed(ay.dev)}）：请调平天花板支架，让气泡落入绿色圆圈内`);
    }
  }
  return tips.length ? tips : ["有轴接近临界值，可略微调正以获得最佳精度"];
}

export default function AngleCalibrator({
  sn,
  deviceType,
  installType,
  online,
  onGrade,
}: {
  sn?: string;
  deviceType?: number;
  installType: 0 | 1;
  online: boolean;
  onGrade?: (grade: "ok" | "warn" | "bad" | "none") => void;
}) {
  const { message } = App.useApp();
  const slim = isSlim(deviceType);
  const [hb, setHb] = useState<Heartbeat>();
  const [loading, setLoading] = useState(false);
  const [continuousUntil, setContinuousUntil] = useState(0);
  const [starting, setStarting] = useState(false);
  const [tick, setTick] = useState(() => platformNow());

  const leftSec = Math.max(0, Math.ceil((continuousUntil - tick) / 1000));

  useEffect(() => {
    if (!leftSec) return;
    const t = setTimeout(() => setTick(platformNow()), 1000);
    return () => clearTimeout(t);
  }, [leftSec, tick]);

  useEffect(() => {
    if (!sn || !online) {
      setHb(undefined);
      onGrade?.("none");
      return;
    }
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      setLoading(true);
      try {
        const rep = await getDeviceReport(sn, deviceType, undefined, { signal: ac.signal, priority: "high" });
        if (!ac.signal.aborted && rep.angle) {
          setHb(rep.angle);
          onGrade?.(evaluate(rep.angle, installType).grade);
        } else if (!ac.signal.aborted) {
          onGrade?.("none");
        }
      } catch (e) {
        if (ac.signal.aborted || isAbortError(e)) return;
      } finally {
        if (!ac.signal.aborted) setLoading(false);
      }
      if (!ac.signal.aborted) {
        timer = setTimeout(poll, leftSec > 0 ? 2500 : 5000);
      }
    };
    poll();
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sn, deviceType, installType, online, leftSec > 0]);

  async function startContinuous() {
    if (!sn) return;
    setStarting(true);
    try {
      await writeDeviceProperties(sn, [{ propertyName: "QL_radar_install", value: 1 }], false);
      const now = platformNow();
      setContinuousUntil(now + CONTINUOUS_MS);
      setTick(now);
      message.success("已开启实时角度上报（持续约 70 秒），现在可以边调支架边看变化");
    } catch (e) {
      message.error(`开启失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setStarting(false);
    }
  }

  if (!online || !sn) {
    return (
      <div className="setup-angle-box offline">
        <div className="setup-angle-head">
          <span>
            <CompassOutlined /> 安装角度校准
          </span>
          <Tag>设备未上线</Tag>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          设备尚未联网，暂无法读取实时倾角。标准要求：{installType === 1 ? "侧装向下俯角 22°（±2°）" : "顶装完全水平（±2°）"}，上线后可在设备页复查。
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
          {ev && (
            <Tag color={ev.grade === "ok" ? "success" : ev.grade === "warn" ? "warning" : "error"} style={{ marginLeft: 8 }}>
              {ev.grade === "ok" && <CheckCircleFilled style={{ marginRight: 4 }} />}
              {GRADE_TEXT[ev.grade]}
            </Tag>
          )}
        </span>
        <span className="setup-angle-btns">
          {slim && (
            <Button size="small" type={leftSec ? "default" : "primary"} ghost={!leftSec} loading={starting} icon={leftSec ? <SyncOutlined spin /> : undefined} onClick={startContinuous}>
              {leftSec ? `实时上报中 ${leftSec}s` : "开启实时调角度"}
            </Button>
          )}
          <span className="muted small">{hb ? `${formatPlatformAgo(hb.t)}更新` : loading ? "读取中…" : "等待上报"}</span>
        </span>
      </div>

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

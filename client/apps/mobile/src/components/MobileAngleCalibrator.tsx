import { useEffect, useRef } from "react";
import { CheckCircle2, Compass, RefreshCw } from "lucide-react";
import { formatPlatformAgo } from "@radar/core/runtime";
import type { Heartbeat } from "@radar/setup/api/device";
import { evaluate, GRADE_TEXT, signed } from "@radar/setup/devices/angle";
import { useLiveAngle } from "@radar/setup/hooks/useLiveAngle";
import { hapticSuccess, playLevelOkTone } from "../native/bridge";
import { useToast } from "./Toast";

function tipsFor(hb: Heartbeat, installType: 0 | 1): string[] {
  const ev = evaluate(hb, installType);
  if (ev.grade === "ok") return ["角度非常标准（三轴偏差均在 ±2° 内），可以拧紧支架了"];
  const tips: string[] = [];
  const ax = ev.axes.find((a) => a.k === "x")!;
  const ay = ev.axes.find((a) => a.k === "y")!;
  if (installType === 1) {
    if (Math.abs(ay.dev) > ev.tol) {
      const pitch = 90 - ay.value;
      tips.push(
        pitch > 22
          ? `俯角偏大（当前 ${pitch.toFixed(1)}° / 标准 22°）：请往上抬约 ${(pitch - 22).toFixed(1)}°`
          : `俯角偏小（当前 ${pitch.toFixed(1)}° / 标准 22°）：请往下压约 ${(22 - pitch).toFixed(1)}°`,
      );
    }
    if (Math.abs(ax.dev) > ev.tol) {
      tips.push(
        ax.dev > 0 ? `左右歪了（x ${signed(ax.dev)}）：请向左调平` : `左右歪了（x ${signed(ax.dev)}）：请向右调平`,
      );
    }
  } else {
    tips.push(`顶装未完全水平（x ${signed(ax.dev)}，y ${signed(ay.dev)}）：请把气泡调进绿色圆圈`);
  }
  return tips.length ? tips : ["接近临界值，再微调一点更准"];
}

export function MobileAngleCalibrator({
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
  onGrade?: (g: "ok" | "warn" | "bad" | "none") => void;
}) {
  const toast = useToast();
  const prevGradeRef = useRef<"ok" | "warn" | "bad" | "none">("none");

  const { hb, loading, error, canContinuous, continuousDurationSec, continuousLeft, starting, ackNote, liveCount, startContinuous, refreshNow } = useLiveAngle({
    sn,
    deviceType,
    deviceId,
    roomId,
    active: !!sn,
    onNewSample: (sample) => {
      const g = evaluate(sample, installType).grade;
      if (g === "ok" && prevGradeRef.current !== "ok" && prevGradeRef.current !== "none") {
        hapticSuccess();
        playLevelOkTone();
        toast("安装角度已达标（±2° 内）！", "ok");
      }
      prevGradeRef.current = g;
      onGrade?.(g);
    },
  });

  useEffect(() => {
    if (!hb) {
      prevGradeRef.current = "none";
      onGrade?.("none");
      return;
    }
    const g = evaluate(hb, installType).grade;
    prevGradeRef.current = g;
    onGrade?.(g);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installType, hb?.t]);

  async function handleStart() {
    const res = await startContinuous();
    toast(res.message, res.ok ? "ok" : "err");
  }

  if (!sn) {
    return (
      <div className="m-info-banner">
        未选择设备。标准：{installType === 1 ? "侧装向下俯角 22°（±2°）" : "顶装完全水平（±2°）"}。
      </div>
    );
  }

  const ev = hb ? evaluate(hb, installType) : undefined;
  const tips = hb ? tipsFor(hb, installType) : [];
  const ax = ev?.axes.find((a) => a.k === "x");
  const ay = ev?.axes.find((a) => a.k === "y");

  const clampB = (v: number) => Math.max(-38, Math.min(38, v * 5));
  const bx = ax ? clampB(ax.dev) : 0;
  const by = ay ? clampB(ay.dev) : 0;
  const color = ev?.grade === "ok" ? "#1F9D55" : ev?.grade === "warn" ? "#D97706" : "#D93036";

  return (
    <div>
      <div className="m-row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
        <div className="m-row" style={{ gap: 6, minWidth: 0 }}>
          <Compass size={16} color="var(--rc-primary)" />
          <b style={{ fontSize: 14 }}>实时安装角度</b>
          {ev && (
            <span className={`m-chip ${ev.grade === "ok" ? "ok" : ev.grade === "warn" ? "warn" : "err"}`}>
              {ev.grade === "ok" && <CheckCircle2 size={12} />}
              {GRADE_TEXT[ev.grade]}
            </span>
          )}
        </div>
        <div className="m-row" style={{ gap: 6 }}>
          <span className="small muted">{hb ? `${formatPlatformAgo(hb.t)}更新` : loading ? "读取中…" : "等待上报"}</span>
          <button
            type="button"
            className="m-icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => void refreshNow()}
            aria-label="立即刷新角度"
          >
            <RefreshCw size={13} className={loading ? "spin" : undefined} />
          </button>
        </div>
      </div>

      {!online && (
        <div className="m-warn-banner" style={{ marginBottom: 10 }}>
          平台当前显示设备离线（列表可能有延迟），仍可尝试读取历史角度或触发上报。
        </div>
      )}

      {canContinuous && (
        <button
          type="button"
          className={`m-btn m-btn-block ${continuousLeft ? "m-btn-soft" : "m-btn-primary"}`}
          style={{ marginBottom: 10 }}
          disabled={starting}
          onClick={() => void handleStart()}
        >
          <RefreshCw size={15} className={continuousLeft || starting ? "spin" : undefined} />
          {starting
            ? "正在下发实时上报指令…"
            : continuousLeft
              ? `实时上报中 ${continuousLeft}s${liveCount > 0 ? ` · 已收 ${liveCount} 帧` : " · 等待首帧…"}`
              : `开启 ${continuousDurationSec} 秒实时调角度`}
        </button>
      )}

      {ackNote && (
        <div className="m-info-banner" style={{ marginBottom: 10 }}>
          {ackNote}
        </div>
      )}

      {error && (
        <div className="m-err-banner" style={{ marginBottom: 10 }}>
          读取角度失败：{error}
        </div>
      )}

      {ev ? (
        <>
          <div style={{ display: "flex", justifyContent: "center", gap: 18, alignItems: "center", padding: "8px 0 12px" }}>
            {/* 气泡水平仪 */}
            <svg width={128} height={128} viewBox="-64 -64 128 128">
              <circle cx={0} cy={0} r={58} fill="#F6F7FB" stroke="#E4E6EF" strokeWidth={2} />
              <circle cx={0} cy={0} r={22} fill="rgba(31,157,85,0.12)" stroke="#1F9D55" strokeWidth={1.5} strokeDasharray="4 3" />
              <line x1={-52} y1={0} x2={52} y2={0} stroke="#CBD0E0" strokeWidth={1} />
              <line x1={0} y1={-52} x2={0} y2={52} stroke="#CBD0E0" strokeWidth={1} />
              <circle cx={bx} cy={by} r={10} fill={color} stroke="#fff" strokeWidth={2} />
            </svg>

            {/* 侧装俯角指示 */}
            {installType === 1 && ay && (
              <svg width={140} height={120} viewBox="-10 -10 140 120">
                <line x1={12} y1={18} x2={12} y2={102} stroke="#1B1D2E" strokeWidth={3} strokeLinecap="round" />
                <line x1={12} y1={52} x2={98} y2={52} stroke="#CBD0E0" strokeWidth={1.5} strokeDasharray="4 4" />
                <path d="M12,52 L92,81 A85,85 0 0,1 89,89 Z" fill="rgba(31,157,85,0.22)" />
                <line
                  x1={12}
                  y1={52}
                  x2={12 + Math.cos(((90 - ay.value) * Math.PI) / 180) * 78}
                  y2={52 + Math.sin(((90 - ay.value) * Math.PI) / 180) * 78}
                  stroke={color}
                  strokeWidth={4}
                  strokeLinecap="round"
                />
                <text x={56} y={28} fontSize={12} fontWeight={700} fill={color}>
                  俯角 {(90 - ay.value).toFixed(1)}°
                </text>
                <text x={56} y={44} fontSize={10} fill="#8A8FA8">
                  标准 22°±2°
                </text>
              </svg>
            )}
          </div>

          <div className="m-grid-3" style={{ marginBottom: 10 }}>
            {ev.axes.map((a) => (
              <div key={a.k} className="m-live-stat">
                <small>{a.k.toUpperCase()} 轴</small>
                <b className="mono" style={{ color: a.grade === "ok" ? "#17794A" : a.grade === "warn" ? "#9A5B00" : "#B4232A" }}>
                  {a.value.toFixed(1)}°
                </b>
                <small className="mono">{signed(a.dev)}</small>
              </div>
            ))}
          </div>

          {tips.map((t, i) => (
            <div
              key={i}
              className={ev.grade === "ok" ? "m-info-banner" : ev.grade === "warn" ? "m-warn-banner" : "m-err-banner"}
              style={ev.grade === "ok" ? { background: "var(--rc-online-bg)", color: "var(--rc-online-fg)", marginBottom: 6 } : { marginBottom: 6 }}
            >
              {t}
            </div>
          ))}
        </>
      ) : (
        <div className="m-info-banner">
          {canContinuous
            ? `暂未收到角度上报，点击上方「开启 ${continuousDurationSec} 秒实时调角度」或等待设备主动上报。`
            : "正在等待雷达心跳上报安装角度（通常每分钟上报一次）…"}
        </div>
      )}
    </div>
  );
}

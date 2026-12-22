import { AlertCircle, CheckCircle2, Clock, Loader2, MinusCircle, QrCode, RotateCcw, TriangleAlert } from "lucide-react";
import type { QlConfig } from "@radar/setup/rooms/qinglan";
import type { SetupRunResult, TaskState } from "@radar/setup/setup/engine";
import { LiveVerifyCanvas } from "./LiveVerifyCanvas";

export function SetupExecutionView({
  sn,
  roomWidthM,
  roomLongM,
  qlConfig,
  running,
  tasks,
  result,
  fatalError,
  onRetry,
  onNextRadar,
  onDone,
}: {
  sn: string;
  roomWidthM: number;
  roomLongM: number;
  qlConfig?: QlConfig;
  running: boolean;
  tasks: TaskState[];
  result?: SetupRunResult;
  fatalError?: string;
  onRetry: () => void;
  onNextRadar: () => void;
  onDone: () => void;
}) {
  const doneCount = tasks.filter((t) => t.status === "ok" || t.status === "warn" || t.status === "skip").length;
  const pct = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;
  const hasErr = !!fatalError || !!result?.hasError;

  return (
    <>
      <div className="m-scroll has-sticky m-exec-scroll">
        <div className="m-card">
          <div className="m-card-head">
            <h3>
              {running ? "正在一键自动配置…" : hasErr ? "配置完成（部分项需重试）" : "一键配置已完成！"}
            </h3>
            <span className="m-chip primary">{doneCount} / {tasks.length}</span>
          </div>
          <div className="m-progress">
            <i className={hasErr ? "err" : !running ? "ok" : ""} style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div className="m-card" style={{ padding: "12px 12px 4px" }}>
          {tasks.map((t) => (
            <div key={t.key} className={`m-task-item ${t.status}`}>
              <div style={{ marginTop: 1, flexShrink: 0 }}>
                {t.status === "pending" && <Clock size={17} color="var(--md-outline)" />}
                {t.status === "running" && <Loader2 size={17} color="var(--md-primary)" className="spin" />}
                {t.status === "ok" && <CheckCircle2 size={17} color="var(--md-ok-dot)" />}
                {t.status === "warn" && <TriangleAlert size={17} color="var(--md-warn-dot)" />}
                {t.status === "error" && <AlertCircle size={17} color="var(--md-error)" />}
                {t.status === "skip" && <MinusCircle size={17} color="var(--md-outline)" />}
              </div>
              <div className="m-task-body">
                <b>{t.title}</b>
                {t.detail && <small>{t.detail}</small>}
              </div>
            </div>
          ))}
        </div>

        {fatalError && (
          <div className="m-err-banner" style={{ marginBottom: 12 }}>
            执行中断：{fatalError}
          </div>
        )}

        {!running && (result?.hasError || result?.hasWarn || fatalError) && (
          <button type="button" className="m-btn m-btn-soft m-btn-block" style={{ marginBottom: 12 }} onClick={onRetry}>
            <RotateCcw size={15} /> {result?.hasError || fatalError ? "重试失败项" : "重新下发待补发项"}
          </button>
        )}

        {/* 配置完成后直接展示实时平面图验收 */}
        {!running && result && (
          <div className="m-card">
            <div className="m-card-head">
              <h3>实时平面图验收</h3>
              <span className="m-chip ok">{result.roomName}</span>
            </div>
            <LiveVerifyCanvas sn={sn} roomWidthM={roomWidthM} roomLongM={roomLongM} config={qlConfig} />
          </div>
        )}
      </div>

      {!running && (
        <div className="m-sticky-cta">
          <button type="button" className="m-btn" style={{ flex: 1 }} onClick={onDone}>
            返回首页
          </button>
          <button type="button" className="m-btn m-btn-primary" style={{ flex: 1.5 }} onClick={onNextRadar}>
            <QrCode size={16} /> 继续配下一台
          </button>
        </div>
      )}
    </>
  );
}

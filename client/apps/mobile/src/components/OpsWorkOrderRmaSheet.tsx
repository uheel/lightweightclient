import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, Loader2, QrCode, TriangleAlert, Wrench } from "lucide-react";
import type { Radar } from "@radar/setup/api/device";
import type { QlConfig as RadarLayoutConfig } from "@radar/setup/rooms/qinglan";
import { BottomSheet } from "./BottomSheet";
import { useToast } from "./Toast";
import { isNativeMobile, nativeScanBarcode } from "../native/bridge";
import { executeFullRmaMigration, type RmaStepState } from "../ops/rmaMigration";

export function OpsWorkOrderRmaSheet({
  open,
  onClose,
  initialOldSn,
  oldDeviceHint,
  layoutHint,
  roomMetaHint,
  onCompleted,
}: {
  open: boolean;
  onClose: () => void;
  initialOldSn?: string;
  oldDeviceHint?: Radar;
  layoutHint?: RadarLayoutConfig;
  roomMetaHint?: { buildingId?: string; buildingName?: string; floorId?: string; floorName?: string; roomId?: string; roomName?: string };
  onCompleted?: () => void;
}) {
  const toast = useToast();
  const [oldSn, setOldSn] = useState(initialOldSn ?? "");
  const [newSn, setNewSn] = useState("");
  const [reissueToNew, setReissueToNew] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [steps, setSteps] = useState<RmaStepState[]>([]);
  const [doneMsg, setDoneMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setDoneMsg("");
    setSteps([]);
    setNewSn("");
    setOldSn(initialOldSn ?? oldDeviceHint?.sn ?? "");
  }, [open, initialOldSn, oldDeviceHint?.sn]);

  async function scanInto(setter: (v: string) => void) {
    if (!isNativeMobile()) {
      toast("当前为浏览器调试模式，请手动输入 SN 或在安卓 App 内使用扫码", "info");
      return;
    }
    try {
      const parsed = await nativeScanBarcode();
      if (parsed?.sn) setter(parsed.sn);
    } catch (e) {
      toast(`扫码失败：${e instanceof Error ? e.message : String(e)}`, "err");
    }
  }

  async function handleCommitRma() {
    if (!oldSn.trim() || !newSn.trim()) {
      return toast("请填写旧机 SN 与新备机 SN", "warn");
    }
    setSubmitting(true);
    setDoneMsg("");
    try {
      const res = await executeFullRmaMigration({
        oldSn: oldSn.trim(),
        newSn: newSn.trim(),
        reissueToNew,
        oldDeviceHint,
        layoutHint,
        roomMetaHint,
        onProgress: setSteps,
      });
      setDoneMsg(res.summary);
      toast("一键换机已完成", "ok");
      onCompleted?.();
    } catch (e) {
      toast(`换机失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <BottomSheet open={open} title="一键扫码换机" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {doneMsg ? (
          <div className="m-info-banner" style={{ borderColor: "#10b981" }}>
            <div className="m-row" style={{ gap: 6, fontWeight: 700 }}>
              <CheckCircle2 size={16} color="#10b981" /> {doneMsg}
            </div>
          </div>
        ) : (
          <>
            <div className="small muted">
              自动联动业务平台完成新备机入库、房间/床位绑定迁移、平面图槽位替换、区域配置下发及旧机解绑。
            </div>

            <div>
              <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>1. 待换下旧机 SN</div>
              <div className="m-row" style={{ gap: 6 }}>
                <input
                  className="m-input mono"
                  value={oldSn}
                  onChange={(e) => setOldSn(e.target.value)}
                  placeholder="输入或扫码旧机 SN"
                  style={{ flex: 1 }}
                />
                <button type="button" className="m-btn m-btn-soft" onClick={() => void scanInto(setOldSn)}>
                  <QrCode size={15} />
                </button>
              </div>
            </div>

            <div>
              <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>2. 替换新备机 SN（支持新拆箱未入库备机）</div>
              <div className="m-row" style={{ gap: 6 }}>
                <input
                  className="m-input mono"
                  value={newSn}
                  onChange={(e) => setNewSn(e.target.value)}
                  placeholder="输入或扫码同型号新备机 SN"
                  style={{ flex: 1 }}
                />
                <button type="button" className="m-btn m-btn-soft" onClick={() => void scanInto(setNewSn)}>
                  <QrCode size={15} />
                </button>
              </div>
            </div>

            <label className="m-row small" style={{ gap: 8 }}>
              <input type="checkbox" checked={reissueToNew} onChange={(e) => setReissueToNew(e.target.checked)} />
              <span>新机在线时立即补发继承的房间区域配置</span>
            </label>

            <button
              type="button"
              className="m-btn m-btn-primary m-btn-block"
              disabled={submitting}
              onClick={() => void handleCommitRma()}
            >
              <Wrench size={15} /> {submitting ? "正在执行换机迁移…" : "一键换机并继承配置"}
            </button>
          </>
        )}

        {steps.length > 0 && (
          <div className="m-card" style={{ marginBottom: 0, padding: "10px 12px 4px" }}>
            {steps.map((st) => (
              <div key={st.key} className={`m-task-item ${st.status}`}>
                <div style={{ marginTop: 1, flexShrink: 0 }}>
                  {st.status === "pending" && <Clock size={15} color="var(--md-outline)" />}
                  {st.status === "running" && <Loader2 size={15} color="var(--md-primary)" className="spin" />}
                  {st.status === "ok" && <CheckCircle2 size={15} color="var(--md-ok-dot)" />}
                  {st.status === "warn" && <TriangleAlert size={15} color="var(--md-warn-dot)" />}
                  {st.status === "error" && <AlertCircle size={15} color="var(--md-error)" />}
                </div>
                <div className="m-task-body">
                  <b style={{ fontSize: 13 }}>{st.label}</b>
                  {st.detail && <small>{st.detail}</small>}
                </div>
              </div>
            ))}
          </div>
        )}

        {doneMsg && (
          <button type="button" className="m-btn m-btn-primary m-btn-block" onClick={onClose}>
            完成返回
          </button>
        )}
      </div>
    </BottomSheet>
  );
}

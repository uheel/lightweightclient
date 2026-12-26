import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck, ShieldOff } from "lucide-react";
import {
  loadDeviceAlarms,
  toggleDeviceAlarm,
  type ConfiguredAlarmItem,
} from "../../care/deviceAlarms";
import type { CareRoomDevice } from "../../care/roomModel";
import { hapticLight } from "../../native/bridge";
import { useToast } from "../Toast";

interface DeviceAlarmState {
  loading: boolean;
  error?: string;
  items: ConfiguredAlarmItem[];
}

/**
 * 房间内已配置告警开关模块：
 * - 按房间内单个设备分组，仅显示该设备已配置的告警（未配置的告警完全不可见）
 * - 关闭单条告警不删除场景，只清空执行动作；再次开启时恢复执行动作
 */
export function RoomAlarmSwitches({
  orgId,
  devices,
  active,
}: {
  orgId: string;
  devices: CareRoomDevice[];
  active: boolean;
}) {
  const toast = useToast();
  const [byDevice, setByDevice] = useState<Record<string, DeviceAlarmState>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingOff, setPendingOff] = useState<{ dev: CareRoomDevice; item: ConfiguredAlarmItem } | null>(null);

  const deviceKey = devices.map((d) => d.radar.id).join(",");

  const loadAll = useCallback(
    async (force = false) => {
      if (!devices.length) return;
      if (force) setRefreshing(true);
      setByDevice((prev) => {
        const next = { ...prev };
        for (const d of devices) {
          if (!next[d.radar.id] || force) {
            next[d.radar.id] = {
              loading: true,
              items: next[d.radar.id]?.items ?? [],
            };
          }
        }
        return next;
      });

      await Promise.all(
        devices.map(async (d) => {
          try {
            const items = await loadDeviceAlarms(orgId, d.radar.id, force);
            setByDevice((prev) => ({ ...prev, [d.radar.id]: { loading: false, items } }));
          } catch (e) {
            setByDevice((prev) => ({
              ...prev,
              [d.radar.id]: {
                loading: false,
                items: prev[d.radar.id]?.items ?? [],
                error: e instanceof Error ? e.message : "读取告警失败",
              },
            }));
          }
        }),
      );
      if (force) setRefreshing(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orgId, deviceKey],
  );

  useEffect(() => {
    if (!active) {
      setPendingOff(null);
      return;
    }
    void loadAll(false);
  }, [active, loadAll]);

  useEffect(() => {
    if (!pendingOff) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPendingOff(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingOff]);

  async function executeToggle(dev: CareRoomDevice, item: ConfiguredAlarmItem, nextEnabled: boolean) {
    const opKey = `${dev.radar.id}|${item.key}`;
    if (busyKey) return;
    setBusyKey(opKey);
    try {
      const updated = await toggleDeviceAlarm({
        orgId,
        device: dev.radar,
        online: dev.online,
        item,
        nextEnabled,
      });
      setByDevice((prev) => ({
        ...prev,
        [dev.radar.id]: { loading: false, items: updated },
      }));
      toast(`${item.sceneName}已${nextEnabled ? "开启" : "关闭"}`, "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "操作失败，请稍后重试", "err");
    } finally {
      setBusyKey(null);
    }
  }

  function handleToggle(dev: CareRoomDevice, item: ConfiguredAlarmItem) {
    if (busyKey) return;
    if (!dev.online) {
      toast("该设备暂未连网，无法修改告警开关", "warn");
      return;
    }
    hapticLight();
    // 关闭告警时弹出二次确认，避免误触；开启直接生效
    if (item.enabled) {
      setPendingOff({ dev, item });
      return;
    }
    void executeToggle(dev, item, true);
  }

  const allItems = devices.flatMap((d) => byDevice[d.radar.id]?.items ?? []);
  const enabledCount = allItems.filter((x) => x.enabled).length;
  const totalCount = allItems.length;
  const anyLoading = devices.some((d) => byDevice[d.radar.id]?.loading && !(byDevice[d.radar.id]?.items.length));
  const multiDevice = devices.length > 1;

  return (
    <section className="m-care-section">
      <div className="m-care-sec-head">
        <div className="m-row" style={{ gap: 6 }}>
          {enabledCount > 0 ? (
            <ShieldCheck size={16} color="var(--md-primary)" />
          ) : (
            <ShieldOff size={16} color="var(--md-outline)" />
          )}
          <h3>告警守护</h3>
          {totalCount > 0 && (
            <span className="m-care-count-pill">
              已开 {enabledCount}/{totalCount}
            </span>
          )}
        </div>
        <button
          type="button"
          className="m-care-mini-btn"
          onClick={() => void loadAll(true)}
          disabled={refreshing || !!busyKey}
          aria-label="刷新告警配置"
        >
          <RefreshCw size={13} className={refreshing ? "spin" : undefined} />
        </button>
      </div>

      {anyLoading ? (
        <div className="m-care-alarm-empty">正在读取已配置告警…</div>
      ) : totalCount === 0 && !devices.some((d) => byDevice[d.radar.id]?.error) ? (
        <div className="m-care-alarm-empty">当前房间暂未配置设备告警</div>
      ) : (
        <div className="m-care-alarm-groups">
          {devices.map((dev) => {
            const st = byDevice[dev.radar.id];
            const items = st?.items ?? [];
            if (!multiDevice && items.length === 0 && !st?.error) return null;
            return (
              <div key={dev.radar.id} className="m-care-alarm-dev">
                {(multiDevice || !dev.online) && (
                  <div className="m-care-alarm-dev-head">
                    <span className="m-row" style={{ gap: 6 }}>
                      <i className={`m-care-dev-dot${dev.online ? " ok" : ""}`} />
                      <b>{dev.areaLabel}</b>
                    </span>
                    <small>{dev.online ? `${items.filter((x) => x.enabled).length}/${items.length} 已开启` : "设备离线"}</small>
                  </div>
                )}

                {st?.error ? (
                  <div className="m-care-alarm-err">{st.error}</div>
                ) : items.length === 0 ? (
                  <div className="m-care-alarm-none">未配置告警</div>
                ) : (
                  <div className="m-care-alarm-list">
                    {items.map((item) => {
                      const opKey = `${dev.radar.id}|${item.key}`;
                      const isBusy = busyKey === opKey;
                      const disabled = !dev.online || !!busyKey;
                      return (
                        <div key={item.key} className={`m-care-alarm-row${item.enabled ? "" : " off"}`}>
                          <div className="m-care-alarm-info">
                            <b>{item.sceneName}</b>
                            {item.hint && <small>{item.hint}</small>}
                          </div>
                          <div className="m-care-alarm-ctrl">
                            {isBusy && <Loader2 size={14} className="spin m-care-alarm-spin" />}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={item.enabled}
                              aria-label={`${item.sceneName}开关`}
                              disabled={disabled}
                              className={`m-switch${item.enabled ? " on" : ""}${disabled ? " disabled" : ""}`}
                              onClick={() => handleToggle(dev, item)}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {pendingOff &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="m-confirm-mask"
            role="dialog"
            aria-modal="true"
            aria-labelledby="m-alarm-off-title"
            onClick={() => setPendingOff(null)}
          >
            <div className="m-confirm-dialog" onClick={(e) => e.stopPropagation()}>
              <div className="m-confirm-icon">
                <AlertTriangle size={22} />
              </div>
              <h4 id="m-alarm-off-title">关闭「{pendingOff.item.sceneName}」？</h4>
              <p>
                {multiDevice
                  ? `关闭「${pendingOff.dev.areaLabel}」的「${pendingOff.item.sceneName}」后，该项告警将暂停提醒，可随时再次开启。`
                  : `关闭后将暂停「${pendingOff.item.sceneName}」提醒，确认需要关闭吗？可随时再次开启。`}
              </p>
              <div className="m-confirm-actions">
                <button
                  type="button"
                  className="m-btn"
                  onClick={() => setPendingOff(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-danger-solid"
                  onClick={() => {
                    const target = pendingOff;
                    setPendingOff(null);
                    void executeToggle(target.dev, target.item, false);
                  }}
                >
                  确认关闭
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}

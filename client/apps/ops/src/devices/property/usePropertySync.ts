import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App } from "antd";
import { formatPlatformDateTime, isAbortError, platformNow, realtime, type RealtimeState } from "@radar/core";
import {
  getPropertySchema,
  getStoredProperties,
  isResponseOk,
  readDeviceProperties,
  writeDeviceProperties,
  type DeviceResponse,
  type PropertyDef,
  type PropertySchema,
  type StoredProperty,
} from "../../api/device";
import { syncLayoutFromDevice } from "../../rooms/syncLayout";
import { useRefreshOn, type Topic } from "../../workspace/dataChange";
import { readString, STORAGE_KEYS, writeString } from "../../workspace/storage";
import type { PlanCtx } from "../propertyEditors";
import { BUSY, BUSY_RETRY_MS, groupsOf, readable, TIMEOUT_MS, UNGROUPED, type Command, type Delivery, type DeviceValue } from "./helpers";

interface Pending {
  command: Command;
  names: string[];
  seq?: string;
  /** seq 还没回来时先到的应答 */
  buffer: DeviceResponse[];
  timer: number;
  off: () => void;
}

const CONFIG: Topic[] = ["config"];
const GROUP_KEY = STORAGE_KEYS.propGroup;

/**
 * 设备属性读写、SignalR 应答匹配（含 seq 先到缓冲、30s 超时、code 103 忙自动重发）与平台记录同步。
 */
export function usePropertySync({
  sn,
  roomId,
  focusProp,
  onLayoutSynced,
}: {
  sn: string;
  roomId?: string;
  focusProp?: { name: string; seq: number };
  onLayoutSynced?: () => void;
}) {
  const { message, notification } = App.useApp();
  const [schema, setSchema] = useState<PropertySchema>();
  const [loadError, setLoadError] = useState<string>();
  const [group, setGroup] = useState<string>();
  const [stored, setStored] = useState<Record<string, StoredProperty>>({});
  const [device, setDevice] = useState<Record<string, DeviceValue>>({});
  /** 本地改过的值 */
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  /** JSON 输入框里解析不了的内容 */
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [delivery, setDelivery] = useState<Record<string, Delivery>>({});
  /** 最近一次读取时设备没有返回的属性（固件不支持） */
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Command>();
  /** 撤销、读取后让 JSON 输入框按新值重建 */
  const [rev, setRev] = useState(0);
  const [rtState, setRtState] = useState<RealtimeState>(realtime.state);
  /** 还没下发的房间布置改动（顶装 / 侧装互换后的朝向、雷达位置） */
  const [planEdit, setPlanEdit] = useState<Partial<PlanCtx>>();

  const pending = useRef<Pending>(undefined);
  /** 这次下发已经因为设备忙（code 103）自动重发过一次 */
  const retried = useRef(false);
  /** 按房间布置下发时直接给的值（不经过 edits），重发和应答时都用它 */
  const forced = useRef<Record<string, unknown>>(undefined);
  const planEditRef = useRef(planEdit);
  planEditRef.current = planEdit;
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const storedRef = useRef(stored);
  storedRef.current = stored;

  useEffect(() => realtime.onState((s) => setRtState(s)), []);

  const focusSeen = useRef(0);
  useEffect(() => {
    if (!schema || !focusProp || focusProp.seq === focusSeen.current) return;
    const p = schema.properties.find((x) => x.propertyName === focusProp.name);
    if (!p) return;
    focusSeen.current = focusProp.seq;
    setGroup(p.propertyGroupStringCode && groupsOf(schema).some((g) => g.value === p.propertyGroupStringCode) ? p.propertyGroupStringCode : UNGROUPED);
  }, [schema, focusProp]);

  const loadAcRef = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    loadAcRef.current?.abort();
    const ac = new AbortController();
    loadAcRef.current = ac;
    setLoadError(undefined);
    try {
      const s = await getPropertySchema(sn, { signal: ac.signal });
      if (ac.signal.aborted) return;
      setSchema(s);
      setStored(s.values);
      const saved = readString(GROUP_KEY);
      const codes = groupsOf(s).map((g) => g.value);
      setGroup((cur) => (cur && codes.includes(cur) ? cur : saved && codes.includes(saved) ? saved : codes[0]));
    } catch (e) {
      if (ac.signal.aborted || isAbortError(e)) return;
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, [sn]);

  function finish(p?: Pending) {
    if (!p || pending.current !== p) return false;
    pending.current = undefined;
    clearTimeout(p.timer);
    p.off();
    setBusy(undefined);
    return true;
  }

  // 换设备：清掉上一台的状态和等待中的指令
  useEffect(() => {
    setSchema(undefined);
    setStored({});
    setDevice({});
    setEdits({});
    setErrors({});
    setDelivery({});
    setMissing(new Set());
    load();
    return () => {
      loadAcRef.current?.abort();
      finish(pending.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sn]);

  /** 报文键（别名）→ 属性名 */
  const byKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of schema?.properties ?? []) {
      m.set(p.propertyName, p.propertyName);
      if (p.aliasName) m.set(p.aliasName, p.propertyName);
    }
    return m;
  }, [schema]);

  const base = (name: string) => (name in device ? device[name].value : stored[name]?.value);
  const valueOf = (name: string) => (name in edits ? edits[name] : base(name));

  function setValue(name: string, v: unknown) {
    setEdits((e) => ({ ...e, [name]: v }));
    setDelivery((d) => {
      if (!d[name] || d[name].status === "pending") return d;
      const { [name]: _, ...rest } = d;
      return rest;
    });
  }

  function setError(name: string, err?: string) {
    setErrors((e) => {
      if (!err) {
        const { [name]: _, ...rest } = e;
        return rest;
      }
      return { ...e, [name]: err };
    });
  }

  function markDelivery(names: string[], d: Delivery) {
    setDelivery((cur) => {
      const next = { ...cur };
      for (const n of names) next[n] = d;
      return next;
    });
  }

  const refreshStored = useCallback(() => {
    getStoredProperties(sn).then(setStored, () => {});
  }, [sn]);

  // 房间诊断、批量场景写了配置：只换平台记录，正在改的值不动
  useRefreshOn(CONFIG, refreshStored);

  function applyDevice(data: Record<string, unknown>, how: DeviceValue["how"]) {
    const at = platformNow();
    const got: Record<string, DeviceValue> = {};
    for (const [k, v] of Object.entries(data)) {
      const name = byKey.get(k) ?? k;
      got[name] = { value: v, at, how, before: storedRef.current[name]?.value };
    }
    setDevice((d) => ({ ...d, ...got }));
    setEdits((e) => {
      const next = { ...e };
      for (const n of Object.keys(got)) delete next[n];
      return next;
    });
    setErrors((e) => {
      const next = { ...e };
      for (const n of Object.keys(got)) delete next[n];
      return next;
    });
    setRev((r) => r + 1);
    return new Set(Object.keys(got));
  }

  function applyRead(names: string[], data: Record<string, unknown>) {
    const got = applyDevice(data, "read");
    setDelivery((cur) => {
      const next = { ...cur };
      for (const n of got) if (next[n]?.status !== "pending") delete next[n];
      return next;
    });
    const miss = names.filter((n) => !got.has(n));
    setMissing((cur) => {
      const next = new Set(cur);
      for (const n of names) next.delete(n);
      for (const n of miss) next.add(n);
      return next;
    });
    if (miss.length) message.success(`已读取设备上的当前值，${miss.length} 项设备没有返回`);
    else message.success("已读取设备上的当前值");
    refreshStored();
  }

  function begin(command: Command, names: string[]) {
    if (pending.current) {
      message.warning("上一条指令还在等设备应答，请稍后再试");
      return;
    }
    const p: Pending = { command, names, buffer: [], timer: 0, off: () => {} };
    p.off = realtime.on("DeviceResponse", (payload) => {
      const r = payload as DeviceResponse;
      if (pending.current !== p || r?.sn !== sn || r.command !== command) return;
      if (p.seq === undefined) p.buffer.push(r);
      else if (String(r.seq) === p.seq) complete(p, r);
    });
    p.timer = window.setTimeout(() => {
      if (!finish(p)) return;
      if (command === "set-property") {
        forced.current = undefined;
        markDelivery(p.names, { status: "timeout", at: platformNow() });
        refreshStored();
      }
      notification.warning({
        message: command === "get-property" ? "读取设备属性" : "下发设备属性",
        description: "30 秒内没有收到设备应答。请确认设备在线；下发的结果可以在通信日志里查看。",
      });
    }, TIMEOUT_MS);
    pending.current = p;
    setBusy(command);
    return p;
  }

  /** 接口返回 seq 后，检查是否已有先到的应答 */
  function gotSeq(p: Pending, seq: unknown) {
    p.seq = String(seq);
    const hit = p.buffer.find((r) => String(r.seq) === p.seq);
    if (hit) complete(p, hit);
  }

  function complete(p: Pending, r: DeviceResponse) {
    if (!finish(p)) return;
    const ok = isResponseOk(r.code);
    if (p.command === "get-property") {
      if (ok) {
        applyRead(p.names, (r.data ?? {}) as Record<string, unknown>);
      } else {
        notification.error({ message: "读取设备属性失败", description: `${r.message ?? ""}（code ${r.code}）`, duration: 10 });
      }
      return;
    }
    const now = platformNow();
    if (ok) {
      markDelivery(p.names, { status: "ok", at: now });
      const written: Record<string, unknown> = {};
      const fromLayout = forced.current;
      for (const n of p.names) written[n] = fromLayout ? fromLayout[n] : editsRef.current[n];
      forced.current = undefined;
      applyDevice(written, "write");
      message.success(fromLayout ? "设备已按房间布置更新安装配置和区域" : "设备已接收下发的属性");
      const pe = planEditRef.current;
      setPlanEdit(undefined);
      // 按布置下发时布置本身就是来源，不用写回
      if (roomId && !fromLayout && ("QL_radar_area" in written || "QL_radar_config" in written)) {
        const mount = pe?.facing !== undefined ? { facing: pe.facing, radar: pe.room?.radar } : undefined;
        syncLayoutFromDevice(roomId, sn, { config: written.QL_radar_config, area: written.QL_radar_area }, mount, pe?.zones).then(
          (res) => {
            if (res.changed) {
              message.success("已同步到房间布置，平台的房间图也会跟着变");
              onLayoutSynced?.();
            } else if (res.note) notification.warning({ message: "房间布置没有同步", description: res.note, duration: 10 });
          },
          (e) => notification.error({ message: "同步房间布置失败", description: e instanceof Error ? e.message : String(e), duration: 10 }),
        );
      }
    } else if (r.code === BUSY && !retried.current) {
      retried.current = true;
      markDelivery(p.names, { status: "pending" });
      message.info(`设备还在应用上一条设置，${BUSY_RETRY_MS / 1000} 秒后自动重发`);
      const defs = (schema?.properties ?? []).filter((d) => p.names.includes(d.propertyName));
      window.setTimeout(() => doWriteRef.current(defs, false, true), BUSY_RETRY_MS);
      return;
    } else {
      const isBusy = r.code === BUSY;
      forced.current = undefined;
      markDelivery(p.names, { status: "error", at: now, error: isBusy ? "设备一直在忙，没有接受（code 103），请过一会儿再下发" : `${r.message ?? "下发失败"}（code ${r.code}）` });
      notification.error({ message: "下发设备属性失败", description: isBusy ? "设备一直在忙，没有接受这次设置（code 103）。请过一会儿再下发。" : `${r.message ?? ""}（code ${r.code}）`, duration: 10 });
    }
    refreshStored();
  }

  async function read(all: boolean, rows: PropertyDef[]) {
    const names = (schema?.properties ?? [])
      .filter((p) => readable(p) && (all || rows.includes(p)))
      .map((p) => p.propertyName);
    if (!names.length) return message.info("这一组没有能从设备读取的属性");
    const p = begin("get-property", names);
    if (!p) return;
    try {
      const data = await readDeviceProperties(sn, names);
      if (pending.current !== p) return;
      if (data && typeof data === "object") {
        finish(p);
        applyRead(names, data as Record<string, unknown>);
      } else if (data === undefined || data === null || data === "") {
        finish(p);
        message.error("读取指令没有返回序列号，请稍后重试");
      } else {
        gotSeq(p, data);
      }
    } catch (e) {
      if (finish(p)) message.error(`读取失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function doWrite(list: PropertyDef[], saveOnly: boolean, isRetry = false, values?: Record<string, unknown>) {
    if (!isRetry) {
      retried.current = false;
      forced.current = values;
    }
    const names = list.map((p) => p.propertyName);
    const props = names.map((n) => ({ propertyName: n, value: forced.current ? forced.current[n] : valueOf(n) }));
    const p = saveOnly ? undefined : begin("set-property", names);
    if (!saveOnly && !p) return;
    if (p) markDelivery(names, { status: "pending" });
    try {
      const data = await writeDeviceProperties(sn, props, saveOnly);
      if (!p || data === -1 || data === "-1") {
        if (p) finish(p);
        const written: Record<string, unknown> = {};
        for (const x of props) written[x.propertyName] = x.value;
        setEdits((e) => {
          const next = { ...e };
          for (const n of names) delete next[n];
          return next;
        });
        setStored((s) => {
          const next = { ...s };
          for (const n of names) next[n] = { ...next[n], value: written[n], deliveryStatus: 2, deliveryAt: formatPlatformDateTime(platformNow()) };
          return next;
        });
        markDelivery(names, { status: "ok", at: platformNow() });
        message.success("已保存");
        refreshStored();
        return;
      }
      if (pending.current !== p) return;
      if (data === undefined || data === null || data === "") {
        finish(p);
        markDelivery(names, { status: "error", at: platformNow(), error: "没有返回序列号" });
        message.error("下发指令没有返回序列号，请稍后重试");
        return;
      }
      message.info("已下发，等待设备应答…");
      gotSeq(p, data);
    } catch (e) {
      if (p && !finish(p)) return;
      forced.current = undefined;
      markDelivery(names, { status: "error", at: platformNow(), error: e instanceof Error ? e.message : String(e) });
      message.error(`下发失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const doWriteRef = useRef(doWrite);
  doWriteRef.current = doWrite;

  function undo() {
    setPlanEdit(undefined);
    setEdits({});
    setErrors({});
    setRev((r) => r + 1);
  }

  function pickGroup(g: string) {
    setGroup(g);
    writeString(GROUP_KEY, g);
  }

  function clearEditsFor(list: PropertyDef[]) {
    setEdits((e) => {
      const next = { ...e };
      for (const p of list) delete next[p.propertyName];
      return next;
    });
  }

  return {
    schema,
    loadError,
    group,
    stored,
    device,
    edits,
    errors,
    delivery,
    missing,
    busy,
    rev,
    rtState,
    planEdit,
    setPlanEdit,
    hasPending: () => !!pending.current,
    load,
    base,
    valueOf,
    setValue,
    setError,
    read,
    doWrite,
    undo,
    pickGroup,
    clearEditsFor,
  };
}

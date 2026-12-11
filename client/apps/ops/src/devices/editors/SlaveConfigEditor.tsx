import { useEffect, useMemo, useState } from "react";
import { Button, Select } from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { getAllDevices, getDeviceTypeMap, getRadarTypes, type AnyDevice } from "../../api/device";
import { useGuide } from "../../guide/GuideContext";
import { onDataChanged } from "../../workspace/dataChange";
import { toArray, type Structured } from "./shared";

/** 列表里的一项：key 用来去重和删除 */
interface Linked {
  key: string;
  sn: string;
  name?: string;
  deviceType?: number;
  /** 写回时的原样数据 */
  raw: unknown;
}

/** 设备类型名、机构设备列表只取一次 */
let typeNames: Promise<Map<number, string>> | undefined;
let orgDevices: Promise<AnyDevice[]> | undefined;

// 增删设备后，下次点开选择框重新取机构设备列表
onDataChanged((topics) => {
  if (topics.includes("device")) orgDevices = undefined;
});

function useTypeNames() {
  const [m, setM] = useState<Map<number, string>>(new Map());
  useEffect(() => {
    typeNames ??= getDeviceTypeMap().catch(() => new Map());
    typeNames.then(setM);
  }, []);
  return m;
}

function linkedDevices(o: {
  read: (v: unknown) => Linked[];
  make: (d: AnyDevice) => unknown;
  max: number;
  noun: string;
  /** 只有这些设备类型能选；不给就是除雷达外都能选 */
  types?: Set<number>;
  /** 暂停添加（比如停售），给出原因；已绑的仍能移除 */
  paused?: string;
  /** 平台上还没有可选的设备时，给个按钮去设备管理添加（打开添加设备并默认选这个类型） */
  addType?: number;
}): Structured {
  return {
    wide: true,
    summary: (v) => {
      const l = o.read(v);
      return l.length ? `${l.length} 个：${l.map((x) => x.name || x.sn).join("、")}` : `没有${o.noun}`;
    },
    diff: (a, b) => {
      const x = o.read(a);
      const y = o.read(b);
      return [
        ...y.filter((d) => !x.some((q) => q.key === d.key)).map((d) => `添加 ${d.name || d.sn}`),
        ...x.filter((d) => !y.some((q) => q.key === d.key)).map((d) => `移除 ${d.name || d.sn}`),
      ];
    },
    Editor: function LinkedEditor({ value, onChange, disabled, sn }) {
      const read = o.read(value);
      const names = useTypeNames();
      const [devices, setDevices] = useState<AnyDevice[]>();
      // 只在真的去取设备列表时转圈（停售的环境传感器不取，不能一直转）
      const [loading, setLoading] = useState(false);
      const load = () => {
        // 雷达本身不能当子设备，列表里去掉雷达类的设备
        orgDevices ??= Promise.all([getAllDevices(), getRadarTypes().catch(() => [])])
          .then(([all, radar]) => {
            const r = new Set(radar.map((t) => t.value));
            return all.filter((d) => !r.has(d.deviceType));
          })
          .catch(() => {
            orgDevices = undefined;
            return [];
          });
        setLoading(true);
        orgDevices.then((d) => {
          setDevices(d);
          setLoading(false);
        });
      };
      // slave_config 只存外设 ID，名称从机构设备列表补上（列表只取一次）
      useEffect(() => {
        if (read.some((x) => !x.name)) load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      const list = read.map((x) => (x.name ? x : { ...x, name: devices?.find((d) => d.sn === x.sn)?.deviceName }));
      const options = useMemo(
        () =>
          (devices ?? [])
            .filter((d) => d.sn !== sn && (!o.types || o.types.has(d.deviceType)) && !list.some((x) => x.sn === d.sn || x.key === d.id))
            .map((d) => ({ value: d.sn, label: `${d.deviceName || d.sn} · ${names.get(d.deviceType) ?? d.deviceType} · ${d.sn}` })),
        [devices, list, names, sn],
      );
      const typeName = (t?: number) => (t ? (names.get(t) ?? `类型 ${t}`) : o.noun);
      const guide = useGuide();
      const add = (d: AnyDevice) => onChange([...list.map((q) => q.raw), o.make(d)]);
      return (
        <div className="st">
          <div className="st-chips">
            {list.map((x) => (
              <div key={x.key} className="st-chip">
                <span>
                  <b>{x.name && x.name !== x.sn ? x.name : typeName(x.deviceType)}</b>
                  <small className="mono muted">
                    {x.name && x.name !== x.sn ? `${typeName(x.deviceType)} · ` : ""}
                    {x.sn || x.key}
                  </small>
                </span>
                <Button size="small" type="text" danger icon={<DeleteOutlined />} disabled={disabled} title="移除" onClick={() => onChange(list.filter((q) => q.key !== x.key).map((q) => q.raw))} />
              </div>
            ))}
            {!list.length && <small className="muted">没有绑定{o.noun}。</small>}
          </div>
          {list.length < o.max && (
            <Select
              size="small"
              showSearch
              disabled={disabled || !!o.paused}
              value={null}
              placeholder={o.paused ?? `添加${o.noun}（还可添加 ${o.max - list.length} 个），按名称或 SN 搜索`}
              onFocus={load}
              loading={loading}
              options={options}
              optionFilterProp="label"
              notFoundContent={
                o.addType !== undefined && !loading ? (
                  <div className="muted" style={{ padding: "6px 4px", display: "flex", alignItems: "center", gap: 8 }}>
                    <span>没有可选的{o.noun}，先在设备管理里添加</span>
                    {guide && (
                      <Button size="small" type="link" icon={<PlusOutlined />} onMouseDown={(e) => e.preventDefault()} onClick={() => guide.go({ nav: "devices", action: "add", addType: o.addType, stay: true })}>
                        去添加
                      </Button>
                    )}
                  </div>
                ) : undefined
              }
              onChange={(v: string) => {
                const d = devices?.find((x) => x.sn === v);
                if (d) add(d);
              }}
              style={{ width: "100%", maxWidth: 620 }}
            />
          )}
        </div>
      );
    },
  };
}

const objects = (v: unknown) => (toArray(v) ?? []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");

/**
 * AIO 蓝牙外设：[{slave_ID: SN, slave_type: 类型编号(字符串)}]，最多 19 个。绑定就是写这个属性（平台"所属雷达"也是从这里来）。
 * 能选的类型是设备类型字典里 groupCode = SLAVE 的 100x（2026-10-21）：1001 拉绳按钮、1002 语音、1003 门磁、1004 烟感、1005 体温贴。
 */
export const SLAVE_CONFIG = linkedDevices({
  noun: "蓝牙外设",
  max: 19,
  types: new Set([1001, 1002, 1003, 1004, 1005]),
  // 平台上没有可选的外设时去设备管理添加，默认选拉绳按钮
  addType: 1001,
  read: (v) =>
    objects(v)
      .filter((x) => x.slave_ID)
      .map((x) => ({ key: String(x.slave_ID), sn: String(x.slave_ID), deviceType: Number(x.slave_type) || undefined, raw: x })),
  make: (d) => ({ slave_ID: d.sn, slave_type: String(d.deviceType) }),
});

/** 环境传感器（平台属性）：[{id: 设备 id, sn, deviceName, deviceType}]，老记录可能只有 id 字符串，最多 99 个 */
export const HEIMAN_SLAVE_IDS = linkedDevices({
  noun: "环境传感器",
  max: 99,
  // OneNet 设备都算环境传感器：1101 紧急按钮 NB、1102 烟感、1103 门磁、1104 可燃气、1105 水浸、1201 紧急按钮 Cat1
  types: new Set([1101, 1102, 1103, 1104, 1105, 1201]),
  paused: "环境传感器已停售，暂不能添加",
  read: (v) =>
    (toArray(v) ?? [])
      .map((x): Linked | undefined => {
        if (typeof x === "string") return x ? { key: x, sn: "", name: x, raw: x } : undefined;
        if (!x || typeof x !== "object") return undefined;
        const o = x as Record<string, unknown>;
        const key = String(o.id ?? o.sn ?? "");
        return key ? { key, sn: String(o.sn ?? o.imei ?? ""), name: o.deviceName ? String(o.deviceName) : undefined, deviceType: Number(o.deviceType) || undefined, raw: x } : undefined;
      })
      .filter((x): x is Linked => !!x),
  make: (d) => ({ id: d.id, sn: d.sn, deviceName: d.deviceName, deviceType: d.deviceType }),
});

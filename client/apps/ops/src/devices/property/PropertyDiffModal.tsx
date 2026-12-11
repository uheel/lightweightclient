import type { PropertyDef } from "../../api/device";
import type { Issue, QlConfig } from "../../rooms/qinglan";
import { structuredFor } from "../propertyEditors";
import { format, nameOf } from "./helpers";

/** 属性修改确认弹窗内容（展示修改前后对比） */
export function PropertyDiffContent({
  sn,
  changed,
  saveOnly,
  typeCode,
  base,
  valueOf,
}: {
  sn: string;
  changed: PropertyDef[];
  saveOnly: boolean;
  typeCode?: number;
  base: (name: string) => unknown;
  valueOf: (name: string) => unknown;
}) {
  return (
    <div className="prop-confirm">
      <p className="muted small">{saveOnly ? "这些设置只保存在平台，不会发给设备。" : `设备（SN ${sn}）收到后会立即按新设置工作。`}</p>
      <ul>
        {changed.map((p) => {
          const lines = structuredFor(p, typeCode)?.diff?.(base(p.propertyName), valueOf(p.propertyName));
          return (
            <li key={p.propertyName}>
              <b>{nameOf(p)}</b>
              {lines ? (
                <span className="prop-diff">
                  {lines.length ? lines.map((l) => <span key={l}>{l}</span>) : <span className="muted">格式整理（值不变）</span>}
                </span>
              ) : (
                <>
                  <span className="mono muted">{format(p, base(p.propertyName), typeCode)}</span>
                  <span className="muted">→</span>
                  <span className="mono">{format(p, valueOf(p.propertyName), typeCode)}</span>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 按房间布置下发确认弹窗内容 */
export function LayoutPushContent({
  sn,
  layout,
  layoutArrays,
  errors,
}: {
  sn: string;
  layout: QlConfig;
  layoutArrays: { config: number[]; area: number[][] };
  errors: Issue[];
}) {
  return (
    <div className="prop-confirm">
      <p className="muted small">把房间布置里这台雷达的安装方式、监测范围和 {layout.ranges?.length ?? 0} 个区域发给设备（SN {sn}），设备收到后立即按新配置工作。</p>
      <ul>
        <li>
          <b>安装配置</b> <span className="mono">{JSON.stringify(layoutArrays.config)}</span>
        </li>
        <li>
          <b>区域</b> <span className="mono">{layoutArrays.area.length ? layoutArrays.area.map((a) => a.slice(0, 2).join(":")).join("，") : "没有区域"}</span>
        </li>
      </ul>
      {errors.length > 0 && <p className="err-text small">布置有问题，下发后设备可能用不了：{errors.map((i) => i.text).join("；")}</p>}
    </div>
  );
}

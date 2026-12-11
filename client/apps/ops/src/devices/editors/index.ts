import type { PropertyDef } from "../../api/device";
import { OFFLSR_KEYWORDS } from "./KeywordsEditor";
import { PLAN_CTX, toArray, type PlanCtx, type Structured, type StructuredProps, type ZoneMeta } from "./shared";
import { HEIMAN_SLAVE_IDS, SLAVE_CONFIG } from "./SlaveConfigEditor";
import { RS_SLEEP_SLOT, RS_SLEEP_TIME, timeRanges, TZ_OFFSET } from "./TimeAndTzEditors";
import { QL_FALLDOWN_CONFIG, QL_HEALTH_CONFIG, QL_RADAR_PARA_FALL, QL_RADAR_PARA_SIT, QL_RADAR_PARA_TH, RS_AREA, RS_REPORT_FREQ } from "./TupleEditors";
import { QL_RADAR_AREA, QL_RADAR_CONFIG_FRIENDLY } from "./ZoneCanvasEditor";

export { PLAN_CTX, toArray };
export type { PlanCtx, Structured, StructuredProps, ZoneMeta };

/** Ultra 系列（13 Ultra Fall，15 Ultra Plus）的属性名和 AIO 不同 */
const ULTRA = new Set([13, 15]);
const SLIM = 12;

const rangeCache = new Map<string, Structured>();

export function structuredFor(p: PropertyDef, deviceTypeCode?: number): Structured | undefined {
  switch (p.propertyName) {
    case "QL_radar_para_TH":
      return QL_RADAR_PARA_TH;
    case "QL_radar_para_sit":
      return QL_RADAR_PARA_SIT;
    case "QL_radar_para_fall":
      return QL_RADAR_PARA_FALL;
    case "QL_radar_config":
      return QL_RADAR_CONFIG_FRIENDLY;
    case "QL_radar_area":
      return QL_RADAR_AREA;
    case "offlsr_keywords":
      return OFFLSR_KEYWORDS;
    case "slave_config":
      return SLAVE_CONFIG;
    case "heiman_slave_ids":
      return HEIMAN_SLAVE_IDS;
    case "tz_offset":
      return TZ_OFFSET;
  }
  if (deviceTypeCode !== undefined && ULTRA.has(deviceTypeCode)) {
    if (p.propertyName === "QL_health_config") return QL_HEALTH_CONFIG;
    if (p.propertyName === "QL_falldown_config") return QL_FALLDOWN_CONFIG;
  }
  if (deviceTypeCode === SLIM) {
    if (p.propertyName === "rs_area") return RS_AREA;
    if (p.propertyName === "rs_report_freq") return RS_REPORT_FREQ;
    if (p.propertyName === "rs_sleep_time") return RS_SLEEP_TIME;
    if (p.propertyName === "rs_sleep_slot") return RS_SLEEP_SLOT;
  }
  if (p.displayType === 9) {
    // 编辑器是组件，同一个属性要拿到同一个对象，否则每次渲染都会重建
    const key = `${p.propertyName}|${p.fieldProps?.timeRangeFormat ?? ""}|${p.fieldProps?.timeRangeMaxCount ?? ""}`;
    let st = rangeCache.get(key);
    if (!st) rangeCache.set(key, (st = timeRanges(p)));
    return st;
  }
}

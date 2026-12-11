import { InputNumber } from "antd";
import { duration, num, seconds10, tuple, type Field, type Structured } from "./shared";

const breathHeart = (lo: number, hiBreath: number, hiHeart: number): Field[] => [
  { label: "呼吸过高阈值", unit: "次/分", min: lo, max: hiBreath, def: 24, help: "呼吸频率高于这个值时告警" },
  { label: "心率过高阈值", unit: "次/分", min: lo, max: hiHeart, def: 90, help: "心率高于这个值时告警" },
  { label: "呼吸过低阈值", unit: "次/分", min: lo, max: hiBreath, def: 8, help: "呼吸频率低于这个值时告警" },
  { label: "心率过低阈值", unit: "次/分", min: lo, max: hiHeart, def: 50, help: "心率低于这个值时告警", newRow: true },
];

const orderCheck = (v: number[]) =>
  v[2] > v[0] ? "呼吸过低阈值不能大于呼吸过高阈值" : v[3] > v[1] ? "心率过低阈值不能大于心率过高阈值" : undefined;

const weakTime: Field = { label: "生命体征弱检测时间", unit: "分钟", min: 1, max: 15, def: 10, help: "生命体征持续偏弱多久后判定，1～15 分钟" };
const weakSens: Field = { label: "生命体征弱检测灵敏度", min: 1, max: 99, def: 5, help: "1～99，越大越灵敏，但越容易误报，建议不超过 50" };

/** AIO 呼吸心率参数：老固件 4 位，新固件 7 位 */
export const QL_RADAR_PARA_TH = tuple({
  fields: [
    ...breathHeart(0, 100, 200),
    { label: "呼吸心率持续测量", kind: "switch", def: 0, help: "开启后设备持续监测呼吸和心率", newRow: true },
    weakTime,
    weakSens,
  ],
  order: [2, 0, 3, 1, 4, 5, 6],
  lengths: [4, 7],
  lines: [
    { label: "呼吸频率", parts: ["低于", 2, "或高于", 0, "次/分钟时告警"] },
    { label: "心率", parts: ["低于", 3, "或高于", 1, "次/分钟时告警"] },
    { label: "持续测量", desc: "开启后一直测量呼吸和心率", parts: [4] },
    { label: "生命体征偏弱", desc: "灵敏度 1～99，越高越容易提醒，也越容易误报，建议不超过 50", parts: ["持续", 5, "分钟时提醒，灵敏度", 6] },
  ],
  check: orderCheck,
});

/** Ultra 呼吸心率阈值 */
export const QL_HEALTH_CONFIG = tuple({
  fields: [...breathHeart(1, 255, 255), { ...weakTime, newRow: true }, weakSens],
  order: [2, 0, 3, 1, 4, 5],
  lines: [
    { label: "呼吸频率", parts: ["低于", 2, "或高于", 0, "次/分钟时告警"] },
    { label: "心率", parts: ["低于", 3, "或高于", 1, "次/分钟时告警"] },
    { label: "生命体征偏弱", desc: "灵敏度 1～99，越高越容易提醒，也越容易误报，建议不超过 50", parts: ["持续", 4, "分钟时提醒，灵敏度", 5] },
  ],
  check: orderCheck,
});

const POSTURE_NEEDED = "坐地告警或床上坐起打开时，姿态检测必须打开";
/** 只在姿态检测已经打开时锁住；平台里有违反规则的旧记录（例如 [1,1,0,0,1]），这时要让人能把它打开 */
const postureLock = (v: number[]) => ((v[1] || v[3]) && v[2] ? POSTURE_NEEDED : undefined);

/** Ultra 跌倒参数 */
export const QL_FALLDOWN_CONFIG = tuple({
  fields: [
    { label: "疑似跌倒判定时间", min: 1, max: 240, def: 6, ...seconds10, help: "倒地持续多久判定为跌倒，10～2400 秒，按 10 秒取整" },
    { label: "坐地告警", kind: "switch", def: 0, help: "开启后坐在地上超过判定时间会告警，同时会打开姿态检测" },
    { label: "姿态检测", kind: "switch", def: 1, lockedBy: postureLock, help: "检测站、坐、躺等姿态" },
    { label: "床上坐起", kind: "switch", def: 0, help: "开启后输出床上坐起事件，同时会打开姿态检测" },
    { label: "坐地告警判定时间", min: 1, max: 240, def: 6, ...seconds10, help: "坐地持续多久告警，10～2400 秒" },
  ],
  lines: [
    { label: "跌倒", parts: ["倒地超过", 0, "秒判定为跌倒"] },
    { label: "坐地告警", parts: [1, "坐在地上超过", 4, "秒时告警"] },
    { label: "床上坐起", desc: "老人在床上坐起时提醒", parts: [3] },
    { label: "姿态检测", desc: "识别站、坐、躺；坐地告警和床上坐起都要用到", parts: [2] },
  ],
  fix: (v) => (v[1] || v[3] ? Object.assign([...v], { 2: 1 }) : v),
  check: (v) => ((v[1] || v[3]) && !v[2] ? POSTURE_NEEDED : undefined),
});

/** AIO 坐地参数：[开关位, 判定时间]。开关位 bit0 = 坐地告警，bit1 = 姿态检测；坐地告警开时姿态检测必须开（值为 3） */
export const QL_RADAR_PARA_SIT = tuple({
  fields: [
    { label: "坐地告警", kind: "switch", def: 0, help: "开启后，在顶装 3×3 米范围内坐地会告警，同时会打开姿态检测" },
    { label: "姿态检测", kind: "switch", def: 0, lockedBy: (v) => (v[0] ? "坐地告警打开时，姿态检测必须打开" : undefined), help: "开启后，在顶装 3×3 米范围内检测坐姿，在监护床范围内输出在床姿态" },
    { label: "坐地告警判定时间", min: 0, max: 999, def: 10, ...seconds10, help: "坐地持续多久告警，按 10 秒取整" },
  ],
  decode: (raw) => {
    const m = num(raw?.[0], 0);
    return [m & 1, m & 1 || (m & 2) >> 1, num(raw?.[1], 10)];
  },
  encode: (v) => [v[0] ? 3 : v[1] ? 2 : 0, v[2]],
  lines: [
    { label: "坐地告警", desc: "顶装时在 3×3 米范围内有效", parts: [0, "坐在地上超过", 2, "秒时告警"] },
    { label: "姿态检测", desc: "识别坐姿和在床姿态；坐地告警要用到", parts: [1] },
  ],
  fix: (v) => (v[0] ? Object.assign([...v], { 1: 1 }) : v),
});

/** slim 设备监测区域：[X 左, X 右, Y 起, Y 止]，单位厘米 */
export const RS_AREA = tuple({
  fields: [
    { label: "X 左边界", unit: "米", min: -400, max: 400, scale: 100, precision: 2, def: -50 },
    { label: "X 右边界", unit: "米", min: -400, max: 400, scale: 100, precision: 2, def: 50 },
    { label: "Y 起始（近端）", unit: "米", min: 0, max: 800, scale: 100, precision: 2, def: 50 },
    { label: "Y 结束（远端）", unit: "米", min: 0, max: 800, scale: 100, precision: 2, def: 500 },
  ],
  lines: [
    { label: "左右", desc: "以雷达为中心，左负右正，-4～4 米", parts: ["从", 0, "到", 1, "米"] },
    { label: "远近", desc: "0～8 米", parts: ["离雷达", 2, "到", 3, "米"] },
  ],
  check: (v) => (v[0] >= v[1] ? "左边要小于右边" : v[2] >= v[3] ? "近的一端要小于远的一端" : undefined),
});

/** slim 设备上报频次 */
export const RS_REPORT_FREQ = tuple({
  fields: [
    { label: "离线时上报间隔", unit: "秒", min: 0, max: 255, def: 30, help: "平台网页端标为\"离线\"，0～255 秒" },
    { label: "在线时上报间隔", unit: "秒", min: 0, max: 255, def: 1, help: "平台网页端标为\"在线\"，0～255 秒" },
  ],
  lines: [{ label: "上报间隔", desc: "0～255 秒", parts: ["离线时每", 0, "秒，在线时每", 1, "秒一次"] }],
});

/** 疑似跌倒判定时间（AIO）：单个数字，单位 10 秒，0 表示用默认值 60 秒 */
export const QL_RADAR_PARA_FALL: Structured = {
  wide: false,
  summary: (v) => {
    const n = num(v, 0);
    return n === 0 ? "默认（60 秒）" : duration(n * 10);
  },
  Editor: ({ value, onChange, disabled }) => {
    const n = num(value, 0);
    return (
      <div className="pp-sentence">
        <span>倒地超过</span>
        <span className="pp-num">
          <InputNumber size="small" value={n * 10} min={0} max={2400} step={10} precision={0} controls={false} disabled={disabled} onChange={(x) => x !== null && onChange(Math.round(Number(x) / 10))} />
        </span>
        <span>秒</span>
        {n === 0 ? <em className="pp-hint">0 表示用默认的 60 秒</em> : n * 10 >= 60 && <em className="pp-hint">约 {duration(n * 10)}</em>}
      </div>
    );
  },
};

import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronUp, Minus, Plus, Trash2 } from "lucide-react";
import type { PropertyDef } from "@radar/setup/api/device";
import { SelectField } from "./OptionPickerSheet";
import {
  detectStructuredKind,
  fixFalldownConfig,
  fixParaSit,
  formatDurationSec,
  formatParamValue,
  formatUtcOffset,
  isFalldownPostureLocked,
  isReadOnlyParam,
  pad2,
  readFalldownConfig,
  readHealthConfig,
  readLinkedDevices,
  readParaSit,
  readParaTH,
  readRsArea,
  readRsReportFreq,
  readSleepSlot,
  readSleepTime,
  readTimeRanges,
  readWakeWords,
  sameParamValue,
  SECRET_PROP_RE,
  toNum,
  TZ_OPTIONS,
  validateWakeWords,
  writeParaSit,
  writeParaTH,
  writeSleepSlot,
  writeSleepTime,
  writeTimeRanges,
  writeWakeWords,
  type TimeSlot,
  type WakeWordItem,
} from "./mobileParamMeta";

function clampNum(v: number, min?: number, max?: number): number {
  let out = v;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

function roundTo(v: number, precision: number): number {
  const factor = Math.pow(10, precision);
  return Math.round(v * factor) / factor;
}

function formatTimeInput(h: number, m: number): string {
  return `${pad2(h)}:${pad2(m)}`;
}

function parseTimeInput(raw: string): [number, number] | null {
  const m = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return [hh, mm];
}

function MobileNumberStepper({
  value,
  min,
  max,
  step = 1,
  precision = 0,
  unit,
  disabled,
  showSlider,
  hintText,
  onChange,
}: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  unit?: string;
  disabled?: boolean;
  showSlider?: boolean;
  hintText?: string;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState(() => (Number.isFinite(value) ? String(roundTo(value, precision)) : ""));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(Number.isFinite(value) ? String(roundTo(value, precision)) : "");
    }
  }, [value, precision, focused]);

  const canSlider =
    showSlider !== false &&
    min !== undefined &&
    max !== undefined &&
    max > min &&
    precision === 0 &&
    step >= 1 &&
    (max - min) / step <= 120;

  function nudge(delta: number) {
    const base = Number.isFinite(value) ? value : (min ?? 0);
    const next = roundTo(clampNum(base + delta, min, max), precision);
    setDraft(String(next));
    onChange(next);
  }

  function handleTextChange(text: string) {
    setDraft(text);
    const trimmed = text.trim();
    if (!trimmed || trimmed === "-" || trimmed === ".") return;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return;
    onChange(roundTo(n, precision));
  }

  function handleBlur() {
    setFocused(false);
    const trimmed = draft.trim();
    const n = Number(trimmed);
    if (!trimmed || !Number.isFinite(n)) {
      setDraft(Number.isFinite(value) ? String(roundTo(value, precision)) : "");
      return;
    }
    const fixed = roundTo(clampNum(n, min, max), precision);
    setDraft(String(fixed));
    onChange(fixed);
  }

  return (
    <div className="m-param-stepper-wrap">
      <div className="m-param-stepper">
        <button
          type="button"
          className="m-param-step-btn"
          disabled={disabled || (min !== undefined && value <= min)}
          onClick={() => nudge(-step)}
          aria-label="减小"
        >
          <Minus size={14} />
        </button>
        <div className="m-param-step-input-box">
          <input
            type="text"
            inputMode={precision > 0 ? "decimal" : "numeric"}
            className="m-param-step-input"
            disabled={disabled}
            value={draft}
            onFocus={() => setFocused(true)}
            onBlur={handleBlur}
            onChange={(e) => handleTextChange(e.target.value)}
          />
          {unit && <span className="m-param-step-unit">{unit}</span>}
        </div>
        <button
          type="button"
          className="m-param-step-btn"
          disabled={disabled || (max !== undefined && value >= max)}
          onClick={() => nudge(step)}
          aria-label="增大"
        >
          <Plus size={14} />
        </button>
      </div>
      {canSlider && (
        <input
          type="range"
          className="m-param-range"
          disabled={disabled}
          min={min}
          max={max}
          step={step}
          value={clampNum(Number.isFinite(value) ? value : min, min, max)}
          onChange={(e) => {
            const n = roundTo(Number(e.target.value), precision);
            setDraft(String(n));
            onChange(n);
          }}
        />
      )}
      {hintText && <div className="m-param-hint">{hintText}</div>}
    </div>
  );
}

function BreathHeartEditor({
  mode,
  value,
  disabled,
  onChange,
}: {
  mode: "para_th" | "health_config";
  value: unknown;
  disabled?: boolean;
  onChange: (next: unknown) => void;
}) {
  const isAio = mode === "para_th";
  const aio = isAio ? readParaTH(value) : null;
  const vals = aio ? aio.vals : readHealthConfig(value);
  const length = aio ? aio.length : 6;
  const lo = isAio ? 0 : 1;
  const hiBreath = isAio ? 100 : 255;
  const hiHeart = isAio ? 200 : 255;
  const weakTimeIdx = isAio ? 5 : 4;
  const weakSensIdx = isAio ? 6 : 5;

  function setAt(idx: number, v: number) {
    const next = [...vals];
    next[idx] = v;
    onChange(isAio ? writeParaTH(next, length as 4 | 7) : next);
  }

  return (
    <div className="m-param-sublist">
      <div className="m-param-subblock">
        <div className="m-param-sublabel">呼吸频率告警范围（次/分）</div>
        <div className="m-grid-2" style={{ gap: 8 }}>
          <div>
            <div className="m-param-mini-label">低于此值告警</div>
            <MobileNumberStepper value={vals[2]} min={lo} max={hiBreath} unit="次/分" disabled={disabled} showSlider={false} onChange={(v) => setAt(2, v)} />
          </div>
          <div>
            <div className="m-param-mini-label">高于此值告警</div>
            <MobileNumberStepper value={vals[0]} min={lo} max={hiBreath} unit="次/分" disabled={disabled} showSlider={false} onChange={(v) => setAt(0, v)} />
          </div>
        </div>
      </div>

      <div className="m-param-subblock">
        <div className="m-param-sublabel">心率告警范围（次/分）</div>
        <div className="m-grid-2" style={{ gap: 8 }}>
          <div>
            <div className="m-param-mini-label">低于此值告警</div>
            <MobileNumberStepper value={vals[3]} min={lo} max={hiHeart} unit="次/分" disabled={disabled} showSlider={false} onChange={(v) => setAt(3, v)} />
          </div>
          <div>
            <div className="m-param-mini-label">高于此值告警</div>
            <MobileNumberStepper value={vals[1]} min={lo} max={hiHeart} unit="次/分" disabled={disabled} showSlider={false} onChange={(v) => setAt(1, v)} />
          </div>
        </div>
      </div>

      {isAio && length === 7 && (
        <div className="m-param-subrow">
          <div>
            <div className="m-param-sublabel">呼吸心率持续测量</div>
            <div className="m-param-hint">开启后持续监测呼吸和心率</div>
          </div>
          <button
            type="button"
            disabled={disabled}
            className={`m-switch${vals[4] ? " on" : ""}`}
            onClick={() => setAt(4, vals[4] ? 0 : 1)}
            aria-label="切换呼吸心率持续测量"
          />
        </div>
      )}

      {(!isAio || length === 7) && (
        <div className="m-param-subblock">
          <div className="m-param-sublabel">生命体征偏弱提醒</div>
          <div className="m-param-hint" style={{ marginBottom: 6 }}>灵敏度越大越容易提醒，也越容易误报，建议不超过 50</div>
          <div className="m-grid-2" style={{ gap: 8 }}>
            <div>
              <div className="m-param-mini-label">持续时长</div>
              <MobileNumberStepper value={vals[weakTimeIdx]} min={1} max={15} unit="分钟" disabled={disabled} showSlider={false} onChange={(v) => setAt(weakTimeIdx, v)} />
            </div>
            <div>
              <div className="m-param-mini-label">灵敏度（1–99）</div>
              <MobileNumberStepper value={vals[weakSensIdx]} min={1} max={99} disabled={disabled} showSlider={false} onChange={(v) => setAt(weakSensIdx, v)} />
            </div>
          </div>
        </div>
      )}

      {isAio && length === 4 && (
        <div className="m-param-hint">当前设备固件仅支持呼吸/心率上下限设置，更多项需升级固件。</div>
      )}
    </div>
  );
}

function FalldownConfigEditor({
  value,
  disabled,
  onChange,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: number[]) => void;
}) {
  const vals = readFalldownConfig(value);
  const postureLocked = isFalldownPostureLocked(vals);

  function setAt(idx: number, v: number) {
    const next = [...vals];
    next[idx] = v;
    onChange(fixFalldownConfig(next));
  }

  return (
    <div className="m-param-sublist">
      <div className="m-param-subblock">
        <div className="m-param-sublabel">跌倒判定时长</div>
        <MobileNumberStepper
          value={vals[0] * 10}
          min={10}
          max={2400}
          step={10}
          unit="秒"
          disabled={disabled}
          showSlider={false}
          hintText={vals[0] * 10 >= 60 ? `约 ${formatDurationSec(vals[0] * 10)}，按 10 秒取整` : "倒地持续多久判定为跌倒（10～2400 秒，按 10 秒取整）"}
          onChange={(sec) => setAt(0, Math.round(sec / 10))}
        />
      </div>

      <div className="m-param-subrow">
        <div>
          <div className="m-param-sublabel">坐地告警</div>
          <div className="m-param-hint">开启后将同时开启姿态检测</div>
        </div>
        <button
          type="button"
          disabled={disabled}
          className={`m-switch${vals[1] ? " on" : ""}`}
          onClick={() => setAt(1, vals[1] ? 0 : 1)}
          aria-label="切换坐地告警"
        />
      </div>

      {vals[1] ? (
        <div className="m-param-subblock">
          <div className="m-param-sublabel">坐地告警判定时长</div>
          <MobileNumberStepper
            value={vals[4] * 10}
            min={10}
            max={2400}
            step={10}
            unit="秒"
            disabled={disabled}
            showSlider={false}
            hintText={vals[4] * 10 >= 60 ? `约 ${formatDurationSec(vals[4] * 10)}，按 10 秒取整` : "坐在地上超过此时长告警（按 10 秒取整）"}
            onChange={(sec) => setAt(4, Math.round(sec / 10))}
          />
        </div>
      ) : null}

      <div className="m-param-subrow">
        <div>
          <div className="m-param-sublabel">床上坐起提醒</div>
          <div className="m-param-hint">人员在床上坐起时上报提醒（联动开启姿态检测）</div>
        </div>
        <button
          type="button"
          disabled={disabled}
          className={`m-switch${vals[3] ? " on" : ""}`}
          onClick={() => setAt(3, vals[3] ? 0 : 1)}
          aria-label="切换床上坐起提醒"
        />
      </div>

      <div className="m-param-subrow">
        <div>
          <div className="m-param-sublabel">姿态检测</div>
          <div className="m-param-hint">
            {postureLocked ? "坐地告警或床上坐起开启时必须保持开启" : "识别站、坐、躺等姿态"}
          </div>
        </div>
        <button
          type="button"
          disabled={disabled || postureLocked}
          className={`m-switch${vals[2] ? " on" : ""}`}
          style={postureLocked ? { opacity: 0.65 } : undefined}
          onClick={() => setAt(2, vals[2] ? 0 : 1)}
          aria-label="切换姿态检测"
        />
      </div>
    </div>
  );
}

function ParaSitEditor({
  value,
  disabled,
  onChange,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: [number, number]) => void;
}) {
  const vals = readParaSit(value);
  const postureLocked = Boolean(vals[0]);

  function update(next: [number, number, number]) {
    onChange(writeParaSit(fixParaSit(next)));
  }

  return (
    <div className="m-param-sublist">
      <div className="m-param-subrow">
        <div>
          <div className="m-param-sublabel">坐地告警</div>
          <div className="m-param-hint">顶装 3×3 米范围内有效，开启后自动启用姿态检测</div>
        </div>
        <button
          type="button"
          disabled={disabled}
          className={`m-switch${vals[0] ? " on" : ""}`}
          onClick={() => update([vals[0] ? 0 : 1, vals[1], vals[2]])}
          aria-label="切换坐地告警"
        />
      </div>

      {vals[0] ? (
        <div className="m-param-subblock">
          <div className="m-param-sublabel">坐地告警判定时长</div>
          <MobileNumberStepper
            value={vals[2] * 10}
            min={0}
            max={9990}
            step={10}
            unit="秒"
            disabled={disabled}
            showSlider={false}
            hintText={vals[2] * 10 >= 60 ? `约 ${formatDurationSec(vals[2] * 10)}，按 10 秒取整` : "坐地持续多久告警，按 10 秒取整"}
            onChange={(sec) => update([vals[0], vals[1], Math.round(sec / 10)])}
          />
        </div>
      ) : null}

      <div className="m-param-subrow">
        <div>
          <div className="m-param-sublabel">姿态检测</div>
          <div className="m-param-hint">
            {postureLocked ? "坐地告警开启时必须保持开启" : "识别坐姿及在床姿态"}
          </div>
        </div>
        <button
          type="button"
          disabled={disabled || postureLocked}
          className={`m-switch${vals[1] ? " on" : ""}`}
          style={postureLocked ? { opacity: 0.65 } : undefined}
          onClick={() => update([vals[0], vals[1] ? 0 : 1, vals[2]])}
          aria-label="切换姿态检测"
        />
      </div>
    </div>
  );
}

function ParaFallEditor({
  value,
  disabled,
  onChange,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: number) => void;
}) {
  const raw = toNum(value, 0);
  const sec = raw * 10;
  return (
    <MobileNumberStepper
      value={sec}
      min={0}
      max={2400}
      step={10}
      unit="秒"
      disabled={disabled}
      showSlider={false}
      hintText={sec === 0 ? "设为 0 表示使用默认判定时长（60 秒）" : sec >= 60 ? `倒地超过约 ${formatDurationSec(sec)}判定为跌倒` : "倒地持续超过该时长判定为跌倒（按 10 秒取整）"}
      onChange={(nextSec) => onChange(Math.round(nextSec / 10))}
    />
  );
}

function RsAreaEditor({
  value,
  disabled,
  onChange,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: [number, number, number, number]) => void;
}) {
  const vals = readRsArea(value);
  function setAt(idx: number, meters: number) {
    const next = [...vals] as [number, number, number, number];
    next[idx] = Math.round(meters * 100);
    onChange(next);
  }
  return (
    <div className="m-param-sublist">
      <div className="m-param-subblock">
        <div className="m-param-sublabel">左右监测范围（以雷达为中心，左负右正）</div>
        <div className="m-grid-2" style={{ gap: 8 }}>
          <div>
            <div className="m-param-mini-label">左边界</div>
            <MobileNumberStepper value={vals[0] / 100} min={-4} max={4} step={0.1} precision={1} unit="米" disabled={disabled} showSlider={false} onChange={(m) => setAt(0, m)} />
          </div>
          <div>
            <div className="m-param-mini-label">右边界</div>
            <MobileNumberStepper value={vals[1] / 100} min={-4} max={4} step={0.1} precision={1} unit="米" disabled={disabled} showSlider={false} onChange={(m) => setAt(1, m)} />
          </div>
        </div>
      </div>
      <div className="m-param-subblock">
        <div className="m-param-sublabel">前后监测距离（0～8 米）</div>
        <div className="m-grid-2" style={{ gap: 8 }}>
          <div>
            <div className="m-param-mini-label">近端起点</div>
            <MobileNumberStepper value={vals[2] / 100} min={0} max={8} step={0.1} precision={1} unit="米" disabled={disabled} showSlider={false} onChange={(m) => setAt(2, m)} />
          </div>
          <div>
            <div className="m-param-mini-label">远端终点</div>
            <MobileNumberStepper value={vals[3] / 100} min={0} max={8} step={0.1} precision={1} unit="米" disabled={disabled} showSlider={false} onChange={(m) => setAt(3, m)} />
          </div>
        </div>
      </div>
    </div>
  );
}

function RsReportFreqEditor({
  value,
  disabled,
  onChange,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: [number, number]) => void;
}) {
  const [offSec, onSec] = readRsReportFreq(value);
  return (
    <div className="m-grid-2" style={{ gap: 8 }}>
      <div>
        <div className="m-param-mini-label">离线时上报间隔</div>
        <MobileNumberStepper value={offSec} min={0} max={255} unit="秒" disabled={disabled} showSlider={false} onChange={(v) => onChange([v, onSec])} />
      </div>
      <div>
        <div className="m-param-mini-label">在线时上报间隔</div>
        <MobileNumberStepper value={onSec} min={0} max={255} unit="秒" disabled={disabled} showSlider={false} onChange={(v) => onChange([offSec, v])} />
      </div>
    </div>
  );
}

function TzOffsetEditor({
  value,
  disabled,
  onChange,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: number) => void;
}) {
  const curVal = value === undefined || value === null || value === "" ? undefined : toNum(value, 480);
  const options = TZ_OPTIONS.map(([m, desc]) => ({
    value: String(m),
    label: formatUtcOffset(m),
    sub: desc,
  }));
  if (curVal !== undefined && !TZ_OPTIONS.some((t) => t[0] === curVal)) {
    options.push({ value: String(curVal), label: formatUtcOffset(curVal), sub: "当前自定义时区" });
  }
  return (
    <SelectField
      title="选择设备时区"
      value={curVal !== undefined ? String(curVal) : ""}
      placeholder="请选择时区"
      options={options}
      compact
      searchable
      disabled={disabled}
      onChange={(v) => onChange(Number(v))}
    />
  );
}

function TimeRangesEditor({
  p,
  value,
  disabled,
  onChange,
}: {
  p: PropertyDef;
  value: unknown;
  disabled?: boolean;
  onChange: (next: (number | string)[]) => void;
}) {
  const flat = p.fieldProps?.timeRangeFormat === "H,m";
  const max = p.fieldProps?.timeRangeMaxCount ?? 5;
  const list = readTimeRanges(value, flat);
  const isAllDayDefault = p.propertyName === "working_times" && !flat;

  function update(next: TimeSlot[]) {
    onChange(writeTimeRanges(next, flat));
  }

  return (
    <div className="m-param-sublist">
      {list.length === 0 ? (
        <div className="m-param-hint">
          {isAllDayDefault ? "当前未设置时段，默认全天工作。" : "暂未设置时段。"}
        </div>
      ) : (
        list.map(([start, end], i) => {
          const overnight = end[0] * 60 + end[1] < start[0] * 60 + start[1];
          return (
            <div key={i} className="m-param-time-row">
              <input
                type="time"
                className="m-param-time-input"
                disabled={disabled}
                value={formatTimeInput(start[0], start[1])}
                onChange={(e) => {
                  const parsed = parseTimeInput(e.target.value);
                  if (!parsed) return;
                  update(list.map((slot, j) => (j === i ? [parsed, end] : slot)));
                }}
              />
              <span className="m-param-time-sep">至</span>
              <input
                type="time"
                className="m-param-time-input"
                disabled={disabled}
                value={formatTimeInput(end[0], end[1])}
                onChange={(e) => {
                  const parsed = parseTimeInput(e.target.value);
                  if (!parsed) return;
                  update(list.map((slot, j) => (j === i ? [start, parsed] : slot)));
                }}
              />
              {overnight && <span className="m-chip primary" style={{ fontSize: 10, padding: "1px 6px" }}>次日</span>}
              <button
                type="button"
                className="m-param-time-del"
                disabled={disabled}
                aria-label="删除时段"
                onClick={() => update(list.filter((_, j) => j !== i))}
              >
                <Trash2 size={14} />
              </button>
            </div>
          );
        })
      )}
      {list.length < max && (
        <button
          type="button"
          className="m-btn m-btn-soft m-btn-sm"
          disabled={disabled}
          style={{ alignSelf: "flex-start" }}
          onClick={() => update([...list, [[8, 0], [20, 0]]])}
        >
          <Plus size={14} /> 添加时段
        </button>
      )}
    </div>
  );
}

function SleepTimeEditor({
  value,
  disabled,
  onChange,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: [number, number, number]) => void;
}) {
  const cur = readSleepTime(value) ?? [12, 0];
  return (
    <div className="m-row" style={{ gap: 8 }}>
      <span className="small muted">每天</span>
      <input
        type="time"
        className="m-param-time-input"
        style={{ maxWidth: 140 }}
        disabled={disabled}
        value={formatTimeInput(cur[0], cur[1])}
        onChange={(e) => {
          const parsed = parseTimeInput(e.target.value);
          if (parsed) onChange(writeSleepTime(parsed[0], parsed[1]));
        }}
      />
      <span className="small muted">生成报告</span>
    </div>
  );
}

function SleepSlotEditor({
  value,
  disabled,
  onChange,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: [number, number, number, number, number, number]) => void;
}) {
  const cur = readSleepSlot(value) ?? [[18, 0], [12, 0]];
  const overnight = cur[1][0] * 60 + cur[1][1] < cur[0][0] * 60 + cur[0][1];
  return (
    <div className="m-param-time-row">
      <input
        type="time"
        className="m-param-time-input"
        disabled={disabled}
        value={formatTimeInput(cur[0][0], cur[0][1])}
        onChange={(e) => {
          const parsed = parseTimeInput(e.target.value);
          if (parsed) onChange(writeSleepSlot(parsed, cur[1]));
        }}
      />
      <span className="m-param-time-sep">至</span>
      <input
        type="time"
        className="m-param-time-input"
        disabled={disabled}
        value={formatTimeInput(cur[1][0], cur[1][1])}
        onChange={(e) => {
          const parsed = parseTimeInput(e.target.value);
          if (parsed) onChange(writeSleepSlot(cur[0], parsed));
        }}
      />
      {overnight && <span className="m-chip primary" style={{ fontSize: 10, padding: "1px 6px" }}>次日</span>}
    </div>
  );
}

function WakeWordsEditor({
  value,
  disabled,
  onChange,
  onError,
}: {
  value: unknown;
  disabled?: boolean;
  onChange: (next: [string, number, number][]) => void;
  onError?: (err?: string) => void;
}) {
  const [showTuning, setShowTuning] = useState(false);
  const list = readWakeWords(value);
  const onCount = list.filter((w) => w.on).length;

  function apply(next: WakeWordItem[]) {
    onError?.(validateWakeWords(next));
    onChange(writeWakeWords(next));
  }

  return (
    <div className="m-param-sublist">
      <div className="m-param-pills">
        {list.map((w, idx) => {
          const disableLast = w.on && onCount <= 1;
          return (
            <button
              key={w.word}
              type="button"
              disabled={disabled || disableLast}
              className={`m-param-pill${w.on ? " active" : ""}`}
              onClick={() => apply(list.map((it, j) => (j === idx ? { ...it, on: !it.on } : it)))}
            >
              {w.on && <Check size={12} />}
              <span>{w.word}</span>
            </button>
          );
        })}
      </div>
      <div className="m-param-hint">已启用 {onCount} 个唤醒词（至少保留 1 个）</div>

      <button
        type="button"
        className="m-param-expand-btn"
        onClick={() => setShowTuning((v) => !v)}
      >
        <span>调整唤醒词灵敏度与阈值</span>
        {showTuning ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>

      {showTuning && (
        <div className="m-param-sublist" style={{ gap: 8 }}>
          <div className="m-param-hint">灵敏度越小越容易触发；阈值越大越不易误触发，一般仅需微调阈值。</div>
          {list
            .filter((w) => w.on)
            .map((w) => {
              const origIdx = list.findIndex((x) => x.word === w.word);
              return (
                <div key={w.word} className="m-param-subblock">
                  <div className="m-param-sublabel">{w.word}</div>
                  <div className="m-grid-2" style={{ gap: 8 }}>
                    <div>
                      <div className="m-param-mini-label">灵敏度（0–1）</div>
                      <MobileNumberStepper
                        value={w.sens}
                        min={0}
                        max={1}
                        step={0.05}
                        precision={2}
                        disabled={disabled}
                        showSlider={false}
                        onChange={(v) => apply(list.map((it, j) => (j === origIdx ? { ...it, sens: v } : it)))}
                      />
                    </div>
                    <div>
                      <div className="m-param-mini-label">阈值（0–1）</div>
                      <MobileNumberStepper
                        value={w.th}
                        min={0}
                        max={1}
                        step={0.05}
                        precision={2}
                        disabled={disabled}
                        showSlider={false}
                        onChange={(v) => apply(list.map((it, j) => (j === origIdx ? { ...it, th: v } : it)))}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}

function LinkedDevicesViewer({ propName, value }: { propName: string; value: unknown }) {
  const list = readLinkedDevices(propName, value);
  return (
    <div className="m-param-sublist">
      {list.length === 0 ? (
        <div className="small muted">当前未绑定外设</div>
      ) : (
        <div className="m-param-pills">
          {list.map((item) => (
            <span key={item.key} className="m-chip">
              {item.name || item.sn}
            </span>
          ))}
        </div>
      )}
      <div className="m-param-hint">外设增删请在电脑端运维台管理</div>
    </div>
  );
}

export function MobileParamEditor({
  p,
  value,
  deviceType,
  disabled,
  onChange,
  onError,
}: {
  p: PropertyDef;
  value: unknown;
  deviceType?: number;
  disabled?: boolean;
  onChange: (next: unknown) => void;
  onError?: (err?: string) => void;
}) {
  if (isReadOnlyParam(p)) {
    return <div className="m-param-readonly">{formatParamValue(p, value, deviceType)}</div>;
  }

  const kind = detectStructuredKind(p, deviceType);
  if (kind === "para_th" || kind === "health_config") {
    return <BreathHeartEditor mode={kind} value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "falldown_config") {
    return <FalldownConfigEditor value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "para_sit") {
    return <ParaSitEditor value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "para_fall") {
    return <ParaFallEditor value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "rs_area") {
    return <RsAreaEditor value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "rs_report_freq") {
    return <RsReportFreqEditor value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "tz_offset") {
    return <TzOffsetEditor value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "time_ranges") {
    return <TimeRangesEditor p={p} value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "rs_sleep_time") {
    return <SleepTimeEditor value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "rs_sleep_slot") {
    return <SleepSlotEditor value={value} disabled={disabled} onChange={onChange} />;
  }
  if (kind === "wake_words") {
    return <WakeWordsEditor value={value} disabled={disabled} onChange={onChange} onError={onError} />;
  }
  if (kind === "linked_devices") {
    return <LinkedDevicesViewer propName={p.propertyName} value={value} />;
  }
  if (kind === "auto_boundary") {
    const active = Number(value) === 1;
    return (
      <div className="m-param-subrow">
        <span className="small muted">
          {active ? "待下发：开始自动测量（约 1 分钟）" : "未触发"}
        </span>
        <button
          type="button"
          className={`m-btn m-btn-sm${active ? " m-btn-primary" : " m-btn-soft"}`}
          disabled={disabled}
          onClick={() => onChange(active ? 0 : 1)}
        >
          {active ? "取消触发" : "开始自动测量"}
        </button>
      </div>
    );
  }

  const fp = p.fieldProps ?? {};

  // 开关类型
  if (p.displayType === 5 || p.dataType === 7) {
    const openVal = fp.openValue ?? (p.dataType === 7 ? true : 1);
    const closeVal = fp.closeValue ?? (p.dataType === 7 ? false : 0);
    const isOn = sameParamValue(value, openVal);
    return (
      <div className="m-param-subrow">
        <span className="small muted">{isOn ? "已开启" : "已关闭"}</span>
        <button
          type="button"
          disabled={disabled}
          className={`m-switch${isOn ? " on" : ""}`}
          onClick={() => onChange(isOn ? closeVal : openVal)}
          aria-label={isOn ? "关闭" : "开启"}
        />
      </div>
    );
  }

  // 多选枚举
  if (p.displayType === 7 && fp.multiple && fp.options?.length) {
    const selected = Array.isArray(value) ? value.map((x) => String(x)) : [];
    const selectedSet = new Set(selected);
    return (
      <div className="m-param-sublist">
        <div className="m-param-pills">
          {fp.options.map((o) => {
            const key = String(o.value);
            const active = selectedSet.has(key);
            return (
              <button
                key={key}
                type="button"
                disabled={disabled}
                className={`m-param-pill${active ? " active" : ""}`}
                onClick={() => {
                  const next = active
                    ? selected.filter((x) => x !== key)
                    : [...selected, key];
                  const mapped = next.map((k) => {
                    const hit = fp.options!.find((opt) => String(opt.value) === k);
                    return hit ? hit.value : k;
                  });
                  onChange(mapped);
                }}
              >
                {active && <Check size={12} />}
                <span>{o.label}</span>
              </button>
            );
          })}
        </div>
        {selected.length === 0 && <div className="m-param-hint">未选择任何项</div>}
      </div>
    );
  }

  // 单选枚举
  if (p.displayType === 7 && fp.options?.length) {
    const curKey = value === undefined || value === null ? "" : String(value);
    if (fp.options.length <= 4) {
      return (
        <div className="m-param-pills">
          {fp.options.map((o) => {
            const active = curKey === String(o.value);
            return (
              <button
                key={String(o.value)}
                type="button"
                disabled={disabled}
                className={`m-param-pill${active ? " active" : ""}`}
                onClick={() => onChange(o.value)}
              >
                {active && <Check size={12} />}
                <span>{o.label}</span>
              </button>
            );
          })}
        </div>
      );
    }
    return (
      <SelectField
        title="请选择"
        value={curKey}
        placeholder="请选择选项"
        options={fp.options.map((o) => ({ value: String(o.value), label: o.label }))}
        compact
        searchable={fp.options.length >= 8}
        disabled={disabled}
        onChange={(v) => {
          const hit = fp.options!.find((o) => String(o.value) === v);
          onChange(hit ? hit.value : v);
        }}
      />
    );
  }

  // 数值类型
  if (p.dataType >= 2 && p.dataType <= 6) {
    const isFloat = p.dataType === 5 || p.dataType === 6;
    const numVal = value === undefined || value === null || value === "" ? (fp.min ?? 0) : Number(value);
    return (
      <MobileNumberStepper
        value={Number.isFinite(numVal) ? numVal : (fp.min ?? 0)}
        min={fp.min}
        max={fp.max}
        step={isFloat ? 0.1 : 1}
        precision={isFloat ? 1 : 0}
        unit={p.unit}
        disabled={disabled}
        hintText={fp.min !== undefined && fp.max !== undefined ? `可调范围：${fp.min}～${fp.max}${p.unit ? ` ${p.unit}` : ""}` : undefined}
        onChange={onChange}
      />
    );
  }

  // 未适配的复合数组/对象参数：只读友好摘要，不向用户暴露原始 JSON 文本框
  if (p.dataType === 8 || p.dataType === 9) {
    return (
      <div className="m-param-sublist">
        <div className="m-param-readonly">{formatParamValue(p, value, deviceType)}</div>
        <div className="m-param-hint">该复合参数暂不支持手机端直接编辑，请在电脑端运维台调整</div>
      </div>
    );
  }

  // 普通文本 / 密码 / 多行文本
  const isSecret = SECRET_PROP_RE.test(p.propertyName);
  const textVal = value === undefined || value === null ? "" : String(value);
  if (p.displayType === 3) {
    return (
      <textarea
        className="m-input"
        style={{ minHeight: 68, paddingTop: 8, paddingBottom: 8, resize: "vertical", fontSize: 13 }}
        disabled={disabled}
        maxLength={fp.maxLength}
        value={textVal}
        onChange={(e) => onChange(e.target.value)}
        placeholder={p.description || "请输入内容"}
      />
    );
  }
  return (
    <input
      type={isSecret ? "password" : "text"}
      className="m-input"
      style={{ height: 38, fontSize: 13 }}
      disabled={disabled}
      maxLength={fp.maxLength}
      value={textVal}
      onChange={(e) => onChange(e.target.value)}
      placeholder={p.description || "请输入内容"}
    />
  );
}

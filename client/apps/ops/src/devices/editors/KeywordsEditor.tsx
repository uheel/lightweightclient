import { Checkbox, InputNumber } from "antd";
import { Label, num, toArray, type Structured } from "./shared";

/** 设备固定支持的 10 个唤醒词和默认灵敏度 / 阈值（取自平台网页端） */
const PRESET_WORDS: [string, number, number][] = [
  ["呼叫护工", 0.25, 0.35],
  ["呼叫护士", 0.25, 0.35],
  ["呼叫儿子", 0.25, 0.35],
  ["呼叫女儿", 0.25, 0.35],
  ["救命", 0.25, 0.4],
  ["别打我", 0.25, 0.35],
  ["救救我", 0.25, 0.35],
  ["有人抽烟", 0.25, 0.35],
  ["打死你", 0.25, 0.35],
  ["操你妈", 0.25, 0.35],
];

/** 报文里中文可能写成 \u6551 或去掉反斜杠的 u6551 */
function unescapeWord(w: string) {
  const s = w.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return /^(u[0-9a-fA-F]{4})+$/.test(s) ? s.replace(/u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : s;
}

interface Word {
  word: string;
  sens: number;
  th: number;
  on: boolean;
}

function readWords(v: unknown): Word[] {
  const raw = toArray(v);
  const got = new Map<string, [number, number]>();
  for (const r of raw ?? []) {
    const a = toArray(r);
    if (a && typeof a[0] === "string") got.set(unescapeWord(a[0]), [num(a[1], 0.25), num(a[2], 0.35)]);
  }
  const list: Word[] = PRESET_WORDS.map(([word, s, t]) => {
    const g = got.get(word);
    return { word, sens: g ? g[0] : s, th: g ? g[1] : t, on: raw ? got.has(word) : true };
  });
  // 预设之外的词（新固件可能有）也保留
  for (const [word, [s, t]] of got) if (!PRESET_WORDS.some((p) => p[0] === word)) list.push({ word, sens: s, th: t, on: true });
  return list;
}

const writeWords = (list: Word[]) => list.filter((w) => w.on).map((w) => [w.word, w.sens, w.th]);

export const OFFLSR_KEYWORDS: Structured = {
  wide: true,
  summary: (v) => {
    const on = readWords(v).filter((w) => w.on);
    return on.length ? `已启用 ${on.length} 个：${on.map((w) => w.word).join("、")}` : "—";
  },
  diff: (a, b) => {
    const x = readWords(a);
    const y = readWords(b);
    return y.flatMap((w) => {
      const o = x.find((q) => q.word === w.word);
      if (!o || o.on !== w.on) return [`${w.word}：${w.on ? "启用" : "停用"}`];
      if (w.on && (o.sens !== w.sens || o.th !== w.th)) return [`${w.word}：灵敏度 ${o.sens} → ${w.sens}，阈值 ${o.th} → ${w.th}`];
      return [];
    });
  },
  Editor: ({ value, onChange, onError, disabled }) => {
    const list = readWords(value);
    const set = (i: number, p: Partial<Word>) => {
      const next = list.map((w, j) => (j === i ? { ...w, ...p } : w));
      onError(next.some((w) => w.on) ? undefined : "至少启用 1 个唤醒词");
      onChange(writeWords(next));
    };
    const onCount = list.filter((w) => w.on).length;
    return (
      <div className="st">
        <div className="st-words">
          <div className="st-word head">
            <span>启用</span>
            <span>唤醒词</span>
            <Label text="灵敏度" help="0～1，越小越容易触发" />
            <Label text="阈值" help="0～1，越大越难唤醒。一般只需要调阈值" />
          </div>
          {list.map((w, i) => (
            <div key={w.word} className={`st-word${w.on ? "" : " off"}`}>
              <Checkbox checked={w.on} disabled={disabled || (w.on && onCount <= 1)} onChange={(e) => set(i, { on: e.target.checked })} />
              <span>{w.word}</span>
              <InputNumber size="small" value={w.sens} min={0} max={1} step={0.05} precision={2} disabled={disabled || !w.on} onChange={(x) => x !== null && set(i, { sens: Number(x) })} style={{ width: 84 }} />
              <InputNumber size="small" value={w.th} min={0} max={1} step={0.05} precision={2} disabled={disabled || !w.on} onChange={(x) => x !== null && set(i, { th: Number(x) })} style={{ width: 84 }} />
            </div>
          ))}
        </div>
        <small className="muted">唤醒词是设备固定的 10 个，只能选择启用哪些（至少 1 个）。</small>
      </div>
    );
  },
};

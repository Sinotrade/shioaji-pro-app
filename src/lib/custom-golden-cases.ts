// src/lib/custom-golden-cases.ts — 測試用：涵蓋 ta.* 與各種輸出的自訂指標範例。
import type { BarsInput } from './custom-runtime';

export const GOLDEN_SOURCES: Record<string, string> = {
    編輯器範例: `const fast = ta.ema(close, p.fast)
const slow = ta.ema(close, p.slow)
plot('動能', ta.sub(fast, slow), { kind: 'histogram', signed: true })
hline(0)`,
    均線與統計: `for (const k of ['sma','ema','wma','rma','stdev','highest','lowest','sum','change','roc','rsi','offset']) plot(k, ta[k](close, p.fast))`,
    波幅: `plot('tr', ta.tr(high, low, close)); plot('atr', ta.atr(high, low, close, p.fast), { width: 2, color: '#112233' })`,
    運算與交叉: `const a = ta.ema(close, 5), b = ta.ema(close, 20)
for (const k of ['add','sub','mul','div','max','min','avg','crossover','crossunder']) plot(k, ta[k](a, b))
plot('abs', ta.abs(ta.sub(a, b))); plot('cum', ta.cum(volume))`,
    價格帶: `band('通道', ta.add(hlc3, 2), ta.sub(ohlc4, 2), { border: 'dashed', width: 2 }); band('牆', 1010, 990)`,
    自己寫迴圈: `const out = []; let s = 0
for (let i = 0; i < close.length; i++) { s += (hl2[i] - open[i]) * Math.log(volume[i]); out.push(i % 7 === 3 ? NaN : s) }
plot('累積', out); hline(30); hline(70)`,
    日期與格式: `const f = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', hour: 'numeric', hourCycle: 'h23' })
plot('時', time.map((t) => Number(f.format(new Date(t * 1000)))))`,
    執行錯誤: `plot('x', close.map((v) => v.missing.value))`,
    沒有輸出: `const x = 1`,
};
export const GOLDEN_PARAMS = { fast: 12, slow: 26 };

export type GoldenBars = BarsInput;

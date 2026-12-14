// src/lib/utils/format.ts — 畫面數字的共用格式函式。
//
// 千分位跟著設定「數字千分位」（src/lib/number-format-prefs.ts，預設開）；
// 這裡是唯一讀這個設定、唯一呼叫 Intl.NumberFormat 的地方（design-rules.test.ts UI-KIT-1）。
// 輸入框、圖表價格軸、語音播報要固定不分組時傳 grouping: false。

import { getNumberGrouping } from '../number-format-prefs';

const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(minimum: number, maximum: number, grouping = getNumberGrouping()): Intl.NumberFormat {
    const key = `${minimum}-${maximum}-${grouping ? 1 : 0}`;
    let formatter = numberFormats.get(key);
    if (!formatter) {
        formatter = new Intl.NumberFormat('en-US', {
            minimumFractionDigits: minimum,
            maximumFractionDigits: maximum,
            useGrouping: grouping,
        });
        numberFormats.set(key, formatter);
    }
    return formatter;
}

/** 一般數字（取代直接呼叫 toLocaleString）。預設 0 到 3 位小數，和 toLocaleString('en-US') 相同；
 *  grouping 不給就跟著設定，給 false 固定不分組。null／undefined／NaN 回 '—'。 */
export function fmtNum(
    v: number | null | undefined,
    opts: { min?: number; max?: number; grouping?: boolean } = {},
): string {
    if (v === undefined || v === null || Number.isNaN(v)) return '—';
    const min = opts.min ?? 0;
    const max = Math.max(min, opts.max ?? 3);
    return numberFormat(min, max, opts.grouping ?? getNumberGrouping()).format(v);
}

export function fmtPrice(v: number | string | undefined, digits?: number) {
    if (v === undefined || v === null || v === '') return '—';
    const n = Number(v);
    if (Number.isNaN(n)) return '—';
    const d = digits ?? (Math.abs(n) >= 500 ? 0 : 2);
    return numberFormat(d, Math.max(d, 2)).format(n);
}

export function fmtInt(v: number | undefined) {
    if (v === undefined || v === null) return '—';
    return numberFormat(0, 3).format(v);
}

export function fmtSigned(v: number | string | undefined, digits = 2) {
    if (v === undefined || v === null || v === '') return '—';
    const n = Number(v);
    if (Number.isNaN(n)) return '—';
    const s = numberFormat(digits, digits).format(n);
    return n > 0 ? `+${s}` : s;
}

export function fmtPct(v: number | string | undefined) {
    if (v === undefined || v === null || v === '') return '—';
    const n = Number(v);
    if (Number.isNaN(n)) return '—';
    return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
}

export function fmtMoney(v: number | undefined) {
    if (v === undefined || v === null) return '—';
    return `$${numberFormat(0, 0).format(v)}`;
}

// Compact volume for tight ladder cells — odd-lot (盤中零股) books are in
// shares and routinely reach six digits: 9,999 → "9,999"  104,264 → "10.4萬"
// 2,345,678 → "235萬"  123,456,789 → "1.2億"
export function fmtCompactInt(v: number | undefined) {
    if (v === undefined || v === null || !Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a < 10_000) return numberFormat(0, 3).format(Math.round(v));
    if (a < 100_000_000) return `${(v / 10_000).toFixed(a < 1_000_000 ? 1 : 0)}萬`;
    return `${(v / 100_000_000).toFixed(1)}億`;
}

/** hh:mm:ss of an exchange time string (drops fractional seconds). */
export function fmtClock(time: string | undefined): string {
    const m = /(\d{1,2}:\d{2}:\d{2})/.exec(time ?? '');
    return m ? m[1]! : '';
}

// stock quantities arrive in SHARES (unit=Share). Brokers, fills and
// exchange statements show odd lots as 股, never as fractional 張 — render
// whole lots as 張 and the odd-lot remainder as 股 (issue #3). Compact,
// space-free form so tight table cells can't wrap mid-quantity:
//   1000 → "1張"   10 → "10股"   5010 → "5張+10股"
export function fmtStockLots(shares: number): string {
    const s = Math.round(shares);
    const lots = Math.trunc(s / 1000);
    const odd = s - lots * 1000;
    if (lots && odd) return `${numberFormat(0, 3).format(lots)}張+${odd}股`;
    if (lots) return `${numberFormat(0, 3).format(lots)}張`;
    return `${odd}股`;
}

// direction: TW convention — red up / green down. Returns 1 / -1 / 0.
export function dirOf(v: number | string | undefined): 1 | -1 | 0 {
    const n = Number(v ?? 0);
    if (Number.isNaN(n) || n === 0) return 0;
    return n > 0 ? 1 : -1;
}

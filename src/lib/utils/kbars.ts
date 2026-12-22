// src/lib/utils/kbars.ts — KBars column arrays -> candles, aggregation

import type { Candle, KBars } from '../types/market';

// kbar datetimes are Taiwan local; encode wall-clock as UTC so the chart
// axis shows Taiwan session times regardless of viewer timezone.
export function wallClockToUtc(dt: string): number {
    const y = Number(dt.slice(0, 4));
    const mo = Number(dt.slice(5, 7));
    const d = Number(dt.slice(8, 10));
    const h = Number(dt.slice(11, 13)) || 0;
    const mi = Number(dt.slice(14, 16)) || 0;
    const s = Number(dt.slice(17, 19)) || 0;
    return Date.UTC(y, mo - 1, d, h, mi, s) / 1000;
}

/**
 * 同 wallClockToUtc，但保留小數秒（成交時間 10:01:00.5 → …:00.5）。即時成交
 * 分桶要用它：截成整秒會讓 10:01:00.5 落進 10:01 那根、09:30:00.x 的開盤
 * 成交被當成開盤前而丟掉。K 棒標籤等整分時間照用 wallClockToUtc。
 */
export function wallClockToUtcPrecise(dt: string): number {
    const base = wallClockToUtc(dt);
    const frac = /^.{19}(\.\d+)/.exec(dt)?.[1];
    return frac ? base + Number(`0${frac}`) : base;
}

export function kbarsToCandles(k: KBars): Candle[] {
    const out: Candle[] = [];
    for (let i = 0; i < k.datetime.length; i++) {
        const dt = k.datetime[i];
        if (!dt) continue;
        out.push({
            time: wallClockToUtc(dt),
            open: k.Open[i] ?? 0,
            high: k.High[i] ?? 0,
            low: k.Low[i] ?? 0,
            close: k.Close[i] ?? 0,
            volume: k.Volume[i] ?? 0,
        });
    }
    out.sort((a, b) => a.time - b.time);
    return out;
}

// Aggregate 1-minute candles into N-minute or daily bars.
// 1 分 K 是 close-label-right（label 08:46 = 08:45:00–08:45:59 成交），
// N 分 K 必須沿用同一慣例：ceil 到桶的收盤 label（5 分 K = 08:50、
// 08:55…13:45，08:50 那根 = label 08:46–08:50）。floor 會整體早移
// 一分鐘且開盤桶只剩 4 根。日 K 維持日曆日。
// dayShiftSec：日 K 分桶前先加的位移 — 美股交易日在美東 21:00 換日，夜盤
// 21:00–24:00 的 1 分 K 要歸下一個交易日（us-quotes US_TRADING_DAY_SHIFT_SEC）；
// 台股不帶（依日曆日）
// barTime：自訂的分桶函式（K 線「N 分 K 從開盤起算」用 chart-bucket-anchor 的 anchoredBarTime，#421）；
// 沒給時整點對齊（barTimeOfLabel）
export function aggregate(
    candles: Candle[],
    minutes: number,
    dayShiftSec = 0,
    barTime?: (label: number) => number,
): Candle[] {
    if (minutes <= 1) return candles;
    const out: Candle[] = [];
    let cur: Candle | null = null;
    for (const c of candles) {
        const bucket = barTime ? barTime(c.time) : barTimeOfLabel(c.time, minutes, dayShiftSec);
        if (!cur || cur.time !== bucket) {
            if (cur) out.push(cur);
            cur = { ...c, time: bucket };
        } else {
            cur.high = Math.max(cur.high, c.high);
            cur.low = Math.min(cur.low, c.low);
            cur.close = c.close;
            cur.volume += c.volume;
        }
    }
    if (cur) out.push(cur);
    return out;
}

/**
 * 1 分 K 標籤 → N 分 K／日 K 的標籤（aggregate 與即時 K 棒共用，兩邊才對得起來）。
 * N 分 K 以每天 00:00（牆鐘）為起點每 N 分切一根（#444）：N 整除 1440（1、5、15、30、60、120…）
 * 時與從前的 epoch 對齊完全相同；不整除時每天不漂移，當天最後一根在午夜截斷。
 * 這是「整點對齊」；「從開盤起算」（#421）見 chart-bucket-anchor 的 anchoredBarTime
 */
export function barTimeOfLabel(label: number, minutes: number, dayShiftSec = 0): number {
    if (minutes <= 1) return label;
    if (minutes >= 1440) return Math.floor((label + dayShiftSec) / 86400) * 86400;
    const bucketSec = minutes * 60;
    if (86400 % bucketSec === 0) return Math.ceil(label / bucketSec) * bucketSec;
    // 標籤 00:00 是前一天最後一分鐘的收盤：歸前一天（off = 86400），和整除時的 ceil 一致
    const day = Math.ceil(label / 86400) * 86400 - 86400;
    const off = label - day;
    return day + Math.min(Math.ceil(off / bucketSec) * bucketSec, 86400);
}

// 台灣（交易所）時間 UTC+8、無日光節約 — 與本機時區無關，海外或
// 系統時區不是台北的使用者也要拿到同一套時段/日期
const TW_OFFSET_SEC = 8 * 3600;

// 現在時刻的台灣牆鐘時間，用 wallClockToUtc 同款編碼
export function nowWallClockUtc(): number {
    return Math.floor(Date.now() / 1000) + TW_OFFSET_SEC;
}

// 台灣日期 N 天前（負數 = 之後）的 YYYY-MM-DD
export function dateStrOffset(daysAgo: number): string {
    const d = new Date(
        Date.now() + TW_OFFSET_SEC * 1000 - daysAgo * 86400_000,
    );
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

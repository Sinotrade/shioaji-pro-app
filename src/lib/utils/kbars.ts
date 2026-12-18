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

/** 兩段 1 分 K 依時間先後接起來（older 在前） */
export function joinKbars<T extends KBars & { usExtendedHistory?: boolean }>(older: T, newer: T): T {
    const ext = older.usExtendedHistory ?? newer.usExtendedHistory;
    return {
        datetime: [...older.datetime, ...newer.datetime],
        Open: [...older.Open, ...newer.Open],
        High: [...older.High, ...newer.High],
        Low: [...older.Low, ...newer.Low],
        Close: [...older.Close, ...newer.Close],
        Volume: [...older.Volume, ...newer.Volume],
        Amount: [...older.Amount, ...newer.Amount],
        ...(ext === undefined ? {} : { usExtendedHistory: ext && (newer.usExtendedHistory ?? ext) }),
    } as T;
}

// 日／週／月的「分鐘數」（週期代號用；週、月的實際長度不固定）
export const WEEK_MINUTES = 7 * 1440;
export const MONTH_MINUTES = 30 * 1440;

/** 日／週／月 K 棒的時間：該日、該週一、該月 1 日的 00:00（牆鐘編碼） */
export function periodStart(time: number, minutes: number): number {
    const day = Math.floor(time / 86400);
    // 1970-01-01 是週四
    if (minutes === WEEK_MINUTES) return (day - ((day + 3) % 7)) * 86400;
    if (minutes === MONTH_MINUTES) return (day - (new Date(day * 86400_000).getUTCDate() - 1)) * 86400;
    return day * 86400;
}

// Aggregate 1-minute candles into N-minute, daily, weekly or monthly bars.
// 1 分 K 是 close-label-right（label 08:46 = 08:45:00–08:45:59 成交），
// N 分 K 必須沿用同一慣例：ceil 到桶的收盤 label（5 分 K = 08:50、
// 08:55…13:45，08:50 那根 = label 08:46–08:50）。floor 會整體早移
// 一分鐘且開盤桶只剩 4 根。日 K 維持日曆日。
// dayShiftSec：日 K 分桶前先加的位移 — 美股交易日在美東 21:00 換日，夜盤
// 21:00–24:00 的 1 分 K 要歸下一個交易日（us-quotes US_TRADING_DAY_SHIFT_SEC）；
// 台股不帶（依日曆日）
export function aggregate(candles: Candle[], minutes: number, dayShiftSec = 0): Candle[] {
    if (minutes <= 1) return candles;
    const out: Candle[] = [];
    let cur: Candle | null = null;
    const bucketSec = minutes * 60;
    for (const c of candles) {
        const bucket =
            minutes >= 1440
                ? periodStart(c.time + dayShiftSec, minutes)
                : Math.ceil(c.time / bucketSec) * bucketSec;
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

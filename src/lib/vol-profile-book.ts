// src/lib/vol-profile-book.ts — 分價量表的統計：歷史逐筆接上即時逐筆，不重複、不漏算.
//
// 歷史逐筆（/api/v1/data/ticks）是查詢那一刻以前的全部成交；即時逐筆從訂閱生效那一刻開始。
// 兩段會重疊：查詢還沒回來時就收到的即時逐筆，查詢結果裡也有。重疊的部分只能算一次：
// - 股票：即時逐筆帶交易所的累計量（total_volume），累計量沒有比已經算到的多，就是算過的。
//   累計量跳得比這一筆多，中間就有沒收到的成交（歷史沒查到的那一段、斷線的時候），畫面寫出少了多少。
// - 期貨、選擇權：累計量跨不跨夜盤沒有寫清楚，用成交時間（微秒）：不比歷史最後一筆新的就是算過的；
//   跟歷史最後一筆同一個時間的，對掉歷史裡同一個時間的筆數。

import type { SseTick } from './types/market';
import type { HistoryTicks } from './types/tick';

export interface VolLevel {
    buy: number; // 外盤 (tick_type 1)
    sell: number; // 內盤 (tick_type 2)
}

export interface VolBook {
    levels: Map<number, VolLevel>;
    /** true＝用累計量去重（股票）；false＝用成交時間（期貨、選擇權） */
    cumulative: boolean;
    /** 歷史接上了沒有；還沒接上前收到的即時逐筆先放 pending */
    merged: boolean;
    pending: SseTick[];
    /** 算進來的總量 */
    sum: number;
    /** 股票：已經算到交易所累計量的哪裡 */
    covered: number;
    /** 期貨、選擇權：已經算到哪一個成交時間（微秒）；同一個時間還要跳過幾筆 */
    uptoMicros: number;
    skip: number;
}

/** 歷史還沒回來時最多先收幾筆即時逐筆（UX-PERF-1：會累積的清單要有上限）；超過時丟最舊的，那幾筆歷史裡多半已經有了 */
export const PENDING_MAX = 20_000;

export function newVolBook(cumulative: boolean): VolBook {
    return { levels: new Map(), cumulative, merged: false, pending: [], sum: 0, covered: 0, uptoMicros: -Infinity, skip: 0 };
}

function add(book: VolBook, price: number, vol: number, tickType: number): void {
    if (!(price > 0) || !(vol > 0)) return;
    const lv = book.levels.get(price) ?? { buy: 0, sell: 0 };
    if (tickType === 1) lv.buy += vol;
    else if (tickType === 2) lv.sell += vol;
    else {
        lv.buy += vol / 2;
        lv.sell += vol / 2;
    }
    book.levels.set(price, lv);
    book.sum += vol;
}

/**
 * 成交時間換成微秒，只拿來比先後（台北的牆上時間直接當 UTC 算）。
 * date：2026-12-29 或 2026/12/29；time：10:15:30.123456（小數可以沒有）。看不懂回 NaN
 */
export function tickMicros(date: string, time: string): number {
    const d = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(date);
    const t = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?/.exec(time);
    if (!d || !t) return NaN;
    const ms = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]), Number(t[3]));
    return ms * 1000 + (t[4] ? Number(t[4].padEnd(6, '0').slice(0, 6)) : 0);
}

/** 歷史逐筆的 datetime：2026-12-29 10:15:30.123456（中間是空白或 T） */
export const historyMicros = (dt: string | undefined): number => (dt ? tickMicros(dt.slice(0, 10), dt.slice(11)) : NaN);

/** 加一筆即時逐筆；回傳有沒有算進去（算過的、歷史還沒回來先放著的都是 false） */
export function addLive(book: VolBook, tick: SseTick): boolean {
    if (!book.merged) {
        book.pending.push(tick);
        if (book.pending.length > PENDING_MAX) book.pending.shift();
        return false;
    }
    const total = tick.total_volume > 0 ? tick.total_volume : 0;
    if (book.cumulative && total > 0) {
        if (total <= book.covered) return false;
        book.covered = total;
    } else {
        const t = tickMicros(tick.date, tick.time);
        if (!Number.isFinite(t) || t < book.uptoMicros) return false;
        if (t === book.uptoMicros && book.skip > 0) {
            book.skip -= 1;
            return false;
        }
        if (t > book.uptoMicros) {
            book.uptoMicros = t;
            book.skip = 0;
        }
    }
    add(book, Number(tick.close), tick.volume, tick.tick_type);
    return true;
}

/** 接上歷史逐筆（查不到就傳 null，只用即時的），再把等著的即時逐筆照順序補進來 */
export function mergeHistory(book: VolBook, h: HistoryTicks | null): void {
    if (!book.merged && h) {
        let last = -Infinity;
        let same = 0;
        for (let i = 0; i < h.close.length; i++) {
            add(book, h.close[i] ?? 0, h.volume[i] ?? 0, h.tick_type[i] ?? 0);
            const t = historyMicros(h.datetime[i]);
            if (t > last) {
                last = t;
                same = 1;
            } else if (t === last) same += 1;
        }
        book.covered = book.sum;
        book.uptoMicros = last;
        book.skip = same;
    }
    book.merged = true;
    const waiting = book.pending;
    book.pending = [];
    for (const tick of waiting) addLive(book, tick);
}

/**
 * 股票：交易所的累計量比算進來的多多少（歷史沒查到的那一段、斷線時的成交沒收到）。
 * 差不到 0.5% 不算（四捨五入、價格 0 的那幾筆）；期貨、選擇權、還沒收到即時逐筆時都是 0
 */
export function shortOf(book: VolBook): number {
    if (!book.cumulative || !book.merged || book.covered <= 0) return 0;
    const short = book.covered - book.sum;
    return short >= Math.max(1, book.covered * 0.005) ? short : 0;
}

const dayText = (d: Date) => d.toISOString().slice(0, 10);
const weekend = (d: Date) => d.getUTCDay() === 0 || d.getUTCDay() === 6;
function nextWeekday(d: Date): Date {
    const next = new Date(d);
    do next.setUTCDate(next.getUTCDate() + 1);
    while (weekend(next));
    return next;
}

/**
 * 要查哪一天的歷史逐筆（照順序查，查到有成交的那一天就停）。
 * 期貨、選擇權 15:00 以後的夜盤算下一個交易日（不知道假日，先查下一個平日，沒有再查今天）；
 * 半夜到 05:00 是今天的交易日，週六凌晨是下週一的。其他商品只查今天。白天只查一天，不多用一次逐筆查詢
 */
export function historyDates(fop: boolean, now = Date.now()): string[] {
    const tw = new Date(now + 8 * 3600_000);
    const today = dayText(tw);
    if (!fop) return [today];
    const hour = tw.getUTCHours();
    const trade = hour >= 15 || (hour < 5 && weekend(tw)) ? nextWeekday(tw) : tw;
    return dayText(trade) === today ? [today] : [dayText(trade), today];
}

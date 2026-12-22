import { nightWindowOf } from './day-range';
import { CLOSE_GRACE, hasNightSession, sessionWindowFor, tickBucket, type SessionKind } from './intraday-session';
import type { Candle } from './types/market';

type Close = Pick<Candle, 'time' | 'close'>;
type Point = Close & { x: number };
const DAY = 86400;
const HOUR = 3600;

// 休市帶不按實際經過時間伸展，週五夜盤和週一日盤也留相同的間隔。
export const nightEnd = 0.51;
export const dayStart = 0.57;

function windowOf(kind: SessionKind, time: number, longDay: boolean) {
    const midnight = Math.floor(time / DAY) * DAY;
    if (hasNightSession(kind)) {
        const close = midnight + (longDay ? 16.25 : 13.75) * HOUR;
        if (time >= midnight + 8.75 * HOUR && time <= close + CLOSE_GRACE) {
            return { start: midnight + 8.75 * HOUR, end: close, night: false };
        }
        if (time <= midnight + 5 * HOUR + CLOSE_GRACE) {
            const win = sessionWindowFor(kind, midnight);
            return longDay ? { ...win, start: win.start + 2.25 * HOUR } : win;
        }
        if (longDay) return { start: midnight + 17.25 * HOUR, end: midnight + DAY + 5 * HOUR, night: true };
    }
    return sessionWindowFor(kind, time);
}

export function liveMinute(kind: SessionKind, time: number, longDay: boolean) {
    const win = windowOf(kind, time, longDay);
    return time >= win.start && time <= win.end + CLOSE_GRACE ? tickBucket(win, time) : undefined;
}

export function chartPoints(kind: SessionKind, bars: readonly Close[], session: 'all' | 'day', longDay = false) {
    const day: Point[] = [], night: Point[] = [];
    const full = hasNightSession(kind) && session === 'all';
    for (let i = bars.length - 1; i >= 0; i--) {
        const { time, close } = bars[i]!;
        const win = windowOf(kind, time, longDay);
        if (!(close > 0) || time <= win.start || time > win.end + CLOSE_GRACE || (win.night && !full)) continue;
        const previous = nightWindowOf(win.start);
        const overnight = win.night ? win : { ...previous, start: previous.start + (longDay ? 2.25 * HOUR : 0) };
        for (let j = i; j >= 0; j--) {
            const b = bars[j]!;
            if (b.time <= (full ? overnight.start : win.start)) break;
            if (!(b.close > 0)) continue;
            const part = (start: number, end: number) => Math.min(1, (b.time - start) / (end - start));
            if (!win.night && b.time > win.start) {
                const x = part(win.start, win.end);
                day.push({ close: b.close, time: b.time, x: full ? dayStart + x * (1 - dayStart) : x });
            } else if (full && b.time <= overnight.end + CLOSE_GRACE) {
                night.push({ close: b.close, time: b.time, x: nightEnd * part(overnight.start, overnight.end) });
            }
        }
        break;
    }
    return { day: day.reverse(), night: night.reverse(), full };
}

/**
 * 只看日盤時，畫面上的漲跌與參考價在夜盤開始後屬於夜盤，不能拿來配日盤的走勢。最新一筆是夜盤時，
 * 傳回前一個日盤的收盤（沒有結算價可用，和個股走勢回看日盤一樣），查詢範圍內沒有就是 0；其他情況傳回 undefined。
 */
export function dayLineReference(kind: SessionKind, bars: readonly Close[], longDay: boolean): number | undefined {
    if (!hasNightSession(kind)) return undefined;
    let shown: number | undefined, night = false;
    for (let i = bars.length - 1; i >= 0; i--) {
        const { time, close } = bars[i]!;
        const win = windowOf(kind, time, longDay);
        if (!(close > 0) || time <= win.start || time > win.end + CLOSE_GRACE) continue;
        if (win.night) night = true;
        else if (!night) return undefined;
        else if (shown === undefined) shown = win.start;
        else if (win.start < shown) return close;
    }
    return night ? 0 : undefined;
}

function tradingDay(win: { start: number; night: boolean }) {
    const day = Math.floor(win.start / DAY) * DAY;
    return !win.night ? day : day + (new Date(day * 1000).getUTCDay() === 5 ? 3 * DAY : DAY);
}

/** 成交帶的開高低，期貨夜盤與日盤各一份；time 是那筆成交的分鐘（liveMinute） */
export type SessionPrices = { time: number; open: number; high: number; low: number };
export const sessionStart = (kind: SessionKind, time: number, longDay: boolean) => windowOf(kind, time, longDay).start;

// 卡片的日 K 只彙整已載入的分鐘，不為切換呈現另外查詢。行情一批只看得到最後一筆，
// 所以即時收到的時段另外併入成交帶的開高低。
export function dailyBars(kind: SessionKind, bars: readonly Candle[], session: 'all' | 'day', longDay: boolean, sessions: readonly SessionPrices[] = []) {
    const result: Candle[] = [];
    const full = hasNightSession(kind) && session === 'all';
    let complete = !full, night = false;
    for (const bar of bars) {
        const win = windowOf(kind, bar.time, longDay);
        if (bar.time <= win.start || bar.time > win.end + CLOSE_GRACE || (win.night && session === 'day')) continue;
        const time = tradingDay(win);
        night ||= win.night;
        if (!result.length && win.night && Math.floor(bar.time / DAY) === Math.floor(win.start / DAY)) complete = true;
        const last = result.at(-1);
        if (last?.time === time) {
            last.high = Math.max(last.high, bar.high);
            last.low = Math.min(last.low, bar.low);
            last.close = bar.close;
            last.volume += bar.volume;
        } else result.push({ ...bar, time });
    }
    for (const { time, open, high, low } of sessions) {
        const win = windowOf(kind, time, longDay);
        const candle = result.find(c => c.time === tradingDay(win));
        if (!candle || (win.night && session === 'day')) continue;
        if (win.night && candle === result[0]) complete = true;
        // 期貨日盤成交帶的開盤是日盤的，含夜盤的那根從夜盤開始
        if (open > 0 && (!full || win.night)) candle.open = open;
        if (high > 0) candle.high = Math.max(candle.high, high);
        if (low > 0) candle.low = Math.min(candle.low, low);
    }
    // 查詢範圍從日曆日開始，第一個交易日常缺前半夜盤，開高低不對就不畫
    return night && !complete ? result.slice(1) : result;
}

/** 時間刻度：[文字, 位置 0–1, 對齊 0 左 0.5 中 1 右, 幾級：0 兩端、1 主要、2 次要] */
export type AxisLabel = [text: string, x: number, anchor: number, level: number];

export function timeAxis(kind: SessionKind, session: 'all' | 'day', longDay: boolean): AxisLabel[] {
    if (hasNightSession(kind)) {
        const close = longDay ? '16:15' : '13:45';
        if (session === 'all') return [
            [longDay ? '17:15' : '15:00', 0, 0, 0],
            ['22:00', nightEnd * (longDay ? 4.75 / 11.75 : 0.5), 0.5, 2],
            ['08:45', dayStart, 0, 1], [close, 1, 1, 0],
        ];
        return longDay ? [['08:45', 0, 0, 0], ['11', 0.3, 0.5, 1], ['14', 0.7, 0.5, 1], [close, 1, 1, 0]]
            : [['08:45', 0, 0, 0], ['10', 0.25, 0.5, 2], ['12', 0.65, 0.5, 1], [close, 1, 1, 0]];
    }
    if (kind === 'US') return [['09:30', 0, 0, 0], ['12:00', 2.5 / 6.5, 0.5, 1], ['16:00', 1, 1, 0]];
    return ['09', '10', '11', '12', '13'].map((text, i) => [text, i / 4.5, i ? 0.5 : 0, i % 4 ? i % 2 + 1 : 0]);
}

/** 依寬度（以刻度字級的 em 計）留下不會相疊的刻度。同一級一起收，間隔才一致。等寬字每字 0.6em。 */
export function fitAxis(labels: AxisLabel[], em: number): AxisLabel[] {
    for (let level = 2; level >= 0; level--) {
        const kept = labels.filter(label => label[3] <= level);
        let end = -Infinity;
        const fits = kept.every(([text, x, anchor]) => {
            const width = text.length * 0.6;
            const start = x * em - width * anchor;
            const ok = start >= end + 0.3 && start > -0.01 && start + width <= em + 0.01;
            end = start + width;
            return ok;
        });
        if (fits) return kept;
    }
    return [];
}

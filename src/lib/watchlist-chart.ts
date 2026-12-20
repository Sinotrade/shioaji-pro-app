import { nightWindowOf } from './day-range';
import { CLOSE_GRACE, hasNightSession, sessionWindowFor, tickBucket, type SessionKind } from './intraday-session';
import type { Candle } from './types/market';

type Close = Pick<Candle, 'time' | 'close'>;
type Point = Close & { x: number };
const DAY = 86400;
const HOUR = 3600;

// 休市帶不按實際經過時間伸展，週五夜盤和週一日盤也留相同的間隔。
export const nightEnd = 0.62;
export const dayStart = 0.68;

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

// 卡片的日 K 只彙整已載入的分鐘，不為切換呈現另外查詢。
export function dailyBars(kind: SessionKind, bars: readonly Candle[], session: 'all' | 'day', longDay: boolean) {
    const result: Candle[] = [];
    for (const bar of bars) {
        const win = windowOf(kind, bar.time, longDay);
        if (bar.time <= win.start || bar.time > win.end + CLOSE_GRACE || (win.night && session === 'day')) continue;
        let time = Math.floor(win.start / DAY) * DAY;
        if (win.night) time += new Date(time * 1000).getUTCDay() === 5 ? 3 * DAY : DAY;
        const last = result.at(-1);
        if (last?.time === time) {
            last.high = Math.max(last.high, bar.high);
            last.low = Math.min(last.low, bar.low);
            last.close = bar.close;
            last.volume += bar.volume;
        } else result.push({ ...bar, time });
    }
    return result;
}

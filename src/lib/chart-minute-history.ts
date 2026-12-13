import { CLOSE_GRACE, sessionWindowFor } from './intraday-session';
import type { Candle } from './types/market';
import { aggregate, calendarHistoryDays, dateStrOffset, wallClockToUtc } from './utils/kbars';

// A panel keeps a single contiguous minute history. Only the visible window
// is aggregated, so switching from a daily chart to 1m stays inexpensive.
export interface MinuteHistory {
    key: string;
    days: number;
    includePreviousNight: boolean;
    raw: Candle[];
}

// When switching to weeks/months, skip the partial oldest bucket until the
// older page has arrived. A negative result means no complete start is known.
export function availableDays(history: MinuteHistory, requested: number, minutes: number) {
    let days = Math.min(requested, history.days);
    while (days >= 0 && calendarHistoryDays(days, minutes) > history.days) days--;
    return days;
}

export function barsForWindow(history: MinuteHistory, days: number, minutes: number) {
    const { raw } = history;
    let start = 0;
    if (days < history.days) {
        const midnight = wallClockToUtc(dateStrOffset(days));
        // Close labels at midnight belong to the preceding day.
        start = raw.length;
        while (start && raw[start - 1]!.time > midnight) start--;
        // Fubon indexes the night session by the next trading date. The last
        // observed minute before the cutoff can be Friday night's Saturday
        // close when the requested range starts on Monday.
        const previous = raw[start - 1];
        if (history.includePreviousNight && minutes < 1440 && previous) {
            const session = sessionWindowFor('FUT', previous.time - CLOSE_GRACE);
            if (session.night && previous.time > session.start) {
                while (start && raw[start - 1]!.time > session.start) start--;
            }
        }
    }
    // Keep the live series independent of the minute source, including 1m.
    if (minutes === 1) {
        const bars = raw.slice(start);
        // Only the live tail is mutable.
        if (bars.length) bars[bars.length - 1] = { ...bars[bars.length - 1]! };
        return bars;
    }
    return aggregate(start ? raw.slice(start) : raw, minutes);
}

export function appendTrade(bars: Candle[], bucket: number, price: number, volume: number) {
    const last = bars.at(-1);
    if (!last || bucket > last.time) {
        const bar = { time: bucket, open: price, high: price, low: price, close: price, volume };
        bars.push(bar);
        return bar;
    }
    if (bucket < last.time) return null;
    last.high = Math.max(last.high, price);
    last.low = Math.min(last.low, price);
    last.close = price;
    last.volume += volume;
    return last;
}

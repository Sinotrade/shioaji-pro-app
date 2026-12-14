import { CLOSE_GRACE, sessionWindowFor } from './intraday-session';
import type { SecurityType } from './types/contract';
import type { Candle } from './types/market';
import { aggregate, calendarHistoryDays, dateStrOffset, wallClockToUtc } from './utils/kbars';

// Calendar bars use Taiwan wall-clock days, including the night session's
// midnight split. Aligned hours retain that boundary and can be re-grouped.
export function historyTimeframe(kind: SecurityType, minutes: number) {
    if (kind !== 'STK' && kind !== 'FUT') return 1;
    // Four-hour futures candles start at 08:45, not at a whole hour.
    if (minutes === 240 && kind === 'FUT') return 15;
    const supported = kind === 'STK' ? [60, 30, 15, 10, 5, 3] : [60, 30, 15, 10, 5];
    return supported.find(width => minutes % width === 0) ?? 1;
}

export interface MinuteHistory {
    resolution: number;
    days: number;
    includePreviousNight: boolean;
    raw: Candle[];
}

// Never split a coarse bar into finer bars. Prefer the longest compatible
// window, and prefer an exact match when it already covers the request.
export function compatibleHistory(cache: Map<number, MinuteHistory>, days: number, minutes: number) {
    let best: MinuteHistory | undefined;
    for (const entry of cache.values()) {
        if (!entry.raw.length || minutes % entry.resolution !== 0) continue;
        if (entry.resolution === minutes && entry.days >= days) return entry;
        if (!best || entry.days > best.days) best = entry;
    }
    return best;
}

// A wider page can arrive at a coarser resolution than the cached preview.
// Preserve the finer source separately for switches back and live updates.
export function prependPage(history: MinuteHistory, page: Candle[], resolution: number, days: number) {
    const width = Math.max(history.resolution, resolution);
    const recent = history.resolution === width ? history.raw : aggregate(history.raw, width);
    const boundary = recent[0]?.time ?? Infinity;
    const older = (resolution === width ? page : aggregate(page, width)).filter(bar => bar.time < boundary);
    return {
        ...history, days, resolution: width,
        raw: older.length ? [...older, ...recent] : recent,
    };
}

// When switching to weeks/months, skip the partial oldest bucket until the
// older page has arrived. A negative result means no complete start is known.
export function availableDays(history: MinuteHistory, requested: number, minutes: number) {
    let days = Math.min(requested, history.days);
    while (days >= 0 && calendarHistoryDays(days, minutes) > history.days) days--;
    return days;
}

export function barsForWindow(history: MinuteHistory, days: number, minutes: number, sessionType?: SecurityType) {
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
    if (minutes === history.resolution) {
        const bars = raw.slice(start);
        // Only the live tail is mutable.
        if (bars.length) bars[bars.length - 1] = { ...bars[bars.length - 1]! };
        return bars;
    }
    let window = start ? raw.slice(start) : raw;
    if (minutes === 240 && sessionType && history.resolution > 1) {
        // Identify each source candle by its first minute so a final print
        // at 13:45 labelled 14:00 stays in the day session.
        window = window.map(b => ({ ...b, time: b.time - (history.resolution - 1) * 60 }));
    }
    return aggregate(window, minutes, sessionType);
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

import { expect, it } from 'vitest';
import { chartPoints, dailyBars, liveMinute } from './watchlist-chart';

const bar = (dt: string, close: number) => ({ time: Date.parse(dt + ':00Z') / 1000, close });

it('uses Friday night through Monday day without connecting across the break', () => {
    const bars = [bar('2026-12-18T13:45', 9), bar('2026-12-18T15:01', 10),
        bar('2026-12-19T05:00', 11), bar('2026-12-21T08:46', 12), bar('2026-12-21T13:45', 13)];
    const all = chartPoints('FUT', bars, 'all');
    expect(all.night.map(p => p.close)).toEqual([10, 11]);
    expect(all.day.map(p => p.close)).toEqual([12, 13]);
    expect(all.night[1]!.x).toBeLessThan(all.day[0]!.x);
    expect(all.day[1]!.x).toBe(1);
    const next = [...bars, bar('2026-12-21T15:01', 14)];
    expect(chartPoints('FUT', next, 'all').day).toEqual([]);
    expect(chartPoints('FUT', next, 'day').day.map(p => p.close)).toEqual([12, 13]);
    expect(chartPoints('FUT', next, 'day').night).toEqual([]);
});

it('selects only the latest regular US session and respects elapsed time', () => {
    const bars = [bar('2026-12-17T16:00', 9), bar('2026-12-18T09:31', 10), bar('2026-12-18T12:45', 11), bar('2026-12-18T17:00', 12)];
    const view = chartPoints('US', bars, 'all');
    expect(view.day.map(p => p.close)).toEqual([10, 11]);
    expect(view.day[1]!.x).toBeCloseTo(0.5);
});

it('uses minute-end labels even at the open and keeps the futures close in its own session', () => {
    const opening = bar('2026-12-18T08:45', 10);
    expect(liveMinute('FUT', opening.time, false)).toBe(opening.time + 60);
    const close = bar('2026-12-18T13:45', 11);
    expect(liveMinute('FUT', close.time + 12, false)).toBe(close.time);
    expect(liveMinute('FUT', close.time + 900, false)).toBeUndefined();
});

it('groups the same trading day for daily candles without switching to a new source', () => {
    const bars = [bar('2026-12-18T15:01', 10), bar('2026-12-19T05:00', 11), bar('2026-12-21T08:46', 12)]
        .map(b => ({ ...b, open: b.close, high: b.close, low: b.close, volume: 1 }));
    expect(dailyBars('FUT', bars, 'all', false)).toMatchObject([{ open: 10, low: 10, high: 12, close: 12 }]);
    expect(dailyBars('FUT', bars, 'day', false)).toMatchObject([{ open: 12, low: 12, high: 12, close: 12 }]);
});

it('keeps afternoon trades and excludes the night for long-day futures in day mode', () => {
    const bars = [bar('2026-12-17T17:16', 12), bar('2026-12-18T15:20', 10), bar('2026-12-18T16:15', 11)]
        .map(b => ({ ...b, open: b.close, high: b.close, low: b.close, volume: 1 }));
    const view = chartPoints('FUT', bars, 'day', true);
    expect(view.full).toBe(false);
    expect(view.night).toEqual([]);
    expect(view.day.map(p => p.close)).toEqual([10, 11]);
    expect(view.day.at(-1)!.x).toBe(1);
    expect(dailyBars('FUT', bars, 'day', true)).toMatchObject([{ open: 10, high: 11, close: 11 }]);
});

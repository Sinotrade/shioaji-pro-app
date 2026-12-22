import { expect, it } from 'vitest';
import { chartPoints, dailyBars, dayLineReference, fitAxis, liveMinute, timeAxis } from './watchlist-chart';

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

it('東證 08:00 開盤起的日盤都畫，17:25 後才是夜盤', () => {
    const bars = [bar('2026-12-17T17:26', 8), bar('2026-12-18T08:01', 9), bar('2026-12-18T15:30', 10), bar('2026-12-18T16:15', 11)];
    const view = chartPoints('FUT_TOPIX', bars, 'all');
    expect([view.night.map(p => p.close), view.day.map(p => p.close)]).toEqual([[8], [9, 10, 11]]);
});

it('selects only the latest regular US session and respects elapsed time', () => {
    const bars = [bar('2026-12-17T16:00', 9), bar('2026-12-18T09:31', 10), bar('2026-12-18T12:45', 11), bar('2026-12-18T17:00', 12)];
    const view = chartPoints('US', bars, 'all');
    expect(view.day.map(p => p.close)).toEqual([10, 11]);
    expect(view.day[1]!.x).toBeCloseTo(0.5);
});

it('uses minute-end labels even at the open and keeps the futures close in its own session', () => {
    const opening = bar('2026-12-18T08:45', 10);
    expect(liveMinute('FUT', opening.time)).toBe(opening.time + 60);
    const close = bar('2026-12-18T13:45', 11);
    expect(liveMinute('FUT', close.time + 12)).toBe(close.time);
    expect(liveMinute('FUT', close.time + 900)).toBeUndefined();
});

it('groups the same trading day for daily candles without switching to a new source', () => {
    const bars = [bar('2026-12-18T15:01', 10), bar('2026-12-19T05:00', 11), bar('2026-12-21T08:46', 12)]
        .map(b => ({ ...b, open: b.close, high: b.close, low: b.close, volume: 1 }));
    expect(dailyBars('FUT', bars, 'all')).toMatchObject([{ open: 10, low: 10, high: 12, close: 12 }]);
    expect(dailyBars('FUT', bars, 'day')).toMatchObject([{ open: 12, low: 12, high: 12, close: 12 }]);
});

it('keeps afternoon trades and excludes the night for long-day futures in day mode', () => {
    const bars = [bar('2026-12-17T17:26', 12), bar('2026-12-18T15:20', 10), bar('2026-12-18T16:15', 11)]
        .map(b => ({ ...b, open: b.close, high: b.close, low: b.close, volume: 1 }));
    const view = chartPoints('FUT_LONG', bars, 'day');
    expect(view.full).toBe(false);
    expect(view.night).toEqual([]);
    expect(view.day.map(p => p.close)).toEqual([10, 11]);
    expect(view.day.at(-1)!.x).toBe(1);
    expect(dailyBars('FUT_LONG', bars, 'day')).toMatchObject([{ open: 10, high: 11, close: 11 }]);
});

const shown = (kind: Parameters<typeof timeAxis>[0], session: 'all' | 'day', em: number) =>
    fitAxis(timeAxis(kind, session), em).map(([label]) => label);

it('刻度放得下就全部標，放不下先收次要的，不留一邊疏一邊密', () => {
    expect(shown('STK', 'all', 15)).toEqual(['09', '10', '11', '12', '13']);
    expect(shown('STK', 'all', 7)).toEqual(['09', '11', '13']);
    expect(shown('FUT', 'all', 19)).toEqual(['15:00', '22:00', '08:45', '13:45']);
    expect(shown('FUT', 'all', 15)).toEqual(['15:00', '08:45', '13:45']);
    expect(shown('FUT', 'all', 8)).toEqual(['15:00', '13:45']);
    expect(shown('FUT', 'day', 18)).toEqual(['08:45', '10', '12', '13:45']);
    expect(shown('FUT', 'day', 13)).toEqual(['08:45', '12', '13:45']);
    expect(shown('FUT_LONG', 'all', 24)).toEqual(['17:25', '22:00', '08:45', '16:15']);
    expect(shown('FUT_TOPIX', 'all', 24)).toEqual(['17:25', '22:00', '08:00', '16:15']);
    expect(shown('FUT_LONG', 'day', 18)).toEqual(['08:45', '11', '14', '16:15']);
    expect(shown('US', 'all', 15)).toEqual(['09:30', '12:00', '16:00']);
    expect(shown('STK', 'all', 0)).toEqual([]);
});

it('刻度的位置和同一時間的價格點相同', () => {
    for (const [kind, label, dt] of [['STK', '11', '2026-12-18T11:00'], ['US', '12:00', '2026-12-18T12:00'],
        ['FUT', '22:00', '2026-12-17T22:00'],
        ['FUT_LONG', '22:00', '2026-12-17T22:00'], ['FUT_TOPIX', '22:00', '2026-12-17T22:00']] as const) {
        const { day, night } = chartPoints(kind, [bar(dt, 1), bar('2026-12-18T13:00', 2)], 'all');
        expect(timeAxis(kind, 'all').find(([text]) => text === label)![1]).toBeCloseTo([...night, ...day][0]!.x);
    }
});

it('日 K 不畫缺了前半夜盤的第一天，只有這一天也不畫', () => {
    const bars = [bar('2026-12-16T03:00', 9), bar('2026-12-16T09:00', 10), bar('2026-12-16T15:01', 11), bar('2026-12-17T09:00', 12)]
        .map(b => ({ ...b, open: b.close, high: b.close, low: b.close, volume: 1 }));
    expect(dailyBars('FUT', bars, 'all')).toMatchObject([{ open: 11, close: 12 }]);
    // 起點是週一：週五晚上的夜盤不在範圍內，一樣算不完整
    expect(dailyBars('FUT', bars.slice(1), 'all')).toMatchObject([{ open: 11, close: 12 }]);
    expect(dailyBars('FUT', bars.slice(0, 2), 'all')).toEqual([]);
    // 夜盤成交帶的開高低補得齊，就是完整的
    expect(dailyBars('FUT', bars.slice(0, 2), 'all', [{ time: bars[0]!.time, open: 8, high: 12, low: 7 }]))
        .toMatchObject([{ open: 8, high: 12, low: 7, close: 10 }]);
    // 只看日盤、或沒有夜盤的商品，第一天是完整的
    expect(dailyBars('FUT', bars, 'day')).toHaveLength(2);
    expect(dailyBars('FUT', [bars[1]!, bars[3]!], 'all')).toHaveLength(2);
});

it('今天的日 K 併入成交帶的開高低；夜盤開始的那天，日盤的開盤價不蓋掉夜盤開盤', () => {
    const bars = [bar('2026-12-17T15:01', 100), bar('2026-12-18T08:46', 101)]
        .map(b => ({ ...b, open: b.close, high: b.close, low: b.close, volume: 1 }));
    const today = { time: bars[1]!.time, open: 105, high: 110, low: 99 };
    expect(dailyBars('FUT', bars, 'all', [today])).toMatchObject([{ open: 100, high: 110, low: 99, close: 101 }]);
    expect(dailyBars('FUT', bars, 'day', [today])).toMatchObject([{ open: 105, high: 110, low: 99, close: 101 }]);
    expect(dailyBars('FUT', bars, 'day', [{ ...today, time: today.time + 86400 * 3 }])).toMatchObject([{ open: 101, high: 101 }]);
    expect(dailyBars('FUT', bars, 'day', [{ time: today.time, open: 0, high: 0, low: 0 }])).toMatchObject([{ open: 101, low: 101 }]);
});

it('夜盤與日盤各自的開高低都併進同一根日 K', () => {
    const bars = [bar('2026-12-17T15:01', 101), bar('2026-12-18T08:46', 103)]
        .map(b => ({ ...b, open: b.close, high: b.close, low: b.close, volume: 1 }));
    const night = { time: bars[0]!.time, open: 100, high: 110, low: 99 }, day = { time: bars[1]!.time, open: 102, high: 104, low: 102 };
    expect(dailyBars('FUT', bars, 'all', [night, day])).toMatchObject([{ open: 100, high: 110, low: 99, close: 103 }]);
    expect(dailyBars('FUT', bars, 'day', [night, day])).toMatchObject([{ open: 102, high: 104, low: 102, close: 103 }]);
});

it('只看日盤、最新成交已是夜盤時，用日盤的前一個日盤收盤當參考價', () => {
    const bars = [bar('2026-12-17T13:45', 100), bar('2026-12-17T15:01', 120), bar('2026-12-18T08:46', 105), bar('2026-12-18T13:45', 98)];
    expect(dayLineReference('FUT', bars)).toBeUndefined(); // 夜盤還沒成交：畫面上的就是日盤
    const night = [...bars, bar('2026-12-18T15:01', 130)];
    expect(dayLineReference('FUT', night)).toBe(100);
    expect(dayLineReference('FUT', night.slice(2))).toBe(0); // 查詢範圍內沒有前一個日盤
    expect(dayLineReference('FUT', [...night, bar('2026-12-21T08:46', 129)])).toBeUndefined();
    expect(dayLineReference('STK', bars)).toBeUndefined();
    // 日盤到 16:15 的商品：16:00 是日盤、17:26 才是夜盤
    const long = [bar('2026-12-17T16:15', 50), bar('2026-12-18T08:46', 51), bar('2026-12-18T16:00', 52)];
    expect(dayLineReference('FUT_LONG', long)).toBeUndefined();
    expect(dayLineReference('FUT_LONG', [...long, bar('2026-12-18T17:26', 60)])).toBe(50);
});

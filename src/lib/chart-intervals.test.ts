import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { barTimeOfLabel, candleBarTime } from './chart-trade';
import { CHART_INTERVAL_FAVORITES_KEY, CHART_INTERVAL_METAS, DEFAULT_INTERVAL_FAVORITES, toggleIntervalFavorite } from './chart-intervals';
import { aggregate, MONTH_MINUTES, WEEK_MINUTES, wallClockToUtc as t } from './utils/kbars';
import { CHART_INTERVALS } from './workspace';

const bar = (at: string, open: number, high: number, low: number, close: number, volume: number) =>
    ({ time: t(at), open, high, low, close, volume });

describe('週、月 K 彙總', () => {
    // 2026-09-30 週三、10-02 週五、10-03 週六（夜盤跨午夜）、10-05 週一
    const bars = [
        bar('2026-09-30T09:01:00', 10, 12, 9, 11, 1),
        bar('2026-10-02T13:30:00', 11, 20, 8, 15, 2),
        bar('2026-10-03T04:00:00', 15, 16, 14, 16, 3),
        bar('2026-10-05T09:01:00', 17, 18, 13, 14, 4),
    ];
    it('週線以週一為界：開第一筆、高最大、低最小、收最後、量加總', () => {
        expect(aggregate(bars, WEEK_MINUTES)).toEqual([
            bar('2026-09-28T00:00:00', 10, 20, 8, 16, 6),
            bar('2026-10-05T00:00:00', 17, 18, 13, 14, 4),
        ]);
    });
    it('月線以每月 1 日為界', () => {
        expect(aggregate(bars, MONTH_MINUTES)).toEqual([
            bar('2026-09-01T00:00:00', 10, 12, 9, 11, 1),
            bar('2026-10-01T00:00:00', 11, 20, 8, 14, 9),
        ]);
    });
    it('即時成交的歸併和歷史彙總落在同一根', () => {
        for (const minutes of [WEEK_MINUTES, MONTH_MINUTES]) {
            const [last] = aggregate([bars[3]!], minutes);
            expect(barTimeOfLabel(bars[3]!.time, minutes)).toBe(last!.time);
            expect(candleBarTime('STK', bars[3]!.time, minutes)).toBe(last!.time);
        }
    });
});

describe('週期收藏', () => {
    const store = new Map<string, string>();
    beforeEach(() => {
        store.clear();
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => store.set(k, v),
        });
    });
    afterEach(() => vi.unstubAllGlobals());
    const saved = () => JSON.parse(store.get(CHART_INTERVAL_FAVORITES_KEY)!);

    it('清單與存檔值一致', () => {
        expect(CHART_INTERVAL_METAS.map((m) => m.id)).toEqual([...CHART_INTERVALS]);
        expect(DEFAULT_INTERVAL_FAVORITES).toEqual(['1m', '5m', '15m', '60m', '1D']);
    });
    it('沒設定過從預設開始，之後依使用者的收藏並由短到長', () => {
        toggleIntervalFavorite('20m');
        expect(saved()).toEqual(['1m', '5m', '15m', '20m', '60m', '1D']);
        for (const id of saved()) toggleIntervalFavorite(id);
        expect(saved()).toEqual([]);
        toggleIntervalFavorite('1M');
        expect(saved()).toEqual(['1M']);
    });
});

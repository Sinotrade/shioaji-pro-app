import { describe, expect, it } from 'vitest';
import { barTimeOfLabel, candleBarTime, candleMinuteLabel, twChartTrade, usChartTrade, usKindMinuteLabel } from './chart-trade';
import { aggregate } from './utils/kbars';

const D = Date.UTC(2026, 10, 18) / 1000; // 牆鐘編碼的當天 00:00
const hm = (h: number, m: number, s = 0) => D + h * 3600 + m * 60 + s;

describe('US minute labels', () => {
    it('puts the closing cross (16:00:00–16:00:15) in the 16:00 bar for every timeframe', () => {
        const t = hm(16, 0, 1.445);
        expect(usKindMinuteLabel('US', t)).toBe(hm(16, 0));
        for (const m of [1, 5, 60]) expect(candleBarTime('US', t, m)).toBe(hm(16, 0));
        expect(candleBarTime('US', hm(16, 0, 14.9), 1)).toBe(hm(16, 0));
    });
    it('uses close-label-right with precise seconds and puts the 09:30 open in 09:31', () => {
        expect(usKindMinuteLabel('US', hm(10, 18, 30))).toBe(hm(10, 19));
        expect(usKindMinuteLabel('US', hm(10, 19, 0))).toBe(hm(10, 19));
        expect(usKindMinuteLabel('US', hm(10, 19, 0.2))).toBe(hm(10, 20));
        expect(usKindMinuteLabel('US', hm(9, 30))).toBe(hm(9, 31));
    });
    it('matches aggregate() for the labels history uses', () => {
        const labels = [hm(9, 31), hm(9, 35), hm(9, 36), hm(10, 0), hm(10, 1), hm(16, 0)];
        for (const minutes of [1, 5, 60, 1440]) {
            const agg = aggregate(labels.map((time) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 })), minutes);
            const times = new Set(agg.map((b) => b.time));
            for (const l of labels) expect(times.has(barTimeOfLabel(l, minutes))).toBe(true);
        }
    });
});

describe('TW candle buckets stay as main', () => {
    it('[m, m+60) → m+60: an exact-minute trade goes to the next bar', () => {
        expect(candleMinuteLabel('STK', hm(10, 5, 0))).toBe(hm(10, 6));
        expect(candleBarTime('STK', hm(10, 5, 0), 1)).toBe(hm(10, 6));
        expect(candleBarTime('FUT', hm(9, 36, 0), 1)).toBe(hm(9, 37));
        expect(candleBarTime('STK', hm(10, 4, 59.9), 1)).toBe(hm(10, 5));
        expect(candleBarTime('STK', hm(10, 5, 0), 5)).toBe(hm(10, 10));
    });
    it('never clamps futures to 13:45 (long day products trade until 16:15)', () => {
        expect(candleMinuteLabel('FUT', hm(13, 46, 10))).toBe(hm(13, 47));
        expect(candleBarTime('FUT', hm(13, 46, 10), 1)).toBe(hm(13, 47));
        expect(candleBarTime('FUT', hm(13, 46, 10), 5)).toBe(hm(13, 50));
    });
    it('daily bars follow the trade time (main)', () => {
        expect(candleBarTime('FUT', hm(23, 59, 30), 1440)).toBe(D);
    });
});

describe('trade adapters', () => {
    it('TW keeps sub-second time', () => {
        expect(twChartTrade('2026-11-18', '10:19:00.500000', 100, 2)).toEqual({ time: hm(10, 19, 0.5), price: 100, volume: 2 });
    });
    it('TW: the same trade converted again (one per chart) gives the same time; a different one is converted anew', () => {
        const a = twChartTrade('2026-11-18', '10:19:00.500000', 100, 2);
        const b = twChartTrade('2026-11-18', '10:19:00.500000', 101, 3);
        expect(b).toEqual({ time: a!.time, price: 101, volume: 3 });
        expect(b).not.toBe(a); // 每張圖拿到自己的一份（呼叫端會改 volume）
        expect(twChartTrade('2026-11-18', '10:19:01', 100, 1)?.time).toBe(hm(10, 19, 1));
        expect(twChartTrade('2026-11-17', '10:19:01', 100, 1)?.time).toBe(hm(10, 19, 1) - 86_400);
    });
    it('US accepts regular and closing-cross trades only', () => {
        const ms = (h: number, m: number, s: number) => Date.UTC(2026, 10, 18, h + 5, m) + s * 1000; // 11/18 紐約 = UTC-5
        expect(usChartTrade({ ts: ms(16, 0, 1.445), session: 'AfterHours', price: '352.45', volume: 5_000_000 })?.time)
            .toBeCloseTo(hm(16, 0, 1.445), 3);
        expect(usChartTrade({ ts: ms(16, 5, 0), session: 'AfterHours', price: '352', volume: 1 })).toBeNull();
        expect(usChartTrade({ ts: ms(9, 0, 0), session: 'PreMarket', price: '352', volume: 1 })).toBeNull();
        expect(usChartTrade({ ts: ms(10, 0, 0), session: 'Regular', price: '352', volume: 0 })).toBeNull();
    });
    it('US: odd lots and special-condition trades only add volume (server kbars use TICL for OHLC)', () => {
        const ms = (h: number, m: number, s: number) => Date.UTC(2026, 10, 18, h + 5, m) + s * 1000;
        // 一般盤：updates_last 才算價格
        expect(usChartTrade({ ts: ms(10, 0, 0), session: 'Regular', price: '352', volume: 100, updatesLast: true, oddLot: false })?.volumeOnly).toBeUndefined();
        expect(usChartTrade({ ts: ms(10, 0, 0), session: 'Regular', price: '351.9', volume: 3, updatesLast: false, oddLot: true })).toMatchObject({ volume: 3, volumeOnly: true });
        expect(usChartTrade({ ts: ms(10, 0, 0), session: 'Regular', price: '349', volume: 9000, updatesLast: false, oddLot: false })?.volumeOnly).toBe(true);
        // 延長時段：整股算價格（updates_last 一律 false），零股只加量
        expect(usChartTrade({ ts: ms(4, 10, 0), session: 'PreMarket', price: '350', volume: 100, updatesLast: false, oddLot: false }, 'all')?.volumeOnly).toBeUndefined();
        expect(usChartTrade({ ts: ms(4, 10, 0), session: 'PreMarket', price: '350.1', volume: 5, updatesLast: false, oddLot: true }, 'all')?.volumeOnly).toBe(true);
        // 收盤競價（AfterHours 16:00:01，updates_last=false 的整股）照算價格
        expect(usChartTrade({ ts: ms(16, 0, 1), session: 'AfterHours', price: '354.07', volume: 5600, updatesLast: false, oddLot: false })?.volumeOnly).toBeUndefined();
        // 舊 sidecar 沒有這兩個欄位：全部算
        expect(usChartTrade({ ts: ms(10, 0, 0), session: 'Regular', price: '352', volume: 1 })?.volumeOnly).toBeUndefined();
    });
});

// #444：即時 K 棒的桶要和 aggregate 一致（自訂 N 也一樣）
describe('candleBarTime custom N (#444)', () => {
    it('matches aggregate for non-divisor N', () => {
        for (const n of [3, 7, 45, 90, 240]) {
            for (let s = hm(8, 44, 30); s < hm(13, 46); s += 37.5) {
                const label = candleMinuteLabel('FUT', s);
                if (label === null) continue;
                expect(candleBarTime('FUT', s, n)).toBe(barTimeOfLabel(label, n));
            }
        }
    });
    it('anchors at 00:00 of the trade day', () => {
        expect(candleBarTime('STK', hm(9, 0, 30), 7)).toBe(hm(9, 6)); // 標籤 09:01 = 541 分 → 546（09:06）
    });
});

// src/lib/chart-bucket-anchor.test.ts — N 分 K 從開盤起算（#421）：台指期日盤／夜盤（跨午夜）、
// 股票（含收盤定盤寬限）、美股各盤別、日盤較長的期貨退回整點，以及 aggregate／即時 K 棒／成交標記對得起來。

import { describe, expect, it } from 'vitest';
import { anchoredBarTime, bucketAnchorKind } from './chart-bucket-anchor';
import { candleBarTime } from './chart-trade';
import type { Candle } from './types/market';
import { aggregate, wallClockToUtc } from './utils/kbars';

const t = (s: string) => wallClockToUtc(s);
const hm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);
const ymdhm = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ');

// labels (from, to] 的 1 分 K
function minBars(from: string, to: string): Candle[] {
    const out: Candle[] = [];
    for (let m = t(from) + 60; m <= t(to); m += 60) out.push({ time: m, open: 1, high: 1, low: 1, close: 1, volume: 1 });
    return out;
}

const D = '2026-12-17'; // 週四
const D1 = '2026-12-18';

// 每根 K 棒的時間標籤（收盤時間）與它涵蓋的 1 分 K 根數
function layout(bars: Candle[], minutes: number, kind: Parameters<typeof anchoredBarTime>[0], fmt = hm) {
    const out = new Map<string, number>();
    for (const b of bars) {
        const k = fmt(anchoredBarTime(kind, b.time, minutes));
        out.set(k, (out.get(k) ?? 0) + 1);
    }
    return [...out];
}

describe('bucketAnchorKind', () => {
    const txf = { security_type: 'FUT' as const, category: 'TXF', root: 'TXF' };
    it('clock (default) → null for every market', () => {
        expect(bucketAnchorKind('clock', 'FUT', txf)).toBeNull();
        expect(bucketAnchorKind('clock', 'STK', { security_type: 'STK' })).toBeNull();
        expect(bucketAnchorKind('clock', 'US', { security_type: 'STK' })).toBeNull();
    });
    it('session → the kind for index futures, stocks and US', () => {
        expect(bucketAnchorKind('session', 'FUT', txf)).toBe('FUT');
        expect(bucketAnchorKind('session', 'OPT', { security_type: 'OPT', category: 'TXO' })).toBe('OPT');
        expect(bucketAnchorKind('session', 'STK', { security_type: 'STK' })).toBe('STK');
        expect(bucketAnchorKind('session', 'IND', { security_type: 'IND' })).toBe('IND');
        expect(bucketAnchorKind('session', 'US_ALL', { security_type: 'STK' })).toBe('US_ALL');
    });
    it('session → null (clock) for long-day futures/options (FX, gold, oil: 08:45–16:15)', () => {
        expect(bucketAnchorKind('session', 'FUT', { security_type: 'FUT', category: 'RHF', root: 'RHF' })).toBeNull();
        expect(bucketAnchorKind('session', 'FUT', { security_type: 'FUT', underlying_kind: 'C' })).toBeNull();
    });
});

describe('TW futures day session 08:45–13:45', () => {
    const day = minBars(`${D}T08:45:00`, `${D}T13:45:00`);
    it('clock (current): 60m first bar 08:45–09:00 (15 bars), last 13:00–13:45 labelled 14:00', () => {
        const l = layout(day, 60, null);
        expect(l[0]).toEqual(['09:00', 15]);
        expect(l[l.length - 1]).toEqual(['14:00', 45]);
    });
    it('session: 60m bars 08:45–09:45 … 12:45–13:45, every bar a full hour', () => {
        expect(layout(day, 60, 'FUT')).toEqual([['09:45', 60], ['10:45', 60], ['11:45', 60], ['12:45', 60], ['13:45', 60]]);
    });
    it('session: 30m bars are all 30 minutes, first 08:45–09:15', () => {
        const l = layout(day, 30, 'FUT');
        expect(l.length).toBe(10);
        expect(l[0]).toEqual(['09:15', 30]);
        expect(l.every(([, n]) => n === 30)).toBe(true);
    });
    it('session: 120m last bar is cut at the close and labelled 13:45', () => {
        expect(layout(day, 120, 'FUT')).toEqual([['10:45', 120], ['12:45', 120], ['13:45', 60]]);
    });
    it('session: 15m is the same as clock (525 is a multiple of 15)', () => {
        expect(layout(day, 15, 'FUT')).toEqual(layout(day, 15, null));
    });
    it('labels within the close grace join the last bar; labels outside every session fall back to clock', () => {
        expect(hm(anchoredBarTime('FUT', t(`${D}T13:47:00`), 60))).toBe('13:45');
        expect(hm(anchoredBarTime('FUT', t(`${D}T14:30:00`), 60))).toBe(hm(anchoredBarTime(null, t(`${D}T14:30:00`), 60)));
    });
});

describe('TW futures night session 15:00–05:00 (cross midnight)', () => {
    const night = minBars(`${D}T15:00:00`, `${D1}T05:00:00`);
    it('session: 60m continues across midnight from 15:00 (14 full bars)', () => {
        const l = layout(night, 60, 'FUT', ymdhm);
        expect(l.length).toBe(14);
        expect(l.every(([, n]) => n === 60)).toBe(true);
        expect(l[0]![0]).toBe(`${D} 16:00`);
        expect(l[l.length - 1]![0]).toBe(`${D1} 05:00`);
    });
    it('session: 240m is not cut at midnight (clock is)', () => {
        expect(layout(night, 240, 'FUT', ymdhm)).toEqual([
            [`${D} 19:00`, 240], [`${D} 23:00`, 240], [`${D1} 03:00`, 240], [`${D1} 05:00`, 120],
        ]);
        // 整點對齊（現行）：00:00 截斷 → 20:00–24:00 一根、00:00–04:00 一根
        expect(layout(night, 240, null, ymdhm)).toContainEqual([`${D1} 00:00`, 240]);
    });
    it('session: 47m (divides neither 1440 nor the 15:00 offset) runs on from 15:00 through midnight', () => {
        const l = layout(night, 47, 'FUT', ymdhm);
        expect(l.slice(0, -1).every(([, n]) => n === 47)).toBe(true);
        expect(l[0]![0]).toBe(`${D} 15:47`);
        expect(l[l.length - 1]).toEqual([`${D1} 05:00`, 840 % 47]);
        // 整點對齊（現行）在 00:00 截斷
        expect(layout(night, 47, null, ymdhm)).toContainEqual([`${D1} 00:00`, 1440 % 47]);
    });
});

describe('TW stocks 09:00–13:30', () => {
    const day = minBars(`${D}T09:00:00`, `${D}T13:30:00`);
    it('session: 30m and 60m cut the same bars as clock (09:00 is on the hour); the last 60m bar is labelled at the close', () => {
        expect(layout(day, 30, 'STK')).toEqual(layout(day, 30, null));
        const counts = (l: [string, number][]) => l.map(([, n]) => n);
        expect(counts(layout(day, 60, 'STK'))).toEqual(counts(layout(day, 60, null)));
        expect(layout(day, 60, 'STK').at(-1)).toEqual(['13:30', 30]);
        expect(layout(day, 60, null).at(-1)).toEqual(['14:00', 30]);
    });
    it('session: 120m starts at 09:00 (clock starts at 08:00 → first bar only 1 hour)', () => {
        expect(layout(day, 120, 'STK')).toEqual([['11:00', 120], ['13:00', 120], ['13:30', 30]]);
        expect(layout(day, 120, null)[0]).toEqual(['10:00', 60]);
    });
    it('index closing prints 13:31–13:33 join the 13:30 bar', () => {
        expect(hm(anchoredBarTime('IND', t(`${D}T13:33:00`), 30))).toBe('13:30');
    });
});

describe('US sessions (New York wall clock)', () => {
    it('regular 09:30–16:00: 60m first bar 09:30–10:30, last 15:30–16:00', () => {
        const day = minBars(`${D}T09:30:00`, `${D}T16:00:00`);
        expect(layout(day, 60, 'US')).toEqual([
            ['10:30', 60], ['11:30', 60], ['12:30', 60], ['13:30', 60], ['14:30', 60], ['15:30', 60], ['16:00', 30],
        ]);
        expect(layout(day, 60, null)[0]).toEqual(['10:00', 30]);
    });
    it('pre-market from 04:00, after-hours from 16:00 (cut at 20:00)', () => {
        expect(layout(minBars(`${D}T04:00:00`, `${D}T09:30:00`), 120, 'US_PRE')).toEqual([['06:00', 120], ['08:00', 120], ['09:30', 90]]);
        expect(layout(minBars(`${D}T16:00:00`, `${D}T20:00:00`), 90, 'US_AFTER')).toEqual([['17:30', 90], ['19:00', 90], ['20:00', 60]]);
    });
    it('after-hours closing grace joins the 20:00 bar; the 20:00–21:00 pause falls back to clock', () => {
        expect(hm(anchoredBarTime('US_ALL', t(`${D}T20:03:00`), 60))).toBe('20:00');
        expect(hm(anchoredBarTime('US_ALL', t(`${D}T20:30:00`), 60))).toBe('21:00');
        expect(anchoredBarTime('US_ALL', t(`${D}T20:30:00`), 60)).toBe(anchoredBarTime(null, t(`${D}T20:30:00`), 60));
        // 21:01 是夜盤第一根
        expect(hm(anchoredBarTime('US_ALL', t(`${D}T21:01:00`), 120))).toBe('23:00');
    });
    it('overnight 21:00–04:00 runs across midnight from 21:00', () => {
        const l = layout(minBars(`${D}T21:00:00`, `${D1}T04:00:00`), 120, 'US_NIGHT', ymdhm);
        expect(l).toEqual([[`${D} 23:00`, 120], [`${D1} 01:00`, 120], [`${D1} 03:00`, 120], [`${D1} 04:00`, 60]]);
    });
    it('all-hours chart: every session starts at its own open', () => {
        const all = minBars(`${D}T04:00:00`, `${D}T20:00:00`);
        const labels = layout(all, 60, 'US_ALL').map(([k]) => k);
        expect(labels).toContain('09:30'); // 盤前最後一根 09:00–09:30
        expect(labels).toContain('10:30'); // 一般盤第一根 09:30–10:30
        expect(labels).toContain('16:00'); // 一般盤最後一根
        expect(labels).toContain('17:00'); // 盤後第一根
    });
});

describe('history, live bars and 1D agree', () => {
    it('aggregate(barTime) matches candleBarTime for a TXF day-session print', () => {
        const raw = minBars(`${D}T08:45:00`, `${D}T10:00:00`);
        const bars = aggregate(raw, 60, 0, (label) => anchoredBarTime('FUT', label, 60));
        expect(bars.map((b) => hm(b.time))).toEqual(['09:45', '10:45']);
        // 09:44:59.5 的成交 → 1 分 K 09:45 → 09:45 那根；09:45:00 → 10:45 那根
        expect(hm(candleBarTime('FUT', t(`${D}T09:44:59`) + 0.5, 60, 'FUT'))).toBe('09:45');
        expect(hm(candleBarTime('FUT', t(`${D}T09:45:00`), 60, 'FUT'))).toBe('10:45');
        // 不給 anchorKind＝整點對齊（現行）
        expect(hm(candleBarTime('FUT', t(`${D}T09:45:00`), 60))).toBe('10:00');
    });
    it('1m and 1D are not affected', () => {
        const label = t(`${D}T09:46:00`);
        expect(anchoredBarTime('FUT', label, 1)).toBe(label);
        expect(anchoredBarTime('FUT', label, 1440)).toBe(anchoredBarTime(null, label, 1440));
    });
});

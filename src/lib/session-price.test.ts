// #674 開盤後不把上一個時段的價當成現價；沒有真的開盤（國定假日、沒有夜盤）照用最近的價
import { expect, it } from 'vitest';
import { sessionOpened, sessionPrices } from './session-price';
import type { Snapshot, SseTick } from './types/market';

const opened = Date.parse('2026-12-23T08:45:00+08:00');
const tick = (time: string, close: string, over = {}) => ({ date: '2026-12-23', time, close, ...over }) as SseTick;
const snap = (datetime: string, close: number) => ({ datetime, close }) as Snapshot;
const NIGHT = tick('04:59:00', '100');
const book = (time: string) => ({ date: '2026-12-23', time });
const both = (n: number | null) => ({ last: n, traded: n });

it('an old tick never hides a snapshot of this session', () => {
    expect(sessionPrices({ tick: NIGHT }, snap('2026-12-23 09:30:00', 120), opened)).toEqual(both(120));
});

it('a live tick of this session comes first', () => {
    expect(sessionPrices({ tick: tick('09:31:00', '121') }, snap('2026-12-23 09:30:00', 120), opened)).toEqual(both(121));
});

it.each(['08:30:01', '08:45:00', '10:00:00'])('opened (a frame at %s) and no trade yet: the old price is gone', time => {
    expect(sessionPrices({ tick: NIGHT, bidask: book(time) }, snap('2026-12-23 04:59:00', 100), opened)).toEqual(both(null));
});

it('the clock alone refuses nothing: a holiday or no night session keeps the latest price', () => {
    expect(sessionPrices({ tick: NIGHT, bidask: book('04:59:59') }, undefined, opened)).toEqual(both(100));
    expect(sessionPrices(undefined, snap('2026-12-22 13:44:00', 99), opened)).toEqual(both(99));
    expect(sessionPrices({ tick: NIGHT }, snap('2026-12-23 04:59:59', 101), opened)).toEqual(both(101)); // 較新的那個
    expect(sessionOpened({ tick: NIGHT }, undefined, opened)).toBe(false);
});

it('a trial price centres the ladder but is never a trade', () => {
    const trial = tick('08:45:00', '105', { simtrade: true });
    expect(sessionPrices({ tick: trial }, snap('2026-12-23 04:59:00', 100), opened)).toEqual({ last: 105, traded: null });
    expect(sessionPrices({ tick: { ...trial, time: '13:44:00' }, lastTrade: tick('13:39:00', '107') }, undefined, opened)).toEqual({ last: 105, traded: 107 });
});

it('nothing known', () => { expect(sessionPrices(undefined, undefined, opened)).toEqual(both(null)); });

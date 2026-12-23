import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dealDoneBy, noteExchangeTime, noteListedStockDeals, noteStockDeal, noteStockRead, resetStockHoldings, settleStockRows, sharesAsRead, stockDealsMissed } from './stock-holdings';

const A = { account_type: 'S', broker_id: 'b', account_id: 'a' };
const T = Date.parse('2026-12-23T09:30:00+08:00');
const row = (quantity: number, extra: object = {}) => ({ code: '2330', direction: 'Buy', quantity, cond: 'Cash', pnl: quantity, yd_quantity: quantity, ...extra });
/** `clock`: how far (ms) the computer's time is off. */
let mono = 0, clock = 0;
const to = (s: number) => { mono = 1e6 + s * 1000; vi.setSystemTime(T + s * 1000 + clock); };
/** The broker answers `quantity` at `s` seconds: what the row shows. */
const readRows = (s: number, rows: object[], asked = s) => {
    to(s);
    noteStockRead(A, rows, 1e6 + asked * 1000);
    return settleStockRows(A, rows);
};
const read = (s: number, quantity: number, extra: object = {}) => {
    const r = readRows(s, quantity ? [row(quantity, extra)] : []);
    const p = r.rows[0] as ReturnType<typeof row> & { doubtful?: number } | undefined;
    return { quantity: p?.quantity ?? 0, doubtful: p?.doubtful, again: r.again === null ? null : s + r.again / 1000 };
};
let n = 0;
const deal = (s: number, shares: number, extra: object = {}) => {
    to(s);
    noteStockDeal(A, { key: `d${++n}`, code: '2330', cond: 'Cash', shares, ts: T + s * 1000, ...extra });
};
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(performance, 'now').mockImplementation(() => mono); clock = 0; to(0); resetStockHoldings(); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
/** Reads again whenever asked to: [when, shares shown, in doubt]. */
const follow = (s: number, quantity: number, extra: object = {}) => {
    const seen: [number, number, number][] = [];
    for (let next: number | null = s; next !== null && seen.length < 50;) {
        const r = read(next, quantity, extra);
        seen.push([next, r.quantity, r.doubtful ?? 0]);
        next = r.again;
    }
    return seen;
};

it('a time outside the day session never stays as the latest of the exchange', () => {
    noteExchangeTime(Date.parse('2026-12-23T23:59:00+08:00'));
    expect(dealDoneBy(T)).toBe(Infinity);
    noteExchangeTime(T);
    expect(dealDoneBy(T)).toBe(mono);
    noteExchangeTime(Date.parse('2026-12-24T05:00:00+08:00'));
    expect(dealDoneBy(T)).toBe(mono);
});

describe('deals found in the order list only', () => {
    /** the list asked for at `s`, stating a deal of `at` */
    const listed = (s: number, at: number, shares: number, extra: object = {}, complete = true) => {
        to(s);
        return noteListedStockDeals(A, [{ key: `l${at}`, seq: `x${at}`, code: '2330', cond: 'Cash', shares, ts: T + at * 1000, ...extra }], mono, complete);
    };

    it('a sell no report came for: the list explains the quantity, no waiting', () => {
        read(0, 5000);
        deal(10, -1000);
        read(11, 4000);
        stockDealsMissed();
        expect(read(20, 4000)).toMatchObject({ quantity: 4000 });
        deal(30, -1000);
        expect(read(31, 3500)).toMatchObject({ quantity: 3500, doubtful: 500 });
        expect(listed(40, 15, -500)).toBe(true);
        expect(read(41, 3500)).toMatchObject({ quantity: 2500, doubtful: undefined });
        expect(read(45, 2500)).toEqual({ quantity: 2500, doubtful: undefined, again: null });
    });

    it('a break with nothing missed: the list ends the doubt', () => {
        read(0, 5000);
        deal(10, -2000);
        to(12);
        stockDealsMissed();
        expect(read(13, 5000).doubtful).toBe(2000);
        listed(14, 10, -2000, { seq: undefined, key: `d${n}` });
        expect(read(15, 5000).doubtful).toBe(2000); // too soon after the break
        listed(18, 10, -2000, { key: `d${n}` }, false);
        expect(read(18, 5000).doubtful).toBe(2000); // does not state every deal
        listed(19, 10, -2000, { key: `d${n}` });
        expect(read(20, 5000)).toMatchObject({ quantity: 3000, doubtful: undefined });
    });

    it('the same deal from both sides counts once, in either order', () => {
        read(0, 5000);
        deal(10, -2000, { seq: 'x10' });
        expect(listed(11, 10, -2000)).toBe(false);
        expect(read(12, 5000).quantity).toBe(3000);
        expect(listed(20, 19, -1000)).toBe(true);
        expect(listed(21, 19, -1000)).toBe(false);
        deal(22, -1000, { seq: 'x19', ts: T + 19_000 });
        expect(read(23, 5000).quantity).toBe(2000);
        // another order with the same number
        expect(listed(30, 25, -1000, { key: 'other', seq: 'x19' })).toBe(true);
        expect(read(31, 5000).quantity).toBe(1000);
    });

    it('opened again: a deal of the last 5 minutes marks the row for 5 minutes, an older one does not', () => {
        read(0, 5000);
        listed(1, -400, -1000);
        expect(read(2, 5000)).toEqual({ quantity: 5000, doubtful: undefined, again: null });
        listed(3, -60, -2000);
        const seen = follow(4, 5000);
        expect(seen[0]).toEqual([4, 5000, 2000]);
        expect(seen.filter(([s]) => s < 300).every(([, , doubt]) => doubt === 2000)).toBe(true);
        expect(seen.at(-1)![2]).toBe(0);
    });

    it('sent elsewhere, perhaps a 當沖先賣: explains a read, takes nothing off', () => {
        read(0, 5000);
        listed(10, 5, -1000, { maybeShort: true });
        expect(read(11, 5000)).toMatchObject({ quantity: 5000, doubtful: 1000 });
        expect(read(12, 4000)).toEqual({ quantity: 4000, doubtful: undefined, again: null });
    });
});

it('an order whose result is unknown: no time ends the doubt', () => {
    let unknown = true;
    const at = (s: number) => {
        to(s);
        noteStockRead(A, [row(5000)], mono);
        return settleStockRows(A, [row(5000)], () => unknown).rows[0]!.doubtful;
    };
    at(0);
    deal(10, -2000);
    at(80); // counted: the read may just be late
    expect([90, 400, 410, 900, 910].map(at)).toEqual([2000, 2000, 2000, 2000, 2000]);
    unknown = false;
    expect(at(920)).toBeUndefined();
});

describe('stock rows and the deals a position read does not have yet', () => {
    it('a full sell does not come back with a late answer', () => {
        read(0, 5000);
        deal(10, -5000);
        expect(read(15, 5000)).toEqual({ quantity: 0, doubtful: undefined, again: 20 });
        expect(read(20, 0)).toEqual({ quantity: 0, doubtful: undefined, again: null });
    });

    it('a part sold: the rest, with its share of the cost figures', () => {
        read(0, 5000);
        deal(10, -2000);
        readRows(11, [row(5000)]);
        expect(settleStockRows(A, [row(5000)]).rows).toEqual([row(3000)]);
    });

    it('one starting point: held 5, sold 2, still read as 5, sold 1: 2 are left', () => {
        read(0, 5000);
        deal(10, -2000);
        expect(read(11, 5000).quantity).toBe(3000);
        deal(12, -1000);
        expect(read(13, 5000).quantity).toBe(2000);
        expect(read(14, 3000).quantity).toBe(2000); // has the first only
        expect(read(15, 2000)).toMatchObject({ quantity: 2000, again: null });
    });

    it('an old answer up to a minute after a new one is the same sell missing again', () => {
        read(0, 10_000);
        deal(10, -3000);
        expect(read(12, 7000)).toMatchObject({ quantity: 7000, again: null });
        expect(read(70, 10_000)).toMatchObject({ quantity: 7000, doubtful: undefined });
        expect(read(71, 7000)).toEqual({ quantity: 7000, doubtful: undefined, again: null });
    });

    it('later it is in doubt: as read and marked, the smaller number is certain', () => {
        read(0, 10_000);
        deal(10, -3000);
        read(12, 7000);
        expect(read(80, 10_000)).toMatchObject({ quantity: 10_000, doubtful: 3000 });
        // no new starting point meanwhile: a sell now is counted from the 7
        deal(82, -1000);
        expect(read(83, 10_000)).toMatchObject({ quantity: 10_000, doubtful: 4000 });
        expect(read(84, 6000)).toEqual({ quantity: 6000, doubtful: undefined, again: null });
    });

    it('stays behind: counted for a minute, then as read and marked; the broker is right 5 minutes after the quantity last changed', () => {
        read(0, 5000);
        deal(10, -2000);
        expect(follow(11, 5000)).toEqual([[11, 3000, 0], [20, 3000, 0], [40, 3000, 0], [71, 3000, 0], [77, 5000, 2000], [312, 5000, 2000], [318, 5000, 0]]);
    });

    it('all sold here and bought back elsewhere, not reported: the row comes back, marked', () => {
        read(0, 5000);
        deal(10, -5000);
        const seen = follow(11, 5000);
        expect(seen[0]).toEqual([11, 0, 0]);
        expect(seen).toContainEqual([77, 5000, 5000]);
        expect(seen.at(-1)).toEqual([318, 5000, 0]);
    });

    it('a change, a deal or an interruption starts the 5 minutes again', () => {
        const start = () => { resetStockHoldings(); read(0, 5000); deal(10, -2000); read(300, 4500); };
        const over = (s: number) => { read(s, 4500); return read(s + 6, 4500).doubtful; };
        start();
        expect(over(590)).toBe(1500); // 4500 was first seen at 300
        expect(over(601)).toBeUndefined();
        start();
        to(400);
        stockDealsMissed();
        expect(over(690)).toBeDefined();
        expect(over(701)).toBeUndefined();
        start();
        deal(400, -100);
        expect(over(690)).toBeDefined();
    });

    it('a quantity that keeps changing is not read again for ever', () => {
        read(0, 50_000);
        deal(10, -1000);
        let next: number | null = 80, reads = 0;
        for (; next !== null && reads < 100; reads++) next = read(next, 40_000 - reads).again;
        expect(reads).toBeLessThan(10);
    });

    it.each([120_000, -120_000])('the computer is %s ms off: no sooner', off => {
        clock = off;
        deal(10, -5000);
        expect(read(11, 5000)).toMatchObject({ quantity: 5000, doubtful: 5000 });
        expect(read(40, 5000).doubtful).toBe(5000);
        expect(read(50, 5000).doubtful).toBe(5000);
    });

    it.each([600_000, -600_000])('the time is set by %s ms meanwhile: no sooner, and nothing is lost', by => {
        read(0, 5000);
        deal(10, -2000);
        clock = by;
        expect(read(20, 5000)).toMatchObject({ quantity: 3000, doubtful: undefined });
        expect(read(27, 5000)).toMatchObject({ quantity: 3000, doubtful: undefined });
    });

    it('a read asked for before the wait was over does not count, however late its answer', () => {
        deal(10, -2000);
        readRows(80, [row(5000)], 60);
        expect(read(86, 5000).doubtful).toBe(2000);
        expect(read(92, 5000).doubtful).toBeUndefined();
    });

    it('a buy not shown yet: as read, and read again', () => {
        read(0, 5000);
        deal(10, 3000);
        expect(read(11, 5000)).toEqual({ quantity: 5000, doubtful: undefined, again: 20 });
        expect(read(20, 8000)).toEqual({ quantity: 8000, doubtful: undefined, again: null });
    });

    it('bought and sold: neither is taken off twice', () => {
        read(0, 5000);
        deal(10, 3000);
        deal(11, -3000);
        expect(read(12, 5000)).toMatchObject({ quantity: 5000, again: null });
        expect(read(13, 8000).quantity).toBe(5000);
    });

    it('odd lots count as shares; margin and other products stay as read', () => {
        const rows = [row(1500), row(2000, { cond: 'MarginTrading' }), row(4000, { code: '2317' })];
        readRows(0, rows);
        deal(10, -300);
        expect(readRows(11, rows).rows.map(r => (r as { quantity: number }).quantity)).toEqual([1200, 2000, 4000]);
        deal(12, -2000, { cond: 'MarginTrading' });
        expect(readRows(13, rows).rows.map(r => (r as { quantity: number }).quantity)).toEqual([1200, 4000]);
    });

    it('a short sale bought back', () => {
        const short = { cond: 'ShortSelling', direction: 'Sell' };
        read(0, 5000, short);
        deal(10, 2000, { cond: 'ShortSelling' });
        expect(read(11, 5000, short).quantity).toBe(3000);
    });

    it('a 當沖先賣 is no sell of the shares held: as read', () => {
        read(0, 5000);
        deal(10, -2000, { opensShort: () => true });
        expect(read(11, 5000)).toEqual({ quantity: 5000, doubtful: undefined, again: null });
    });

    it('no read from before the deal: as read, and how many may be gone, until two equal reads a minute after it', () => {
        deal(10, -2000);
        expect(read(11, 5000)).toEqual({ quantity: 5000, doubtful: 2000, again: 20 });
        expect(read(69, 5000).doubtful).toBe(2000); // too early to be the first of the two
        expect(read(75, 5000).doubtful).toBe(2000);
        expect(read(79, 5000).doubtful).toBe(2000); // too close
        expect(read(81, 5000)).toEqual({ quantity: 5000, doubtful: undefined, again: null });
        // from here on it is counted again
        deal(100, -1000);
        expect(read(101, 5000)).toMatchObject({ quantity: 4000, doubtful: undefined });
    });

    it('no read from before the deal: each read stands for itself', () => {
        deal(10, -3000);
        expect(read(11, 5000).doubtful).toBe(3000);
        expect(read(12, 2000)).toMatchObject({ quantity: 2000, doubtful: 2000 });
    });

    it('the shares as read: only by a read asked for after the last deal', () => {
        read(0, 5000);
        expect(sharesAsRead(A, '2330')).toBe(5000);
        deal(10, -5000);
        expect(sharesAsRead(A, '2330')).toBe(0);
        expect(read(11, 5000).quantity).toBe(0);
        expect(sharesAsRead(A, '2330')).toBe(5000);
        expect(sharesAsRead(A, '2317')).toBe(0);
    });

    it('many different odd lots: the time to explain a read is limited', () => {
        read(0, 500_000);
        for (let i = 0; i < 400; i++) deal(10, -(i * 7 % 997 + 1));
        const cpu = process.cpuUsage();
        for (let s = 11; s < 41; s++) read(s, 499_000 - s);
        const { user, system } = process.cpuUsage(cpu);
        expect((user + system) / 1000 / 30).toBeLessThan(40);
    });

    it('a cash short: bought back too much would go through, so no time ever settles it', () => {
        const short = { direction: 'Sell' };
        deal(10, 2000);
        for (const s of [80, 90, 400, 410, 800]) expect(read(s, 5000, short)).toEqual({ quantity: 5000, doubtful: 2000, again: s === 80 ? 86 : null });
    });

    it('a deal right around a read: the numbers tell whether that read had it', () => {
        read(0, 5000);
        read(9, 5000);
        read(20, 3000);
        deal(21, -2000);
        expect(read(22, 3000)).toMatchObject({ quantity: 3000, doubtful: undefined, again: null });
    });

    it('split deals, some shown: only what is left', () => {
        read(0, 9000);
        for (const s of [10, 11, 12]) deal(s, -1000);
        expect(read(13, 7000).quantity).toBe(6000);
    });

    it('deals may have been missed: no read from before that is used, but one that agrees is no doubt', () => {
        read(0, 5000);
        deal(10, -2000);
        stockDealsMissed();
        expect(read(11, 5000)).toMatchObject({ quantity: 5000, doubtful: 2000 });
        expect(read(20, 3000)).toMatchObject({ quantity: 3000, doubtful: undefined, again: null });
    });

    it('more than the deals explain (bought elsewhere): as read, in doubt above the count', () => {
        read(0, 5000);
        deal(10, -2000);
        expect(read(11, 3500)).toMatchObject({ quantity: 3500, doubtful: 500, again: 20 });
    });

    it('less than the deals explain (sold elsewhere too): as read, never more', () => {
        read(0, 5000);
        deal(10, -2000);
        expect(read(11, 1000)).toMatchObject({ quantity: 1000, doubtful: undefined });
        expect(read(11, 1000).again).not.toBeNull();
    });
});

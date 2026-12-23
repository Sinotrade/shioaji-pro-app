import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteStockDeal, noteStockRead, resetStockHoldings, settleStockRows, stockDealsMissed } from './stock-holdings';

const A = { account_type: 'S', broker_id: 'b', account_id: 'a' };
const T = Date.parse('2026-12-23T09:30:00+08:00');
const row = (quantity: number, extra: object = {}) => ({ code: '2330', direction: 'Buy', quantity, cond: 'Cash', pnl: quantity, yd_quantity: quantity, ...extra });
/** The broker answers `quantity` at `s` seconds: what the row shows. */
const readRows = (s: number, rows: object[]) => {
    vi.setSystemTime(T + s * 1000);
    noteStockRead(A, rows, Date.now());
    return settleStockRows(A, rows);
};
const read = (s: number, quantity: number, extra: object = {}) => {
    const r = readRows(s, quantity ? [row(quantity, extra)] : []);
    const p = r.rows[0] as ReturnType<typeof row> & { doubtful?: number } | undefined;
    return { quantity: p?.quantity ?? 0, doubtful: p?.doubtful, again: r.again === null ? null : (r.again - T) / 1000 };
};
let n = 0;
const deal = (s: number, shares: number, extra: object = {}) => {
    vi.setSystemTime(T + s * 1000);
    noteStockDeal(A, { key: `d${++n}`, code: '2330', cond: 'Cash', shares, ts: Date.now(), ...extra });
};
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T); resetStockHoldings(); });
afterEach(() => { vi.useRealTimers(); });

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

    it('later it is in doubt (bought elsewhere?), until a second read says the same', () => {
        read(0, 10_000);
        deal(10, -3000);
        read(12, 7000);
        expect(read(80, 10_000)).toEqual({ quantity: 10_000, doubtful: 3000, again: 86 });
        // no new starting point meanwhile: a sell now is counted from the 7
        deal(82, -1000);
        expect(read(83, 10_000)).toMatchObject({ quantity: 10_000, doubtful: 4000 });
        expect(read(84, 6000)).toMatchObject({ quantity: 6000, doubtful: undefined, again: null });
        expect(read(200, 9000).doubtful).toBe(3000);
        expect(read(206, 9000)).toEqual({ quantity: 9000, doubtful: undefined, again: null });
    });

    it('however long it stays behind the count holds, and it is read again a few times only', () => {
        read(0, 5000);
        deal(10, -2000);
        let next: number | null = 11;
        const at: number[] = [];
        for (let i = 0; i < 50 && next !== null; i++) {
            const r = read(next, 5000);
            expect(r.quantity).toBe(3000);
            next = r.again;
            if (next !== null) at.push(next);
        }
        expect(at).toEqual([20, 40, 72, 78]);
        expect(read(3600, 5000).quantity).toBe(3000);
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

    it('no read from before the deal, but one had it and one had not: the rest is certain', () => {
        deal(10, -3000);
        expect(read(11, 5000).doubtful).toBe(3000);
        expect(read(12, 2000)).toMatchObject({ quantity: 2000, doubtful: undefined });
        deal(13, -1000);
        expect(read(14, 2000)).toMatchObject({ quantity: 2000, doubtful: 1000 });
    });

    it('what an earlier read left for certain no longer counts once deals may have been missed', () => {
        deal(10, -3000);
        read(11, 5000);
        vi.setSystemTime(T + 12_000);
        stockDealsMissed();
        expect(read(13, 2000)).toMatchObject({ quantity: 2000, doubtful: 2000 });
    });

    it('a cash short: bought back too much would go through, so no time ever settles it', () => {
        const short = { direction: 'Sell' };
        deal(10, 2000);
        for (const s of [80, 90, 100]) expect(read(s, 5000, short)).toMatchObject({ quantity: 5000, doubtful: 2000 });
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

    it('more than the deals explain (bought elsewhere): as read, in doubt above the count until it is certain', () => {
        read(0, 5000);
        deal(10, -2000);
        expect(read(11, 3500)).toMatchObject({ quantity: 3500, doubtful: 2000, again: 20 });
        expect(read(72, 3500).doubtful).toBe(2000);
        expect(read(78, 3500)).toEqual({ quantity: 3500, doubtful: undefined, again: null });
    });

    it('less than the deals explain (sold elsewhere too): as read, never more', () => {
        read(0, 5000);
        deal(10, -2000);
        expect(read(11, 1000)).toMatchObject({ quantity: 1000, doubtful: 1000 });
    });
});

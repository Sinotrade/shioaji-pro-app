// Stocks without daily limits (foreign ETFs): the one price every
// market-style order goes at. No order is sent here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractBase } from './types/contract';

const m = vi.hoisted(() => ({ snapshots: vi.fn(), quote: undefined as unknown }));
vi.mock('./shioaji', () => ({ fetchSnapshots: m.snapshots }));
vi.mock('./stream', () => ({ getQuote: () => m.quote }));

import { hasNoDailyLimits, marketStyleText, matchIntervalMin, noLimitOrderProblem, refusesMarket } from './no-limit';
import { marketableTick, noLimitOrderType, noLimitPrice, noQuoteText, readNoLimitPrice, SNAPSHOT_WAIT_MS } from './no-limit-price';

const ETF = { code: '00646', security_type: 'STK', exchange: 'TSE', limit_up: 99999.95, limit_down: 0.01, reference: 60 } as unknown as ContractBase & { reference: number };
const at = (hms: string) => vi.setSystemTime(new Date(`2026-10-08T${hms}+08:00`));
const snap = (over: Record<string, unknown> = {}) => [{ code: '00646', datetime: '2026-10-08 10:00:00', buy_price: 60.1, sell_price: 60.2, close: 60.15, ...over }];

beforeEach(() => { vi.useFakeTimers(); at('10:00:05'); m.quote = undefined; m.snapshots.mockReset().mockResolvedValue(snap()); });
afterEach(() => { vi.useRealTimers(); });

describe('which stocks', () => {
    it('placeholder limits of a stock; never a warrant, a future or a stock with limits', () => {
        expect(hasNoDailyLimits(ETF)).toBe(true);
        expect(hasNoDailyLimits({ ...ETF, limit_up: 99995 })).toBe(true);
        expect(hasNoDailyLimits({ ...ETF, code: '6999' })).toBe(true); // a stock in its first days of listing
        expect(hasNoDailyLimits({ ...ETF, limit_up: 66, limit_down: 54 })).toBe(false);
        expect(hasNoDailyLimits({ ...ETF, limit_up: 0, limit_down: 0 })).toBe(false);
        expect(hasNoDailyLimits({ ...ETF, code: '030001', security_type: 'WRT' })).toBe(false);
        expect(hasNoDailyLimits({ ...ETF, security_type: 'FUT' })).toBe(false);
        expect(hasNoDailyLimits(undefined)).toBe(false);
    });
    it('neither a market order nor a placeholder price goes out', () => {
        expect(noLimitOrderProblem(ETF, { price_type: 'MKT', price: 0 })).toContain('不收市價單');
        expect(noLimitOrderProblem(ETF, { price_type: 'LMT', price: 99999.95 })).toContain('不是漲跌停價');
        expect(noLimitOrderProblem(ETF, { price_type: 'LMT', price: 0.01 })).toContain('不是漲跌停價');
        expect(noLimitOrderProblem(ETF, { price_type: 'LMT', price: 60 })).toBeNull();
        expect(noLimitOrderProblem({ ...ETF, limit_up: 66, limit_down: 54 }, { price_type: 'MKT' })).toBeNull();
    });
});

describe('the price', () => {
    it('rounds the way that fills: a buy up, a sell down', () => {
        expect(marketableTick(ETF, 33.33 * 1.1, 'Buy')).toBe(36.67);
        expect(marketableTick(ETF, 33.33 * 0.9, 'Sell')).toBe(29.99);
        expect(marketableTick(ETF, 61.91, 'Buy')).toBe(61.95);
        expect(marketableTick(ETF, 61.94, 'Sell')).toBe(61.9);
        expect(marketableTick(ETF, 33.3, 'Buy')).toBe(33.3); // on the grid: unchanged
    });
    it('best opposite ±3%, then the last ±10%, then the reference ±10%, else none', () => {
        const q = { bid: 60, ask: 61, last: 60.5, reference: 59 };
        expect(noLimitPrice(ETF, 'Sell', q)).toEqual({ price: 58.2, from: 'opposite' });
        expect(noLimitPrice(ETF, 'Buy', q)).toEqual({ price: 62.85, from: 'opposite' });
        expect(noLimitPrice(ETF, 'Sell', { ...q, bid: 0 })).toEqual({ price: 54.45, from: 'last' });
        expect(noLimitPrice(ETF, 'Buy', { ...q, ask: 99999.95, last: 0 })).toEqual({ price: 64.9, from: 'reference' });
        expect(noLimitPrice(ETF, 'Sell', { bid: 0.01, last: null, reference: 0 })).toBeNull();
    });
});

describe('reading it', () => {
    it('uses a snapshot read for this order', async () => {
        expect(await readNoLimitPrice(ETF, 'Sell', 55)).toEqual({ price: 58.25, from: 'opposite' });
        expect(m.snapshots).toHaveBeenCalledOnce();
    });
    // `datetime` is the last trade; the best bid and ask are current. Thin ETFs trade once in days.
    it.each([
        ['from another day', '2026-09-27T13:01:23.936847'],
        ['minutes old', '2026-10-08T09:10:00'],
        ['without a time', undefined],
    ])('the current best bid counts when the last trade is %s', async (_n, datetime) => {
        m.snapshots.mockResolvedValue(snap({ datetime, close: 50 }));
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 58.25, from: 'opposite' });
    });
    it('nobody bids: today\'s trade, else the reference; never a trade of another day before them', async () => {
        m.snapshots.mockResolvedValue(snap({ buy_price: 0, close: 50 }));
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 45, from: 'last' });
        m.snapshots.mockResolvedValue(snap({ buy_price: 0, close: 50, datetime: '2026-10-07 13:30:00' }));
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 54, from: 'reference' });
        expect(await readNoLimitPrice({ ...ETF, reference: 0 }, 'Sell')).toEqual({ price: 45, from: 'reference' });
    });
    it('quotes of trial matching are not used', async () => {
        m.quote = { bidask: { simtrade: true } };
        expect((await readNoLimitPrice(ETF, 'Sell')).from).toBe('last');
        m.quote = undefined;
        at('13:26:00');
        m.snapshots.mockResolvedValue(snap({ datetime: '2026-10-08 13:25:59' }));
        expect((await readNoLimitPrice(ETF, 'Sell')).from).toBe('last');
    });
    it('a snapshot that does not answer holds nothing up', async () => {
        m.snapshots.mockReturnValue(new Promise(() => undefined));
        const read = readNoLimitPrice(ETF, 'Sell', 60);
        await vi.advanceTimersByTimeAsync(SNAPSHOT_WAIT_MS);
        expect(await read).toEqual({ price: 54, from: 'last' });
        expect(SNAPSHOT_WAIT_MS).toBeLessThanOrEqual(1000);
    });
    it('no price at all: nothing was sent', async () => {
        m.snapshots.mockRejectedValue(new Error('offline'));
        await expect(readNoLimitPrice({ ...ETF, reference: 0 }, 'Sell')).rejects.toMatchObject({ mutationNotStarted: true });
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 54, from: 'reference' });
    });
    it('every call auction takes a limit ROD only: before the opening and in a halt too', () => {
        at('08:45:00');
        expect(noLimitOrderType(ETF)).toBe('ROD');
        at('09:00:00');
        expect(noLimitOrderType(ETF)).toBe('IOC');
        m.quote = { tick: { simtrade: true } };
        expect(noLimitOrderType(ETF)).toBe('ROD');
    });
    it('IOC in continuous trading, ROD into the closing auction; asks when nobody quoted', () => {
        expect(noLimitOrderType(ETF)).toBe('IOC');
        at('13:24:55');
        expect(noLimitOrderType(ETF)).toBe('ROD');
        expect(noQuoteText({ price: 1, from: 'opposite' })).toBeUndefined();
        expect(noQuoteText({ price: 1, from: 'last' })).toContain('沒有買賣報價');
    });
});

describe('periodic call auction (disposition_match_interval_min)', () => {
    const P = { code: '3593', security_type: 'STK', exchange: 'TSE', limit_up: 22, limit_down: 18, reference: 20, disposition_match_interval_min: 30 } as unknown as ContractBase & { reference: number };
    it('only with an interval, only stocks', () => {
        expect(matchIntervalMin(P)).toBe(30);
        for (const min of [0, null, undefined]) expect(refusesMarket({ ...P, disposition_match_interval_min: min } as never)).toBe(false);
        expect(matchIntervalMin({ ...P, security_type: 'FUT' } as never)).toBeNull();
        expect(marketStyleText(P)).toContain('約每 30 分鐘');
        expect(marketStyleText({ ...P, disposition_match_interval_min: 0 } as never)).toBeNull();
    });
    it('takes a limit good for the day only; 零股 keeps its own rules', () => {
        expect(noLimitOrderProblem(P, { price_type: 'MKT', order_type: 'IOC' })).toContain('分盤集合競價');
        for (const order_type of ['IOC', 'FOK']) expect(noLimitOrderProblem(P, { price_type: 'LMT', price: 20, order_type })).toContain('ROD');
        expect(noLimitOrderProblem(P, { price_type: 'LMT', price: 20, order_type: 'ROD' })).toBeNull();
        expect(noLimitOrderProblem(P, { price_type: 'LMT', price: 20, order_type: 'ROD', order_lot: 'IntradayOdd' })).toBeNull();
    });
    it('goes at the daily limit that fills, without reading a quote, and rests', async () => {
        expect(await readNoLimitPrice(P, 'Sell')).toEqual({ price: 18, from: 'limit' });
        expect(await readNoLimitPrice(P, 'Buy')).toEqual({ price: 22, from: 'limit' });
        expect(m.snapshots).not.toHaveBeenCalled();
        expect(noLimitOrderType(P)).toBe('ROD');
        expect(noQuoteText({ price: 18, from: 'limit' })).toBeUndefined();
        await expect(readNoLimitPrice({ ...P, limit_down: 0 } as never, 'Sell')).rejects.toMatchObject({ mutationNotStarted: true });
    });
    it('without daily limits as well: the shared price, still ROD', async () => {
        const both = { ...ETF, disposition_match_interval_min: 5 };
        expect(await readNoLimitPrice(both, 'Sell')).toEqual({ price: 58.25, from: 'opposite' });
        expect(noLimitOrderType(both)).toBe('ROD');
    });
});

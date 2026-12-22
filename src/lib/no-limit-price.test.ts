// Stocks without daily limits (foreign ETFs): the one price every
// market-style order goes at. No order is sent here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractBase } from './types/contract';

const m = vi.hoisted(() => ({ snapshots: vi.fn(), quote: undefined as unknown }));
vi.mock('./shioaji', () => ({ fetchSnapshots: m.snapshots }));
vi.mock('./stream', () => ({ getLiveQuote: () => m.quote ?? {} }));

import { hasNoDailyLimits, marketStyleText, matchIntervalMin, noLimitOrderProblem, refusesMarket } from './no-limit';
import { marketableTick, noLimitOrderType, noLimitPrice, noQuoteText, readNoLimitPrice, SNAPSHOT_WAIT_MS } from './no-limit-price';

const ETF = { code: '00646', security_type: 'STK', exchange: 'TSE', limit_up: 99999.95, limit_down: 0.01, reference: 60 } as unknown as ContractBase & { reference: number };
const at = (hms: string) => vi.setSystemTime(new Date(`2026-10-08T${hms}+08:00`));
const live = (time: string, over: Record<string, unknown> = {}) => ({ date: '2026/10/08', time, simtrade: false, ...over });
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
    // `datetime` is the last trade; the best bid and ask have no time, are kept
    // overnight and in a halt, and are trial quotes from 08:30.
    it('its best bid counts only with a trade of today', async () => {
        m.snapshots.mockResolvedValue(snap({ datetime: '2026-10-08T09:10:00', close: 50 }));
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 58.25, from: 'opposite' });
        for (const datetime of ['2026-09-27T13:01:23.936847', undefined]) {
            m.snapshots.mockResolvedValue(snap({ datetime, close: 50 }));
            expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 54, from: 'reference' });
        }
        m.snapshots.mockResolvedValue(snap({ close: 50 }));
        at('13:24:52'); // the closing auction is about to begin
        expect((await readNoLimitPrice(ETF, 'Sell')).from).toBe('last');
    });
    it('the live best bid comes first, with a trade today or not', async () => {
        m.quote = { bidask: live('09:59:59', { bid_price: ['62'], ask_price: ['62.1'] }) };
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 60.1, from: 'opposite' });
        expect(await readNoLimitPrice(ETF, 'Buy')).toEqual({ price: 64, from: 'opposite' });
        m.snapshots.mockRejectedValue(new Error('offline'));
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 60.1, from: 'opposite' });
        for (const bidask of [live('08:59:50', { bid_price: ['62'] }), { ...live('10:00:00', { bid_price: ['62'] }), date: '2026/10/07' }]) {
            m.quote = { bidask }; // before the opening, another day
            expect((await readNoLimitPrice(ETF, 'Sell')).from).toBe('reference');
        }
    });
    it('a stop: its trigger price without a quote, and never above what that price gives', async () => {
        m.quote = { bidask: live('09:30:00', { bid_price: ['60'], ask_price: ['60.1'] }) };
        expect(await readNoLimitPrice(ETF, 'Sell', null, 55)).toEqual({ price: 53.35, from: 'opposite' });
        expect(await readNoLimitPrice(ETF, 'Buy', null, 65)).toEqual({ price: 66.95, from: 'opposite' });
        expect(await readNoLimitPrice(ETF, 'Sell', null, 62)).toEqual({ price: 58.2, from: 'opposite' });
        m.quote = undefined;
        m.snapshots.mockResolvedValue(snap({ buy_price: 0, close: 58 }));
        expect(await readNoLimitPrice(ETF, 'Sell', 57, 55)).toEqual({ price: 49.5, from: 'trigger' });
    });
    it('nobody bids: today\'s trade, else the reference; never a trade of another day before them', async () => {
        m.snapshots.mockResolvedValue(snap({ buy_price: 0, close: 50 }));
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 45, from: 'last' });
        m.snapshots.mockResolvedValue(snap({ buy_price: 0, close: 50, datetime: '2026-10-07 13:30:00' }));
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 54, from: 'reference' });
        expect(await readNoLimitPrice({ ...ETF, reference: 0 }, 'Sell')).toEqual({ price: 45, from: 'reference' });
    });
    it('quotes of trial matching are not used', async () => {
        m.quote = { bidask: live('10:00:01', { simtrade: true, bid_price: ['60'] }) };
        expect((await readNoLimitPrice(ETF, 'Sell')).from).toBe('last');
        m.quote = undefined;
        at('13:26:00');
        m.snapshots.mockResolvedValue(snap({ datetime: '2026-10-08 13:25:59' }));
        expect((await readNoLimitPrice(ETF, 'Sell')).from).toBe('last');
    });
    it('a live price of the side it trades with: no snapshot is waited for', async () => {
        m.quote = { bidask: live('09:59:59', { bid_price: ['62'], ask_price: ['0'] }) };
        m.snapshots.mockReturnValue(new Promise(() => undefined));
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 60.1, from: 'opposite' });
        expect(m.snapshots).not.toHaveBeenCalled();
        void readNoLimitPrice(ETF, 'Buy');
        await vi.advanceTimersByTimeAsync(0);
        expect(m.snapshots).toHaveBeenCalledOnce(); // nobody asks: the snapshot may know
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
        at('10:00:00');
        m.quote = { tick: live('09:59:59', { simtrade: true }) };
        expect(noLimitOrderType(ETF)).toBe('ROD');
    });
    it('of the last trade and the last best prices the newer one tells of a halt', async () => {
        const trial = live('08:59:55', { simtrade: true });
        // nobody has traded this thin ETF since the opening
        m.quote = { tick: trial, bidask: live('09:59:59', { bid_price: ['60'] }) };
        expect(noLimitOrderType(ETF)).toBe('IOC');
        expect(await readNoLimitPrice(ETF, 'Sell')).toEqual({ price: 58.2, from: 'opposite' });
        m.quote = { tick: trial };
        expect(noLimitOrderType(ETF)).toBe('IOC');
        m.quote = { tick: live('09:40:00'), bidask: live('09:50:00', { simtrade: true }) };
        expect(noLimitOrderType(ETF)).toBe('ROD');
        m.quote = { tick: live('09:55:00'), bidask: live('09:50:00', { simtrade: true, bid_price: ['60'] }) };
        expect(noLimitOrderType(ETF)).toBe('IOC');
    });
    it('IOC in continuous trading, ROD into the closing auction; asks when nobody quoted', () => {
        expect(noLimitOrderType(ETF)).toBe('IOC');
        at('13:24:55');
        expect(noLimitOrderType(ETF)).toBe('ROD');
        expect(noQuoteText({ price: 1, from: 'opposite' })).toBeUndefined();
        expect(noQuoteText({ price: 1, from: 'last' })).toContain('沒有買賣報價');
        expect(noQuoteText({ price: 1, from: 'trigger' })).toContain('觸發價');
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

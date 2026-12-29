import { beforeEach, describe, expect, it, vi } from 'vitest';
import { taipeiInstant } from './conditional/session';
import type { ContractBase } from './types/contract';

const m = vi.hoisted(() => ({ tick: undefined as { date: string; time: string } | undefined, snapshot: undefined as { datetime: string } | undefined }));
vi.mock('./stream', () => ({ getQuote: () => (m.tick ? { tick: m.tick } : undefined) }));
vi.mock('./market-snapshot-store', () => ({ getMarketSnapshot: () => m.snapshot }));

import { futuresGap, futuresGapHint, futuresGapNotice, futuresGapProblem, triggerHeld } from './futures-gap';

// 2026-12-22 is a Tuesday
const at = (h: number, mi: number, s = 0, d = 22) => taipeiInstant(2026, 12, d, h, mi) + s * 1000;
const fut = (root: string, over: object = {}) => ({ code: `${root}A7`, root, security_type: 'FUT', exchange: 'TAIFEX', ...over }) as unknown as ContractBase;
const TXF = fut('TXF', { underlying_kind: 'I' });
const TXO = fut('TXO', { security_type: 'OPT', underlying_kind: 'I' });
const CDF = fut('CDF', { underlying_kind: 'S', underlying_code: '2330' });
const DHF = fut('DHF', { underlying_kind: 'S', underlying_code: '2317' });

beforeEach(() => { m.tick = undefined; m.snapshot = undefined; });

describe('期貨收盤後不收單的時段', () => {
    it('Taiwan index futures and options: 13:45 to 14:50, with 5 seconds allowed for the clock', () => {
        for (const c of [TXF, TXO, fut('MX4'), fut('TX1', { security_type: 'OPT' }), { code: 'TMFA7', security_type: 'FUT' } as ContractBase]) {
            expect(futuresGap(c, at(13, 45, 4))).toBeNull();
            expect(futuresGap(c, at(13, 45, 5))).toBe('夜盤 14:50 起可下單');
            expect(futuresGap(c, at(14, 49, 54))).toBe('夜盤 14:50 起可下單');
            expect(futuresGap(c, at(14, 49, 55))).toBeNull();
        }
        expect(futuresGapProblem(TXF, {}, at(14, 0))).toBe('這筆沒有送出，夜盤 14:50 起可下單');
    });

    it('stock futures: until 17:15; those without a night session say so', () => {
        expect(futuresGap(CDF, at(17, 14))).toBe('夜盤 17:15 起可下單');
        expect(futuresGap(DHF, at(17, 14))).toContain('沒有夜盤，請等下一個交易日');
        for (const c of [CDF, DHF]) expect(futuresGap(c, at(17, 15))).toBeNull();
        for (const root of ['VWF', 'VXF', 'VYF']) expect(futuresGap(fut(root, { underlying_kind: 'S', underlying_code: '00900' }), at(14, 0))).toContain('沒有夜盤');
    });

    it('on its last trading day no night time is offered', () => {
        expect(futuresGap({ ...TXF, last_trading_date: '2026/12/22' }, at(14, 0))).toBe('這個契約今天最後交易，已經收盤');
    });

    it('foreign indexes and Brent follow the 15:00 night, also on their last day', () => {
        for (const root of ['UDF', 'BRF']) expect(futuresGap(fut(root, { last_trading_date: '2026-12-22' }), at(14, 0))).toBe('夜盤 14:50 起可下單');
    });

    it('products that close at 16:15 are open until then; night from 17:15, or none', () => {
        for (const root of ['RZF', 'TJF', 'TGF', 'RHF', 'OAF']) expect(futuresGap(fut(root), at(16, 14))).toBeNull();
        for (const root of ['RZF', 'TJF', 'TGF', 'RHF']) expect(futuresGap(fut(root), at(16, 30))).toBe('夜盤 17:15 起可下單');
        for (const c of [fut('OAF'), fut('RHO', { security_type: 'OPT' })]) expect(futuresGap(c, at(16, 30))).toContain('沒有夜盤');
    });

    it('products not known are never blocked; an unknown ETF future gets a hint', () => {
        const etf = fut('XXF', { underlying_kind: 'S', underlying_code: '00999' });
        for (const c of [etf, fut('DHF'), fut('CD1', { underlying_kind: 'S', underlying_code: '2330' }), { code: '2330', security_type: 'STK' } as ContractBase]) {
            expect(futuresGap(c, at(14, 0))).toBeNull();
        }
        expect(futuresGapHint(etf, at(14, 0))).toContain('可能已經收盤');
        expect(futuresGapHint(etf, at(11, 0))).toBeNull();
        expect(futuresGapHint(TXF, at(14, 0))).toBeNull();
    });

    it('the first minute after the night close, only where there was a night session', () => {
        expect(futuresGap(TXF, at(5, 0, 4))).toBeNull();
        expect(futuresGapProblem(TXF, {}, at(5, 0, 5))).toBe('這筆沒有送出，夜盤剛收盤，請一分鐘後再送');
        expect(triggerHeld(TXF, at(5, 0, 30))).toBe(true);
        expect(futuresGap(TXF, at(5, 0, 55))).toBeNull();
        expect(futuresGap(DHF, at(5, 0, 30))).toBeNull();
        expect(futuresGap(TXF, at(5, 0, 30, 21))).toBeNull(); // Monday
        expect(futuresGap(TXF, at(5, 0, 30, 26))).not.toBeNull(); // Saturday
        m.tick = { date: '2026-12-22', time: '04:59:59' };
        expect(futuresGapProblem(TXF, {}, at(5, 0, 30))).not.toBeNull();
        m.tick = { date: '2026-12-21', time: '13:44:59' }; // no trade in the night
        expect(futuresGapProblem(TXF, {}, at(5, 0, 30))).toBeNull();
    });

    it('range market is not taken before the open; other orders are', () => {
        expect(futuresGapProblem(TXF, {}, at(14, 55))).toBeNull();
        expect(futuresGapProblem(TXF, { rangeMarket: true }, at(14, 55))).toBe('這筆沒有送出，開盤前不收範圍市價，夜盤 15:00 開盤後再送');
        expect(futuresGapNotice(CDF, { rangeMarket: true }, at(17, 20))).toEqual({ text: '開盤前不收範圍市價，夜盤 17:25 開盤後再送', blocks: true });
        expect(futuresGapProblem(TXF, { rangeMarket: true }, at(15, 0))).toBeNull();
        expect(futuresGapNotice(TXF, { rangeMarket: true }, at(14, 0))).toEqual({ text: '夜盤 14:50 起可下單', blocks: true });
    });

    it('a day without trading takes reservations: weekends, and a weekday whose last trade is older', () => {
        expect(futuresGapProblem(TXF, {}, at(14, 0, 0, 20))).toBeNull(); // Sunday
        m.snapshot = { datetime: '2026-12-22T04:59:58' }; // only the night before
        expect(futuresGapProblem(TXF, {}, at(14, 0))).toBeNull();
        m.tick = { date: '2026/12/22', time: '13:44:59.1' };
        expect(futuresGapProblem(TXF, {}, at(14, 0))).toContain('沒有送出');
    });

    it('triggers are held until the night session opens, not only until orders are taken', () => {
        for (const [h, mi, s, held] of [[13, 45, 4, false], [13, 45, 5, true], [14, 49, 57, true], [14, 55, 0, true], [14, 59, 55, false], [15, 0, 0, false]] as const) {
            expect(triggerHeld(TXF, at(h, mi, s))).toBe(held);
        }
        // the time on a quote is exact
        for (const [h, mi, s, held] of [[13, 44, 59.9, false], [13, 45, 0, true], [14, 59, 59.9, true], [15, 0, 0, false]] as const) {
            expect(triggerHeld(TXF, at(h, mi, s), 0)).toBe(held);
        }
        expect(triggerHeld(CDF, at(17, 20))).toBe(true);
        expect(triggerHeld(CDF, at(17, 25))).toBe(false);
    });
});

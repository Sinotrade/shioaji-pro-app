import { describe, expect, it } from 'vitest';
import { addCost, futuresCost, futuresCostTotal, netLabel } from './realized-cost';
import type { FutureProfitLoss } from './shioaji';

// 測試資料皆為虛構
const fut = (pnl: number, fee: number, tax: number): FutureProfitLoss => ({
    id: 1, code: 'TXFL6', quantity: 1, pnl, date: '20261218', direction: 'Buy', entry_price: 23000, cover_price: 23010, fee, tax,
});

describe('futuresCost', () => {
    it('net = pnl - fee - tax (pnl is gross, as in the SDK docs example)', () => {
        expect(futuresCost(fut(2000, 40, 46))).toEqual({ fee: 40, tax: 46, net: 1914 });
        expect(futuresCost(fut(-750, 120, 5))).toEqual({ fee: 120, tax: 5, net: -875 });
    });

    it('accepts numeric strings and a real zero', () => {
        expect(futuresCost({ pnl: '100', fee: '12', tax: 0 })).toEqual({ fee: 12, tax: 0, net: 88 });
    });

    it('missing or non-numeric fee/tax is not treated as 0', () => {
        expect(futuresCost({ pnl: 100, fee: 12 })).toBeNull();
        expect(futuresCost({ pnl: 100, tax: 3 })).toBeNull();
        expect(futuresCost({ pnl: 100, fee: 'x', tax: 3 })).toBeNull();
    });
});

describe('futuresCostTotal', () => {
    it('sums complete rows and counts missing ones', () => {
        expect(futuresCostTotal([fut(2000, 40, 46), fut(-500, 40, 45), { pnl: 10 }])).toEqual({ fee: 80, tax: 91, rows: 2, missing: 1 });
        expect(addCost(futuresCostTotal([fut(1, 1, 2)]), futuresCostTotal([fut(1, 3, 4)]))).toEqual({ fee: 4, tax: 6, rows: 2, missing: 0 });
    });
});

describe('netLabel', () => {
    it('says only options/futures costs are deducted when stock P&L is included', () => {
        expect(netLabel(false)).toBe('淨損益');
        expect(netLabel(true)).toBe('扣期權費稅後');
    });
});

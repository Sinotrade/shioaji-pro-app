import { describe, expect, it } from 'vitest';
import { realizedCost, realizedCostTotal } from './realized-cost';
import type { FutureProfitLoss, StockProfitLoss } from './shioaji';

// 測試資料皆為虛構
const fut = (pnl: number, fee: number, tax: number): FutureProfitLoss => ({
    id: 1, code: 'TXFL6', quantity: 1, pnl, date: '20261218', direction: 'Buy', entry_price: 23000, cover_price: 23010, fee, tax,
});
const stk: StockProfitLoss = { id: 2, code: '2330', quantity: 1000, pnl: 5000, date: '2026-12-18', dseq: 'D1', price: 1000, pr_ratio: 0.005, cond: 'Cash', seqno: 'S1' };

describe('realizedCost', () => {
    it('futures: net = pnl - fee - tax', () => {
        expect(realizedCost(fut(2000, 40, 46))).toEqual({ fee: 40, tax: 46, net: 1914 });
        expect(realizedCost(fut(-1000, 40, 46))).toEqual({ fee: 40, tax: 46, net: -1086 });
    });

    it('stock rows have no fee/tax from the SDK', () => {
        expect(realizedCost(stk)).toBeNull();
    });

    it('tolerates string or missing amounts', () => {
        const raw = { ...fut(100, 0, 0), fee: '12' as unknown as number, tax: undefined as unknown as number };
        expect(realizedCost(raw)).toEqual({ fee: 12, tax: 0, net: 88 });
    });
});

describe('realizedCostTotal', () => {
    it('sums futures rows only', () => {
        expect(realizedCostTotal([fut(2000, 40, 46), stk, fut(-500, 40, 45)])).toEqual({ fee: 80, tax: 91, rows: 2 });
        expect(realizedCostTotal([stk])).toEqual({ fee: 0, tax: 0, rows: 0 });
    });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { adoptLedgerSnapshot, LEDGER_TRUST_MS, ledgerDealInRows, noteLedgerDeal, resetPositionLedger, unshownFuturesDeals } from './position-ledger';

const A = { account_type: 'F', broker_id: 'b', account_id: 'a' };
let n = 0;
const deal = (action: 'Buy' | 'Sell', quantity: number, at: number, code = 'TMFL6') => {
    const key = `d${++n}`;
    noteLedgerDeal(A, code, { key, tradeId: key, action, quantity, at });
    return key;
};
const adopt = (net: number, readAt: number, code = 'TMFL6') => adoptLedgerSnapshot(A, new Map([[code, net]]), readAt);
/** Net quantity of the deals the rows lack. */
const left = (code = 'TMFL6') => unshownFuturesDeals(A, code)?.missing.reduce((s, d) => s + (d.action === 'Buy' ? d.quantity : -d.quantity), 0);

beforeEach(() => { resetPositionLedger(); n = 0; });

describe('position ledger', () => {
    it('knows nothing before the first snapshot, and after a reset', () => {
        deal('Sell', 1, 0);
        expect(unshownFuturesDeals(A, 'TMFL6')).toBeNull();
        adopt(2, 0);
        expect(left()).toBe(0);
        resetPositionLedger();
        expect(unshownFuturesDeals(A, 'TMFL6')).toBeNull();
    });

    it('a snapshot that does not count a deal leaves it, one that does removes it', () => {
        adopt(3, 0);
        ledgerDealInRows(A, deal('Sell', 1, 100));
        expect(left()).toBe(0); // the App applied it
        expect(adopt(3, 200)).toBe(100); // the snapshot took that back
        expect(left()).toBe(-1);
        deal('Sell', 1, 300);
        expect(adopt(2, 400)).toBe(300); // the first is in
        expect(left()).toBe(-1);
        expect(adopt(1, 500)).toBeNull();
        expect(left()).toBe(0);
    });

    it('close and buy back: whatever part a snapshot shows, the sum stays right', () => {
        for (const shown of [2, 0]) {
            resetPositionLedger();
            adopt(2, 0);
            deal('Sell', 2, 100);
            deal('Buy', 2, 110);
            adopt(shown, 200);
            expect(shown + left()!).toBe(2);
        }
    });

    it('counted out of order: the ones it does not count stay', () => {
        adopt(5, 0);
        deal('Sell', 1, 100);
        deal('Sell', 2, 110);
        expect(adopt(3, 200)).toBe(100); // the second only
        expect(left()).toBe(-1);
        deal('Buy', 4, 210);
        deal('Sell', 3, 220);
        adopt(6, 300); // the buy and the first sell
        expect(6 + left()!).toBe(3);
        expect(adopt(3, 400)).toBeNull();
        expect(left()).toBe(0);
    });

    it('a snapshot no deals explain: it may miss any recent deal, until a read long after them', () => {
        const maybe = () => unshownFuturesDeals(A, 'TMFL6')!.maybe.map(d => d.key);
        adopt(5, 0);
        deal('Sell', 1, 100);
        deal('Sell', 2, 110);
        expect(adopt(1, 200)).toBe(110);
        expect(left()).toBe(0);
        expect(maybe()).toEqual(['d1', 'd2']);
        expect(adopt(1, 300)).toBe(110); // the same again tells nothing
        expect(maybe()).toEqual(['d1', 'd2']);
        adopt(0, 400); // it did miss the first; the other stays in doubt
        expect(maybe()).toEqual(['d2']);
        expect(adopt(0, 110 + LEDGER_TRUST_MS)).toBeNull();
        expect(maybe()).toEqual([]);
    });

    it('a snapshot read long after the deal is right about it', () => {
        adopt(2, 0);
        deal('Sell', 2, 100);
        expect(adopt(2, 100 + LEDGER_TRUST_MS - 1)).toBe(100);
        expect(left()).toBe(-2);
        expect(adopt(2, 100 + LEDGER_TRUST_MS)).toBeNull();
        expect(left()).toBe(0);
    });

    it('contracts are separate; a product-only report may be any of them', () => {
        adopt(2, 0);
        deal('Sell', 1, 100, 'TMFA7');
        deal('Sell', 1, 100, 'TMF');
        expect(left()).toBe(0);
        expect(unshownFuturesDeals(A, 'TMFL6')!.maybe).toHaveLength(1);
        expect(left('TMFA7')).toBe(-1);
    });

    it('many deals between snapshots keep the sum', () => {
        adopt(2, 0);
        for (let i = 0; i < 3000; i++) ledgerDealInRows(A, deal(i % 2 ? 'Buy' : 'Sell', 1, 100 + i));
        deal('Sell', 1, 5000);
        expect(left()).toBe(-1);
        adopt(2, 5100);
        expect(left()).toBe(-1);
    });
});

// K 線圖停損停利只保護現有部位（chart-exit）：方向、數量看持倉，沒有持倉不建立
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TradingState } from './trading-state';

const m = vi.hoisted(() => ({ coverRoom: 0 }));
vi.mock('./flash-order-totals', () => ({ accountCoverRoom: () => m.coverRoom }));
vi.mock('./trading-state', () => ({ getTradingState: () => { throw new Error('state is passed in') } }));

import { chartExitPlan, type ChartExitRequest } from './chart-exit';

const F1 = { account_type: 'F', broker_id: 'B', account_id: '3333307' };
const S1 = { account_type: 'S', broker_id: 'B', account_id: '1111121' };
const ok = { updatedAt: 1, needsReconcile: false, error: null, reasons: [] };

function state(positions: unknown[], over: Partial<TradingState['queries']> = {}): TradingState {
    return { queries: { positions: ok, orders: ok, account: ok, ...over }, positions: positions as TradingState['positions'], positionIssues: [],
        trades: [], updatedAt: 1, loading: false, needsReconcile: false, error: null };
}
const fut = (direction: 'Buy' | 'Sell', quantity: number, code = 'TMFL6') => ({ id: 1, code, direction, quantity, price: 0, last_price: 0, pnl: 0, account: F1 });
const stk = (quantity: number, cond = 'Cash', direction: 'Buy' | 'Sell' = 'Buy') =>
    ({ id: 1, code: '2330', direction, quantity, price: 0, last_price: 0, pnl: 0, yd_quantity: 0, cond, account: S1 });
const futReq = (over: Partial<ChartExitRequest> = {}): ChartExitRequest =>
    ({ market: 'F', kind: 'stop', account: F1, orderCode: 'TMFL6', label: 'TMFR1', price: 22900, ref: 23000, qty: 1, ...over });
const stkReq = (over: Partial<ChartExitRequest> = {}): ChartExitRequest =>
    ({ market: 'S', kind: 'stop', account: S1, orderCode: '2330', label: '2330', price: 990, ref: 1000, qty: 1, ...over });

beforeEach(() => { m.coverRoom = 0; });

describe('chartExitPlan — futures', () => {
    it('long: stop sells below, take sells above; both close at most what is held', () => {
        const s = state([fut('Buy', 2)]);
        expect(chartExitPlan(futReq({ qty: 5 }), s)).toMatchObject({ ok: true, action: 'Sell', condition: 'below', quantity: 2, held: 2 });
        expect(chartExitPlan(futReq({ kind: 'take', price: 23100, qty: 1 }), s)).toMatchObject({ ok: true, action: 'Sell', condition: 'above', quantity: 1 });
    });

    it('short: stop buys above, take buys below', () => {
        const s = state([fut('Sell', 3)]);
        expect(chartExitPlan(futReq({ price: 23100, qty: 3 }), s)).toMatchObject({ ok: true, action: 'Buy', condition: 'above', quantity: 3 });
        expect(chartExitPlan(futReq({ kind: 'take', price: 22900 }), s)).toMatchObject({ ok: true, action: 'Buy', condition: 'below' });
    });

    it('a click on the wrong side would add to the position: refused', () => {
        const long = state([fut('Buy', 1)]);
        const r = chartExitPlan(futReq({ price: 23100 }), long); // a long's stop above the price
        expect(r).toMatchObject({ ok: false });
        expect(!r.ok && r.reason).toContain('多單的停損價要在現價 23000 下方');
        expect(chartExitPlan(futReq({ kind: 'take', price: 22900 }), long)).toMatchObject({ ok: false });
        expect(chartExitPlan(futReq({ price: 23000 }), long)).toMatchObject({ ok: false }); // at the price: fires at once
    });

    it('no position, another product, or positions not confirmed: not created', () => {
        const none = chartExitPlan(futReq(), state([]));
        expect(!none.ok && none.reason).toContain('沒有持倉');
        expect(chartExitPlan(futReq(), state([fut('Buy', 1, 'TXFL6')]))).toMatchObject({ ok: false });
        expect(chartExitPlan(futReq(), state([fut('Buy', 1), fut('Sell', 1)]))).toMatchObject({ ok: false }); // flat net
        const unknown = chartExitPlan(futReq(), state([fut('Buy', 1)], { positions: { ...ok, updatedAt: null } }));
        expect(!unknown.ok && unknown.reason).toContain('持倉尚未確認');
        expect(chartExitPlan(futReq(), state([fut('Buy', 1)], { positions: { ...ok, needsReconcile: true } }))).toMatchObject({ ok: false });
    });
});

describe('chartExitPlan — stocks', () => {
    it('cash shares: sells within whole lots held (張), or shares for 零股', () => {
        const s = state([stk(2500)]);
        expect(chartExitPlan(stkReq({ qty: 5 }), s)).toMatchObject({ ok: true, action: 'Sell', condition: 'below', quantity: 2, unit: '張' });
        expect(chartExitPlan(stkReq({ kind: 'take', price: 1010, orderLot: 'IntradayOdd', qty: 999 }), s))
            .toMatchObject({ ok: true, action: 'Sell', condition: 'above', quantity: 999, unit: '股' });
    });

    it('less than a lot held: refused with the 零股 hint', () => {
        const r = chartExitPlan(stkReq(), state([stk(300)]));
        expect(!r.ok && r.reason).toContain('不足一張');
    });

    it('margin / short positions are not covered by a cash exit: refused', () => {
        const r = chartExitPlan(stkReq(), state([stk(2000, 'MarginTrading')]));
        expect(!r.ok && r.reason).toContain('不是現股');
    });

    it("today's 當沖先賣 still to cover: the exit is a cash buy within it", () => {
        m.coverRoom = 2;
        const s = state([]);
        expect(chartExitPlan(stkReq({ price: 1010, qty: 5 }), s)).toMatchObject({ ok: true, action: 'Buy', condition: 'above', quantity: 2 });
        expect(chartExitPlan(stkReq({ kind: 'take', price: 990 }), s)).toMatchObject({ ok: true, action: 'Buy', condition: 'below', quantity: 1 });
    });

    it('nothing held and nothing to cover: refused', () => {
        const r = chartExitPlan(stkReq({ kind: 'take', price: 1010 }), state([]));
        expect(!r.ok && r.reason).toContain('不會開新倉');
    });
});

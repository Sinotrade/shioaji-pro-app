// src/lib/conditional/flatten.test.ts — 全平並取消 (#226): recomputed from
// fresh positions, closes exactly what is held, never reverses. All broker
// I/O is mocked: no order is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeOrderEvent, type OrderEventReport } from '../order-report';
import type { AccountedPosition, Account } from '../types/portfolio';
import type { Trade } from '../types/order';

const F: Account = { account_type: 'F', broker_id: 'bf', account_id: 'f1', person_id: '', signed: true, username: '' };
const S: Account = { account_type: 'S', broker_id: 'bs', account_id: 's1', person_id: '', signed: true, username: '' };

const m = vi.hoisted(() => ({
    trades: vi.fn(),
    positions: vi.fn(),
    cancel: vi.fn(),
    place: vi.fn(),
    order: [] as string[],
    same: true,
    accounts: null as unknown[] | null,
    contract: null as Promise<never> | null,
    listeners: new Set<(e: OrderEventReport) => void>(),
    before: vi.fn(),
    cancelOpts: null as unknown,
    tradesOpts: null as unknown,
}));
vi.mock('../stream', () => ({ onOrderEvent: (f: (e: OrderEventReport) => void) => { m.listeners.add(f); return () => m.listeners.delete(f); } }));
vi.mock('../server-info-store', () => ({ captureServerMode: () => () => m.same }));
vi.mock('../account-store', () => ({ getAccountState: () => ({ accounts: m.accounts ?? [F, S] }) }));
vi.mock('../account-tradable', () => ({ canTrade: (a: { signed: boolean }) => a.signed }));
vi.mock('../account-query', () => ({ createAccountQuery: () => ({ read: (_t: string, a: Account, f: (a: Account) => unknown) => f(a) }) }));
vi.mock('../contracts-cache', () => ({ getCachedContract: (code: string) => ({ security_type: code === '2330' ? 'STK' : 'FUT' }), ensureContract: async (code: string) => m.contract ? await m.contract : code === '2330'
    ? { code, security_type: 'STK', limit_up: 1100, limit_down: 900 } : { code, security_type: 'FUT', target_code: code } }));
vi.mock('../shioaji', () => ({
    fetchTrades: (t: string, a: Account, o: unknown) => { m.tradesOpts = o; m.order.push(`trades:${a.account_id}`); return m.trades(a); },
    fetchPositions: (t: string, a: Account) => { m.order.push(`positions:${a.account_id}`); return m.positions(a); },
    cancelVerifiedOrder: (row: { order: { id: string } }, _a: Account, opts: { beforeSend(): void }) => { m.cancelOpts = opts; m.before(); opts.beforeSend(); m.order.push(`cancel:${row.order.id}`); return m.cancel([row.order.id]).then((r: { status: string; value?: unknown; reason?: unknown }[]) => r[0]!.status === 'fulfilled' ? r[0]!.value : Promise.reject(r[0]!.reason)); },
}));
vi.mock('../trade', () => ({ placeQuickOrder: (...a: unknown[]) => { m.order.push(`place:${(a[0] as { code: string }).code}`); return m.place(...a); } }));

const { planFlatten, executeFlatten, loadFlattenPreview, quantityText, closeHowText } = await import('./flatten');
const { doubtText } = await import('./flatten-text');
const { heldByFills } = await import('./position-reads');
const { noteExchangeTime, noteStockRead, resetStockHoldings } = await import('../stock-holdings');
const { plainText } = await import('../privacy');
const noWait = async () => undefined;

const pos = (over: Partial<AccountedPosition> & Record<string, unknown>): AccountedPosition =>
    ({ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2, price: 1, last_price: 1, pnl: 0, account: F, ...over }) as AccountedPosition;
const working = (id: string, code: string, account: Account) => ({ contract: { code, target_code: code }, order: { id, account, quantity: 1 },
    status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0, deals: [] } });

beforeEach(() => {
    resetStockHoldings();
    m.same = true;
    m.accounts = m.contract = null;
    m.before.mockReset();
    m.order = [];
    for (const f of [m.trades, m.positions, m.cancel, m.place]) f.mockReset();
    m.trades.mockResolvedValue([]);
    m.positions.mockResolvedValue([]);
    m.place.mockResolvedValue({ order: { id: 'x' }, status: { status: 'PendingSubmit' } });
});

describe('planFlatten', () => {
    it('closes exactly what is held, on the opposite side; never more, never a reversal', () => {
        const plan = planFlatten([pos({}), pos({ code: 'MXFJ6', direction: 'Sell', quantity: 3 }), pos({ code: 'TXFJ6', quantity: 1 })], { type: 'all' });
        expect(plan.orders).toEqual([
            { account: { account_type: 'F', broker_id: 'bf', account_id: 'f1' }, code: 'TXFJ6', action: 'Sell', quantity: 3, market: 'futures' },
            { account: { account_type: 'F', broker_id: 'bf', account_id: 'f1' }, code: 'MXFJ6', action: 'Buy', quantity: 3, market: 'futures' },
        ]);
    });

    it('no position → no order; credit stock positions and both-sided holdings are left to the user', () => {
        expect(planFlatten([], { type: 'all' }).orders).toEqual([]);
        const plan = planFlatten([pos({ code: '2330', account: S, quantity: 1000, cond: 'MarginTrading' }),
            pos({ code: 'MXFJ6' }), pos({ code: 'MXFJ6', direction: 'Sell' })], { type: 'all' });
        expect(plan.orders).toEqual([]);
        expect(plan.skipped.map(s => s.code)).toEqual(['2330', 'MXFJ6']);
    });

    it('scope: this product / this account', () => {
        const rows = [pos({}), pos({ code: '2330', account: S, quantity: 1500, cond: 'Cash' })];
        expect(planFlatten(rows, { type: 'code', codes: ['TXFJ6'], account: null }).orders.map(o => o.code)).toEqual(['TXFJ6']);
        expect(planFlatten(rows, { type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } }).orders)
            .toEqual([{ account: { account_type: 'S', broker_id: 'bs', account_id: 's1' }, code: '2330', action: 'Sell', quantity: 1500, market: 'stock' }]);
    });
});

describe('executeFlatten', () => {
    const stopConditional = vi.fn(async () => ({ stopped: 2, failed: [] as string[] }));

    it('stops conditionals, cancels, then re-reads positions (fills during the cancel count) and closes with MKP + Cover', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        // the cancel raced a fill: 3 lots now, not the 2 shown before
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 3 }] : []);
        const r = await executeFlatten({ type: 'code', codes: ['TXFJ6'], account: null }, { sleep: noWait, stopConditional });
        expect(stopConditional).toHaveBeenCalledTimes(1);
        expect(m.order.indexOf('cancel:w1')).toBeLessThan(m.order.indexOf('positions:f1'));
        expect(m.place).toHaveBeenCalledTimes(1);
        const [, action, price, qty, opts] = m.place.mock.calls[0]!;
        expect([action, price, qty, opts.ocType, opts.futuresPriceType, opts.account.account_id]).toEqual(['Sell', null, 3, 'Cover', 'MKP', 'f1']);
        expect(r).toMatchObject({ stopped: 2, cancelled: 1, sent: [{ code: 'TXFJ6', action: 'Sell', quantity: 3 }] });
    });

    it('#571 the market closed on the way: nothing more is cancelled or closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        m.positions.mockResolvedValue([{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }]);
        const scope = { type: 'code' as const, codes: ['TXFJ6'], account: null };
        const none = await executeFlatten(scope, { sleep: noWait, stopConditional, closed: () => true });
        expect(m.order.some(o => o.startsWith('cancel') || o.startsWith('place'))).toBe(false);
        expect(none.notSent.join()).toContain('已過收盤');
        // closed while the positions were read
        const r = await executeFlatten(scope, { sleep: noWait, stopConditional, closed: () => m.order.includes('positions:f1') });
        expect(m.order).toContain('cancel:w1');
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('已過收盤');
    });

    it('#571 a product whose last close has an unknown outcome is left alone; the others are closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F), working('w2', 'MXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 },
            { id: 2, code: 'MXFJ6', direction: 'Buy', quantity: 1 }] : []);
        m.place.mockRejectedValueOnce(new Error('timeout'));
        const first = await executeFlatten({ type: 'code', codes: ['TXFJ6'], account: null }, { sleep: noWait, stopConditional });
        expect(first.unsettled).toMatchObject([{ code: 'TXFJ6', account: { account_id: 'f1' } }]);
        m.order = [];
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional,
            unsettled: (a, code) => first.unsettled!.some(u => u.code === code && u.account.account_id === a.account_id) });
        expect(m.order.filter(o => o.startsWith('cancel') || o.startsWith('place'))).toEqual(['cancel:w2', 'place:MXFJ6']);
        expect(r.notSent.join()).toContain('前一張平倉的委託結果不明');
    });

    it('the hold shared with the background engine lost: nothing more is cancelled or closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }] : []);
        // still held for the cancels, lost before the close
        const owned = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
        const r = await executeFlatten({ type: 'code', codes: ['TXFJ6'], account: null }, { sleep: noWait, stopConditional, stillOwned: owned });
        expect(m.order).toContain('cancel:w1');
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('執行權已失效');
        // lost before the cancels: nothing at all
        m.order = [];
        const none = await executeFlatten({ type: 'code', codes: ['TXFJ6'], account: null },
            { sleep: noWait, stopConditional, stillOwned: async () => false });
        expect(m.order.some(o => o.startsWith('cancel') || o.startsWith('place'))).toBe(false);
        expect(none.notSent.join()).toContain('執行權已失效');
    });

    it('a product whose cancel is not confirmed is not closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'rejected', reason: new Error('CANCEL_UNCONFIRMED') }]);
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2 }] : []);
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('刪單未確認，未平倉');
    });

    it('a failed position read sends nothing for that account; flat accounts send nothing', async () => {
        m.positions.mockImplementation(async (a: Account) => { if (a === F) throw new Error('timeout'); return []; });
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('持倉查詢失敗');
    });

    it('stocks: whole lots at market, the odd remainder as an odd-lot limit at the price limit', async () => {
        m.positions.mockImplementation(async (a: Account) => a === S ? [{ id: 1, code: '2330', direction: 'Buy', quantity: 2300, cond: 'Cash' }] : []);
        await executeFlatten({ type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } }, { sleep: noWait, stopConditional });
        expect(m.place.mock.calls.map(c => [c[1], c[2], c[3], (c[4] as { orderLot?: string }).orderLot])).toEqual([
            ['Sell', null, 2, undefined], ['Sell', 900, 300, 'IntradayOdd']]);
    });

    it('a conditional order that could not be stopped, or one still sending, blocks everything', async () => {
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2 }] : []);
        const r1 = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: async () => ({ stopped: 0, failed: ['TXFJ6 觸價單：沒有回應'] }) });
        expect(r1.notSent.join()).toContain('沒有全部停止');
        const r2 = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional, waitInFlight: async () => false });
        expect(r2.notSent.join()).toContain('送出中');
        expect(m.cancel).not.toHaveBeenCalled();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('after waiting for in-flight orders the conditional orders are stopped again; a server switch stops the close', async () => {
        const stops = vi.fn(async () => ({ stopped: 1, failed: [] as string[] }));
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2 }] : []);
        m.trades.mockImplementation(async () => { m.same = false; return []; }); // the mode changes meanwhile
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: stops, waitInFlight: async () => true });
        expect(stops).toHaveBeenCalledTimes(2);
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('已切換');
    });

    it('every close carries the same server-mode guard', async () => {
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Sell', quantity: 1 }] : []);
        await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(typeof (m.place.mock.calls[0]![4] as { serverMode: unknown }).serverMode).toBe('function');
        expect(m.place.mock.calls[0]![1]).toBe('Buy');
    });

    it('a switch while the conditional orders are being stopped: nothing is cancelled or closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2 }] : []);
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: async () => { m.same = false; return { stopped: 0, failed: [] }; } });
        expect(m.cancel).not.toHaveBeenCalled();
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('已切換');
    });
});

describe('read-back after sending (2330 QA 10/12)', () => {
    const stopConditional = vi.fn(async () => ({ stopped: 0, failed: [] as string[] }));

    it('an IOC market sell that filled only partly: the rest is reported per product, in 張＋股', async () => {
        let reads = 0;
        // before (read twice): 8 張 + 6 股; after the sends: 7 張 still held (IOC cancelled the rest)
        m.positions.mockImplementation(async (a: Account) => a !== S ? []
            : [{ id: 1, code: '2330', direction: 'Buy', quantity: reads++ < 2 ? 8006 : 7000, cond: 'Cash' }]);
        const waits: number[] = [];
        const r = await executeFlatten({ type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } },
            { stopConditional, sleep: async ms => { waits.push(ms); } });
        expect(r.sent).toMatchObject([{ code: '2330', quantity: 8006, market: 'stock' }]);
        expect(r.remaining).toEqual([{ account: { account_type: 'S', broker_id: 'bs', account_id: 's1' }, code: '2330', action: 'Sell', quantity: 7000, market: 'stock' }]);
        expect(waits.length).toBe(3); // kept checking, then reported
    });

    it('everything closed: nothing remaining after the first read-back', async () => {
        let reads = 0;
        m.positions.mockImplementation(async (a: Account) => a === F && reads++ === 0 ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }] : []);
        const waits: number[] = [];
        const r = await executeFlatten({ type: 'all' }, { stopConditional, sleep: async ms => { waits.push(ms); } });
        expect(r.remaining).toEqual([]);
        expect(waits.length).toBe(1);
    });

    it('a failed read-back stays to be checked (unconfirmed), never reported as closed', async () => {
        let reads = 0;
        m.positions.mockImplementation(async (a: Account) => {
            if (a !== F) return [];
            if (reads++ === 0) return [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }];
            throw new Error('timeout');
        });
        const r = await executeFlatten({ type: 'all' }, { stopConditional, sleep: noWait });
        expect(r.remaining).toMatchObject([{ code: 'TXFJ6', quantity: 1, unconfirmed: true }]);
    });

    it('a holding the read-back cannot read (both sides) stays unconfirmed, never closed (review)', async () => {
        let reads = 0;
        m.positions.mockImplementation(async (a: Account) => {
            if (a !== F) return [];
            return reads++ === 0 ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }]
                : [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }, { id: 2, code: 'TXFJ6', direction: 'Sell', quantity: 1 }];
        });
        const r = await executeFlatten({ type: 'all' }, { stopConditional, sleep: noWait });
        expect(r.remaining).toMatchObject([{ code: 'TXFJ6', unconfirmed: true }]);
    });

    it('stocks: whole lots sent, the odd remainder failed: counted as sent in part and read back (review)', async () => {
        let reads = 0;
        m.positions.mockImplementation(async (a: Account) => a !== S ? []
            : [{ id: 1, code: '2330', direction: 'Buy', quantity: reads++ < 2 ? 8006 : 6, cond: 'Cash' }]);
        m.place.mockImplementation(async (_c: unknown, _a: unknown, _p: unknown, _q: unknown, opts: { orderLot?: string }) => {
            if (opts.orderLot === 'IntradayOdd') throw new Error('timeout');
            return { order: { id: 'x' }, status: { status: 'PendingSubmit' } };
        });
        const r = await executeFlatten({ type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } }, { stopConditional, sleep: noWait });
        expect(r.sent).toMatchObject([{ code: '2330', quantity: 8000 }]);
        expect(r.notSent.join()).toContain('2330');
        expect(r.remaining).toMatchObject([{ code: '2330', quantity: 6 }]);
    });

    it('wording: 張＋股 and 整股市價、零股限價', () => {
        expect(quantityText('stock', 8006)).toBe('8 張＋6 股');
        expect(quantityText('stock', 300)).toBe('300 股');
        expect(quantityText('futures', 2)).toBe('2 口');
        expect(closeHowText('stock', 8006)).toBe('整股市價、零股限價');
        expect(closeHowText('stock', 2000)).toBe('整股市價');
        expect(closeHowText('stock', 6)).toBe('零股限價');
        expect(closeHowText('futures', 1)).toBe('範圍市價');
    });
});

describe('loadFlattenPreview (QA 10/12: preview showed 2 lots when 1 was held)', () => {
    it('reads positions and orders fresh for every account in scope', async () => {
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }] : []);
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        const d = await loadFlattenPreview({ type: 'all' });
        expect(m.order.filter(o => o.startsWith('positions:')).sort()).toEqual(['positions:f1', 'positions:s1']);
        expect(planFlatten(d.positions, { type: 'all' }).orders).toMatchObject([{ code: 'TXFJ6', quantity: 1 }]);
        expect(d.trades).toHaveLength(1);
        expect(d.failed).toEqual([]);
    });

    it('a failed account is reported, the others still load', async () => {
        m.positions.mockImplementation(async (a: Account) => { if (a === S) throw new Error('timeout'); return [{ id: 1, code: 'TXFJ6', direction: 'Sell', quantity: 1 }]; });
        const d = await loadFlattenPreview({ type: 'all' });
        expect(d.failed.join()).toContain('證券帳戶查詢失敗');
        expect(d.positions).toHaveLength(1);
    });
});


describe('#569 flatten settlement', () => {
    const scope = { type: 'account' as const, account: { ...F, account_type: 'F' as const } };
    const sleep = vi.fn(noWait);
    const hooks = { sleep, stopConditional: async () => ({ stopped: 1, failed: [] }) };
    const row = () => ({ ...working('g', 'TXFJ6', F), contract: { code: 'TXFJ6', security_type: 'FUT' },
        order: { id: 'g', account: F, seqno: '123456', ordno: 'v000F', quantity: 1, action: 'Sell' } });
    const emit = (variant: string, body: unknown) => {
        const report = normalizeOrderEvent({ state: variant, data: { [variant]: body } })!;
        m.listeners.forEach(f => f(report));
    };
    const cancel = (op_code = '9910', order = {}, op_type = 'Cancel') =>
        emit('FuturesOrder', { operation: { op_type, op_code, op_msg: '此單已不存在,請查是否成交或取消' },
            order: { ...row().order, ...order }, contract: row().contract });
    const fill = (id = 'g') => emit('FuturesDeal', { ...F, code: 'TXFJ6', trade_id: id, exchange_seq: '11', ordno: 'v000FK1Y', quantity: 1, action: 'Sell' });
    const unknown = [{ status: 'rejected', reason: Object.assign(new Error('未確認'), { code: 'CANCEL_UNCONFIRMED' }) }];
    beforeEach(() => {
        sleep.mockReset().mockImplementation(noWait);
        m.trades.mockResolvedValue([row()]);
        m.positions.mockResolvedValueOnce([pos({})]);
        m.cancel.mockImplementation(async () => { cancel(); return unknown; });
    });

    it.each(['9910', 'Filled', 'deal'])('waits before fresh sizing for %s, without a cancellation', async kind => {
        if (kind === 'Filled') m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { ...row(), status: { status: 'Filled', deal_quantity: 1, cancel_quantity: 0 } } }]);
        if (kind === 'deal') m.cancel.mockImplementation(async () => { fill(); return unknown; });
        const r = await executeFlatten(scope, hooks);
        expect(sleep.mock.calls[0]).toEqual([2000]);
        expect(sleep.mock.invocationCallOrder[0]).toBeLessThan(m.positions.mock.invocationCallOrder[0]!);
        expect(r).toMatchObject({ cancelled: 0, gone: 1, cancelFailed: [], sent: [{ quantity: 2 }] });
        expect(m.listeners.size).toBe(0);
    });

    it.each(['', '00000', 'g'])('follows the fill of an order listed with the ordno %j', async ordno => {
        m.trades.mockResolvedValue([{ ...row(), order: { ...row().order, ordno } }]);
        m.cancel.mockImplementation(async () => { fill(); return unknown; });
        expect(await executeFlatten(scope, hooks)).toMatchObject({ gone: 1, cancelFailed: [], sent: [{ quantity: 2 }] });
    });

    it('a real cancel beside a ghost, then a late fill at dispatch re-sizes only the unsent Cover', async () => {
        m.trades.mockResolvedValue([row(), working('real', 'TXFJ6', F)]);
        m.cancel.mockImplementation(async ([id]) => {
            if (id === 'real') return [{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }];
            cancel();
            return unknown;
        });
        m.positions.mockResolvedValueOnce([pos({ quantity: 1 })]);
        const sent: number[] = [];
        m.place.mockImplementation(async (_c, _a, _p, q, opts) => {
            expect(opts.ocType).toBe('Cover');
            if (q === 2) fill('other-order');
            try { opts.beforeSend?.(); } catch (e) { throw Object.assign(e as Error, { mutationNotStarted: true }); }
            sent.push(q);
        });
        const r = await executeFlatten(scope, hooks);
        expect(sent).toEqual([1]);
        expect(r).toMatchObject({ cancelled: 1, gone: 1, sent: [{ quantity: 1 }] });
    });

    // the listing (or the fills) is the authority: a second cancel refused changes nothing
    it.each([['cancelled', '88'], ['cancelled', '9916'], ['filled', '88']])('an order %s still settles when a cancel of it was answered %s', async (how, code) => {
        m.cancel.mockImplementation(async () => {
            if (how === 'filled') fill();
            cancel(code);
            return how === 'filled' ? unknown : [{ status: 'fulfilled', value: { ...row(), status: { status: 'Cancelled', deal_quantity: 0, cancel_quantity: 1 } } }];
        });
        const r = await executeFlatten(scope, hooks);
        expect(r).toMatchObject({ cancelled: how === 'filled' ? 0 : 1, cancelFailed: [], notSent: [], sent: [{ quantity: 2 }] });
        expect(r.gone).toBe(how === 'filled' ? 1 : undefined);
    });

    it('9910 answered as 9916 too is not settled', async () => {
        m.cancel.mockImplementation(async () => { cancel(); cancel('9916'); return unknown; });
        const r = await executeFlatten(scope, hooks);
        expect(r.cancelFailed).toHaveLength(1);
        expect(m.place).not.toHaveBeenCalled();
    });

    const placing = (at: (sentBefore: number) => void) => {
        const sent: number[] = [];
        let n = 0;
        m.place.mockImplementation(async (_c, _a, _p, q, opts) => {
            at(n++);
            try { opts.beforeSend?.(); } catch (e) { throw Object.assign(e as Error, { mutationNotStarted: true }); }
            sent.push(q);
        });
        return sent;
    };

    it('a 9910 repeated at dispatch does not block the close; a 9916 does', async () => {
        const sent = placing(() => cancel());
        expect((await executeFlatten(scope, hooks)).sent).toHaveLength(1);
        expect(sent).toEqual([2]);
        m.positions.mockResolvedValueOnce([pos({})]);
        placing(() => cancel('9916'));
        const r = await executeFlatten(scope, hooks);
        expect(r.sent).toEqual([]);
        expect(r.notSent.join()).toContain('刪單回報有變動');
    });

    it('a fill naming only the product root waits 1 s and reads again; closed meanwhile sends nothing', async () => {
        const root = () => emit('FuturesDeal', { ...F, code: 'TXF', full_code: '', trade_id: 'x', exchange_seq: '12', quantity: 1, action: 'Sell' });
        m.positions.mockResolvedValueOnce([]);
        const sent = placing(n => { if (n === 0) root(); });
        const r = await executeFlatten(scope, hooks);
        expect(sleep.mock.calls.slice(0, 2)).toEqual([[2000], [1000]]);
        expect(sent).toEqual([]);
        expect(r).toMatchObject({ sent: [], notSent: [], skipped: [] });
    });

    it('a fill that came after the 9910 gets its own quiet period', async () => {
        sleep.mockImplementationOnce(async () => { fill(); });
        await executeFlatten(scope, hooks);
        expect(sleep.mock.calls.slice(0, 2)).toEqual([[2000], [2000]]);
        expect(sleep.mock.invocationCallOrder[1]).toBeLessThan(m.positions.mock.invocationCallOrder[0]!);
    });

    it('a fill during each position query is bounded, without blocking another product', async () => {
        m.positions.mockReset().mockImplementation(async () => { fill(); return [pos({}), pos({ code: 'MXFJ6' })]; });
        const r = await executeFlatten(scope, hooks);
        expect(r.sent.map(s => s.code)).toEqual(['MXFJ6']);
        expect(r.notSent.join()).toContain('TXFJ6');
        expect(m.positions.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it('waits again after the final 9910, even when the first evidence was a fill', async () => {
        m.cancel.mockImplementation(async () => { fill(); return unknown; });
        sleep.mockImplementationOnce(async () => { cancel(); });
        await executeFlatten(scope, hooks);
        expect(sleep.mock.calls.slice(0, 2)).toEqual([[2000], [2000]]);
        expect(sleep.mock.invocationCallOrder[1]).toBeLessThan(m.positions.mock.invocationCallOrder[0]!);
    });

    it('does not close if the fresh read failed', async () => {
        m.positions.mockReset().mockRejectedValue(new Error('timeout'));
        const r = await executeFlatten(scope, hooks);
        expect(r).toMatchObject({ gone: 1, sent: [] });
        expect(r.notSent.join()).toContain('持倉查詢失敗');
    });

    it.each(['other code', 'wrong account', 'wrong id', 'wrong ordno', 'wrong op', 'before send', 'silence',
        'shared', 'reserved', '8014', 'combo', 'stock', 'duplicate partial', 'counted already', 'combo report', 'combo order', 'combo deal', 'stock report'])('blocks %s', async kind => {
        const t = row();
        if (kind === 'shared') t.order.seqno = '000000';
        if (kind === 'reserved') t.status.status = 'PreSubmitted';
        if (kind === '8014') Object.assign(t.status, { status_code: '8014' });
        if (kind === 'combo') Object.assign(t.contract, { legs: [{}, {}] });
        if (kind === 'stock') t.order.account = S;
        if (kind === 'duplicate partial') t.order.quantity = 2;
        if (kind === 'counted already') { t.order.quantity = 2; t.status.deal_quantity = 1; }
        if (kind === 'combo order') Object.assign(t.order, { combo: true });
        m.trades.mockResolvedValue([t]);
        if (kind === 'before send') m.before.mockImplementation(() => cancel());
        m.cancel.mockImplementation(async () => {
            if (kind === 'other code') cancel('9916');
            else if (kind === 'wrong account') cancel('9910', { account: { ...F, broker_id: 'other' } });
            else if (kind === 'wrong id') cancel('9910', { id: 'other' });
            else if (kind === 'wrong ordno') cancel('9910', { ordno: 'v000X' });
            else if (kind === 'wrong op') cancel('9910', {}, 'UpdatePrice');
            else if (kind === 'counted already') fill();
            else if (kind === 'combo report') cancel('9910', { combo: true });
            else if (kind === 'combo deal') emit('FuturesDeal', { ...F, code: 'TXFJ6', trade_id: 'g', exchange_seq: '11', combo: true, quantity: 1, action: 'Sell' });
            else if (kind === 'stock report') emit('StockOrder', { order: row().order, operation: { op_type: 'Cancel', op_code: '9910' } });
            else if (kind === 'duplicate partial') { fill(); fill(); }
            else if (!['before send', 'silence'].includes(kind)) cancel();
            return unknown;
        });
        const r = await executeFlatten(kind === 'stock' ? { type: 'account', account: { ...S, account_type: 'S' } } : scope, hooks);
        expect(r.cancelFailed).toHaveLength(1);
        expect(m.place).not.toHaveBeenCalled();
        expect(m.listeners.size).toBe(0);
    });
});

describe('flatten hardening', () => {
    const stopConditional = vi.fn(async () => ({ stopped: 1, failed: [] as string[] }));
    const hung = () => new Promise<never>(() => undefined);
    const stock = { type: 'account' as const, account: { account_type: 'S' as const, broker_id: 'bs', account_id: 's1' } };
    const held = (quantity = 1) => [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity }];
    /** the answer, or undefined: it still hangs after `ms` */
    const within = async (ms: number, run: ReturnType<typeof executeFlatten>) => {
        let r: Awaited<typeof run> | undefined;
        void run.then(x => { r = x; });
        await vi.advanceTimersByTimeAsync(ms);
        return r;
    };
    beforeEach(() => { vi.useFakeTimers(); stopConditional.mockClear(); });
    afterEach(() => { vi.useRealTimers(); });

    it('an order listing that never answers ends after 15 s: that account is not closed, the others are', async () => {
        m.trades.mockImplementation((a: Account) => a === F ? hung() : Promise.resolve([]));
        m.positions.mockImplementation(async (a: Account) => a === F ? held() : [{ id: 1, code: '2330', direction: 'Buy', quantity: 1000, cond: 'Cash' }]);
        const r = await within(15_000, executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional }));
        expect(m.tradesOpts).toEqual({ refresh: true, waitWarrants: false });
        expect(r!.cancelFailed.join()).toContain('期貨帳戶委託查詢失敗：查詢逾時');
        expect(r!.sent.map(s => s.code)).toEqual(['2330']);
    });

    it('a position read that never answers ends after 10 s and sends nothing', async () => {
        m.positions.mockImplementation(hung);
        // 3 s for the stock read before the cancels, then 10 s per account
        const r = await within(23_000, executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional }));
        expect(r!.notSent.join()).toContain('期貨帳戶持倉查詢失敗，未平倉：查詢逾時');
        expect(r!.unsettled).toBeUndefined();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('a contract lookup that never answers: not sent, and said so (nothing left)', async () => {
        m.contract = hung();
        m.positions.mockImplementation(async (a: Account) => a === F ? held() : []);
        const r = await within(10_000, executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional }));
        expect(r!.notSent.join()).toContain('TXFJ6：未送出');
        expect(r!.unsettled).toBeUndefined();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('a read-back that never answers after a close was sent: unknown, sent once', async () => {
        let reads = 0;
        m.positions.mockImplementation((a: Account) => a !== F ? Promise.resolve([]) : reads++ ? hung() : Promise.resolve(held()));
        const r = await within(30_000, executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional }));
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(r!.remaining).toMatchObject([{ code: 'TXFJ6', unconfirmed: true }]);
        expect(r!.unsettled).toMatchObject([{ code: 'TXFJ6', account: { account_id: 'f1' } }]);
    });

    it('a cancel verifies with bounded reads', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(m.cancelOpts).toMatchObject({ readTimeoutMs: 15_000 });
    });

    it.each(['report', 'read-back', 'none', 'another product'])('an ordinary cancel, partial fill seen by %s: waits before the position is read', async how => {
        const sleep = vi.fn(noWait);
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockImplementation(async () => {
            if (how === 'report' || how === 'another product') {
                const body = { ...F, code: how === 'report' ? 'TXFJ6' : 'MXFJ6', trade_id: 'w1', exchange_seq: '9', quantity: 1, action: 'Buy' };
                m.listeners.forEach(f => f(normalizeOrderEvent({ state: 'FuturesDeal', data: { FuturesDeal: body } })!));
            }
            return [{ status: 'fulfilled', value: { status: { status: 'Cancelled', deal_quantity: how === 'read-back' ? 1 : 0 } } }];
        });
        m.positions.mockImplementation(async (a: Account) => a === F ? held() : []);
        await executeFlatten({ type: 'all' }, { sleep, stopConditional });
        const waited = how === 'report' || how === 'read-back';
        expect(sleep.mock.calls[0]).toEqual(waited ? [2000] : [1500]);
        const read = m.positions.mock.calls.findIndex(([a]) => a === F);
        if (waited) expect(sleep.mock.invocationCallOrder[0]).toBeLessThan(m.positions.mock.invocationCallOrder[read]!);
    });

    it.each(['missing', 'cannot trade'])('account %s: says nothing was closed, the conditional orders stay', async how => {
        m.accounts = how === 'missing' ? [F] : [F, { ...S, signed: false }];
        const r = await executeFlatten(stock, { sleep: noWait, stopConditional });
        expect(r.skipped.join()).toContain('沒有刪單也沒有平倉');
        expect(stopConditional).not.toHaveBeenCalled();
        expect(m.order).toEqual([]);
    });

    it('全部帳戶 with one account that cannot trade: the others are closed, its conditional orders stay and it is named', async () => {
        const other = { account_type: 'S' as const, broker_id: 'bs', account_id: 'gone' };
        m.accounts = [F, { ...S, signed: false }];
        m.positions.mockImplementation(async (a: Account) => a === F ? held() : []);
        const kept: boolean[] = [];
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: async canClose => {
            kept.push(...[F, S, other].map(a => !canClose(a as typeof other)));
            return { stopped: 1, failed: [] };
        } });
        expect(kept).toEqual([false, true, true]);
        expect(r.sent.map(s => s.code)).toEqual(['TXFJ6']);
        expect(r.noTrade).toHaveLength(2); // the one listed, and one no longer listed whose order was kept
        expect(r.noTrade!.join()).toContain('s1');
        expect(r.noTrade!.join()).toContain('gone');
        expect(r.noTrade!.join()).toContain('條件單保留');
    });

    it('此商品 names only an account of its own market; it is named when the run stops early too', async () => {
        m.accounts = [F, { ...S, signed: false }];
        const run = (codes: string[]) => executeFlatten({ type: 'code', codes, account: null }, { sleep: noWait, stopConditional: async () => ({ stopped: 0, failed: ['x'] }) });
        expect((await run(['TXFJ6'])).noTrade).toBeUndefined();
        expect((await run(['2330'])).noTrade).toHaveLength(1);
    });

    it('an account that stops being tradable midway is reported; one that starts to is left alone', async () => {
        const T = { ...F, account_id: 'f2', signed: false };
        m.accounts = [F, S, T];
        m.positions.mockImplementation(async (a: Account) => a.account_type === 'F' ? held() : []);
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: async () => {
            m.accounts = [F, { ...S, signed: false }, { ...T, signed: true }];
            return { stopped: 1, failed: [] };
        } });
        expect(r.sent.map(s => s.account.account_id)).toEqual(['f1']);
        expect(r.skipped.join()).toContain('s1');
        expect(r.noTrade).toHaveLength(1);
        expect(r.noTrade![0]).toContain('f2');
    });

    it('account gone while the conditional orders were stopped: says nothing was closed', async () => {
        const r = await executeFlatten(stock, { sleep: noWait, stopConditional: async () => { m.accounts = [F]; return { stopped: 1, failed: [] }; } });
        expect(r).toMatchObject({ stopped: 1, sent: [] });
        expect(r.skipped.join()).toContain('沒有刪單也沒有平倉');
        expect(m.order).toEqual([]);
    });

    /** as placeQuickOrder: the last check runs at dispatch, a refusal is "not started" */
    const dispatch = (sent: number[], before: (q: number) => void) => m.place.mockImplementation(async (_c, _a, _p, q, opts) => {
        before(q);
        try { opts.beforeSend?.(); } catch (e) { throw Object.assign(e as Error, { mutationNotStarted: true }); }
        sent.push(q);
    });

    it('stocks: the market closed between the whole lots and the odd lot: the odd lot is not sent, the rest is read back', async () => {
        let closed = false;
        const sent: number[] = [];
        dispatch(sent, q => { if (q === 300) closed = true; });
        let reads = 0;
        m.positions.mockImplementation(async () => [{ id: 1, code: '2330', direction: 'Buy', quantity: reads++ < 2 ? 2300 : 300, cond: 'Cash' }]);
        const r = await executeFlatten(stock, { sleep: noWait, stopConditional, closed: () => closed });
        expect(sent).toEqual([2]);
        expect(r.sent).toMatchObject([{ code: '2330', quantity: 2000 }]);
        expect(r.notSent.join()).toContain('2330 零股：未送出（已過收盤）');
        expect(r.remaining).toMatchObject([{ code: '2330', quantity: 300 }]);
        expect(r.unsettled).toBeUndefined();
    });

    it('stocks: the market closed right before the whole lots: nothing is sent', async () => {
        let closed = false;
        const sent: number[] = [];
        dispatch(sent, () => { closed = true; });
        m.positions.mockResolvedValue([{ id: 1, code: '2330', direction: 'Buy', quantity: 2300, cond: 'Cash' }]);
        const r = await executeFlatten(stock, { sleep: noWait, stopConditional, closed: () => closed });
        expect(sent).toEqual([]);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(r).toMatchObject({ sent: [], remaining: [] });
        expect(r.notSent.join()).toContain('2330：未送出（已過收盤）');
    });
});

describe('#653 stock orders that fill while they are cancelled', () => {
    const scope = { type: 'account' as const, account: { account_type: 'S' as const, broker_id: 'bs', account_id: 's1' } };
    const stopConditional = async () => ({ stopped: 0, failed: [] as string[] });
    let clock = 0;
    /** waiting moves the clock, so the time limits run without real waits */
    const sleep = vi.fn(async (ms: number) => { clock += ms; });
    const lots = (quantity: number, status = {}, order = {}) => ({ contract: { code: '2330', security_type: 'STK' },
        order: { id: 's', account: S, action: 'Sell', quantity, order_lot: 'Common', order_cond: 'Cash', ...order },
        status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0, deals: [], ...status } }) as unknown as Trade;
    const shares = (quantity: number) => quantity ? [pos({ code: '2330', account: S, quantity, cond: 'Cash' } as never)] : [];
    /** the positions each read answers; the last one stays */
    const positions = (...reads: number[]) => {
        let i = 0;
        m.positions.mockImplementation(async () => shares(reads[Math.min(i++, reads.length - 1)]!));
    };
    const answered = (row: unknown) => m.cancel.mockResolvedValue([{ status: 'fulfilled', value: row }]);
    const refused = (reason: unknown) => m.cancel.mockResolvedValue([{ status: 'rejected', reason }]);
    const unconfirmed = Object.assign(new Error('未確認'), { code: 'CANCEL_UNCONFIRMED' });
    const deal = (seq: string, quantity: number, over = {}) => {
        const report = normalizeOrderEvent({ state: 'StockDeal', data: { StockDeal: { broker_id: 'bs', account_id: 's1', trade_id: 's', exchange_seq: seq,
            code: '2330', action: 'Sell', quantity, price: 100, order_lot: 'Common', order_cond: 'Cash', ...over } } })!;
        m.listeners.forEach(f => f(report));
    };
    const run = () => executeFlatten(scope, { sleep, stopConditional });
    const placed = () => m.place.mock.calls.map(c => [c[1], c[3], c[4].orderLot ?? 'Common']);
    const said = (r: { skipped: string[]; notSent: string[] }) => plainText([...r.skipped, ...r.notSent].join('；'));
    beforeEach(() => {
        clock = 1_789_956_800_000; // 10:13 in Taipei
        vi.spyOn(Date, 'now').mockImplementation(() => clock);
        vi.spyOn(performance, 'now').mockImplementation(() => clock);
        noteExchangeTime(clock); // a tick
        sleep.mockClear();
        m.trades.mockResolvedValue([lots(5)]);
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('3 of 5 filled, the position still shows 5: waits, then sells the 2 left', async () => {
        answered(lots(5, { status: 'Cancelled', deal_quantity: 3, cancel_quantity: 2 }));
        positions(5000, 5000, 2000);
        const r = await run();
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
        expect(sleep.mock.calls.slice(0, 2)).toEqual([[2000], [1000]]);
        expect(r).toMatchObject({ cancelled: 1, cancelFailed: [], notSent: [] });
    });

    it('the position never shows the fills: never more than held less what filled, and said so', async () => {
        answered(lots(5, { status: 'Cancelled', deal_quantity: 3, cancel_quantity: 2 }));
        positions(5000);
        const r = await run();
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
        expect(said(r)).toContain('只平倉 2 張');
    });

    it.each([['the cancel', 0, 8], ['a wait for the position', 3, 5]])('2 lots sold on another device during %s, the position stays behind: not sold again', async (_name, own, left) => {
        const mine = lots(5, { status: 'Cancelled', deal_quantity: own, cancel_quantity: 5 - own });
        const other = lots(2, { status: 'Filled', deal_quantity: 2 }, { id: 'z', seqno: 'z', ordno: 'z' });
        let rows = [lots(5)];
        m.trades.mockImplementation(async () => rows);
        const sold = () => { rows = [mine, other]; deal('9', 2, { trade_id: 'z' }); };
        m.cancel.mockImplementation(async () => {
            rows = [mine];
            if (!own) sold();
            return [{ status: 'fulfilled', value: mine }];
        });
        sleep.mockImplementation(async ms => { clock += ms; if (own && ms === 1000 && rows.length === 1) sold(); });
        positions(10_000);
        const r = await run();
        expect(placed()).toEqual([['Sell', left, 'Common']]);
        expect(said(r)).toContain(`只平倉 ${left} 張`);
    });

    it('slow answers: waits about 10 s in all for the position, not one round after another', async () => {
        answered(lots(5, { status: 'Cancelled', deal_quantity: 3, cancel_quantity: 2 }));
        m.positions.mockImplementation(async () => { clock += 4000; return shares(5000); });
        await run();
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
        const sold = m.place.mock.invocationCallOrder[0]!;
        expect(sleep.mock.calls.filter(([ms], i) => ms === 1000 && sleep.mock.invocationCallOrder[i]! < sold)).toHaveLength(2);
    });

    it('fills known only from reports count too, once each', async () => {
        m.cancel.mockImplementation(async () => {
            deal('1', 2); deal('1', 2); deal('2', 1);
            deal('3', 1, { trade_id: 'other' }); deal('4', 1, { account_id: 's2' }); // not of this order
            return [{ status: 'fulfilled', value: lots(5, { status: 'Cancelled', cancel_quantity: 2 }) }];
        });
        positions(5000);
        await run();
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
        expect(m.listeners.size).toBe(0);
    });

    it('fills already listed before the cancel are not subtracted again', async () => {
        m.trades.mockResolvedValue([lots(5, { status: 'PartFilled', deal_quantity: 3, deals: [{ seq: '1', quantity: 3, ts: clock / 1000 + 10 }] })]);
        noteStockRead(S, shares(5000), clock); // read before that fill
        clock += 20_000;
        m.cancel.mockImplementation(async () => {
            deal('1', 3); // its report comes late
            return [{ status: 'fulfilled', value: lots(5, { status: 'Cancelled', deal_quantity: 3, cancel_quantity: 2 }) }];
        });
        positions(2000);
        await run();
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
        expect(sleep).not.toHaveBeenCalledWith(2000);
    });

    it.each(['read back', 'refused, then read', 'reported'])('filled in full (%s): waits and closes the rest instead of leaving it', async how => {
        const row = lots(5, { status: 'Filled', deal_quantity: 5 });
        if (how === 'read back') answered(row);
        else if (how === 'reported') m.cancel.mockImplementation(async () => { deal('1', 5); return [{ status: 'rejected', reason: unconfirmed }]; });
        else { refused(new Error('無原委託內容')); m.trades.mockResolvedValueOnce([lots(5)]).mockResolvedValueOnce([lots(5)]).mockResolvedValue([row]); }
        positions(10000, 10000, 5000);
        const r = await run();
        expect(placed()).toEqual([['Sell', 5, 'Common']]);
        expect(sleep.mock.calls[0]).toEqual([2000]);
        expect(r).toMatchObject({ cancelled: 0, gone: 1, cancelFailed: [], notSent: [] });
    });

    it('filled in part, the rest cancelled, its status says Filled (simulation): counted as cancelled', async () => {
        answered(lots(5, { status: 'Filled', deal_quantity: 3, cancel_quantity: 2 }));
        positions(5000, 2000);
        const r = await run();
        expect(r.cancelled).toBe(1);
        expect(r.gone).toBeUndefined();
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
    });

    it('all sold by the order itself: nothing more is sold though the position lags', async () => {
        answered(lots(5, { status: 'Filled', deal_quantity: 5 }));
        positions(5000);
        await run();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('a resting buy that filled is closed too; odd lots count as shares', async () => {
        m.trades.mockResolvedValue([lots(300, {}, { action: 'Buy', order_lot: 'IntradayOdd' })]);
        answered(lots(300, { status: 'Cancelled', deal_quantity: 200, cancel_quantity: 100 }, { action: 'Buy', order_lot: 'IntradayOdd' }));
        positions(1000, 1000, 1200);
        await run();
        expect(placed()).toEqual([['Sell', 1, 'Common'], ['Sell', 200, 'IntradayOdd']]);
    });

    it.each([[0, [], 200], [1000, [['Sell', 1, 'Common']], 200]])('a resting buy filled but the position never shows it (held %s): said, not silent', async (held, closes, missing) => {
        const odd = { action: 'Buy', order_lot: 'IntradayOdd' };
        m.trades.mockResolvedValue([lots(300, {}, odd)]);
        answered(lots(300, { status: 'Cancelled', deal_quantity: 200, cancel_quantity: 100 }, odd));
        positions(held);
        const r = await run();
        expect(placed()).toEqual(closes);
        expect(said(r)).toContain(`可能還有 ${missing} 股還沒出現在持倉，未平倉`);
    });

    it('still working, or unknown: its product is not closed', async () => {
        for (const reason of [unconfirmed, new Error('非委託時間')]) {
            m.place.mockClear();
            refused(reason);
            positions(5000);
            const r = await run();
            expect(m.place).not.toHaveBeenCalled();
            expect(r.cancelFailed).toHaveLength(1);
        }
    });

    it('filled meanwhile but the shares held before were not read: only what cannot have been sold is closed', async () => {
        answered(lots(5, { status: 'Cancelled', deal_quantity: 3, cancel_quantity: 2 }));
        m.positions.mockRejectedValueOnce(new Error('down')).mockResolvedValue(shares(5000));
        const r = await run();
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
        expect(said(r)).toContain('只平倉 2 張');
        expect(r.remaining).toMatchObject([{ code: '2330' }]); // 再平倉 is offered
    });

    it('cancelled, though its status still says Submitted (simulation): closed', async () => {
        answered(lots(5, { status: 'Submitted', cancel_quantity: 5 }));
        positions(5000);
        expect(await run()).toMatchObject({ cancelled: 1, cancelFailed: [] });
        expect(placed()).toEqual([['Sell', 5, 'Common']]);
    });

    describe('3 of 5 filled just before 全平', () => {
        const partly = (ago: number) => lots(5, { status: 'PartFilled', deal_quantity: 3, deals: [{ seq: '1', quantity: 3, ts: (Date.now() - ago) / 1000 }] });
        beforeEach(() => {
            m.trades.mockImplementation(async () => [partly(500)]);
            answered(lots(5, { status: 'Cancelled', deal_quantity: 3, cancel_quantity: 2 }));
        });

        /** `held` shares were read `ago` ms before, nothing filled yet */
        const previewed = async (held: number, ago = 20_000) => {
            const now = clock;
            clock = now - ago;
            m.trades.mockImplementation(async () => [lots(5)]);
            positions(held);
            await loadFlattenPreview(scope);
            clock = now;
            m.trades.mockImplementation(async () => [partly(500)]);
        };

        it('no earlier read, the position shows it late: 2 are sold on the read that may lack it, none on the one that may still', async () => {
            positions(5000, 5000, 2000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
            m.place.mockClear();
            resetStockHoldings();
            positions(5000, 2000); // sold elsewhere too, for all that is known
            const r = await run();
            expect(m.place).not.toHaveBeenCalled();
            expect(r.remaining).toMatchObject([{ code: '2330', quantity: 2000, doubt: { over: 2000 } }]);
        });

        it.each([[8000, 5], [5000, 2], [4000, 1]])('an earlier read saw %s and the position has the fill: all of it is closed at once, in one order', async (held, sold) => {
            await previewed(held);
            positions(held - 3000);
            const at = clock;
            let placedAt = 0;
            m.place.mockImplementation(async () => { placedAt = clock; return {}; });
            const r = await run();
            expect(placed()).toEqual([['Sell', sold, 'Common']]);
            expect(placedAt).toBe(at);
            expect(said(r)).toBe('');
        });

        it('bought a moment before too: counted from the read before both', async () => {
            await previewed(0, 30_000);
            const bought = lots(10, { status: 'Filled', deal_quantity: 10, deals: [{ seq: 'b', quantity: 10, ts: clock / 1000 - 25 }] }, { id: 'b', action: 'Buy' });
            m.trades.mockImplementation(async () => [bought, partly(500)]);
            positions(7000);
            await run();
            expect(placed()).toEqual([['Sell', 7, 'Common']]);
        });

        it('bought and sold a moment before, no earlier read: the two never cancel out', async () => {
            const bought = lots(3, { status: 'Filled', deal_quantity: 3, deals: [{ seq: 'b', quantity: 3, ts: clock / 1000 - 20 }] }, { id: 'b', action: 'Buy' });
            m.trades.mockImplementation(async () => [bought, partly(500)]);
            positions(5000); // it may have the buy and not the sell yet: 2 left
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        it('an earlier read saw 5 and the position never moves: only the 2 left', async () => {
            await previewed(5000);
            positions(5000);
            const r = await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
            expect(r.remaining).toMatchObject([{ code: '2330', quantity: 5000 }]); // still shown: said
        });

        it('a change nobody reported since the earlier read (sold elsewhere): the smaller of the two numbers', async () => {
            await previewed(9000); // 6 expected
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', 5, 'Common']]);
        });

        it('an earlier read is not used: another day', async () => {
            await previewed(8000, 23 * 3600_000);
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        // 8 with the fill or without it: 5 or more are left either way
        it.each([8000, 6000, 5000])('the fill may be in the earlier read of %s already: closed is what is certain', async early => {
            await previewed(early);
            const row = partly(21_000);
            m.trades.mockImplementation(async () => [row]);
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        it('a fill without its detail: the same', async () => {
            await previewed(6000);
            m.trades.mockImplementation(async () => [lots(5, { status: 'PartFilled', deal_quantity: 3 })]);
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        it('no earlier read: the 2 left for certain go at once, the rest is asked with how many could be too many', async () => {
            const at = clock, row = partly(500);
            m.trades.mockImplementation(async () => [row]);
            positions(5000);
            let placedAt = 0;
            m.place.mockImplementation(async () => { placedAt = clock; return {}; });
            const r = await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
            expect(placedAt).toBe(at);
            expect(said(r)).toContain('只平倉 2 張');
            expect(r.remaining).toMatchObject([{ code: '2330', quantity: 5000, doubt: { over: 3000 } }]);
        });

        it('nothing is sure: nothing is sold, nor by the next press; only the confirmed quantity goes', async () => {
            const row = partly(500);
            m.trades.mockImplementation(async () => [row]);
            positions(2000);
            const r = await run();
            expect(m.place).not.toHaveBeenCalled();
            expect(r.remaining).toMatchObject([{ code: '2330', quantity: 2000, doubt: { over: 2000 } }]);
            clock += 10_000;
            await run();
            expect(m.place).not.toHaveBeenCalled();
            // more is shown than what was confirmed
            positions(3000);
            await executeFlatten(scope, { sleep, stopConditional, confirmed: r.remaining });
            expect(m.place).not.toHaveBeenCalled();
            positions(2000);
            await executeFlatten(scope, { sleep, stopConditional, confirmed: r.remaining });
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        it('a fill since the confirmation: asked again', async () => {
            const row = partly(500);
            m.trades.mockImplementation(async () => [row]);
            positions(2000);
            const r = await run();
            const other = lots(1, { status: 'Filled', deal_quantity: 1, deals: [{ seq: 'o', quantity: 1, ts: clock / 1000 }] }, { id: 'o' });
            m.trades.mockImplementation(async () => [row, other]);
            await executeFlatten(scope, { sleep, stopConditional, confirmed: r.remaining });
            expect(m.place).not.toHaveBeenCalled();
        });

        /** the account shows `held` at `ago` ms before now */
        const readAt = (ago: number, held: number) => {
            const now = clock;
            clock = now - ago;
            noteStockRead(S, shares(held), clock);
            clock = now;
        };

        it('no read from before it: shown once it is over a minute old and two reads 5 s apart after that agree', async () => {
            const row = partly(70_000);
            m.trades.mockImplementation(async () => [row]);
            readAt(6000, 2000);
            positions(2000);
            const r = await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
            expect(said(r)).toBe('');
        });

        it('only the second of the two reads is missing: it is taken first', async () => {
            const row = partly(70_000), at = clock;
            m.trades.mockImplementation(async () => [row]);
            positions(2000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
            expect(clock - at).toBeLessThan(20_000);
        });

        it('no exchange time heard of: a fill counts as new from when it is first listed, whatever the clocks say', async () => {
            resetStockHoldings();
            const row = lots(5, { status: 'PartFilled', deal_quantity: 3, deals: [{ seq: 'unheard', quantity: 3, ts: clock / 1000 - 3600 }] });
            m.trades.mockImplementation(async () => [row]);
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
            m.place.mockClear();
            clock += 62_000;
            await run();
            expect(placed()).toEqual([['Sell', 5, 'Common']]);
        });

        it.each([['under a minute old', 50_000, [[6000, 2000], [0, 2000]]], ['the reads differ', 400_000, [[60_000, 2000], [6000, 3000]]]])('no read from before it, %s: still in doubt', async (_why, ago, reads) => {
            const row = partly(ago as number);
            for (const [t, held] of reads as number[][]) readAt(t!, held!);
            expect(heldByFills(S, '2330', [row])).toMatchObject({ certain: false });
        });

        it.each([400_000, 3_600_000])('an old answer comes again %s ms after the fill: still only what is left', async ago => {
            const row = partly(ago);
            m.trades.mockImplementation(async () => [row]);
            readAt(ago + 20_000, 5000);
            readAt(12_000, 2000);
            readAt(6000, 2000);
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        it('one starting point: a read that still misses a fill is never a new one', async () => {
            // held 5, 2 sold, read still 5, then 1 sold: 2 are left, not 4
            readAt(30_000, 5000);
            readAt(5000, 5000);
            const row = lots(5, { status: 'PartFilled', deal_quantity: 3, deals: [{ seq: '1', quantity: 2, ts: clock / 1000 - 10 }, { seq: '2', quantity: 1, ts: clock / 1000 - 1 }] });
            m.trades.mockImplementation(async () => [row]);
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        it.each([[10_000, [7]], [7000, [7]]])('held 10 before, 3 sold, 2 resting and cancelled, read %s: 7 at once', async (read, sold) => {
            readAt(20_000, 10_000);
            positions(read);
            await run();
            expect(placed()).toEqual(sold.map(n => ['Sell', n, 'Common']));
        });

        it('odd lots count as shares, and a margin order beside it is left out', async () => {
            readAt(20_000, 1500);
            readAt(0, 1500);
            const deals = [{ seq: '1', quantity: 300, ts: clock / 1000 - 1 }];
            const odd = lots(300, { status: 'Filled', deal_quantity: 300, deals }, { order_lot: 'IntradayOdd' });
            const margin = lots(1, { status: 'Filled', deal_quantity: 1, deals: [{ seq: 'm', quantity: 1, ts: clock / 1000 - 1 }] }, { id: 'm', order_cond: 'MarginTrading' });
            expect(heldByFills(S, '2330', [odd, margin])).toMatchObject({ shown: 1500, total: 1200, sure: 1200, certain: true });
        });

        it('the listing cannot be read again: only the sure part', async () => {
            m.trades.mockResolvedValueOnce([partly(500)]).mockResolvedValueOnce([partly(500)]).mockRejectedValue(new Error('down'));
            positions(5000);
            const r = await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
            expect(said(r)).toContain('請核對持倉後再平倉');
        });

        it.each([[false, 1], [true, 4]])('another order fills meanwhile (an earlier read: %s): its shares are not sold twice', async (early, sold) => {
            if (early) await previewed(8000);
            const other = lots(1, { status: 'Filled', deal_quantity: 1, deals: [{ seq: 'o', quantity: 1, ts: clock / 1000 + 1 }] }, { id: 'o' });
            const row = partly(500);
            m.trades.mockResolvedValueOnce([row]).mockResolvedValueOnce([row]).mockImplementation(async () => [row, other]);
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', sold, 'Common']]);
        });

        it('fills while it is cancelled too: never more than is left, though the position shows more', async () => {
            await previewed(11_000);
            answered(lots(5, { status: 'Cancelled', deal_quantity: 4, cancel_quantity: 1 }));
            positions(8000);
            await run();
            expect(placed()).toEqual([['Sell', 7, 'Common']]);
        });

        it('a slow second listing does not make the fill old', async () => {
            const row = partly(500);
            m.trades.mockResolvedValueOnce([row]).mockImplementationOnce(async () => { clock += 20_000; return [row]; }).mockImplementation(async () => [row]);
            positions(5000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        it('the order is over already: the same', async () => {
            const row = lots(3, { status: 'Filled', deal_quantity: 3, deals: [{ seq: '1', quantity: 3, ts: clock / 1000 }] });
            m.trades.mockImplementation(async () => [row]);
            positions(5000);
            await run();
            expect(m.cancel).not.toHaveBeenCalled();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
        });

        it('a buy that filled just before: read again a little, then what is shown is closed', async () => {
            await previewed(0);
            const row = lots(3, { status: 'Filled', deal_quantity: 3, deals: [{ seq: '1', quantity: 3, ts: clock / 1000 }] }, { action: 'Buy' });
            m.trades.mockImplementation(async () => [row]);
            positions(0, 0, 3000);
            const r = await run();
            expect(placed()).toEqual([['Sell', 3, 'Common']]);
            expect(said(r)).toBe('');
        });

        it('a margin row beside it stays with the user, without a wait', async () => {
            m.positions.mockResolvedValue([...shares(5000), pos({ code: '2330', account: S, quantity: 1000, cond: 'MarginTrading' } as never)]);
            await run();
            expect(m.place).not.toHaveBeenCalled();
            expect(sleep).not.toHaveBeenCalledWith(1000);
        });

        it('long shown: the position is taken as it is, no wait', async () => {
            const row = partly(400_000);
            m.trades.mockImplementation(async () => [row]);
            readAt(6000, 2000);
            positions(2000);
            await run();
            expect(placed()).toEqual([['Sell', 2, 'Common']]);
            expect(sleep).not.toHaveBeenCalledWith(2000);
        });
    });

    it.each([[[2000], []], [[5000], [['Sell', 2, 'Common']]], [[5000, 5000, 5000, 5000, 2000], [['Sell', 2, 'Common']]]])('a fill between the listing and the position read, positions %s: counted once, never sold on a guess', async (reads, closes) => {
        const old = { seq: '1', quantity: 3, ts: Date.now() / 1000 - 60 }; // its own time is not trusted
        m.trades.mockResolvedValueOnce([lots(5)]).mockImplementation(async () => [lots(5, { status: 'PartFilled', deal_quantity: 3, deals: [old] })]);
        answered(lots(5, { status: 'Cancelled', deal_quantity: 3, cancel_quantity: 2 }));
        positions(...reads);
        const r = await run();
        expect(placed()).toEqual(closes);
        expect(said(r)).toContain('請核對持倉後再平倉');
    });

    it('a fill reported only after the cancel was answered still counts', async () => {
        answered(lots(5, { status: 'Cancelled', deal_quantity: 2, cancel_quantity: 2 }));
        sleep.mockImplementationOnce(async ms => { clock += ms; deal('1', 3); });
        positions(5000);
        await run();
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
    });

    it('nothing filled: no wait before the close', async () => {
        answered(lots(5, { status: 'Cancelled', cancel_quantity: 5 }));
        positions(5000);
        await run();
        expect(placed()).toEqual([['Sell', 5, 'Common']]);
        expect(m.order.indexOf('place:2330')).toBeGreaterThan(-1);
        expect(sleep).not.toHaveBeenCalledWith(2000);
    });
});

describe('再平倉 of a quantity in doubt says what would happen', () => {
    it.each([
        ['Sell', 3000, 3000, '再平倉會送出 3 張；如果還沒更新，這張委託可能整張被退回，不會平倉'],
        ['Buy', 3000, 3000, '再平倉會送出 3 張；如果還沒更新，可能多買最多 3 張'],
        ['Sell', 5000, 3000, '再平倉會先送確定的 2 張，其餘再確認一次'],
    ] as const)('%s %s, %s in doubt', (action, quantity, over, says) => {
        expect(plainText(doubtText({ market: 'stock', action, quantity, doubt: { over } }, true))).toContain(says);
    });

    it.each([
        ['Sell', 3000, '現在按再平倉不會送出'],
        ['Sell', 5000, '再平倉只會送確定的 2 張，其餘不會送出'],
    ] as const)('without the confirmation: %s %s, 3000 in doubt, promises nothing', (action, quantity, says) => {
        const text = plainText(doubtText({ market: 'stock', action, quantity, doubt: { over: 3000 } }, false));
        expect(text).toContain(says);
        expect(text).not.toMatch(/再平倉會|再確認/);
    });
});

describe('a stock order deleted after a partial fill is listed as Filled', () => {
    const scope = { type: 'code' as const, codes: ['2330'], account: null };
    type Counts = { dealt: number; cancelled: number };
    let slept = 0;
    const sleep = vi.fn(async (ms: number) => { slept += ms; });
    const fills = (quantity: number, age: number) => quantity ? [{ seq: '1', quantity, price: 1000, ts: Date.now() / 1000 - age }] : [];
    const row = (quantity: number, status: string, c: Counts, order = {}, age = 60) => ({ contract: { code: '2330', security_type: 'STK' },
        order: { id: 's', ordno: 'X0001', account: S, quantity, action: 'Buy', order_lot: 'Common', ...order },
        status: { status, deal_quantity: c.dealt, cancel_quantity: c.cancelled, deals: fills(c.dealt, age) } });
    /** listed before the delete, then its read-back */
    const setup = (quantity: number, before: Counts, after: Counts, order = {}, over = {}) => {
        const listed = row(quantity, before.dealt ? 'PartFilled' : 'Submitted', before, order);
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [listed] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: row(quantity, 'Filled', after, { ...order, ...over }) }]);
    };
    /** shares the position shows, `ms` after the cancels */
    const hold = (shares: (ms: number) => number) => m.positions.mockImplementation(async (a: Account) => {
        const quantity = shares(slept);
        return a.account_id === 's1' && quantity ? [{ id: 1, code: '2330', direction: 'Buy', quantity, cond: 'Cash' }] : [];
    });
    const run = (over = {}) => executeFlatten(scope, { sleep, stopConditional: async () => ({ stopped: 0, failed: [] }), ...over });
    const placed = () => m.place.mock.calls.map(([, action, , quantity, o]) => [action, quantity, o.orderLot ?? 'Common']);
    beforeEach(() => { slept = 0; sleep.mockClear(); });

    it('3 lots, 1 dealt a while ago, the rest deleted: the lot held is closed at once', async () => {
        setup(3, { dealt: 1, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        hold(() => 1000);
        expect(await run()).toMatchObject({ cancelled: 1, cancelFailed: [], notSent: [] });
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
        expect(sleep.mock.calls.filter(([ms]) => ms === 1000)).toEqual([]);
    });

    it.each(['Filled', 'Cancelled'])('nothing held, a buy fills during the delete (listed as %s), the position shows it after 5 s: closed', async status => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: row(3, status, { dealt: 1, cancelled: 2 }) }]);
        hold(ms => ms >= 5000 ? 1000 : 0);
        expect(await run()).toMatchObject({ notSent: [] });
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
    });

    it('the same, never shown: told, never as nothing to close', async () => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        hold(() => 0);
        const r = await run();
        expect(m.place).not.toHaveBeenCalled();
        expect(slept).toBeGreaterThanOrEqual(6000);
        expect(slept).toBeLessThan(9000);
        expect(r.notSent.map(plainText)).toEqual(['2330：可能還有 1000 股還沒出現在持倉，未平倉；請核對持倉']);
        expect(r.remaining).toMatchObject([{ code: '2330', action: 'Sell', quantity: 1000, unconfirmed: true }]);
    });

    it.each([['after 5 s', 5000, []], ['never', Infinity, ['2330：無法確認持倉已扣掉剛才的成交，只平倉 1 張；請核對持倉後再平倉']]])(
        '3 lots held, 2 sold during the delete, shown %s: only the lot left is sold', async (_name, at, told) => {
            setup(3, { dealt: 0, cancelled: 0 }, { dealt: 2, cancelled: 1 }, { action: 'Sell' });
            hold(ms => ms >= at ? 1000 : 3000);
            expect((await run()).skipped.map(plainText)).toEqual(told);
            expect(placed()).toEqual([['Sell', 1, 'Common']]);
        });

    it('the shares held before are not known: what was just sold is not sold again', async () => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 2, cancelled: 1 }, { action: 'Sell' });
        hold(() => 3000);
        m.positions.mockRejectedValueOnce(new Error('timeout'));
        expect((await run()).remaining).toMatchObject([{ code: '2330' }]);
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
    });

    it.each([['after 5 s', 5000], ['never', Infinity]])('the shares held before are not known, a buy fills during the delete, shown %s', async (_name, at) => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        hold(ms => ms >= at ? 1000 : 0);
        m.positions.mockRejectedValueOnce(new Error('timeout'));
        const r = await run();
        expect(placed()).toEqual(at === 5000 ? [['Sell', 1, 'Common']] : []);
        expect(r.notSent.map(plainText)).toEqual(at === 5000 ? [] : ['2330：可能還有 1000 股還沒出現在持倉，未平倉；請核對持倉']);
        if (at !== 5000) expect(r.remaining).toMatchObject([{ code: '2330', quantity: 1000, unconfirmed: true }]);
    });

    it('a resting buy partly filled long ago fills during the delete and is not shown: told', async () => {
        setup(3, { dealt: 1, cancelled: 0 }, { dealt: 2, cancelled: 1 });
        hold(() => 0);
        const r = await run();
        expect(placed()).toEqual([]);
        expect(r.remaining).toMatchObject([{ code: '2330', quantity: 1000, unconfirmed: true }]);
    });

    it('the shares held before are not known and all were sold during the delete: nothing is left to list', async () => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 3, cancelled: 0 }, { action: 'Sell' });
        hold(() => 0);
        m.positions.mockRejectedValueOnce(new Error('timeout'));
        expect(await run()).toMatchObject({ notSent: [], remaining: [] });
        expect(placed()).toEqual([]);
    });

    it('sold elsewhere right before the close goes out: counted again; the whole lots of its own never stop the odd part', async () => {
        const sold = (seq: string, quantity: number) => {
            const report = normalizeOrderEvent({ state: 'StockDeal', data: { StockDeal: { broker_id: 'bs', account_id: 's1', trade_id: 'z', exchange_seq: seq,
                code: '2330', action: 'Sell', quantity, price: 100, order_lot: 'Common', order_cond: 'Cash' } } })!;
            m.listeners.forEach(f => f(report));
        };
        let held = 3500;
        const sent: number[] = [];
        const done = row(1, 'Filled', { dealt: 1, cancelled: 0 }, { id: 'z', action: 'Sell' }, -5);
        hold(() => held);
        await loadFlattenPreview(scope); // a read from before the sale
        m.place.mockImplementation(async (_c, _a, _p, q, opts) => {
            if (held === 3500) { held = 2500; m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [done] : []); sold('1', 1); }
            try { opts.beforeSend(); } catch (e) { throw Object.assign(e as Error, { mutationNotStarted: true }); }
            sent.push(q);
            if (q === 2) sold('own', 2);
            return {};
        });
        await run();
        expect(sent).toEqual([2, 500]);
    });

    it('a buy that ended seconds before is waited for, and told when it is not shown', async () => {
        for (const shown of [true, false]) {
            slept = 0;
            m.place.mockClear();
            const done = row(1, 'Filled', { dealt: 1, cancelled: 0 }, {}, 2);
            m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [done] : []);
            hold(ms => shown && ms >= 3000 ? 1000 : 0);
            const r = await run();
            expect(placed()).toEqual(shown ? [['Sell', 1, 'Common']] : []);
            expect(r.notSent).toHaveLength(shown ? 0 : 1);
        }
    });

    it('a buy counted from an earlier read and shown: neither waited for nor told, though the shares before the cancels are not known', async () => {
        let held = 0;
        hold(() => held);
        await loadFlattenPreview(scope); // a read from before the buy
        held = 1000;
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [row(1, 'Filled', { dealt: 1, cancelled: 0 }, {}, -5)] : []);
        m.positions.mockRejectedValueOnce(new Error('timeout'));
        let waited = 0;
        m.place.mockImplementation(async () => { waited = slept; return {}; });
        expect((await run()).notSent).toEqual([]);
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
        expect(waited).toBe(0);
    });

    it('a sale from seconds before that the position may have or not: the sure part, the rest is asked', async () => {
        const done = row(2, 'Filled', { dealt: 2, cancelled: 0 }, { action: 'Sell' }, 2);
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [done] : []);
        hold(() => 3000);
        expect((await run()).remaining).toMatchObject([{ code: '2330', doubt: { over: 2000 } }]);
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
    });

    it('a sale the first read may lack, no read from before it: the drop proves nothing (sold elsewhere too?), the user is asked', async () => {
        setup(3, { dealt: 2, cancelled: 0 }, { dealt: 2, cancelled: 1 }, { action: 'Sell' });
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [row(3, 'PartFilled', { dealt: 2, cancelled: 0 }, { action: 'Sell' }, 0)] : []);
        let reads = 0;
        hold(() => ++reads === 1 ? 3000 : 1000);
        const r = await run();
        expect(placed()).toEqual([]);
        expect(r.remaining).toMatchObject([{ code: '2330', quantity: 1000, doubt: { over: 1000 } }]);
    });

    it.each([[9, true], [12, false]])('a fill %i s old by this clock, which may be 5 s off: waited for %s', async (age, waited) => {
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [row(1, 'Filled', { dealt: 1, cancelled: 0 }, {}, age)] : []);
        hold(ms => ms >= 1000 ? 1000 : 0);
        await run();
        expect(placed()).toEqual(waited ? [['Sell', 1, 'Common']] : []);
    });

    it('an odd lot counts in shares', async () => {
        setup(500, { dealt: 0, cancelled: 0 }, { dealt: 200, cancelled: 300 }, { order_lot: 'IntradayOdd' });
        hold(ms => ms >= 5000 ? 1200 : 1000);
        expect(await run()).toMatchObject({ cancelled: 1, cancelFailed: [], notSent: [] });
        expect(placed()).toEqual([['Sell', 1, 'Common'], ['Sell', 200, 'IntradayOdd']]);
    });

    it('reduced before and the rest filled first: nothing was deleted now, what is held is closed', async () => {
        setup(3, { dealt: 0, cancelled: 1 }, { dealt: 2, cancelled: 1 });
        hold(ms => ms >= 5000 ? 2000 : 0);
        expect(await run()).toMatchObject({ cancelled: 0, gone: 1, notSent: [] });
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
    });

    it.each([
        ['counts that leave a lot open', { dealt: 1, cancelled: 1 }, {}],
        ['another order id', { dealt: 1, cancelled: 2 }, { id: 'other' }],
        ['another book number', { dealt: 1, cancelled: 2 }, { ordno: 'X0002' }],
        ['another quantity', { dealt: 1, cancelled: 2 }, { quantity: 5 }],
    ])('%s: not confirmed, nothing is closed', async (_name, after, over) => {
        setup(3, { dealt: 1, cancelled: 0 }, after, {}, over);
        hold(() => 1000);
        expect((await run()).cancelFailed).toEqual(['2330 刪單未確認']);
        expect(m.place).not.toHaveBeenCalled();
    });

    it('收盤前平倉: the market closes while it waits for the position, nothing is sent', async () => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        hold(() => 0);
        const r = await run({ closed: () => slept >= 3000 });
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('已過收盤');
    });
});

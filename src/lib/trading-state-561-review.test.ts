import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeOrderEvent, type OrderEventReport } from './order-report';
import type { TradeObservation } from './trade-observations';
import type { Account } from './types/portfolio';
import type { AccountedTrade } from './types/order';

// #561：正式環境一般連線的期權回報形狀（委託書號 5 碼、成交書號 8 碼），走完整的即時持倉與委託路徑。
const mocks = vi.hoisted(() => ({
    base: 'http://fixture.invalid',
    extraAccounts: [] as Account[],
    order: null as ((r: OrderEventReport) => void) | null,
    response: null as ((value: TradeObservation) => void) | null,
    mutation: null as ((event: unknown) => void) | null,
    cached: vi.fn(), positions: vi.fn(), trades: vi.fn(), health: vi.fn(),
    account: { account_type: 'F', broker_id: 'fixture', account_id: 'a', person_id: 'fixture', signed: true, username: 'fixture' },
}));
vi.mock('./account-store', () => ({ useAccounts: () => ({ accounts: [mocks.account, ...mocks.extraAccounts], selectedStock: null, selectedFutures: mocks.account }), getAccountState: () => ({ accounts: [mocks.account, ...mocks.extraAccounts], loaded: true }), refreshAccounts: vi.fn(), subscribeAccounts: () => () => undefined }));
vi.mock('./runtime', () => ({ getApiBase: () => mocks.base, isTauri: false }));
vi.mock('./boot', () => ({ subscribeTradeReports: vi.fn(async () => undefined) }));
vi.mock('./trade-mutations', () => ({ onTradeMutation: (cb: typeof mocks.mutation) => { mocks.mutation = cb; return vi.fn(); } }));
vi.mock('./trade-observations', () => ({ onTradeResponse: (cb: typeof mocks.response) => { mocks.response = cb; return vi.fn(); } }));
vi.mock('./contracts-cache', () => ({ ensureContract: vi.fn(async (code: string) => ({ code })), getCachedContract: mocks.cached }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => vi.fn() }));
vi.mock('./shioaji', () => ({ fetchPositions: mocks.positions, fetchTrades: mocks.trades, fetchAccountBalance: vi.fn(), fetchMargin: vi.fn(async () => ({})), fetchTradeCacheHealth: mocks.health }));
vi.mock('./stream', () => ({ ensureStream: vi.fn(), getStreamStatus: () => 'live', isStreamOwner: () => false,
    onOrderEvent: (cb: typeof mocks.order) => { mocks.order = cb; return vi.fn(); },
    onAnyTick: () => vi.fn(), onOddLotTick: () => vi.fn(), onAnyBidAsk: () => vi.fn(), subscribeStatusStore: () => vi.fn(),
}));

const epoch = 1789200000;
type Fields = Record<string, unknown>;
const TXF = { code: 'TXF', full_code: 'TXFI6', security_type: 'FUT' };
/** 委託回報；`f` 可蓋 order 欄位，ts 為相對秒數 */
function order(op = 'New', f: Fields = {}, { ts = 3, msg = '', code = '00', cancel = 0, contract = TXF }: { ts?: number; msg?: string; code?: string; cancel?: number; contract?: Fields } = {}) {
    return normalizeOrderEvent({ state: 'FuturesOrder', data: { FuturesOrder: {
        operation: { op_type: op, op_code: code, op_msg: msg },
        order: { account: mocks.account, id: 't', seqno: '123456', ordno: 'v000F', action: 'Buy', oc_type: 'Auto', price_type: 'LMT', order_type: 'ROD',
            quantity: op === 'Reject' ? 0 : 3, price: op === 'Reject' ? 120 : 100, ...f },
        status: { exchange_ts: epoch + ts, order_quantity: 3, cancel_quantity: cancel, modified_price: 0 },
        contract: { exchange: 'TIM', ...contract },
    } } })!;
}
const reject = (f: Fields = {}) => order('Reject', f, { msg: '超過動態價格穩定標準' });
const cancelled = (cancel: number, f: Fields = {}) => order('Cancel', f, { cancel });
const deal = (seq: string, quantity = 1, f: Fields = {}) => normalizeOrderEvent({ state: 'FuturesDeal', data: { FuturesDeal: {
    trade_id: 't', seqno: '123456', ordno: 'v000FK1Y', exchange_seq: seq, broker_id: 'fixture', account_id: 'a',
    ...TXF, action: 'Buy', price: 100, quantity, ts: epoch + 4, combo: false, subaccount: '', ...f,
} } })!;
const held = (direction: 'Buy' | 'Sell', quantity: number, price = 100, code = 'TXFI6') => ({ id: 1, code, direction, quantity, price, last_price: price, pnl: 0 });
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }

let root: ReactTestRenderer | undefined;
let store: typeof import('./trading-state');
async function emit(...reports: OrderEventReport[]) { for (const r of reports) await act(async () => { mocks.order!(r); vi.advanceTimersByTime(50); }); }
async function wait(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function refresh(scope: 'positions' | 'orders') { await wait(1500); await act(async () => { await store.refreshTradingState(scope); }); }
const view = () => store.getTradingState().positions.map(p => [p.code, p.direction, p.quantity, p.price]);
const row = () => store.getTradingState().trades[0]!;
const positions = () => store.getTradingState().queries.positions;
const orders = () => store.getTradingState().queries.orders;
/** 一列查詢結果（update_status） */
function queried(f: Fields = {}, status: Fields = {}): AccountedTrade {
    return { account: mocks.account, contract: { code: 'TXFI6', security_type: 'FUT', exchange: 'TAIFEX', target_code: '' },
        order: { id: 't', seqno: '123456', ordno: 'v000F', action: 'Buy', price: 100, quantity: 3, octype: 'Auto', account: mocks.account, ...f },
        status: { id: 't', status: 'Submitted', status_code: '0000', msg: '', order_ts: epoch, order_quantity: 3, deal_quantity: 0, cancel_quantity: 0, modified_price: 0, deals: [], ...status } } as unknown as AccountedTrade;
}

beforeEach(async () => {
    vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(epoch * 1000);
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, cb: (lock: object) => unknown) => cb({}) } });
    vi.stubGlobal('BroadcastChannel', undefined); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mocks.extraAccounts = [];
    mocks.base = 'http://fixture.invalid';
    mocks.positions.mockReset().mockResolvedValue([]);
    mocks.trades.mockReset().mockResolvedValue([]);
    mocks.health.mockReset().mockResolvedValue({ state: 'Healthy', reasons: [] });
    mocks.cached.mockReset().mockImplementation((code: string) => ({ code, multiplier: code.startsWith('TXO') ? 50 : 200 }));
    store = await import('./trading-state');
});
async function mount() {
    function Consumer() { store.useTradingState(); return null; }
    await act(async () => { root = create(createElement(Consumer)); });
}
afterEach(async () => { await act(async () => { root?.unmount(); }); root = undefined; vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('#561 production futures fills update positions directly', () => {
    const reads = () => mocks.positions.mock.calls.length;
    /** 以券商快照為起點 */
    async function baseline(rows: unknown[]) { mocks.positions.mockResolvedValue(rows); if (!root) await mount(); await refresh('positions'); }

    it('reverses an Auto order across partial fills, once each, without a query', async () => {
        await baseline([held('Buy', 1)]);
        const before = reads();
        await emit(order('New', { action: 'Sell' }));
        const first = deal('m1', 1, { action: 'Sell', price: 110 }), second = deal('m2', 2, { action: 'Sell', price: 111, ordno: 'v000FK1Z', ts: epoch + 5 });
        await emit(first, second, first, second);
        expect(view()).toEqual([['TXFI6', 'Sell', 2, 111]]);
        await wait(300);
        expect(reads()).toBe(before);
        expect(positions().needsReconcile).toBe(false);
        expect(row().status).toMatchObject({ status: 'Filled', deal_quantity: 3 });
    });
    it('closes FIFO over in-session lots', async () => {
        await baseline([]);
        await emit(order('New', { oc_type: 'New' }), deal('m1', 1, { price: 100 }), deal('m2', 2, { price: 103, ts: epoch + 5 }));
        await emit(order('New', { id: 'c', seqno: '2', ordno: 'v000G', action: 'Sell', oc_type: 'Cover' }),
            deal('m3', 2, { trade_id: 'c', seqno: '2', ordno: 'v000GK20', action: 'Sell', price: 105, ts: epoch + 6 }));
        expect(view()).toEqual([['TXFI6', 'Buy', 1, 103]]);
        expect(positions().needsReconcile).toBe(false);
    });
    it('uses the option contract and multiplier', async () => {
        await baseline([{ ...held('Sell', 2, 50, 'TXO23000V6'), last_price: 40, pnl: 1000 }]);
        const contract = { code: 'TXO', full_code: 'TXO23000V6', security_type: 'OPT' };
        await emit(order('New', { quantity: 2 }, { contract }), deal('m1', 2, { ...contract, price: 40 }));
        expect(view()).toEqual([]);
        await emit(order('New', { id: 'o', seqno: '3', ordno: 'v000H', quantity: 1 }, { contract }), deal('m2', 1, { ...contract, trade_id: 'o', seqno: '3', ordno: 'v000HK21', price: 30, ts: epoch + 7 }));
        expect(store.getTradingState().positions).toEqual([expect.objectContaining({ code: 'TXO23000V6', direction: 'Buy', quantity: 1, price: 30, pnl: 0 })]);
    });
    it('applies a fill that beats its order row once, without a query', async () => {
        await baseline([held('Buy', 1)]);
        const before = reads();
        await emit(deal('m1', 2));
        expect(view()).toEqual([['TXFI6', 'Buy', 1, 100]]);
        await emit(order(), deal('m1', 2));
        expect(view()).toEqual([['TXFI6', 'Buy', 3, 100]]);
        await wait(2000);
        expect(reads()).toBe(before);
        expect(positions().needsReconcile).toBe(false);
    });
    it.each([false, true])('a fill before the first snapshot finished is counted once (snapshot includes it: %s)', async included => {
        await mount();
        const first = deferred<unknown[]>();
        mocks.positions.mockReset().mockImplementationOnce(() => first.promise).mockResolvedValue([held('Buy', 1)]);
        await wait(1500);
        let read!: Promise<void>;
        await act(async () => { read = store.refreshTradingState('positions'); });
        await emit(order(), deal('m1'));
        await act(async () => { first.resolve(included ? [held('Buy', 1)] : []); await read; });
        await wait(300);
        await emit(deal('m1'));
        expect(view()).toEqual([['TXFI6', 'Buy', 1, 100]]);
        expect(mocks.positions).toHaveBeenCalledTimes(2);
        expect(positions().needsReconcile).toBe(false);
    });
    it.each([false, true])('a fill during a refresh is counted once after one follow-up (snapshot includes it: %s)', async included => {
        await baseline([held('Buy', 2)]);
        await emit(order(), deal('m0'));
        expect(view()).toEqual([['TXFI6', 'Buy', 3, 100]]);
        const pending = deferred<unknown[]>();
        mocks.positions.mockReset().mockImplementationOnce(() => pending.promise).mockResolvedValue([held('Buy', 4)]);
        await wait(1500);
        let read!: Promise<void>;
        await act(async () => { read = store.refreshTradingState('positions'); });
        await emit(deal('m1'));
        await act(async () => { pending.resolve([held('Buy', included ? 4 : 3)]); await read; });
        expect(view()).toEqual([['TXFI6', 'Buy', included ? 4 : 3, 100]]);
        await wait(300);
        await emit(deal('m1'), deal('m0'));
        expect(view()).toEqual([['TXFI6', 'Buy', 4, 100]]);
        expect(mocks.positions).toHaveBeenCalledTimes(2);
        expect(positions().needsReconcile).toBe(false);
    });
    it('reads once when the holding already moved between snapshots without a report', async () => {
        await baseline([held('Buy', 1)]);
        await emit(order());
        await baseline([held('Buy', 2)]);
        const before = reads();
        await emit(deal('m1'));
        expect(positions().needsReconcile).toBe(true);
        await wait(300);
        expect(view()).toEqual([['TXFI6', 'Buy', 2, 100]]);
        expect(reads()).toBe(before + 1);
    });
    it.each([
        ['both sides open under Auto', {}, {}, [held('Buy', 1), held('Sell', 1)]],
        ['DayTrade', { oc_type: 'DayTrade' }, {}, []],
        ['a combo leg', {}, { combo: true }, []],
        ['another order\'s book number', {}, { ordno: 'v000GK1Y' }, []],
    ])('keeps the last snapshot and reads once for %s', async (_name, o, d, rows) => {
        await baseline(rows);
        const before = reads();
        await emit(order('New', o), deal('m1', 1, d));
        expect(view()).toEqual(rows.map(r => [r.code, r.direction, r.quantity, r.price]));
        expect(positions().needsReconcile).toBe(true);
        await wait(300);
        expect(reads()).toBe(before + 1);
        expect(positions().needsReconcile).toBe(false);
    });
});

describe('#561 returns and cancellations settle and clear', () => {
    beforeEach(mount);
    it('a Cancel for an order this window does not know is still resolved from the cache by itself', async () => {
        await refresh('orders');
        mocks.trades.mockClear().mockResolvedValue([queried({}, { status: 'Cancelled', cancel_quantity: 3 })]);
        await emit(cancelled(3));
        expect(orders().needsReconcile).toBe(true);
        await wait(2000);
        expect(mocks.trades).toHaveBeenCalledWith('F', expect.anything(), { refresh: false });
        expect(row().status).toMatchObject({ status: 'Cancelled', cancel_quantity: 3 });
        expect(orders().needsReconcile).toBe(false);
    });
    it('a Cancel the healthy cache does not know either stops asking by itself', async () => {
        await refresh('orders');
        await emit(cancelled(3));
        await wait(2000);
        expect(orders().needsReconcile).toBe(false);
    });
    it.each([
        ['the broker read no longer lists the order', [] as AccountedTrade[]],
        ['the broker read leaves the returned lots out of cancel_quantity', [queried({}, { status: 'Cancelled', cancel_quantity: 0 })]],
        ['the broker read says the order is still working', [queried()]],
    ])('a manual refresh settles a return without a Cancel: %s', async (_name, rows) => {
        await emit(order(), reject());
        expect(row().status.status).toBe('Cancelled');
        expect(orders().needsReconcile).toBe(true);
        mocks.trades.mockResolvedValue(rows);
        await refresh('orders');
        expect(store.getTradingState().trades.map(t => t.status)).toEqual(rows.map(t => t.status));
        expect(orders().needsReconcile).toBe(false);
        await emit(order('New', { id: 'other', seqno: '9', ordno: 'v000Z' }));
        expect(orders().needsReconcile).toBe(false);
    });
    it('does not hold a Cancel of an account this app cannot represent', async () => {
        mocks.extraAccounts = [{ ...mocks.account, account_id: 'b', signed: false } as Account];
        await emit(cancelled(3, { account: { ...mocks.account, account_id: 'b' } }));
        await refresh('orders');
        expect(orders().needsReconcile).toBe(false);
    });
    it('#563 preserves both working rows and assigns the fill by book number', async () => {
        const shared = { id: '64e88605', seqno: '000000' };
        await emit(order('New', { ...shared, ordno: 'a0001' }), order('New', { ...shared, ordno: 'a0002', price: 102 }, { ts: 2 }));
        await emit(deal('D1', 1, { trade_id: shared.id, seqno: shared.seqno, ordno: 'a0002K1Y' }));
        expect(store.getTradingState().trades.map(t => [t.order.price, t.status.deal_quantity])).toEqual([[100, 0], [102, 1]]);
    });
    it('#563 a fill that beats its New waits for it while another order has the same id', async () => {
        const shared = { id: '64e88605', seqno: '000000' };
        const status = () => store.getTradingState().trades.map(t => [t.order.ordno, t.status.deal_quantity]);
        await emit(order('New', { ...shared, ordno: 'a0001' }));
        await emit(deal('D1', 1, { trade_id: shared.id, seqno: shared.seqno, ordno: 'a0002K1Y' }));
        expect(status()).toEqual([['a0001', 0]]);
        await emit(order('New', { ...shared, ordno: 'a0002' }));
        expect(status()).toEqual([['a0001', 0], ['a0002', 1]]);
        expect(orders().needsReconcile).toBe(false);
    });
    it('#563 a fill whose order never shows up does not keep reading the cache', async () => {
        const shared = { id: '64e88605', seqno: '000000' };
        mocks.trades.mockResolvedValue([queried({ ...shared, ordno: 'a0001' })]);
        await refresh('orders');
        await emit(deal('D1', 1, { trade_id: shared.id, seqno: shared.seqno, ordno: 'a0002K1Y' }));
        await wait(20_000);
        const reads = mocks.trades.mock.calls.length;
        await wait(90_000);
        expect(mocks.trades.mock.calls.length).toBe(reads);
        expect(reads).toBeLessThan(8);
        await refresh('orders');
        await wait(20_000);
        const after = mocks.trades.mock.calls.length;
        await wait(90_000);
        expect(mocks.trades.mock.calls.length).toBe(after);
    });
    it('#563 refused orders without a book number stay one row each', async () => {
        const refused = (ts: number, f: Fields = {}, over = {}) => order('New', { id: '64e88605', seqno: '000000', ordno: '00', ...f }, { ts, code: '99Q9', msg: '可委託金額不足', ...over });
        await emit(refused(3), refused(4), refused(4), refused(5, { quantity: 1 }, { contract: { ...TXF, full_code: 'TXFJ6' } }));
        expect(store.getTradingState().trades.map(t => [t.contract.code, t.order.quantity, t.status.status, t.status.order_ts]))
            .toEqual([['TXFI6', 3, 'Failed', epoch + 3], ['TXFI6', 3, 'Failed', epoch + 4], ['TXFJ6', 1, 'Failed', epoch + 5]]);
        expect(orders().needsReconcile).toBe(false);
        // a cache read of the same rows neither merges nor repeats them
        const before = store.getTradingState().trades;
        mocks.trades.mockResolvedValue(before);
        await emit(cancelled(3, { id: 'gone', seqno: '7', ordno: 'v000Q' }));
        await wait(2000);
        expect(mocks.trades).toHaveBeenLastCalledWith('F', expect.anything(), { refresh: false });
        expect(store.getTradingState().trades).toEqual(before);
    });
    it('keeps orders that share an id (seqno 000000) apart by book number', async () => {
        const shared = { id: '64e88605', seqno: '000000' };
        mocks.trades.mockResolvedValue([queried({ ...shared, ordno: 'a0001' }), queried({ ...shared, ordno: 'a0002' })]);
        await refresh('orders');
        await emit(reject({ ...shared, ordno: 'a0002' }));
        expect(store.getTradingState().trades.map(t => t.status.status)).toEqual(['Submitted', 'Cancelled']);
    });
    // simulation 12/23: a reserved order is listed with an ordno of five spaces until its release
    it.each(['     ', '00000', ''])('orders sharing an id without a book number (%j) are never matched to a report without one', async ordno => {
        const shared = { id: '64e88605', seqno: '000000', ordno };
        mocks.trades.mockResolvedValue([queried(shared), queried({ ...shared, price: 102 })]);
        await refresh('orders');
        const working = [[100, 'Submitted', 0], [102, 'Submitted', 0]];
        const rows = () => store.getTradingState().trades.map(t => [t.order.price, t.status.status, t.status.deal_quantity]);
        await emit(reject(shared));
        expect(rows()).toEqual(working);
        await emit(deal('D1', 1, { trade_id: shared.id, seqno: shared.seqno, ordno: ordno && ordno[0]!.repeat(8) }));
        expect(rows()).toEqual(working);
        expect(orders().needsReconcile).toBe(true);
    });
    it.each(['     ', '00000', ''])('a deal without a book number (%j) alone is left to reconcile, not booked on an order', async ordno => {
        const shared = { id: '64e88605', seqno: '000000', ordno };
        mocks.trades.mockResolvedValue([queried(shared), queried({ ...shared, price: 102 })]);
        await refresh('orders');
        expect(orders().needsReconcile).toBe(false);
        await emit(deal('D1', 1, { trade_id: shared.id, seqno: shared.seqno, ordno: ordno && ordno[0]!.repeat(8) }));
        expect(store.getTradingState().trades.map(t => [t.order.price, t.status.status, t.status.deal_quantity]))
            .toEqual([[100, 'Submitted', 0], [102, 'Submitted', 0]]);
        expect(orders().needsReconcile).toBe(true);
        expect(store.getTradingState().positionIssues).toEqual([expect.objectContaining({ code: 'TXFI6' })]);
    });
    it('#564 settles an early Cancel when the missing deal arrives', async () => {
        await emit(order('New', { quantity: 20 }), cancelled(8, { quantity: 8 }), deal('m1', 12));
        expect(row().status).toMatchObject({ status: 'Cancelled', deal_quantity: 12, cancel_quantity: 8 });
        expect(orders().needsReconcile).toBe(false);
    });
    it('a confirmed cancel clears the warning its early Cancel report left', async () => {
        await emit(order());
        await emit(cancelled(2)); // the 1-lot fill is still on its way
        expect(orders().needsReconcile).toBe(true);
        const trade = queried({}, { status: 'Cancelled', deal_quantity: 1, cancel_quantity: 2 });
        await act(async () => {
            mocks.mutation!({ phase: 'begin', token: 'k', tradeId: 't' });
            mocks.mutation!({ phase: 'end', token: 'k', tradeId: 't', trade, confirmed: true });
        });
        expect(row().status).toMatchObject({ status: 'Cancelled', deal_quantity: 1, cancel_quantity: 2 });
        expect(orders().needsReconcile).toBe(false);
    });
    it('counts a repeated Cancel once and calls a fully filled order Filled', async () => {
        await emit(order(), deal('m1'), cancelled(2), reject(), cancelled(2));
        expect(row().status).toMatchObject({ status: 'Cancelled', deal_quantity: 1, cancel_quantity: 2 });
        await emit(order('New', { id: 'f', seqno: '8', ordno: 'v000Y' }), reject({ id: 'f', seqno: '8', ordno: 'v000Y' }),
            deal('m2', 3, { trade_id: 'f', seqno: '8', ordno: 'v000YK22' }));
        expect(store.getTradingState().trades[1]!.status).toMatchObject({ status: 'Filled', deal_quantity: 3, cancel_quantity: 0 });
        expect(orders().needsReconcile).toBe(false);
    });
});

describe('#561 reservations', () => {
    beforeEach(mount);
    const reserved = (ts = 86400 * 2) => order('New', {}, { ts, msg: '預約完成' });
    it('edits stamped in the future do not block the release or a later Cancel', async () => {
        await emit(reserved(), order('UpdatePrice', { price: 90 }, { ts: 86400 * 2 + 60 }));
        expect(row()).toMatchObject({ order: { price: 90 }, status: { status: 'PreSubmitted' } });
        await emit(order('New', { price: 90 }, { ts: 3600 }));
        expect(row().status.status).toBe('Submitted');
        await emit(order('Cancel', { price: 90 }, { ts: 3700, cancel: 3 }));
        expect(row().status).toMatchObject({ status: 'Cancelled', cancel_quantity: 3 });
        expect(orders().needsReconcile).toBe(false);
    });
    it('settles on a fill, a cancel, a refusal or a query', async () => {
        await emit(reserved(), deal('m1'));
        expect(row().status.status).toBe('PartFilled');
        for (const [id, report, status] of [
            ['c', cancelled(3, { id: 'c', seqno: '5', ordno: 'v000C' }), 'Cancelled'],
            ['x', order('New', { id: 'x', seqno: '5', ordno: 'v000C' }, { code: '99Q9', msg: '可委託金額不足' }), 'Failed'],
        ] as const) {
            await emit(order('New', { id, seqno: '5', ordno: 'v000C' }, { ts: 600, msg: '預約完成' }), report);
            expect(store.getTradingState().trades.find(t => t.order.id === id)!.status.status).toBe(status);
        }
        mocks.trades.mockResolvedValue([queried()]);
        await refresh('orders');
        expect(row().status.status).toBe('Submitted');
    });
    describe('edited after a read shows it as Submitted', () => {
        const future = 86400 * 2 + 60;
        /** 預約、更新委託（變成 Submitted）、再改單；改單回報的時間在未來 */
        async function edited(edit: OrderEventReport, read: AccountedTrade = queried()) {
            await emit(reserved());
            mocks.trades.mockResolvedValue([read]);
            await refresh('orders');
            expect(row().status.status).toBe('Submitted');
            await emit(edit);
            await wait(90_000); // 之後的回報在 70 秒，要先過了那個時間才不會也算標在未來
        }
        const repriced = () => order('UpdatePrice', { price: 90 }, { ts: future });
        const reduced = () => order('UpdateQty', { quantity: 1 }, { ts: future, cancel: 1 });
        /** 改單之後才發生的回報 */
        const later = 70;
        it('a price change does not block the release or a later Cancel', async () => {
            await edited(repriced());
            expect(row()).toMatchObject({ order: { price: 90 }, status: { status: 'Submitted' } });
            await emit(order('New', { price: 90 }, { ts: later, msg: '放單' }));
            expect(row()).toMatchObject({ order: { price: 90 }, status: { status: 'Submitted', msg: '放單' } });
            await emit(order('Cancel', { price: 90 }, { ts: later + 5, cancel: 3 }));
            expect(row().status).toMatchObject({ status: 'Cancelled', cancel_quantity: 3 });
            expect(orders().needsReconcile).toBe(false);
        });
        it('a price change does not block a refusal', async () => {
            await edited(repriced());
            await emit(order('New', { price: 90 }, { ts: later, code: '99Q9', msg: '可委託金額不足' }));
            expect(row().status).toMatchObject({ status: 'Failed', msg: '可委託金額不足' });
        });
        it('a reduction does not block the release or a later Cancel', async () => {
            await edited(reduced());
            expect(row().status).toMatchObject({ status: 'Submitted', cancel_quantity: 1 });
            await emit(order('New', {}, { ts: later, msg: '放單' }));
            expect(row().status).toMatchObject({ status: 'Submitted', msg: '放單', cancel_quantity: 1 });
            await emit(order('Cancel', { quantity: 2 }, { ts: later + 5, cancel: 2 }));
            expect(row().status).toMatchObject({ status: 'Cancelled', cancel_quantity: 3 });
            expect(orders().needsReconcile).toBe(false);
        });
        it('a reduction does not block a refusal', async () => {
            await edited(reduced());
            await emit(order('New', {}, { ts: later, code: '99Q9', msg: '可委託金額不足' }));
            expect(row().status.status).toBe('Failed');
        });
        it('reports from before the change are still dropped', async () => {
            await edited(repriced());
            const before = row();
            await emit(order('UpdatePrice', { price: 80 }, { ts: -30 }), order('New', { price: 100 }, { ts: -60 }),
                order('New', { price: 100 }, { ts: -60, code: '99Q9', msg: '舊的' }));
            expect(row()).toEqual(before);
        });
        it('of two changes stamped in the future, the older one arriving late is dropped', async () => {
            await edited(repriced());
            await emit(order('UpdatePrice', { price: 80 }, { ts: future - 1 }));
            expect(row().order.price).toBe(90);
        });
        it('an ordinary change still blocks an older one, also right after a future one', async () => {
            await edited(repriced());
            await emit(order('UpdatePrice', { price: 95 }, { ts: later }), order('UpdatePrice', { price: 80 }, { ts: later - 1 }));
            expect(row().order.price).toBe(95);
            await emit(order('UpdatePrice', { price: 96 }, { ts: future }), order('UpdatePrice', { price: 80 }, { ts: later - 1 }));
            expect(row().order.price).toBe(96);
        });
        it.each([-300, -60, -6, 0])('after the release an older future change is dropped and real ones apply (clock off by %i s)', async seconds => {
            await skewed(seconds);
            await edited(repriced());
            await emit(order('New', { price: 90 }, { ts: later }), order('UpdatePrice', { price: 80 }, { ts: future - 1 }));
            expect(row().order.price).toBe(90);
            await wait(30_000);
            await emit(order('UpdatePrice', { price: 95 }, { ts: later + 30 }), order('UpdatePrice', { price: 94 }, { ts: later + 29 }),
                order('UpdatePrice', { price: 80 }, { ts: future - 1 }));
            expect(row().order.price).toBe(95);
            await emit(order('Cancel', { price: 95 }, { ts: later + 31, cancel: 3 }));
            expect(row().status.status).toBe('Cancelled');
        });
        it('a clock that runs slow does not block the release', async () => {
            await skewed(-60);
            await edited(repriced());
            await emit(order('New', { price: 90 }, { ts: later, msg: '放單' }));
            expect(row().status.msg).toBe('放單');
        });
        it.each([['PreSubmitted', { status: 'PreSubmitted' }], ['the 預約完成 text', { msg: '預約完成' }]])('knows a reservation first seen in a read by %s', async (_by, status) => {
            for (const listed of [status, { msg: '預約完成' }]) {
                mocks.trades.mockResolvedValue([queried({}, listed)]);
                await refresh('orders');
            }
            await emit(repriced());
            await wait(90_000);
            await emit(order('Cancel', { price: 90 }, { ts: later + 50, cancel: 3 }));
            expect(row().status.status).toBe('Cancelled');
        });
        it.each(['mode', 'server'])('forgets reservations when the %s changes', async changed => {
            const info = await import('./server-info-store');
            const mode = (simulation: boolean) => info.observeServerInfo(info.beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);
            mode(true);
            await emit(reserved());
            if (changed === 'mode') mode(false); else mocks.base = 'http://other.invalid';
            mocks.trades.mockResolvedValue([queried()]);
            await act(async () => { await store.refreshTradingStateForModeChange(); });
            // 同一個編號現在是一般委託：電腦時間慢也只比原始時間
            await emit(order('UpdatePrice', { price: 95 }, { ts: 600 }), order('New', { price: 100 }, { ts: 599 }));
            expect(row().order.price).toBe(95);
        });
    });
});

/** 電腦時間比實際快（+）或慢（−）的秒數；回報時間不變 */
async function skewed(seconds: number) {
    // 重新載入：更新的間隔限制也看電腦時間，往回調之後會跳過更新
    await act(async () => { root?.unmount(); });
    vi.resetModules();
    vi.setSystemTime((epoch + seconds) * 1000);
    store = await import('./trading-state');
    await mount();
}

describe('ordinary futures orders never depend on this computer\'s clock', () => {
    beforeEach(mount);
    const refused = (ts: number) => order('New', {}, { ts, code: '99Q9', msg: '可委託金額不足' });
    describe.each([-300, -60, -6, 0, 120])('clock off by %i s', seconds => {
        it.each([0, 90_000])('an older price change or New arriving %i ms late does not replace a newer price', async gap => {
            await skewed(seconds);
            await emit(order(), order('UpdatePrice', { price: 95 }, { ts: 10 }));
            await wait(gap);
            await emit(order('UpdatePrice', { price: 90 }, { ts: 9 }));
            expect(row().order.price).toBe(95);
            await emit(order('New', { price: 100 }, { ts: 8 }));
            expect(row().order.price).toBe(95);
            await emit(order('UpdatePrice', { price: 96 }, { ts: 11 }));
            expect(row().order.price).toBe(96);
        });
        it('an older refusal does not fail an accepted order', async () => {
            await skewed(seconds);
            await emit(order(), refused(2));
            expect(row().status.status).toBe('Submitted');
        });
        it('an order a read lists without any reservation mark is an ordinary one', async () => {
            await skewed(seconds);
            mocks.trades.mockResolvedValue([queried()]);
            await refresh('orders');
            await emit(order('UpdatePrice', { price: 95 }, { ts: 10 }), order('UpdatePrice', { price: 90 }, { ts: 9 }), refused(8));
            expect(row()).toMatchObject({ order: { price: 95 }, status: { status: 'Submitted' } });
        });
    });
});

describe('#565 futures reductions against reads', () => {
    beforeEach(mount);
    /** 正式一般連線：三個數量欄位都是這次減的口數 */
    let n = 0;
    const cut = (quantity: number, ts = 4 + ++n) => order('UpdateQty', { quantity }, { ts, cancel: quantity });
    const placed = () => order('New', { quantity: 12 });
    const read = (cancel: number) => queried({ quantity: 12 }, { cancel_quantity: cancel });
    it('adds every reduction once', async () => {
        await emit(placed(), cut(4), cut(4), order('UpdatePrice', { quantity: 12, price: 101 }, { ts: 60 }));
        expect(row()).toMatchObject({ order: { quantity: 12, price: 101 }, status: { status: 'Submitted', cancel_quantity: 8 } });
        expect(orders().needsReconcile).toBe(false);
    });
    it.each([false, true])('a reduction during a refresh is counted once (read includes it: %s)', async included => {
        await emit(placed(), cut(3));
        const pending = deferred<AccountedTrade[]>();
        mocks.trades.mockReset().mockImplementationOnce(() => pending.promise);
        await wait(1500);
        let done!: Promise<void>;
        await act(async () => { done = store.refreshTradingState('orders'); });
        await emit(cut(4));
        await act(async () => { pending.resolve([read(included ? 7 : 3)]); await done; });
        expect(row().status.cancel_quantity).toBe(7);
    });
    it('#563 reductions of orders that share an id are counted per order', async () => {
        const A = { id: '64e88605', seqno: '000000', ordno: 'a0001' }, B = { ...A, ordno: 'a0002' };
        const at = (f: Fields, quantity: number) => order('UpdateQty', { ...f, quantity }, { ts: 4 + ++n, cancel: quantity });
        const totals = () => store.getTradingState().trades.map(t => t.status.cancel_quantity);
        await emit(order('New', { ...A, quantity: 12 }), order('New', { ...B, quantity: 12 }), at(B, 5));
        const pending = deferred<AccountedTrade[]>();
        mocks.trades.mockReset().mockImplementationOnce(() => pending.promise);
        await wait(1500);
        let done!: Promise<void>;
        await act(async () => { done = store.refreshTradingState('orders'); });
        await emit(at(A, 2));
        await act(async () => { pending.resolve([queried({ ...A, quantity: 12 }), queried({ ...B, quantity: 12 }, { cancel_quantity: 5 })]); await done; });
        expect(totals()).toEqual([2, 5]);
        await emit(at(A, 1), at(B, 1));
        expect(totals()).toEqual([3, 6]);
        // a read that explains 4 more lots of B only: A's own 4 are new
        mocks.trades.mockResolvedValue([queried({ ...A, quantity: 12 }, { cancel_quantity: 3 }), queried({ ...B, quantity: 12 }, { cancel_quantity: 10 })]);
        await refresh('orders');
        await emit(at(A, 4));
        expect(totals()).toEqual([7, 10]);
        expect(orders().needsReconcile).toBe(false);
    });
    it('a reduction delivered after the read that already holds it asks to reconcile', async () => {
        await emit(placed());
        mocks.trades.mockResolvedValue([read(4)]);
        await refresh('orders');
        expect(orders().needsReconcile).toBe(false);
        await emit(cut(4));
        expect(row().status.cancel_quantity).toBe(4);
        expect(orders().needsReconcile).toBe(true);
        await refresh('orders');
        expect(orders().needsReconcile).toBe(false);
        await emit(cut(4));
        expect(row().status.cancel_quantity).toBe(8);
        expect(orders().needsReconcile).toBe(false);
    });
    it('a reduction larger than anything the read left unexplained is new', async () => {
        mocks.trades.mockResolvedValue([read(1)]);
        await refresh('orders');
        await emit(cut(4));
        expect(row().status.cancel_quantity).toBe(5);
    });
    it('keeps adding after a read that only confirms what the reports said', async () => {
        await emit(placed(), cut(4));
        mocks.trades.mockResolvedValue([read(4)]);
        await refresh('orders');
        await emit(cut(2));
        expect(row().status.cancel_quantity).toBe(6);
        expect(orders().needsReconcile).toBe(false);
    });
    it('does not lose an out-of-order reduction silently', async () => {
        await emit(placed(), order('UpdatePrice', { quantity: 12, price: 101 }, { ts: 900 }), cut(4));
        expect(row().order.price).toBe(101);
        expect(orders().needsReconcile).toBe(true);
    });
});

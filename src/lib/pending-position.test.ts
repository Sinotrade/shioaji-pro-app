// 待確認卡要說部位還在不在。成交後不久的持倉查詢可能還是舊的，所以只有「看過部位、也看到
// 對應的賣出」，或「隔 5 秒以上的兩次查詢都是 0、而且都在最後一次建倉成交 60 秒之後」才說
// 已經沒有了。其他情況都是無法確認。所有券商連線都是假的。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TriggerOrder } from './trigger-engine';

const SIM = 'http://sim.invalid|simulation';
const NOW = new Date('2026-12-23T10:00:00+08:00').getTime();
const S = { account_type: 'S', broker_id: 'b', account_id: 's1' };
const F = { account_type: 'F', broker_id: 'b', account_id: 'f1' };
const ok = { updatedAt: NOW, needsReconcile: false, error: null, reasons: [] as string[] };
const m = vi.hoisted(() => ({
    status: 'live', env: 'http://sim.invalid|simulation' as string | null,
    positions: [] as unknown[], trades: [] as unknown[], queries: {} as Record<string, unknown>,
    reads: [] as { start: number; end: number; rows: unknown[] }[],
    unshown: null as unknown,
}));
vi.mock('./runtime', () => ({ getApiBase: () => 'http://sim.invalid' }));
vi.mock('./stream', () => ({ getStreamStatus: () => m.status, subscribeStatusStore: () => () => undefined, onOrderEvent: () => () => undefined,
    onAnyTick: () => () => undefined, onOddLotTick: () => () => undefined, onAnyBidAsk: () => () => undefined, onStreamEvent: () => () => undefined }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: [], selectedFutures: null, selectedStock: null }) }));
vi.mock('./trade', () => ({ notify: vi.fn(), placeQuickOrder: vi.fn() }));
vi.mock('./contracts-cache', () => ({ ensureContract: vi.fn(), getCachedContract: () => undefined }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./shioaji', () => ({ fetchTrades: async () => [] }));
vi.mock('./trading-state', () => ({
    getTradingState: () => ({ positions: m.positions, trades: m.trades, queries: m.queries }),
    positionReadsOf: () => m.reads,
}));
vi.mock('./position-ledger', async orig => ({ ...(await orig<object>()), unshownFuturesDeals: () => m.unshown }));
vi.mock('./protection-env', () => ({ currentProtectionEnv: () => m.env, refreshProtectionEnv: async () => undefined, onProtectionEnvChange: () => () => undefined,
    envBase: (e: string) => e, reportEnvMatches: () => true, watchProtectionEnv: () => undefined }));

const { pendingPosition } = await import('./trigger-engine');

const stop = (over: Partial<TriggerOrder> = {}): TriggerOrder => ({ id: 'tg-1', code: '6614', orderCode: '6614', condition: 'below', price: 83.8,
    action: 'Sell', quantity: 1, kind: 'stop', closeOnly: true, env: SIM, account: S, pending: { price: 83.8, at: NOW }, ...over } as TriggerOrder);
const fut = (over: Partial<TriggerOrder> = {}) => stop({ code: 'TXFR1', orderCode: 'TXFJ6', account: F, octype: 'Cover', ...over } as Partial<TriggerOrder>);
const row = (over: object = {}) => ({ code: '6614', direction: 'Buy', quantity: 1000, cond: 'Cash', account: S, ...over });
/** A read `sec` seconds ago (it took 0.2 s). */
const read = (sec: number, rows: unknown[] = []) => ({ start: NOW - sec * 1000, end: NOW - sec * 1000 + 200, rows });
/** A deal `sec` seconds ago. */
const fill = (action: string, sec: number, order: object = {}, over: object = {}) => ({ account: S, contract: { code: '6614' },
    order: { id: 'o', action, order_cond: 'Cash', order_lot: 'Common', ...order },
    status: { deals: [{ seq: '1', price: 85, quantity: 1, ts: (NOW - sec * 1000) / 1000 }] }, ...over });
const futFill = (action: string, sec: number, octype: string, contract: object = { code: 'TXFR1', target_code: 'TXFJ6' }) =>
    fill(action, sec, { octype, order_cond: undefined, order_lot: undefined }, { account: F, contract });

beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    Object.assign(m, { status: 'live', env: SIM, positions: [], trades: [], queries: { positions: ok, orders: ok }, reads: [read(20), read(10)],
        unshown: { missing: [], maybe: [] } });
});
afterEach(() => { vi.useRealTimers(); });

describe('two reads that agree', () => {
    it('nothing left in both: gone, for a long and a short', () => {
        expect(pendingPosition(stop())).toBe('gone');
        expect(pendingPosition(fut())).toBe('gone');
        expect(pendingPosition(fut({ action: 'Buy' }))).toBe('gone');
    });

    it.each([['no read', []], ['one read', [read(10)]], ['4 s apart', [read(14), read(10)]],
        ['held in between', [read(30), read(20, [row()]), read(10)]]])('%s: unknown', (_name, reads) => {
        m.reads = reads;
        expect(pendingPosition(stop())).toBe('unknown');
    });

    it('either read within 60 s after the last buy, or before it: unknown', () => {
        for (const sec of [5, 15, 40, 79, 80]) { // the first read was 20 s ago
            m.trades = [fill('Buy', sec)];
            expect(pendingPosition(stop()), `${sec} s`).toBe('unknown');
        }
        m.trades = [fill('Buy', 81)];
        expect(pendingPosition(stop())).toBe('gone');
    });

    it('futures count what opens on the side of the exit, also under a code without its month', () => {
        m.trades = [futFill('Buy', 30, 'Auto')];
        expect(pendingPosition(fut())).toBe('unknown');
        m.trades = [futFill('Buy', 30, 'New', { code: 'TXFR1' })];
        expect(pendingPosition(fut())).toBe('unknown');
        m.trades = [futFill('Buy', 30, 'Cover')]; // closed a short
        expect(pendingPosition(fut())).toBe('gone');
        m.trades = [futFill('Sell', 30, 'Auto')];
        expect(pendingPosition(fut({ action: 'Buy' }))).toBe('unknown');
    });

    it('a buy without a time: unknown; of another product or account: no matter', () => {
        m.trades = [fill('Buy', 0, {}, { status: { deals: [{ seq: '1', price: 85, quantity: 1, ts: 0 }] } })];
        expect(pendingPosition(stop())).toBe('unknown');
        m.trades = [fill('Buy', 1, {}, { contract: { code: '2330' } }), fill('Buy', 1, {}, { account: { ...S, account_id: 's2' } })];
        expect(pendingPosition(stop())).toBe('gone');
    });
});

describe('a position that was seen, and the sell that closed it', () => {
    beforeEach(() => { m.reads = [read(100, [row()])]; });

    it('all of it sold after the read: gone without another read', () => {
        expect(pendingPosition(stop())).toBe('unknown');
        m.trades = [fill('Sell', 50)];
        expect(pendingPosition(stop())).toBe('gone');
    });

    it('less sold than held and bought since: unknown', () => {
        m.trades = [fill('Sell', 50, { order_lot: 'IntradayOdd' })]; // 1 share
        expect(pendingPosition(stop())).toBe('unknown');
        m.trades = [fill('Sell', 50), fill('Buy', 70)];
        expect(pendingPosition(stop())).toBe('unknown');
        m.trades = [fill('Sell', 50), fill('Buy', 150)]; // the read may have missed it
        expect(pendingPosition(stop())).toBe('unknown');
        m.trades = [fill('Sell', 50), fill('Sell', 40), fill('Buy', 70)];
        expect(pendingPosition(stop())).toBe('gone');
    });

    it('a sell the read may have counted, or one of 融資 or 先賣: unknown', () => {
        for (const t of [fill('Sell', 120), fill('Sell', 98), fill('Sell', 50, { order_cond: 'MarginTrading' }), fill('Sell', 50, { daytrade_short: true })]) {
            m.trades = [t];
            expect(pendingPosition(stop())).toBe('unknown');
        }
    });

    it('futures: only a sell that closes', () => {
        m.reads = [read(100, [row({ code: 'TXFJ6', quantity: 1, cond: undefined, account: F })])];
        m.trades = [futFill('Sell', 50, 'New')];
        expect(pendingPosition(fut())).toBe('unknown');
        m.trades = [futFill('Sell', 50, 'Cover')];
        expect(pendingPosition(fut())).toBe('gone');
    });
});

describe('the position of a 待確認 exit', () => {
    it('still held, also less than the order: nothing to say', () => {
        m.positions = [row({ quantity: 200 })];
        expect(pendingPosition(stop())).toBeNull();
    });

    it('a futures / options bracket exit goes out whatever the rows show: never gone', () => {
        expect(pendingPosition(fut({ closeOnly: undefined, bracketId: 'plan' }))).toBe('unknown');
        expect(pendingPosition(stop({ closeOnly: undefined, bracketId: 'plan' }))).toBe('gone');
    });

    it('融資券 of the same stock is left: only the 現股 are gone', () => {
        for (const cond of ['MarginTrading', 'ShortSelling']) {
            m.positions = [row({ cond, direction: cond === 'ShortSelling' ? 'Sell' : 'Buy' })];
            expect(pendingPosition(stop())).toBe('gone-cash');
        }
        m.positions = [row({ cond: 'MarginTrading', account: { ...S, account_id: 's2' } })];
        expect(pendingPosition(stop())).toBe('gone');
    });

    it.each([
        ['positions never read', { positions: { ...ok, updatedAt: null }, orders: ok }],
        ['positions need a check', { positions: { ...ok, needsReconcile: true, reasons: ['unknown-fill'] }, orders: ok }],
        ['orders never read', { positions: ok, orders: { ...ok, updatedAt: null } }],
        ['orders need a check', { positions: ok, orders: { ...ok, needsReconcile: true, reasons: ['pending-report'] } }],
    ])('%s: unknown', (_name, queries) => {
        m.queries = queries;
        expect(pendingPosition(stop())).toBe('unknown');
    });

    it('the stream is down: unknown', () => {
        m.status = 'reconnecting';
        expect(pendingPosition(stop())).toBe('unknown');
    });

    it('futures: a deal the rows do not count keeps it unknown', () => {
        m.unshown = { missing: [], maybe: [{ tradeId: 'x', action: 'Buy', quantity: 1, at: NOW }] };
        expect(pendingPosition(fut())).toBe('unknown');
        m.unshown = null;
        expect(pendingPosition(fut())).toBe('unknown');
    });

    it('says nothing of what it cannot see: an entry, 融資券, 當沖回補, another environment', () => {
        expect(pendingPosition(stop({ closeOnly: undefined, role: 'entry' } as Partial<TriggerOrder>))).toBeNull();
        expect(pendingPosition(stop({ orderCond: 'MarginTrading' } as Partial<TriggerOrder>))).toBeNull();
        expect(pendingPosition(stop({ daytradeShort: true } as Partial<TriggerOrder>))).toBeNull();
        expect(pendingPosition(stop({ action: 'Buy' }))).toBeNull();
        expect(pendingPosition(stop({ env: 'http://sim.invalid|production' }))).toBeNull();
    });
});

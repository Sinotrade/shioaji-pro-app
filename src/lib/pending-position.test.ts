// 待確認卡要說部位還在不在：只有持倉與委託都確認過、而且那次持倉查詢不可能漏掉
// 剛買進的成交，才說「已經沒有了」。其他情況都是無法確認。所有券商連線都是假的。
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
    readAt: null as number | null,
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
    positionsReadAt: () => m.readAt,
}));
vi.mock('./position-ledger', async orig => ({ ...(await orig<object>()), unshownFuturesDeals: () => m.unshown }));
vi.mock('./protection-env', () => ({ currentProtectionEnv: () => m.env, refreshProtectionEnv: async () => undefined, onProtectionEnvChange: () => () => undefined,
    envBase: (e: string) => e, reportEnvMatches: () => true, watchProtectionEnv: () => undefined }));

const { pendingPosition } = await import('./trigger-engine');

const stop = (over: Partial<TriggerOrder> = {}): TriggerOrder => ({ id: 'tg-1', code: '6614', orderCode: '6614', condition: 'below', price: 83.8,
    action: 'Sell', quantity: 1, kind: 'stop', closeOnly: true, env: SIM, account: S, pending: { price: 83.8, at: NOW }, ...over } as TriggerOrder);
const fut = (over: Partial<TriggerOrder> = {}) => stop({ code: 'TXFR1', orderCode: 'TXFJ6', account: F, octype: 'Cover', ...over } as Partial<TriggerOrder>);
const row = (over: object = {}) => ({ code: '6614', direction: 'Buy', quantity: 1000, cond: 'Cash', account: S, ...over });
/** A fill `sec` seconds before the position read. */
const fill = (action: string, sec: number, over: object = {}) => ({ account: S, contract: { code: '6614' }, order: { id: 'o', action },
    status: { deals: [{ seq: '1', price: 85, quantity: 1, ts: (NOW - 300_000 - sec * 1000) / 1000 }] }, ...over });

beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    Object.assign(m, { status: 'live', env: SIM, positions: [], trades: [], queries: { positions: ok, orders: ok }, readAt: NOW - 300_000,
        unshown: { missing: [], maybe: [] } });
});
afterEach(() => { vi.useRealTimers(); });

describe('the position of a 待確認 exit', () => {
    it('confirmed and nothing left: gone', () => {
        expect(pendingPosition(stop())).toBe('gone');
        expect(pendingPosition(fut())).toBe('gone');
    });

    it('still held, also less than the order: nothing to say', () => {
        m.positions = [row({ quantity: 200 })];
        expect(pendingPosition(stop())).toBeNull();
    });

    it('bought and sold after the read (the App counts both): gone', () => {
        m.trades = [fill('Buy', -60), fill('Sell', -120)];
        expect(pendingPosition(stop())).toBe('gone');
    });

    it('a read soon after a buy may not show it yet: unknown, never gone', () => {
        for (const sec of [0, 3, 59]) {
            m.trades = [fill('Buy', sec)];
            expect(pendingPosition(stop()), `${sec} s`).toBe('unknown');
        }
        m.trades = [fill('Buy', -3)]; // the two clocks are not the same
        expect(pendingPosition(stop())).toBe('unknown');
        m.trades = [fill('Buy', 61)];
        expect(pendingPosition(stop())).toBe('gone');
    });

    it('a buy without a time, or no time of the read: unknown', () => {
        m.trades = [fill('Buy', 0, { status: { deals: [{ seq: '1', price: 85, quantity: 1, ts: 0 }] } })];
        expect(pendingPosition(stop())).toBe('unknown');
        m.trades = [];
        m.readAt = null;
        expect(pendingPosition(stop())).toBe('unknown');
    });

    it('a buy of another product or account does not matter', () => {
        m.trades = [fill('Buy', 1, { contract: { code: '2330' } }), fill('Buy', 1, { account: { ...S, account_id: 's2' } })];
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

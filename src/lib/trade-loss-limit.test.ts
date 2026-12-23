// src/lib/trade-loss-limit.test.ts — #478 with the daily-loss limit reached,
// every manual path through placeQuickOrder (閃電下單, 圖表下單, 持倉 平倉／反手,
// 股數平倉, Agent, 待確認觸價單) still sends a close of what is held; new
// positions, reverses and anything unknown stay blocked.
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';

vi.stubGlobal('window', new EventTarget());
const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
const m = vi.hoisted(() => ({ confirm: vi.fn(), stock: vi.fn(), future: vi.fn(), accounts: [] as Account[], state: null as unknown,
    onConfirm: null as null | (() => void) }));
vi.mock('./runtime', () => ({ getApiBase: () => 'fixture' }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts, selectedStock: m.accounts[0], selectedFutures: m.accounts[1] }) }));
vi.mock('./activity', () => ({ trackActivity: vi.fn() }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: async () => { m.onConfirm?.(); return m.confirm(); },
    accountConfirmLabel: (a: Account) => `${a.broker_id}-${a.account_id}` }));
vi.mock('./stream', () => ({ getStreamStatus: () => 'live' }));
vi.mock('./shioaji', () => ({ placeStockOrder: m.stock, placeFuturesOrder: m.future, fetchTrades: vi.fn(), cancelOrders: vi.fn() }));
vi.mock('./trading-state', () => ({ tradeCacheContinuous: () => false, getTradingState: () => m.state, subscribeTradingState: () => () => undefined }));
const { placeQuickOrder, placeStockExitByShares } = await import('./trade');
const { resetManualExitHolds } = await import('./conditional/exit-intent');
const { reportDailyPnl, setRiskSettings } = await import('./risk');
const { plainText } = await import('./privacy');
const { beginServerInfoRequest, forgetServerInfo, observeServerInfo } = await import('./server-info-store');

// "Today" is the Taipei day: noon, so that no run crosses midnight.
const atNoon = () => vi.setSystemTime(new Date('2026-12-22T04:00:00Z'));
atNoon();
beforeEach(atNoon);
afterAll(() => { vi.useRealTimers(); });

const S = { account_type: 'S', broker_id: 'b', account_id: '1234567', signed: true, person_id: '', username: '' };
const F = { ...S, account_type: 'F', account_id: '9804567' };
const STK = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null, limit_down: 90, limit_up: 110 } as ContractBase & { limit_down: number; limit_up: number };
const FUT = { code: 'TXFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'TXFL6' } as ContractBase;
const now = Date.now();

function state(o: { positions?: unknown[]; trades?: unknown[]; positionsAt?: number | null } = {}) {
    const q = (at: number | null | undefined) => ({ updatedAt: at === undefined ? 1 : at, needsReconcile: false, error: null, reasons: [] });
    return { positions: o.positions ?? [], trades: o.trades ?? [], positionIssues: [],
        queries: { positions: q(o.positionsAt), orders: q(1), account: q(1) } };
}
const dayShort = (qty: number) => ({ account: S, contract: { code: '2330' },
    order: { id: `ds-${qty}`, action: 'Sell', price: 100, quantity: qty, order_cond: 'Cash', daytrade_short: true },
    status: { status: 'Filled', order_ts: now / 1000 - 60, deal_quantity: qty, cancel_quantity: 0,
        deals: [{ seq: 'd', price: 100, quantity: qty, ts: now / 1000 - 60 }] } });
const blocked = (p: Promise<unknown>) => p.then(() => { throw new Error('sent'); }, (e: Error & { mutationNotStarted?: boolean }) => {
    expect(e.mutationNotStarted).toBe(true);
    return plainText(e.message);
});

beforeEach(() => {
    vi.clearAllMocks();
    forgetServerInfo('fixture');
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('./shioaji').ServerInfo);
    m.accounts = [S, F];
    m.onConfirm = null;
    m.confirm.mockResolvedValue(true);
    resetManualExitHolds();
    // the transport runs beforeDispatch right before the request leaves
    let n = 0;
    m.stock.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); return { order: { id: `s${++n}` }, status: { status: 'Submitted' } }; });
    m.future.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); return { order: { id: `f${++n}` }, status: { status: 'Submitted' } }; });
    m.state = state();
    setRiskSettings({ enabled: true, maxDailyLoss: 1 });
    reportDailyPnl(-500);
});
afterEach(() => { reportDailyPnl(0); setRiskSettings({ enabled: false, maxDailyLoss: 0 }); });

it('持倉 平倉 (Cover) and a 閃電 opposite click within the futures position go out', async () => {
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 2 }] });
    await placeQuickOrder(FUT, 'Sell', null, 2, { account: F, ocType: 'Cover' });
    resetManualExitHolds(); // a separate scenario: the first close is not held here
    await placeQuickOrder(FUT, 'Sell', 17000, 1, { account: F, ocType: 'Auto' });
    expect(m.future).toHaveBeenCalledTimes(2);
});

it('持倉 反手 (twice the position) is a new position: blocked, naming what can be closed', async () => {
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 2 }] });
    const msg = await blocked(placeQuickOrder(FUT, 'Sell', null, 4, { account: F, ocType: 'Auto' }));
    expect(msg).toContain('新倉下單封鎖');
    expect(msg).toContain('本筆 4 口 超過可平倉量 2 口');
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.future).not.toHaveBeenCalled();
});

it('a new position (閃電 / 圖表 click with nothing held) is blocked before the confirmation', async () => {
    const msg = await blocked(placeQuickOrder(FUT, 'Buy', 17000, 1, { account: F }));
    expect(msg).toContain('這筆沒有可平掉的部位，屬於新倉');
    expect(m.confirm).not.toHaveBeenCalled();
});

it('股數平倉 (整股＋零股 legs) of the cash shares held goes out', async () => {
    m.state = state({ positions: [{ account: S, code: '2330', direction: 'Buy', quantity: 1500, cond: 'Cash' }] });
    await placeStockExitByShares(STK, 'Sell', 1500, S);
    expect(m.stock).toHaveBeenCalledTimes(2);
    expect(m.stock.mock.calls.map(c => [c[1].quantity, c[1].order_lot ?? 'Common'])).toEqual([[1, 'Common'], [500, 'IntradayOdd']]);
});

it('a buy covering today\'s 當沖先賣 goes out; a bigger buy is blocked as a whole', async () => {
    m.state = state({ trades: [dayShort(2)] });
    await placeQuickOrder(STK, 'Buy', 100, 2, { account: S });
    expect(m.stock).toHaveBeenCalledTimes(1);
    resetManualExitHolds();
    const msg = await blocked(placeQuickOrder(STK, 'Buy', 100, 3, { account: S }));
    expect(msg).toContain('本筆 3 張 超過可平倉量 2 張');
});

it('Agent orders follow the same rule', async () => {
    m.state = state({ positions: [{ account: S, code: '2330', direction: 'Buy', quantity: 3000, cond: 'Cash' }] });
    await placeQuickOrder(STK, 'Sell', 100, 3, { account: S, source: 'agent', agentCallId: 'c' });
    expect(m.stock).toHaveBeenCalledTimes(1);
    expect(await blocked(placeQuickOrder(STK, 'Buy', 100, 1, { account: S, source: 'agent', agentCallId: 'c' }))).toContain('新倉下單封鎖');
});

it('a 融資 sell or a 當沖先賣 is not a close', async () => {
    m.state = state({ positions: [{ account: S, code: '2330', direction: 'Buy', quantity: 3000, cond: 'Cash' }] });
    expect(await blocked(placeQuickOrder(STK, 'Sell', 100, 1, { account: S, orderCond: 'MarginTrading' }))).toContain('融資、融券與當沖先賣不算平倉');
});

it('positions not confirmed: blocked, saying why', async () => {
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 2 }], positionsAt: null });
    expect(await blocked(placeQuickOrder(FUT, 'Sell', null, 1, { account: F, ocType: 'Cover' }))).toContain('持倉或委託尚未確認');
});

it('riskRole entry (bracket entries, entry triggers) stays blocked even when it reduces', async () => {
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 2 }] });
    expect(await blocked(placeQuickOrder(FUT, 'Sell', null, 1, { account: F, riskRole: 'entry' }))).toContain('新倉下單封鎖');
});

it('read again after the confirmation: a position gone meanwhile blocks the order', async () => {
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 2 }] });
    setRiskSettings({ confirmManualOrders: true });
    m.onConfirm = () => { m.state = state(); };
    try {
        expect(await blocked(placeQuickOrder(FUT, 'Sell', null, 2, { account: F, ocType: 'Cover' }))).toContain('屬於新倉');
        expect(m.confirm).toHaveBeenCalledTimes(1);
        expect(m.future).not.toHaveBeenCalled();
    } finally {
        setRiskSettings({ confirmManualOrders: false });
    }
});

it('two closes at once cannot both use the same position (the first holds it until the position shows it)', async () => {
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 1 }] });
    let release!: () => void;
    m.future.mockImplementationOnce(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => {
        o?.beforeDispatch?.();
        await new Promise<void>(r => { release = r; });
        return { order: { id: 'first' }, status: { status: 'Filled' } };
    });
    const first = placeQuickOrder(FUT, 'Sell', null, 1, { account: F });
    await vi.waitFor(() => expect(m.future).toHaveBeenCalledTimes(1));
    expect(await blocked(placeQuickOrder(FUT, 'Sell', null, 1, { account: F }))).toContain('可平倉量已被在場上同方向的委託');
    release();
    await first;
    // filled, listed, but the deal is not in the positions yet: still held
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 1 }],
        trades: [{ account: F, contract: { code: 'TXFL6' }, order: { id: 'first', action: 'Sell', quantity: 1 }, status: { status: 'Filled', deal_quantity: 1, cancel_quantity: 0 } }] });
    expect(await blocked(placeQuickOrder(FUT, 'Sell', null, 1, { account: F }))).toContain('可平倉量已被在場上同方向的委託');
    // the position shows the fill: released, and there is nothing left to close
    m.state = state({ trades: (m.state as { trades: unknown[] }).trades });
    expect(await blocked(placeQuickOrder(FUT, 'Sell', null, 1, { account: F }))).toContain('屬於新倉');
    expect(m.future).toHaveBeenCalledTimes(1);
});

it('a close refused at dispatch releases its hold', async () => {
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 1 }] });
    m.future.mockImplementationOnce(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => {
        o?.beforeDispatch?.();
        throw Object.assign(new Error('refused'), { mutationNotStarted: true });
    });
    await expect(placeQuickOrder(FUT, 'Sell', null, 1, { account: F })).rejects.toThrow('refused');
    await placeQuickOrder(FUT, 'Sell', null, 1, { account: F });
    expect(m.future).toHaveBeenCalledTimes(2);
});

it('checked again right before dispatch: a position gone while the transport loads blocks it', async () => {
    m.state = state({ positions: [{ account: F, code: 'TXFL6', direction: 'Buy', quantity: 1 }] });
    m.future.mockImplementationOnce(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => {
        m.state = state();
        o?.beforeDispatch?.();
        return { order: { id: 'x' }, status: { status: 'Submitted' } };
    });
    expect(await blocked(placeQuickOrder(FUT, 'Sell', null, 1, { account: F }))).toContain('屬於新倉');
});

it('股數平倉 beyond the shares held sends neither leg', async () => {
    m.state = state({ positions: [{ account: S, code: '2330', direction: 'Buy', quantity: 1000, cond: 'Cash' }] });
    const msg = await blocked(placeStockExitByShares(STK, 'Sell', 1500, S));
    expect(msg).toContain('本筆 1500 股 超過可平倉量 1000 股');
    expect(msg).toContain('尚未送出任何分單');
    expect(m.stock).not.toHaveBeenCalled();
});

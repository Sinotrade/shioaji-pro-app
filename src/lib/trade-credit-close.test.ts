// #263 融資／融券持倉平倉：沿用該筆的信用條件、只送整張、確認與風控同現股平倉
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';
vi.stubGlobal('window', new EventTarget());
const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
const m = vi.hoisted(() => ({ confirm: vi.fn(), post: vi.fn(), accounts: [] as Account[], state: null as unknown }));
vi.mock('./runtime', async orig => ({ ...await orig<object>(), getApiBase: () => 'fixture' }));
vi.mock('./account-store', () => ({ accountFor: () => m.accounts[0], getAccountState: () => ({ accounts: m.accounts, selectedStock: m.accounts[0] }), subscribeAccounts: () => () => undefined }));
vi.mock('./activity', () => ({ trackActivity: vi.fn() }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: () => 'acct' }));
vi.mock('./stream', () => ({ getStreamStatus: () => 'live' }));
vi.mock('./api', async orig => ({ ...await orig<object>(), apiPost: m.post }));
vi.mock('./trading-state', () => ({ getTradingState: () => m.state, observeTradeResponse: (t: unknown) => t }));
const { placeQuickOrder, placeStockExitByShares } = await import('./trade');
const { placeStockOrder } = await import('./shioaji');
const { creditCloseLots } = await import('./credit-close');
const { CREDIT_TEXT } = await import('./odd-lot');
const { resetManualExitHolds } = await import('./conditional/exit-intent');
const { reportDailyPnl, setRiskSettings } = await import('./risk');
const { beginServerInfoRequest, forgetServerInfo, observeServerInfo } = await import('./server-info-store');
const S = { account_type: 'S', broker_id: 'b', account_id: '1234567', signed: true, person_id: '', username: '' };
const STK = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null, limit_down: 90, limit_up: 110 } as ContractBase & { limit_down: number; limit_up: number };
const held = (cond: string, quantity: number, direction = cond === 'ShortSelling' ? 'Sell' : 'Buy') => {
    const q = { updatedAt: 1, needsReconcile: false, error: null, reasons: [] };
    return { positions: quantity ? [{ account: S, code: '2330', yd_quantity: quantity, cond, quantity, direction }] : [], trades: [], positionIssues: [], queries: { positions: q, orders: q, account: q } };
};
const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);
// CI 的 Node 沒有 Web Locks：同名鎖只給一個人
const stubLocks = () => {
    const taken = new Set<string>();
    vi.stubGlobal('navigator', { locks: { request: async (name: string, _o: unknown, run: (lock: unknown) => unknown) => {
        if (taken.has(name)) return run(null);
        taken.add(name);
        try { return await run({ name }); } finally { taken.delete(name); }
    } } });
};
const sent = () => m.post.mock.calls.map(c => (c[1] as { stock_order: Record<string, unknown> }).stock_order);
const LONG = ['MarginTrading', 'Sell', '融資'] as const;
const SHORT = ['ShortSelling', 'Buy', '融券'] as const;

beforeEach(() => {
    stubLocks(); vi.clearAllMocks(); forgetServerInfo('fixture'); mode(false); resetManualExitHolds();
    m.accounts = [S]; m.confirm.mockResolvedValue(true);
    m.post.mockImplementation(async (_p: string, _b: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); return { order: { id: 'o' }, status: { status: 'Submitted' } }; });
    setRiskSettings({ enabled: false, locked: false, maxQty: 0, maxDailyLoss: 0, confirmManualOrders: true });
});
afterEach(() => { reportDailyPnl(0); });

it.each([LONG, SHORT])('%s: whole lots go out once with the row’s own condition; the remainder is not sent and the confirmation says so', async (cond, action, name) => {
    m.state = held(cond, 2300);
    await placeStockExitByShares(STK, action, 2300, S, { creditCond: cond });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ action, order_cond: cond, quantity: 2, order_lot: 'Common', price_type: 'MKT', order_type: 'IOC' });
    expect(m.confirm).toHaveBeenCalledTimes(1);
    expect(m.confirm.mock.calls[0]![0]).toMatchObject({ action, quantity: 2, unit: '張', credit: name, note: expect.stringMatching(/不足一張的 300 股不送/) });
});
it.each([LONG, SHORT])('%s under one lot: nothing is sent, no confirmation', async (cond, action) => {
    m.state = held(cond, 999);
    await expect(placeStockExitByShares(STK, action, 999, S, { creditCond: cond })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('整張') });
    expect(m.confirm).not.toHaveBeenCalled(); expect(m.post).not.toHaveBeenCalled();
});
it.each([['MarginTrading', 'Buy'], ['ShortSelling', 'Sell']] as const)('%s with %s would open: refused', async (cond, action) => {
    m.state = held(cond, 2000);
    await expect(placeStockExitByShares(STK, action, 2000, S, { creditCond: cond })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.post).not.toHaveBeenCalled();
});
it.each([LONG, SHORT])('%s: the holding gone while confirming sends nothing', async (cond, action) => {
    m.state = held(cond, 2000);
    m.confirm.mockImplementation(async () => { m.state = held(cond, 0); return true; });
    await expect(placeStockExitByShares(STK, action, 2000, S, { creditCond: cond })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.post).not.toHaveBeenCalled();
});
it.each([LONG, SHORT])('%s: cancel, kill switch and the size limit block as for cash', async (cond, action) => {
    m.state = held(cond, 2000);
    const go = () => placeStockExitByShares(STK, action, 2000, S, { creditCond: cond });
    m.confirm.mockResolvedValueOnce(false);
    await expect(go()).rejects.toThrow('已取消下單');
    setRiskSettings({ locked: true }); await expect(go()).rejects.toThrow('風控鎖');
    setRiskSettings({ locked: false, enabled: true, maxQty: 1 }); await expect(go()).rejects.toThrow('超過單筆上限');
    expect(m.post).not.toHaveBeenCalled();
});
it.each([LONG, SHORT])('%s: passes the daily-loss limit as a cash close does, only within the holding', async (cond, action) => {
    m.state = held(cond, 2000);
    setRiskSettings({ enabled: true, maxDailyLoss: 1 }); reportDailyPnl(-500);
    await placeStockExitByShares(STK, action, 2000, S, { creditCond: cond });
    expect(sent()).toHaveLength(1);
    // sent, not in the position view yet: the same holding is not closed twice
    await expect(placeStockExitByShares(STK, action, 2000, S, { creditCond: cond })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(sent()).toHaveLength(1);
});
it.each([LONG, SHORT])('%s in simulation: refused, no credit books there', async (cond, action) => {
    mode(true); m.state = held(cond, 2000);
    await expect(placeStockExitByShares(STK, action, 2000, S, { creditCond: cond })).rejects.toThrow('模擬環境');
    expect(m.post).not.toHaveBeenCalled();
});
it('a cash close is unchanged: no condition, whole lots plus the odd remainder', async () => {
    m.state = held('Cash', 1200);
    await placeStockExitByShares(STK, 'Sell', 1200, S);
    expect(sent().map(o => [o.quantity, o.order_lot, o.order_cond])).toEqual([[1, 'Common', undefined], [200, 'IntradayOdd', undefined]]);
});
it('every other path still refuses 融券買進, even with a 融券 holding', async () => {
    m.state = held('ShortSelling', 2000);
    await expect(placeQuickOrder(STK, 'Buy', 100, 1, { account: S, orderCond: 'ShortSelling' })).rejects.toMatchObject({ mutationNotStarted: true, message: CREDIT_TEXT.shortBuy });
    const order = { action: 'Buy', price: 100, quantity: 1, price_type: 'LMT', order_type: 'ROD', order_lot: 'Common', order_cond: 'ShortSelling' } as const;
    await expect(placeStockOrder(STK, order, S)).rejects.toMatchObject({ mutationNotStarted: true, message: CREDIT_TEXT.shortBuy });
    await expect(placeStockOrder(STK, { ...order, order_cond: 'SBLShort' }, S, { creditClose: true })).rejects.toThrow(CREDIT_TEXT.shortBuy);
    await expect(placeStockOrder(STK, { ...order, order_lot: 'IntradayOdd' }, S, { creditClose: true })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.post).not.toHaveBeenCalled();
});
const coverOrder = { action: 'Buy', price: 100, quantity: 2, price_type: 'LMT', order_type: 'ROD', order_lot: 'Common', order_cond: 'ShortSelling' } as const;
const refusal = { mutationNotStarted: true };
it('placeStockOrder checks the holding itself and never puts the flag on the wire', async () => {
    m.state = held('ShortSelling', 0);
    await expect(placeStockOrder(STK, coverOrder, S, { creditClose: true })).rejects.toThrow('沒有 2330 的融券持倉');
    await expect(placeStockOrder(STK, { ...coverOrder, order_cond: undefined }, S, { creditClose: true })).rejects.toMatchObject(refusal);
    m.state = held('ShortSelling', 2000);
    await placeStockOrder(STK, coverOrder, S, { creditClose: true });
    expect(sent()).toHaveLength(1); expect(sent()[0]).toMatchObject({ order_cond: 'ShortSelling' });
    expect(sent()[0]).not.toHaveProperty('creditClose');
});

// 同一本帳不會被平兩次：在送出、回應遺失、成交還沒進持倉的期間
describe.each([LONG, SHORT])('%s: the same holding is not closed twice', (cond, action, name) => {
    const close = (shares = 2000) => placeStockExitByShares(STK, action, shares, S, { creditCond: cond });
    const ticket = (quantity = 2) => placeStockOrder(STK, { ...coverOrder, action, order_cond: cond, quantity }, S, { creditClose: true });
    const answer = (after: () => unknown) => m.post.mockImplementation(async (_p: string, _b: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); return after(); });
    const listed = (id: string, status: string, deal: number, cancel = 0) => ({ account: S, contract: { code: '2330' }, order: { id, action, quantity: 2, order_cond: cond, order_lot: 'Common' }, status: { status, deal_quantity: deal, cancel_quantity: cancel } });
    const filled = () => ({ order: { id: 'o' }, status: { status: 'Filled' } });
    type S0 = Omit<ReturnType<typeof held>, 'trades'> & { trades: unknown[] };

    it('panel, ticket and a second panel while the first is in flight', async () => {
        m.state = held(cond, 2000);
        let go!: () => void; const gate = new Promise<void>(r => { go = r; });
        answer(async () => { await gate; return filled(); });
        const first = close();
        await vi.waitFor(() => expect(m.post).toHaveBeenCalledTimes(1));
        await expect(ticket()).rejects.toMatchObject(refusal);
        await expect(close()).rejects.toMatchObject(refusal);
        go(); await first;
        await expect(ticket()).rejects.toThrow('勿重複送出');
        expect(m.post).toHaveBeenCalledTimes(1);
    });
    it('the response was lost: refused until positions and orders were both read again, after a while', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const s = held(cond, 2000); m.state = s;
            answer(() => { throw new Error('timeout'); });
            await expect(close()).rejects.toThrow('timeout');
            await expect(close()).rejects.toMatchObject(refusal);
            vi.setSystemTime(Date.now() + 61_000);
            await expect(ticket()).rejects.toMatchObject(refusal);
            s.queries.positions = { ...s.queries.positions, updatedAt: Date.now() };
            await expect(close()).rejects.toMatchObject(refusal);
            s.queries.orders = { ...s.queries.orders, updatedAt: Date.now() };
            answer(filled); await close();
            expect(m.post).toHaveBeenCalledTimes(2);
        } finally { vi.useRealTimers(); }
    });
    it('filled but not in the position view yet; then only what is left', async () => {
        const s = held(cond, 3000) as S0; m.state = s;
        answer(() => { s.trades = [listed('o', 'Filled', 2)]; return filled(); });
        await ticket();
        await expect(ticket()).rejects.toMatchObject(refusal);
        // 只反映了一張：另一張仍保留
        s.positions[0]!.quantity = 2000; await expect(ticket()).rejects.toMatchObject(refusal);
        s.positions[0]!.quantity = 1000; await ticket(1);
        expect(m.post).toHaveBeenCalledTimes(2);
    });
    it('a resting close that was reduced: after both were read again only what still works counts', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const s = held(cond, 2000) as S0; m.state = s;
            answer(() => { s.trades = [listed('o', 'Submitted', 0)]; return filled(); });
            await ticket();
            vi.setSystemTime(Date.now() + 61_000);
            s.trades = [listed('o', 'Submitted', 0, 1)];
            s.queries.positions = { ...s.queries.positions, updatedAt: Date.now() };
            s.queries.orders = { ...s.queries.orders, updatedAt: Date.now() };
            await expect(ticket(2)).rejects.toMatchObject(refusal);
            await ticket(1);
            expect(m.post).toHaveBeenCalledTimes(2);
        } finally { vi.useRealTimers(); }
    });
    it('not sent, refused by the broker, or cancelled without a fill: can close again', async () => {
        const s = held(cond, 2000) as S0; m.state = s;
        await expect(placeStockOrder(STK, { ...coverOrder, action, order_cond: cond }, S, { creditClose: true, beforeDispatch: () => { throw Object.assign(new Error('x'), { tradingGateRejected: true }); } })).rejects.toThrow('x');
        m.post.mockClear();
        answer(() => ({ order: { id: 'f' }, status: { status: 'Failed', msg: '券商拒絕' } }));
        await expect(close()).rejects.toThrow('券商拒絕');
        answer(() => { s.trades = [listed('o', 'Cancelled', 0, 2)]; return { order: { id: 'o' }, status: { status: 'Cancelled' } }; });
        await close(); answer(filled); await close();
        expect(m.post).toHaveBeenCalledTimes(3);
    });
    it('an order list never loaded or waiting for reconciliation is not an empty one', async () => {
        for (const orders of [{ updatedAt: null, needsReconcile: false }, { updatedAt: 1, needsReconcile: true }]) {
            const s = held(cond, 2000); s.queries.orders = { ...s.queries.orders, ...orders } as never; m.state = s;
            await expect(close()).rejects.toThrow('委託清單尚未確認'); await expect(ticket()).rejects.toThrow('委託清單尚未確認');
        }
        expect(m.post).not.toHaveBeenCalled();
    });
    it('only what was held yesterday is sent; today’s part is named', async () => {
        const s = held(cond, 3000); s.positions[0]!.yd_quantity = 2000; m.state = s;
        const plan = vi.fn();
        await placeStockExitByShares(STK, action, 3000, S, { creditCond: cond, onCreditPlan: plan });
        expect(sent()[0]).toMatchObject({ quantity: 2, order_cond: cond });
        expect(m.confirm.mock.calls[0]![0].note).toContain('今天新增的 1000 股不送');
        expect(plan).toHaveBeenCalledWith({ lots: 2, today: 1000, unsure: 0, odd: 0 });
        resetManualExitHolds(); s.positions[0]!.yd_quantity = 0;
        await expect(close(3000)).rejects.toThrow(`今天${name}`);
        expect(sent()).toHaveLength(1);
    });
    it('part closed today: 昨餘 staying or falling, never more than what is surely left from yesterday', async () => {
        const s = held(cond, 2000) as S0; m.state = s; s.trades = [listed('x', 'Filled', 1)];
        s.positions[0]!.yd_quantity = 3000; await close();           // 3 held yesterday, stays 3
        expect(sent()[0]).toMatchObject({ quantity: 2 });
        resetManualExitHolds(); s.positions[0]!.yd_quantity = 2000;  // fell to 2, or 2 yesterday + 1 new: cannot tell
        const plan = vi.fn();
        await placeStockExitByShares(STK, action, 2000, S, { creditCond: cond, onCreditPlan: plan });
        expect(sent()[1]).toMatchObject({ quantity: 1 });
        expect(plan).toHaveBeenCalledWith({ lots: 1, today: 0, unsure: 1000, odd: 0 });
        expect(m.confirm.mock.calls[1]![0].note).toContain('無法確認是否為昨日留下');
    });
    it('another window: its lock and its unsettled closes count', async () => {
        m.state = held(cond, 2000);
        const other = new BroadcastChannel('sj-credit-close');
        try {
            other.postMessage({ hold: { id: 'w-1', key: `fixture|b|1234567|2330|${cond}`, units: 2000, used: 0, orderId: null, at: Date.now() } });
            await vi.waitFor(async () => expect(creditCloseLots({ account: S, code: '2330', cond }, m.state as never)).toBe(0));
            await expect(close()).rejects.toMatchObject(refusal);
            other.postMessage({ drop: 'w-1' });
            await vi.waitFor(async () => expect(creditCloseLots({ account: S, code: '2330', cond }, m.state as never)).toBe(2));
        } finally { other.close(); }
        vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, run: (l: null) => unknown) => run(null) } });
        await expect(close()).rejects.toThrow('正在送出');
        vi.stubGlobal('navigator', {});
        await expect(close()).rejects.toThrow('Web Locks');
        expect(m.post).not.toHaveBeenCalled();
    });
});
it('a hand-picked 融資賣出 still goes out unchecked, and 「平」 then counts it', async () => {
    m.state = held('MarginTrading', 2000);
    await placeQuickOrder(STK, 'Sell', 100, 2, { account: S, orderCond: 'MarginTrading' });
    await expect(placeStockExitByShares(STK, 'Sell', 2000, S, { creditCond: 'MarginTrading' })).rejects.toMatchObject(refusal);
    expect(sent()).toHaveLength(1);
});

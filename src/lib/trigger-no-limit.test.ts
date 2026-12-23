// Stops of a stock without daily limits (foreign ETFs): never at market, never
// at the placeholder limits. All broker I/O is mocked: no order is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';

const S1: Account = { account_type: 'S', broker_id: 'fixture-broker-S', account_id: 'fixture-account-S',
    person_id: '', signed: true, username: '' };
const F1: Account = { ...S1, account_type: 'F', account_id: 'fixture-account-F' };
const STK = { code: '00646', security_type: 'STK', exchange: 'TSE', limit_up: 99999.95, limit_down: 0.01, reference: 1000 };
const SIM = 'http://sim.invalid|simulation';
const ACCT = { account_type: 'S' as const, broker_id: S1.broker_id, account_id: S1.account_id };

const m = vi.hoisted(() => ({
    tick: null as ((t: { code: string; close: number; simtrade?: boolean }) => void) | null,
    oddTick: null as ((t: { code: string; close: number; simtrade?: boolean }) => void) | null,
    accounts: [] as Account[],
    positions: [] as unknown[],
    positionsAt: null as number | null,
    trades: [] as unknown[],
    rows: [] as unknown[],
    ordersAt: null as number | null,
    ordersReconcile: false,
    place: vi.fn(),
    notify: vi.fn(),
    ensure: vi.fn(),
    cached: null as object | null,
    retain: vi.fn(),
    snapshots: vi.fn(),
    report: null as ((r: unknown) => void) | null,
}));

vi.mock('./runtime', () => ({ getApiBase: () => 'http://sim.invalid' }));
vi.mock('./stream', () => ({
    getStreamStatus: () => 'live',
    subscribeStatusStore: () => () => undefined,
    onOrderEvent: (cb: (r: unknown) => void) => { m.report = cb; return () => undefined; },
    onAnyTick: (cb: typeof m.tick) => { m.tick = cb; return () => undefined; },
    onOddLotTick: (cb: typeof m.tick) => { m.oddTick = cb; return () => undefined; },
    onAnyBidAsk: (cb: (b: unknown) => void) => { (m as Record<string, unknown>).bidask = cb; return () => undefined; },
    onStreamEvent: () => () => undefined,
}));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts,
    selectedStock: m.accounts.find(a => a.account_type === 'S') ?? null,
    selectedFutures: m.accounts.find(a => a.account_type === 'F') ?? null }) }));
vi.mock('./trade', () => ({ notify: m.notify, placeQuickOrder: m.place }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure, getCachedContract: () => m.cached ?? ({ code: '00646', security_type: 'STK', limit_up: 99999.95, limit_down: 0.01 }) }));
vi.mock('./quote-ownership', () => ({ retainQuote: (...args: unknown[]) => { m.retain(...args); return () => undefined; } }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ positions: m.positions, trades: m.trades,
    queries: { positions: { updatedAt: m.positionsAt, needsReconcile: false, error: null },
        orders: { updatedAt: m.ordersAt, needsReconcile: m.ordersReconcile, error: null } } }) }));
vi.mock('./shioaji', () => ({ fetchTrades: async () => m.rows, fetchSnapshots: m.snapshots }));
vi.mock('./protection-env', () => ({
    currentProtectionEnv: () => SIM,
    refreshProtectionEnv: async () => undefined,
    onProtectionEnvChange: () => () => undefined,
    envBase: (env: string) => env.slice(0, env.lastIndexOf('|')),
    reportEnvMatches: () => true,
    watchProtectionEnv: () => undefined,
}));

let engine: typeof import('./trigger-engine');
async function flush() { for (let i = 0; i < 6; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); }
async function boot() {
    vi.resetModules();
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('navigator', { locks: { request: (_n: string, a: unknown, b?: (lock: object | null) => unknown) => {
        const cb = (typeof a === 'function' ? a : b) as (lock: object | null) => unknown;
        if (typeof a === 'function' || !(a as { ifAvailable?: boolean }).ifAvailable) return new Promise(() => undefined);
        const r = cb({}); return Promise.resolve(r instanceof Promise ? undefined : r); } } });
    engine = await import('./trigger-engine');
    engine.startTriggerEngine();
    await flush();
    // the first tick after start decides (#144): not past → normal firing
    m.tick!({ code: '00646', close: 70 });
    await flush();
}
const tick = async (close: number) => { m.tick!({ code: '00646', close }); await flush(); };
// 盤中零股成交（intraday_odd）：零股觸價單只看這個價格來源
const oddTick = async (close: number) => { m.oddTick!({ code: '00646', close }); await flush(); };
const bodies = () => m.notify.mock.calls.map(([n]) => `${(n as { title: string }).title}：${(n as { body: string }).body}`.replace(/[\u2061\u2062\u2063]/g, ''));

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-08T10:00:05+08:00'));
    m.rows = []; m.cached = null;
    m.snapshots.mockReset().mockResolvedValue([{ code: '00646', datetime: '2026-10-08 10:00:00', buy_price: 60, sell_price: 60.1, close: 60.05 }]);
    vi.stubGlobal('BroadcastChannel', undefined);
    m.accounts = [S1, F1]; m.positions = []; m.positionsAt = null; m.trades = []; m.ordersAt = null; m.ordersReconcile = false;
    for (const f of [m.place, m.notify, m.ensure, m.retain]) f.mockReset();
    m.ensure.mockResolvedValue(STK);
    let n = 0;
    m.place.mockImplementation(async () => ({ order: { id: `exit-${++n}` }, status: { status: 'PendingSubmit' } }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('stops of a stock without daily limits', () => {
    const stop = (over = {}) => engine.addTrigger({ code: '00646', condition: 'below', price: 61, action: 'Sell', quantity: 3, kind: 'stop', ...over }, STK as never);
    const call = () => { const [, action, price, qty, opts] = m.place.mock.calls[0]!; return { action, price, qty, orderType: opts.orderType, source: opts.source }; };

    it('whole lots: a limit through the best bid, IOC; the notice says the price', async () => {
        await boot();
        await stop();
        await tick(60.5);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(call()).toEqual({ action: 'Sell', price: 58.2, qty: 3, orderType: 'IOC', source: 'auto' });
        expect(bodies().join()).toContain('限價 58.2 賣');
        expect(bodies().join()).not.toMatch(/→ 市價/);
        // the best prices were watched from the moment it was armed
        expect(m.retain).toHaveBeenCalledWith(expect.objectContaining({ code: '00646' }), 'BidAsk');
    });
    it('零股: the same limit, never 0.01', async () => {
        await boot();
        await stop({ quantity: 300, orderLot: 'IntradayOdd' });
        await oddTick(60.5);
        expect(call()).toMatchObject({ price: 58.2, qty: 300, orderType: 'ROD' });
    });
    it('into the closing auction: ROD', async () => {
        vi.setSystemTime(new Date('2026-10-08T13:24:55+08:00'));
        await boot();
        await stop();
        await tick(60.5);
        expect(call()).toMatchObject({ orderType: 'ROD' });
    });
    it('no quote in a second: sent at 10% through the trade that fired it', async () => {
        m.snapshots.mockReturnValue(new Promise(() => undefined));
        await boot();
        await stop();
        await tick(60);
        expect(m.place).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1000);
        expect(call()).toMatchObject({ price: 54, orderType: 'IOC' });
    });
    const cancelReport = (cancelled: number) => m.report!({ eventId: 'c1', ts: 1, kind: 'order', market: 'stock', id: 'exit-1', opType: 'Cancel', opCode: '00',
        failed: false, code: '00646', action: 'Sell', quantity: 3, cancelQuantity: cancelled,
        raw: { data: { StockOrder: { order: { id: 'exit-1', account: ACCT }, contract: { code: '00646' }, status: { cancel_quantity: cancelled } } } } });
    it('the Cancel report comes before the deals: only what did not fill is told', async () => {
        await boot();
        await stop();
        await tick(60.5);
        cancelReport(1);
        await flush();
        expect(bodies().join()).not.toContain('沒有成交');
        m.report!({ eventId: 'd1', kind: 'deal', market: 'stock', tradeId: 'exit-1', code: '00646', action: 'Sell', quantity: 2, price: 60, ts: 1,
            raw: { data: { StockDeal: { ...ACCT, code: '00646', exchange_seq: 'd1' } } } });
        await vi.advanceTimersByTimeAsync(60_000);
        const told = bodies().filter(b => b.includes('沒有全部成交'));
        expect(told).toHaveLength(1);
        expect(told[0]).toContain('剩餘 1 張沒有成交');
    });
    it('the deals never arrive: no number, check first', async () => {
        await boot();
        await stop();
        await tick(60.5);
        cancelReport(1);
        await vi.advanceTimersByTimeAsync(60_000);
        const told = bodies().filter(b => b.includes('沒有全部成交'));
        expect(told).toHaveLength(1);
        expect(told[0]).toContain('成交數量還無法確認');
        expect(told[0]).not.toMatch(/剩餘 \d/);
    });
    it('a send without an answer, found later: still a limit exit, so what did not fill is told', async () => {
        await boot();
        m.place.mockRejectedValueOnce(Object.assign(new Error('逾時'), { mutationOutcomeUnknown: true, orderId: 'exit-1' }));
        await stop();
        await tick(60.5);
        expect(engine.getExits()[0]).toMatchObject({ status: 'unknown', orderId: 'exit-1', noLimit: true });
        m.rows = [{ contract: { code: '00646' }, order: { id: 'exit-1', account: ACCT, quantity: 3, action: 'Sell' },
            status: { status: 'Cancelled', deal_quantity: 1, cancel_quantity: 2, deals: [{ seq: 'd1', price: 60, quantity: 1, ts: 1 }] } }];
        await vi.advanceTimersByTimeAsync(90_000);
        expect(bodies().filter(b => b.includes('出場單沒有全部成交'))).toEqual([expect.stringContaining('剩餘 2 張沒有成交')]);
        expect(m.place).toHaveBeenCalledTimes(1);
    });
    it('what an IOC leaves unfilled is told, and not sent again', async () => {
        await boot();
        await stop();
        await tick(60.5);
        m.rows = [{ contract: { code: '00646' }, order: { id: 'exit-1', account: ACCT, quantity: 3, action: 'Sell' },
            status: { status: 'Cancelled', deal_quantity: 1, cancel_quantity: 2, deals: [{ seq: 'd1', price: 60, quantity: 1, ts: 1 }] } }];
        await vi.advanceTimersByTimeAsync(10_000);
        expect(bodies().join()).toMatch(/出場單沒有全部成交：00646 剩餘 2 張沒有成交/);
        expect(m.place).toHaveBeenCalledTimes(1);
    });
});

describe('stops of a stock matched by periodic call auction', () => {
    const P = { ...STK, limit_up: 66, limit_down: 54, reference: 60, disposition_match_interval_min: 5 };
    const stop = () => engine.addTrigger({ code: '00646', condition: 'below', price: 61, action: 'Sell', quantity: 3, kind: 'stop' }, P as never);

    it('a limit ROD at the price limit; it rests until the next match, which is normal', async () => {
        m.ensure.mockResolvedValue(P);
        await boot();
        await stop();
        await tick(60.5);
        const [, , price, qty, opts] = m.place.mock.calls[0]!;
        expect([price, qty, opts.orderType]).toEqual([54, 3, 'ROD']);
        expect(m.snapshots).not.toHaveBeenCalled();
        expect(bodies().join()).toContain('等下一次撮合（約每 5 分鐘）');
        m.notify.mockClear();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(engine.getExits()[0]).toMatchObject({ status: 'working' });
        expect(engine.getExits()[0]!.detail).toContain('等下一次撮合');
        expect(m.notify).not.toHaveBeenCalled();
        expect(m.place).toHaveBeenCalledTimes(1);
    });
    it("觸價後限價 in a 'fill' OCO: ROD (an IOC would be refused with the stop used up); the other side waits, and that is said", async () => {
        m.ensure.mockResolvedValue(P);
        await boot();
        const leg = { code: '00646', action: 'Sell' as const, quantity: 3, group: 'g1', ocoMode: 'fill' as const, send: { type: 'LMT' as const, ticks: 0 } };
        await engine.addTrigger({ ...leg, condition: 'below', price: 61, kind: 'stop' }, P as never);
        await engine.addTrigger({ ...leg, condition: 'above', price: 65, kind: 'take' }, P as never);
        await tick(60.5);
        expect(m.place).toHaveBeenCalledTimes(1);
        const [, , price, qty, opts] = m.place.mock.calls[0]!;
        expect([price, qty, opts.orderType]).toEqual([61, 3, 'ROD']);
        expect(bodies().join()).toContain('成交或取消前，另一邊先不盯價');
        expect(engine.getExits()[0]).toMatchObject({ status: 'working' });
    });
    const oco = (mode: 'trigger' | 'fill', send?: { type: 'LMT'; ticks: number }) => (['below', 'above'] as const).map(condition => ({
        code: '00646', condition, price: condition === 'below' ? 61 : 65, action: 'Sell' as const, quantity: 3,
        kind: condition === 'below' ? 'stop' as const : 'take' as const, group: 'g2', ocoMode: mode, ...(send ? { send } : {}) }));
    it("a new 二擇一 of 觸價後限價 legs that waits for fills is refused, and says what to choose; the others are made", async () => {
        await boot();
        const LMT = { type: 'LMT' as const, ticks: 0 };
        expect(await engine.addTriggerGroup(oco('fill', LMT), P as never)).toBeNull();
        expect(engine.getTriggers()).toHaveLength(0);
        expect(bodies().join()).toMatch(/分盤集合競價.*市價.*任一觸發就刪除/);
        expect(await engine.addTriggerGroup(oco('trigger', LMT), P as never)).toHaveLength(2);
    });
    it('a leg of such a 二擇一 is not changed to 觸價後限價; its price still can be', async () => {
        await boot();
        const [stopLeg] = (await engine.addTriggerGroup(oco('fill'), P as never))!;
        m.cached = P;
        await expect(engine.modifyTrigger(stopLeg!.id, { send: { type: 'LMT', ticks: 0 } })).rejects.toThrow('分盤集合競價');
        await engine.modifyTrigger(stopLeg!.id, { price: 60 });
        expect(engine.getTriggers().find(x => x.id === stopLeg!.id)).toMatchObject({ price: 60 });
        expect(engine.getTriggers().find(x => x.id === stopLeg!.id)!.send).toBeUndefined();
    });
    it('a leg left alone in such a 二擇一 can be changed to 觸價後限價: nothing waits for it', async () => {
        await boot();
        const [stopLeg, takeLeg] = (await engine.addTriggerGroup(oco('fill'), P as never))!;
        m.cached = P;
        await engine.removeTrigger(takeLeg!.id);
        await engine.modifyTrigger(stopLeg!.id, { send: { type: 'LMT', ticks: 0 } });
        expect(engine.getTriggers()).toMatchObject([{ id: stopLeg!.id, send: { type: 'LMT', ticks: 0 } }]);
    });
    it('a chart exit pairing with a 觸價後限價 one is made, and says the other side waits while the limit rests', async () => {
        m.cached = P;
        m.positions = [{ code: '00646', direction: 'Buy', quantity: 3000, cond: 'Cash', account: ACCT }]; m.positionsAt = Date.now();
        await boot();
        const exit = (kind: 'stop' | 'take', price: number) => engine.addChartExit({ code: '00646', condition: kind === 'stop' ? 'below' : 'above', price,
            action: 'Sell', quantity: 3, kind }, P as never);
        const stopLeg = await exit('stop', 61);
        await engine.modifyTrigger(stopLeg!.id, { send: { type: 'LMT', ticks: 0 } });
        m.notify.mockClear();
        expect(await exit('take', 65)).toBeTruthy();
        expect(engine.getTriggers().map(x => x.ocoMode)).toEqual(['fill', 'fill']);
        expect(bodies().join()).toContain('成交或取消前，另一邊先不盯價');
        // both at market style: nothing to say
        await engine.modifyTrigger(stopLeg!.id, { send: { type: 'MKT' } });
        m.notify.mockClear();
        await exit('take', 64);
        expect(bodies().join()).not.toContain('另一邊先不盯價');
    });
    it('its lots stay reserved: another stop does not sell them again', async () => {
        m.ensure.mockResolvedValue(P);
        m.positions = [{ code: '00646', direction: 'Buy', quantity: 3000, cond: 'Cash', account: ACCT }]; m.positionsAt = Date.now();
        await boot();
        for (const price of [61, 59])
            await engine.addTrigger({ code: '00646', condition: 'below', price, action: 'Sell', quantity: 3, kind: 'stop', closeOnly: true }, P as never);
        await tick(60.5);
        await tick(58);
        const sold = m.place.mock.calls.reduce((n, c) => n + (c[3] as number), 0);
        expect(sold).toBe(3);
    });
});

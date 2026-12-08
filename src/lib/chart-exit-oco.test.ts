// K 線圖停損停利配成二擇一（addChartExit）：在視窗的觸價引擎跑，一邊成交後
// 另一邊扣掉成交數量；期貨一律平倉；股票出場以觸發時的持股為上限。
// 客訴情境（TMF）：多單停利成交、價格回落，停損不能再賣一次變空單。
// All broker I/O is mocked: no order is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';

const F1: Account = { account_type: 'F', broker_id: 'fixture-broker-F', account_id: 'fixture-account-F', person_id: '', signed: true, username: '' };
const S1: Account = { account_type: 'S', broker_id: 'fixture-broker-S', account_id: 'fixture-account-S', person_id: '', signed: true, username: '' };
const TMF = { code: 'TMFR1', target_code: 'TMFL6', security_type: 'FUT', exchange: 'TAIFEX' };
const STK = { code: '2330', target_code: null, security_type: 'STK', exchange: 'TSE', limit_up: 1100, limit_down: 900 };
const SIM = 'http://sim.invalid|simulation';

const m = vi.hoisted(() => ({
    tick: null as ((t: { code: string; close: number; simtrade?: boolean }) => void) | null,
    accounts: [] as Account[],
    positions: [] as unknown[],
    trades: [] as unknown[],
    coverRoom: 0,
    place: vi.fn(),
    notify: vi.fn(),
    ensure: vi.fn(),
}));

vi.mock('./runtime', () => ({ getApiBase: () => 'http://sim.invalid' }));
vi.mock('./stream', () => ({
    getStreamStatus: () => 'live',
    subscribeStatusStore: () => () => undefined,
    onOrderEvent: () => () => undefined,
    onAnyTick: (cb: typeof m.tick) => { m.tick = cb; return () => undefined; },
    onOddLotTick: () => () => undefined,
    onAnyBidAsk: () => () => undefined,
    onStreamEvent: () => () => undefined,
}));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts,
    selectedFutures: m.accounts.find(a => a.account_type === 'F') ?? null, selectedStock: m.accounts.find(a => a.account_type === 'S') ?? null }) }));
vi.mock('./trade', () => ({ notify: m.notify, placeQuickOrder: m.place }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure, getCachedContract: () => undefined }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ positions: m.positions, trades: [],
    queries: { positions: { updatedAt: 1, needsReconcile: false, error: null }, orders: { updatedAt: 1, needsReconcile: false, error: null } } }) }));
vi.mock('./shioaji', () => ({ fetchTrades: async () => m.trades }));
vi.mock('./flash-order-totals', async (importOriginal) => ({ ...await importOriginal<typeof import('./flash-order-totals')>(),
    accountCoverRoom: () => m.coverRoom }));
vi.mock('./protection-env', () => {
    const envBase = (env: string) => env.slice(0, env.lastIndexOf('|'));
    return {
        currentProtectionEnv: () => SIM,
        refreshProtectionEnv: async () => undefined,
        onProtectionEnvChange: () => () => undefined,
        envBase,
        reportEnvMatches: (env: string, base: string) => envBase(env) === base,
        watchProtectionEnv: () => undefined,
    };
});

let engine: typeof import('./trigger-engine');

async function boot() {
    vi.resetModules();
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('navigator', { locks: { request: (_n: string, a: unknown, b?: (lock: object | null) => unknown) => {
        const cb = (typeof a === 'function' ? a : b) as (lock: object | null) => unknown;
        if (typeof a === 'function' || !(a as { ifAvailable?: boolean }).ifAvailable) return new Promise(() => undefined);
        const r = cb({}); return Promise.resolve(r instanceof Promise ? undefined : r); } } });
    m.tick = null;
    engine = await import('./trigger-engine');
    engine.startTriggerEngine();
    await flush();
}
async function flush() { for (let i = 0; i < 6; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); }
const tick = async (code: string, close: number) => { m.tick!({ code, close }); await flush(); };
const legs = () => engine.getTriggers();
const leg = (kind: 'stop' | 'take') => legs().find(t => t.kind === kind)!;
const fill = async (rec: { orderId?: string }, status: string, filled: number, cancelled: number) => {
    const row = { order: { id: rec.orderId, account: null }, status: { status, deal_quantity: filled, cancel_quantity: cancelled,
        deals: filled ? [{ seq: 's1', quantity: filled, price: 1, ts: 1 }] : [] } };
    m.trades = [row];
    engine.applyExitTrade(row as never);
    await flush();
};

/** A long TMF position of `qty` protected from the chart: stop 22900 / take 23100. */
async function longTmf(qty = 2) {
    m.positions = [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity: qty, price: 23000, last_price: 23000, pnl: 0, account: F1 }];
    await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: qty, kind: 'stop', octype: 'Cover' }, TMF as never);
    await engine.addChartExit({ code: 'TMFR1', condition: 'above', price: 23100, action: 'Sell', quantity: qty, kind: 'take', octype: 'Cover' }, TMF as never);
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('BroadcastChannel', undefined);
    m.accounts = [F1, S1]; m.positions = []; m.trades = []; m.coverRoom = 0;
    for (const f of [m.place, m.notify, m.ensure]) f.mockReset();
    m.ensure.mockImplementation(async (code: string) => (code === '2330' ? STK : TMF));
    let n = 0;
    m.place.mockImplementation(async (...args: unknown[]) => {
        (args[4] as { beforeSend?: () => void } | undefined)?.beforeSend?.();
        return { order: { id: `exit-${++n}` }, status: { status: 'PendingSubmit' } };
    });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('chart stop / take pair as an OCO', () => {
    it('the second side pairs with the first: one group, 成交後刪對應數量, window engine, close only', async () => {
        await boot();
        await longTmf();
        expect(legs()).toHaveLength(2);
        expect(leg('stop').group).toBeTruthy();
        expect(leg('stop').group).toBe(leg('take').group);
        expect(legs().every(t => t.ocoMode === 'fill' && t.closeOnly && t.octype === 'Cover')).toBe(true);
        expect(m.notify.mock.calls.map(([n]) => n.title)).toContain('停損停利已配成二擇一');
    });

    it('TMF long: take fills, price falls back — the stop is gone and never sells again (no short)', async () => {
        await boot();
        await longTmf(2);
        await tick('TMFR1', 23000);
        await tick('TMFR1', 23100); // take fires
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(m.place.mock.calls[0]!.slice(1, 4)).toEqual(['Sell', null, 2]);
        expect(m.place.mock.calls[0]![4]).toMatchObject({ ocType: 'Cover', bypassRisk: true });
        expect(leg('stop').ocoLock).toBeTruthy();
        await tick('TMFR1', 22800); // locked meanwhile: the stop does not fire
        expect(m.place).toHaveBeenCalledTimes(1);
        await fill(engine.getExits()[0]!, 'Filled', 2, 0);
        expect(legs()).toHaveLength(0);
        await tick('TMFR1', 22900);
        await tick('TMFR1', 22700);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('partial fill: the stop keeps only what is still held', async () => {
        await boot();
        await longTmf(3);
        await tick('TMFR1', 23000);
        await tick('TMFR1', 23100);
        await fill(engine.getExits()[0]!, 'Cancelled', 2, 1); // IOC: 2 filled, 1 cancelled
        await vi.advanceTimersByTimeAsync(engine.OCO_SETTLE_MS + 10);
        expect(legs()).toHaveLength(1);
        expect(leg('stop').quantity).toBe(1);
        expect(leg('stop').ocoLock).toBeUndefined();
        m.positions = [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity: 1, price: 23000, last_price: 23000, pnl: 0, account: F1 }];
        await tick('TMFR1', 23000);
        await tick('TMFR1', 22900);
        expect(m.place).toHaveBeenCalledTimes(2);
        expect(m.place.mock.calls[1]!.slice(1, 4)).toEqual(['Sell', null, 1]);
    });

    it('TMF short: the stop buys above, the take below; the stop firing removes what filled from the take', async () => {
        await boot();
        m.positions = [{ id: 1, code: 'TMFL6', direction: 'Sell', quantity: 1, price: 23000, last_price: 23000, pnl: 0, account: F1 }];
        await engine.addChartExit({ code: 'TMFR1', condition: 'above', price: 23100, action: 'Buy', quantity: 1, kind: 'stop', octype: 'Cover' }, TMF as never);
        await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22900, action: 'Buy', quantity: 1, kind: 'take', octype: 'Cover' }, TMF as never);
        expect(leg('stop').group).toBe(leg('take').group);
        await tick('TMFR1', 23000);
        await tick('TMFR1', 23100);
        expect(m.place.mock.calls[0]!.slice(1, 4)).toEqual(['Buy', null, 1]);
        await fill(engine.getExits()[0]!, 'Filled', 1, 0);
        await tick('TMFR1', 22800);
        expect(legs()).toHaveLength(0);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('stock: a sell exit is capped by the shares still held when it fires', async () => {
        await boot();
        m.positions = [{ id: 1, code: '2330', direction: 'Buy', quantity: 2000, price: 1000, last_price: 1000, pnl: 0, yd_quantity: 2000, cond: 'Cash', account: S1 }];
        await engine.addChartExit({ code: '2330', condition: 'below', price: 990, action: 'Sell', quantity: 2, kind: 'stop' }, STK as never);
        await engine.addChartExit({ code: '2330', condition: 'above', price: 1010, action: 'Sell', quantity: 2, kind: 'take' }, STK as never);
        expect(leg('stop').group).toBe(leg('take').group);
        // one lot sold elsewhere meanwhile
        m.positions = [{ id: 1, code: '2330', direction: 'Buy', quantity: 1000, price: 1000, last_price: 1000, pnl: 0, yd_quantity: 1000, cond: 'Cash', account: S1 }];
        await tick('2330', 1000);
        await tick('2330', 990);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(m.place.mock.calls[0]!.slice(1, 4)).toEqual(['Sell', null, 1]);
    });

    it('futures: what is still held when it fires caps the Cover; nothing held — not sent', async () => {
        await boot();
        await longTmf(3);
        // two contracts closed elsewhere meanwhile
        m.positions = [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity: 1, price: 23000, last_price: 23000, pnl: 0, account: F1 }];
        await tick('TMFR1', 23000);
        await tick('TMFR1', 22900);
        expect(m.place.mock.calls[0]!.slice(1, 4)).toEqual(['Sell', null, 1]);
        expect(m.place.mock.calls[0]![4]).toMatchObject({ ocType: 'Cover' });

        await boot();
        await longTmf(1);
        m.positions = [];
        await tick('TMFR1', 23000);
        await tick('TMFR1', 22900);
        expect(m.place).toHaveBeenCalledTimes(1); // only the first case's
        expect(engine.getExits()[0]).toMatchObject({ status: 'not-sent', detail: expect.stringContaining('已沒有可平倉的部位') });
    });

    it('stock 回補 of a 當沖先賣: capped by what is still to cover when it fires', async () => {
        await boot();
        m.coverRoom = 2;
        await engine.addChartExit({ code: '2330', condition: 'above', price: 1010, action: 'Buy', quantity: 2, kind: 'stop' }, STK as never);
        await engine.addChartExit({ code: '2330', condition: 'below', price: 990, action: 'Buy', quantity: 2, kind: 'take' }, STK as never);
        expect(leg('stop').group).toBe(leg('take').group);
        m.coverRoom = 1; // one lot covered by hand meanwhile
        await tick('2330', 1000);
        await tick('2330', 1010);
        expect(m.place.mock.calls[0]!.slice(1, 4)).toEqual(['Buy', null, 1]);
    });

    it('the executor re-checks the position: nothing held there — not created', async () => {
        await boot();
        m.positions = [];
        const made = await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 1, kind: 'stop', octype: 'Cover' }, TMF as never);
        expect(made).toBeNull();
        expect(legs()).toHaveLength(0);
        m.positions = [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity: 1, price: 23000, last_price: 23000, pnl: 0, account: F1 }];
        await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 4, kind: 'stop', octype: 'Cover' }, TMF as never);
        expect(leg('stop').quantity).toBe(1);
    });

    it('does not pair with another product or a trigger made elsewhere; the same side again replaces the old one', async () => {
        await boot();
        m.positions = [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity: 2, price: 23000, last_price: 23000, pnl: 0, account: F1 }];
        // a plain (non-chart) take does not take part
        await engine.addTrigger({ code: 'TMFR1', condition: 'above', price: 23200, action: 'Sell', quantity: 1, kind: 'take' }, TMF as never);
        await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 1, kind: 'stop', octype: 'Cover' }, TMF as never);
        await vi.advanceTimersByTimeAsync(10);
        // the stop again: the new one replaces the old one
        await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22800, action: 'Sell', quantity: 1, kind: 'stop', octype: 'Cover' }, TMF as never);
        expect(legs().filter(t => t.closeOnly).map(t => t.price)).toEqual([22800]);
        expect(legs().every(t => !t.group)).toBe(true);
        // the take pairs with the stop
        await engine.addChartExit({ code: 'TMFR1', condition: 'above', price: 23100, action: 'Sell', quantity: 1, kind: 'take', octype: 'Cover' }, TMF as never);
        const group = leg('stop').group;
        expect(group).toBeTruthy();
        expect(legs().filter(t => t.group).map(t => t.price).sort()).toEqual([22800, 23100]);
        // the take again: it takes the old one's place in the same 二擇一
        await engine.addChartExit({ code: 'TMFR1', condition: 'above', price: 23150, action: 'Sell', quantity: 1, kind: 'take', octype: 'Cover' }, TMF as never);
        expect(legs().filter(t => t.closeOnly).map(t => [t.kind, t.price, t.group, t.ocoMode]).sort())
            .toEqual([['stop', 22800, group, 'fill'], ['take', 23150, group, 'fill']]);
        expect(legs().find(t => !t.closeOnly)!.group).toBeUndefined();
        // the replaced take never fires
        await tick('TMFR1', 23000);
        await tick('TMFR1', 23120);
        expect(m.place).not.toHaveBeenCalled();
    });

    it('the fired side clicked again while the other waits for its fills: refused, nothing made', async () => {
        await boot();
        await longTmf(2);
        await tick('TMFR1', 23000);
        await tick('TMFR1', 23100); // the take fires and leaves the list
        expect(legs().map(t => t.kind)).toEqual(['stop']);
        expect(await engine.addChartExit({ code: 'TMFR1', condition: 'above', price: 23200, action: 'Sell', quantity: 2, kind: 'take', octype: 'Cover' }, TMF as never)).toBeNull();
        expect(legs().map(t => t.kind)).toEqual(['stop']);
        expect(m.notify.mock.calls.at(-1)![0].body).toContain('在等另一邊的成交結果');
    });

    it('a side whose 二擇一 already fired is not replaced (said why); the waiting side is kept', async () => {
        await boot();
        await longTmf(2);
        await tick('TMFR1', 23000);
        await tick('TMFR1', 23100); // the take fires; the stop waits for its fills
        expect(leg('stop').ocoLock).toBeTruthy();
        const made = await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22800, action: 'Sell', quantity: 2, kind: 'stop', octype: 'Cover' }, TMF as never);
        expect(made).toBeNull();
        expect(leg('stop').price).toBe(22900);
        expect(m.notify.mock.calls.map(([n]) => n.body).join()).toContain('正在等成交結果，沒有取代');
    });

    it('replace refusal: 待確認 or a fired side of its 二擇一', () => {
        const base = { id: 'a', code: 'TMFR1', condition: 'below' as const, price: 22900, action: 'Sell' as const, quantity: 1, kind: 'stop' as const };
        expect(engine.chartExitReplaceProblem(base, [])).toBeNull();
        expect(engine.chartExitReplaceProblem({ ...base, pending: { price: 22890, at: 1 } }, [])).toContain('待確認中');
        expect(engine.chartExitReplaceProblem(base, [{ ...base, id: 'b', kind: 'take', ocoLock: 'x' }])).toContain('等成交結果');
    });

    it('the 近月 chart and the month chart of the same contract are one position', async () => {
        await boot();
        m.positions = [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity: 1, price: 23000, last_price: 23000, pnl: 0, account: F1 }];
        await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 1, kind: 'stop', octype: 'Cover' }, TMF as never);
        await engine.addChartExit({ code: 'TMFL6', condition: 'above', price: 23100, action: 'Sell', quantity: 1, kind: 'take', octype: 'Cover' },
            { ...TMF, code: 'TMFL6', target_code: null } as never);
        expect(leg('stop').group).toBeTruthy();
        expect(leg('take').group).toBe(leg('stop').group);
    });

    it('a side whose partner was removed pairs again with a new one', async () => {
        await boot();
        await longTmf(1);
        await engine.removeTrigger(leg('take').id);
        expect(legs()).toHaveLength(1);
        await engine.addChartExit({ code: 'TMFR1', condition: 'above', price: 23200, action: 'Sell', quantity: 1, kind: 'take', octype: 'Cover' }, TMF as never);
        expect(leg('take').group).toBe(leg('stop').group);
    });
});

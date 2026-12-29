// #568 出場單「取消先到、成交晚到」時，同一部位的另一張觸價單不能把已成交的口數再送一次；
// 反過來，保護單不能因此延後、少送或不送。All broker I/O is mocked: no order is sent.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeOrderEvent, type OrderEventReport } from './order-report';
import fixture from './fixtures/native-simulation-bracket-reports-1.7.6.json';
import type { Account } from './types/portfolio';

const F1: Account = { account_type: 'F', broker_id: 'fixture-broker-F', account_id: 'fixture-account-F', person_id: '', signed: true, username: '' };
const S1: Account = { account_type: 'S', broker_id: 'fixture-broker-S', account_id: 'fixture-account-S', person_id: '', signed: true, username: '' };
const TMF = { code: 'TMFR1', target_code: 'TMFL6', security_type: 'FUT', exchange: 'TAIFEX' };
const STK = { code: '2330', target_code: null, security_type: 'STK', exchange: 'TSE', limit_up: 1100, limit_down: 900 };
const SIM = 'http://sim.invalid|simulation';

const m = vi.hoisted(() => ({
    order: null as ((r: OrderEventReport) => void) | null,
    refreshed: vi.fn(),
    dirty: false,
    reasons: [] as string[],
    /** The last positions read, before the App's own count. */
    asRead: 0,
    unshown: null as { missing: unknown[]; maybe: unknown[] } | null,
    updatedAt: 1,
    live: true,
    statusChanged: null as (() => void) | null,
    cached: undefined as unknown,
    heartbeat: null as (() => void) | null,
    tick: null as ((t: { code: string; close: number; simtrade?: boolean }) => void) | null,
    accounts: [] as Account[],
    positions: [] as unknown[],
    trades: [] as unknown[],
    place: vi.fn(),
    notify: vi.fn(),
    ensure: vi.fn(),
}));

vi.mock('./runtime', () => ({ getApiBase: () => 'http://sim.invalid' }));
vi.mock('./stream', () => ({
    getStreamStatus: () => m.live ? 'live' : 'reconnecting',
    subscribeStatusStore: (cb: () => void) => { m.statusChanged = cb; return () => undefined; },
    onOrderEvent: (cb: (r: OrderEventReport) => void) => { m.order = cb; return () => undefined; },
    onAnyTick: (cb: typeof m.tick) => { m.tick = cb; return () => undefined; },
    onOddLotTick: () => () => undefined,
    onAnyBidAsk: () => () => undefined,
    onStreamEvent: (_e: string, cb: () => void) => { m.heartbeat = cb; return () => undefined; },
}));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts,
    selectedFutures: m.accounts.find(a => a.account_type === 'F') ?? null, selectedStock: m.accounts.find(a => a.account_type === 'S') ?? null }) }));
vi.mock('./trade', () => ({ notify: m.notify, placeQuickOrder: m.place }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure, getCachedContract: () => m.cached }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./trading-state', () => ({ refreshTradingState: async () => undefined, getTradingState: () => ({ positions: m.positions, trades: m.trades,
    queries: { positions: { updatedAt: m.updatedAt, needsReconcile: m.dirty, error: null, reasons: m.reasons }, orders: { updatedAt: 1, needsReconcile: false, error: null } } }) }));
vi.mock('./stock-holdings', () => ({ sharesAsRead: () => m.asRead }));
vi.mock('./position-ledger', () => ({ unshownFuturesDeals: () => m.unshown }));
vi.mock('./shioaji', () => ({ fetchTrades: async (_t: string, _a: unknown, o: { refresh: boolean }) => o.refresh ? m.refreshed() : [] }));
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

let store = new Map<string, string>();
async function boot(keep = false) {
    const now = Date.now();
    vi.clearAllTimers(); // the previous window is gone; this also rewinds the clock
    vi.setSystemTime(now);
    vi.resetModules();
    if (!keep) store = new Map();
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

const [fDeal, fNew] = (fixture as unknown[]).map(f => normalizeOrderEvent(f)!);
function edit(r: OrderEventReport, patch: Record<string, unknown>): OrderEventReport {
    const raw = r.raw as { state: string; data: Record<string, Record<string, unknown>> };
    return normalizeOrderEvent({ ...raw, data: { [raw.state]: { ...raw.data[raw.state], ...patch } } })!;
}
let seq = 0;
const emit = async (r: OrderEventReport) => { m.order!(r); await flush(); };
const operation = (op: string, cancel?: number, code = '00') => emit(edit(fNew!, {
    order: { id: 'exit-1', quantity: 5, account: F1, action: 'Sell' }, contract: { code: 'TMF', full_code: 'TMFL6' },
    operation: { op_type: op, op_code: code, op_msg: '' }, status: { cancel_quantity: cancel }, event_id: `v1:FO:S:R:${++seq}` }));
const deal = (quantity: number, no = `d${quantity}`) => emit(edit(fDeal!, { trade_id: 'exit-1', exchange_seq: no, quantity, action: 'Sell',
    code: 'TMF', full_code: 'TMFL6', broker_id: F1.broker_id, account_id: F1.account_id, event_id: `v1:FD:S:R:${++seq}` }));
const hold = (quantity: number) => { m.positions = quantity ? [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity, price: 23000, last_price: 23000, pnl: 0, account: F1 }] : []; };
const row = (status: string, filled: number, cancelled: number) => ({ contract: { code: 'TMFL6' }, order: { id: 'exit-1', action: 'Sell', quantity: 5, account: F1 },
    status: { status, deal_quantity: filled, cancel_quantity: cancelled, deals: filled ? [{ seq: `d${filled}`, quantity: filled, price: 1, ts: 1 }] : [] } });
const armed = () => engine.getTriggers();
let orders = 0;
/** Quantities sent, in order. */
const sent = () => m.place.mock.calls.map(c => c[3]);

// 冷轉譯先在 hook 裡（較長逾時）做完
beforeAll(async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('BroadcastChannel', undefined);
    await import('./trigger-engine');
    vi.unstubAllGlobals();
}, 60_000);

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00')); // a stop that waited is sent only in session
    vi.stubGlobal('BroadcastChannel', undefined);
    m.accounts = [F1, S1]; m.positions = []; m.asRead = 0; m.trades = []; m.dirty = false; m.reasons = []; m.unshown = null; m.updatedAt = 1; m.live = true; m.cached = undefined;
    for (const f of [m.place, m.notify, m.ensure, m.refreshed]) f.mockReset();
    m.refreshed.mockResolvedValue([]);
    m.ensure.mockImplementation(async (code: string) => (code === '2330' ? STK : TMF));
    orders = 0;
    m.place.mockImplementation(async () => ({ order: { id: `exit-${++orders}` }, status: { status: 'PendingSubmit' } }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Long 5: stop A (5 lots, 22900) has fired; the chart stop B (5 lots, 22800) still watches. */
async function firstFired(held = 5) {
    orders = 0;
    await boot();
    hold(held);
    await engine.addTrigger({ code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 5, kind: 'stop', octype: 'Cover' }, TMF as never);
    await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22800, action: 'Sell', quantity: 5, kind: 'stop', octype: 'Cover' }, TMF as never);
    await tick('TMFR1', 23000);
    await tick('TMFR1', 22900);
    expect(sent()).toEqual([5]);
    m.trades = [row('Submitted', 0, 0)];
}

const stock = (shares: number) => { m.positions = [{ id: 1, code: '2330', direction: 'Buy', quantity: shares, price: 1000, last_price: 1000, pnl: 0, yd_quantity: shares, cond: 'Cash', account: S1 }]; };
const stockRow = (filled: number, cancelled: number) => ({ contract: { code: '2330' }, order: { id: 'exit-1', action: 'Sell', quantity: 2, account: S1 },
    status: { status: 'Cancelled', deal_quantity: filled, cancel_quantity: cancelled, deals: filled ? [{ seq: `d${filled}`, quantity: filled, price: 1, ts: 1 }] : [] } });
/** Stop A (2 lots, 990) has fired; stop B (2 lots, 980) still watches. */
async function stockFired(second: 'chart' | 'plain', shares: number) {
    orders = 0;
    m.place.mockClear();
    await boot();
    stock(shares);
    await engine.addTrigger({ code: '2330', condition: 'below', price: 990, action: 'Sell', quantity: 2, kind: 'stop' }, STK as never);
    await (second === 'chart' ? engine.addChartExit : engine.addTrigger)({ code: '2330', condition: 'below', price: 980, action: 'Sell', quantity: 2, kind: 'stop' }, STK as never);
    await tick('2330', 1000);
    await tick('2330', 990);
    expect(sent()).toEqual([2]);
}
const listed = (trade: unknown) => engine.applyExitTrade(trade as never);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('a stock position in doubt (待對帳)', () => {
    const fire = async (action: 'Buy' | 'Sell', quantity: number) => {
        m.place.mockClear();
        m.notify.mockClear();
        await boot();
        engine.armBracketGroup({ group: 'b', bracketId: 'b', env: SIM, account: { account_type: 'S', broker_id: S1.broker_id, account_id: S1.account_id },
            code: '2330', orderCode: '2330', entryAction: action === 'Sell' ? 'Buy' : 'Sell', stopPrice: action === 'Sell' ? 970 : 1030, takePrice: null, quantity });
        await tick('2330', 1000);
        await tick('2330', action === 'Sell' ? 970 : 1030);
    };
    const doubt = (doubtful: number) => { m.positions = m.positions.map(p => ({ ...(p as object), doubtful })); };
    const short = (shares: number) => { stock(shares); m.positions = m.positions.map(p => ({ ...(p as object), direction: 'Sell' })); };
    const told = () => m.notify.mock.calls.map(([n]) => n as { kind: string; body: string }).map(n => n.body).join();

    it('a sell stop uses the whole row: a wrong doubt must not leave shares unprotected', async () => {
        stock(5000);
        doubt(3000);
        m.asRead = 5000;
        await fire('Sell', 5);
        expect(sent()).toEqual([5]);
    });

    it('two stops (2 and 3 lots) on 5 in doubt: both are sent', async () => {
        await boot();
        stock(5000);
        doubt(3000);
        m.asRead = 5000;
        for (const [group, stopPrice, quantity] of [['b1', 970, 2], ['b2', 960, 3]] as const) {
            engine.armBracketGroup({ group, bracketId: group, env: SIM, account: { account_type: 'S', broker_id: S1.broker_id, account_id: S1.account_id },
                code: '2330', orderCode: '2330', entryAction: 'Buy', stopPrice, takePrice: null, quantity });
        }
        await tick('2330', 1000);
        await tick('2330', 970);
        await tick('2330', 960);
        expect(sent()).toEqual([2, 3]);
    });

    it('a doubt larger than the row left: the row is still sold', async () => {
        stock(2000);
        doubt(3000);
        await fire('Sell', 2);
        expect(sent()).toEqual([2]);
    });

    it('nothing certain, by the count of the App: it sells what the broker states', async () => {
        stock(3000);
        doubt(3000);
        m.asRead = 3000;
        await fire('Sell', 3);
        expect(sent()).toEqual([3]);

        m.positions = []; // counted as sold out
        await fire('Sell', 3);
        expect(sent()).toEqual([3]);

        stock(500); // less than a lot
        await fire('Sell', 3);
        expect(sent()).toEqual([3]);
    });

    it('nothing held by the broker either: nothing is sent', async () => {
        await fire('Sell', 3);
        expect(sent()).toEqual([]);
        expect(told()).toContain('已無部位');
    });

    it('buying back too much would go through: the certain part only, and the user is told', async () => {
        short(3000);
        doubt(1000);
        await fire('Buy', 3);
        expect(sent()).toEqual([2]);
        expect(told()).toContain('其餘 1 張沒有送出');

        short(3000);
        doubt(3000);
        await fire('Buy', 3);
        expect(sent()).toEqual([]);
        expect(told()).toContain('可能已經回補');
        expect(told()).not.toContain('已無部位');
    });
});

describe('#568 fills the position does not show yet are not sent again', () => {
    it('cancel report first, fills late: only what is really left goes out, at the touch', async () => {
        await firstFired();
        await operation('Cancel', 2); // 2 lots returned: the other 3 filled, not reported yet
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5, 2]);
        hold(2);
        await deal(3);
        await wait(60_000);
        await tick('TMFR1', 22700);
        expect(sent()).toEqual([5, 2]);
        expect(armed()).toHaveLength(0);
    });

    it('returned in full, refused, or filled in full: as before', async () => {
        for (const [end, left] of [
            [() => operation('Cancel', 5), 5],
            [() => operation('New', undefined, '99'), 5],
            [async () => { hold(3); await deal(5); }, 3],
        ] as const) {
            m.place.mockClear();
            await firstFired(left === 3 ? 8 : 5);
            await end();
            await tick('TMFR1', 22800);
            expect(sent()).toEqual([5, left]);
        }
    });

    it('fills read from the listing count until the position shows them', async () => {
        await firstFired();
        m.refreshed.mockResolvedValue([row('Cancelled', 3, 2)]);
        await operation('Cancel'); // no returned quantity: read at once
        expect(engine.getExits()[0]!.filled).toBe(3);
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5, 2]);

        m.place.mockClear();
        await firstFired(8);
        listed(row('Filled', 5, 0)); // filled in full, its deal report still on the way
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5, 3]);
    });

    it('cancel and two fills in every order, fired at every point: exactly what is left, at once', async () => {
        const orderings = (xs: string[]): string[][] => xs.length < 2 ? [xs] : xs.flatMap(x => orderings(xs.filter(y => y !== x)).map(r => [x, ...r]));
        for (const order of orderings(['cancel', 'a', 'b', 'listing'])) for (let at = order.indexOf('cancel') + 1; at <= order.length; at++) {
            let held = 5;
            const step: Record<string, () => Promise<void>> = {
                cancel: () => operation('Cancel', 2),
                a: async () => { held -= 1; hold(held); await deal(1, 'a'); },
                b: async () => { held -= 2; hold(held); await deal(2, 'b'); },
                listing: async () => listed({ ...row('Cancelled', 3, 2), status: { ...row('Cancelled', 3, 2).status,
                    deals: [{ seq: 'a', quantity: 1, price: 1, ts: 1 }, { seq: 'b', quantity: 2, price: 1, ts: 1 }] } }),
            };
            m.place.mockClear();
            await firstFired();
            for (const [i, name] of order.entries()) {
                await step[name]!();
                if (i + 1 === at) await tick('TMFR1', 22800);
            }
            expect(sent(), `${order.join(' ')} @${at}`).toEqual([5, 2]);
        }
    }, 60_000);
});

describe('#568 a protective exit is never sent later or smaller than what is certain', () => {
    const second = async (expected: number) => {
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5, expected]); // in the same tick
        expect(armed()).toHaveLength(0);
    };

    it('the Cancel states no returned quantity and the listing fails or hangs: sent in full at once', async () => {
        for (const read of [() => Promise.reject(new Error('offline')), () => new Promise(() => undefined)]) {
            m.place.mockClear();
            await firstFired();
            m.refreshed.mockImplementation(read);
            await operation('Cancel');
            await second(5);
        }
    });

    it('lots taken off before the Cancel are not taken for fills', async () => {
        // the reduction was reported here
        await firstFired();
        await operation('UpdateQty', 1);
        await operation('Cancel', 2);
        await second(3);
        // only the order row knows it (before / after it took the Cancel)
        for (const known of [row('Submitted', 0, 1), row('Cancelled', 2, 3)]) {
            m.place.mockClear();
            await firstFired();
            m.trades = [known];
            await operation('Cancel', 2);
            await second(3);
        }
    });

    it('the order is not in the view: nothing is certain, sent in full', async () => {
        await firstFired();
        m.trades = [];
        await operation('Cancel', 2);
        await second(5);
    });

    it('a position read since then already shows the fills: not taken off twice', async () => {
        // one account read again (the deal report is lost)
        await firstFired(8);
        await operation('Cancel', 2);
        hold(5);
        await second(5);
        // after a second exit's own fill, only the rest of the drop counts
        m.place.mockClear();
        await firstFired(8);
        await operation('Cancel', 2);
        hold(7);
        await deal(1, 'part');
        await second(5);
        // everything read again, more bought meanwhile
        m.place.mockClear();
        await firstFired(5);
        await operation('Cancel', 2);
        hold(5);
        m.updatedAt = 2;
        await second(5);
    });

    it('fills missed and already in the position when the Cancel comes: not taken off', async () => {
        const missed = async (read: () => Promise<void> | void) => {
            m.place.mockClear();
            await firstFired();
            await read(); // 3 filled without a deal report, the position is read again
            hold(2);
            m.trades = [row('PartFilled', 3, 0)];
            await operation('Cancel', 2);
            await tick('TMFR1', 22800);
            expect(sent()).toEqual([5, 2]);
            m.updatedAt = 1;
        };
        await missed(async () => { await boot(true); hold(2); await tick('TMFR1', 22850); }); // App closed
        await missed(() => { m.updatedAt = 2; }); // full read
        await missed(() => undefined); // this account only
        // the same with 3 bought elsewhere: the total is back where it was
        m.place.mockClear();
        await firstFired();
        m.live = false; m.statusChanged!();
        await wait(1000);
        m.live = true; m.statusChanged!();
        await tick('TMFR1', 22850);
        hold(5);
        await operation('Cancel', 2);
        await second(5);
    });

    it('stock: the listing comes after the position was read again', async () => {
        await stockFired('chart', 2000);
        stock(1000);
        m.updatedAt = 2;
        listed(stockRow(1, 1));
        await tick('2330', 980);
        expect(sent()).toEqual([2, 1]);
    });

    it('a 融資 sell neither reserves nor uses up the 現股 holding', async () => {
        for (const ended of [false, true]) {
            m.place.mockClear();
            orders = 0;
            await boot();
            stock(2000);
            await engine.addTrigger({ code: '2330', condition: 'below', price: 990, action: 'Sell', quantity: 2, kind: 'stop', orderCond: 'MarginTrading', role: 'entry' }, STK as never);
            await engine.addChartExit({ code: '2330', condition: 'below', price: 980, action: 'Sell', quantity: 2, kind: 'stop' }, STK as never);
            await tick('2330', 1000);
            await tick('2330', 990);
            if (ended) listed(stockRow(1, 1));
            await tick('2330', 980);
            expect(sent()).toEqual([2, 2]);
        }
    });

    it('a deal report that never comes stops counting after a minute', async () => {
        await firstFired();
        await operation('Cancel', 2);
        await wait(60_000);
        await second(5);
    });

    it('after a reload nothing is taken off: the position is read again', async () => {
        await firstFired(8);
        hold(5);
        await deal(3);
        await boot(true);
        hold(5);
        m.trades = [row('Submitted', 3, 0)];
        await operation('Cancel', 2);
        await tick('TMFR1', 22850);
        await second(5);
    });

    it('position unknown: as before (futures in full; stock not while another exit works)', async () => {
        await firstFired();
        await operation('Cancel', 2);
        m.dirty = true;
        m.reasons = ['snapshot-boundary'];
        await second(5);
    });

    it('three stops on 2 lots, the position becoming unknown: at most the lots held', async () => {
        await stockFired('chart', 2000);
        engine.armBracketGroup({ group: 'b', bracketId: 'b', env: SIM, account: { account_type: 'S', broker_id: S1.broker_id, account_id: S1.account_id },
            code: '2330', orderCode: '2330', entryAction: 'Buy', stopPrice: 970, takePrice: null, quantity: 2 });
        await tick('2330', 985);
        listed(stockRow(0, 0));
        await tick('2330', 980);
        expect(sent()).toEqual([2, 2]);
        m.dirty = true;
        m.reasons = ['snapshot-boundary'];
        await tick('2330', 970);
        await wait(30_000);
        expect(sent()).toEqual([2, 2]);
    });

    it('stock: fills from the listing come off in shares; a plain stop is untouched and stays an exit', async () => {
        await stockFired('chart', 3000);
        listed(stockRow(1, 1));
        await tick('2330', 980);
        expect(sent()).toEqual([2, 2]);

        await stockFired('chart', 2000);
        listed(stockRow(1, 1));
        await tick('2330', 980);
        expect(sent()).toEqual([2, 1]);

        await stockFired('plain', 3000);
        listed(stockRow(1, 1));
        await tick('2330', 980);
        expect(sent()).toEqual([2, 2]);
        expect(m.place.mock.calls.every(c => c[4].bypassRisk)).toBe(true);
    });

    it('a bracket futures stop keeps its size (the broker checks the Cover)', async () => {
        await firstFired();
        engine.armBracketGroup({ group: 'b', bracketId: 'b', env: SIM, account: { account_type: 'F', broker_id: F1.broker_id, account_id: F1.account_id },
            code: 'TMFR1', orderCode: 'TMFL6', entryAction: 'Buy', octype: 'Cover', stopPrice: 22850, takePrice: null, quantity: 5 });
        await tick('TMFR1', 22890);
        await operation('Cancel', 2);
        await tick('TMFR1', 22850);
        expect(sent()).toEqual([5, 5]);
    });
});

describe('a partial close leaves the cost estimated, the quantity known (cost-estimate)', () => {
    const estimated = (...more: string[]) => { m.dirty = true; m.reasons = ['cost-estimate', ...more]; };

    it('futures: capped by what is left, less what another exit still works', async () => {
        for (const [filled, left] of [[5, 3], [3, 5]] as const) {
            m.place.mockClear();
            m.dirty = false;
            await firstFired(8);
            hold(left);
            await deal(filled);
            estimated();
            await tick('TMFR1', 22800);
            expect(sent()).toEqual([5, 3]);
        }
    });

    it('stock: the rest of the holding goes out although another exit is working', async () => {
        await stockFired('chart', 3000);
        estimated();
        await tick('2330', 980);
        expect(sent()).toEqual([2, 1]);
    });

    it('a plain stock stop is not turned into an entry', async () => {
        await stockFired('plain', 3000);
        estimated();
        await tick('2330', 980);
        expect(sent()).toEqual([2, 2]);
        expect(m.place.mock.calls.every(c => c[4].bypassRisk)).toBe(true);
    });

    it('any other open reason: the quantity is unknown, the full stop goes out as before', async () => {
        await firstFired(8);
        hold(3);
        await deal(5);
        estimated('snapshot-boundary');
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5, 5]);
    });
});

describe('a stop whose lots are all reserved by another exit waits instead of ending', () => {
    const titles = () => m.notify.mock.calls.map(([n]) => n.title as string);
    const WAITING = '停損等待中';
    /** Long 5: A (5 lots) is working, B (5 lots, chart) has been touched. */
    const waiting = async () => {
        m.place.mockClear();
        m.notify.mockClear();
        await firstFired();
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5]);
        expect(armed()).toHaveLength(1);
        expect(titles()).toContain(WAITING);
        expect(titles()).not.toContain('停損未送出');
    };

    it('the first exit fills partly: the rest goes out when it ends, without a tick, whatever comes first', async () => {
        for (const order of [['deal', 'cancel'], ['cancel', 'deal']]) {
            await waiting();
            for (const step of order) {
                if (step === 'cancel') await operation('Cancel', 2);
                else { hold(2); await deal(3); }
            }
            expect(sent(), order.join(' ')).toEqual([5, 2]);
            await tick('TMFR1', 22790);
            expect(sent()).toEqual([5, 2]);
            expect(armed()).toHaveLength(0);
            expect(titles().filter(t => t === WAITING)).toHaveLength(1);
        }
    });

    it('cancel (with or without its quantity), two fills and the listing in every order, the position in time or late: the rest once, never more', async () => {
        const orderings = (xs: string[]): string[][] => xs.length < 2 ? [xs] : xs.flatMap(x => orderings(xs.filter(y => y !== x)).map(r => [x, ...r]));
        const final = { ...row('Cancelled', 3, 2), status: { ...row('Cancelled', 3, 2).status,
            deals: [{ seq: 'a', quantity: 1, price: 1, ts: 1 }, { seq: 'b', quantity: 2, price: 1, ts: 1 }] } };
        for (const returned of [2, undefined]) for (const late of [false, true]) for (const order of orderings(['cancel', 'a', 'b', 'listing'])) {
            let held = 5;
            const fill = async (n: number, no: string) => { held -= n; if (!late) hold(held); await deal(n, no); if (late) hold(held); };
            const step: Record<string, () => Promise<void>> = {
                cancel: () => operation('Cancel', returned),
                a: () => fill(1, 'a'),
                b: () => fill(2, 'b'),
                listing: async () => { listed(final); await wait(0); },
            };
            await waiting();
            const label = `${order.join(' ')} returned=${returned} late=${late}`;
            for (const name of order) {
                await step[name]!();
                await tick('TMFR1', 22790);
                expect([[5], [5, 2]], label).toContainEqual(sent());
            }
            expect(sent(), label).toEqual([5, 2]);
            expect(armed(), label).toHaveLength(0);
        }
    }, 60_000);

    it('cancelled in full: all of it; filled in full: ends quietly, nothing sent', async () => {
        await waiting();
        await operation('Cancel', 5);
        expect(sent()).toEqual([5, 5]);

        await waiting();
        m.notify.mockClear();
        await deal(5); // the position has not taken it yet
        await tick('TMFR1', 22790);
        expect(sent()).toEqual([5]);
        hold(0);
        await tick('TMFR1', 22790);
        expect(sent()).toEqual([5]);
        expect(armed()).toHaveLength(0);
        expect(titles()).not.toContain('停損未送出');
    });

    it('refused by the broker: all of it', async () => {
        await waiting();
        await operation('New', undefined, '99');
        expect(sent()).toEqual([5, 5]);
    });

    it('the Cancel states no returned quantity: not before the fills are certain', async () => {
        await waiting();
        m.refreshed.mockRejectedValue(new Error('offline'));
        await operation('Cancel');
        await tick('TMFR1', 22790);
        expect(sent()).toEqual([5]);
        listed(row('Cancelled', 3, 2)); // 對帳
        await wait(0);
        expect(sent()).toEqual([5, 2]);
    });

    it('position unknown when the first exit ends: not before it is known', async () => {
        await waiting();
        m.dirty = true;
        m.reasons = ['metadata-missing'];
        await deal(3);
        await operation('Cancel', 2);
        await tick('TMFR1', 22790);
        expect(sent()).toEqual([5]);
        m.dirty = false;
        m.reasons = []; m.unshown = null;
        m.updatedAt = 2;
        hold(2);
        await tick('TMFR1', 22780);
        expect(sent()).toEqual([5, 2]);
    });

    it('the price came back: still armed for what is left, sent on the next touch', async () => {
        await waiting();
        await tick('TMFR1', 22850);
        hold(2);
        await deal(3);
        await operation('Cancel', 2);
        expect(sent()).toEqual([5]);
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5, 2]);
    });

    it('cancel, pause and edit while waiting', async () => {
        await waiting();
        await engine.removeTrigger(armed()[0]!.id);
        await operation('Cancel', 5);
        await tick('TMFR1', 22790);
        expect(sent()).toEqual([5]);

        await waiting();
        await engine.setTriggerPaused(armed()[0]!.id, true);
        await operation('Cancel', 5);
        await tick('TMFR1', 22790);
        expect(sent()).toEqual([5]);
        expect(armed()[0]!.paused).toBe(true);

        await waiting();
        await engine.modifyTrigger(armed()[0]!.id, { price: 22700 });
        await operation('Cancel', 5);
        await tick('TMFR1', 22750);
        expect(sent()).toEqual([5]);
        expect(armed()).toHaveLength(1);
    });

    it('its validity ends while waiting: it lapses, nothing is sent', async () => {
        m.place.mockClear();
        await firstFired();
        await engine.modifyTrigger(armed()[0]!.id, { validity: { type: 'date', until: Date.now() + 60_000 } as never });
        await tick('TMFR1', 22850);
        await tick('TMFR1', 22800);
        await wait(61_000);
        await operation('Cancel', 5);
        await tick('TMFR1', 22790);
        expect(sent()).toEqual([5]);
        expect(armed()).toHaveLength(0);
    });

    it('a reload while waiting: still there; past at the first tick is 待確認, otherwise it watches on', async () => {
        for (const [price, pending] of [[22790, true], [22850, false]] as const) {
            await waiting();
            await boot(true);
            hold(5);
            m.trades = [row('Submitted', 0, 0)];
            await tick('TMFR1', price);
            await operation('Cancel', 5);
            expect(armed()).toHaveLength(1);
            expect(!!armed()[0]!.pending).toBe(pending);
            expect(sent()).toEqual([5]);
            if (!pending) { await tick('TMFR1', 22800); expect(sent()).toEqual([5, 5]); }
        }
    });

    it('nothing held at all is not a wait: ends as before', async () => {
        await firstFired();
        hold(0);
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5]);
        expect(armed()).toHaveLength(0);
        expect(titles()).toContain('停損未送出');
    });

    it('two 2-lot stops on one tick, the first fills 1: the other lot is closed too', async () => {
        orders = 0;
        await boot();
        hold(2);
        const stop = { code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 2, kind: 'stop', octype: 'Cover' } as const;
        await engine.addTrigger(stop, TMF as never);
        await engine.addChartExit(stop, TMF as never);
        await tick('TMFR1', 23000);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([2]);
        const status = { status: 'Filled', deal_quantity: 1, cancel_quantity: 1, deals: [{ seq: 'd1', quantity: 1, price: 1, ts: 1 }] };
        hold(1);
        m.dirty = true;
        m.reasons = ['cost-estimate'];
        await deal(1);
        const order = { ...row('Filled', 1, 1).order, quantity: 2 };
        m.trades = [{ ...row('Filled', 1, 1), order, status }];
        await emit(edit(fNew!, { order: { id: 'exit-1', quantity: 2, account: F1, action: 'Sell' }, contract: { code: 'TMF', full_code: 'TMFL6' },
            operation: { op_type: 'Cancel', op_code: '00', op_msg: '' }, status: { cancel_quantity: 1 }, event_id: `v1:FO:S:R:${++seq}` }));
        expect(sent()).toEqual([2, 1]);
    });

    it('stock bracket: both legs stay armed while waiting, then the rest goes out once', async () => {
        await stockFired('plain', 2000);
        void engine.removeTrigger(armed()[0]!.id);
        await wait(0);
        engine.armBracketGroup({ group: 'b', bracketId: 'b', env: SIM, account: { account_type: 'S', broker_id: S1.broker_id, account_id: S1.account_id },
            code: '2330', orderCode: '2330', entryAction: 'Buy', stopPrice: 970, takePrice: 1090, quantity: 2 });
        await tick('2330', 985);
        await tick('2330', 970);
        expect(sent()).toEqual([2]);
        expect(armed()).toHaveLength(2);
        expect(engine.isGroupProcessed(SIM, 'b')).toBe(false);
        stock(1000);
        m.updatedAt = 2;
        listed(stockRow(1, 1));
        await wait(0);
        expect(sent()).toEqual([2, 1]);
        expect(armed()).toHaveLength(0);
    });

    /** Ticks every 15 s for `minutes`, as on a quiet but live market. */
    const watch = async (minutes: number) => { for (let i = 0; i < minutes * 4; i++) { await wait(15_000); await tick('TMFR1', 22790); } };
    const pending = () => armed().map(t => !!t.pending);
    const body = () => m.notify.mock.calls.map(([n]) => n.body as string).at(-1);
    const buy = (quantity: number) => emit(edit(fDeal!, { trade_id: 'other', exchange_seq: `b${++seq}`, quantity, action: 'Buy',
        code: 'TMF', full_code: 'TMFL6', broker_id: F1.broker_id, account_id: F1.account_id, event_id: `v1:FD:S:R:${++seq}` }));

    it('the stream was silent when the first exit ends: 待確認, not sent at the old price', async () => {
        await waiting();
        vi.setSystemTime(Date.now() + 60 * 60_000); // asleep: no timer ran
        await operation('Cancel', 5);
        expect(sent()).toEqual([5]);
        expect(pending()).toEqual([true]);
        expect(body()).toContain('行情已中斷');
        await tick('TMFR1', 22780);
        expect(sent()).toEqual([5]);
    });

    it('silent, but the first exit filled in full: ends quietly', async () => {
        await waiting();
        vi.setSystemTime(Date.now() + 60 * 60_000); // asleep: no timer ran
        hold(0);
        await deal(5);
        expect(sent()).toEqual([5]);
        expect(armed()).toHaveLength(0);
    });

    it('the session of the last price is over, heartbeats still come: 待確認', async () => {
        for (const [last, end] of [['13:44:50', '13:45:20'], ['13:44:50', '15:00:10']] as const) {
            vi.setSystemTime(new Date(`2026-12-22T${last}+08:00`));
            await waiting();
            const ms = Date.parse(`2026-12-22T${end}+08:00`) - Date.now();
            for (let left = ms; left > 0; left -= 30_000) { await wait(Math.min(30_000, left)); m.heartbeat!(); }
            await operation('Cancel', 5);
            expect(sent(), end).toEqual([5]);
            expect(pending(), end).toEqual([true]);
            expect(body(), end).toContain('已收盤');
        }
    });

    it('settled by a stable partly filled listing: read back, sent once the read is final', async () => {
        await waiting();
        hold(2);
        await deal(3);
        m.refreshed.mockResolvedValue([row('Cancelled', 3, 2)]);
        engine.applyExitTrade(row('PartFilled', 3, 0) as never, { settle: true });
        await wait(0);
        expect(sent()).toEqual([5]);
        await wait(3000);
        expect(m.refreshed).toHaveBeenCalledTimes(1);
        expect(sent()).toEqual([5, 2]);
    });

    it('the Cancel states no returned quantity and the first read is not final: the next one is', async () => {
        await waiting();
        hold(2);
        await deal(3);
        m.refreshed.mockResolvedValue([row('PartFilled', 3, 0)]);
        await operation('Cancel');
        expect(sent()).toEqual([5]);
        m.refreshed.mockResolvedValue([row('Cancelled', 3, 2)]);
        await wait(3000);
        expect(sent()).toEqual([5, 2]);
    });

    it('never final: a bounded number of reads, then 待確認 with its actions', async () => {
        for (const how of ['rejected', 'missing'] as const) {
            await waiting();
            m.refreshed.mockReset();
            if (how === 'rejected') m.refreshed.mockRejectedValue(new Error('offline')); else m.refreshed.mockResolvedValue([]);
            hold(2);
            await deal(3);
            await operation('Cancel');
            await watch(10);
            expect(sent(), how).toEqual([5]);
            expect(m.refreshed.mock.calls.length, how).toBe(4); // at the Cancel, then three
            expect(pending(), how).toEqual([true]);
            expect(titles().filter(t => t.includes('待確認')), how).toHaveLength(1);
            expect(body(), how).toContain('成交數量無法確認');
            await engine.resolvePendingTrigger(armed()[0]!.id, 'send');
            await wait(0);
            expect(sent(), how).toEqual([5, 2]);
        }
    });

    it('a read that never answers counts as failed: 待確認; a late answer then sends nothing', async () => {
        await waiting();
        hold(2);
        await deal(3);
        let answer!: (rows: unknown[]) => void;
        m.refreshed.mockReturnValue(new Promise(r => { answer = r; }));
        await operation('Cancel');
        await watch(2);
        expect(pending()).toEqual([true]);
        expect(body()).toContain('成交數量無法確認');
        answer([row('Cancelled', 3, 2)]);
        await wait(0);
        await tick('TMFR1', 22790);
        expect(sent()).toEqual([5]);
        expect(pending()).toEqual([true]);
    });

    it('a slow answer while it still waits is used', async () => {
        await waiting();
        hold(2);
        await deal(3);
        let answer!: (rows: unknown[]) => void;
        m.refreshed.mockReturnValue(new Promise(r => { answer = r; }));
        await operation('Cancel');
        await wait(20_000);
        expect(sent()).toEqual([5]);
        answer([row('Cancelled', 3, 2)]);
        await wait(0);
        expect(sent()).toEqual([5, 2]);
    });

    it('a product whose day session runs to 16:15 is not closed at 13:45', async () => {
        for (const [kind, last, end, goes] of [['C', '13:44:50', '13:45:10', true], ['C', '14:00:00', '14:00:20', true],
            ['C', '16:14:50', '16:15:10', false], ['I', '13:44:50', '13:45:10', false]] as const) {
            const label = `${kind} ${last} ${end}`;
            m.cached = { ...TMF, underlying_kind: kind, ...(kind === 'C' ? { root: 'TGF' } : {}) };
            vi.setSystemTime(new Date(`2026-12-22T${last}+08:00`));
            await waiting();
            await wait(Date.parse(`2026-12-22T${end}+08:00`) - Date.now());
            await operation('Cancel', 5);
            expect(sent(), label).toEqual(goes ? [5, 5] : [5]);
            expect(pending(), label).toEqual(goes ? [] : [true]);
        }
    });

    it('never final, but nothing is held any more: ends quietly', async () => {
        await waiting();
        m.refreshed.mockRejectedValue(new Error('offline'));
        hold(0);
        await operation('Cancel');
        expect(sent()).toEqual([5]);
        expect(armed()).toHaveLength(0);
        expect(titles().filter(t => t.includes('待確認'))).toHaveLength(0);
    });

    it('never final and the price came back: 待確認 on the next touch', async () => {
        await waiting();
        await tick('TMFR1', 22850);
        m.refreshed.mockRejectedValue(new Error('offline'));
        await operation('Cancel');
        for (let i = 0; i < 4; i++) { await wait(15_000); await tick('TMFR1', 22850); }
        expect(pending()).toEqual([false]);
        await tick('TMFR1', 22800);
        expect(pending()).toEqual([true]);
        expect(sent()).toEqual([5]);
    });

    it('the position stays unknown after the first exit ended: 待確認, no endless wait', async () => {
        await waiting();
        m.dirty = true;
        m.reasons = ['metadata-missing'];
        await operation('Cancel', 5);
        await watch(2);
        expect(pending()).toEqual([true]);
        expect(body()).toContain('剩餘部位無法確認');
        expect(sent()).toEqual([5]);
    });

    it('lots bought while waiting are closed too', async () => {
        await waiting();
        hold(8);
        await buy(3);
        await tick('TMFR1', 22795);
        expect(sent()).toEqual([5]);
        hold(3);
        await deal(5);
        expect(sent()).toEqual([5, 3]);
    });

    it('lots nothing reported: never ended as 沒有剩餘部位 while lots are held', async () => {
        await waiting();
        hold(8);
        await tick('TMFR1', 22795);
        hold(3);
        await deal(5);
        await tick('TMFR1', 22790);
        expect(armed()).toHaveLength(1);
        await watch(2);
        expect(pending()).toEqual([true]);
        expect(sent()).toEqual([5]);
    });

    it('stock: a lot bought while waiting, in shares', async () => {
        await stockFired('chart', 2000);
        await tick('2330', 980);
        expect(armed()).toHaveLength(1);
        const report = (id: string, action: string, quantity: number) => emit(normalizeOrderEvent({ state: 'StockDeal', data: { StockDeal: { trade_id: id,
            exchange_seq: `s${++seq}`, seqno: 's', ordno: 'o', action, code: '2330', price: 980, quantity, order_lot: 'Common', order_cond: 'Cash',
            broker_id: S1.broker_id, account_id: S1.account_id, ts: 1 } } })!);
        stock(3000);
        await report('other', 'Buy', 1);
        stock(1000);
        await report('exit-1', 'Sell', 2);
        expect(sent()).toEqual([2, 1]);
    });

    it('the notice says that cancelling the other order sends this one', async () => {
        await waiting();
        expect(body()).toContain('自己刪單');
    });

    /** The first exit's 減量 report: `quantity` lots taken off. */
    const reduce = (quantity: number, of: number) => emit(edit(fNew!, { order: { id: 'exit-1', quantity: of, account: F1, action: 'Sell' },
        contract: { code: 'TMF', full_code: 'TMFL6' }, operation: { op_type: 'UpdateQty', op_code: '00', op_msg: '' },
        status: { cancel_quantity: quantity }, event_id: `v1:FO:S:R:${++seq}` }));
    const last = (title: string) => m.notify.mock.calls.map(([n]) => n as { title: string; body: string }).filter(n => n.title.includes(title)).at(-1)?.body ?? '';

    it('the first exit stays working without an end: 待確認 within 30 s, and the user can send', async () => {
        for (const how of ['not listed', 'listed as working', 'never answers'] as const) {
            await waiting();
            m.refreshed.mockReset();
            if (how === 'never answers') m.refreshed.mockReturnValue(new Promise(() => undefined));
            else m.refreshed.mockResolvedValue(how === 'not listed' ? [] : [row('Submitted', 0, 0)]);
            await wait(30_000);
            expect(sent(), how).toEqual([5]);
            expect(pending(), how).toEqual([true]);
            expect(last('待確認'), how).toContain('一直沒有結束');
            expect(last('待確認'), how).toContain('停損賣 5 口');
            await watch(5);
            expect(sent(), how).toEqual([5]); // never by itself
            await engine.resolvePendingTrigger(armed()[0]!.id, 'send');
            await wait(0);
            expect(sent(), how).toEqual([5, 5]);
            expect(m.place.mock.calls[1]![4].confirmNote, how).toContain('還沒有結束');
        }
    });

    it('the first request never answers, or its result is unknown: 待確認 within 30 s, and the user can send', async () => {
        for (const how of ['sending', 'unknown'] as const) {
            m.place.mockReset();
            m.place.mockImplementationOnce(() => how === 'sending' ? new Promise(() => undefined) : Promise.reject(new Error('timeout')));
            m.place.mockImplementation(async () => ({ order: { id: `exit-${++orders}` }, status: { status: 'PendingSubmit' } }));
            await waiting();
            await wait(30_000);
            expect(pending(), how).toEqual([true]);
            expect(last('待確認'), how).toContain(how === 'sending' ? '還沒有回應' : '送出結果不明');
            await watch(5);
            expect(sent(), how).toEqual([5]);
            await engine.resolvePendingTrigger(armed()[0]!.id, 'send');
            await wait(0);
            expect(sent(), how).toEqual([5, 5]);
        }
    });

    it('現在送出 works from the moment 待確認 appears', async () => {
        await waiting();
        m.refreshed.mockResolvedValue([row('Submitted', 0, 0)]);
        let s = 0;
        while (!pending()[0] && s < 30) { await wait(1000); s++; }
        expect(s).toBeLessThan(29);
        await tick('TMFR1', 22790);
        await engine.resolvePendingTrigger(armed()[0]!.id, 'send');
        await wait(0);
        expect(sent()).toEqual([5, 5]);
    });

    it('missed its end report: the read-back finds it and the rest goes out', async () => {
        await waiting();
        hold(2);
        await deal(3);
        m.refreshed.mockResolvedValue([row('Cancelled', 3, 2)]);
        await wait(3000);
        expect(sent()).toEqual([5, 2]);
    });

    it('after a reload the 待確認 stop can be sent although the first result is unknown', async () => {
        m.place.mockReset();
        m.place.mockImplementationOnce(() => new Promise(() => undefined));
        m.place.mockImplementation(async () => ({ order: { id: `exit-${++orders}` }, status: { status: 'PendingSubmit' } }));
        await waiting();
        await boot(true);
        hold(5);
        await tick('TMFR1', 22790);
        expect(pending()).toEqual([true]);
        await engine.resolvePendingTrigger(armed()[0]!.id, 'send');
        await wait(0);
        expect(sent()).toEqual([5, 5]);
    });

    it('a 待確認 send right after another exit went out is refused, and says why', async () => {
        await firstFired();
        const [b] = armed();
        await engine.setTriggerPaused(b!.id, true);
        await tick('TMFR1', 22790);
        await engine.setTriggerPaused(b!.id, false);
        await tick('TMFR1', 22790);
        expect(pending()).toEqual([true]);
        await engine.resolvePendingTrigger(b!.id, 'send');
        await wait(0);
        expect(sent()).toEqual([5]);
        expect(last('未送出')).toMatch(/剛送出，還在等結果（停損賣 5 口.*約 30 秒後再送出/);
        expect(pending()).toEqual([true]);
    });

    it('an exit of an earlier session never reserves lots, also when its end was never reported', async () => {
        for (const [next, over] of [['2026-12-23T10:00:00', true], ['2026-12-22T15:00:10', true], ['2026-12-22T13:44:00', false]] as const) {
            vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00'));
            m.place.mockClear();
            await firstFired();
            m.trades = [];
            vi.setSystemTime(new Date(`${next}+08:00`));
            await boot(true);
            hold(5);
            await tick('TMFR1', 23000);
            await tick('TMFR1', 22800);
            expect(sent(), next).toEqual(over ? [5, 5] : [5]);
        }
    });

    it('減量 and a deal for the rest end the exit, in either order; the rest goes out at once', async () => {
        for (const order of [['reduce', 'deal'], ['deal', 'reduce']]) {
            await waiting();
            for (const step of order) {
                if (step === 'reduce') await reduce(2, 5);
                else { hold(2); await deal(3); }
            }
            expect(engine.getExits()[0], order.join(' ')).toMatchObject({ status: 'incomplete', filled: 3 });
            expect(sent(), order.join(' ')).toEqual([5, 2]);
        }
    });

    it('減量 and a deal, reports missed: found by the read-back, and in the order view after a reload', async () => {
        await waiting();
        hold(2);
        m.updatedAt = 2;
        m.refreshed.mockResolvedValue([row('Filled', 3, 2)]);
        await wait(3000);
        expect(sent()).toEqual([5, 2]);

        await waiting();
        await boot(true);
        m.trades = [row('Filled', 3, 2)];
        hold(5); // bought again since
        await tick('TMFR1', 23000);
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([5, 5]);
    });

    it('part of the lots goes out: the user is told what is left without a stop, and why', async () => {
        await start2(2);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([1, 1]);
        expect(last('只送出部分')).toMatch(/TMFR1 設定 2 口，只送出 1 口；其餘 1 口沒有送出.*停損賣 1 口.*沒有停損保護/);

        await start2(1, false);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([1]);
        expect(last('只送出部分')).toMatch(/TMFR1 設定 2 口，只送出 1 口.*目前只確認還有 1 口可平.*沒有停損保護/);
    });
    /** A plain 1-lot stop (when `first`) and a 2-lot chart stop at one price. */
    async function start2(held: number, first = true) {
        m.place.mockClear();
        m.notify.mockClear();
        orders = 0;
        await boot();
        hold(2);
        const stop = { code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 2, kind: 'stop', octype: 'Cover' } as const;
        if (first) await engine.addTrigger({ ...stop, quantity: 1 }, TMF as never);
        await engine.addChartExit(stop, TMF as never);
        hold(held);
        await tick('TMFR1', 23000);
    }

    it('the wait notice names the order it waits for', async () => {
        m.trades = [];
        await firstFired();
        const r = row('Submitted', 0, 0);
        m.trades = [{ ...r, order: { ...r.order, ordno: 'yA123' } }];
        m.notify.mockClear();
        await tick('TMFR1', 22800);
        expect(last(WAITING)).toContain('停損賣 5 口，委託書號 yA123');
    });

    it('the wait notice names no number while the order has none', async () => {
        m.trades = [];
        await firstFired();
        const r = row('Submitted', 0, 0);
        m.trades = [{ ...r, order: { ...r.order, ordno: '     ' } }];
        m.notify.mockClear();
        await tick('TMFR1', 22800);
        expect(last(WAITING)).toContain('停損賣 5 口，已送出');
    });
});

describe('a futures stop placed as 平倉 (flash panel): closes only what is held, like a chart stop', () => {
    const base = { code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 2, kind: 'stop', octype: 'Cover' } as const;
    const flash = (over: Record<string, unknown> = {}) => engine.addTrigger({ ...base, ...over } as never, TMF as never);
    const chart = (over: Record<string, unknown> = {}) => engine.addChartExit({ ...base, ...over } as never, TMF as never);
    const start = async (held: number) => { m.place.mockClear(); m.notify.mockClear(); orders = 0; await boot(); hold(held); };
    const go = async () => { await tick('TMFR1', 23000); await tick('TMFR1', 22900); };
    const titles = () => m.notify.mock.calls.map(([n]) => n.title as string);
    /** The order of exit-1 as the order list shows it. */
    const orderRow = (quantity: number, over: Record<string, unknown> = {}) => ({ ...row('Submitted', 0, 0), order: { ...row('Submitted', 0, 0).order, quantity, ...over } });

    it('a chart stop and a flash stop on the same tick never sell more than is held', async () => {
        await start(2);
        await chart({ quantity: 1 });
        await flash();
        await go();
        expect(sent()).toEqual([1, 1]);

        await start(2);
        await flash();
        await flash();
        await go();
        expect(sent()).toEqual([2]);
        expect(armed()).toHaveLength(1); // waits for the first one
    });

    it('the rest goes out when the first one ends short', async () => {
        await start(5);
        await flash({ quantity: 5 });
        await flash({ quantity: 5 });
        await go();
        hold(2);
        await deal(3);
        await operation('Cancel', 2);
        expect(sent()).toEqual([5, 2]);
    });

    it('a legitimate stop fires at the touch, in full', async () => {
        const cases: [string, number, () => void, Record<string, unknown>?][] = [
            ['held exactly', 2, () => undefined],
            ['held more', 5, () => undefined],
            ['cost estimated', 2, () => { m.dirty = true; m.reasons = ['cost-estimate']; }],
            ['position to reconcile', 0, () => { m.dirty = true; m.reasons = ['snapshot-boundary']; }],
            ['position never read', 0, () => { m.updatedAt = null as never; }],
            ['a take', 2, () => undefined, { kind: 'take', condition: 'above', price: 22900 }],
        ];
        for (const [name, held, state, over] of cases) {
            m.dirty = false; m.reasons = []; m.unshown = null; m.updatedAt = 1;
            await start(held);
            await flash(over);
            state();
            await tick('TMFR1', over ? 22800 : 23000);
            await tick('TMFR1', 22900);
            expect(sent(), name).toEqual([2]);
            expect(m.place.mock.calls[0]![4], name).toMatchObject({ ocType: 'Cover', bypassRisk: true });
        }
    });

    it('two stops at two prices each fire in full; neither replaces nor pairs with a chart stop', async () => {
        await start(3);
        await flash({ quantity: 1 });
        await flash({ quantity: 1, price: 22800 });
        await chart({ quantity: 1, price: 22700 });
        await chart({ quantity: 1, price: 23100, kind: 'take', condition: 'above' });
        expect(armed()).toHaveLength(4);
        expect(armed().filter(t => t.group)).toHaveLength(2);
        await go();
        hold(2);
        await deal(1);
        await tick('TMFR1', 22800);
        expect(sent()).toEqual([1, 1]);
    });

    it('an exit resting as a limit order does not hold the stop back', async () => {
        await start(2);
        await flash({ kind: 'take', condition: 'above', price: 23100, send: { type: 'LMT', ticks: 0 } });
        await flash();
        await tick('TMFR1', 23000);
        await tick('TMFR1', 23100);
        expect(sent()).toEqual([2]);
        m.trades = [orderRow(2, { price_type: 'LMT', order_type: 'ROD' })];
        await go();
        expect(sent()).toEqual([2, 2]);
    });

    it('nothing held: not sent, and said', async () => {
        await start(2);
        await flash();
        hold(0);
        await go();
        expect(sent()).toEqual([]);
        expect(titles()).toContain('停損未送出');
    });

    it('自動 and 新倉 orders and entries keep their size', async () => {
        for (const over of [{ octype: undefined }, { octype: 'New', role: 'entry' }, { octype: 'Auto', role: 'entry' }, { role: 'entry' }]) {
            await start(1);
            await flash(over);
            await go();
            expect(sent(), JSON.stringify(over)).toEqual([2]);
        }
    });

    it('a flash stock stop is unchanged', async () => {
        m.place.mockClear();
        await stockFired('plain', 3000);
        await tick('2330', 980);
        expect(sent()).toEqual([2, 2]);
    });

    const pending = () => armed().map(t => !!t.pending);
    const bodies = () => m.notify.mock.calls.map(([n]) => (n as { body: string }).body).join('\n');
    /** Minutes of ticks beyond the stop, with the timers running. */
    const run = async (minutes: number) => { for (let i = 0; i < minutes * 4; i++) { await wait(15_000); await tick('TMFR1', 22890); } };

    it('the first exit never ends, never answers or is unknown: 待確認, nothing by itself, then the user can send', async () => {
        for (const how of ['working', 'sending', 'unknown', 'sending, reloaded'] as const) {
            await start(2);
            if (how === 'unknown') m.place.mockImplementationOnce(async () => { throw new Error('timeout'); });
            else if (how !== 'working') m.place.mockImplementationOnce(() => new Promise(() => undefined));
            await flash();
            await flash();
            await go();
            if (how === 'sending, reloaded') { await boot(true); hold(2); await tick('TMFR1', 22890); }
            await run(1);
            expect(pending(), how).toEqual([true]);
            await run(10);
            expect(sent(), how).toEqual([2]);
            await engine.resolvePendingTrigger(armed()[0]!.id, 'send');
            await wait(0);
            expect(sent(), how).toEqual([2, 2]);
            expect(m.place.mock.calls[1]![4].confirmNote, how).toContain('還沒有結束');
        }
    });

    it("yesterday's resting limit take without an end report does not hold back a new stop", async () => {
        await start(2);
        await flash({ kind: 'take', condition: 'above', price: 23100, send: { type: 'LMT', ticks: 0 } });
        await tick('TMFR1', 23000);
        await tick('TMFR1', 23100);
        expect(sent()).toEqual([2]);
        vi.setSystemTime(new Date('2026-12-23T10:00:00+08:00'));
        m.trades = [];
        await boot(true);
        hold(2);
        await flash();
        await go();
        expect(sent()).toEqual([2, 2]);
    });

    it('fewer lots sent than set: says how many are left without a stop', async () => {
        await start(2);
        await flash({ quantity: 1 });
        await flash();
        await go();
        expect(sent()).toEqual([1, 1]);
        expect(bodies()).toMatch(/TMFR1 設定 2 口，只送出 1 口；其餘 1 口沒有送出.*停損賣 1 口/);

        await start(1);
        m.notify.mockClear();
        await flash();
        await go();
        expect(sent()).toEqual([1]);
        expect(bodies()).toMatch(/TMFR1 設定 2 口，只送出 1 口.*目前只確認還有 1 口可平/);
    });
});

describe('a futures stop right after a manual close whose deal still waits for its order (資料暫缺)', () => {
    const stop = { code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 2, kind: 'stop', octype: 'Cover' } as const;
    const parked = (over: Record<string, unknown> = {}) => ({ key: 'k', tradeId: 'hand', action: 'Sell', quantity: 1, at: Date.now(), ...over });
    /** The order report of the manual order. */
    const byHand = (ocType: string, action = 'Sell') => emit(edit(fNew!, { order: { id: 'hand', quantity: 1, account: F1, action, oc_type: ocType },
        contract: { code: 'TMFL6', full_code: '' }, event_id: `v1:FO:S:R:${++seq}` }));
    async function start(kind: 'chart' | 'flash' = 'chart', held = 2) {
        m.place.mockClear();
        m.notify.mockClear();
        m.dirty = false; m.reasons = []; m.unshown = null;
        orders = 0;
        await boot();
        hold(2);
        await (kind === 'chart' ? engine.addChartExit : engine.addTrigger)(stop, TMF as never);
        hold(held);
        await tick('TMFR1', 23000);
    }
    const unsettled = (deals: unknown[], reasons = ['metadata-missing'], maybe: unknown[] = []) => { m.dirty = true; m.reasons = reasons; m.unshown = { missing: deals, maybe }; };
    const settled = (held: number) => { m.dirty = false; m.reasons = []; m.unshown = null; hold(held); };

    it('sends only what is left, and says so', async () => {
        for (const kind of ['chart', 'flash'] as const) for (const oc of ['Cover', 'Auto']) {
            await start(kind);
            await byHand(oc);
            unsettled([parked()]);
            await tick('TMFR1', 22900);
            expect(sent(), `${kind} ${oc}`).toEqual([1]);
            expect(m.notify.mock.calls.map(([n]) => (n as { body: string }).body).join('\n')).toMatch(/設定 2 口，只送出 1 口/);
        }
    });

    it('a 新倉 deal beside the holding does not reduce it', async () => {
        await start();
        await byHand('New');
        unsettled([parked()]);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([2]);
    });

    it('lots just bought count, also when the view does not show them', async () => {
        await start('chart', 1);
        await byHand('New', 'Buy');
        unsettled([parked({ action: 'Buy' })]);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([2]);
    });

    it('deals may have been missed: as set', async () => {
        await start();
        await byHand('Cover');
        unsettled([parked()], ['metadata-missing', 'sequence-gap']);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([2]);
    });

    it('an older deal still open does not lift the count for a newer one', async () => {
        await start('chart', 3);
        await byHand('Cover');
        unsettled([parked({ at: Date.now() - 6000 }), parked({ key: 'k2' })], ['metadata-missing', 'query-failed']);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([1]);
    });

    it('confirmed, but the snapshot is older than the deal: only what is left; nothing left: 待確認', async () => {
        await start();
        await byHand('Cover');
        m.unshown = { missing: [parked()], maybe: [] };
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([1]);
        await start();
        await byHand('Cover');
        m.unshown = { missing: [parked({ quantity: 2 })], maybe: [] };
        await tick('TMFR1', 22900);
        await wait(2000);
        expect(sent()).toEqual([]);
        expect(armed().map(t => !!t.pending)).toEqual([true]);
    });

    it('nothing left by that count: looks again for 2 s, then 待確認; never sent as set', async () => {
        const all = async () => { await start(); await byHand('Cover'); unsettled([parked({ quantity: 2 })]); await tick('TMFR1', 22900); expect(sent()).toEqual([]); expect(armed()).toHaveLength(1); };
        const pending = () => armed().map(t => !!t.pending);
        await all(); // confirmed flat
        settled(0);
        await tick('TMFR1', 22890);
        expect(sent()).toEqual([]);
        expect(armed()).toEqual([]);
        await all(); // confirmed, still held; no further tick
        settled(2);
        await wait(250);
        expect(sent()).toEqual([2]);
        await all(); // never confirmed
        await wait(1990);
        expect(pending()).toEqual([false]);
        await wait(300);
        expect(pending()).toEqual([true]);
        expect(sent()).toEqual([]);
        expect(bodies()).toContain('還沒算進持倉');
        await engine.resolvePendingTrigger(armed()[0]!.id, 'send'); // still nothing left by that count
        await wait(0);
        expect(sent()).toEqual([]);
        settled(2);
        await engine.resolvePendingTrigger(armed()[0]!.id, 'send');
        await wait(0);
        expect(sent()).toEqual([2]);
    });

    it('one tick at the stop, then back: goes out when the wait ends, wherever the price is', async () => {
        const touch = async () => { await start(); unsettled([parked()]); await tick('TMFR1', 22900); await tick('TMFR1', 23000); expect(sent()).toEqual([]); };
        await touch(); // never settled: what is certainly left
        await wait(2000);
        expect(sent()).toEqual([1]);
        await touch(); // settled soon
        settled(2);
        await wait(50);
        expect(sent()).toEqual([2]);
        await touch(); // nothing held
        settled(0);
        await wait(50);
        expect(sent()).toEqual([]);
        expect(armed()).toEqual([]);
        expect(bodies()).toContain('沒有可平倉的部位');
        await start(); // nothing certain
        unsettled([parked({ quantity: 2 })]);
        await tick('TMFR1', 22900);
        await tick('TMFR1', 23000);
        await wait(2000);
        expect(sent()).toEqual([]);
        expect(armed().map(t => !!t.pending)).toEqual([true]);
    });

    it('a reload during the wait: 待確認, also when the price is back', async () => {
        for (const price of [23000, 22890]) {
            await start();
            unsettled([parked()]);
            await tick('TMFR1', 22900);
            await boot(true);
            settled(2);
            await tick('TMFR1', price);
            await wait(3000);
            expect(sent(), String(price)).toEqual([]);
            expect(armed().map(t => !!t.pending), String(price)).toEqual([true]);
            expect(bodies(), String(price)).toContain('已觸價');
        }
    });

    it('paused during the wait: not sent, and the next touch is a first one', async () => {
        await start();
        unsettled([parked()]);
        await tick('TMFR1', 22900);
        await engine.setTriggerPaused(armed()[0]!.id, true);
        await wait(3000);
        expect(sent()).toEqual([]);
        settled(2);
        await engine.setTriggerPaused(armed()[0]!.id, false);
        await tick('TMFR1', 23000);
        expect(armed().map(t => !!t.pending)).toEqual([false]);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([2]);
    });

    it('the reason changes to an unknown one during the wait: 待確認', async () => {
        await start();
        await byHand('Cover');
        unsettled([parked({ quantity: 2 })]);
        await tick('TMFR1', 22900);
        m.reasons = ['sequence-gap'];
        await tick('TMFR1', 22890);
        expect(sent()).toEqual([]);
        expect(armed().map(t => !!t.pending)).toEqual([true]);
    });

    it('a snapshot read around the deal, or a failed read: at most what is shown and just opened', async () => {
        for (const reasons of [['snapshot-boundary'], ['query-failed'], ['metadata-missing', 'query-failed'], ['snapshot-boundary', 'cost-estimate']]) {
            await start();
            hold(1);
            unsettled([], reasons);
            await tick('TMFR1', 22900);
            expect(sent(), String(reasons)).toEqual([1]);
        }
        await start();
        hold(1);
        unsettled([], ['snapshot-boundary'], [parked(), parked({ action: 'Buy' })]);
        await tick('TMFR1', 22900);
        await wait(2000);
        expect(sent()).toEqual([]); // the lowest count: the buy may be shown, the close not
        expect(armed().map(t => !!t.pending)).toEqual([true]);
    });

    it('a snapshot read around a close: waits only when fewer than would go out may be left', async () => {
        await start('chart', 1);
        hold(3);
        await byHand('Cover');
        unsettled([], ['metadata-missing'], [parked()]);
        await tick('TMFR1', 22900); // 2 or 3 left, 2 wanted
        expect(sent()).toEqual([2]);
        await start();
        hold(1);
        await byHand('Cover');
        unsettled([], ['metadata-missing'], [parked()]);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([]);
        settled(0);
        await tick('TMFR1', 22890);
        expect(sent()).toEqual([]);
        expect(armed()).toEqual([]);
    });

    it('the deal comes before its order report: waits for the report, at most 2 s', async () => {
        await start();
        unsettled([parked()]);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([]);
        await byHand('Cover');
        await wait(250);
        expect(sent()).toEqual([1]);
        await start(); // no report at all: what is certainly left
        unsettled([parked()]);
        await tick('TMFR1', 22900);
        await wait(2000);
        expect(sent()).toEqual([1]);
    });

    it('a deal while an exit is still being sent: its own or a manual one, neither counted twice nor missed', async () => {
        const go = async (held: number, handLots = 1) => {
            await start('chart', held);
            let reply!: (v: unknown) => void;
            m.place.mockImplementationOnce(() => new Promise(done => { reply = done; }));
            await engine.addTrigger({ ...stop, quantity: 1, price: 22950 }, TMF as never);
            await tick('TMFR1', 22950);
            expect(sent()).toEqual([1]);
            await emit(edit(fNew!, { order: { id: 'hand', quantity: handLots, account: F1, action: 'Sell', oc_type: 'Cover' },
                contract: { code: 'TMFL6', full_code: '' }, event_id: `v1:FO:S:R:${++seq}` }));
            return reply;
        };
        const reply = await go(2); // its own: the order report and deal come before the reply
        unsettled([parked()]);
        await emit(edit(fDeal!, { trade_id: 'hand', exchange_seq: 'x1', quantity: 1, action: 'Sell', code: 'TMFL6', full_code: '',
            broker_id: F1.broker_id, account_id: F1.account_id, event_id: `v1:FD:S:R:${++seq}` }));
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([1]);
        reply({ order: { id: 'hand' }, status: { status: 'PendingSubmit' } });
        await wait(250);
        expect(sent()).toEqual([1, 1]);

        await go(3, 2); // another size: a manual one, counted beside the exit's own lot
        hold(4);
        unsettled([parked({ quantity: 2 })]);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([1, 1]); // 4 shown - 2 by hand - 1 being sent

        await go(4); // cannot tell, no reply: the lower count after 2 s
        hold(3);
        unsettled([parked()]);
        await tick('TMFR1', 22900);
        expect(sent()).toEqual([1]);
        await wait(2000);
        expect(sent()).toEqual([1, 1]);
    });
    const bodies = () => m.notify.mock.calls.map(([n]) => (n as { body: string }).body).join('\n');
});

describe('a chart stop behind another exit: told in time', () => {
    const take = { code: 'TMFR1', condition: 'above', price: 23100, action: 'Sell', quantity: 2, kind: 'take', octype: 'Cover', send: { type: 'LMT', ticks: 0 } } as const;
    const stop = { code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity: 2, kind: 'stop', octype: 'Cover' } as const;
    const note = (title: string) => m.notify.mock.calls.map(([n]) => n as { title: string; body: string }).filter(n => n.title.includes(title)).at(-1)?.body ?? '';
    async function start(first: Record<string, unknown>) {
        m.place.mockClear();
        m.notify.mockClear();
        orders = 0;
        await boot();
        hold(2);
        await engine.addTrigger(first as never, TMF as never);
        await engine.addChartExit(stop, TMF as never);
        await tick('TMFR1', 23000);
    }

    it('a resting limit exit holds every lot: 待確認 once it had 3 s to fill, names it, and the user can send', async () => {
        await start(take);
        await tick('TMFR1', 23100);
        expect(sent()).toEqual([2]);
        const r = row('Submitted', 0, 0);
        m.trades = [{ ...r, order: { ...r.order, quantity: 2, price_type: 'LMT', order_type: 'ROD', ordno: 'yB7' } }];
        await tick('TMFR1', 22900); // just sent: it may be filling
        expect(armed().map(t => !!t.pending)).toEqual([false]);
        await wait(3000);
        expect(sent()).toEqual([2]);
        expect(armed().map(t => !!t.pending)).toEqual([true]);
        expect(note('待確認')).toMatch(/掛單中的限價出場單保留（停利賣 2 口，委託書號 yB7）/);
        await engine.resolvePendingTrigger(armed()[0]!.id, 'send');
        await wait(0);
        expect(sent()).toEqual([2, 2]);
    });

    it('no result after the last read is told once, also when the price moved back', async () => {
        await start({ ...stop, price: 22950 });
        await tick('TMFR1', 22950);
        await tick('TMFR1', 22900);
        await tick('TMFR1', 23000);
        await wait(20_000);
        expect(note('沒有結果')).toBe('');
        await wait(10_000);
        expect(note('沒有結果')).toMatch(/停損賣 2 口.*繼續盯價/);
        await wait(60_000);
        expect(m.notify.mock.calls.filter(([n]) => (n as { title: string }).title.includes('沒有結果'))).toHaveLength(1);
        await tick('TMFR1', 22900);
        expect(armed().map(t => !!t.pending)).toEqual([true]);
        expect(sent()).toEqual([2]);
    });
});

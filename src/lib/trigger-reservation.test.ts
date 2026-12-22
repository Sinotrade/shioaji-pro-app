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
vi.mock('./trading-state', () => ({ getTradingState: () => ({ positions: m.positions, trades: m.trades,
    queries: { positions: { updatedAt: m.updatedAt, needsReconcile: m.dirty, error: null, reasons: m.reasons }, orders: { updatedAt: 1, needsReconcile: false, error: null } } }) }));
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
    m.accounts = [F1, S1]; m.positions = []; m.trades = []; m.dirty = false; m.reasons = []; m.updatedAt = 1; m.live = true; m.cached = undefined;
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
        m.reasons = [];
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
        await wait(60 * 60_000);
        await operation('Cancel', 5);
        expect(sent()).toEqual([5]);
        expect(pending()).toEqual([true]);
        expect(body()).toContain('行情已中斷');
        await tick('TMFR1', 22780);
        expect(sent()).toEqual([5]);
    });

    it('silent, but the first exit filled in full: ends quietly', async () => {
        await waiting();
        await wait(60 * 60_000);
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
        for (const [kind, last, end, goes] of [['C', '13:44:50', '13:46:00', true], ['C', '14:00:00', '14:01:00', true],
            ['C', '16:14:30', '16:15:30', false], ['I', '13:44:50', '13:46:00', false]] as const) {
            const label = `${kind} ${last} ${end}`;
            m.cached = { ...TMF, underlying_kind: kind };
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
});

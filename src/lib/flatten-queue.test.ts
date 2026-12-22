// #585: a 收盤前平倉 of a product whose last close has no result waits at the
// head of the queue; the ones behind it still run before the close. All
// broker I/O is mocked: no order is sent.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';

const F1: Account = { account_type: 'F', broker_id: 'fixture-broker-F', account_id: 'fixture-account-F',
    person_id: '', signed: true, username: '' };
const TXF = { code: 'TXFR1', target_code: 'TXFJ6', security_type: 'FUT', exchange: 'TAIFEX' };
const SIM = 'http://sim.invalid|simulation';
const MXF = { ...TXF, code: 'MXFR1', target_code: 'MXFJ6' };

const m = vi.hoisted(() => ({
    status: 'live' as string,
    tick: null as ((t: { code: string; close: number; simtrade?: boolean }) => void) | null,
    oddTick: null as ((t: { code: string; close: number; simtrade?: boolean }) => void) | null,
    heartbeat: null as (() => void) | null,
    envChanged: [] as (() => void)[],
    statusChanged: [] as (() => void)[],
    lockGranted: true,
    queued: null as ((lock: object | null) => unknown) | null,
    accounts: [] as Account[],
    env: 'http://sim.invalid|simulation' as string | null,
    place: vi.fn(),
    notify: vi.fn(),
    ensure: vi.fn(),
}));

vi.mock('./runtime', () => ({ getApiBase: () => 'http://sim.invalid' }));
vi.mock('./stream', () => ({
    getStreamStatus: () => m.status,
    subscribeStatusStore: (cb: () => void) => { m.statusChanged.push(cb); return () => undefined; },
    onOrderEvent: () => () => undefined,
    onAnyTick: (cb: typeof m.tick) => { m.tick = cb; return () => undefined; },
    onOddLotTick: (cb: typeof m.tick) => { m.oddTick = cb; return () => undefined; },
    onAnyBidAsk: (cb: (b: unknown) => void) => { (m as Record<string, unknown>).bidask = cb; return () => undefined; },
    onStreamEvent: (name: string, cb: () => void) => { if (name === 'heartbeat') m.heartbeat = cb; return () => undefined; },
}));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts,
    selectedFutures: m.accounts.find(a => a.account_type === 'F') ?? null, selectedStock: null }) }));
vi.mock('./trade', () => ({ notify: m.notify, placeQuickOrder: m.place }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure, getCachedContract: () => undefined }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ positions: [],
    queries: { positions: { updatedAt: null, needsReconcile: false, error: null } } }) }));
vi.mock('./shioaji', () => ({ fetchTrades: async () => (m as unknown as { trades?: unknown[] }).trades ?? [] }));
vi.mock('./protection-env', () => {
    const envBase = (env: string) => env.slice(0, env.lastIndexOf('|'));
    return {
        currentProtectionEnv: () => m.env,
        refreshProtectionEnv: async () => undefined,
        onProtectionEnvChange: (cb: () => void) => { m.envChanged.push(cb); return () => undefined; },
        envBase,
        reportEnvMatches: (env: string, base: string) => envBase(env) === base,
        watchProtectionEnv: () => undefined,
    };
});

let store = new Map<string, string>();
let engine: typeof import('./trigger-engine');

/** Launch (or reload) the main window; `keepStore` keeps persisted triggers. */
async function boot(opts: { keepStore?: boolean } = {}) {
    vi.resetModules();
    if (!opts.keepStore) store = new Map();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('navigator', { locks: { request: (_n: string, a: unknown, b?: (lock: object | null) => unknown) => {
        const cb = (typeof a === 'function' ? a : b) as (lock: object | null) => unknown;
        if (typeof a === 'function' || !(a as { ifAvailable?: boolean }).ifAvailable) { m.queued = cb; return new Promise(() => undefined); }
        const r = cb(m.lockGranted ? {} : null); return Promise.resolve(r instanceof Promise ? undefined : r); } } });
    m.tick = null; m.heartbeat = null; m.envChanged = []; m.statusChanged = []; m.queued = null;
    engine = await import('./trigger-engine');
    engine.startTriggerEngine();
    await flush();
}
async function flush() { for (let i = 0; i < 6; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); }
const h = vi.hoisted(() => ({ paused: [] as unknown[], execute: vi.fn() }));
vi.mock('./bracket', async o => ({ ...(await o<object>()), getBrackets: () => [], dismissBracket: vi.fn() }));
vi.mock('./execution/background', async o => ({ ...(await o<object>()), getBackgroundPrograms: () => [], beginWindowFlatten: async () => true, endWindowFlatten: async () => undefined,
    flattenPausedCloses: () => h.paused, keepWindowFlatten: () => undefined, stillHoldingFlatten: async () => true }));
vi.mock('./conditional/flatten', async o => ({ ...(await o<object>()), executeFlatten: h.execute }));
beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 9, 7, 5, 30));
    vi.stubGlobal('BroadcastChannel', undefined);
    m.status = 'live'; m.accounts = [F1]; m.env = SIM; m.lockGranted = true;
    m.notify.mockReset(); h.paused = [];
    m.ensure.mockResolvedValue(TXF); h.execute.mockReset();
    h.execute.mockResolvedValue({ stopped: 0, cancelled: 0, cancelFailed: [], sent: [], notSent: [], skipped: [], remaining: [] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const arm = (c: typeof TXF, time: object) => engine.addTrigger({ code: c.code, condition: 'above', price: 0, action: 'Sell', quantity: 0,
    kind: 'stop', time } as never, c as never);
const runs = () => h.execute.mock.calls.map(c => (c[0] as { type: string; codes?: string[] }).codes?.at(-1) ?? 'account');
const start = async () => {
    await boot();
    vi.stubGlobal('navigator', {});
    (await import('./conditional/runtime')).startConditionalRuntime();
    return Date.now() + 600_000; // 13:40
};

it.each([[60_000, 'code', 'MXFJ6'], [60_000, 'account', 'account'], [0, 'account', 'account']] as const)(
    'A is paused: the one due %i ms later (%s) runs at once, A waits, never runs and lapses at the close', async (later, scope, ran) => {
        const at = await start();
        h.paused = [{ account: F1, code: 'TXFJ6' }];
        await arm(TXF, { kind: 'flatten', at, scope: 'code' });
        await arm(MXF, { kind: 'flatten', at: at + later, scope });
        await vi.advanceTimersByTimeAsync(600_000 + later + 2_500);
        expect(runs()).toEqual([ran]);
        expect(engine.getTriggers().map(t => t.orderCode)).toEqual(['TXFJ6']);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(runs()).toEqual([ran]);
        expect(engine.getTriggers()).toEqual([]);
        expect(m.notify.mock.calls.at(-1)![0]).toMatchObject({ title: '收盤前平倉沒有執行', body: expect.stringContaining('已過收盤') });
    });

it('nothing paused: in the order they are due, each once', async () => {
    const at = await start();
    await arm(MXF, { kind: 'flatten', at: at + 1000, scope: 'code' });
    await arm(TXF, { kind: 'flatten', at, scope: 'code' });
    await vi.advanceTimersByTimeAsync(700_000);
    expect(runs()).toEqual(['TXFJ6', 'MXFJ6']);
});

it('A decided meanwhile: it runs once its position had time to settle', async () => {
    const at = await start();
    h.paused = [{ account: F1, code: 'TXFJ6' }];
    await arm(TXF, { kind: 'flatten', at, scope: 'code' });
    await vi.advanceTimersByTimeAsync(620_000);
    expect(runs()).toEqual([]);
    h.paused = [];
    await vi.advanceTimersByTimeAsync(1_500);
    expect(runs()).toEqual([]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(runs()).toEqual(['TXFJ6']);
});

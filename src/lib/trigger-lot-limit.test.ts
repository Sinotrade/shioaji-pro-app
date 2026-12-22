// 期交所每筆委託口數上限在觸價引擎：停損停利超過市價單上限改送範圍市價 IOC（一張、不拆單、
// 不自動補送）；進場單不改價別。券商 I/O 全部是假的，沒有送出委託。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';

const F1: Account = { account_type: 'F', broker_id: 'fixture-broker-F', account_id: 'fixture-account-F',
    person_id: '', signed: true, username: '' };
const TXF = { code: 'TXFR1', target_code: 'TXFJ6', security_type: 'FUT', exchange: 'TAIFEX', underlying_kind: 'I', root: 'TXF' };
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const SIM = 'http://sim.invalid|simulation';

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
const tick = async (close: number, simtrade = false) => { m.tick!({ code: 'TXFR1', close, simtrade }); await flush(); };

function addStop(over: Record<string, unknown> = {}) {
    return engine.addTrigger({ code: 'TXFR1', condition: 'below', price: 48000, action: 'Sell', quantity: 1, kind: 'stop', ...over },
        TXF as never);
}

beforeEach(() => {
    vi.useFakeTimers();
    at('2026-12-22T21:00:00+08:00');
    vi.stubGlobal('BroadcastChannel', undefined);
    m.status = 'live'; m.accounts = [F1]; m.env = SIM; m.lockGranted = true;
    for (const f of [m.place, m.notify, m.ensure]) f.mockReset();
    m.ensure.mockResolvedValue(TXF);
    let n = 0;
    // like placeQuickOrder: beforeSend runs right before sending and may refuse
    m.place.mockImplementation(async (...args: unknown[]) => {
        (args[4] as { beforeSend?: () => void } | undefined)?.beforeSend?.();
        return { order: { id: `exit-${++n}` }, status: { status: 'PendingSubmit' } };
    });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });



const place = () => m.place.mock.calls[0]!;
const said = () => m.notify.mock.calls.map(([n]) => `${(n as { title: string }).title} ${(n as { body: string }).body}`).join('\n').replace(/[\u2060-\u2064]/g, '');
async function fire(over: Record<string, unknown>) {
    await boot();
    expect(await addStop(over)).toBeTruthy();
    await tick(48300);
    await tick(47990);
}

describe('exits above the market-order limit', () => {
    it.each([
        ['夜盤 6 口', '2026-12-22T21:00:00+08:00', 6],
        ['日盤 11 口', '2026-12-22T10:00:00+08:00', 11],
    ])('%s：一張範圍市價 IOC，並說明原因', async (_name, time, quantity) => {
        at(time);
        await fire({ quantity });
        expect(m.place).toHaveBeenCalledOnce();
        expect(place()[2]).toBeNull();
        expect(place()[3]).toBe(quantity);
        expect(place()[4]).toMatchObject({ futuresPriceType: 'MKP' });
        expect(said()).toContain('改用範圍市價');
    });

    it.each([
        ['夜盤 5 口', '2026-12-22T21:00:00+08:00', 5],
        ['日盤 10 口', '2026-12-22T10:00:00+08:00', 10],
    ])('%s：仍是市價', async (_name, time, quantity) => {
        at(time);
        await fire({ quantity });
        expect(m.place).toHaveBeenCalledOnce();
        expect(place()[4]).not.toHaveProperty('futuresPriceType');
    });

    it('沒有收單：立刻說部位仍在與口數，不補送', async () => {
        m.place.mockRejectedValue(Object.assign(new Error('無同方限價委託'), { mutationNotStarted: true }));
        await fire({ quantity: 8 });
        expect(m.place).toHaveBeenCalledOnce();
        expect(said()).toContain('無同方限價委託');
        expect(said()).toContain('仍有 8 口');
    });

    it('只成交一部分：說剩下幾口，不補送', async () => {
        await fire({ quantity: 8 });
        (m as unknown as { trades: unknown[] }).trades = [{ contract: { code: 'TXFJ6', security_type: 'FUT' },
            order: { id: 'exit-1', action: 'Sell', quantity: 8, account: F1 },
            status: { id: 'exit-1', status: 'Cancelled', deal_quantity: 3, cancel_quantity: 5, deals: [{ seq: '1', price: 47990, quantity: 3, ts: Date.now() / 1000 }] } }];
        await vi.advanceTimersByTimeAsync(3100);
        await flush();
        (m as unknown as { trades: unknown[] }).trades = [];
        expect(said()).toContain('仍有 5 口');
        expect(m.place).toHaveBeenCalledOnce();
    });
});

describe('when set', () => {
    it('平倉用途超過夜盤上限：建立時就說會改用範圍市價', async () => {
        await boot();
        expect(await addStop({ quantity: 6 })).toBeTruthy();
        expect(said()).toContain('夜盤 5 口');
        expect(said()).toContain('範圍市價');
    });
    it('市價進場超過日夜盤上限：不建立，提示範圍市價', async () => {
        await boot();
        expect(await addStop({ quantity: 11, role: 'entry' })).toBeNull();
        expect(said()).toContain('範圍市價');
        expect(engine.getTriggers()).toHaveLength(0);
    });
    it('範圍市價進場 11 口照常建立；超過 100 口不建立', async () => {
        await boot();
        expect(await addStop({ quantity: 11, role: 'entry', send: { type: 'MKP' } })).toBeTruthy();
        expect(await addStop({ quantity: 101, send: { type: 'MKP' } })).toBeNull();
        expect(said()).toContain('100 口');
    });
});

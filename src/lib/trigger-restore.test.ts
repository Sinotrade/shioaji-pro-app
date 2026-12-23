import { operationNotice } from '../test/operation-notice';
// Restore confirmation for triggers already past their price when the
// executor (re)starts (#144). All broker I/O is mocked: no order is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';

const F1: Account = { account_type: 'F', broker_id: 'fixture-broker-F', account_id: 'fixture-account-F',
    person_id: '', signed: true, username: '' };
const TXF = { code: 'TXFR1', target_code: 'TXFJ6', security_type: 'FUT', exchange: 'TAIFEX' };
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
    /** 移動停損要跳動點：測試要用時放商品（預設沒有，跟原本一樣） */
    cached: undefined as unknown,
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
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure, getCachedContract: () => m.cached }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ positions: [],
    queries: { positions: { updatedAt: null, needsReconcile: false, error: null } } }) }));
vi.mock('./shioaji', () => ({ fetchTrades: async () => [] }));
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
const heartbeat = async () => { m.heartbeat!(); await flush(); };
const setStatus = async (status: string) => { m.status = status; m.statusChanged.forEach(cb => cb()); await flush(); };
const setEnv = async (env: string | null) => { m.env = env; m.envChanged.forEach(cb => cb()); await flush(); };
const only = () => engine.getTriggers()[0]!;
const titles = () => m.notify.mock.calls.map(([n]) => (n as { title: string }).title);

function addStop(over: Record<string, unknown> = {}) {
    return engine.addTrigger({ code: 'TXFR1', condition: 'below', price: 48000, action: 'Sell', quantity: 1, kind: 'stop', ...over },
        TXF as never);
}

/** Stop at 48000 created while price was 48300, then the app reloads. */
async function restoredStop(over: Record<string, unknown> = {}) {
    await boot();
    await addStop(over);
    await tick(48300);
    await boot({ keepStore: true });
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('BroadcastChannel', undefined);
    m.status = 'live'; m.accounts = [F1]; m.env = SIM; m.lockGranted = true;
    for (const f of [m.place, m.notify, m.ensure]) f.mockReset();
    m.ensure.mockResolvedValue(TXF);
    m.cached = undefined;
    let n = 0;
    // like placeQuickOrder: beforeSend runs right before sending and may refuse
    m.place.mockImplementation(async (...args: unknown[]) => {
        (args[4] as { beforeSend?: () => void } | undefined)?.beforeSend?.();
        return { order: { id: `exit-${++n}` }, status: { status: 'PendingSubmit' } };
    });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('restore confirmation (#144)', () => {
    it('a trigger already past on the first tick after reload becomes 待確認 and sends nothing', async () => {
        await restoredStop();
        await tick(47900);
        await tick(47800);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending?.price).toBe(47900);
        expect(titles()).toContain('觸價單待確認（未自動送出）');
        await vi.advanceTimersByTimeAsync(600);
        expect(engine.getTriggers()).toHaveLength(1);
        // still pending after another reload; nothing is sent on its ticks
        await boot({ keepStore: true });
        await tick(47700);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending).toBeTruthy();
    });

    it('a trigger not past on the first tick after reload resumes normally', async () => {
        await restoredStop();
        await tick(48200);
        expect(only().pending).toBeUndefined();
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('a stream reconnect in the same environment keeps immediate firing', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await setEnv(null); // stream down → mode forgotten
        await setEnv(SIM);
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    async function outage(ms: number) {
        await setStatus('down');
        await setEnv(null); // mode forgotten while down
        await vi.advanceTimersByTimeAsync(ms);
        await setStatus('live');
        await setEnv(SIM);
    }

    it('a 59 s same-environment outage keeps immediate firing', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await outage(59_000);
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('a 61 s same-environment outage is a restart: already past → 待確認; alerts still notify', async () => {
        await boot();
        await addStop();
        await engine.addTrigger({ code: 'TXFR1', condition: 'below', price: 48000, action: 'Buy', quantity: 0, kind: 'alert' });
        await tick(48300);
        await outage(61_000);
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        expect(titles()).toContain('到價警示');
        expect(only().kind).toBe('stop');
        expect(only().pending?.price).toBe(47900);
    });

    it('a 61 s outage with the first tick not past resumes normally', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await outage(61_000);
        await tick(48100);
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('a 105 s silent stall (status still live, no tick / heartbeat) is a restart', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await vi.advanceTimersByTimeAsync(105_000);
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending?.price).toBe(47900);
    });

    it('a 2 h sleep with the status still live is a restart; heartbeats every 30 s are not', async () => {
        await boot();
        await addStop();
        await tick(48300);
        for (let i = 0; i < 4; i++) { await vi.advanceTimersByTimeAsync(30_000); await heartbeat(); }
        await tick(47900); // quiet market with heartbeats: normal firing
        expect(m.place).toHaveBeenCalledTimes(1);

        await boot();
        await addStop();
        await tick(48300);
        await vi.advanceTimersByTimeAsync(2 * 3600_000);
        await heartbeat(); // first activity after waking up
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(only().pending).toBeTruthy();
    });

    it('a long stretch with the server mode unknown counts toward the 60 s, even with heartbeats', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await setEnv(null);
        for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(25_000); await heartbeat(); }
        await setEnv(SIM);
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending).toBeTruthy();
    });

    it('a manual 送出 refused before sending (declined / kill switch) returns to 待確認 with its OCO pair', async () => {
        await boot();
        await addStop({ group: 'g3' });
        await addStop({ group: 'g3', kind: 'take', condition: 'above', price: 48600 });
        await tick(48300);
        await boot({ keepStore: true });
        await tick(47900);
        const stop = engine.getTriggers().find(t => t.kind === 'stop')!;
        m.place.mockRejectedValueOnce(Object.assign(new Error('已取消下單'), { mutationNotStarted: true }));
        await engine.resolvePendingTrigger(stop.id, 'send');
        await flush();
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers().map(t => [t.kind, !!t.pending]).sort()).toEqual([['stop', true], ['take', false]]);
        expect(engine.isGroupProcessed(SIM, 'g3')).toBe(false);
        expect(engine.getExits()).toHaveLength(0); // nothing reserved
        expect(titles()).toContain('觸價單未送出（仍待確認）');
        await tick(47850);
        await engine.resolvePendingTrigger(stop.id, 'send'); // the user can try again
        await flush();
        expect(m.place).toHaveBeenCalledTimes(2);
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('試撮 ticks count as stream activity but never fire', async () => {
        await boot();
        await addStop();
        await tick(48300);
        for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(40_000); await tick(47000, true); }
        expect(m.place).not.toHaveBeenCalled();
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('quiet market: 26 s silence, then a 5 s blip (heartbeat before /info) keeps immediate firing', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await vi.advanceTimersByTimeAsync(26_000);
        await setStatus('down');
        await setEnv(null);
        await vi.advanceTimersByTimeAsync(5_000);
        await setStatus('live');
        await heartbeat(); // reconnect heartbeat arrives before the mode is known
        await setEnv(SIM); // protection can evaluate again: counts as activity
        await vi.advanceTimersByTimeAsync(30_000);
        await heartbeat();
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('a 95 s silent stall with the status still live is a restart', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await vi.advanceTimersByTimeAsync(95_000);
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending).toBeTruthy();
    });

    it('送出 refused before firing (contract lookup fails) stays 待確認 and can be retried', async () => {
        await restoredStop();
        await tick(47900);
        m.ensure.mockRejectedValueOnce(new Error('boom'));
        await engine.resolvePendingTrigger(only().id, 'send');
        await flush();
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending).toBeTruthy();
        expect(engine.getExits()).toHaveLength(0);
        expect(titles()).toContain('觸價單未送出（仍待確認）');
        await engine.resolvePendingTrigger(only().id, 'send');
        await flush();
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('while the order confirmation is open the OCO sibling stays armed; if it fires, the send is refused', async () => {
        await boot();
        await addStop({ group: 'g4' });
        await addStop({ group: 'g4', kind: 'take', condition: 'above', price: 48600 });
        await tick(48300);
        await boot({ keepStore: true });
        await tick(47900);
        const stop = engine.getTriggers().find(t => t.kind === 'stop')!;
        let approve!: () => void;
        m.place.mockImplementationOnce((...args: unknown[]) => new Promise((resolve, reject) => {
            approve = () => {
                try {
                    (args[4] as { beforeSend: () => void }).beforeSend();
                    resolve({ order: { id: 'late' }, status: { status: 'PendingSubmit' } });
                } catch (e) { reject(e); }
            };
        }));
        await engine.resolvePendingTrigger(stop.id, 'send');
        await flush();
        expect(m.place).toHaveBeenCalledTimes(1); // dialog open
        expect(engine.getTriggers()).toHaveLength(2); // nothing fired yet
        await tick(48700); // the take fires meanwhile
        expect(m.place).toHaveBeenCalledTimes(2);
        expect(engine.getTriggers()).toHaveLength(0);
        approve(); // user confirms the dialog too late
        await flush();
        expect(m.place).toHaveBeenCalledTimes(2);
        expect(engine.getExits()).toHaveLength(1); // only the take's exit
        expect(titles()).toContain('觸價單未送出');
    });

    it('refused after firing (not sent): back to 待確認; siblings re-evaluated against the latest price', async () => {
        await boot();
        await addStop({ group: 'g5' });
        await addStop({ group: 'g5', kind: 'take', condition: 'above', price: 48600 });
        await tick(48300);
        await boot({ keepStore: true });
        await tick(47900);
        const stop = engine.getTriggers().find(t => t.kind === 'stop')!;
        let refuse!: () => void;
        m.place.mockImplementationOnce((...args: unknown[]) => {
            (args[4] as { beforeSend: () => void }).beforeSend(); // fired: OCO pair removed
            return new Promise((_resolve, reject) => {
                refuse = () => reject(Object.assign(new Error('preflight refused'), { mutationNotStarted: true }));
            });
        });
        await engine.resolvePendingTrigger(stop.id, 'send');
        await flush();
        expect(engine.getTriggers()).toHaveLength(0);
        await tick(48700); // the take is not armed while the send is in flight
        refuse();
        await flush();
        // stop back to 待確認; the take, past at 48700, fires on re-evaluation
        expect(m.place).toHaveBeenCalledTimes(2);
        expect(m.place.mock.calls[1]![4].source).toBe('auto');
        expect(engine.getTriggers()).toHaveLength(0);
        expect(engine.isGroupProcessed(SIM, 'g5')).toBe(true);
        expect(engine.getExits().map(e => e.kind)).toEqual(['take']);
    });

    it('records why a trigger is pending: restart / long disconnect / environment switch', async () => {
        await restoredStop();
        await tick(47900);
        expect(only().pending?.reason).toBe('restart');
        expect(operationNotice(m.notify, '觸價單待確認（未自動送出）').body).toContain('沒有自動送單'); // the reason itself is shown in the panel

        const beforeDisconnect = m.notify.mock.calls.length;
        await boot();
        await addStop();
        await tick(48300);
        await outage(61_000);
        await tick(47900);
        expect(only().pending?.reason).toBe('disconnect');
        expect(operationNotice(m.notify, '觸價單待確認（未自動送出）', beforeDisconnect).body).toContain('沒有自動送單'); // the reason itself is shown in the panel

        await boot();
        await addStop();
        await tick(48300);
        await setEnv('http://sim.invalid|production');
        await tick(48300);
        await setEnv(SIM);
        await tick(47900);
        expect(only().pending?.reason).toBe('env');
    });

    it('送出 when the price is back on the non-trigger side needs an explicit allowUnpast', async () => {
        await restoredStop();
        await tick(47900);
        await tick(48100); // back above the stop
        await expect(engine.resolvePendingTrigger(only().id, 'send')).rejects.toThrow('目前已未穿價');
        expect(m.place).not.toHaveBeenCalled();
        await engine.resolvePendingTrigger(only().id, 'send', { allowUnpast: true });
        await flush();
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('refuses a price that crosses back while the manual confirmation is open', async () => {
        await restoredStop();
        await tick(47900);
        const id = only().id;
        let approve!: () => void;
        m.place.mockImplementationOnce((...args: unknown[]) => new Promise((resolve, reject) => {
            approve = () => {
                try {
                    (args[4] as { beforeSend: () => void }).beforeSend();
                    resolve({ order: { id: 'late' }, status: { status: 'PendingSubmit' } });
                } catch (e) { reject(e); }
            };
        }));
        await engine.resolvePendingTrigger(id, 'send');
        await flush();
        await tick(48100); // now above the stop, after the user entered the dialog
        approve();
        await flush();
        expect(only().pending).toBeTruthy();
        expect(engine.getExits()).toHaveLength(0);
        expect(m.notify.mock.calls.some(([n]) => n.title === '觸價單未送出（仍待確認）'
            && n.body.includes('目前價 48100'))).toBe(true);
        // the card keeps the reason until the next try
        expect(engine.getSendRefusals()[id]?.reason).toContain('目前價 48100');
        await engine.resolvePendingTrigger(id, 'send', { allowUnpast: true });
        await flush();
        expect(m.place).toHaveBeenCalledTimes(2);
        expect(engine.getTriggers()).toHaveLength(0);
        expect(engine.getSendRefusals()).toEqual({});
    });

    it('switching back to the trigger\'s environment is a restore', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await setEnv('http://sim.invalid|production');
        await tick(47000); // other environment: not evaluated
        await setEnv(SIM);
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending?.price).toBe(47900);
    });

    it('keep: fires only after price is seen on the other side and crosses again (persisted)', async () => {
        await restoredStop();
        await tick(47900);
        await engine.resolvePendingTrigger(only().id, 'keep');
        expect(only().pending).toBeUndefined();
        expect(only().awaitingRecross).toBe(true);
        await tick(47800);
        await boot({ keepStore: true });
        await tick(47700);
        expect(m.place).not.toHaveBeenCalled();
        await tick(48100); // back on the non-trigger side → armed
        expect(only().awaitingRecross).toBeUndefined();
        expect(m.place).not.toHaveBeenCalled();
        await tick(47950);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('send: re-checks stream, account and a fresh tick, then places exactly once as a user order', async () => {
        await restoredStop();
        await tick(47900);
        const id = only().id;
        await tick(47850); // price moved: no exact match is required
        m.accounts = [];
        await expect(engine.resolvePendingTrigger(id, 'send')).rejects.toThrow('帳戶');
        m.accounts = [F1];
        await setStatus('down');
        await expect(engine.resolvePendingTrigger(id, 'send')).rejects.toThrow('行情');
        expect(engine.getTriggers()[0]!.pending).toBeTruthy();
        await setStatus('live');
        await expect(engine.resolvePendingTrigger(id, 'send')).rejects.toThrow('尚未收到新成交價'); // needs a fresh tick
        expect(m.place).not.toHaveBeenCalled();
        await tick(47800);
        await engine.resolvePendingTrigger(id, 'send');
        await flush();
        expect(m.place).toHaveBeenCalledTimes(1);
        const [, action, price, qty, opts] = m.place.mock.calls[0]!;
        expect([action, price, qty, opts.account.account_id]).toEqual(['Sell', null, 1, 'fixture-account-F']);
        expect(opts.confirmLivePriceCode).toBe('TXFR1');
        // a manual trigger may be an entry: risk checks apply, recorded as a user order
        expect([opts.bypassRisk, opts.source]).toEqual([false, 'manual']);
        await expect(engine.resolvePendingTrigger(id, 'send')).rejects.toThrow('不在待確認');
        await tick(47000);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getExits()[0]!.status).toBe('working');
    });

    it('an environment change drops known prices: send waits for a fresh tick', async () => {
        await restoredStop();
        await tick(47900);
        await vi.advanceTimersByTimeAsync(600);
        expect(engine.getTriggers()[0]!.pending).toBeTruthy();
        await setEnv('http://sim.invalid|production');
        await setEnv(SIM);
        await expect(engine.resolvePendingTrigger(only().id, 'send')).rejects.toThrow('尚未收到新成交價');
        await tick(47950);
        await engine.resolvePendingTrigger(only().id, 'send');
        await flush();
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('bracket exits sent from 待確認 stay protective (bypass risk, auto)', async () => {
        await boot();
        engine.armBracketGroup({ group: 'bracket:g', bracketId: 'plan-1', env: SIM,
            account: { account_type: 'F', broker_id: F1.broker_id, account_id: F1.account_id }, code: 'TXFR1',
            orderCode: 'TXFJ6', entryAction: 'Buy', octype: 'Cover', stopPrice: 48000, takePrice: 48600, quantity: 2 });
        await boot({ keepStore: true });
        await tick(47900);
        const stop = engine.getTriggers().find(t => t.kind === 'stop')!;
        await engine.resolvePendingTrigger(stop.id, 'send');
        await flush();
        const opts = m.place.mock.calls[0]![4];
        expect([opts.bypassRisk, opts.source, opts.ocType]).toEqual([true, 'auto', 'Cover']);
        expect(engine.getTriggers()).toHaveLength(0); // OCO sibling removed
    });

    it('executor handover with the first tick already past → 待確認', async () => {
        await boot();
        await addStop();
        await tick(48300);
        m.lockGranted = false;
        await boot({ keepStore: true }); // second main window: standby mirror
        expect(m.tick).toBeNull();
        m.queued!({}); await flush(); // the executor window closed → take over
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending?.price).toBe(47900);
    });

    it('no 待確認 notice for a held trigger removed by an OCO sibling on the same tick', async () => {
        await restoredStop({ group: 'g2', price: 48200 });
        // added after the restart: not restore-checked, fires normally
        await addStop({ group: 'g2', kind: 'take', condition: 'above', price: 48100 });
        await tick(48150); // both conditions match; the held stop is removed by the take
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
        expect(titles()).not.toContain('觸價單待確認（未自動送出）');
    });

    it('cancel removes only that trigger; a bracket\'s pair is refused', async () => {
        await restoredStop();
        await tick(47900);
        await engine.resolvePendingTrigger(only().id, 'cancel');
        expect(engine.getTriggers()).toHaveLength(0);
        expect(m.place).not.toHaveBeenCalled();

        await boot();
        engine.armBracketGroup({ group: 'bracket:g', bracketId: 'plan-1', env: SIM,
            account: { account_type: 'F', broker_id: F1.broker_id, account_id: F1.account_id }, code: 'TXFR1',
            orderCode: 'TXFJ6', entryAction: 'Buy', octype: 'Cover', stopPrice: 48000, takePrice: 48600, quantity: 2 });
        await boot({ keepStore: true });
        await tick(47900);
        const stop = engine.getTriggers().find(t => t.kind === 'stop')!;
        expect(stop.pending).toBeTruthy();
        await expect(engine.resolvePendingTrigger(stop.id, 'cancel')).rejects.toThrow('括號單');
        expect(engine.getTriggers()).toHaveLength(2);
    });

    it('OCO: sending a pending side removes its sibling and closes the group', async () => {
        await boot();
        await addStop({ group: 'g1' });
        await addStop({ group: 'g1', kind: 'take', condition: 'above', price: 48600 });
        await tick(48300);
        await boot({ keepStore: true });
        await tick(47900);
        const [stop, take] = [engine.getTriggers().find(t => t.kind === 'stop')!, engine.getTriggers().find(t => t.kind === 'take')!];
        expect(stop.pending).toBeTruthy();
        expect(take.pending).toBeUndefined();
        await engine.resolvePendingTrigger(stop.id, 'send');
        await flush();
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
        expect(engine.isGroupProcessed(SIM, 'g1')).toBe(true);
    });

    it('OCO: the other side firing normally removes the pending one', async () => {
        await boot();
        await addStop({ group: 'g1' });
        await addStop({ group: 'g1', kind: 'take', condition: 'above', price: 48600 });
        await tick(48300);
        await boot({ keepStore: true });
        await tick(47900);
        await tick(48700);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(m.place.mock.calls[0]![1]).toBe('Sell');
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('price alerts are never held: they notify on the first tick after reload', async () => {
        await boot();
        await engine.addTrigger({ code: 'TXFR1', condition: 'below', price: 48000, action: 'Buy', quantity: 0, kind: 'alert' });
        await tick(48300);
        await boot({ keepStore: true });
        await tick(47900);
        expect(titles()).toContain('到價警示');
        expect(engine.getTriggers()).toHaveLength(0);
        expect(m.place).not.toHaveBeenCalled();
        // #546 已結束（今日）的紀錄寫只通知，不寫送單
        const ended = JSON.parse(store.get('sj-pro-trigger-ended') ?? '[]') as { reason: string; trigger: { history?: { text: string }[] } }[];
        const lines = ended.flatMap(e => e.trigger.history ?? []).map(h => h.text);
        expect(ended.map(e => e.reason)).toEqual(['fired']);
        expect(lines.at(-1)).toMatch(/^已觸發（只通知）：現價 /);
        expect(lines.join('\n')).not.toContain('送單');
    });

    it('the pending description masks the account in privacy mode', async () => {
        await restoredStop();
        await tick(47900);
        const line = engine.describePending(only(), 47850, true);
        expect(line).not.toContain('fixture-account-F');
        expect(line).toContain('目前 47850（差 -150）');
        expect(engine.describePending(only(), 47850, false)).toContain('fixture-account-F');
    });
});

describe('停損＋停利＋移動停損都勾：一筆進場只會出場一次', () => {
    // 48000 買進：停損 4 檔（47996）、停利 12 檔（48012）、獲利 8 檔啟動、回吐 4 檔
    async function armAll() {
        m.cached = { ...TXF, tick: 1 };
        await boot();
        const { newTrail } = await import('./conditional/trailing');
        engine.armBracketGroup({ group: 'bracket:all', bracketId: 'plan-all', env: SIM,
            account: { account_type: 'F', broker_id: F1.broker_id, account_id: F1.account_id }, code: 'TXFR1',
            orderCode: 'TXFJ6', entryAction: 'Buy', octype: 'Cover', stopPrice: 47996, takePrice: 48012, quantity: 1,
            trail: newTrail(48000, 8, 4, 1) });
        await tick(48001);
        const stop = () => engine.getTriggers().find(t => t.kind === 'stop')?.price;
        return { stop };
    }

    it('先到停利：停利出場，移動停損的停損一起取消，之後跌破也不再送', async () => {
        const { stop } = await armAll();
        await tick(48008); // 獲利 8 檔：啟動，停損移到 48004
        expect(stop()).toBe(48004);
        await tick(48010);
        expect(stop()).toBe(48006);
        await tick(48012);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
        await tick(48005);
        await tick(47990);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(m.place.mock.calls[0]!.slice(1, 4)).toEqual(['Sell', null, 1]); // 市價賣 1 口
    });

    it('先回吐：移動停損的停損出場，停利一起取消，之後漲到停利也不再送', async () => {
        const { stop } = await armAll();
        await tick(48010);
        expect(stop()).toBe(48006);
        await tick(48006);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
        await tick(48012);
        await tick(48020);
        expect(m.place).toHaveBeenCalledTimes(1);
    });
});

describe('收盤到夜盤開盤之間不收單', () => {
    const at = (h: number, mi: number) => vi.setSystemTime(Date.UTC(2026, 11, 22, h - 8, mi));

    /** the stream stays connected */
    const until = async (h: number, mi: number) => {
        const end = Date.UTC(2026, 11, 22, h - 8, mi);
        while (Date.now() < end) { await vi.advanceTimersByTimeAsync(Math.min(20_000, end - Date.now())); await heartbeat(); }
    };

    it('a price past the stop at 13:46 does not fire or use it up; the first price from 15:00 does', async () => {
        at(13, 40);
        await boot();
        await addStop();
        await tick(48300);
        await until(13, 46);
        await tick(47900);
        await until(14, 55);
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending).toBeUndefined();
        await until(15, 0);
        await tick(47850);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('a stop waiting for confirmation is not sent then and stays', async () => {
        at(13, 40);
        await restoredStop();
        await tick(47900);
        at(14, 0);
        await engine.resolvePendingTrigger(only().id, 'send');
        await flush();
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending).toBeTruthy();
        expect(m.notify.mock.calls.map(([n]) => (n as { body: string }).body).join()).toContain('夜盤 14:50 起可下單');
    });

    it('指定時間 in those hours is refused when set', async () => {
        at(13, 40);
        await boot();
        const said = await addStop({ time: { kind: 'send', at: Date.UTC(2026, 11, 22, 6, 0) } }).catch((e: Error) => e);
        expect(JSON.stringify([said, String(said), m.notify.mock.calls])).toContain('這個時間不收單');
        expect(engine.getTriggers()).toHaveLength(0);
    });

    /** 台北 12/22 h:mi:s as the exchange has it */
    const exchange = (h: number, mi: number, s = 0) => Date.UTC(2026, 11, 22, h - 8, mi) + s * 1000;
    const stamp = (ms: number) => {
        const t = new Date(ms + 8 * 3600_000).toISOString();
        return { date: t.slice(0, 10), time: `${t.slice(11, 23)}000` };
    };
    /** A trade the exchange made at `ms` */
    const trade = async (close: number, ms: number) => { m.tick!({ code: 'TXFR1', close, ...stamp(ms) }); await flush(); };

    it.each([['fast', 120_000], ['slow', -120_000]])('a PC clock 2 minutes %s: the time on the trade decides', async (_name, skew) => {
        for (const [ms, sent] of [[exchange(13, 44, 30), 1], [exchange(13, 45, 0.2), 0], [exchange(14, 59, 59), 0], [exchange(15, 0, 0.1), 1]] as const) {
            m.place.mockClear();
            vi.setSystemTime(ms - 10_000 + skew);
            await boot();
            await addStop();
            const clock = await import('./exchange-clock');
            for (let i = 0; i < 10; i++) { // live quotes tell how far off the clock is
                clock.noteQuoteTime(stamp(Date.now() - skew));
                await vi.advanceTimersByTimeAsync(1000);
            }
            await trade(47900, ms);
            expect(m.place, stamp(ms).time).toHaveBeenCalledTimes(sent);
            expect(engine.getTriggers(), stamp(ms).time).toHaveLength(1 - sent);
        }
    });

    it('a slow PC clock not measured yet: a trade of 13:45:01 still does not fire', async () => {
        vi.setSystemTime(exchange(13, 43));
        await boot();
        await addStop();
        await trade(47900, exchange(13, 45, 1));
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending).toBeUndefined();
    });

    it('fired just before the close but refused at the send: it and its OCO pair stay armed', async () => {
        at(13, 40);
        await boot();
        const { FuturesGapError } = await import('./futures-gap');
        await addStop({ group: 'gap' });
        await addStop({ group: 'gap', kind: 'take', condition: 'above', price: 48600 });
        await trade(48300, exchange(13, 40));
        await until(13, 45);
        m.place.mockRejectedValueOnce(new FuturesGapError('這筆沒有送出，夜盤 14:50 起可下單'));
        await trade(47900, exchange(13, 44, 59));
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers().map(t => [t.kind, !!t.pending]).sort()).toEqual([['stop', false], ['take', false]]);
        expect(engine.isGroupProcessed(SIM, 'gap')).toBe(false);
        expect(engine.getExits()).toHaveLength(0);
        expect(engine.getEndedTriggers()).toHaveLength(0);
        expect(titles()).not.toContain('觸價單未送出');
        await until(15, 0);
        await trade(47850, exchange(15, 0, 1));
        expect(m.place).toHaveBeenCalledTimes(2);
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('指定時間 14:50 on a clock 2 minutes fast goes out when orders are taken, not before', async () => {
        const skew = 120_000;
        vi.setSystemTime(exchange(14, 47) + skew);
        await boot();
        await addStop({ time: { kind: 'send', at: exchange(14, 50) } });
        const clock = await import('./exchange-clock');
        const run = async (end: number) => {
            while (Date.now() - skew < end) { clock.noteQuoteTime(stamp(Date.now() - skew)); await vi.advanceTimersByTimeAsync(1000); await heartbeat(); }
        };
        await run(exchange(14, 49, 50));
        expect(m.place).not.toHaveBeenCalled();
        expect(engine.getTriggers()).toHaveLength(1);
        await run(exchange(14, 50, 5));
        expect(m.place).toHaveBeenCalledTimes(1);
    });
});

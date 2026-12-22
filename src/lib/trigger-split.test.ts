// 自動拆單：停損觸發時超過每筆上限。送單流程是真的（placeQuickOrder），只有券商 I/O 是假的，沒有送出委託。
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
    getStreamStatus: () => m.status, getQuote: () => undefined,
    subscribeStatusStore: (cb: () => void) => { m.statusChanged.push(cb); return () => undefined; },
    onOrderEvent: () => () => undefined,
    onAnyTick: (cb: typeof m.tick) => { m.tick = cb; return () => undefined; },
    onOddLotTick: (cb: typeof m.tick) => { m.oddTick = cb; return () => undefined; },
    onAnyBidAsk: (cb: (b: unknown) => void) => { (m as Record<string, unknown>).bidask = cb; return () => undefined; },
    onStreamEvent: (name: string, cb: () => void) => { if (name === 'heartbeat') m.heartbeat = cb; return () => undefined; },
}));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts,
    selectedFutures: m.accounts.find(a => a.account_type === 'F') ?? null, selectedStock: null }) }));
vi.mock('./trade', async original => ({ ...await original<typeof import('./trade')>(), notify: m.notify }));
vi.mock('./trading-mirror-lease', () => ({ getTradingMirrorFresh: () => true }));
vi.mock('./activity', () => ({ trackActivity: () => undefined }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: async () => true, accountConfirmLabel: () => '' }));
vi.mock('./risk', () => ({ dailyLossLimitReached: () => false, checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('./server-info-store', () => ({ captureServerMode: () => () => true, knownServerInfo: () => ({ simulation: true }), getServerModeVersion: () => 1, SERVER_MODE_CHANGED_MESSAGE: '' }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure, getCachedContract: () => ({ code: 'TXFR1', target_code: 'TXFJ6', security_type: 'FUT', exchange: 'TAIFEX', underlying_kind: 'I', root: 'TXF' }) }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ positions: [], trades: [],
    queries: { positions: { updatedAt: null, needsReconcile: false, error: null } } }) }));
vi.mock('./shioaji', () => ({ placeFuturesOrder: m.place, placeStockOrder: m.place, cancelOrders: vi.fn(), fetchTrades: async () => (m as unknown as { trades?: unknown[] }).trades ?? [] }));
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
    await import('./conditional/exit-intent'); // placeQuickOrder 送出時才載入
    engine.startTriggerEngine();
    await flush();
}
// 動態 import 要真的等
const realTick = globalThis.setImmediate;
async function flush() { for (let k = 0; k < 40; k++) { for (let i = 0; i < 6; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); await new Promise<void>(r => { realTick(() => r()); }); } }
/** 依序的回應；沒有列的都接受 */
let results: (() => unknown)[] = [];
const fail = (message: string, flag: string) => () => { throw Object.assign(new Error(message), { [flag]: true }); };
const accepted = (n: number) => ({ order: { id: `exit-${n}` }, status: { status: 'PendingSubmit' } });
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
    results = [];
    m.place.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, opts?: { beforeDispatch?: () => void }) => {
        opts?.beforeDispatch?.();
        const r = results.shift();
        return r ? r() : accepted(++n);
    });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });




const lots = () => m.place.mock.calls.map(c => (c[1] as { quantity: number }).quantity);
const said = () => m.notify.mock.calls.map(([n]) => `${(n as { title: string }).title} ${(n as { body: string }).body}`).join('\n').replace(/[\u2060-\u2064]/g, '');
const plain = (s: string | undefined) => s?.replace(/[\u2060-\u2064]/g, '');
const AUTO = 'sj-pro-order-auto-split';
async function fire(over: Record<string, unknown> = {}, auto = '1') {
    await boot();
    store.set(AUTO, auto);
    expect(await addStop({ quantity: 12, ...over })).toBeTruthy();
    m.notify.mockClear();
    await tick(48300);
    await tick(47990);
}

it('夜盤 12 口市價停損：依序送 5、5、2，價別不變，仍是一張出場單', async () => {
    await fire();
    expect(lots()).toEqual([5, 5, 2]);
    for (const [, order] of m.place.mock.calls) expect(order).toMatchObject({ price_type: 'MKT', order_type: 'IOC', action: 'Sell' });
    expect(engine.getExits()).toHaveLength(1);
    expect(engine.getExits()[0]).toMatchObject({ quantity: 12, status: 'working', parts: [{ quantity: 5, orderId: 'exit-1' }, { quantity: 5, orderId: 'exit-2' }, { quantity: 2, orderId: 'exit-3' }] });
    expect(said()).toContain('拆成 3 筆');
});

it('第二筆被退：停下，不補送，說出已送與沒有送出的口數', async () => {
    await boot();
    results = [() => accepted(1), fail('保證金不足', 'mutationNotStarted')];
    await addStop({ quantity: 12 });
    await tick(48300);
    await tick(47990);
    expect(m.place).toHaveBeenCalledTimes(2);
    expect(engine.getExits()[0]).toMatchObject({ quantity: 5, status: 'working' });
    expect(said()).toMatch(/已送出 5 口、7 口沒有送出.*保證金不足/);
});

it('第一筆送出後斷線：停下，寫出已送與沒有送出的口數', async () => {
    await boot();
    results = [() => { m.status = 'reconnecting'; return accepted(1); }];
    await addStop({ quantity: 12 });
    await tick(48300);
    await tick(47990);
    expect(engine.getExits()[0]).toMatchObject({ quantity: 5, status: 'working', parts: [{ quantity: 5, orderId: 'exit-1' }] });
    expect(said()).toMatch(/已送出 5 口、7 口沒有送出.*行情非 LIVE/);
});

it('已觸發的停損：送到一半有效期到了，其餘照樣送完', async () => {
    await boot();
    const until = Date.now() + 60_000;
    results = [() => { vi.setSystemTime(until + 1); return accepted(1); }, () => accepted(2), () => accepted(3)];
    expect(await addStop({ quantity: 12, validity: { type: 'today', until } })).toBeTruthy();
    await tick(48300);
    await tick(47990);
    expect(lots()).toEqual([5, 5, 2]);
    expect(engine.getExits()[0]).toMatchObject({ quantity: 12, status: 'working' });
});

it('時間出場：送到一半收盤，其餘不因出場時間停下', async () => {
    at('2026-12-23T04:59:00+08:00');
    await boot();
    results = [() => { at('2026-12-23T05:00:01+08:00'); return accepted(1); }, () => accepted(2), () => accepted(3)];
    expect(engine.armBracketGroup({ group: 'g', bracketId: 'b', env: SIM, account: { account_type: 'F', broker_id: F1.broker_id, account_id: F1.account_id }, code: 'TXFR1', orderCode: 'TXFJ6', entryAction: 'Buy',
        octype: 'Cover', stopPrice: 1, takePrice: null, quantity: 12, timeAt: Date.now() + 50_000 })).toBe(true);
    await vi.advanceTimersByTimeAsync(52_000);
    await flush();
    expect(lots()).toEqual([5, 5, 2]);
});

it('第二筆結果不明：停下，那一筆的口數仍保留，不會自動重送', async () => {
    await boot();
    results = [() => accepted(1), fail('逾時', 'mutationOutcomeUnknown')];
    await addStop({ quantity: 12 });
    await tick(48300);
    await tick(47990);
    await tick(47980);
    expect(m.place).toHaveBeenCalledTimes(2);
    expect(engine.getExits()[0]).toMatchObject({ quantity: 10, status: 'unknown' });
    expect(said()).toMatch(/5 口結果不明.*2 口沒有送出/);
});

it('自動拆單關閉：不送、部位保留、馬上通知；使用者按「拆單送出」才送，開關不變', async () => {
    await fire({}, '0');
    expect(m.place).not.toHaveBeenCalled();
    const t = engine.getTriggers()[0]!;
    expect(t.pending).toBeTruthy();
    expect(plain(t.history?.at(-1)?.text)).toContain('自動拆單已關閉（12 口要拆成 5＋5＋2）');
    expect(said()).toContain('待確認');
    // 畫面列出來的就是要送的；不一樣就不送
    const plan = engine.pendingSendPlan(t)!;
    expect(plan).toMatchObject({ steps: [{ parts: [5, 5, 2] }], type: '市價' });
    await engine.resolvePendingTrigger(t.id, 'send', { parts: [10, 2] });
    await flush();
    expect(m.place).not.toHaveBeenCalled();
    expect(said()).toContain('拆單的筆數和剛才顯示的不同');
    expect(engine.getTriggers()[0]!.pending).toBeTruthy();
    await engine.resolvePendingTrigger(t.id, 'send', { parts: plan.steps[0]!.parts });
    await flush();
    expect(lots()).toEqual([5, 5, 2]);
    expect(engine.getExits()[0]).toMatchObject({ quantity: 12, parts: [{ quantity: 5 }, { quantity: 5 }, { quantity: 2 }] });
    expect(store.get(AUTO)).toBe('0');
});

it('拆單期間 App 關閉：正在送的那一筆結果不明，其餘不再送', async () => {
    await boot();
    results = [() => accepted(1), () => new Promise(() => undefined)];
    await addStop({ quantity: 12 });
    await tick(48300);
    await tick(47990);
    expect(m.place).toHaveBeenCalledTimes(2);
    await boot({ keepStore: true });
    await tick(47980);
    expect(m.place).toHaveBeenCalledTimes(2);
    expect(engine.getExits()[0]).toMatchObject({ quantity: 10, status: 'unknown', parts: [{ status: 'working' }, { status: 'unknown' }] });
    expect(plain(engine.getExits()[0]!.detail)).toContain('2 口沒有送出');
});

it('進場單附停損停利：超過上限不拆也不送', async () => {
    await fire({ role: 'entry', quantity: 6, bracketPlan: { tiers: [{ quantity: 6, stopTicks: 10, takeTicks: null }] } });
    expect(m.place).not.toHaveBeenCalled();
    expect(said()).toContain('附停損停利的進場單還不能拆單');
});

describe('第二筆的伺服器回覆逾時（74010）', () => {
    const list = (...rows: object[]) => { (m as unknown as { trades?: unknown[] }).trades = rows; };
    const row = (id: string, quantity: number, status: string, filled = 0) => ({ contract: { code: 'TXFJ6' },
        order: { id, account: null, action: 'Sell', price: 0, quantity, price_type: 'MKT' },
        status: { status, order_ts: Date.now() / 1000, deal_quantity: filled, cancel_quantity: 0,
            deals: filled ? [{ seq: `${id}-s`, quantity: filled, price: 47990, ts: 1 }] : [] } });
    const lateAnswer = async (id: string) => {
        list();
        await boot();
        const refusal = await import('./order-refusal');
        const sent = { at: Date.now(), code: 'TXFJ6', action: 'Sell', price: 0, quantity: 5, price_type: 'MKT' };
        results = [() => accepted(1), () => refusal.rememberSent(sent, Promise.reject(refusal.resultUnknownError(
            { status: { status: 'Failed', status_code: '74010', msg: '處理中, 請再確認委託狀態' }, order: { id } })))];
        await addStop({ quantity: 12 });
        await tick(48300);
        await tick(47990);
        expect(lots()).toEqual([5, 5]); // 第三筆不送
        expect(said()).toMatch(/5 口結果不明.*2 口沒有送出/);
        expect(said()).not.toContain('退回');
    };
    const looked = async (n: number) => { await vi.advanceTimersByTimeAsync(engine.UNKNOWN_LOOKUP_MS[n]! + 10); await flush(); };
    afterEach(() => list());

    it('回覆帶委託編號：記在那一筆上，之後從委託查到就接回來', async () => {
        await lateAnswer('late');
        expect(engine.getExits()[0]).toMatchObject({ quantity: 10, status: 'unknown', parts: [{ orderId: 'exit-1', status: 'working' }, { orderId: 'late', status: 'unknown' }] });
        expect(JSON.parse(store.get('sj-pro-order-splits')!)[0]).toMatchObject({ sent: 5, unknown: 5, orderIds: ['exit-1', 'late'] });
        list(row('exit-1', 5, 'Filled', 5), row('late', 5, 'Submitted'));
        await looked(0);
        expect(engine.getExits()[0]).toMatchObject({ status: 'working', filled: 5 });
        list(row('exit-1', 5, 'Filled', 5), row('late', 5, 'Filled', 5));
        await looked(1);
        expect(engine.getExits()[0]).toMatchObject({ status: 'filled', filled: 10 });
        expect(m.place).toHaveBeenCalledTimes(2);
    });

    it('回覆沒有委託編號：內容相同的那一筆委託接到結果不明的那一筆，第一筆不變', async () => {
        await lateAnswer('');
        expect(engine.getExits()[0]!.parts![1]!.orderId).toBeUndefined();
        list(row('exit-1', 5, 'Filled', 5), row('new-id', 5, 'Filled', 5));
        await looked(0);
        expect(engine.getExits()[0]).toMatchObject({ status: 'filled', filled: 10, parts: [{ orderId: 'exit-1' }, { orderId: 'new-id' }] });
    });
});

describe('拆單的下一筆送出前看前一筆', () => {
    const order = { account: F1, orderCode: 'TXFJ6', action: 'Sell' as const, quantity: 5, closing: false };
    const state = (status: object) => ({ trades: [{ account: F1, order: { id: 'a' }, status }], positions: [], queries: {} }) as never;
    it.each([
        ['回報 74010（列為未確認）', { status: 'Inactive', status_code: '74010', msg: '處理中, 請再確認委託狀態' }, /結果不明/],
        ['清單是 Failed 74010', { status: 'Failed', status_code: '74010', msg: '處理中, 請再確認委託狀態' }, /結果不明/],
        ['券商退回', { status: 'Failed', status_code: '88', msg: '保證金不足' }, /退回/],
    ])('%s：停下', async (_name, status, text) => {
        const { splitPartProblem } = await import('./conditional/exit-intent');
        expect(splitPartProblem(order as never, ['a'], state(status))).toMatch(text);
    });
    it.each([['已送出', { status: 'Submitted' }], ['空白的佔位列', { status: 'Inactive', status_code: '', msg: '' }]])('%s：接著送', async (_name, status) => {
        const { splitPartProblem } = await import('./conditional/exit-intent');
        expect(splitPartProblem(order as never, ['a'], state(status))).toBeNull();
    });
});

it('其他視窗不自己算會拆成幾筆：用主視窗送來的內容；還沒收到就說不知道', async () => {
    const sent: { kind: string; state?: Record<string, unknown> }[] = [];
    let deliver: ((e: { data: unknown }) => void) | undefined;
    vi.stubGlobal('BroadcastChannel', class {
        constructor(readonly name: string) {}
        postMessage(d: never) { if (this.name.startsWith('sj-triggers')) sent.push(structuredClone(d)); }
        addEventListener(_t: string, l: typeof deliver) { if (this.name.startsWith('sj-triggers')) deliver = l; }
        removeEventListener() {}
        close() {}
    });
    await fire({}, '0'); // 主視窗：待確認，內容跟著狀態送出去
    const state = sent.filter(d => d.kind === 'state').at(-1)!.state!;
    const id = engine.getTriggers()[0]!.id;
    expect(state.plans).toMatchObject({ [id]: { steps: [{ parts: [5, 5, 2] }] } });

    m.lockGranted = false;
    await boot({ keepStore: true });
    const { plans: _none, ...old } = state;
    deliver!({ data: { kind: 'state', state: old } });
    expect(engine.pendingSendPlan(engine.getTriggers()[0]!)).toBeUndefined();
    // 主視窗知道只剩 6 口可平：照它的，不照這裡自己算的 5、5、2
    deliver!({ data: { kind: 'state', state: { ...state, plans: { [id]: { steps: [{ label: '賣出', parts: [5, 1] }], type: '市價' } } } } });
    expect(engine.pendingSendPlan(engine.getTriggers()[0]!)?.steps[0]!.parts).toEqual([5, 1]);
    deliver!({ data: { kind: 'state', state: { ...state, plans: {} } } });
    expect(engine.pendingSendPlan(engine.getTriggers()[0]!)).toBeNull();
});

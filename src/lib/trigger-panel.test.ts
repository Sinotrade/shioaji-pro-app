// #226 management panel commands on the window trigger engine: pause /
// resume, modify, history and today's finished list. All broker I/O is
// mocked: no order is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';

const F1: Account = { account_type: 'F', broker_id: 'fixture-broker-F', account_id: 'fixture-account-F',
    person_id: '', signed: true, username: '' };
const TXF = { code: 'TXFR1', target_code: 'TXFJ6', security_type: 'FUT', exchange: 'TAIFEX' };
const SIM = 'http://sim.invalid|simulation';
const TEN = Date.UTC(2026, 11, 22, 2, 0); // 12/22（二）10:00 台北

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
    unselected: false,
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
    selectedFutures: m.unselected ? null : m.accounts.find(a => a.account_type === 'F') ?? null, selectedStock: null }) }));
vi.mock('./trade', () => ({ notify: m.notify, placeQuickOrder: m.place }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure, getCachedContract: () => undefined }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ positions: [],
    queries: { positions: { updatedAt: null, needsReconcile: false, error: null } } }) }));
vi.mock('./shioaji', () => ({ fetchTrades: vi.fn(async () => (m as unknown as { trades?: unknown[] }).trades ?? []) }));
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
    m.unselected = false;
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


const entry = (over: Record<string, unknown> = {}) =>
    engine.addTrigger({ code: 'TXFR1', condition: 'below', price: 48000, action: 'Sell', quantity: 1, kind: 'stop', role: 'entry', ...over },
        TXF as never);

describe('pause / resume (#226)', () => {
    it('a paused trigger never fires; resuming while past holds it as 待確認, nothing sent', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await engine.setTriggerPaused(only().id, true);
        expect(only().paused).toBe(true);
        await tick(47900);
        await tick(47800);
        expect(m.place).not.toHaveBeenCalled();
        await engine.setTriggerPaused(only().id, false);
        expect(only().paused).toBeUndefined();
        await tick(47700);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending?.reason).toBe('resume');
        expect(only().history?.map(h => h.text)).toEqual(expect.arrayContaining(['已暫停，不再盯價', '恢復盯價']));
    });

    it('resumed with the first tick not past: fires normally on the next cross', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await engine.setTriggerPaused(only().id, true);
        await engine.setTriggerPaused(only().id, false);
        await tick(48100);
        expect(only().pending).toBeUndefined();
        await tick(47950);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('a paused trigger is not restore-checked after a reload and stays paused', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await engine.setTriggerPaused(only().id, true);
        await boot({ keepStore: true });
        await tick(47900);
        expect(only().paused).toBe(true);
        expect(only().pending).toBeUndefined();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('a 待確認 trigger cannot be paused (decide it first)', async () => {
        await restoredStopPast();
        await expect(engine.setTriggerPaused(only().id, true)).rejects.toThrow('待確認');
    });
});

async function restoredStopPast() {
    await boot();
    await addStop();
    await tick(48300);
    await boot({ keepStore: true });
    await tick(47900);
    expect(only().pending).toBeTruthy();
}

describe('modify (#226)', () => {
    it('changes price and quantity and records the change; never sends by itself', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await engine.modifyTrigger(only().id, { price: 47900, quantity: 2 });
        expect(only().price).toBe(47900);
        expect(only().quantity).toBe(2);
        expect(only().history?.at(-1)?.text).toBe('修改觸發價 48,000 → 47,900、數量 1 → 2');
        expect(m.place).not.toHaveBeenCalled();
        await tick(47950);
        expect(m.place).not.toHaveBeenCalled();
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(m.place.mock.calls[0]![3]).toBe(2);
    });

    it('a new price already crossed waits for the user (待確認) instead of firing', async () => {
        await boot();
        await addStop();
        await tick(48300);
        await engine.modifyTrigger(only().id, { price: 48400 });
        await tick(48300);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending?.reason).toBe('resume');
    });

    it('refuses invalid values and bracket legs', async () => {
        await boot();
        await addStop();
        await expect(engine.modifyTrigger(only().id, { price: -1 })).rejects.toThrow('觸發價');
        await expect(engine.modifyTrigger(only().id, { quantity: 1.5 })).rejects.toThrow('數量');
        expect(only().price).toBe(48000);
    });
    it('a protected entry whose stop / take came from a percentage keeps its trigger price (the conversion used it)', async () => {
        await boot();
        await addStop({ role: 'entry', bracketPlan: { tiers: [{ quantity: 1, takeTicks: 10 }], stopTicks: 5, trail: null, breakeven: null, fromPct: true } });
        await expect(engine.modifyTrigger(only().id, { price: 47900 })).rejects.toThrow('不能改觸發價');
        expect(only().price).toBe(48000);
        // 數量照樣可以改；觸發價不變也可以
        await engine.modifyTrigger(only().id, { price: 48000, quantity: 2 });
        expect(only().quantity).toBe(2);
    });
});

describe('二擇一 group commands (#226)', () => {
    it('pause / remove both legs in one step; a refusal on one leg leaves both untouched', async () => {
        await boot();
        await addStop({ group: 'g1' });
        await engine.addTrigger({ code: 'TXFR1', condition: 'above', price: 48600, action: 'Sell', quantity: 1, kind: 'take', group: 'g1' },
            TXF as never);
        const ids = engine.getTriggers().map(t => t.id);
        await engine.setTriggerGroup(ids, 'pause');
        expect(engine.getTriggers().every(t => t.paused)).toBe(true);
        await engine.setTriggerGroup(ids, 'resume');
        await expect(engine.modifyTriggerGroup([{ id: ids[0]!, patch: { price: 47950 } }, { id: ids[1]!, patch: { price: -1 } }])).rejects.toThrow();
        expect(engine.getTriggers().map(t => t.price)).toEqual([48000, 48600]);
        await engine.setTriggerGroup(ids, 'remove');
        expect(engine.getTriggers()).toHaveLength(0);
    });
});

it.each([true, false])('uses only the bound trigger account with no global selection (available=%s, #762)', async available => {
    await boot();
    await entry();
    await tick(48300);
    m.unselected = true;
    const other = { ...F1, account_id: 'other' };
    m.accounts = available ? [other, F1] : [other];
    await tick(47900);
    if (available) {
        expect(m.place).toHaveBeenCalledOnce();
        expect(placeOpts().account).toBe(F1);
    } else {
        expect(m.place).not.toHaveBeenCalled();
        expect(engine.getExits()[0]?.detail).toContain('建立時的帳戶已不可用');
    }
});

describe('entries and the finished list (#226)', () => {
    it('an entry trigger fires through the risk checks (not bypassed); a protective stop bypasses them', async () => {
        await boot();
        await entry();
        await addStop({ price: 47000 });
        await tick(48300);
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect((m.place.mock.calls[0]![4] as { bypassRisk: boolean }).bypassRisk).toBe(false);
        await tick(46900);
        expect((m.place.mock.calls[1]![4] as { bypassRisk: boolean }).bypassRisk).toBe(true);
        expect(titles()).toContain('觸價單觸發');
    });

    it('fired, cancelled and OCO-removed triggers are listed as ended today', async () => {
        await boot();
        await addStop({ group: 'g1' });
        await engine.addTrigger({ code: 'TXFR1', condition: 'above', price: 48600, action: 'Sell', quantity: 1, kind: 'take', group: 'g1' },
            TXF as never);
        await addStop({ price: 47000 });
        await tick(48300);
        const lone = engine.getTriggers().find(t => t.price === 47000)!;
        await engine.removeTrigger(lone.id);
        await tick(47900);
        await flush();
        const ended = (await import('./trigger-engine')).getTriggers().length;
        expect(ended).toBe(0);
        const snapshot = store.get('sj-pro-trigger-ended');
        const list = JSON.parse(snapshot!) as { reason: string; trigger: { price: number } }[];
        expect(list.map(e => [e.reason, e.trigger.price])).toEqual([['cancelled', 47000], ['fired', 48000], ['oco', 48600]]);
    });

    it('the history notes a disconnect and the reconnect', async () => {
        await boot();
        await addStop();
        await setStatus('down');
        await setStatus('live');
        const texts = only().history?.map(h => h.text) ?? [];
        expect(texts).toEqual(expect.arrayContaining(['連線中斷，暫停盯價', '重新連線，恢復盯價']));
    });
});

const bidask = async (bid: number, ask: number) => {
    (m as unknown as { bidask: (b: unknown) => void }).bidask({ code: 'TXFR1', bid_price: [String(bid)], ask_price: [String(ask)] });
    await flush();
};
const placeOpts = (i = 0) => m.place.mock.calls[i]![4] as Record<string, unknown>;

describe('condition kinds (#226)', () => {
    it('an order that fires after its validity ended is not sent', async () => {
        await boot();
        let release!: () => void;
        m.ensure.mockImplementationOnce(() => new Promise(r => { release = () => r(TXF); }));
        await entry({ validity: { type: 'session', until: Date.now() + 1_000 } });
        m.ensure.mockImplementationOnce(() => new Promise(r => { release = () => r(TXF); }));
        await tick(48300);
        await tick(47900); // fires; the contract check is still on its way
        vi.setSystemTime(Date.now() + 2_000);
        release();
        await flush();
        expect(m.place).not.toHaveBeenCalled();
        expect(engine.getExits()[0]!.status).toBe('not-sent');
    });

    it('下穿 fires only on a crossing: a first tick already below does not fire', async () => {
        await boot();
        await entry({ cross: true });
        await tick(47900); // already below: no baseline yet
        expect(m.place).not.toHaveBeenCalled();
        await tick(48100); // seen above
        await tick(48000); // crosses down (≤)
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('a crossing trigger after a reload needs a fresh crossing (never held as 待確認)', async () => {
        await boot();
        await entry({ cross: true });
        await tick(48100);
        await boot({ keepStore: true });
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        expect(only().pending).toBeUndefined();
        await tick(48050);
        await tick(47990);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('對手價: a sell watches the best bid, not the last trade', async () => {
        await boot();
        await entry({ source: 'opposite' });
        await tick(48300);
        await tick(47900); // a trade below does not matter
        expect(m.place).not.toHaveBeenCalled();
        await bidask(48100, 48105);
        expect(m.place).not.toHaveBeenCalled();
        await bidask(47999, 48002);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('觸價後限價: trigger price moved N ticks, ROD, no IOC settle; 範圍市價 goes as MKP', async () => {
        await boot();
        await entry({ send: { type: 'LMT', ticks: -2 } });
        await entry({ price: 47000, send: { type: 'MKP' } });
        await tick(48300);
        await tick(47950);
        expect(m.place.mock.calls[0]![2]).toBe(47998);
        expect(placeOpts().orderType).toBe('ROD');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(engine.getExits()[0]!.status).toBe('working'); // resting: waits for its reports
        await tick(46990);
        expect(m.place.mock.calls[1]![2]).toBeNull();
        expect(placeOpts(1).futuresPriceType).toBe('MKP');
    });

    // 國外指數等期貨盤中會放寬漲跌停，商品資訊只有第一階段
    it('a futures stop below the first-stage limit still goes out (limits widen intraday)', async () => {
        vi.setSystemTime(TEN);
        m.ensure.mockResolvedValue({ ...TXF, reference: 48500, limit_up: 49000, limit_down: 48000, tick: 1, update_date: '2026-12-22' });
        await boot();
        await entry({ send: { type: 'LMT', ticks: -5 } });
        await tick(48300);
        await tick(47990);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(m.place.mock.calls[0]![2]).toBe(47995);
        expect(engine.getExits()[0]!.status).toBe('working');
    });

    it('a futures limit far beyond any widened limit is refused, nothing sent', async () => {
        vi.setSystemTime(TEN);
        m.ensure.mockResolvedValue({ ...TXF, reference: 51000, limit_up: 51500, limit_down: 50500, tick: 1, update_date: '2026-12-22' });
        await boot();
        await entry({ send: { type: 'LMT', ticks: -5 } });
        await tick(48300);
        await tick(47990);
        expect(m.place).not.toHaveBeenCalled();
        expect(engine.getExits()[0]!.status).toBe('not-sent');
    });

    it('有效期: lapses at its time without sending; a past validity is refused', async () => {
        await boot();
        await entry({ validity: { type: 'session', until: Date.now() + 60_000 } });
        await tick(48300);
        await vi.advanceTimersByTimeAsync(65_000);
        expect(engine.getTriggers()).toHaveLength(0);
        expect(titles()).toContain('條件單已到期');
        await tick(47900);
        expect(m.place).not.toHaveBeenCalled();
        const made = await entry({ validity: { type: 'date', until: Date.now() - 1 } });
        expect(made).toBeNull();
    });
});

describe('二擇一 (#226)', () => {
    const pair = (mode: 'trigger' | 'fill', qty = 3) => engine.addTriggerGroup([
        { code: 'TXFR1', condition: 'above', price: 48400, action: 'Buy', quantity: qty, kind: 'stop', role: 'entry', group: 'g', ocoMode: mode },
        { code: 'TXFR1', condition: 'below', price: 47900, action: 'Sell', quantity: qty, kind: 'stop', role: 'entry', group: 'g', ocoMode: mode },
    ], TXF as never);

    it('both legs are created together; 觸發就刪 removes the other side at once', async () => {
        await boot();
        await pair('trigger');
        expect(engine.getTriggers()).toHaveLength(2);
        await tick(48200);
        await tick(48400);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('成交後刪對應口數: the other side waits, then loses exactly what filled (2 of 3)', async () => {
        await boot();
        await pair('fill');
        await tick(48200);
        await tick(48400); // buy side fires for 3
        expect(m.place).toHaveBeenCalledTimes(1);
        const other = only();
        expect(other.ocoLock).toBeTruthy();
        await tick(47800); // locked: never fires meanwhile
        expect(m.place).toHaveBeenCalledTimes(1);
        // the IOC check finds the exit cancelled after 2 filled
        const rec = engine.getExits()[0]!;
        const row = { order: { id: rec.orderId, account: null }, status: { status: 'Cancelled', deal_quantity: 2, cancel_quantity: 1,
            deals: [{ seq: 's1', quantity: 2, price: 48400, ts: 1 }] } };
        (m as unknown as { trades: unknown[] }).trades = [row];
        engine.applyExitTrade(row as never);
        await flush();
        expect(only().ocoLock).toBeTruthy(); // unlocked only after an authoritative read
        await vi.advanceTimersByTimeAsync(engine.OCO_SETTLE_MS + 10);
        expect(only().quantity).toBe(1);
        expect(only().ocoLock).toBeUndefined();
        await tick(48000); // first tick after unlocking decides (not past)
        await tick(47900);
        expect(m.place).toHaveBeenCalledTimes(2);
        expect(m.place.mock.calls[1]![3]).toBe(1);
    });

    it('成交後刪對應口數: a fill the reports had not shown when the Cancel came is counted (authoritative read)', async () => {
        await boot();
        await pair('fill');
        await tick(48200);
        await tick(48400);
        const rec = engine.getExits()[0]!;
        engine.applyExitTrade({ order: { id: rec.orderId, account: null }, status: { status: 'Cancelled', deal_quantity: 0, cancel_quantity: 3,
            deals: [] } } as never);
        await flush();
        // the authoritative read finds a fill no report had shown yet
        (m as unknown as { trades: unknown[] }).trades = [{ order: { id: rec.orderId, account: null }, status: { status: 'Cancelled',
            deal_quantity: 1, cancel_quantity: 2, deals: [{ seq: 's1', quantity: 1, price: 48400, ts: 1 }] } }];
        await vi.advanceTimersByTimeAsync(engine.OCO_SETTLE_MS + 10);
        expect(only().quantity).toBe(2);
        expect(only().ocoLock).toBeUndefined();
    });

    it('an exit filled in part and then ended does not read 全部成交, though it is listed as Filled', async () => {
        await boot();
        await pair('fill', 2);
        await tick(48200);
        await tick(48400);
        const rec = engine.getExits()[0]!;
        engine.applyExitTrade({ order: { id: rec.orderId, account: null, quantity: 2 }, status: { status: 'Filled', deal_quantity: 1, cancel_quantity: 1,
            deals: [{ seq: 's1', quantity: 1, price: 48400, ts: 1 }] } } as never);
        expect(engine.getExits()[0]).toMatchObject({ status: 'incomplete', filled: 1 });
        expect(engine.getExits()[0]!.detail).toContain('出場委託成交 1／2，其餘已取消，剩餘 1 待確認');
    });

    it('成交後刪對應口數: fully filled removes the other side', async () => {
        await boot();
        await pair('fill', 2);
        await tick(48200);
        await tick(48400);
        const rec = engine.getExits()[0]!;
        engine.applyExitTrade({ order: { id: rec.orderId, account: null }, status: { status: 'Filled', deal_quantity: 2, cancel_quantity: 0,
            deals: [{ seq: 's1', quantity: 2, price: 48400, ts: 1 }] } } as never);
        await flush();
        expect(engine.getTriggers()).toHaveLength(0);
    });
});

describe('the server gave no answer in time: the order may stand', () => {
    const unknown = (orderId?: string) => m.place.mockRejectedValueOnce(Object.assign(new Error('處理中, 請再確認委託狀態'), { mutationOutcomeUnknown: true, orderId }));
    const list = (...rows: unknown[]) => { (m as unknown as { trades: unknown[] }).trades = rows; };
    const row = (status: string, dealt = 0, cancelled = 0) => ({ order: { id: 'late', account: null }, status: { status, deal_quantity: dealt, cancel_quantity: cancelled,
        ...(status === 'Failed' ? { status_code: '88', msg: '額度不足' } : {}), deals: dealt ? [{ seq: 's1', quantity: dealt, price: 48400, ts: 1 }] : [] } });
    const pair = async (orderId?: string) => {
        list();
        await boot();
        await engine.addTriggerGroup([
            { code: 'TXFR1', condition: 'above', price: 48400, action: 'Buy', quantity: 2, kind: 'stop', role: 'entry', group: 'g', ocoMode: 'fill' },
            { code: 'TXFR1', condition: 'below', price: 47900, action: 'Sell', quantity: 2, kind: 'stop', role: 'entry', group: 'g', ocoMode: 'fill' },
        ], TXF as never);
        await tick(48200);
        unknown(orderId);
        await tick(48400);
    };
    const sent = { at: 0, code: 'TXFJ6', action: 'Buy', price: 0, quantity: 2, price_type: 'MKP' };
    const late = (id: string, over: Record<string, unknown> = {}, ts = Date.now() / 1000) => ({ contract: { code: 'TXFJ6' },
        order: { id, account: null, action: 'Buy', price: 0, quantity: 2, price_type: 'MKP', ...over },
        status: { status: 'Filled', order_ts: ts, deal_quantity: 2, cancel_quantity: 0, deals: [{ seq: 's1', quantity: 2, price: 48400, ts: 1 }] } });
    /** As placeQuickOrder fails when the answer has no order id. */
    const pairWithoutId = async () => {
        list();
        await boot();
        const refusal = await import('./order-refusal');
        m.place.mockImplementationOnce(() => refusal.rememberSent({ ...sent, at: Date.now() }, Promise.reject(
            refusal.resultUnknownError({ status: { status: 'Failed', status_code: '74010', msg: '處理中, 請再確認委託狀態' }, order: { id: '' } }))));
        await engine.addTriggerGroup([
            { code: 'TXFR1', condition: 'above', price: 48400, action: 'Buy', quantity: 2, kind: 'stop', role: 'entry', group: 'g', ocoMode: 'fill' },
            { code: 'TXFR1', condition: 'below', price: 47900, action: 'Sell', quantity: 2, kind: 'stop', role: 'entry', group: 'g', ocoMode: 'fill' },
        ], TXF as never);
        await tick(48200);
        await tick(48400);
        return refusal;
    };
    const looked = () => vi.advanceTimersByTimeAsync(engine.UNKNOWN_LOOKUP_MS.reduce((a, b) => a + b, 0) + 100);
    afterEach(() => list());

    it('the other side stays paused, nothing is sent again', async () => {
        await pair();
        await looked();
        await tick(47800);
        await tick(48500);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(only().ocoLock).toBeTruthy();
        expect(engine.getExits()[0]!.status).toBe('unknown');
        await engine.acknowledgeExit(engine.getExits()[0]!.id); // 我已核對
        await flush();
        expect(engine.getExits()[0]!.acknowledged).toBe(true);
    });

    it('settled by its id from the order list: filled, the other side ends', async () => {
        await pair('late');
        list(row('Inactive'));
        await vi.advanceTimersByTimeAsync(engine.UNKNOWN_LOOKUP_MS[0]! + 10);
        expect(engine.getExits()[0]!.status).toBe('unknown');
        list(row('Submitted'));
        await vi.advanceTimersByTimeAsync(engine.UNKNOWN_LOOKUP_MS[1]! + 10);
        expect(engine.getExits()[0]!.status).toBe('working');
        list(row('Filled', 2));
        await vi.advanceTimersByTimeAsync(engine.UNKNOWN_LOOKUP_MS[2]! + 10);
        expect(engine.getExits()[0]!.status).toBe('filled');
        expect(engine.getTriggers()).toHaveLength(0);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('the list is read once at each look, never right after the send', async () => {
        const reads = vi.mocked((await import('./shioaji')).fetchTrades);
        await pairWithoutId();
        const before = reads.mock.calls.length;
        await vi.advanceTimersByTimeAsync(engine.UNKNOWN_LOOKUP_MS[0]! - 10);
        expect(reads.mock.calls.length).toBe(before);
        list(late('new-id'));
        await vi.advanceTimersByTimeAsync(20);
        expect(reads.mock.calls.length).toBe(before + 1);
        expect(engine.getExits()[0]).toMatchObject({ orderId: 'new-id', status: 'filled' });
    });

    it('no id in the answer: the one listed order with the same content settles it', async () => {
        await pairWithoutId();
        const before = Date.now() / 1000 - 60;
        list(late('earlier', {}, before), late('other-size', { quantity: 1 }), late('tagged', { custom_field: 'grid' }), late('new-id'));
        await looked();
        expect(engine.getExits()[0]).toMatchObject({ orderId: 'new-id', status: 'filled' });
        expect(engine.getTriggers()).toHaveLength(0);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it.each(['two listed orders', 'two unknown sends', 'the same order placed by hand, its answer on the way', 'an order this app got an answer for'])('no id and %s: nothing is guessed', async why => {
        const refusal = await pairWithoutId();
        list(late('new-id'), ...(why === 'two listed orders' ? [late('new-id-2')] : []));
        if (why === 'two unknown sends') await refusal.rememberSent({ ...sent, at: Date.now() }, Promise.reject(new Error('timeout'))).catch(() => undefined);
        if (why.startsWith('the same')) void refusal.rememberSent({ ...sent, at: Date.now() }, new Promise(() => undefined));
        if (why.startsWith('an order')) (await import('./trade-observations')).observeTradeResponse(late('new-id') as never);
        await looked();
        expect(engine.getExits()[0]).toMatchObject({ status: 'unknown' });
        expect(engine.getExits()[0]!.orderId).toBeUndefined();
        expect(only().ocoLock).toBeTruthy();
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    const ENDED = {
        cancelled: { status: 'Cancelled', deal_quantity: 0, cancel_quantity: 2, deals: [] },
        'refused with a reason': { status: 'Failed', status_code: '88', msg: '額度不足', deal_quantity: 0, deals: [] },
        'cancelled after a part was filled': { status: 'Cancelled', deal_quantity: 1, cancel_quantity: 1, deals: [{ seq: 's1', quantity: 1, price: 48400, ts: 1 }] },
    };
    const ended = (id: string, how: keyof typeof ENDED, ts?: number) => { const o = late(id, {}, ts); return { ...o, status: { ...o.status, ...ENDED[how] } }; };
    const beforeLast = () => vi.advanceTimersByTimeAsync(engine.UNKNOWN_LOOKUP_MS.slice(0, -1).reduce((a, b) => a + b, 0) + 100);
    const toLast = () => vi.advanceTimersByTimeAsync(engine.UNKNOWN_LOOKUP_MS.at(-1)! + 5_000);
    const stillUnknown = async () => {
        await tick(47800);
        await tick(48500);
        expect(engine.getExits()[0]).toMatchObject({ status: 'unknown' });
        expect(engine.getExits()[0]!.orderId).toBeUndefined();
        expect(only().ocoLock).toBeTruthy();
        expect(m.place).toHaveBeenCalledTimes(1);
    };
    const reportNew = async () => {
        (await import('./bracket-reports')).ingestReport({ kind: 'order', market: 'F', id: 'by-hand', opType: 'New', failed: false, action: 'Buy', quantity: 2, eventId: '' } as never);
        await vi.advanceTimersByTimeAsync(engine.LATE_ORDER_MS + 10);
    };

    it.each(Object.keys(ENDED) as (keyof typeof ENDED)[])('no id and the only order like it was %s: taken only at the last lookup', async how => {
        await pairWithoutId();
        list(ended('new-id', how));
        await beforeLast();
        await stillUnknown();
        await reportNew(); // a report is no last lookup
        await stillUnknown();
        await toLast();
        expect(engine.getExits()[0]!.orderId).toBe('new-id');
        expect(only().ocoLock).toBeUndefined();
        expect(only().quantity).toBe(how.includes('part') ? 1 : 2);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it.each(Object.keys(ENDED) as (keyof typeof ENDED)[])('no id, one order like it %s and this one standing: two matches, never guessed', async how => {
        await pairWithoutId();
        list(ended('by-hand', how));
        await beforeLast();
        list(ended('by-hand', how), late('new-id'));
        await toLast();
        await stillUnknown();
    });

    it.each([['filled', 'long after the answer', 40], ['filled', 'without a time', null], ['cancelled', 'long after the answer', 40], ['cancelled', 'without a time', null]] as const)(
        'no id and the only order like it was %s, placed %s: not taken, by a look or by its report', async (how, _when, after) => {
            await pairWithoutId();
            const o = how === 'filled' ? late('by-hand') : ended('by-hand', how);
            list({ ...o, status: { ...o.status, order_ts: after === null ? undefined : Date.now() / 1000 + after } });
            await looked();
            await stillUnknown();
            await reportNew();
            await stillUnknown();
        });

    it('no id: a report after the last lookup of an order in time is taken', async () => {
        await pairWithoutId();
        const o = late('by-hand', {}, Date.now() / 1000 + 5);
        await looked();
        list(o);
        await reportNew();
        expect(engine.getExits()[0]).toMatchObject({ orderId: 'by-hand', status: 'filled' });
    });

    it('listed as Failed without a reason: a refusal only at the last lookup', async () => {
        await pair('late');
        const bare = row('Failed');
        list({ ...bare, status: { ...bare.status, status_code: '99', msg: '' } });
        const waits = engine.UNKNOWN_LOOKUP_MS;
        await vi.advanceTimersByTimeAsync(waits.slice(0, -1).reduce((a, b) => a + b, 0) + 100);
        expect(engine.getExits()[0]!.status).toBe('unknown');
        expect(only().ocoLock).toBeTruthy();
        await vi.advanceTimersByTimeAsync(waits.at(-1)! + 5_000);
        expect(only().ocoLock).toBeUndefined();
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('settled as refused by the list: the other side watches again', async () => {
        await pair('late');
        list(row('Failed'));
        await looked();
        expect(only().ocoLock).toBeUndefined();
        expect(only().quantity).toBe(2);
        expect(m.place).toHaveBeenCalledTimes(1);
    });
});

describe('時間條件 (#226)', () => {
    it('指定時間送單: nothing before the time, one send at the time, never again', async () => {
        await boot();
        await engine.addTrigger({ code: 'TXFR1', condition: 'above', price: 0, action: 'Buy', quantity: 2, kind: 'stop', role: 'entry',
            time: { kind: 'send', at: Date.now() + 5_000 } }, TXF as never);
        await tick(48000); // prices never fire a time order
        expect(m.place).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(6_000);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(m.place.mock.calls[0]![3]).toBe(2);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('a time missed while the App was not running lapses instead of sending late', async () => {
        await boot();
        await engine.addTrigger({ code: 'TXFR1', condition: 'above', price: 0, action: 'Buy', quantity: 1, kind: 'stop', role: 'entry',
            time: { kind: 'send', at: Date.now() + 1_000 } }, TXF as never);
        m.status = 'down'; // cannot send at the time
        await vi.advanceTimersByTimeAsync(70_000);
        expect(m.place).not.toHaveBeenCalled();
        expect(engine.getTriggers()).toHaveLength(0);
        expect(titles()).toContain('時間條件單沒有執行');
    });

    it('收盤前平倉 hands over to 全平並取消 at the time (no order from the engine itself)', async () => {
        await boot();
        const seen: string[] = [];
        engine.onTimedFlatten(async (t, begin) => { if (begin()) seen.push(t.code); });
        await engine.addTrigger({ code: 'TXFR1', condition: 'above', price: 0, action: 'Sell', quantity: 0, kind: 'stop',
            time: { kind: 'flatten', at: Date.now() + 2_000, scope: 'code' } }, TXF as never);
        // the notice says what it is and when, not 停損單
        const made = m.notify.mock.calls.at(-1)![0] as { title: string; body: string };
        expect(made.title).toBe('收盤前平倉已設');
        expect(made.body).toMatch(/^TXFR1 \d\d:\d\d 全平並取消（此商品）$/);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(seen).toEqual(['TXFR1']);
        expect(m.place).not.toHaveBeenCalled();
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('a time order due while the App was closed lapses on start, even within a minute', async () => {
        await boot();
        await engine.addTrigger({ code: 'TXFR1', condition: 'above', price: 0, action: 'Buy', quantity: 1, kind: 'stop', role: 'entry',
            time: { kind: 'send', at: Date.now() + 1_000 } }, TXF as never);
        vi.clearAllTimers(); // the App is closed (its timers are gone)
        vi.setSystemTime(Date.now() + 20_000); // closed through the time, reopened 19 s later
        await boot({ keepStore: true });
        await vi.advanceTimersByTimeAsync(2_000);
        expect(m.place).not.toHaveBeenCalled();
        expect(engine.getTriggers()).toHaveLength(0);
    });

    it('a time already past is refused', async () => {
        await boot();
        const made = await engine.addTrigger({ code: 'TXFR1', condition: 'above', price: 0, action: 'Buy', quantity: 1, kind: 'stop',
            time: { kind: 'send', at: Date.now() - 1 } }, TXF as never);
        expect(made).toBeNull();
    });
});

describe('#571 收盤前平倉 at the same time', () => {
    // 2026-10-07 (Wed) Taipei
    const tpe = (h: number, mi: number, s = 0) => Date.UTC(2026, 9, 7, h - 8, mi, s);
    const add = (code: string, at: number) => engine.addTrigger({ code, condition: 'above', price: 0, action: 'Sell', quantity: 0, kind: 'stop',
        time: { kind: 'flatten', at, scope: 'code' } }, { ...TXF, code, target_code: code } as never);
    /** One 全平並取消 at a time, as the runtime does: another one is refused
     * (never begins). `finish` ends the running one. */
    function runner() {
        const r = { ran: [] as string[], busy: false, finish: () => { r.busy = false; r.end?.(); }, end: undefined as (() => void) | undefined };
        engine.onTimedFlatten(async (t, begin) => {
            if (r.busy) return;
            r.busy = true;
            if (begin() === null) { r.busy = false; return; }
            r.ran.push(t.code);
            await new Promise<void>(res => { r.end = res; });
            if (t.code === 'FAIL') throw new Error('failed');
        });
        return r;
    }
    const warned = (title: string) => m.notify.mock.calls.map(([n]) => n as { kind: string; title: string; body: string }).filter(n => n.title === title);
    async function setUp(codes: string[]) {
        vi.setSystemTime(tpe(13, 39));
        await boot();
        const r = runner();
        for (const c of codes) await add(c, tpe(13, 40));
        await vi.advanceTimersByTimeAsync(61_000);
        return r;
    }

    it('the later one stays on the list, then runs as soon as the first is over — also past its minute', async () => {
        const r = await setUp(['TXFJ6', 'MXFJ6']);
        expect(r.ran).toEqual(['TXFJ6']);
        expect(engine.getTriggers().map(t => t.code)).toEqual(['MXFJ6']);
        await vi.advanceTimersByTimeAsync(90_000);
        expect(r.ran).toEqual(['TXFJ6']);
        expect(warned('收盤前平倉還沒開始')).toHaveLength(1); // told once that it still waits
        r.finish();
        await flush();
        expect(r.ran).toEqual(['TXFJ6', 'MXFJ6']);
        expect(engine.getTriggers()).toHaveLength(0);
        r.finish();
        await vi.advanceTimersByTimeAsync(400_000);
        expect(r.ran).toHaveLength(2); // each once
        expect(warned('收盤前平倉沒有執行')).toEqual([]);
    });

    it('the first one failing does not stop the second', async () => {
        const r = await setUp(['FAIL', 'MXFJ6']);
        r.finish();
        await flush();
        expect(r.ran).toEqual(['FAIL', 'MXFJ6']);
    });

    it('cancelled (or paused) while it waits: never runs', async () => {
        const r = await setUp(['TXFJ6', 'MXFJ6', 'TMFJ6']);
        const id = (code: string) => engine.getTriggers().find(t => t.code === code)!.id;
        await engine.removeTriggerStrict(id('MXFJ6'));
        await engine.setTriggerPaused(id('TMFJ6'), true);
        r.finish();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(r.ran).toEqual(['TXFJ6']);
    });

    it('still waiting at the close: nothing runs, a warning', async () => {
        const r = await setUp(['TXFJ6', 'MXFJ6']);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(warned('收盤前平倉沒有執行').map(n => [n.kind, n.body.includes('已過收盤')])).toEqual([['warn', true]]);
        expect(engine.getTriggers()).toHaveLength(0);
        r.finish();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(r.ran).toEqual(['TXFJ6']);
    });

    it('a product on its last trading day: its close is 13:30', async () => {
        m.ensure.mockResolvedValue({ ...TXF, last_trading_date: '2026-10-07' });
        vi.setSystemTime(tpe(13, 24));
        await boot();
        const r = runner();
        for (const c of ['TXFJ6', 'MXFJ6']) await add(c, tpe(13, 25));
        await vi.advanceTimersByTimeAsync(6 * 60_000 + 2_000);
        expect(warned('收盤前平倉沒有執行')).toHaveLength(1);
        r.finish();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(r.ran).toEqual(['TXFJ6']);
    });

    it('a US index future trades on after 13:30 on its last day: it still runs', async () => {
        m.ensure.mockImplementation(async (code: string) => ({ ...TXF, code, underlying_kind: 'I', last_trading_date: '2026-10-07' }));
        vi.setSystemTime(tpe(13, 24));
        await boot();
        const r = runner();
        for (const c of ['TXFJ6', 'UDFJ6']) await add(c, tpe(13, 25));
        await vi.advanceTimersByTimeAsync(6 * 60_000 + 2_000);
        expect(warned('收盤前平倉沒有執行')).toHaveLength(0);
        r.finish();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(r.ran).toEqual(['TXFJ6', 'UDFJ6']);
    });

    it('a reload while it waits: it lapses, never runs later', async () => {
        await setUp(['TXFJ6', 'MXFJ6']);
        vi.clearAllTimers();
        await boot({ keepStore: true });
        const r = runner();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(r.ran).toEqual([]);
        expect(engine.getTriggers()).toHaveLength(0);
        expect(titles()).toContain('時間條件單沒有執行');
    });

    it('another server or mode while it waits: dropped with a warning, also after switching back', async () => {
        const r = await setUp(['TXFJ6', 'MXFJ6']);
        await setEnv('http://sim.invalid|production');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(warned('收盤前平倉沒有執行').map(n => n.kind)).toEqual(['warn']);
        await setEnv(SIM);
        r.finish();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(r.ran).toEqual(['TXFJ6']);
    });

    it('a stream outage while it waits: runs once it is back', async () => {
        const r = await setUp(['TXFJ6', 'MXFJ6']);
        await setStatus('down');
        r.finish();
        await vi.advanceTimersByTimeAsync(70_000);
        expect(r.ran).toEqual(['TXFJ6']);
        await setStatus('live');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(r.ran).toEqual(['TXFJ6', 'MXFJ6']);
    });
});

describe('orderPlanFor (#226)', () => {
    const lmt = (price: number, action: 'Buy' | 'Sell' = 'Sell') => ({ orderLot: undefined, action, price, send: { type: 'LMT' as const, ticks: 0 } });
    /** 第一階段 7%，盤中放寬到 13%、20% */
    const UNF = { code: 'UNFC7', security_type: 'FUT', exchange: 'TAIFEX', underlying_kind: 'I', tick: 1, reference: 28089, limit_up: 30055, limit_down: 26123, update_date: '2026-12-22' };

    it.each([[25500, 'Sell'], [22472, 'Sell'], [31740, 'Buy'], [33706, 'Buy']] as const)('futures: %s, legal once the limits widened, is sent', async (price, action) => {
        vi.setSystemTime(TEN);
        await boot();
        expect(engine.orderPlanFor(lmt(price, action), UNF as never)).toEqual({ price, orderType: 'ROD' });
    });
    it.each([[2809, 'Sell'], [280890, 'Buy']] as const)('futures: a clear typo (%s) is not', async (price, action) => {
        vi.setSystemTime(TEN);
        await boot();
        expect(engine.orderPlanFor(lmt(price, action), UNF as never)).toEqual(expect.stringContaining('未送出'));
    });
    /** 第一階段 5%：布蘭特原油到期月份最後一個盤後時段放寬到 4.3 倍 */
    const BRF = { code: 'BRFA7', security_type: 'FUT', exchange: 'TAIFEX', tick: 0.5, reference: 2000, limit_up: 2100, limit_down: 1900, update_date: '2026-12-22' };
    /** ETF 期貨 5／10／15%：第一階段的價格取整後，15% 會略超過 3 倍 */
    const ETF = { code: 'ETFA7', security_type: 'FUT', exchange: 'TAIFEX', tick: 0.01, reference: 41.37, limit_up: 43.43, limit_down: 39.31, update_date: '2026-12-22' };
    it.each([
        ['4.3x down', BRF, 1570, 'Sell'], ['4.3x up', BRF, 2430, 'Buy'],
        ['last tick of a rounded third stage, up', ETF, 47.57, 'Buy'], ['and down', ETF, 35.17, 'Sell'],
    ] as const)('futures: the widest legal limits are sent (%s)', async (_n, c, price, action) => {
        vi.setSystemTime(TEN);
        await boot();
        expect(engine.orderPlanFor(lmt(price, action), c as never)).toEqual({ price, orderType: 'ROD' });
    });
    it.each([[BRF, 157, 'Sell'], [BRF, 200, 'Sell'], [BRF, 24300, 'Buy'], [ETF, 4.13, 'Sell'], [ETF, 413.7, 'Buy']] as const)('futures: a missing or extra digit is refused (%#)', async (c, price, action) => {
        vi.setSystemTime(TEN);
        await boot();
        expect(engine.orderPlanFor(lmt(price, action), c as never)).toEqual(expect.stringContaining('未送出'));
    });
    it.each(['2026-12-21', '', undefined])('futures: limits not of today (%s) are not used', async update_date => {
        vi.setSystemTime(TEN);
        await boot();
        expect(engine.orderPlanFor(lmt(20000), { ...UNF, update_date } as never)).toEqual({ price: 20000, orderType: 'ROD' });
    });
    it('stocks: their limits never widen, refused beyond them as before', async () => {
        vi.setSystemTime(TEN);
        await boot();
        const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', reference: 1000, limit_up: 1100, limit_down: 900, update_date: '2026-12-22' };
        expect(engine.orderPlanFor(lmt(1105, 'Buy'), stk as never)).toBe('限價 1105 超出漲跌停（900～1100），未送出');
        expect(engine.orderPlanFor(lmt(899), stk as never)).toBe('限價 899 超出漲跌停（900～1100），未送出');
        expect(engine.orderPlanFor(lmt(900), stk as never)).toEqual({ price: 900, orderType: 'ROD' });
    });

    it('options at night: a fired order always goes out, whatever the day limits say (#659)', async () => {
        vi.setSystemTime(new Date('2026-12-22T21:01:00+08:00'));
        await boot();
        const opt = { code: 'TXO1', security_type: 'OPT', exchange: 'TAIFEX', reference: 5, limit_up: 6, limit_down: 4, update_date: '2026-12-22' };
        expect(engine.orderPlanFor(lmt(300, 'Buy'), opt as never)).toEqual({ price: 300, orderType: 'ROD' });
    });

    it('a limit on a banded product waits for the exchange band table (never a guessed tick)', async () => {
        await boot();
        const t = { orderLot: undefined, action: 'Buy' as const, price: 50, send: { type: 'LMT' as const, ticks: 2 } };
        expect(engine.orderPlanFor(t, { code: 'TXO', security_type: 'OPT', tick_rule: 'unknown-rule', tick: 10 } as never)).toContain('跳動點級距尚未載入');
        expect(engine.orderPlanFor({ ...t, send: { type: 'LMT', ticks: 0 } }, { code: 'TXO', security_type: 'OPT', tick_rule: 'unknown-rule' } as never))
            .toEqual({ price: 50, orderType: 'ROD' });
        expect(engine.orderPlanFor({ ...t, group: 'g', ocoMode: 'fill', send: { type: 'LMT', ticks: 0 } }, { code: 'TXF', security_type: 'FUT' } as never))
            .toEqual({ price: 50, orderType: 'IOC' });
    });
});

describe('二擇一 lock safety (#226)', () => {
    it('stays locked while the order cannot be read back; never unlocks on a guess', async () => {
        await boot();
        await engine.addTriggerGroup([
            { code: 'TXFR1', condition: 'above', price: 48400, action: 'Buy', quantity: 3, kind: 'stop', role: 'entry', group: 'g', ocoMode: 'fill' },
            { code: 'TXFR1', condition: 'below', price: 47900, action: 'Sell', quantity: 3, kind: 'stop', role: 'entry', group: 'g', ocoMode: 'fill' },
        ], TXF as never);
        await tick(48200);
        await tick(48400);
        const rec = engine.getExits()[0]!;
        (m as unknown as { trades: unknown[] }).trades = [];
        engine.applyExitTrade({ order: { id: rec.orderId, account: null }, status: { status: 'Cancelled', deal_quantity: 0, cancel_quantity: 3, deals: [] } } as never);
        await vi.advanceTimersByTimeAsync(40_000);
        expect(only().ocoLock).toBeTruthy();
        await tick(47800);
        expect(m.place).toHaveBeenCalledTimes(1);
    });

    it('a read-back whose fill details do not yet cover its filled quantity keeps the lock', async () => {
        await boot();
        await engine.addTriggerGroup([
            { code: 'TXFR1', condition: 'above', price: 48400, action: 'Buy', quantity: 3, kind: 'stop', role: 'entry', group: 'g', ocoMode: 'fill' },
            { code: 'TXFR1', condition: 'below', price: 47900, action: 'Sell', quantity: 3, kind: 'stop', role: 'entry', group: 'g', ocoMode: 'fill' },
        ], TXF as never);
        await tick(48200);
        await tick(48400);
        const rec = engine.getExits()[0]!;
        (m as unknown as { trades: unknown[] }).trades = [{ order: { id: rec.orderId, account: null },
            status: { status: 'Cancelled', deal_quantity: 2, cancel_quantity: 1, deals: [{ seq: 's1', quantity: 1, price: 48400, ts: 1 }] } }];
        engine.applyExitTrade({ order: { id: rec.orderId, account: null }, status: { status: 'Cancelled', deal_quantity: 0, cancel_quantity: 3, deals: [] } } as never);
        await vi.advanceTimersByTimeAsync(engine.OCO_SETTLE_MS + 10);
        expect(only().ocoLock).toBeTruthy();
        (m as unknown as { trades: unknown[] }).trades = [{ order: { id: rec.orderId, account: null }, status: { status: 'Cancelled',
            deal_quantity: 2, cancel_quantity: 1, deals: [{ seq: 's1', quantity: 1, price: 48400, ts: 1 }, { seq: 's2', quantity: 1, price: 48400, ts: 2 }] } }];
        await vi.advanceTimersByTimeAsync(engine.OCO_RECHECK_MS + 10);
        expect(only().ocoLock).toBeUndefined();
        expect(only().quantity).toBe(1);
    });
});

it('prompts for a selection before creating an unbound trigger (#762)', async () => {
    await boot();
    m.unselected = true;
    expect(await entry()).toBeNull();
    expect(m.notify).toHaveBeenCalledWith({ kind: 'err', title: '觸價單未建立', body: '請選擇帳戶' });
});

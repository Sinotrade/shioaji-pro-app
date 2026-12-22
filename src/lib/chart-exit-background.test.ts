// K 線圖停損停利 with 「背景持續執行」 on: the pair runs in the background
// engine, as one program (二擇一, 成交後刪對應數量) made in one engine step
// (`execution_replace`), futures Cover; a new one of the same side replaces
// the old one; the rows come back as chart exits. The Tauri host is a
// stateful mock (create / replace / remove change its list): no order is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderProgram } from './execution/model';
import type { Account } from './types/portfolio';

const F1: Account = { account_type: 'F', broker_id: 'fixture-broker-F', account_id: 'fixture-account-F', person_id: '', signed: true, username: '' };
const S1: Account = { ...F1, account_type: 'S', account_id: 'fixture-account-S' };
const TMF = { code: 'TMFR1', target_code: 'TMFL6', security_type: 'FUT', exchange: 'TAIFEX' };
const STK = { code: '2330', target_code: null, security_type: 'STK', exchange: 'TSE' };
const SIM = 'http://sim.invalid|simulation';

const m = vi.hoisted(() => ({
    tick: [] as ((t: { code: string; close: number }) => void)[],
    place: vi.fn(),
    notify: vi.fn(),
    ensure: vi.fn(),
    invoke: vi.fn(),
    enabled: true,
    programs: [] as OrderProgram[],
    refuse: null as string | null,
    rev: 1,
    positions: [] as unknown[],
}));

vi.mock('./runtime', () => ({ getApiBase: () => 'http://sim.invalid' }));
vi.mock('./stream', () => ({
    getStreamStatus: () => 'live',
    subscribeStatusStore: () => () => undefined,
    onOrderEvent: () => () => undefined,
    onAnyTick: (cb: (typeof m.tick)[number]) => { m.tick.push(cb); return () => undefined; },
    onOddLotTick: () => () => undefined,
    onAnyBidAsk: () => () => undefined,
    onStreamEvent: () => () => undefined,
}));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: [S1, F1], selectedStock: S1, selectedFutures: F1 }) }));
vi.mock('./trade', () => ({ notify: m.notify, placeQuickOrder: m.place }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure, getCachedContract: () => undefined }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined, pinQuote: () => () => undefined }));
vi.mock('./trading-state', () => ({ refreshTradingState: async () => undefined, getTradingState: () => ({ positions: m.positions, trades: [],
    queries: { positions: { updatedAt: 1, needsReconcile: false, error: null }, orders: { updatedAt: 1, needsReconcile: false, error: null },
        account: { updatedAt: null, needsReconcile: false, error: null } } }) }));
vi.mock('./shioaji', () => ({ fetchTrades: async () => [] }));
vi.mock('./protection-env', () => ({
    currentProtectionEnv: () => SIM,
    refreshProtectionEnv: async () => undefined,
    onProtectionEnvChange: () => () => undefined,
    envBase: (env: string) => env.slice(0, env.lastIndexOf('|')),
    reportEnvMatches: () => true,
    watchProtectionEnv: () => undefined,
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: m.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

let engine: typeof import('./trigger-engine');
let bg: typeof import('./execution/background');
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); }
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
    bg = await import('./execution/background');
    bg.__setBackgroundInvokeForTest(m.invoke as never, { desktop: true });
    engine.startTriggerEngine();
    bg.startBackgroundExecution();
    await flush();
}
const calls = (cmd: string) => m.invoke.mock.calls.filter(([c]) => c === cmd);
const rows = () => engine.getDisplayTriggers().filter(t => t.closeOnly);
const row = (kind: 'stop' | 'take') => rows().find(t => t.kind === kind)!;
const chart = (kind: 'stop' | 'take', price: number, quantity = 2) => engine.addChartExit({ code: 'TMFR1', condition: kind === 'stop' ? 'below' : 'above',
    price, action: 'Sell', quantity, kind, octype: 'Cover' }, TMF as never);

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('BroadcastChannel', undefined);
    m.tick = [];
    m.enabled = true;
    m.programs = [];
    m.refuse = null;
    for (const f of [m.place, m.notify, m.ensure, m.invoke]) f.mockReset();
    m.ensure.mockImplementation(async (code: string) => (code === '2330' ? STK : TMF));
    m.rev = 1;
    m.positions = [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity: 2, price: 23000, last_price: 23000, pnl: 0, account: F1 }];
    m.invoke.mockImplementation(async (cmd: string, args?: { program?: OrderProgram; programId?: string }) => {
        if (cmd === 'execution_get_enabled') return m.enabled;
        if (cmd === 'execution_status') return { enabled: m.enabled, state: 'live', env: 'simulation', serverId: 'http://sim.invalid',
            lastError: null, partitionErrors: [], programs: m.programs.length, activePrograms: m.programs.length, revision: m.rev };
        if (cmd === 'execution_programs') return { revision: m.rev, programs: m.programs };
        if (cmd === 'execution_list_pending_confirm') return { version: 1, runId: 'r', sequence: 1, uncleanShutdown: false, items: [] };
        if (m.refuse && (cmd === 'execution_replace' || cmd === 'execution_create')) {
            return { accepted: false, notices: [{ code: m.refuse, programId: args?.programId ?? null, levelId: null, detail: '' }], revision: m.rev };
        }
        if (cmd === 'execution_create') { m.programs = [...m.programs, args!.program!]; m.rev += 1; }
        if (cmd === 'execution_replace') { m.programs = m.programs.map(p => (p.id === args!.programId ? args!.program! : p)); m.rev += 1; }
        if (cmd === 'execution_remove') { m.programs = m.programs.filter(p => p.id !== args!.programId); m.rev += 1; }
        return { accepted: true, notices: [], revision: m.rev };
    });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('chart stop / take in the background engine', () => {
    it('an exit that may need several orders cannot join, replace or grow in the background: refused, the old one stays', async () => {
        await boot();
        await chart('stop', 22900);
        const before = JSON.stringify(m.programs);
        m.notify.mockClear();
        expect(await chart('stop', 22950, 8)).toBeNull();
        expect(await chart('take', 23100, 8)).toBeNull();
        expect(JSON.stringify(m.programs)).toBe(before);
        expect(engine.getTriggers()).toHaveLength(0);
        const said = m.notify.mock.calls.map(([n]) => n.body as string);
        expect(said).toHaveLength(2);
        for (const s of said) expect(s).toContain('背景執行還不會拆單');
        await expect(engine.modifyTrigger(row('stop').id, { quantity: 8 })).rejects.toThrow('背景執行還不會拆單');
        await chart('take', 23100);
        await expect(engine.modifyTriggerGroup([{ id: row('stop').id, patch: { quantity: 8 } }])).rejects.toThrow('背景執行還不會拆單');
        expect(calls('execution_replace')).toHaveLength(1); // only the pairing
    });

    it('the first exit above the limit stays in this window from the start, and says so', async () => {
        await boot();
        await chart('stop', 22900, 8);
        expect(m.programs).toHaveLength(0);
        expect(engine.getTriggers()).toHaveLength(1);
        expect(m.notify.mock.calls.map(([n]) => n.body).join()).toContain('請保持 App 開啟');
    });

    it('the first side is its own program (Cover); the other side joins it as one 二擇一 in one replace', async () => {
        await boot();
        await chart('stop', 22900);
        expect(engine.getTriggers()).toHaveLength(0); // never in this window's engine
        const [first] = m.programs;
        expect(first!.id.startsWith('chart:')).toBe(true);
        expect(first!.levels[0]!.entry).toMatchObject({ type: 'touch', condition: 'below', price: 22900, order: { octype: 'Cover' } });
        expect(row('stop')).toMatchObject({ closeOnly: true, octype: 'Cover' });

        await chart('take', 23100);
        expect(calls('execution_create')).toHaveLength(1);
        const [, args] = calls('execution_replace')[0]! as [string, { programId: string; program: OrderProgram }];
        expect(args.programId).toBe(first!.id);
        expect(args.program).toMatchObject({ ocoLevels: true, ocoMode: 'fill' });
        expect(args.program.id.startsWith('chart:')).toBe(true);
        expect(args.program.levels.map(l => l.entry.type === 'touch' && [l.entry.condition, l.entry.price, l.entry.order.octype]))
            .toEqual([['below', 22900, 'Cover'], ['above', 23100, 'Cover']]);
        // back as rows: one group of two chart exits
        expect(rows()).toHaveLength(2);
        expect(row('stop').group).toBe(row('take').group);
        expect(rows().every(r => r.ocoMode === 'fill')).toBe(true);
        expect(m.notify.mock.calls.map(([n]) => n.title)).toContain('停損停利已配成二擇一（背景執行）');
        expect(m.place).not.toHaveBeenCalled();
    });

    it('the same side again replaces the old one: alone, or in its place in the pair', async () => {
        await boot();
        await chart('stop', 22900);
        await chart('stop', 22800);
        expect(m.programs).toHaveLength(1);
        expect(rows().map(r => r.price)).toEqual([22800]);
        await chart('take', 23100);
        await chart('take', 23150);
        expect(m.programs).toHaveLength(1);
        expect(m.programs[0]!.levels.map(l => l.entry.type === 'touch' && l.entry.price).sort()).toEqual([22800, 23150]);
        expect(row('stop').group).toBe(row('take').group);
        expect(calls('execution_create')).toHaveLength(1);
        expect(calls('execution_remove')).toHaveLength(0);
    });

    it('a side whose pair already fired is not replaced (said why); nothing is sent to the App', async () => {
        await boot();
        await chart('stop', 22900);
        await chart('take', 23100);
        const p = m.programs[0]!;
        const take = p.levels.find(l => l.entry.type === 'touch' && l.entry.condition === 'above')!;
        m.programs = [{ ...p, levels: p.levels.map(l => (l.id === take.id ? l : { ...l, ocoLock: take.id })) }];
        m.rev += 1;
        await bg.refreshBackground();
        const before = m.invoke.mock.calls.length;
        expect(await chart('stop', 22800)).toBeNull();
        expect(m.invoke.mock.calls.slice(before).some(([c]) => c === 'execution_replace' || c === 'execution_create')).toBe(false);
        expect(m.notify.mock.calls.at(-1)![0]).toMatchObject({ kind: 'err', body: expect.stringContaining('正在等成交結果，沒有取代') });
    });

    it('a modify keeps it a chart exit (Cover) and the pair', async () => {
        await boot();
        await chart('stop', 22900);
        await chart('take', 23100);
        await engine.modifyTriggerGroup([{ id: row('stop').id, patch: { price: 22850 } }]);
        const [, args] = calls('execution_replace').at(-1)! as [string, { programId: string; program: OrderProgram }];
        expect(args.program.id.startsWith('chart:')).toBe(true);
        expect(rows()).toHaveLength(2);
        expect(row('stop')).toMatchObject({ price: 22850, closeOnly: true });
        expect(row('stop').group).toBe(row('take').group);
    });

    it('the engine refuses the pairing: nothing changed, said so', async () => {
        await boot();
        await chart('stop', 22900);
        m.refuse = 'rejected.notReplaceable';
        expect(await chart('take', 23100)).toBeNull();
        expect(rows().map(r => r.kind)).toEqual(['stop']);
        expect(m.notify.mock.calls.at(-1)![0]).toMatchObject({ kind: 'err', title: '停利未建立' });
    });

    it('one owner per position: with the setting turned off the pair stays in the background and a new side is refused', async () => {
        await boot();
        await chart('stop', 22900);
        m.enabled = false;
        expect(await chart('take', 23100)).toBeNull();
        expect(engine.getTriggers()).toHaveLength(0);
        expect(m.notify.mock.calls.at(-1)![0].body).toContain('在背景執行');
    });

    it('chart exits already in this window stay in this window (their pair is never split)', async () => {
        m.enabled = false;
        await boot();
        await chart('stop', 22900);
        expect(engine.getTriggers()).toHaveLength(1);
        m.enabled = true;
        await chart('take', 23100);
        expect(calls('execution_create')).toHaveLength(0);
        expect(engine.getTriggers()).toHaveLength(2);
        expect(engine.getTriggers()[0]!.group).toBe(engine.getTriggers()[1]!.group);
    });

    it('a stock 回補 of a 當沖先賣 stays in this window (its room comes from the order reports)', async () => {
        await boot();
        await engine.addChartExit({ code: '2330', condition: 'above', price: 1010, action: 'Buy', quantity: 1, kind: 'stop' }, STK as never);
        expect(calls('execution_create')).toHaveLength(0);
    });

    it('two quick clicks still make one pair (one at a time)', async () => {
        await boot();
        await Promise.all([chart('stop', 22900), chart('take', 23100)]);
        expect(m.programs).toHaveLength(1);
        expect(m.programs[0]!.levels).toHaveLength(2);
        expect(calls('execution_create')).toHaveLength(1);
    });

    it('the fired side clicked again while the other waits for its fills: refused, nothing made', async () => {
        await boot();
        await chart('stop', 22900);
        await chart('take', 23100);
        const p = m.programs[0]!;
        const take = p.levels.find(l => l.entry.type === 'touch' && l.entry.condition === 'above')!;
        m.programs = [{ ...p, levels: p.levels.map(l => (l.id === take.id ? { ...l, phase: 'working' as const } : { ...l, ocoLock: take.id })) }];
        m.rev += 1;
        await bg.refreshBackground();
        expect(rows().map(r => r.kind)).toEqual(['stop']);
        const before = m.invoke.mock.calls.length;
        expect(await chart('take', 23200)).toBeNull();
        expect(m.invoke.mock.calls.slice(before).some(([c]) => c === 'execution_replace' || c === 'execution_create')).toBe(false);
        expect(m.notify.mock.calls.at(-1)![0].body).toContain('在等另一邊的成交結果');
    });

    it('a side left after the other filled is not paired or replaced in place: said to cancel and set again', async () => {
        await boot();
        await chart('stop', 22900);
        await chart('take', 23100);
        const p = m.programs[0]!;
        const take = p.levels.find(l => l.entry.type === 'touch' && l.entry.condition === 'above')!;
        m.programs = [{ ...p, levels: p.levels.map(l => (l.id === take.id ? { ...l, phase: 'done' as const } : l)) }];
        m.rev += 1;
        await bg.refreshBackground();
        const before = m.invoke.mock.calls.length;
        expect(await chart('stop', 22800)).toBeNull();
        expect(await chart('take', 23200)).toBeNull();
        expect(m.invoke.mock.calls.slice(before).some(([c]) => c === 'execution_replace' || c === 'execution_create')).toBe(false);
        expect(m.notify.mock.calls.at(-1)![0].body).toContain('請先在清單取消');
    });

    it('replaced from the month chart: the program keeps the chart it was made on', async () => {
        await boot();
        await chart('stop', 22900);
        await engine.addChartExit({ code: 'TMFL6', condition: 'below', price: 22800, action: 'Sell', quantity: 2, kind: 'stop', octype: 'Cover' },
            { ...TMF, code: 'TMFL6', target_code: null } as never);
        const [, args] = calls('execution_replace')[0]! as [string, { programId: string; program: OrderProgram }];
        expect(args.program.binding.contract).toMatchObject({ quoteCode: 'TMFR1', orderCode: 'TMFL6' });
    });
});

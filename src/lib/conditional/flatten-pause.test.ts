// src/lib/conditional/flatten-pause.test.ts — #585: a product whose last close
// has no result is left alone by 全平並取消; the other products are not held up.
// Broker I/O is mocked: no order is sent.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TriggerOrder } from '../trigger-engine';
import type { FlattenHooks, FlattenResult, FlattenScope } from './flatten';

const F = { account_type: 'F' as const, broker_id: 'b', account_id: 'a' };
const G = { ...F, account_id: 'z' };
const done: FlattenResult = { stopped: 0, cancelled: 0, cancelFailed: [], sent: [], notSent: [], skipped: [], remaining: [] };
const m = vi.hoisted(() => ({
    handler: null as unknown as (t: unknown, begin: () => number | null) => Promise<void>,
    triggers: [] as unknown[], exits: [] as unknown[], programs: [] as unknown[], brackets: [] as unknown[],
    paused: [] as unknown[],
    remove: vi.fn(async (_id: string) => undefined),
    group: vi.fn(async (_ids: string[], _op: string) => undefined),
    dismiss: vi.fn(async (_id: string) => undefined),
    end: vi.fn(async (_unknown?: unknown) => undefined),
    execute: vi.fn(),
    notify: vi.fn(),
}));
vi.mock('../trigger-engine', () => ({ getDisplayTriggers: () => m.triggers, removeTriggerStrict: m.remove, setTriggerGroup: m.group,
    getExits: () => m.exits, onTimedFlatten: (h: typeof m.handler) => { m.handler = h; } }));
vi.mock('../bracket', () => ({ getBrackets: () => m.brackets, dismissBracket: m.dismiss }));
vi.mock('../execution/background', () => ({ getBackgroundPrograms: () => m.programs, beginWindowFlatten: async () => true, endWindowFlatten: m.end,
    flattenPausedCloses: () => m.paused, keepWindowFlatten: () => undefined, stillHoldingFlatten: async () => true }));
vi.mock('../protection-env', () => ({ currentProtectionEnv: () => 'e' }));
vi.mock('../trade', () => ({ notify: m.notify }));
vi.mock('./flatten', async orig => ({ ...(await orig<typeof import('./flatten')>()), executeFlatten: m.execute }));
vi.mock('./settings', () => ({ getConditionalSettings: () => ({}) }));

const c = vi.hoisted(() => ({ ensure: vi.fn(async (_code: string): Promise<unknown> => ({ code: 'TXFR1', target_code: 'TXFJ6' })) }));
vi.mock('../contracts-cache', async orig => ({ ...(await orig<object>()), ensureContract: c.ensure, getCachedContract: () => undefined }));

const { flattenSummary, startConditionalRuntime, runFlatten, stopConditionalInScope, waitInFlight } = await import('./runtime');
const { sessionKey } = await import('./unknown-exits');
startConditionalRuntime();
const NOW = Date.UTC(2026, 9, 7, 5, 40);
const stop = (over: Partial<TriggerOrder> = {}): TriggerOrder => ({ id: 's', code: 'TXFR1', orderCode: 'TXFJ6', condition: 'below', price: 1,
    action: 'Sell', quantity: 1, kind: 'stop', env: 'e', account: F, ...over });
const timed = (scope: 'code' | 'account', at = NOW) => stop({ id: 't', time: { kind: 'flatten', at, scope } });
const hooks = (call: number) => m.execute.mock.calls[call]![1] as FlattenHooks;
const TXF = { account: F, code: 'TXFJ6' };

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW + 1000);
    for (const f of [m.remove, m.group, m.dismiss, m.end, m.execute, m.notify]) f.mockReset();
    m.triggers = []; m.exits = []; m.programs = []; m.brackets = []; m.paused = [];
    m.execute.mockImplementation(async () => structuredClone(done));
});
afterEach(() => vi.useRealTimers());

it.each(['manual', 'timed'])('%s 此帳戶: only the paused product of that account is left alone, and it is named', async how => {
    m.paused = [TXF];
    if (how === 'manual') await runFlatten({ type: 'account', account: F });
    else await m.handler(timed('account'), () => NOW + 300_000);
    expect(m.execute.mock.calls[0]![0]).toEqual({ type: 'account', account: F });
    const left = hooks(0).unsettled!;
    expect([left(F, 'TXFJ6'), left(F, 'MXFJ6'), left(G, 'TXFJ6')]).toEqual([true, false, false]);
    expect(m.notify.mock.calls[0]![0]).toMatchObject({ kind: 'warn', title: '全平並取消未完成', body: expect.stringContaining('TXFJ6：前一張委託的結果不明') });
});

it('named once when the run already said so, and not when out of scope', async () => {
    m.paused = [TXF, { account: G, code: 'MXFJ6' }];
    m.execute.mockResolvedValue({ ...done, notSent: ['TXFJ6：前一張平倉的委託結果不明，未再平倉；請核對委託與持倉'], leftAlone: [TXF] });
    const r = await runFlatten({ type: 'account', account: F });
    expect(r.notSent).toHaveLength(1);
});

it('only the paused product is left: its stops are still armed, so nothing says they are gone', async () => {
    m.paused = [TXF];
    const text = flattenSummary(await runFlatten({ type: 'account', account: F }));
    expect(text).toContain('TXFJ6：前一張委託的結果不明');
    expect(text).not.toContain('沒有停損停利');
});

it('the paused product and another failure: only the others have no stops', async () => {
    m.paused = [TXF];
    m.execute.mockResolvedValue({ ...done, notSent: ['MXFJ6：刪單未確認，未平倉；請核對委託後再試'] });
    expect(flattenSummary(await runFlatten({ type: 'account', account: F })))
        .toContain('除結果不明的商品外，剩餘部位沒有停損停利，請立即核對持倉並手動處理');
    // the same product failed in another account: that one has no stops
    m.execute.mockResolvedValue({ ...done, notSent: ['TXFJ6：刪單未確認，未平倉；請核對委託後再試'] });
    const r = await runFlatten({ type: 'all' });
    expect(r.notSent).toHaveLength(2);
    expect(flattenSummary(r)).toContain('除結果不明的商品外，剩餘部位沒有停損停利');
    expect(flattenSummary({ ...done, notSent: ['x'] })).toContain('需要你處理：剩餘部位沒有停損停利');
});

it('a trigger order of this window without a result pauses its product too, until the user decided', async () => {
    const exit = (over = {}) => ({ status: 'unknown', env: 'e', account: F, orderCode: 'TXFJ6', ...over });
    m.exits = [exit(), exit({ orderCode: 'MXFJ6', acknowledged: true }), exit({ orderCode: 'TMFJ6', env: 'other' }), exit({ orderCode: 'QEFJ6', status: 'filled' })];
    await runFlatten({ type: 'account', account: F });
    const left = hooks(0).unsettled!;
    expect(['TXFJ6', 'MXFJ6', 'TMFJ6', 'QEFJ6'].map(code => left(F, code))).toEqual([true, false, false, false]);
    await expect(runFlatten({ type: 'code', codes: ['TXFJ6'], account: F })).rejects.toThrow(/前一張委託的結果不明.*條件單管理.*「我已核對」/);
});

it('one of an earlier session holds up nothing: it is not at the exchange any more', async () => {
    const at = Date.UTC(2026, 9, 7, 5, 0); // 13:00, today's day session
    const exit = (orderCode: string, sent: number) => ({ status: 'unknown', env: 'e', account: F, orderCode, at: sent });
    m.exits = [exit('TXFJ6', at - 24 * 3600_000), exit('MXFJ6', Date.UTC(2026, 9, 6, 20, 0)), exit('TMFJ6', at)];
    await m.handler(timed('code'), () => NOW + 300_000);
    expect(m.execute).toHaveBeenCalledTimes(1);
    await runFlatten({ type: 'account', account: F });
    const left = hooks(1).unsettled!;
    expect(['TXFJ6', 'MXFJ6', 'TMFJ6'].map(code => left(F, code))).toEqual([false, false, true]);
});

it('sessions are cut where the background engine cuts them', () => {
    const tw = (day: number, h: number, min = 0) => sessionKey(Date.UTC(2026, 9, day, h - 8, min));
    expect(tw(7, 5)).toBe(tw(7, 14, 29));
    expect(tw(7, 14, 30)).toBe(tw(8, 4, 59));
    expect(new Set([tw(7, 4, 59), tw(7, 5), tw(7, 14, 30), tw(8, 5)]).size).toBe(4);
});

it('its own 此商品: nothing runs — a manual one is refused, a 收盤前平倉 waits without a word; the hold is given back', async () => {
    m.paused = [TXF];
    await expect(runFlatten({ type: 'code', codes: ['TXFR1', 'TXFJ6'], account: F })).rejects.toThrow(/前一張委託的結果不明.*急需平倉請用持倉或下單面板/);
    const begin = vi.fn(() => NOW + 300_000);
    await m.handler(timed('code'), begin);
    expect(begin).not.toHaveBeenCalled();
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.notify).not.toHaveBeenCalled();
    expect(m.end).toHaveBeenCalledTimes(2);
    // another product, or the same one of another account, runs
    await runFlatten({ type: 'code', codes: ['MXFJ6'], account: F });
    await runFlatten({ type: 'code', codes: ['TXFJ6'], account: G });
    expect(m.execute).toHaveBeenCalledTimes(2);
});

it('its conditional orders stay, those of the other products are stopped', async () => {
    m.triggers = [stop(), stop({ id: 'watches', orderCode: 'MXFJ6' }), stop({ id: 'other', code: 'MXFJ6', orderCode: 'MXFJ6' }), stop({ id: 'z', account: G }),
        stop({ id: 'g1', group: 'g' }), stop({ id: 'g2', group: 'g' })];
    const bracket = (id: string, code: string) => ({ id, account: F, orderCode: code, quoteCode: code, phase: 'active', status: 'active', legs: [] });
    m.brackets = [bracket('b1', 'TXFJ6')];
    const left = (a: { account_id: string }, code: string) => a.account_id === 'a' && code === 'TXFJ6';
    await stopConditionalInScope({ type: 'all' }, undefined, left);
    // one that only watches TXF but orders MXF could reverse what is closed: stopped
    expect(m.remove.mock.calls.map(c => c[0])).toEqual(['watches', 'other', 'z']);
    expect(m.group).not.toHaveBeenCalled();
    expect(m.dismiss).not.toHaveBeenCalled();
});

it('a stop saved without its order month: the month is looked up; not known, it is stopped', async () => {
    m.triggers = [stop({ orderCode: undefined })];
    const left = (_: unknown, code: string) => code === 'TXFJ6';
    await stopConditionalInScope({ type: 'account', account: F }, undefined, left);
    expect(m.remove).not.toHaveBeenCalled();
    c.ensure.mockRejectedValueOnce(new Error('x'));
    await stopConditionalInScope({ type: 'account', account: F }, undefined, left);
    expect(m.remove).toHaveBeenCalledTimes(1);
});

it('the months of several stops are looked up side by side: one time limit for all', async () => {
    m.triggers = [1, 2, 3, 4].map(i => stop({ id: `s${i}`, code: `X${i}R1`, orderCode: undefined }));
    c.ensure.mockImplementation(() => new Promise(() => undefined)); // no answer
    try {
        const run = stopConditionalInScope({ type: 'account', account: F }, undefined, () => false);
        await vi.advanceTimersByTimeAsync(3000);
        expect(m.remove).toHaveBeenCalledTimes(4);
        await run;
    } finally {
        c.ensure.mockImplementation(async () => ({ code: 'TXFR1', target_code: 'TXFJ6' }));
    }
});

it('an order of it still leaving holds up nothing else', async () => {
    const left = (_: unknown, code: string) => code === 'TXFJ6';
    m.exits = [{ status: 'sending', account: F, orderCode: 'TXFJ6' }];
    m.programs = [{ binding: { account: { accountType: 'F', brokerId: 'b', accountId: 'a' }, contract: { orderCode: 'TXFJ6', quoteCode: 'TXFR1' } },
        levels: [{ orders: [{ status: 'pendingSubmit' }] }] }];
    expect(await waitInFlight({ type: 'all' }, 0, left)).toBe(true);
    expect(await waitInFlight({ type: 'all' }, 0)).toBe(false);
});

it('what this run left unknown is handed over with the hold', async () => {
    m.execute.mockResolvedValue({ ...done, notSent: ['x'], unsettled: [TXF] });
    await runFlatten({ type: 'all' });
    expect(m.end).toHaveBeenCalledWith([TXF]);
});

it('a 收盤前平倉 set just after a close of unknown result does not close it again; a later one may', async () => {
    m.execute.mockResolvedValueOnce({ ...done, notSent: ['x'], unsettled: [TXF] });
    await runFlatten({ type: 'all' });
    for (const [after, left] of [[20_000, true], [60_000, false]] as const) {
        m.execute.mockClear();
        const at = NOW + 1000 + after;
        vi.setSystemTime(at);
        await m.handler(timed('account', at), () => at + 300_000);
        expect((m.execute.mock.calls[0] as [FlattenScope, FlattenHooks])[1].unsettled!(F, 'TXFJ6')).toBe(left);
    }
});

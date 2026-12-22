// src/lib/conditional/timed-flatten.test.ts — #571: 收盤前平倉 in this window
// waits while another 全平並取消 (another window's, the background engine's)
// runs. Broker I/O is mocked: no order is sent.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../../test/server-mode-confirmed';
import { ensureServerMode } from '../server-mode-ready';
import type { TriggerOrder } from '../trigger-engine';
import type { FlattenHooks, FlattenResult, FlattenScope } from './flatten';

const F = { account_type: 'F' as const, broker_id: 'b', account_id: 'a' };
const done: FlattenResult = { stopped: 0, cancelled: 0, cancelFailed: [], sent: [], notSent: [], skipped: [], remaining: [] };
const m = vi.hoisted(() => ({
    handler: null as unknown as (t: unknown, begin: () => number | null) => Promise<void>,
    triggers: [] as unknown[],
    remove: vi.fn(async (_id: string) => undefined),
    begin: vi.fn(async () => true),
    end: vi.fn(async () => undefined),
    execute: vi.fn(),
    notify: vi.fn(),
}));
vi.mock('../trigger-engine', () => ({ getDisplayTriggers: () => m.triggers, removeTriggerStrict: m.remove, getExits: () => [],
    onTimedFlatten: (h: typeof m.handler) => { m.handler = h; } }));
vi.mock('../bracket', () => ({ getBrackets: () => [] }));
vi.mock('../execution/background', () => ({ getBackgroundPrograms: () => [], beginWindowFlatten: m.begin, endWindowFlatten: m.end,
    keepWindowFlatten: () => undefined, stillHoldingFlatten: async () => true }));
vi.mock('../protection-env', () => ({ currentProtectionEnv: () => 'e' }));
vi.mock('../trade', () => ({ notify: m.notify }));
vi.mock('./flatten', async orig => ({ ...(await orig<typeof import('./flatten')>()), executeFlatten: m.execute }));
vi.mock('./settings', () => ({ getConditionalSettings: () => ({}) }));

const { startConditionalRuntime, runFlatten, stopConditionalInScope } = await import('./runtime');
startConditionalRuntime();
const NOW = Date.UTC(2026, 9, 7, 5, 40);
const timed = (over: Partial<TriggerOrder> = {}): TriggerOrder => ({ id: 'f', code: 'TXFR1', orderCode: 'TXFJ6', condition: 'above', price: 0,
    action: 'Sell', quantity: 0, kind: 'stop', env: 'e', account: F, time: { kind: 'flatten', at: NOW, scope: 'code' }, ...over });

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW + 1000);
    for (const f of [m.begin, m.end, m.execute, m.notify, m.remove]) f.mockReset();
    m.begin.mockResolvedValue(true);
    m.execute.mockResolvedValue(done);
});
afterEach(() => vi.useRealTimers());

it('while another one runs here it does not begin and says nothing; a manual 全平 is still refused', async () => {
    let finish!: (r: FlattenResult) => void;
    m.execute.mockReturnValueOnce(new Promise(r => { finish = r; }));
    const first = runFlatten({ type: 'code', codes: ['MXFJ6'], account: F });
    await vi.advanceTimersByTimeAsync(0);
    const begin = vi.fn(() => NOW + 300_000);
    await m.handler(timed(), begin);
    expect(begin).not.toHaveBeenCalled();
    expect(m.notify).not.toHaveBeenCalled();
    await expect(runFlatten({ type: 'all' })).rejects.toThrow('全平並取消正在執行');
    finish(done);
    await first;
    await m.handler(timed(), begin);
    expect(m.execute).toHaveBeenCalledTimes(2);
});

it('cancelled meanwhile: the hold is given back, nothing runs', async () => {
    await m.handler(timed(), () => null);
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.end).toHaveBeenCalledTimes(1);
    expect(m.notify).not.toHaveBeenCalled();
});

it('it stops at the close and never closes again what the run before it left unknown', async () => {
    vi.setSystemTime(NOW - 60_000);
    m.execute.mockResolvedValueOnce({ ...done, notSent: ['OLD'], unsettled: [{ account: F, code: 'OLDJ6' }] });
    await runFlatten({ type: 'all' }); // before its time: the user has seen it
    vi.setSystemTime(NOW + 1000);
    m.execute.mockResolvedValueOnce({ ...done, notSent: ['TXFJ6'], unsettled: [{ account: F, code: 'TXFJ6' }] });
    await m.handler(timed(), () => NOW + 300_000);
    await m.handler(timed({ id: 'g', time: { kind: 'flatten', at: NOW, scope: 'account' } }), () => NOW + 300_000);
    const [scope, hooks] = m.execute.mock.calls[2] as [FlattenScope, FlattenHooks];
    expect(scope).toEqual({ type: 'account', account: F });
    expect(['TXFJ6', 'MXFJ6', 'OLDJ6'].map(c => hooks.unsettled!(F, c))).toEqual([true, false, false]);
    expect(hooks.unsettled!({ ...F, account_id: 'z' }, 'TXFJ6')).toBe(false);
    expect(hooks.closed!()).toBe(false);
    vi.setSystemTime(NOW + 300_000);
    expect(hooks.closed!()).toBe(true);
    // a manual one has neither
    await runFlatten({ type: 'all' });
    expect((m.execute.mock.calls[3] as [FlattenScope, FlattenHooks])[1]).not.toHaveProperty('unsettled');
});

it('a 全平並取消 does not take the ones waiting for their turn off the list; later and paused ones it does', async () => {
    m.triggers = [timed(), timed({ id: 'later', time: { kind: 'flatten', at: NOW + 60_000, scope: 'code' } }), timed({ id: 'paused', paused: true })];
    const r = await stopConditionalInScope({ type: 'account', account: F });
    expect(m.remove.mock.calls.map(c => c[0])).toEqual(['later', 'paused']);
    expect(r).toEqual({ stopped: 2, failed: [] });
});

it("after the background engine's it lets the positions settle before it begins", async () => {
    m.begin.mockResolvedValueOnce(false);
    const begin = vi.fn(() => NOW + 300_000);
    await m.handler(timed(), begin);
    expect(m.execute).not.toHaveBeenCalled();
    const run = m.handler(timed(), begin);
    await vi.advanceTimersByTimeAsync(2000);
    expect(begin).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1100);
    await run;
    expect(m.execute).toHaveBeenCalledTimes(1);
});

it('without an account it says nothing was closed; cancelled meanwhile it says nothing', async () => {
    await m.handler(timed({ account: undefined }), () => null);
    expect(m.notify).not.toHaveBeenCalled();
    await m.handler(timed({ account: undefined }), () => NOW + 300_000);
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.notify.mock.calls[0]![0]).toMatchObject({ kind: 'err', title: '收盤前平倉沒有執行', body: expect.stringContaining('沒有刪單也沒有平倉') });
});

it('account not available: the notice is not 已送出 and does not claim the stops are gone', async () => {
    vi.setSystemTime(NOW + 60_000);
    m.execute.mockResolvedValueOnce({ ...done, stopFailed: true, skipped: ['帳戶不存在或不能交易，沒有刪單也沒有平倉'] });
    await m.handler(timed(), () => NOW + 300_000);
    const n = m.notify.mock.calls[0]![0] as { kind: string; title: string; body: string };
    expect(n).toMatchObject({ kind: 'warn', title: '全平並取消未完成' });
    expect(n.body).toContain('未送出平倉單');
    expect(n.body).toContain('沒有刪單也沒有平倉');
    expect(n.body).not.toContain('沒有停損停利');
});

it('one account of 全部帳戶 cannot trade: the notice is not 已送出', async () => {
    m.execute.mockResolvedValueOnce({ ...done, noTrade: ['證券帳戶 X 不能交易'] });
    await runFlatten({ type: 'all' });
    expect(m.notify.mock.calls[0]![0]).toMatchObject({ kind: 'warn', title: '全平並取消未完成', body: expect.stringContaining('證券帳戶 X') });
});

it('the mode cannot be confirmed: a manual 全平並取消 touches nothing; the timed one does not ask', async () => {
    vi.mocked(ensureServerMode).mockRejectedValueOnce(Object.assign(new Error('還無法確認伺服器是模擬還是正式環境'), { mutationNotStarted: true as const }));
    await expect(runFlatten({ type: 'all' })).rejects.toThrow('還無法確認');
    expect(m.begin).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
    expect(m.execute).not.toHaveBeenCalled();
    vi.mocked(ensureServerMode).mockClear();
    const run = m.handler(timed(), () => NOW + 300_000);
    await vi.advanceTimersByTimeAsync(4000); // the engine's run in an earlier test may still settle
    await run;
    expect(m.execute).toHaveBeenCalledTimes(1);
    expect(ensureServerMode).not.toHaveBeenCalled();
});

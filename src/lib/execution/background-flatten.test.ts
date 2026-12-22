// The hold on 全平並取消 shared with the background engine (#585): products
// whose last close has no result are named, and left alone on both sides.
import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
    const g = globalThis as Record<string, unknown>;
    g.window ??= { addEventListener: () => undefined, removeEventListener: () => undefined };
    g.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    const handlers: Record<string, (e: { payload: unknown }) => void> = {};
    return {
        handlers,
        invoke: vi.fn(),
        exits: [] as unknown[],
        stop: vi.fn(async (..._: unknown[]) => ({ stopped: 0, failed: [] as string[] })),
        wait: vi.fn(async (..._: unknown[]) => true),
        listen: async (name: string, fn: (e: { payload: unknown }) => void) => { handlers[name] = fn; return () => undefined; },
    };
});
vi.mock('../protection-env', () => ({ currentProtectionEnv: () => 'http://s|production', onProtectionEnvChange: () => () => undefined }));
vi.mock('../trade', () => ({ notify: vi.fn() }));
vi.mock('../main-window-commands', () => ({ isMainWindow: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen: m.listen }));
vi.mock('../conditional/runtime', () => ({ stopConditionalInScope: m.stop, waitInFlight: m.wait }));
vi.mock('../trigger-engine', () => ({ getExits: () => m.exits }));
const bg = await import('./background');

const A = { accountType: 'F', brokerId: 'B', accountId: '1' };
const F = { account_type: 'F', broker_id: 'B', account_id: '1' };
let begin: unknown;
const calls = (cmd: string) => m.invoke.mock.calls.filter(c => c[0] === cmd).map(c => c[1]);

beforeEach(() => {
    m.invoke.mockReset().mockImplementation(async (cmd: string) => cmd === 'execution_flatten_begin' ? begin
        : cmd === 'execution_programs' ? { revision: 1, programs: [] } : cmd === 'execution_flatten_renew' ? true : null);
    m.exits = [];
    m.stop.mockClear();
    bg.__setBackgroundInvokeForTest(m.invoke as never, { desktop: true });
});

it('the engine names the products to leave alone; an answer without them (true / false) reads as before', async () => {
    begin = { granted: true, paused: [{ account: A, code: 'TXFJ6' }] };
    expect(await bg.beginWindowFlatten()).toBe(true);
    expect(calls('execution_flatten_begin')).toEqual([{ pausable: true, env: 'http://s|production' }]);
    expect(bg.flattenPausedCloses()).toEqual([{ account: F, code: 'TXFJ6' }]);
    await bg.endWindowFlatten([{ account: F as never, code: 'MXFJ6' }]);
    expect(calls('execution_flatten_end')).toEqual([{ unknown: [{ account: A, code: 'MXFJ6' }] }]);
    for (const [answer, held] of [[{ granted: false, paused: [] }, false], [false, false], [true, true]] as const) {
        begin = answer;
        expect(await bg.beginWindowFlatten()).toBe(held);
        expect(bg.flattenPausedCloses()).toEqual([]);
        await bg.endWindowFlatten();
    }
    expect(calls('execution_flatten_end')).toHaveLength(2); // only what it held
});

it("the engine's flatten leaves a product alone: so does this window, and its unknown exit does not stop the rest", async () => {
    bg.startBackgroundExecution();
    await vi.waitFor(() => expect(m.handlers['execution://notice']).toBeTruthy());
    const env = 'http://s|production';
    m.exits = [{ status: 'unknown', env, account: F, orderCode: 'TXFJ6' }];
    const started = (except?: string[], ackExcept?: boolean) => m.handlers['execution://notice']!({ payload: [{ code: 'flatten.started',
        detail: JSON.stringify({ programId: 'f2', account: A, codes: null, except, ackExcept }) }] });
    started(['TXFJ6']);
    await vi.waitFor(() => expect(calls('execution_flatten_ack')).toEqual([{ programId: 'f2', ok: true, detail: '', except: [] }]));
    const left = m.stop.mock.calls[0]![2] as (a: unknown, code: string) => boolean;
    expect([left(F, 'TXFJ6'), left(F, 'MXFJ6')]).toEqual([true, false]);
    expect(m.wait.mock.calls[0]![2]).toBe(left);
    started(); // none left alone: the unknown exit is the user's to decide first
    await vi.waitFor(() => expect(calls('execution_flatten_ack')[1]).toMatchObject({ ok: false }));
    // an engine that can leave it alone too is told the product instead; another account's does not count
    m.exits.push({ status: 'unknown', env, account: { ...F, account_id: '2' }, orderCode: 'MXFJ6' }, { status: 'unknown', env, acknowledged: true, account: F, orderCode: 'EXFJ6' },
        { status: 'unknown', env: 'http://s|simulation', account: F, orderCode: 'ZEFJ6' }, // nor one of the other mode
        { status: 'unknown', env, account: F, orderCode: 'TMFJ6', at: Date.now() - 24 * 3600_000 }); // or of an earlier session
    m.stop.mockClear();
    started(undefined, true);
    await vi.waitFor(() => expect(calls('execution_flatten_ack')[2]).toEqual({ programId: 'f2', ok: true, detail: '', except: ['TXFJ6'] }));
    const own = m.stop.mock.calls[0]![2] as (a: unknown, code: string) => boolean;
    expect([own(F, 'TXFJ6'), own(F, 'MXFJ6')]).toEqual([true, false]);
});

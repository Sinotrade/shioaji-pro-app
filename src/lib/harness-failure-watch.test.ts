import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EXPECTED_SERVER_VERSION } from './runtime';

const mocks = vi.hoisted(() => ({
    healthy: false,
    reload: vi.fn(),
    invoke: vi.fn(),
}));

vi.mock('./runtime', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./runtime')>()),
    isTauri: true,
    getApiBase: () => 'http://127.0.0.1:21322',
}));
vi.mock('./sidecar-ownership', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./sidecar-ownership')>()),
    recoverHarnessOwnership: vi.fn().mockResolvedValue({ ok: true, output: '', portChanged: false }),
}));
vi.mock('./trade', () => ({ notify: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: async () => { throw new Error('offline'); } }));
vi.mock('@tauri-apps/plugin-shell', () => ({
    Command: { sidecar: () => ({ execute: async () => ({ code: 0, stdout: '{"running":false}', stderr: '' }) }) },
}));
const data = new Map<string, string>();
const { isAgentHarnessEnabled, setAgentHarnessEnabled } = await import('./tauri');
const { cacheAgentHarnessEnabled } = await import('./agent-harness-state');

beforeEach(() => {
    data.clear();
    mocks.healthy = false;
    mocks.reload.mockReset();
    mocks.invoke.mockReset().mockImplementation(async (cmd: string) => { if (cmd === 'credentials_status') return { configured: true, credentialRevision: 'native-revision', production: false, agentHarnessEnabled: false }; throw new Error('harness command failed'); });
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.stubGlobal('window', {
        location: { search: '', reload: mocks.reload },
        dispatchEvent: vi.fn(),
        setTimeout, clearTimeout,
    });
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        removeItem: (key: string) => void data.delete(key),
    });
    vi.stubGlobal('fetch', async (url: string) => {
        if (!url.startsWith('http://127.0.0.1:21322/')) throw new Error('offline');
        return new Response(JSON.stringify(url.endsWith('/info')
            ? { version: EXPECTED_SERVER_VERSION, simulation: true }
            : { status: mocks.healthy ? 'healthy' : 'unhealthy' }));
    });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('publishes the native value after a toggle without writing preferences', async () => {
    mocks.invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ agentHarnessEnabled: true });
    await setAgentHarnessEnabled(false);
    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['agent_harness_set_enabled', 'credentials_status']);
    expect(isAgentHarnessEnabled()).toBe(true);
});

it('refreshes native status after a failed toggle without writing preferences', async () => {
    await expect(setAgentHarnessEnabled(false)).rejects.toThrow('harness command failed');
    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['agent_harness_set_enabled', 'credentials_status']);
    expect(isAgentHarnessEnabled()).toBe(false);
});

it('preserves the original toggle error if status also fails, and routes as protected', async () => {
    cacheAgentHarnessEnabled(false);
    const error = new Error('toggle failed');
    mocks.invoke.mockRejectedValueOnce(error).mockRejectedValueOnce(new Error('status failed'));
    await expect(setAgentHarnessEnabled(false)).rejects.toBe(error);
    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['agent_harness_set_enabled', 'credentials_status']);
    expect(isAgentHarnessEnabled()).toBe(true);
});

it('keeps the mutation gate closed after Harness failure, then reloads when the same server becomes healthy', async () => {
    // the server on 21322 is this App's own spawn, still running (#285)
    data.set('sj-pro-server-port', '21322');
    data.set('sj-pro-server-pid', '4242');
    mocks.invoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'credentials_status') return { configured: true, credentialRevision: 'native-revision', production: false, agentHarnessEnabled: false };
        if (cmd === 'process_alive') return true;
        throw new Error('harness command failed');
    });
    await expect(setAgentHarnessEnabled(true)).rejects.toThrow('harness command failed');
    expect(data.get('sj-pro-server-identity-verified')).not.toBe('1');
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.reload).not.toHaveBeenCalled();

    mocks.healthy = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.reload).toHaveBeenCalledTimes(1);
    expect(data.get('sj-pro-server-identity-verified')).not.toBe('1');
});

it('#285: never reloads onto another program\'s server whose account cannot be confirmed', async () => {
    await expect(setAgentHarnessEnabled(true)).rejects.toThrow('harness command failed');
    mocks.healthy = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.reload).not.toHaveBeenCalled();
    // once the server there is this App's own, the watch reloads and ends
    data.set('sj-pro-server-port', '21322');
    data.set('sj-pro-server-pid', '4242');
    mocks.invoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'credentials_status') return { configured: true, credentialRevision: 'native-revision', production: false, agentHarnessEnabled: false };
        if (cmd === 'process_alive') return true;
        throw new Error('harness command failed');
    });
    // the watch's checks also await real module loads: keep the clock moving
    // until it reloads (slow CI runners need more than one poll)
    await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(500);
        expect(mocks.reload).toHaveBeenCalledTimes(1);
    }, { timeout: 15_000, interval: 20 });
});

it('routes as protected while a switch is pending', async () => {
    cacheAgentHarnessEnabled(false);
    let finish: () => void = () => undefined;
    mocks.invoke
        .mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
        .mockResolvedValueOnce({ agentHarnessEnabled: false });
    const pending = setAgentHarnessEnabled(false);
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('agent_harness_set_enabled', expect.anything()));
    expect(isAgentHarnessEnabled()).toBe(true);
    finish();
    await pending;
    expect(isAgentHarnessEnabled()).toBe(false);
});

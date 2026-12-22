import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ health: vi.fn() }));
vi.mock('./runtime', () => ({ getApiBase: () => 'fixture' }));
vi.mock('./shioaji', () => ({ fetchHealth: mocks.health, fetchKbars: vi.fn() }));
const up = { status: 'healthy', session_recovering: false };
const down = { status: 'unhealthy', session_recovering: true };
const lost = new Error('500 SolClient: NotReady, SessionNotEstablished');
const q = (code: string, revision = 0) => ({ contract: { code, exchange: 'TSE', security_type: 'STK', target_code: null } as const, start: '2026-12-18', end: '2026-12-22', revision });
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let mod: typeof import('./chart-history-recovery');
beforeEach(async () => {
    vi.useFakeTimers(); vi.resetModules();
    mocks.health.mockReset().mockResolvedValue(down);
    mod = await import('./chart-history-recovery');
});
afterEach(() => { vi.useRealTimers(); });

describe('reload chart history after the session recovers (#398)', () => {
    it('waits for recovery, reloads once, and stops asking /health', async () => {
        const reload = vi.fn();
        mod.reloadAfterRecovery(lost, q('2330'), reload);
        await wait(60_000);
        expect(reload).not.toHaveBeenCalled();
        mocks.health.mockResolvedValue(up);
        await wait(mod.RECOVERY_POLL_MS);
        expect(reload).toHaveBeenCalledTimes(1);
        await wait(mod.RECOVERY_POLL_MS);
        const asked = mocks.health.mock.calls.length;
        await wait(600_000);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(mocks.health).toHaveBeenCalledTimes(asked);
    });
    it('an unreachable or disconnected server is not recovered', async () => {
        const reload = vi.fn();
        mocks.health.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ status: 'unhealthy', session_recovering: false });
        mod.reloadAfterRecovery(lost, q('2330'), reload);
        await wait(60_000);
        expect(reload).not.toHaveBeenCalled();
    });
    it.each(['403 no permission', '429 too many', 'aborted', '500 internal'])('other failures stay manual: %s', async (text) => {
        const reload = vi.fn();
        mocks.health.mockResolvedValue(up);
        mod.reloadAfterRecovery(new Error(text), q('2330'), reload);
        await wait(60_000);
        expect(reload).not.toHaveBeenCalled();
        expect(mocks.health).not.toHaveBeenCalled();
    });
    it.each(['500 NOT_READY', '503 SESSION_NOT_ESTABLISHED', '500 code: NotReady', '500 SessionNotEstablished'])('recognises %s', (text) => {
        expect(mod.isSessionDownError(new Error(text))).toBe(true);
    });
    it('a panel that moved on is not reloaded', async () => {
        const reload = vi.fn();
        const cancel = mod.reloadAfterRecovery(lost, q('2330'), reload);
        cancel();
        mocks.health.mockResolvedValue(up);
        await wait(60_000);
        expect(reload).not.toHaveBeenCalled();
    });
    it('failing again while /health is fine waits for the next outage instead of looping', async () => {
        mocks.health.mockResolvedValue(up);
        const used: number[] = [];
        const fail = (revision: number) => { mod.reloadAfterRecovery(lost, q('2330', revision), (r) => { used.push(r); fail(r); }); };
        fail(0);
        await wait(600_000);
        expect(used).toHaveLength(1);
        mocks.health.mockResolvedValue(down);
        await wait(mod.RECOVERY_POLL_MS * 2);
        mocks.health.mockResolvedValue(up);
        await wait(600_000);
        expect(used).toHaveLength(2);
    });
    it('panels on the same history share one revision; a later one joins it', async () => {
        const a = vi.fn(), b = vi.fn(), late = vi.fn();
        mod.reloadAfterRecovery(lost, q('2330'), a);
        mod.reloadAfterRecovery(lost, q('2330'), b);
        mocks.health.mockResolvedValue(up);
        await wait(mod.RECOVERY_POLL_MS);
        expect(a).toHaveBeenCalledTimes(1);
        expect(b.mock.calls).toEqual(a.mock.calls);
        mod.reloadAfterRecovery(lost, q('2330'), late);
        await wait(0);
        expect(late.mock.calls).toEqual(a.mock.calls);
    });
    it('spaces many charts under the shared 50-per-10-seconds limit, and stops if the session drops again', async () => {
        const at: number[] = [];
        for (let i = 0; i < 60; i++) mod.reloadAfterRecovery(lost, q(`s${i}`), () => at.push(Date.now()));
        mocks.health.mockResolvedValueOnce(up).mockResolvedValue(down);
        await wait(mod.RECOVERY_POLL_MS * 2); // 第一次查到斷線、第二次恢復、第三次又斷線
        await wait(60_000);
        const first = at.length;
        expect(first).toBeGreaterThan(0);
        expect(first).toBeLessThan(15);
        mocks.health.mockResolvedValue(up);
        await wait(60_000);
        expect(at).toHaveLength(60);
        for (const t of at) expect(at.filter(x => x >= t && x < t + 10_000).length).toBeLessThanOrEqual(20);
    });
});

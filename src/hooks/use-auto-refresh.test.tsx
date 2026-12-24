import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutoRefresh } from './use-auto-refresh';

// 2026-12-21（週一）台北 10:00
const MON_10AM = Date.UTC(2026, 11, 21, 2, 0, 0);
const MON_1334 = Date.UTC(2026, 11, 21, 5, 34, 0);
const MON_1400 = Date.UTC(2026, 11, 21, 6, 0, 0);
const SAT_10AM = Date.UTC(2026, 11, 26, 2, 0, 0);

let root: ReactTestRenderer | undefined;

function Probe({ refresh, intervalMs, updatedAt, queryKey = 'a', enabled = true }: { refresh: () => Promise<void>; intervalMs: number; updatedAt: number | null; queryKey?: string; enabled?: boolean }) {
    useAutoRefresh(refresh, intervalMs, updatedAt, queryKey, enabled);
    return null;
}
async function mount(props: Parameters<typeof Probe>[0]) {
    await act(async () => { root = create(createElement(Probe, props)); });
    return root!;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(MON_10AM);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('useAutoRefresh', () => {
    it('refreshes every interval during the session, measured from the previous completion', async () => {
        let finish!: () => void;
        const refresh = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
        await mount({ refresh, intervalMs: 15_000, updatedAt: Date.now() });
        await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
        expect(refresh).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(refresh).toHaveBeenCalledTimes(1);
        // 慢查詢還沒回來：不疊加第二個請求
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(refresh).toHaveBeenCalledTimes(1);
        await act(async () => { finish(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('pauses while disabled and catches up at once when enabled again with stale data', async () => {
        const refresh = vi.fn(async () => undefined);
        const props = { refresh, intervalMs: 15_000, updatedAt: Date.now() };
        const r = await mount(props);
        await act(async () => r.update(createElement(Probe, { ...props, enabled: false })));
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(refresh).not.toHaveBeenCalled();
        await act(async () => r.update(createElement(Probe, props)));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('does not query outside market hours or on weekends', async () => {
        const refresh = vi.fn(async () => undefined);
        vi.setSystemTime(SAT_10AM);
        await mount({ refresh, intervalMs: 15_000, updatedAt: null });
        await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
        expect(refresh).not.toHaveBeenCalled();
    });

    it('stops at 13:35 after taking the post-close ranking', async () => {
        vi.setSystemTime(MON_1334);
        const props = { intervalMs: 30_000, updatedAt: Date.now() };
        const refresh = vi.fn(async () => { r.update(createElement(Probe, { ...props, refresh, updatedAt: Date.now() })); });
        const r = await mount({ ...props, refresh });
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(refresh).toHaveBeenCalledTimes(1);
        // 13:35:00 那次已經是收盤名次，之後不再查
        for (const ms of [30_100, 60_000, 600_000]) {
            await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
            expect(refresh).toHaveBeenCalledTimes(2);
        }
    });

    it('refreshes at once when switched to a query whose cached data is stale', async () => {
        const refresh = vi.fn(async () => undefined);
        const r = await mount({ refresh, intervalMs: 60_000, updatedAt: Date.now(), queryKey: 'gain' });
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        const fresh = Date.now() - 5_000;
        await act(async () => r.update(createElement(Probe, { refresh, intervalMs: 60_000, updatedAt: fresh, queryKey: 'amt' })));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(refresh).not.toHaveBeenCalled();
        await act(async () => r.update(createElement(Probe, { refresh, intervalMs: 60_000, updatedAt: Date.now() - 61_000, queryKey: 'vol' })));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('counts a full interval again after a manual refresh in between', async () => {
        const refresh = vi.fn(async () => undefined);
        const props = { refresh, intervalMs: 60_000, updatedAt: Date.now() };
        const r = await mount(props);
        await act(async () => { await vi.advanceTimersByTimeAsync(55_000); });
        // 第 55 秒手動更新成功
        await act(async () => r.update(createElement(Probe, { ...props, updatedAt: Date.now() })));
        await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
        expect(refresh).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('keeps retrying at the interval while queries fail and the data stays old', async () => {
        const refresh = vi.fn(async () => undefined); // 失敗時 updatedAt 不變
        await mount({ refresh, intervalMs: 60_000, updatedAt: Date.now() });
        await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
        expect(refresh).toHaveBeenCalledTimes(3);
    });

    it('takes the closing ranking once when the panel comes back after the close', async () => {
        const refresh = vi.fn(async () => undefined);
        vi.setSystemTime(MON_1400);
        await mount({ refresh, intervalMs: 60_000, updatedAt: MON_10AM });
        expect(refresh).toHaveBeenCalledTimes(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('leaves a ranking taken at the close alone afterwards', async () => {
        const refresh = vi.fn(async () => undefined);
        vi.setSystemTime(MON_1400);
        await mount({ refresh, intervalMs: 60_000, updatedAt: MON_1334 + 30_000 });
        await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
        expect(refresh).not.toHaveBeenCalled();
    });

    it('clears its timer on unmount', async () => {
        const refresh = vi.fn(async () => undefined);
        const r = await mount({ refresh, intervalMs: 15_000, updatedAt: Date.now() });
        await act(async () => r.unmount());
        root = undefined;
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(refresh).not.toHaveBeenCalled();
    });
});

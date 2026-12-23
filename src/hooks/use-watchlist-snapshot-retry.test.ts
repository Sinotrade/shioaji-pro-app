// #650 自選的快照沒有回來時，缺的列過一下合成一批再查；關閉後不查。
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ snapshots: vi.fn(), usage: vi.fn() }));
const contract = async (code: string) => ({ code, security_type: 'STK', exchange: 'TSE', target_code: null });
vi.mock('../lib/shioaji', () => ({
    fetchWatchlists: async () => [{ id: 'first', name: '我的自選', contracts: ['A', 'B', 'C'].map(code => ({ code, security_type: 'STK' })) }],
    resolveContract: contract, fetchContractInfo: contract, fetchSnapshots: mocks.snapshots, fetchKbars: vi.fn(),
}));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: contract, primeContract: vi.fn(), refreshCachedContracts: vi.fn() }));
vi.mock('../lib/stream', () => ({ onContractEvent: () => () => undefined, registerCodeAlias: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/api', () => ({ apiGet: mocks.usage }));
const { useWatchlist } = await import('./use-watchlist');
let state!: ReturnType<typeof useWatchlist>;
let root: ReactTestRenderer;
function Probe() { state = useWatchlist(); return null; }
const wait = async (ms: number) => { for (let left = ms; left > 0; left -= 10_000) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(left, 10_000)); }); };
beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
    vi.useFakeTimers({ now: new Date('2026-12-22T12:43:50Z') });
    mocks.usage.mockReset().mockResolvedValue({ connections: 1, bytes: 1, limit_bytes: 100, remaining_bytes: 99 });
    mocks.snapshots.mockReset().mockResolvedValue([]);
    await act(async () => { root = create(createElement(Probe)); });
    await wait(1000);
});
afterEach(async () => { await act(async () => { root.unmount(); }); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('全部顯示「—」：過一下一批再查，補上價格就停', async () => {
    expect(state.items.map(i => i.snapshot)).toEqual([undefined, undefined, undefined]);
    const before = mocks.snapshots.mock.calls.length;
    mocks.snapshots.mockResolvedValue(['A', 'B', 'C'].map(code => ({ code, close: 100, datetime: '2026-12-22T13:30:00' })));
    await wait(80_000);
    expect(state.items.map(i => i.snapshot?.close)).toEqual([100, 100, 100]);
    expect(mocks.snapshots.mock.calls.length - before).toBe(1);
    await wait(900_000);
    expect(mocks.snapshots.mock.calls.length - before).toBe(1);
});
it('面板關閉就不再查', async () => {
    const before = mocks.snapshots.mock.calls.length;
    await act(async () => { root.unmount(); });
    await wait(900_000);
    expect(mocks.snapshots).toHaveBeenCalledTimes(before);
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from './types/contract';
const m = vi.hoisted(() => ({ usage: vi.fn() }));
vi.mock('./api', () => ({ apiGet: m.usage }));
vi.mock('./runtime', () => ({ getApiBase: () => 'http://fixture' }));
vi.mock('./shioaji', () => ({ fetchKbars: vi.fn() }));
const usage = (remaining: number) => ({ connections: 1, bytes: 100 - remaining, limit_bytes: 100, remaining_bytes: remaining });
const [a, b, c] = ['A', 'B', 'C'].map(code => ({ code, target_code: null }) as unknown as ContractInfo) as [ContractInfo, ContractInfo, ContractInfo];
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let make: typeof import('./snapshot-retry').createSnapshotRetry;
beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ now: new Date('2026-12-22T02:00:00Z') });
    vi.stubGlobal('navigator', {});
    m.usage.mockReset().mockResolvedValue(usage(50));
    make = (await import('./snapshot-retry')).createSnapshotRetry;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const setup = (rows: () => { code: string }[], needed = () => true) => {
    const ask = vi.fn((contracts: ContractInfo[]) => { retry.answered(contracts, rows()); });
    const retry = make(needed, ask);
    retry.start();
    return { ask, retry };
};

it('全部沒有回來：一分鐘後只問缺的一批，回來就停', async () => {
    const { ask, retry } = setup(() => [{ code: 'A' }, { code: 'B' }]);
    retry.answered([a, b, c], [{ code: 'C' }]);
    await wait(50_000);
    expect(ask).not.toHaveBeenCalled();
    await wait(3600_000);
    expect(ask.mock.calls).toEqual([[[a, b]]]);
});
it('一直沒有快照的商品：查三次就停', async () => {
    const { ask, retry } = setup(() => []);
    retry.answered([a], []);
    await wait(3600_000);
    expect(ask).toHaveBeenCalledTimes(3);
});
it('流量用完不問，08:00 重置後問一次', async () => {
    m.usage.mockResolvedValue(usage(0));
    const { ask, retry } = setup(() => [{ code: 'A' }]);
    retry.answered([a], []);
    await wait(3600_000);
    expect(ask).not.toHaveBeenCalled();
    m.usage.mockResolvedValue(usage(100));
    await wait(Date.parse('2026-12-23T00:05:00Z') - Date.now());
    expect(ask).toHaveBeenCalledTimes(1);
});
it('已經移出清單或面板關閉就不問', async () => {
    const gone = setup(() => [], () => false);
    gone.retry.answered([a], []);
    const closed = setup(() => []);
    closed.retry.answered([a], []);
    closed.retry.stop();
    closed.retry.answered([b], []); // 關閉後才回來的
    await wait(3600_000);
    expect(gone.ask).not.toHaveBeenCalled();
    expect(closed.ask).not.toHaveBeenCalled();
});

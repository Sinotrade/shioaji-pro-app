// #677 判斷價位在現價哪一邊用的現價
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('./shioaji', () => ({ fetchSnapshots: m.fetch }));
import { sidePrice, SNAPSHOT_WAIT_MS } from './side-price';

type Args = Parameters<typeof sidePrice>;
const fut = { code: 'TXFR1', target_code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX' } as unknown as Args[0];
const at = (time: string, close: string, over = {}) => ({ date: '2026-12-22', time, close, ...over });
const ask = (q: unknown) => sidePrice(fut, () => q as ReturnType<Args[1]>);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-22T15:05:00+08:00')); m.fetch.mockReset().mockResolvedValue([]); });
afterEach(() => { vi.useRealTimers(); });

it('這個時段的即時價：不查快照', async () => {
    expect(await ask({ tick: at('15:04:00', '101') })).toBe(101);
    expect(m.fetch).not.toHaveBeenCalled();
});
it('舊的即時價加新的快照：用快照，而且只認這個商品的', async () => {
    m.fetch.mockResolvedValue([{ code: '2330', datetime: '2026-12-22T15:04:00', close: 1 }, { code: 'TXFA7', datetime: '2026-12-22T15:04:00', close: 102 }]);
    expect(await ask({ tick: at('13:44:00', '90') })).toBe(102);
});
it('確定開盤了、還沒有成交：null', async () => {
    expect(await ask({ tick: at('13:44:00', '90'), bidask: at('15:04:00', '') })).toBeNull();
});
it('沒有開盤的跡象（國定假日）、快照查不到或沒有回應：用最近的價', async () => {
    m.fetch.mockRejectedValueOnce(new Error('x'));
    expect(await ask({ tick: at('13:44:00', '90') })).toBe(90);
    m.fetch.mockReturnValueOnce(new Promise(() => undefined));
    const p = ask({ tick: at('13:44:00', '90') });
    await vi.advanceTimersByTimeAsync(SNAPSHOT_WAIT_MS);
    expect(await p).toBe(90);
});
it('試撮中還沒有成交：用試撮價', async () => {
    expect(await ask({ tick: at('15:04:00', '95', { simtrade: true }) })).toBe(95);
});

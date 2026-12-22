// #677 判斷價位在現價哪一邊用的現價
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('./shioaji', () => ({ fetchSnapshots: m.fetch }));
import { sideOddPrice, sidePrice, SNAPSHOT_WAIT_MS } from './side-price';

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
it('確定開盤了：快照也沒有成交是 noTrade；快照失敗、沒回應是 unread，不說成沒有成交', async () => {
    const q = { tick: at('13:44:00', '90'), bidask: at('15:04:00', '') };
    m.fetch.mockResolvedValueOnce([{ code: 'TXFA7', datetime: '2026-12-22T13:44:59', close: 90 }]);
    expect(await ask(q)).toBe('noTrade');
    m.fetch.mockRejectedValueOnce(new Error('x'));
    expect(await ask(q)).toBe('unread');
    m.fetch.mockReturnValueOnce(new Promise(() => undefined));
    const p = ask(q);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_WAIT_MS);
    expect(await p).toBe('unread');
    expect(await ask(undefined)).toBe('unread');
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

it('零股：上一個時段的零股價，整股行情或快照證明今天開盤了就不用；沒有開盤跡象照用', async () => {
    vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00'));
    const stk = { code: '2330', security_type: 'STK', exchange: 'TSE' } as unknown as Args[0];
    const odd = (tick: unknown, round?: unknown) => sideOddPrice(stk, () => ({ tick }) as ReturnType<Args[1]>, () => round as ReturnType<Args[1]>);
    const old = { date: '2026-12-21', time: '13:20:00', close: '100' };
    expect(await odd(at('09:50:00', '101'))).toBe(101);
    expect(await odd(old, { tick: at('09:59:00', '101') })).toBe('noTrade');
    m.fetch.mockResolvedValueOnce([{ code: '2330', datetime: '2026-12-22T09:59:00', close: 101 }]);
    expect(await odd(old)).toBe('noTrade');
    expect(await odd(old)).toBe(100);
    expect(await odd(undefined)).toBe('noTrade');
});

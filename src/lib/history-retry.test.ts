import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ usage: vi.fn() }));
vi.mock('./api', () => ({ apiGet: m.usage }));
vi.mock('./runtime', () => ({ getApiBase: () => 'http://fixture' }));
vi.mock('./shioaji', () => ({ fetchKbars: vi.fn() }));
const usage = (remaining: number) => ({ connections: 1, bytes: 100 - remaining, limit_bytes: 100, remaining_bytes: remaining });
let h: typeof import('./history-retry');
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ now: new Date('2026-12-22T02:00:00Z') });
    vi.stubGlobal('navigator', {});
    m.usage.mockReset().mockResolvedValue(usage(50));
    h = await import('./history-retry');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('整個 App 共用的重查節流 (#650)', () => {
    it('很多面板同時缺資料：每分鐘最多一批、一批最多 10 份', async () => {
        const sent: number[] = [];
        for (let i = 0; i < 35; i++) h.scheduleRetry(`k${i}`, 0, () => sent.push(Date.now()), vi.fn());
        await wait(59_000);
        expect(sent).toHaveLength(0);
        await wait(10 * 60_000);
        expect(sent).toHaveLength(35);
        for (const at of sent) expect(sent.filter(t => t >= at && t < at + 50_000).length).toBeLessThanOrEqual(h.RETRY_BATCH_MAX);
    });
    it('同時缺資料的幾個畫面：同一批送完，不必等下一分鐘', async () => {
        const run = vi.fn();
        for (let i = 0; i < 5; i++) h.scheduleRetry(`k${i}`, 0, run, vi.fn());
        await wait(80_000);
        expect(run).toHaveBeenCalledTimes(5);
    });
    it('流量用完：一份都不送，改通知等重置', async () => {
        m.usage.mockResolvedValue(usage(0));
        const [run, used] = [vi.fn(), vi.fn()];
        h.scheduleRetry('a', 0, run, used);
        h.scheduleRetry('b', 0, run, used);
        await wait(3600_000);
        expect(run).not.toHaveBeenCalled();
        expect(used).toHaveBeenCalledTimes(2);
    });
    it('等待時間依次變長；取消的不送；同一份共用 revision', async () => {
        const at: number[] = [];
        const start = Date.now();
        h.scheduleRetry('late', 2, () => at.push(Date.now() - start), vi.fn());
        const gone = vi.fn();
        h.scheduleRetry('gone', 0, gone, vi.fn())();
        await wait(239_000);
        expect(at).toEqual([]);
        await wait(20_000);
        expect(at).toHaveLength(1);
        expect(gone).not.toHaveBeenCalled();
        const revisions: number[] = [];
        for (let i = 0; i < 3; i++) h.scheduleRetry('same', 0, r => revisions.push(r), vi.fn());
        await wait(150_000);
        expect(revisions).toHaveLength(3);
        expect(new Set(revisions).size).toBe(1);
    });
    it('兩個視窗共用同一把鎖：第二個視窗等到下一分鐘', async () => {
        let tail: Promise<unknown> = Promise.resolve();
        vi.stubGlobal('navigator', { locks: { request: (_n: string, fn: () => Promise<unknown>) => (tail = tail.then(fn)) } });
        const at: number[] = [];
        h.scheduleRetry('window-1', 0, () => at.push(Date.now()), vi.fn());
        vi.resetModules();
        const other = await import('./history-retry');
        other.scheduleRetry('window-2', 0, () => at.push(Date.now()), vi.fn());
        await wait(5 * 60_000);
        expect(at).toHaveLength(2);
        expect(Math.abs(at[1]! - at[0]!)).toBeGreaterThanOrEqual(h.RETRY_BATCH_GAP_MS);
    });
});

describe('歷史缺了這一盤 (#650)', () => {
    const t = (s: string) => Date.parse(`${s}Z`) / 1000;
    it.each([
        ['之前已有成交、歷史沒有這一盤', 'FUT', '2026-12-19T05:00:00', { time: t('2026-12-22T20:43:55'), volume: 4, total: 41502 }, true],
        ['這一盤的第一筆', 'FUT', '2026-12-19T05:00:00', { time: t('2026-12-22T20:43:55'), volume: 4, total: 4 }, false],
        ['歷史已有這一盤', 'FUT', '2026-12-22T20:42:00', { time: t('2026-12-22T20:43:55'), volume: 4, total: 41502 }, false],
        ['盤外的行情', 'STK', '2026-12-21T13:30:00', { time: t('2026-12-22T14:30:00'), volume: 1, total: 100 }, false],
        ['沒有累計量', 'STK', '2026-12-21T13:30:00', { time: t('2026-12-22T10:00:00') }, false],
        ['指數開盤很久了', 'IND', '2026-12-21T13:30:00', { time: t('2026-12-22T09:10:00') }, true],
        ['指數剛開盤', 'IND', '2026-12-21T13:30:00', { time: t('2026-12-22T09:03:00') }, false],
    ] as const)('%s', (_n, kind, last, quote, expected) => {
        expect(h.sessionHistoryMissing(kind, t(last), quote)).toBe(expected);
    });
});

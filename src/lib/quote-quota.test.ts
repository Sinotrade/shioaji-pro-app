import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ usage: vi.fn(), base: 'http://fixture' }));
vi.mock('./api', () => ({ apiGet: m.usage }));
vi.mock('./runtime', () => ({ getApiBase: () => m.base }));
const usage = (remaining: number, limit = 100) => ({ connections: 1, bytes: Math.max(0, limit - remaining), limit_bytes: limit, remaining_bytes: remaining });
let q: typeof import('./quote-quota');
beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ now: new Date('2026-09-25T02:00:00Z') });
    m.usage.mockReset().mockResolvedValue(usage(0));
    q = await import('./quote-quota');
});
afterEach(() => { vi.useRealTimers(); });

describe('空的查詢結果先確認流量 (#650)', () => {
    it.each([
        ['用完', () => Promise.resolve(usage(0)), 'used'],
        ['還有', () => Promise.resolve(usage(60)), 'left'],
        ['沒有上限資料', () => Promise.resolve(usage(0, 0)), 'unknown'],
        ['查詢失敗', () => Promise.reject(new Error('503')), 'unknown'],
        ['格式不對', () => Promise.resolve({}), 'unknown'],
    ])('%s → %s', async (_n, answer, expected) => {
        m.usage.mockImplementation(answer);
        expect(await q.checkQuoteQuota()).toBe(expected);
    });
    it('流量端點沒有回應：10 秒後當查不到', async () => {
        m.usage.mockImplementation(() => new Promise(() => {}));
        const check = q.checkQuoteQuota();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await check).toBe('unknown');
    });
    it('有資料時不問流量；多個空結果共用一次', async () => {
        expect(await q.confirmEmpty(Promise.resolve([1]), q.noRows)).toEqual([1]);
        expect(m.usage).not.toHaveBeenCalled();
        const all = await Promise.allSettled([1, 2, 3].map(() => q.confirmEmpty(Promise.resolve([]), q.noRows)));
        expect(all.every(r => r.status === 'rejected' && q.quotaMessage(r.reason) === q.QUOTA_USED_TEXT)).toBe(true);
        expect(m.usage).toHaveBeenCalledTimes(1);
    });
});

describe('08:00 重置 (#650)', () => {
    it('重置時間是台北 08:00；剛過 08:00 仍算當天', () => {
        const at = (s: string) => new Date(q.nextQuotaReset(Date.parse(s))).toISOString();
        expect(at('2026-09-25T02:00:00Z')).toBe('2026-09-26T00:00:00.000Z');
        expect(at('2026-09-25T23:59:00Z')).toBe('2026-09-26T00:00:00.000Z');
        expect(at('2026-09-26T00:10:00Z')).toBe('2026-09-26T00:00:00.000Z');
        expect(at('2026-09-26T00:30:00Z')).toBe('2026-09-27T00:00:00.000Z');
    });
    it('08:00 前不查流量；歸零後各通知一次，取消的不通知', async () => {
        const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
        q.onQuotaReset(a);
        q.onQuotaReset(b)();
        q.onQuotaReset(c);
        await vi.advanceTimersByTimeAsync(Date.parse('2026-09-25T23:59:30Z') - Date.now());
        expect(m.usage).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5 * 60_000); // 還沒歸零
        expect(a).not.toHaveBeenCalled();
        m.usage.mockResolvedValue(usage(100));
        await vi.advanceTimersByTimeAsync(2 * 60_000);
        expect([a, b, c].map(f => f.mock.calls.length)).toEqual([1, 0, 1]);
        const asked = m.usage.mock.calls.length;
        await vi.advanceTimersByTimeAsync(3600_000);
        expect(m.usage).toHaveBeenCalledTimes(asked);
    });
    it('30 分鐘還沒歸零就等隔天，不整天追著問', async () => {
        const run = vi.fn();
        q.onQuotaReset(run);
        await vi.advanceTimersByTimeAsync(Date.parse('2026-09-26T12:00:00Z') - Date.now());
        expect(m.usage.mock.calls.length).toBeLessThan(35);
        m.usage.mockResolvedValue(usage(100));
        await vi.advanceTimersByTimeAsync(Date.parse('2026-09-27T00:03:00Z') - Date.now());
        expect(run).toHaveBeenCalledTimes(1);
    });
});

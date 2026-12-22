import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ usage: vi.fn(), base: 'http://fixture' }));
vi.mock('./api', () => ({ apiGet: m.usage }));
vi.mock('./runtime', () => ({ getApiBase: () => m.base }));
const usage = (remaining: number, limit = 100) => ({ connections: 1, bytes: limit - remaining, limit_bytes: limit, remaining_bytes: remaining });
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
        ['超過上限，剩餘是負的', () => Promise.resolve(usage(-30)), 'used'],
        ['還有', () => Promise.resolve(usage(60)), 'left'],
        ['沒有上限資料', () => Promise.resolve(usage(0, 0)), 'unknown'],
        ['查詢失敗', () => Promise.reject(new Error('503')), 'unknown'],
        ['格式不對', () => Promise.resolve({}), 'unknown'],
    ])('%s → %s', async (_n, answer, expected) => {
        m.usage.mockImplementation(answer);
        expect(await q.checkQuoteQuota()).toBe(expected);
    });
    it('「還有」過幾秒就重新問，空的結果不會用剛用完前的答案', async () => {
        m.usage.mockResolvedValue(usage(1));
        const ask = () => q.confirmEmpty(Promise.resolve([]), q.noRows);
        await Promise.all([ask(), ask()]);
        expect(m.usage).toHaveBeenCalledTimes(1);
        m.usage.mockResolvedValue(usage(-5));
        await vi.advanceTimersByTimeAsync(6_000);
        await expect(ask()).rejects.toThrow(q.quotaUsedText());
    });
    it('文字：恢復時刻已過就寫隔天的日期', () => {
        const at = (time: string) => q.quotaUsedText(Date.parse(`2026-12-22T${time}+08:00`));
        expect(at('07:59:59')).toBe('今日 API 查詢流量已用完（含委託、帳務查詢），08:00 恢復；即時推送不受影響');
        expect(at('08:00:00')).toBe('今日 API 查詢流量已用完（含委託、帳務查詢），12/23 08:00 恢復；即時推送不受影響');
        expect(at('23:59:59')).toBe(at('08:00:00')); // 過了午夜還留在畫面上也對
        expect(at('00:10:00')).toBe(at('07:59:59'));
        expect(q.quotaUsedText(Date.parse('2026-12-31T20:00:00+08:00'))).toContain('1/1 08:00');
        expect(q.quotaMessage(at('07:00:00'))).toBe(at('07:00:00'));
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
        expect(all.every(r => r.status === 'rejected' && q.quotaMessage(r.reason) === q.quotaUsedText())).toBe(true);
        expect(m.usage).toHaveBeenCalledTimes(1);
    });
});

describe('流量恢復 (#650)', () => {
    it('每 10 分鐘看一次流量；恢復後各通知一次，取消的不通知，之後不再問', async () => {
        const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
        q.onQuotaReset(a);
        q.onQuotaReset(b)();
        q.onQuotaReset(c);
        await vi.advanceTimersByTimeAsync(3600_000); // 還沒恢復
        expect(m.usage).toHaveBeenCalledTimes(6);
        expect(a).not.toHaveBeenCalled();
        m.usage.mockResolvedValue(usage(100));
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        expect([a, b, c].map(f => f.mock.calls.length)).toEqual([1, 0, 1]);
        await vi.advanceTimersByTimeAsync(3600_000);
        expect(m.usage).toHaveBeenCalledTimes(7);
    });
    it('恢復後有一次查不到流量：下一次照樣再看', async () => {
        const run = vi.fn();
        q.onQuotaReset(run);
        m.usage.mockRejectedValueOnce(new Error('503')).mockResolvedValue(usage(100));
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(run).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(run).toHaveBeenCalledOnce();
    });
    it('查不到流量不算恢復', async () => {
        const run = vi.fn();
        m.usage.mockRejectedValue(new Error('503'));
        q.onQuotaReset(run);
        await vi.advanceTimersByTimeAsync(3600_000);
        expect(run).not.toHaveBeenCalled();
    });
});

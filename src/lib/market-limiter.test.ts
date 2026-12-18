import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    COOLDOWN_MS,
    MAX_COOLDOWNS,
    MarketCancelled,
    getMarketLimiterState,
    isRateLimitError,
    kbarsCost,
    limitMarket,
    type MarketLimitOptions,
} from './market-limiter';

// 全部用假計時器與假請求函式：不碰伺服器，不會吃到真的額度
let sentAt: { id: string; at: number }[] = [];
const request = (id: string, opts?: MarketLimitOptions) =>
    limitMarket(async () => {
        sentAt.push({ id, at: Date.now() });
        return id;
    }, opts);
const ids = () => sentAt.map((s) => s.id);
const limited = () => Object.assign(new Error('429 Too Many Requests'), { status: 429 });

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    sentAt = [];
});
afterEach(() => vi.useRealTimers());

describe('發送速度', () => {
    it('每秒不超過 9 次，任意 5 秒不超過 45 次', async () => {
        const all = Array.from({ length: 120 }, (_, i) => request(`r${i}`));
        await vi.advanceTimersByTimeAsync(0);
        expect(sentAt).toHaveLength(9);
        await vi.advanceTimersByTimeAsync(60_000);
        await Promise.all(all);
        expect(sentAt).toHaveLength(120);
        for (const { at } of sentAt) {
            expect(sentAt.filter((s) => s.at >= at && s.at < at + 1_000).length).toBeLessThanOrEqual(9);
            expect(sentAt.filter((s) => s.at >= at && s.at < at + 5_000).length).toBeLessThanOrEqual(45);
        }
    });

    it('台股 90 天的 kbars 算 3 次額度', async () => {
        expect(kbarsCost('2026-01-01', '2026-03-31')).toBe(3);
        expect(kbarsCost('2026-01-01', '2026-01-30')).toBe(1);
        expect(kbarsCost('2026-01-01', '2026-01-31')).toBe(2);
        for (let i = 0; i < 4; i++) void request(`r${i}`, { cost: 3 });
        await vi.advanceTimersByTimeAsync(0);
        expect(sentAt).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(sentAt).toHaveLength(4);
        expect(getMarketLimiterState()).toMatchObject({ requests: 4, units: 12 });
    });
});

describe('超限冷卻', () => {
    it('認得 429、操作異常、1分鐘', () => {
        expect(isRateLimitError(limited())).toBe(true);
        expect(isRateLimitError(new Error('操作異常'))).toBe(true);
        expect(isRateLimitError(new Error('請1分鐘後再重新登入'))).toBe(true);
        expect(isRateLimitError(new Error('400 Bad Request'))).toBe(false);
        expect(isRateLimitError(new Error('503 Service Unavailable'))).toBe(false);
    });

    it('冷卻 60 秒後自動續傳，期間其他請求也不送', async () => {
        const run = vi.fn().mockRejectedValueOnce(limited()).mockResolvedValue('ok');
        const first = limitMarket(run);
        await vi.advanceTimersByTimeAsync(0);
        expect(getMarketLimiterState().cooldownUntil).toBe(COOLDOWN_MS);
        const second = request('later');
        await vi.advanceTimersByTimeAsync(COOLDOWN_MS - 1);
        expect(run).toHaveBeenCalledTimes(1);
        expect(sentAt).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        await expect(first).resolves.toBe('ok');
        await expect(second).resolves.toBe('later');
        expect(getMarketLimiterState().cooldownUntil).toBe(0);
    });

    it(`連續 ${MAX_COOLDOWNS} 次冷卻後仍失敗就把錯誤交回呼叫端`, async () => {
        const run = vi.fn().mockRejectedValue(limited());
        const result = expect(limitMarket(run)).rejects.toThrow('429');
        await vi.advanceTimersByTimeAsync(COOLDOWN_MS * MAX_COOLDOWNS);
        await result;
        expect(run).toHaveBeenCalledTimes(MAX_COOLDOWNS + 1);
        await vi.advanceTimersByTimeAsync(COOLDOWN_MS * 3);
        expect(run).toHaveBeenCalledTimes(MAX_COOLDOWNS + 1);
    });

    it('同一批同時被擋只算一次冷卻', async () => {
        const runs = Array.from({ length: 5 }, () => vi.fn().mockRejectedValueOnce(limited()).mockResolvedValue('ok'));
        const all = Promise.all(runs.map((run) => limitMarket(run)));
        await vi.advanceTimersByTimeAsync(COOLDOWN_MS);
        await expect(all).resolves.toEqual(Array(5).fill('ok'));
    });

    it('400 不重試、不冷卻', async () => {
        const run = vi.fn().mockRejectedValue(new Error('400 Bad Request'));
        await expect(limitMarket(run)).rejects.toThrow('400');
        expect(run).toHaveBeenCalledTimes(1);
        expect(getMarketLimiterState().cooldownUntil).toBe(0);
    });
});

describe('排隊', () => {
    const fill = () => Array.from({ length: 9 }, (_, i) => void request(`fill${i}`));

    it('相同 key 的請求合併成一次', async () => {
        const run = vi.fn().mockResolvedValue('data');
        const a = limitMarket(run, { key: 'k' });
        const b = limitMarket(run, { key: 'k' });
        await expect(Promise.all([a, b])).resolves.toEqual(['data', 'data']);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('取消排隊中的舊請求；合併的另一方還在等時不取消', async () => {
        fill();
        const old = new AbortController();
        const gone = expect(request('old', { signal: old.signal })).rejects.toBeInstanceOf(MarketCancelled);
        const mine = new AbortController();
        const kept = request('shared', { key: 's', signal: mine.signal });
        void request('shared', { key: 's', signal: new AbortController().signal });
        old.abort();
        mine.abort();
        await vi.advanceTimersByTimeAsync(5_000);
        await gone;
        await expect(kept).resolves.toBe('shared');
        expect(ids()).not.toContain('old');
    });

    it('使用者正在看的圖表先送，背景走勢圖排後', async () => {
        fill();
        void request('background', { priority: 'background' });
        void request('normal');
        void request('chart', { priority: 'chart' });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(ids().slice(9)).toEqual(['chart', 'normal', 'background']);
    });
});

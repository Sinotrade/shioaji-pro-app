import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiPost = vi.hoisted(() => vi.fn());
vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), apiPost }));

import { COOLDOWN_MS, MAX_COOLDOWNS, getMarketLimiterState } from './market-limiter';
import { fetchHistoryTicks, fetchKbars } from './shioaji';
import type { ContractBase } from './types/contract';

const stock = { security_type: 'STK', exchange: 'TSE', code: '2330' } as ContractBase;

beforeEach(() => {
    vi.useFakeTimers();
    apiPost.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('行情出口經過限流器', () => {
    it('kbars 400 只送一次', async () => {
        apiPost.mockRejectedValue(new Error('400 Bad Request'));
        await expect(fetchKbars(stock, '2026-01-01', '2026-01-02')).rejects.toThrow('400');
        expect(apiPost).toHaveBeenCalledTimes(1);
    });

    it('kbars 5xx 退避重試，每次都算額度', async () => {
        apiPost.mockRejectedValueOnce(new Error('502 Bad Gateway')).mockResolvedValue({});
        const result = fetchKbars(stock, '2026-01-01', '2026-03-31');
        await vi.advanceTimersByTimeAsync(2_000);
        await result;
        expect(getMarketLimiterState()).toMatchObject({ requests: 2, units: 6 });
    });

    it('額度用盡後不再走 5xx 的退避重試', async () => {
        apiPost.mockRejectedValue(new Error('503 操作異常'));
        const result = expect(fetchKbars(stock, '2026-01-01', '2026-01-02')).rejects.toThrow('操作異常');
        await vi.advanceTimersByTimeAsync(COOLDOWN_MS * MAX_COOLDOWNS + 30_000);
        await result;
        expect(apiPost).toHaveBeenCalledTimes(MAX_COOLDOWNS + 1);
    });

    it('同時的相同 ticks 查詢只送一次', async () => {
        apiPost.mockResolvedValue({ datetime: [] });
        await Promise.all([fetchHistoryTicks(stock, '2026-01-02'), fetchHistoryTicks(stock, '2026-01-02')]);
        expect(apiPost).toHaveBeenCalledTimes(1);
    });

    it('upstream returned no 同一段最多送 3 次', async () => {
        apiPost.mockRejectedValue(new Error('500 upstream returned no data'));
        const result = expect(fetchKbars(stock, '2026-01-01', '2026-01-02')).rejects.toThrow('upstream returned no');
        await vi.advanceTimersByTimeAsync(60_000);
        await result;
        expect(apiPost).toHaveBeenCalledTimes(3);
    });

    it('upstream returned no 重送成功就照常回傳', async () => {
        apiPost.mockRejectedValueOnce(new Error('400 upstream returned no response')).mockResolvedValue({ datetime: [] });
        const result = fetchKbars(stock, '2026-01-01', '2026-01-02');
        await vi.advanceTimersByTimeAsync(2_000);
        await expect(result).resolves.toEqual({ datetime: [] });
    });
});

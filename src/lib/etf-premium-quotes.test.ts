// @vitest-environment happy-dom
// ETF 折溢價排行的快照：所有面板共用一份、盤中每分鐘一次、收盤後讀最後一次就停、休市與流量用完時不讀、
// 部分讀不到時留著讀到的、記下沒調整過的收盤價給昨日溢價用
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractBase } from './types/contract';
import type { Snapshot } from './types/market';

const m = vi.hoisted(() => ({ snapshots: vi.fn(), quota: 'left' as 'left' | 'used' | 'unknown' }));
vi.mock('./shioaji', () => ({ fetchSnapshots: m.snapshots }));
// 空的快照要問流量：這裡直接用 m.quota 當答案，不打 API
vi.mock('./quote-quota', async (importOriginal) => {
    const real = await importOriginal<typeof import('./quote-quota')>();
    return {
        ...real,
        confirmEmpty: async <T>(answer: Promise<T>, isEmpty: (value: T) => boolean): Promise<T> => {
            const value = await answer;
            if (!isEmpty(value) || m.quota === 'left') return value;
            throw new real.EmptyAnswerError(m.quota);
        },
    };
});

import { buildViews, type EtfPremRow } from './etf-premium';
import { ETF_QUOTE_REFRESH_MS, loadEtfQuotes, quotesDue, resetEtfQuotesCache } from './etf-premium-quotes';

const tw = (at: string) => Date.parse(`${at}+08:00`);
const contract = (code: string): ContractBase => ({ code, exchange: 'TSE', security_type: 'STK', target_code: null });
const snap = (code: string, over: Partial<Snapshot> = {}) =>
    ({ code, exchange: 'TSE', datetime: '2026-12-24 10:00:00', close: 20, change_price: 0, change_rate: 0, total_amount: 1e8, ...over }) as Snapshot;
const every = (over: Partial<Snapshot> = {}) => async (contracts: ContractBase[]) => contracts.map((c) => snap(c.code, over));
const listOf = (n: number) => Array.from({ length: n }, (_, i) => contract(`E${String(i).padStart(4, '0')}`));

beforeEach(() => {
    vi.useFakeTimers();
    m.quota = 'left';
    m.snapshots.mockReset().mockImplementation(every());
});
afterEach(() => {
    resetEtfQuotesCache();
    localStorage.clear();
    vi.useRealTimers();
});

describe('ETF 折溢價排行的快照', () => {
    it('什麼時候要讀（quotesDue）：盤中每分鐘；收盤後讀最後一次就停到下一個交易日；週末、平日休市、流量用完不讀', () => {
        const last = (at: string, over: { tradedToday?: boolean; blocked?: boolean } = {}) =>
            ({ startedAt: tw(at), tradedToday: true, blocked: false, ...over });
        expect(quotesDue(null, tw('2026-12-24T17:00:00'))).toBe(true);
        expect(quotesDue(last('2026-12-24T10:00:00'), tw('2026-12-24T10:00:30'))).toBe(false);
        expect(quotesDue(last('2026-12-24T10:00:00'), tw('2026-12-24T10:01:00'))).toBe(true);
        // 收盤：13:35 前讀過的再讀最後一次（收盤價、全日成交值），之後不讀
        expect(quotesDue(last('2026-12-24T13:34:20'), tw('2026-12-24T13:35:20'))).toBe(true);
        expect(quotesDue(last('2026-12-24T13:35:20'), tw('2026-12-24T13:36:20'))).toBe(false);
        expect(quotesDue(last('2026-12-24T13:35:20'), tw('2026-12-24T23:00:00'))).toBe(false);
        expect(quotesDue(last('2026-12-24T13:35:20'), tw('2026-12-25T08:59:00'))).toBe(false);
        expect(quotesDue(last('2026-12-24T13:35:20'), tw('2026-12-25T09:00:00'))).toBe(true);
        // 週末：週五收盤後讀過就不讀，週一開盤再讀；週末才打開的，讀一次之後不讀
        expect(quotesDue(last('2026-12-25T14:00:00'), tw('2026-12-26T10:00:00'))).toBe(false);
        expect(quotesDue(last('2026-12-26T10:00:00'), tw('2026-12-27T15:00:00'))).toBe(false);
        expect(quotesDue(last('2026-12-25T14:00:00'), tw('2026-12-28T09:00:00'))).toBe(true);
        // 平日休市：09:10 後讀到的都不是當天成交的，當天不再讀；09:10 前的還不算
        expect(quotesDue(last('2026-12-24T09:10:30', { tradedToday: false }), tw('2026-12-24T09:11:30'))).toBe(false);
        expect(quotesDue(last('2026-12-24T09:05:00', { tradedToday: false }), tw('2026-12-24T09:06:00'))).toBe(true);
        // 流量用完：恢復前不讀
        expect(quotesDue(last('2026-12-24T10:00:00', { blocked: true }), tw('2026-12-24T10:05:00'))).toBe(false);
    });

    it('所有面板共用一份：三個面板同時問只讀一次（250 檔分兩批）；每分鐘一直問，盤中每分鐘讀、收盤後讀最後一次就停', async () => {
        vi.setSystemTime(tw('2026-12-24T13:32:30'));
        const list = listOf(250);
        // 第三個面板的清單順序不同，還是同一份
        await Promise.all([loadEtfQuotes(list), loadEtfQuotes(list), loadEtfQuotes([...list].reverse())]);
        expect(m.snapshots).toHaveBeenCalledTimes(2);
        expect(m.snapshots.mock.calls.map(([batch]) => (batch as ContractBase[]).length)).toEqual([200, 50]);

        const ask = () => {
            for (let panel = 0; panel < 3; panel++) void loadEtfQuotes(list);
        };
        const timer = setInterval(ask, ETF_QUOTE_REFRESH_MS);
        await vi.advanceTimersByTimeAsync(3.5 * 3600_000); // 問到 17:02:30
        clearInterval(timer);
        // 13:33:30、13:34:30 盤中各一次，13:35:30 收盤後最後一次，之後不讀：共 4 次、每次兩批
        expect(m.snapshots).toHaveBeenCalledTimes(8);
    });

    it('記下沒調整過的收盤價：隔天參考價對得上才算昨日溢價，除息日不算；重新開 App 也記得（localStorage）', async () => {
        const list = [contract('A'), contract('B')];
        // 12/23 收盤後讀：記下 A、B 的收盤價 20
        vi.setSystemTime(tw('2026-12-23T14:00:00'));
        m.snapshots.mockImplementation(every({ datetime: '2026-12-23 13:30:00', close: 20 }));
        await loadEtfQuotes(list);
        resetEtfQuotesCache(); // 像重新開 App：記憶體裡的清掉，localStorage 還在

        // 12/24 盤中：A 一般（參考價 20）；B 除息 0.5（參考價 19.5）
        vi.setSystemTime(tw('2026-12-24T10:00:00'));
        m.snapshots.mockImplementation(async () => [
            snap('A', { datetime: '2026-12-24 10:00:00', close: 20.1, change_price: 0.1 }),
            snap('B', { datetime: '2026-12-24 10:00:00', close: 19.6, change_price: 0.1 }),
        ]);
        const { quotes } = await loadEtfQuotes(list);
        expect(quotes.get('A')).toMatchObject({ day: '2026-12-24', prevClose: 20 });
        const rows: EtfPremRow[] = ['A', 'B'].map((code) => ({
            code, name: code, price: 20.1, nav: 20, prem: 0.5, prevNav: code === 'A' ? 19.8 : 20, date: '2026-12-24', time: '10:00:00',
        }));
        const views = buildViews(rows, new Map(), quotes, tw('2026-12-24T10:00:00'));
        expect(views[0]!.yPrem).toBeCloseTo((20 / 19.8 - 1) * 100, 6);
        expect(views[1]!.yPrem).toBeNull();

        // 12/24 收盤後：記下當天的收盤價，前一天的留著給當天的列用
        vi.setSystemTime(tw('2026-12-24T14:00:00'));
        m.snapshots.mockImplementation(async () => [
            snap('A', { datetime: '2026-12-24 13:30:00', close: 20.3, change_price: 0.3 }),
            snap('B', { datetime: '2026-12-24 13:30:00', close: 19.7, change_price: 0.2 }),
        ]);
        const after = await loadEtfQuotes(list);
        expect(after.quotes.get('A')).toMatchObject({ day: '2026-12-24', prevClose: 20 });
        expect(JSON.parse(localStorage.getItem('sj-pro-etfprem-closes-v1')!)).toEqual({
            A: [['2026-12-24', 20.3], ['2026-12-23', 20]],
            B: [['2026-12-24', 19.7], ['2026-12-23', 20]],
        });
    });

    it('盤中讀到的收盤價不記（還會變）；今天還沒成交、快照是前一天的才記', async () => {
        vi.setSystemTime(tw('2026-12-24T10:00:00'));
        m.snapshots.mockImplementation(async () => [
            snap('A', { datetime: '2026-12-24 10:00:00', close: 20.1 }),
            snap('B', { datetime: '2026-12-23 13:30:00', close: 30 }),
        ]);
        await loadEtfQuotes([contract('A'), contract('B')]);
        expect(JSON.parse(localStorage.getItem('sj-pro-etfprem-closes-v1')!)).toEqual({ B: [['2026-12-23', 30]] });
    });

    it('流量用完（快照回空的）：寫出何時恢復，恢復前不讀，force（流量恢復、重試）才讀', async () => {
        vi.setSystemTime(tw('2026-12-24T10:00:00'));
        m.quota = 'used';
        m.snapshots.mockResolvedValue([]);
        const list = [contract('A')];
        const first = await loadEtfQuotes(list);
        expect(first.error).toContain('今日 API 查詢流量已用完');
        expect(first.quotes.size).toBe(0);

        vi.setSystemTime(tw('2026-12-24T10:05:00'));
        await loadEtfQuotes(list);
        expect(m.snapshots).toHaveBeenCalledTimes(1);

        m.quota = 'left';
        m.snapshots.mockImplementation(every());
        const forced = await loadEtfQuotes(list, undefined, true);
        expect(m.snapshots).toHaveBeenCalledTimes(2);
        expect(forced.error).toBeUndefined();
        expect(forced.quotes.get('A')).toMatchObject({ amount: 1e8 });
    });

    it('一批讀不到：留著讀到的那批，寫「暫時讀不到」，下一分鐘再試', async () => {
        vi.setSystemTime(tw('2026-12-24T10:00:00'));
        const list = listOf(250);
        m.snapshots.mockImplementation(async (batch: ContractBase[]) => {
            if (batch.length === 50) throw new Error('503 Service Unavailable');
            return batch.map((c) => snap(c.code));
        });
        const partial = await loadEtfQuotes(list);
        expect(partial.error).toBe('成交值暫時讀不到');
        expect(partial.quotes.size).toBe(200);

        vi.setSystemTime(tw('2026-12-24T10:01:00'));
        m.snapshots.mockImplementation(every());
        const next = await loadEtfQuotes(list);
        expect(next.error).toBeUndefined();
        expect(next.quotes.size).toBe(250);
    });
});

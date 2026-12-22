// 處置名單 → 權證的分盤集合競價規則（權證的商品資料沒有撮合間隔）。不送任何委託。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractBase } from './types/contract';

const m = vi.hoisted(() => ({ get: vi.fn(), snapshots: vi.fn(), warrants: vi.fn(), resolve: vi.fn() }));
vi.mock('./api', () => ({ apiGet: m.get }));
vi.mock('./shioaji', () => ({ fetchSnapshots: m.snapshots, fetchWarrants: m.warrants, resolveContract: m.resolve }));
vi.mock('./stream', () => ({ getLiveQuote: () => ({}) }));
vi.mock('./contracts-cache', () => ({ primeContract: vi.fn() }));

import { marketStyleText, matchIntervalMin, noLimitOrderProblem, refusesMarket } from './no-limit';
import { noLimitOrderType, readNoLimitPrice } from './no-limit-price';
import { loadPunishList, punishIntervalMin, resetPunishListForTest, startPunishList } from './punish-list';
import { CONTRACT_WAIT_MS, todaysContract } from './todays-contract';

// 12/22 實際回應的形狀；711809 改成明天才開始、729186 改成今天是最後一天
const LIST = {
    code: ['059664', '1795', '729186', '711809', '05966F'],
    start_date: ['2026-12-21', '2026-12-18', '2026-12-17', '2026-12-23', '2026-12-21'],
    end_date: ['2026-12-28', '2026-12-24', '2026-12-22', '2026-12-29', '2026-12-28'],
    interval: ['2分鐘', '2分鐘', '5分鐘', '2分鐘', '2分鐘'],
};
/** 只用代號查到的權證：沒有漲跌停、沒有標的 */
const byCode = (code: string, over: object = {}) => ({ code, security_type: 'WRT', exchange: 'TSE', limit_up: 0, limit_down: 0, reference: 0, update_date: '', ...over }) as unknown as ContractBase & { reference: number };
const full = byCode('059664', { limit_up: 1.5, limit_down: 0.5, reference: 1, update_date: '2026-12-22', underlying_code: '2330' });
const at = (t: string) => vi.setSystemTime(new Date(`${t}+08:00`));

beforeEach(() => {
    vi.useFakeTimers();
    at('2026-12-22T10:00:00');
    resetPunishListForTest();
    m.get.mockReset().mockResolvedValue(LIST);
    m.snapshots.mockReset().mockResolvedValue([{ code: '059664', datetime: '2026-12-22 10:00:00', buy_price: 0.98, sell_price: 1, close: 1 }]);
    m.warrants.mockReset();
    m.resolve.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

describe('名單', () => {
    it('起訖日包含今天才算（首日、末日都算）；跨日就變', async () => {
        await loadPunishList();
        expect(['059664', '729186', '711809', '030001'].map(punishIntervalMin)).toEqual([2, 5, null, null]);
        at('2026-12-23T00:00:01');
        expect(['059664', '729186', '711809'].map(punishIntervalMin)).toEqual([2, null, 2]);
    });
    it('一天讀一次、同時要的共用一個請求；換日再讀', async () => {
        await Promise.all([loadPunishList(), loadPunishList()]);
        await loadPunishList();
        expect(m.get).toHaveBeenCalledTimes(1);
        at('2026-12-23T08:00:00');
        await loadPunishList();
        expect(m.get).toHaveBeenCalledTimes(2);
    });
    it('午夜讀到的可能還是昨天的名單：08:00 後再讀一次，補上今天才開始的', async () => {
        const tomorrow = { code: ['711809'], start_date: ['2026-12-23'], end_date: ['2026-12-29'], interval: ['2分鐘'] };
        vi.stubGlobal('window', new EventTarget());
        const stop = startPunishList();
        await vi.advanceTimersByTimeAsync(0);
        m.get.mockResolvedValue({ code: ['059664'], start_date: ['2026-12-21'], end_date: ['2026-12-28'], interval: ['2分鐘'] });
        await vi.advanceTimersByTimeAsync(14 * 60 * 60_000 + 1000);
        expect(m.get).toHaveBeenCalledTimes(2);
        expect(['059664', '711809'].map(punishIntervalMin)).toEqual([2, null]);
        m.get.mockResolvedValue(tomorrow);
        await vi.advanceTimersByTimeAsync(8 * 60 * 60_000);
        expect(m.get).toHaveBeenCalledTimes(3);
        expect(punishIntervalMin('711809')).toBe(2);
        stop();
        vi.unstubAllGlobals();
    });
    it('08:00 的計時器沒響（電腦睡著）：第一筆單送出前補讀', async () => {
        at('2026-12-23T00:00:01');
        m.get.mockResolvedValueOnce({ code: ['1795'], start_date: [], end_date: [], interval: [] });
        await loadPunishList();
        at('2026-12-23T09:30:00');
        await todaysContract(byCode('711809'));
        expect(m.get).toHaveBeenCalledTimes(2);
        expect(punishIntervalMin('711809')).toBe(2);
    });
    it.each([['空的', { code: [] }], ['格式不對', {}]])('%s：算讀不到，不記成今天的，之後會再讀', async (_l, body) => {
        m.get.mockResolvedValueOnce(body);
        await expect(loadPunishList()).rejects.toThrow();
        expect(refusesMarket(full)).toBe(false);
        await vi.advanceTimersByTimeAsync(6_000);
        await loadPunishList();
        expect(refusesMarket(full)).toBe(true);
    });
    it('啟動時讀，失敗隔一段時間再試，成功後不再讀；換日再讀', async () => {
        m.get.mockRejectedValueOnce(new Error('offline'));
        vi.stubGlobal('window', new EventTarget());
        const stop = startPunishList();
        await vi.advanceTimersByTimeAsync(9_000);
        expect(m.get).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(punishIntervalMin('059664')).toBe(2);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(m.get).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(14 * 60 * 60_000);
        expect(m.get).toHaveBeenCalledTimes(3);
        stop();
        vi.unstubAllGlobals();
    });
});

describe('處置中的權證', () => {
    it('和分盤的股票同一套規則：不收市價、IOC、FOK，只收限價 ROD', async () => {
        await loadPunishList();
        expect(matchIntervalMin(full)).toBe(2);
        expect(marketStyleText(full)).toContain('約每 2 分鐘');
        expect(noLimitOrderProblem(full, { price_type: 'MKT', order_type: 'ROD' })).toContain('分盤集合競價');
        expect(noLimitOrderProblem(full, { price_type: 'LMT', price: 1, order_type: 'IOC' })).toContain('分盤集合競價');
        expect(noLimitOrderProblem(full, { price_type: 'LMT', price: 1, order_type: 'ROD' })).toBeNull();
        expect(await readNoLimitPrice(full, 'Sell')).toEqual({ price: 0.5, from: 'limit' });
        expect(noLimitOrderType(full)).toBe('ROD');
        expect(m.snapshots).not.toHaveBeenCalled();
    });
    it('名單只給權證用：股票照商品資料，不在名單的權證照舊', async () => {
        await loadPunishList();
        expect(matchIntervalMin({ code: '1795', security_type: 'STK', disposition_match_interval_min: 0 })).toBeNull();
        expect(matchIntervalMin({ code: '030001', security_type: 'WRT' })).toBeNull();
    });
    it('查不到漲跌停價（只用代號查到）：用報價定價，不是不送', async () => {
        await loadPunishList();
        const p = await readNoLimitPrice(byCode('059664'), 'Sell', undefined, 1);
        // 對手價 0.98 再讓 10%：下一次撮合是幾分鐘後，單一價格成交
        expect(p.price).toBe(0.88);
        m.snapshots.mockResolvedValue([]);
        await expect(readNoLimitPrice(byCode('059664'), 'Sell')).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('分盤集合競價') });
    });
    it('漲跌停是 99999.95 的權證：不拿它當價格；外國標的（F／Q）不送並說明', async () => {
        await loadPunishList();
        const p = await readNoLimitPrice(byCode('059664', { limit_up: 99999.95, limit_down: 0.01, reference: 1 }), 'Buy');
        expect(p.price).toBeLessThan(2);
        await expect(readNoLimitPrice(byCode('05966F', { limit_up: 99999.95, limit_down: 0.01 }), 'Sell')).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('外國標的') });
    });
});

describe('送單前（todaysContract）', () => {
    it('先等到名單；處置中的權證補上今天的漲跌停價', async () => {
        const old = { ...full, update_date: '2026-12-21', limit_down: 0.8 } as ContractBase;
        m.warrants.mockResolvedValue([{ ...full }]);
        expect(await todaysContract(old)).toMatchObject({ limit_down: 0.5, update_date: '2026-12-22' });
        expect(m.warrants).toHaveBeenCalledWith('2330', { code: '059664' });
        m.warrants.mockClear();
        expect(await todaysContract(full)).toBe(full);
        expect(m.warrants).not.toHaveBeenCalled();
    });
    it('補不到今天的漲跌停價：不用昨天的，改用報價定價', async () => {
        const old = { ...full, update_date: '2026-12-21', limit_down: 0.8 } as ContractBase;
        for (const c of [old, { ...old, underlying_code: undefined } as ContractBase]) {
            m.warrants.mockRejectedValue(new Error('offline'));
            await vi.advanceTimersByTimeAsync(10_000);
            const c2 = await todaysContract(c);
            expect(c2).toMatchObject({ limit_up: 0, limit_down: 0 });
            expect((await readNoLimitPrice(c2, 'Sell')).from).toBe('opposite');
        }
    });
    it('名單讀不到或太慢：最多等一次，照原本的送', async () => {
        m.get.mockReturnValue(new Promise(() => undefined));
        const w = todaysContract(full);
        await vi.advanceTimersByTimeAsync(CONTRACT_WAIT_MS);
        expect(await w).toBe(full);
        const again = todaysContract(full);
        await vi.advanceTimersByTimeAsync(0);
        expect(await again).toBe(full);
        expect(m.get).toHaveBeenCalledTimes(1);
        expect(refusesMarket(full)).toBe(false);
    });
    it('不在名單的權證與股票都不多讀', async () => {
        const w = byCode('030001', { underlying_code: '2330' });
        expect(await todaysContract(w)).toBe(w);
        const s = { code: '2330', security_type: 'STK', exchange: 'TSE', update_date: '2026-12-22' } as unknown as ContractBase;
        m.get.mockClear();
        expect(await todaysContract(s)).toBe(s);
        expect(m.get).not.toHaveBeenCalled();
        expect(m.warrants).not.toHaveBeenCalled();
    });
});

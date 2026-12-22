import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractInfo, SecurityType } from './types/contract';

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), alias: vi.fn(), bands: vi.fn() }));
vi.mock('./shioaji', () => ({ resolveContract: mocks.resolve }));
vi.mock('./stream', () => ({ registerCodeAlias: mocks.alias }));
vi.mock('./tick-bands', () => ({ prefetchTickBands: mocks.bands }));
let view: ReactTestRenderer | undefined;

function contract(code: string, type: SecurityType, patch: Partial<ContractInfo> = {}): ContractInfo {
    return {
        code, name: `${type} 測試商品`, security_type: type, exchange: type === 'IND' ? 'OTC' : type === 'FUT' ? 'TAIFEX' : 'TSE',
        target_code: null, currency: 'TWD', reference: 100, limit_up: 110, limit_down: 90, day_trade: '', update_date: '',
        category: '', margin_trading_balance: 0, short_selling_balance: 0, ...patch,
    };
}

beforeEach(() => {
    vi.resetModules();
    mocks.resolve.mockReset();
    mocks.alias.mockReset();
    mocks.bands.mockReset();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => {
    act(() => view?.unmount());
    view = undefined;
    vi.unstubAllGlobals();
});

describe('商品快取型別隔離', () => {
    it('Gemini F02 複核：同碼混合刷新部分失敗保留有效值，重試只更新正確型別', async () => {
        const api = await import('./contracts-cache');
        const stock = contract('SHARED', 'STK');
        const index = contract('SHARED', 'IND');
        const newStock = contract('SHARED', 'STK', { reference: 120 });
        const newIndex = contract('SHARED', 'IND', { reference: 200 });
        api.primeContract(stock);
        api.primeContract(index);
        mocks.resolve.mockImplementation(async (_code: string, type: SecurityType) => {
            if (type === 'STK') throw new Error('Synthetic 503 stock');
            return newIndex;
        });
        await api.refreshCachedContracts();
        expect(api.getCachedContract('SHARED')).toBe(newIndex);
        expect(await api.ensureContract('SHARED', 'STK')).toBe(stock);
        expect(await api.ensureContract('SHARED', 'IND')).toBe(newIndex);
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
        mocks.resolve.mockResolvedValue(newStock);
        await api.refreshCachedContracts('STK');
        expect(await api.ensureContract('SHARED', 'STK')).toBe(newStock);
        expect(await api.ensureContract('SHARED', 'IND')).toBe(newIndex);
        expect(api.getCachedContract('SHARED')).toBe(newIndex);
        expect(mocks.resolve).toHaveBeenCalledTimes(3);
    });

    it('同碼不同型別不誤命中，typed 命中也不切換 code-only 顯示身分', async () => {
        const api = await import('./contracts-cache');
        const stock = contract('SHARED', 'STK');
        const future = contract('SHARED', 'FUT');
        api.primeContract(stock);
        mocks.resolve.mockResolvedValue(future);
        expect(await api.ensureContract('SHARED', 'FUT')).toBe(future);
        expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith('SHARED', 'FUT');
        expect(await api.ensureContract('SHARED', 'STK')).toBe(stock);
        expect(api.getCachedContract('SHARED')).toBe(future);
        expect(await api.ensureContract('SHARED')).toBe(future);
        expect(mocks.resolve).toHaveBeenCalledTimes(1);
    });

    it('同型別 pending 去重，不同型別並行並各自保留快取', async () => {
        const api = await import('./contracts-cache');
        const stock = contract('SHARED', 'STK');
        const future = contract('SHARED', 'FUT');
        const complete = new Map<SecurityType, (value: ContractInfo) => void>();
        mocks.resolve.mockImplementation((_code: string, type: SecurityType) => new Promise((resolve) => { complete.set(type, resolve); }));
        const stock1 = api.ensureContract('SHARED', 'STK');
        const stock2 = api.ensureContract('SHARED', 'STK');
        const futures = api.ensureContract('SHARED', 'FUT');
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
        complete.get('FUT')!(future);
        expect(await futures).toBe(future);
        complete.get('STK')!(stock);
        expect(await stock1).toBe(stock);
        expect(await stock2).toBe(stock);
        expect(await api.ensureContract('SHARED', 'FUT')).toBe(future);
        expect(await api.ensureContract('SHARED', 'STK')).toBe(stock);
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
    });

    it.each([true, false])('AUTO 與 typed pending 不混用，AUTO 先完成：%s', async (autoFirst) => {
        const api = await import('./contracts-cache');
        const stock = contract('SHARED', 'STK');
        const index = contract('SHARED', 'IND');
        const complete = new Map<string, (value: ContractInfo) => void>();
        mocks.resolve.mockImplementation((_code: string, type?: SecurityType) => new Promise((resolve) => { complete.set(type ?? 'AUTO', resolve); }));
        const auto = api.ensureContract('SHARED');
        const typed = api.ensureContract('SHARED', 'IND');
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
        if (autoFirst) {
            complete.get('AUTO')!(stock);
            expect(await auto).toBe(stock);
            complete.get('IND')!(index);
        } else {
            complete.get('IND')!(index);
            expect(await typed).toBe(index);
            complete.get('AUTO')!(stock);
        }
        expect(await auto).toBe(stock);
        expect(await typed).toBe(index);
        expect(await api.ensureContract('SHARED', 'IND')).toBe(index);
        expect(await api.ensureContract('SHARED', 'STK')).toBe(stock);
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
        expect(api.getCachedContract('SHARED')).toBe(autoFirst ? index : stock);
    });

    it('typed 查詢回錯型別不污染快取，pending 清理後可重試', async () => {
        const api = await import('./contracts-cache');
        const stock = contract('SHARED', 'STK');
        const index = contract('SHARED', 'IND');
        api.primeContract(stock);
        mocks.resolve.mockResolvedValueOnce(stock).mockResolvedValueOnce(index);
        await expect(api.ensureContract('SHARED', 'IND')).rejects.toThrow('型別不是 IND');
        expect(api.getCachedContract('SHARED')).toBe(stock);
        expect(await api.ensureContract('SHARED', 'IND')).toBe(index);
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
    });

    it('typed 請求失敗後重試，不影響其他型別的既有快取', async () => {
        const api = await import('./contracts-cache');
        const stock = contract('SHARED', 'STK');
        const future = contract('SHARED', 'FUT');
        api.primeContract(stock);
        mocks.resolve.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(future);
        await expect(api.ensureContract('SHARED', 'FUT')).rejects.toThrow('503');
        expect(await api.ensureContract('SHARED', 'STK')).toBe(stock);
        expect(await api.ensureContract('SHARED', 'FUT')).toBe(future);
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
    });

    it('型別刷新不把 code-only 顯示從另一型別換走，但 typed 仍取得新資料', async () => {
        const api = await import('./contracts-cache');
        const stock = contract('SHARED', 'STK');
        const index = contract('SHARED', 'IND');
        const refreshed = contract('SHARED', 'STK', { reference: 120 });
        api.primeContract(stock);
        api.primeContract(index);
        mocks.resolve.mockResolvedValue(refreshed);
        await api.refreshCachedContracts('STK');
        expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith('SHARED', 'STK');
        expect(api.getCachedContract('SHARED')).toBe(index);
        expect(await api.ensureContract('SHARED', 'STK')).toBe(refreshed);
        expect(await api.ensureContract('SHARED', 'IND')).toBe(index);
        expect(mocks.resolve).toHaveBeenCalledTimes(1);
    });

    it('原始代碼與標準代碼的 typed 別名均會刷新，失敗不覆蓋舊值', async () => {
        const api = await import('./contracts-cache');
        const index = contract('IX0043', 'IND');
        const refreshed = contract('IX0043', 'IND', { reference: 200 });
        mocks.resolve.mockResolvedValueOnce(index).mockResolvedValueOnce(refreshed).mockRejectedValueOnce(new Error('503'));
        expect(await api.ensureContract('LEGACY', 'IND')).toBe(index);
        await api.refreshCachedContracts('IND');
        expect(await api.ensureContract('LEGACY', 'IND')).toBe(refreshed);
        expect(await api.ensureContract('IX0043', 'IND')).toBe(refreshed);
        expect(api.getCachedContract('LEGACY')).toBe(refreshed);
        await api.refreshCachedContracts('IND');
        expect(api.getCachedContract('LEGACY')).toBe(refreshed);
        expect(await api.ensureContract('IX0043', 'IND')).toBe(refreshed);
        expect(mocks.resolve).toHaveBeenCalledTimes(3);
    });

    it('保留 code-only getter、行情別名及期貨 tick bands 預取', async () => {
        const api = await import('./contracts-cache');
        const future = contract('TXFR1', 'FUT', { target_code: 'TXFJ6', tick_rule: 'TAIFEX' });
        api.primeContract(future);
        expect(api.getCachedContract('TXFR1')).toBe(future);
        expect(await api.ensureContract('TXFR1')).toBe(future);
        expect(mocks.alias).toHaveBeenCalledWith('TXFJ6', 'TXFR1');
        expect(mocks.bands).toHaveBeenCalledWith('TAIFEX', 'FUT');
        expect(mocks.resolve).not.toHaveBeenCalled();
    });

    it('useContract 繼續追隨 code-only 身分，隱藏型別刷新不切走畫面', async () => {
        const api = await import('./contracts-cache');
        const stock = contract('SHARED', 'STK');
        const index = contract('SHARED', 'IND');
        const newStock = contract('SHARED', 'STK', { reference: 120 });
        const newIndex = contract('SHARED', 'IND', { reference: 200 });
        let shown: ContractInfo | undefined;
        function Probe() {
            shown = api.useContract('SHARED');
            return null;
        }
        api.primeContract(stock);
        act(() => { view = create(createElement(Probe)); });
        expect(shown).toBe(stock);
        act(() => api.primeContract(index));
        expect(shown).toBe(index);
        mocks.resolve.mockImplementation(async (_code: string, type: SecurityType) => type === 'STK' ? newStock : newIndex);
        await act(async () => { await api.refreshCachedContracts(); });
        expect(shown).toBe(newIndex);
        expect(api.getCachedContract('SHARED')).toBe(newIndex);
        expect(await api.ensureContract('SHARED', 'STK')).toBe(newStock);
        expect(mocks.resolve.mock.calls).toEqual([['SHARED', 'STK'], ['SHARED', 'IND']]);
    });
});

it('a lookup that hangs is joined for a while, then a retry sends a new one', async () => {
    vi.useFakeTimers();
    try {
        const api = await import('./contracts-cache');
        mocks.resolve.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValueOnce(contract('2330', 'STK'));
        void api.ensureContract('2330');
        await vi.advanceTimersByTimeAsync(5_000);
        void api.ensureContract('2330');
        expect(mocks.resolve).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(5_000);
        expect((await api.ensureContract('2330')).code).toBe('2330');
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
    } finally {
        vi.useRealTimers();
    }
});

describe('重讀不能讓資料變少（#660）', () => {
    const full = contract('03001P', 'WRT', { name: '測試購', reference: 1.2, limit_up: 5, limit_down: 0.01, update_date: '2026-12-22', underlying_code: '2330' });
    /** 只憑代碼查權證：伺服器只給識別欄位 */
    const bare = contract('03001P', 'WRT', { name: '03001P', reference: 0, limit_up: 0, limit_down: 0 });

    const today = (day: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${day}T10:00:00+08:00`)); };
    afterEach(() => { vi.useRealTimers(); });

    it('權證：隔天重讀，名稱與標的留著，昨天的參考價與漲跌停清掉', async () => {
        const api = await import('./contracts-cache');
        today('2026-12-23');
        api.primeContract(full);
        mocks.resolve.mockImplementation(async () => ({ ...bare }));
        await api.refreshCachedContracts('WRT');
        const cleared = { ...full, reference: 0, limit_up: 0, limit_down: 0 };
        expect(api.getCachedContract('03001P')).toEqual(cleared);
        await api.refreshCachedContracts('WRT');
        expect(api.getCachedContract('03001P')).toEqual(cleared);
        const fresh = { ...full, reference: 1.3, update_date: '2026-12-23' };
        api.primeContract(fresh); // 再從權證搜尋拿到今天的
        await api.refreshCachedContracts('WRT');
        expect(api.getCachedContract('03001P')).toBe(fresh);
    });

    it('一個查詢卡住，其他商品照樣換上新的', async () => {
        const api = await import('./contracts-cache');
        api.primeContract(contract('A', 'STK'));
        api.primeContract(contract('B', 'STK'));
        mocks.resolve.mockImplementation((code: string) => code === 'A' ? new Promise(() => undefined) : Promise.resolve(contract(code, 'STK', { reference: 120 })));
        void api.refreshCachedContracts();
        await vi.waitFor(() => expect(api.getCachedContract('B')!.reference).toBe(120));
    });

    it('權證：重讀、重新查詢、清單放進來的空殼都不蓋掉詳細資料，也不更新畫面物件', async () => {
        today('2026-12-22');
        const api = await import('./contracts-cache');
        api.primeContract(full);
        mocks.resolve.mockImplementation(async () => ({ ...bare }));
        await api.refreshCachedContracts();
        expect(api.getCachedContract('03001P')).toBe(full);
        api.primeContract({ ...bare });
        expect(api.getCachedContract('03001P')).toEqual(full);
        expect(await api.ensureContract('03001P', 'WRT')).toEqual(full);
        expect(api.keepWarrantDetails({ ...bare })).toEqual(full);
    });

    it('權證：沒有詳細資料時照存空殼；之後拿到完整的就換上', async () => {
        const api = await import('./contracts-cache');
        mocks.resolve.mockResolvedValue(bare);
        expect(await api.ensureContract('03001P')).toBe(bare);
        api.primeContract(full);
        expect(api.getCachedContract('03001P')).toBe(full);
    });

    it('同一個商品存在兩個代碼底下，其中一個比較舊：重讀後兩個都是新的', async () => {
        const api = await import('./contracts-cache');
        const fresh = contract('IX0043', 'IND', { reference: 200 });
        mocks.resolve.mockResolvedValueOnce(contract('IX0043', 'IND')).mockResolvedValue({ ...fresh });
        await api.ensureContract('LEGACY', 'IND');
        api.primeContract(fresh);
        await api.refreshCachedContracts('IND');
        expect(api.getCachedContract('LEGACY')!.reference).toBe(200);
        expect(api.getCachedContract('IX0043')!.reference).toBe(200);
    });

    it('異動時第一次查詢還在路上：讀完再讀一次', async () => {
        const api = await import('./contracts-cache');
        let answer!: (c: ContractInfo) => void;
        mocks.resolve.mockReturnValueOnce(new Promise<ContractInfo>(r => { answer = r; })).mockResolvedValueOnce(contract('TXFR1', 'FUT', { reference: 200 }));
        const first = api.ensureContract('TXFR1');
        await api.refreshCachedContracts('FUT');
        answer(contract('TXFR1', 'FUT'));
        await first;
        await vi.waitFor(() => expect(api.getCachedContract('TXFR1')!.reference).toBe(200));
        expect(mocks.resolve).toHaveBeenCalledTimes(2);
    });

    it('讀完再讀的都失敗：同一種原因只記一行；404 不記', async () => {
        const api = await import('./contracts-cache');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        api.primeContract(contract('OLD', 'FUT'));
        const asked = new Set<string>();
        mocks.resolve.mockImplementation(async (code: string) => {
            if (code !== 'OLD' && !asked.has(code)) { asked.add(code); return contract(code, 'FUT'); }
            throw Object.assign(new Error('x'), { status: code === 'OLD' ? 404 : 500 });
        });
        const first = [api.ensureContract('A1'), api.ensureContract('B1')];
        await api.refreshCachedContracts('FUT');
        await Promise.all(first);
        await vi.waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(5));
        await new Promise(r => setTimeout(r, 0));
        expect(warn.mock.calls).toEqual([['[contracts] refresh failed: type=FUT status=500 error=Error']]);
        warn.mockRestore();
    });

    it('一次最多同時讀 8 個', async () => {
        const api = await import('./contracts-cache');
        for (let i = 0; i < 30; i++) api.primeContract(contract(`C${i}`, 'STK'));
        let open = 0;
        let most = 0;
        mocks.resolve.mockImplementation(async (code: string) => {
            most = Math.max(most, ++open);
            await Promise.resolve();
            open -= 1;
            return contract(code, 'STK', { reference: 120 });
        });
        await api.refreshCachedContracts();
        expect(most).toBe(8);
        expect(api.getCachedContract('C29')!.reference).toBe(120);
    });
});

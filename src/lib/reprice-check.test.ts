import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../test/server-mode-confirmed';
import { ensureServerMode } from './server-mode-ready';
import type { Account } from './types/portfolio';
import type { ContractInfo } from './types/contract';
import type { Trade } from './types/order';

const m = vi.hoisted(() => ({ accounts: [] as Account[], trades: [] as Trade[], post: vi.fn(), get: vi.fn(), ensure: vi.fn(), quote: vi.fn() }));
vi.mock('./stream', async original => ({ ...await original<object>(), getQuote: m.quote }));
vi.mock('./api', async original => ({ ...await original<object>(), apiPost: m.post, apiGet: m.get }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts }), accountFor: () => m.accounts[0] }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: m.trades }), hasOrdersBaseline: () => true, cancelCacheTrusted: vi.fn(), locallyCancelled: vi.fn() }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure }));
import { cancelOrder, updateOrderPrice } from './shioaji';
import { REPRICE_CHECK_MS } from './reprice-check';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from './server-info-store';
import { getApiBase } from './runtime';
import { clearTickBands, setTickBands } from './tick-bands';

const NOW = Date.UTC(2026, 11, 22, 2, 0); // 12/22（二）10:00 台北
const TODAY = '2026-12-22';
const TXF = { code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX', target_code: null, reference: 38000, limit_up: 41800, limit_down: 34200, tick: 1, underlying_kind: 'I', update_date: TODAY } as unknown as ContractInfo;
/** 第一階段 7%，盤中會放寬到 13%、20% */
const UNF = { ...TXF, code: 'UNFC7', reference: 28089, limit_up: 30055, limit_down: 26123 } as ContractInfo;
/** 第一階段 8%，盤中會放寬到 12%、16% */
const TJF = { ...TXF, code: 'TJFC7', reference: 3000, limit_up: 3240, limit_down: 2760, tick: 0.25 } as ContractInfo;
const stock = (patch: Partial<ContractInfo> = {}) => ({ code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null, reference: 1000, limit_up: 1100, limit_down: 900, update_date: TODAY, ...patch }) as ContractInfo;
/** 委託指向這個商品；`cached` 是 App 已知的商品資訊，`fresh` 是重新查到的（缺省相同） */
function setup(cached: ContractInfo, fresh: ContractInfo | null = cached) {
    const type = cached.security_type === 'FUT' || cached.security_type === 'OPT' ? 'F' : 'S';
    const account = { account_type: type, broker_id: 'b', account_id: 'a', signed: true, username: '', person_id: '' } as Account;
    m.accounts = [account];
    m.trades = [{ account, contract: { code: cached.code, security_type: cached.security_type, exchange: cached.exchange, target_code: null },
        order: { id: 'id', action: 'Buy', price: 1000, quantity: 1, order_lot: 'Common', account }, status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0 } } as unknown as Trade];
    m.ensure.mockResolvedValue(cached);
    m.get.mockImplementation(async () => { if (!fresh) throw new Error('offline'); return fresh; });
}
const held = new Set<string>();
const sent = () => m.post.mock.calls.filter(c => c[0] === '/api/v1/order/update_price').map(c => c[1].price);

beforeEach(() => {
    vi.clearAllMocks();
    m.quote.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    clearTickBands();
    m.post.mockImplementation(async () => m.trades[0]);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('navigator', { locks: { request: async (n: string, _o: unknown, cb: (l: object | null) => unknown) => {
        if (held.has(n)) return cb(null);
        held.add(n);
        try { return await cb({}); } finally { held.delete(n); }
    } } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([1101, 899, 3800038010])('股票超出漲跌停的改價 %s 在送出前擋下', async price => {
    setup(stock({ code: '1101', limit_up: 1100, limit_down: 900 }));
    await expect(updateOrderPrice('id', price)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('未送出改價') });
    expect(sent()).toEqual([]);
});
it('股票超出漲跌停的訊息寫出範圍', async () => {
    setup(stock());
    await expect(updateOrderPrice('id', 1105)).rejects.toMatchObject({ message: '委託價 1,105 超出漲跌停（900～1,100），未送出改價' });
});
it.each([[TXF, 3800038010], [TXF, 380], [UNF, 280890], [TJF, 300]] as const)('期貨明顯打錯的價格不送', async (contract, price) => {
    setup(contract);
    await expect(updateOrderPrice('id', price)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('太遠') });
    expect(sent()).toEqual([]);
});
// 國外指數、黃金、原油、匯率期貨盤中會放寬漲跌停，商品資訊只有第一階段
it.each([[UNF, 25500], [UNF, 22472], [UNF, 33706], [TJF, 3480], [TJF, 2520]] as const)('盤中放寬後的合法價格照送', async (contract, price) => {
    setup(contract);
    await updateOrderPrice('id', price);
    expect(sent()).toEqual([price]);
});
it.each([NaN, Infinity, 0, -1])('不是有效正數的改價 %s 不送', async price => {
    setup(TXF);
    await expect(updateOrderPrice('id', price)).rejects.toMatchObject({ mutationNotStarted: true });
    expect(sent()).toEqual([]);
});
it.each([[TXF, 38000.5], [stock(), 1002.5], [stock({ code: '0050', limit_up: 220, limit_down: 180 }), 200.03]] as const)('不在跳動點上不送', async (contract, price) => {
    setup(contract);
    await expect(updateOrderPrice('id', price)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('不在跳動點上') });
    expect(sent()).toEqual([]);
});
it.each([[TXF, 41800], [TXF, 34200], [stock(), 1100], [stock(), 900], [TXF, 38001], [stock(), 1005], [stock(), 999], [stock({ code: '0050', limit_up: 220, limit_down: 180 }), 200.05]] as const)('合法價格照送（含漲跌停價）', async (contract, price) => {
    setup(contract);
    await updateOrderPrice('id', price);
    expect(sent()).toEqual([price]);
});

it('沒有漲跌停的商品不擋', async () => {
    setup(stock({ limit_up: 0, limit_down: 0 }));
    await updateOrderPrice('id', 5000);
    expect(sent()).toEqual([5000]);
});
it('查不到商品就不擋', async () => {
    setup(TXF);
    m.ensure.mockRejectedValue(new Error('404'));
    await updateOrderPrice('id', 38000);
    expect(sent()).toEqual([38000]);
});
it('商品、級距、重新查詢都沒有回應：整個檢查 1 秒內結束並照送', async () => {
    for (const hang of ['contract', 'fresh']) {
        m.post.mockClear();
        m.ensure.mockReset();
        m.get.mockReset();
        setup(TXF);
        if (hang === 'contract') m.ensure.mockReturnValue(new Promise(() => {}));
        else { m.ensure.mockResolvedValue({ ...TXF, update_date: '2026-12-21' }); m.get.mockReturnValue(new Promise(() => {})); }
        const started = hang === 'contract' ? m.ensure : m.get;
        const done = updateOrderPrice('id', 38000);
        await vi.waitFor(() => expect(started).toHaveBeenCalled());
        expect(sent()).toEqual([]);
        await vi.advanceTimersByTimeAsync(REPRICE_CHECK_MS);
        await done;
        expect(sent()).toEqual([38000]);
    }
});
it('快取是前一天的漲跌停：以重新查到的為準', async () => {
    const old = stock({ update_date: '2026-12-21' });
    setup(old, stock({ limit_up: 1200, limit_down: 980 }));
    await updateOrderPrice('id', 1150);
    expect(sent()).toEqual([1150]);
    await expect(updateOrderPrice('id', 950)).rejects.toMatchObject({ message: expect.stringContaining('980～1,200') });
});
it.each(['2026-12-21', ''])('重新查到的也不是當天的（%s）：漲跌停視為不知道，不擋', async update_date => {
    setup(stock({ update_date }));
    await updateOrderPrice('id', 1150);
    expect(sent()).toEqual([1150]);
});
it('重新查詢失敗：不擋', async () => {
    setup(stock({ update_date: '2026-12-21' }), null);
    await updateOrderPrice('id', 1150);
    expect(sent()).toEqual([1150]);
});
it('期貨夜盤過了午夜，前一個日曆日的商品資訊仍算當天', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 22, 18, 0)); // 12/23 02:00 台北
    setup(TXF);
    await expect(updateOrderPrice('id', 3800038010)).rejects.toMatchObject({ mutationNotStarted: true });
    vi.setSystemTime(Date.UTC(2026, 11, 23, 1, 0)); // 12/23 09:00 台北：已換檔，舊的不算
    await updateOrderPrice('id', 60000);
    expect(sent()).toEqual([60000]);
});
it('股票期貨照交易所級距（500–2500 元跳 1、2500 以上跳 5）', async () => {
    const cdf = { ...TXF, code: 'CDFA7', underlying_kind: 'S', tick: 1, tick_rule: 'tw_stock_fut_price_band', reference: 2450, limit_up: 2695, limit_down: 2205 } as ContractInfo;
    setTickBands('tw_stock_fut_price_band', [{ min: 100, max: 500, tick: 0.5 }, { min: 500, max: 2500, tick: 1 }, { min: 2500, max: null, tick: 5 }]);
    setup(cdf);
    for (const price of [2205, 2451, 2499, 2505, 2695]) await updateOrderPrice('id', price);
    expect(sent()).toEqual([2205, 2451, 2499, 2505, 2695]);
    await expect(updateOrderPrice('id', 2501)).rejects.toMatchObject({ message: expect.stringContaining('不在跳動點上') });
});

describe('檢查期間不佔用委託', () => {
    /** 商品查詢卡住，回傳放行的函式 */
    const slow = () => { let go = () => {}; m.ensure.mockImplementation(() => new Promise(r => { go = () => r(TXF); })); return () => go(); };
    const cancels = () => m.post.mock.calls.filter(c => c[0] === '/api/v1/order/cancel_order').length;
    it('刪單立刻送出；之後改價不再送', async () => {
        setup(TXF);
        const row = m.trades[0]!;
        // 刪單後的回讀：已取消
        m.post.mockImplementation(async (path: string) => path === '/api/v1/order/trades'
            ? [{ ...row, status: { ...row.status, status: 'Cancelled', cancel_quantity: 1 } }] : row);
        const go = slow();
        const reprice = updateOrderPrice('id', 38001).catch((e: unknown) => e);
        await vi.waitFor(() => expect(m.ensure).toHaveBeenCalled());
        const cancel = cancelOrder('id').catch((e: unknown) => e);
        await vi.waitFor(() => expect(cancels()).toBe(1));
        go();
        expect(await reprice).toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('已有刪單或改單') });
        expect(sent()).toEqual([]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(await cancel).toMatchObject({ status: { status: 'Cancelled' } });
    });
    it('期間回報已取消：改價不送', async () => {
        setup(TXF);
        const go = slow();
        const reprice = updateOrderPrice('id', 38001).catch((e: unknown) => e);
        await vi.waitFor(() => expect(m.ensure).toHaveBeenCalled());
        m.trades = [{ ...m.trades[0]!, status: { ...m.trades[0]!.status, status: 'Cancelled', cancel_quantity: 1 } } as Trade];
        go();
        expect(await reprice).toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('已取消') });
        expect(sent()).toEqual([]);
    });
});

it('選擇權級距未載入不擋；載入後才檢查跳動點', async () => {
    const opt = { ...TXF, code: 'TXO38000A7', security_type: 'OPT', tick_rule: 'txo', tick: 1, reference: 72, limit_up: 3890, limit_down: 0.1 } as ContractInfo;
    setup(opt, null);
    await updateOrderPrice('id', 5.1);
    expect(sent()).toEqual([5.1]);
    setTickBands('txo', [{ min: 0, max: 10, tick: 0.1 }, { min: 10, max: null, tick: 1 }] as never);
    await updateOrderPrice('id', 5.2);
    await expect(updateOrderPrice('id', 25.5)).rejects.toMatchObject({ message: expect.stringContaining('不在跳動點上') });
    expect(sent()).toEqual([5.1, 5.2]);
});
it('選擇權夜盤：和即時價比，明顯打錯才擋；沒有即時價不擋，也不重查商品（#659）', async () => {
    vi.setSystemTime(new Date('2026-12-22T21:00:00+08:00'));
    setup({ ...TXF, code: 'TXO38000A7', security_type: 'OPT', reference: 72, limit_up: 3890, limit_down: 0.1 } as ContractInfo);
    await updateOrderPrice('id', 5000);
    m.quote.mockReturnValue({ tick: { close: '500', date: '2026-12-22', time: '20:59:00' } });
    await updateOrderPrice('id', 4000);
    expect(sent()).toEqual([5000, 4000]);
    await expect(updateOrderPrice('id', 5000)).rejects.toMatchObject({ mutationNotStarted: true, message: '委託價 5,000 離現價 500 太遠，請確認有沒有打錯，未送出改價' });
    expect(sent()).toEqual([5000, 4000]);
    expect(m.get).not.toHaveBeenCalled();
});
it.each([['020000', 'TSE'], ['23301', 'TSE'], ['6999', 'OES']])('級距不確定的證券（%s，%s）不檢查跳動點', async (code, exchange) => {
    setup(stock({ code, exchange, limit_up: 0, limit_down: 0 } as never));
    await updateOrderPrice('id', 112.35);
    expect(sent()).toEqual([112.35]);
});
it('查商品期間模擬／正式模式改變就不送', async () => {
    const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);
    mode(true);
    setup(TXF);
    m.ensure.mockImplementation(async () => { mode(false); return TXF; });
    await expect(updateOrderPrice('id', 38000)).rejects.toMatchObject({ mutationNotStarted: true });
    expect(sent()).toEqual([]);
});

it('模式無法確認就不送改價；刪單不問模式', async () => {
    forgetServerInfo(getApiBase());
    setup(TXF);
    vi.mocked(ensureServerMode).mockRejectedValueOnce(Object.assign(new Error('還無法確認伺服器是模擬還是正式環境'), { mutationNotStarted: true as const }));
    await expect(updateOrderPrice('id', 38000)).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.post).not.toHaveBeenCalled();
    vi.mocked(ensureServerMode).mockClear();
    void cancelOrder('id').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    expect(ensureServerMode).not.toHaveBeenCalled();
    expect(m.post.mock.calls.map(c => c[0])).toContain('/api/v1/order/cancel_order');
});

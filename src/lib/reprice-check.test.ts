import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractInfo } from './types/contract';
import type { Trade } from './types/order';

const m = vi.hoisted(() => ({ accounts: [] as Account[], trades: [] as Trade[], post: vi.fn(), get: vi.fn(), ensure: vi.fn() }));
vi.mock('./api', async original => ({ ...await original<object>(), apiPost: m.post, apiGet: m.get }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts }), accountFor: () => m.accounts[0] }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: m.trades }), hasOrdersBaseline: () => true, cancelCacheTrusted: vi.fn(), locallyCancelled: vi.fn() }));
vi.mock('./contracts-cache', () => ({ ensureContract: m.ensure }));
import { updateOrderPrice } from './shioaji';
import { beginServerInfoRequest, observeServerInfo } from './server-info-store';
import { clearTickBands, setTickBands } from './tick-bands';

const TXF = { code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX', target_code: null, limit_up: 42000, limit_down: 34000, tick: 1 } as unknown as ContractInfo;
const stock = (patch: Partial<ContractInfo> = {}) => ({ code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null, limit_up: 1100, limit_down: 900, ...patch }) as ContractInfo;
/** 委託指向這個商品；`cached` 是 App 已知的商品資訊，`fresh` 是重新查到的（缺省相同） */
function setup(cached: ContractInfo, fresh: ContractInfo | null = cached) {
    const type = cached.security_type === 'FUT' || cached.security_type === 'OPT' ? 'F' : 'S';
    const account = { account_type: type, broker_id: 'b', account_id: 'a', signed: true, username: '', person_id: '' } as Account;
    m.accounts = [account];
    m.trades = [{ account, contract: { code: cached.code, security_type: cached.security_type, exchange: cached.exchange, target_code: null },
        order: { id: 'id', action: 'Buy', price: 1000, quantity: 1, order_lot: 'Common', account }, status: { status: 'Submitted' } } as unknown as Trade];
    m.ensure.mockResolvedValue(cached);
    m.get.mockImplementation(async () => { if (!fresh) throw new Error('offline'); return fresh; });
}
const sent = () => m.post.mock.calls.filter(c => c[0] === '/api/v1/order/update_price').map(c => c[1].price);

beforeEach(() => {
    vi.clearAllMocks();
    clearTickBands();
    m.post.mockImplementation(async () => m.trades[0]);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, cb: (l: object) => unknown) => cb({}) } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([3800038010, 42001, 33999])('超出漲跌停的改價 %s 在送出前擋下，寫出範圍', async price => {
    setup(TXF);
    await expect(updateOrderPrice('id', price)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('超出漲跌停（34,000～42,000），未送出改價') });
    expect(sent()).toEqual([]);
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
it.each([[TXF, 42000], [TXF, 34000], [TXF, 38001], [stock(), 1005], [stock(), 999], [stock({ code: '0050', limit_up: 220, limit_down: 180 }), 200.05]] as const)('合法價格照送（含漲跌停價）', async (contract, price) => {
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
it('查商品一直沒有回應：等到上限就照送', async () => {
    vi.useFakeTimers();
    setup(TXF);
    m.ensure.mockReturnValue(new Promise(() => {}));
    const done = updateOrderPrice('id', 38000);
    await vi.advanceTimersByTimeAsync(2_500);
    await done;
    expect(sent()).toEqual([38000]);
});
it('快取是前一天的漲跌停：以重新查到的為準，新範圍內照送', async () => {
    setup(TXF, { ...TXF, limit_up: 46000, limit_down: 38000 });
    await updateOrderPrice('id', 43000);
    expect(sent()).toEqual([43000]);
});
it('重新查詢失敗：漲跌停視為不知道，不擋', async () => {
    setup(TXF, null);
    await updateOrderPrice('id', 43000);
    expect(sent()).toEqual([43000]);
});
it('選擇權級距未載入不擋；載入後才檢查跳動點', async () => {
    const opt = { ...TXF, code: 'TXO38000A7', security_type: 'OPT', tick_rule: 'txo', tick: 1, limit_up: 900, limit_down: 0.1 } as ContractInfo;
    setup(opt, null);
    await updateOrderPrice('id', 5.1);
    expect(sent()).toEqual([5.1]);
    setTickBands('txo', [{ min: 0, max: 10, tick: 0.1 }, { min: 10, max: null, tick: 1 }] as never);
    await updateOrderPrice('id', 5.2);
    await expect(updateOrderPrice('id', 25.5)).rejects.toMatchObject({ message: expect.stringContaining('不在跳動點上') });
    expect(sent()).toEqual([5.1, 5.2]);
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

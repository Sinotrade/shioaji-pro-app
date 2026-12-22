import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { AccountedTrade } from './types/order';
import type { OrderEventReport } from './order-report';

const m = vi.hoisted(() => ({ rows: [] as unknown[], listedAt: 1, reconcile: vi.fn(async () => undefined), report: undefined as ((r: unknown) => void) | undefined }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: m.rows, queries: { orders: { updatedAt: m.listedAt } } }), reconcileOrdersOnce: m.reconcile }));
vi.mock('./stream', () => ({ onOrderEvent: (l: (r: unknown) => void) => { m.report = l; return () => undefined; } }));
import { changeNotAppliedLater, changeResult } from './change-confirm';

const account = { account_type: 'S', broker_id: 'b', account_id: 'a' };
const row = (status: Record<string, unknown> = {}) => ({ account, contract: { code: '2890', security_type: 'STK' },
    order: { id: 'o1', ordno: 'X0001', action: 'Buy', price: 30, quantity: 3, account }, status: { status: 'Submitted', order_ts: Date.now() / 1000, deal_quantity: 0, cancel_quantity: 1, modified_price: 0, deals: [], ...status } }) as unknown as AccountedTrade;
const settle = async (change: Parameters<typeof changeResult>[1], ms = 30_000) => {
    let result: string | undefined;
    void changeResult(row(), change, Date.now()).then(r => { result = r; });
    await vi.advanceTimersByTimeAsync(ms);
    return result;
};
beforeEach(() => { vi.useFakeTimers(); m.rows = [row()]; m.reconcile.mockReset().mockResolvedValue(undefined); });
afterEach(() => vi.useRealTimers());

it('委託列一出現新價格或新的已取消量就確認，不多查', async () => {
    m.rows = [row({ modified_price: 31 })];
    expect(await settle({ kind: 'price', price: 31 }, 0)).toBe('confirmed');
    m.rows = [row({ cancel_quantity: 2 })];
    expect(await settle({ kind: 'qty', quantity: 1 }, 0)).toBe('confirmed');
    // 減量超過剩餘：伺服器取消剩下的全部，也是成功
    m.rows = [row({ status: 'Cancelled', cancel_quantity: 3 })];
    expect(await settle({ kind: 'qty', quantity: 5 }, 0)).toBe('confirmed');
    expect(m.reconcile).not.toHaveBeenCalled();
});
it.each([{ kind: 'price', price: 31 }, { kind: 'qty', quantity: 1 }] as const)('3 秒內沒變就更新委託一次，仍沒變是未確認（$kind）', async change => {
    expect(await settle(change, 2_900)).toBeUndefined();
    expect(m.reconcile).not.toHaveBeenCalled();
    expect(await settle(change)).toBe('unconfirmed');
});
it('更新委託後才看到新價格也算確認', async () => {
    m.reconcile.mockImplementation(async () => { m.rows = [row({ modified_price: 31 })]; return undefined; });
    expect(await settle({ kind: 'price', price: 31 })).toBe('confirmed');
    expect(m.reconcile).toHaveBeenCalledTimes(1);
});
it('更新委託失敗也只是未確認', async () => {
    m.reconcile.mockRejectedValue(new Error('503'));
    expect(await settle({ kind: 'price', price: 31 })).toBe('unconfirmed');
});
it('收到這筆改價被拒的回報就是被拒；其他委託、帳戶或刪單的回報不算', async () => {
    let result: string | undefined;
    void changeResult(row(), { kind: 'price', price: 31 }, Date.now() - 100).then(r => { result = r; });
    await vi.advanceTimersByTimeAsync(0);
    // 正式環境：回報的 id 是這次改價自己的編號，書號才是原委託的
    const report = (over: Record<string, unknown> = {}, ref: Record<string, unknown> = account) => ({ kind: 'order', market: 'stock', id: 'own-id', ordno: 'X0001', code: '2890',
        action: 'Buy', opType: 'UpdatePrice', opCode: '22', opMsg: '融券賣出單價不可低於平盤價!', failed: true, raw: { data: { StockOrder: { order: { account: ref }, contract: { code: '2890' } } }, state: 'StockOrder' }, ...over });
    m.report!(report({ ordno: 'X0002' }));
    m.report!(report({ opType: 'Cancel' }));
    m.report!(report({ action: 'Sell' }));
    m.report!(report({ failed: false, opCode: '00' }));
    m.report!(report({}, { ...account, account_id: 'other' }));
    m.report!(report({}, { ...account, broker_id: 'other' })); // 書號只在同一分公司內不重複
    await vi.advanceTimersByTimeAsync(600);
    expect(result).toBeUndefined();
    m.report!(report());
    await vi.advanceTimersByTimeAsync(600);
    expect(result).toBe('refused');
    expect(m.reconcile).toHaveBeenCalledTimes(1); // 清掉「結果待確認」
    // 回報比 HTTP 回應早到也算；再上一次的不算
    m.report!(report());
    expect(await settle({ kind: 'price', price: 31 }, 0)).toBe('refused');
    vi.advanceTimersByTime(1);
    expect(await settle({ kind: 'price', price: 31 }, 0)).toBeUndefined();
});

it.each<[string, () => void, boolean | undefined]>([
    ['還沒有新的更新或回報', () => undefined, undefined],
    ['晚到的回報改了價格', () => { m.rows = [row({ modified_price: 31 })]; }, false],
    ['之後的更新委託仍是原價', () => { m.listedAt += 1; }, true],
    ['之後的更新委託已是新價格', () => { m.listedAt += 1; m.rows = [row({ modified_price: 31 })]; }, false],
    ['委託已結束', () => { m.rows = [row({ status: 'Cancelled' })]; }, false],
])('未確認之後：%s', async (_name, later, expected) => {
    let result: boolean | undefined;
    vi.setSystemTime(Date.now() + 3600_000);
    void changeNotAppliedLater(row(), { kind: 'price', price: 31 }, Date.now()).then(r => { result = r; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(result).toBeUndefined();
    later();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(result).toBe(expected);
});

it('書號相同，但已結束、不同交易日或不同單位的委託不算', async () => {
    const { isOperationReportOf } = await import('./order-op-report');
    const report = { kind: 'order', market: 'stock', id: 'own-id', ordno: 'X0001', code: '2890', action: 'Buy', opType: 'Cancel', opCode: '88', opMsg: '拒絕', failed: true,
        raw: { data: { StockOrder: { order: { account }, contract: { code: '2890' } } }, state: 'StockOrder' } } as unknown as OrderEventReport;
    expect(isOperationReportOf(row(), report)).toBe(true);
    expect(isOperationReportOf(row({ status: 'Cancelled' }), report)).toBe(false);
    expect(isOperationReportOf(row({ status: 'Filled', deal_quantity: 2 }), report)).toBe(false);
    expect(isOperationReportOf(row(), { ...report, orderLot: 'IntradayOdd' } as OrderEventReport)).toBe(false);
    expect(isOperationReportOf(row({ order_ts: undefined }), report)).toBe(false);
    // 台北時間：前一天 14:30 後的預約單屬於當天，14:29 的不是
    const at = (t: string) => Date.parse(`2026-12-${t}+08:00`) / 1000;
    const today = { ...report, ts: at('22T09:05:00') } as OrderEventReport;
    expect(isOperationReportOf(row({ order_ts: at('21T14:30:00') }), today)).toBe(true);
    expect(isOperationReportOf(row({ order_ts: at('21T14:29:00') }), today)).toBe(false);
    // 00000 不是書號
    const none = row(); none.order.ordno = '00000';
    expect(isOperationReportOf(none, { ...report, ordno: '00000' } as OrderEventReport)).toBe(false);
});

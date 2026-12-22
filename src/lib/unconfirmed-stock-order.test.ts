// 證券下單回應 PendingSubmit／"0"／書號 00000 有兩種：預約單，或被風控擋下。
// 只有 msg 分得出來；後台的格式見 PR 說明。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { Trade } from './types/order';
import type { ContractBase } from './types/contract';

const m = vi.hoisted(() => ({ accounts: [] as Account[], seen: vi.fn() }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts }), accountFor: () => m.accounts[0] }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: [] }), hasOrdersBaseline: () => true }));
vi.mock('./contracts-cache', () => ({ ensureContract: async () => { throw new Error('unknown'); } }));
import { placeStockOrder, type ServerInfo } from './shioaji';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from './server-info-store';
import { onTradeResponse } from './trade-observations';
import { orderErrorNotice } from './order-outcome';
import { orderStatusWithNumber } from './order-status-label';
import { orderRowStatusLabel, remainingWorkingOrderQuantity } from './working-order-quantity';
import { sellableShares } from './odd-spread';
import { flashWorkingOrders } from './flash-order-totals';

const RESERVED = '委託處理中, 請於交易時間確認委託狀態!';
const REFUSED = '價格超過漲跌幅範圍';
const contract = { code: '2890', security_type: 'STK', exchange: 'TSE' } as ContractBase;
const row = (msg: string, over: { status?: object; order?: object } = {}) => ({
    contract,
    order: { id: 'a1', seqno: '003627', ordno: '00000', action: 'Sell', price: 30, quantity: 100, order_lot: 'IntradayOdd', account: m.accounts[0], ...over.order },
    status: { id: 'a1', status: 'PendingSubmit', status_code: '0', msg, order_quantity: 0, deal_quantity: 0, cancel_quantity: 0, modified_price: 0, deals: [], ...over.status },
}) as unknown as Trade;

let off = () => {};
beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, run: (lock: object) => unknown) => run({}) } });
    m.accounts = [{ account_type: 'S', broker_id: 'fixture', account_id: 'fixture', signed: true, username: '', person_id: '' }];
    forgetServerInfo('');
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
    off = onTradeResponse(m.seen);
});
afterEach(() => { off(); vi.unstubAllGlobals(); });
const place = (trade: Trade) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(trade))));
    return placeStockOrder(contract, { action: 'Sell', price: 30, quantity: 100, price_type: 'LMT', order_type: 'ROD', order_lot: 'IntradayOdd' }, m.accounts[0]);
};

it('a refusal that looks like a reservation is not reported as sent: the reason is shown and the row is kept', async () => {
    const error = await place(row(REFUSED)).then(() => null, (e: unknown) => e);
    const notice = orderErrorNotice('下單', error);
    expect(notice.outcome).toBe('unknown');
    expect(notice.title).toBe('下單結果不確定');
    expect(notice.body).toContain(REFUSED);
    expect(m.seen).toHaveBeenCalledOnce();
});

it.each([
    ['a reservation', row(RESERVED)],
    ['no message', row('')],
    ['a real order number', row(REFUSED, { order: { ordno: 'X00G3' } })],
])('%s is accepted as before', async (_name, trade) => {
    await expect(place(trade)).resolves.toMatchObject({ order: { id: 'a1' } });
});

it.each(['Common', 'IntradayOdd', 'Odd', 'Fixing'])('%s: an unconfirmed row may be alive: it keeps its shares and can be cancelled', order_lot => {
    const t = row(REFUSED, { order: { order_lot, quantity: 1 } });
    expect(orderRowStatusLabel(t)).toBe('結果未確認');
    expect(orderStatusWithNumber(t)).toBe('結果未確認 #003627');
    expect(remainingWorkingOrderQuantity(t)).toBe(1);
    expect(sellableShares([{ code: '2890', direction: 'Buy', quantity: 2000, cond: 'Cash' }], [t], '2890')).toBeLessThan(2000);
    expect(flashWorkingOrders([t], () => true, 0).sell).toEqual([t]);
});

it('a reservation is shown as reserved, still working and still takes its shares', () => {
    const t = row(RESERVED);
    expect(orderRowStatusLabel(t)).toBe('預約中');
    expect(orderStatusWithNumber(t)).toBe('預約中 #003627');
    expect(remainingWorkingOrderQuantity(t)).toBe(100);
    expect(sellableShares([{ code: '2890', direction: 'Buy', quantity: 1000, cond: 'Cash' }], [t], '2890')).toBe(900);
});

it('a report or an update settles it', () => {
    const refused = row(REFUSED, { status: { status: 'Failed', status_code: '88' } });
    expect(orderRowStatusLabel(refused)).toBe('失敗');
    expect(remainingWorkingOrderQuantity(refused)).toBe(0);
    const accepted = row('', { status: { status: 'Submitted', status_code: '00' }, order: { ordno: 'X00G3' } });
    expect(orderRowStatusLabel(accepted)).toBe('已委託');
    expect(remainingWorkingOrderQuantity(accepted)).toBe(100);
});

it.each(['處理中, 請再確認委託狀態', '某個沒看過的訊息'])('an unknown text (%s) is never taken as a reservation', msg => {
    expect(orderRowStatusLabel(row(msg))).toBe('結果未確認');
});

const at = (time: string) => Date.parse(`${time}+08:00`);
it.each([
    ['下單當天收盤前', '2026-12-22T08:40:00', '2026-12-22T14:29:00', 100],
    ['當天結束', '2026-12-22T08:40:00', '2026-12-22T14:31:00', 0],
    ['收盤後下的單，算下一個交易日', '2026-12-22T20:00:00', '2026-12-23T14:29:00', 100],
    ['下一個交易日結束', '2026-12-22T20:00:00', '2026-12-23T14:31:00', 0],
    ['週五晚上的單到週一', '2026-12-25T20:00:00', '2026-12-28T10:00:00', 100],
])('%s', (_name, placed, now, left) => {
    vi.useFakeTimers({ toFake: ['Date'], now: at(now) });
    try {
        expect(remainingWorkingOrderQuantity(row(REFUSED, { status: { order_ts: at(placed) / 1000 } }))).toBe(left);
        // 預約單不會自己結束
        expect(remainingWorkingOrderQuantity(row(RESERVED, { status: { order_ts: at(placed) / 1000 } }))).toBe(100);
    } finally { vi.useRealTimers(); }
});

it('a row the user checked keeps nothing; the mark never touches any other order', () => {
    const released = (t: Trade) => ({ ...t, released: true });
    expect(remainingWorkingOrderQuantity(released(row(REFUSED)))).toBe(0);
    expect(remainingWorkingOrderQuantity(released(row(RESERVED)))).toBe(100);
    expect(remainingWorkingOrderQuantity(released(row('', { status: { status: 'Submitted', status_code: '00' } })))).toBe(100);
});

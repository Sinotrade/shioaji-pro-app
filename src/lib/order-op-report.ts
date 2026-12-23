// src/lib/order-op-report.ts — 改價、減量、刪單的回報屬於哪一筆委託。
import { reportAccountMatches, reportCode } from './bracket-core';
import { tradingDayKey } from './conditional/session';
import type { OrderEventReport, OrderReport } from './order-report';
import { hasOrderNo } from './order-status-label';
import { onOrderEvent } from './stream';
import type { Trade } from './types/order';
import type { Account } from './types/portfolio';
import { remainingWorkingOrderQuantity } from './working-order-quantity';

type OpType = 'Cancel' | 'UpdatePrice' | 'UpdateQty';
const OPS: readonly string[] = ['Cancel', 'UpdatePrice', 'UpdateQty'] satisfies OpType[];

/** 證券的交易日從前一天 14:30（開始收預約單）算起；tradingDayKey 以 15:00 換日。 */
const stockDay = (seconds: number) => tradingDayKey(seconds * 1000 + 30 * 60_000);

/** 證券被拒絕的刪改，回報的 id 是那次刪改自己的編號，不是原委託的，所以用書號認
 * （成功的刪改與期貨的回報都帶原委託的 id）。書號不同帳戶、市場、日期會重複：帳戶、
 * 商品、買賣別、單位與交易日都要相同；任何一項不知道就不算。預約單釋出後書號會換，
 * `row` 要用目前的委託列。 */
export function sameStockOrder(row: Trade & { account?: Account }, r: OrderReport): boolean {
    const account = row.account ?? row.order.account;
    return r.market === 'stock' && account?.account_type === 'S' && hasOrderNo(r.ordno) && r.ordno === row.order.ordno
        && r.action === row.order.action && reportCode(r) === row.contract.code
        && (r.orderLot || 'Common') === (row.order.order_lot || 'Common')
        && !!row.status.order_ts && stockDay(row.status.order_ts) === stockDay(r.ts || Date.now() / 1000)
        && reportAccountMatches(r, { ...account, account_type: 'S' }) === true;
}

/** 這個刪改回報屬於這筆委託：先看 id；證券被拒絕的再用書號，已結束的委託不算。 */
export function isOperationReportOf(row: Trade & { account?: Account }, r: OrderEventReport): boolean {
    if (r.kind !== 'order' || r.market === 'us' || !OPS.includes(r.opType)) return false;
    return r.id === row.order.id || (r.failed && remainingWorkingOrderQuantity(row) > 0 && sameStockOrder(row, r));
}

const refusals: { report: OrderReport; at: number }[] = [];
const off = onOrderEvent(r => {
    if (r.kind !== 'order' || !r.failed || !OPS.includes(r.opType)) return;
    refusals.push({ report: r, at: Date.now() });
    if (refusals.length > 200) refusals.shift();
});
import.meta.hot?.dispose(off);

/** `since`（送出的時間）之後，這筆委託的 `op` 被拒絕的原因；沒收到是 undefined。
 * 回報可能比 HTTP 回應早到，所以往回找，不是送出後才開始聽。回報沒有請求編號：同一筆
 * 連送兩次時，前一次晚到的拒絕會算成後一次的；委託列改變時會再更正。 */
export function refusalSince(row: Trade & { account?: Account }, op: OpType, since: number): string | undefined {
    const found = refusals.find(({ report, at }) => at >= since && report.opType === op && isOperationReportOf(row, report))?.report;
    return found && (found.opMsg.trim() || `代碼 ${found.opCode}`);
}

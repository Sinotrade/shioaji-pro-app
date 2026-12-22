// src/lib/order-op-report.ts — 改價、減量、刪單的回報屬於哪一筆委託。
import { reportAccountMatches, reportCode } from './bracket-core';
import type { OrderEventReport, OrderReport } from './order-report';
import { hasOrderNo } from './order-status-label';
import { onOrderEvent } from './stream';
import type { Trade } from './types/order';
import type { Account } from './types/portfolio';
import { remainingWorkingOrderQuantity } from './working-order-quantity';

type OpType = 'Cancel' | 'UpdatePrice' | 'UpdateQty';
const OPS: readonly string[] = ['Cancel', 'UpdatePrice', 'UpdateQty'] satisfies OpType[];

/** 證券被拒絕的刪改，回報的 id 是那次刪改自己的編號，不是原委託的，所以用書號認。
 * 書號不同市場、帳戶、日期會重複：帳戶、商品與買賣別也要相同，而且委託還沒結束。 */
export function isOperationReportOf(row: Trade & { account?: Account }, r: OrderEventReport): boolean {
    if (r.kind !== 'order' || r.market === 'us' || !OPS.includes(r.opType)) return false;
    if (r.id === row.order.id) return true;
    const account = row.account ?? row.order.account;
    return r.failed && r.market === 'stock' && remainingWorkingOrderQuantity(row) > 0 && !!account && account.account_type === 'S' && hasOrderNo(r.ordno) && r.ordno === row.order.ordno
        && r.action === row.order.action && reportCode(r) === row.contract.code && reportAccountMatches(r, account) === true;
}

const refusals: { report: OrderReport; at: number }[] = [];
const off = onOrderEvent(r => {
    if (r.kind !== 'order' || !r.failed || !OPS.includes(r.opType)) return;
    refusals.push({ report: r, at: Date.now() });
    if (refusals.length > 200) refusals.shift();
});
import.meta.hot?.dispose(off);

/** `since`（送出的時間）之後，這筆委託的 `op` 被拒絕的原因；沒收到是 undefined。
 * 回報可能比 HTTP 回應早到，所以往回找，不是送出後才開始聽。 */
export function refusalSince(row: Trade & { account?: Account }, op: OpType, since: number): string | undefined {
    const found = refusals.find(({ report, at }) => at >= since && report.opType === op && isOperationReportOf(row, report))?.report;
    return found && (found.opMsg.trim() || `代碼 ${found.opCode}`);
}

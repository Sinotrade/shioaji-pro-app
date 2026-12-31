import { canTrade } from './account-tradable';
import { bookNo, hasBookNo, isDealOf, isSharedOrder, otherBookNo } from './shared-order';
import { isExchangeReturn, isFuturesReservation, type OrderEventReport } from './order-report';
import { isRefusalReport } from './order-refusal';
import { reportBody } from './portfolio-projection';
import type { Account } from './types/portfolio';
import type { AccountedTrade, OrderStatusName } from './types/order';

const rec = (v: unknown) => v && typeof v === 'object' ? v as Record<string, unknown> : undefined;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
function statusOf(quantity: number, deals: number, cancelled: number): OrderStatusName {
    if (deals >= quantity && quantity > 0) return 'Filled';
    if (cancelled + deals >= quantity && cancelled > 0) return 'Cancelled';
    return deals > 0 ? 'PartFilled' : 'Submitted';
}

// Display projection from documented raw reports; native trading continues to
// validate against broker state. Null means insufficient/ambiguous evidence.
/** `codeHint`: the full code of an order this window did not send (the
 * background engine's), used only for a New report without full_code.
 *  `counted`: replaying a futures UpdateQty onto a row a read returned, which may
 *  hold it already: the cancelled total known locally, taken instead of adding. */
export function projectOrderReport(rows: AccountedTrade[], report: OrderEventReport, accounts: Account[], codeHint?: string | null, counted?: number): AccountedTrade[] | null {
    // 美股委託另由 us-trading-state 投影；台股委託列不收
    if (report.kind !== 'order' || report.market === 'us') return null;
    const body = reportBody(report);
    const order = rec(body?.order);
    const ref = rec(order?.account);
    const contract = rec(body?.contract);
    const account = accounts.find(a => canTrade(a) && a.account_type === (report.market === 'stock' ? 'S' : 'F')
        && a.broker_id === ref?.broker_id && a.account_id === ref?.account_id);
    if (!account || !report.id || !report.ts || !order || !contract || order.subaccount || body?.subaccount
        || !['Buy', 'Sell'].includes(report.action ?? '') || !num(order.quantity)
        || !num(order.price) || !num(rec(body?.status)?.cancel_quantity)
        || typeof contract.code !== 'string' || !['STK', 'FUT', 'OPT', 'WRT'].includes(String(contract.security_type))) return null;
    const shared = isSharedOrder({ order: report, account });
    const old = rows.find(t => t.order.id === report.id
        && ((!shared && !isSharedOrder(t)) || (t.order.ordno === report.ordno
            && (hasBookNo(report.ordno) || t.status.order_ts === report.ts)))
        && t.account?.account_type === account.account_type && t.account?.account_id === account.account_id && t.account?.broker_id === account.broker_id);
    const code = report.market === 'futures'
        ? (typeof contract.full_code === 'string' && contract.full_code ? contract.full_code
            : old?.contract.target_code || old?.contract.code || (report.opType === 'New' ? codeHint ?? undefined : undefined))
        : contract.code;
    if (!code || (old && (old.contract.target_code || old.contract.code) !== code)) return null;
    if (report.failed && report.opType !== 'New') return rows; // rejected cancel/change must not erase a working order
    if (!old && report.opType !== 'New') return null;
    const reserved = isFuturesReservation(report);
    if (old && reserved && !['Inactive', 'PendingSubmit'].includes(old.status.status)) return rows;
    // Callback status.order_quantity can be the reduced quantity (UpdateQty),
    // while HTTP Trade stores the original quantity alongside cumulative cancels.
    // Keep that Trade invariant; never subtract cancelled quantity twice.
    const quantity = old?.order.quantity ?? report.quantity;
    // Formal futures UpdateQty/Cancel reports can carry a smaller quantity
    // than the original order. Keep the original Trade quantity and reconcile
    // the operation with status quantities below.
    const futuresOperationQuantity = report.market === 'futures'
        && ['UpdateQty', 'Cancel'].includes(report.opType)
        && report.quantity > 0 && report.quantity <= quantity;
    const deals = old?.status.deal_quantity ?? 0;
    let cancelled = old?.status.cancel_quantity ?? 0;
    if (old && isExchangeReturn(report)) {
        // Reject ends the order but states no order terms or cancelled lots.
        if (old.order.action !== report.action || otherBookNo(old.order, report.ordno)) return null;
        if (old.status.status === 'Filled') return rows;
        return rows.map(t => t !== old ? t : { ...t, status: { ...t.status,
            status: 'Cancelled', msg: ['交易所退單', report.opMsg].filter(Boolean).join(' ') } });
    }
    if (old && report.quantity !== quantity && !futuresOperationQuantity) return null;
    if (old?.status.status === 'Cancelled' || old?.status.status === 'Filled') {
        // The accompanying Cancel may arrive second. Only accept the exact balance once.
        // A read in between can list a part-filled order as Filled before its cancelled lots.
        if (report.market !== 'futures' || report.opType !== 'Cancel' || report.opCode !== '00' || deals + cancelled === quantity) return rows;
        if ((bookNo(old.order) && bookNo(old.order) !== report.ordno) || deals + cancelled + report.cancelQuantity !== quantity) return null;
        return rows.map(t => t !== old ? t : { ...t, status: { ...t.status, cancel_quantity: cancelled + report.cancelQuantity } });
    }
    if (report.opType === 'UpdateQty') {
        if (report.cancelQuantity <= 0) return null;
        if (report.market === 'futures') {
            // order_quantity 在正式是這次減的口數、在模擬是剩餘口數；cancel_quantity 兩邊都是這次減的口數。
            cancelled = counted === undefined ? cancelled + report.cancelQuantity : Math.max(cancelled, counted);
        } else {
            // 證券 order_quantity 是不含成交的剩餘量。興櫃整股會被除以 1000 捨去，空值會變 0：
            // 和已知刪單量＋這次減量對不上（未成交時的重播除外）就交給對帳，不推算。
            if (!num(rec(body?.status)?.order_quantity) || (contract.exchange === 'OES' && report.orderLot !== 'Odd')) return null;
            const total = quantity - deals - report.orderQuantity;
            if (total !== cancelled + report.cancelQuantity && (deals > 0 || total !== cancelled)) return null;
            cancelled = total;
        }
    } else if (report.opType === 'Cancel') {
        // Only confirm when known fills and this cancellation account for the
        // whole original order; missing reports require manual reconciliation.
        cancelled += report.cancelQuantity;
        if (cancelled + deals !== quantity) return null;
    }
    if (!quantity || deals + cancelled > quantity) return null;
    const status = statusOf(quantity, deals, cancelled);
    const stillReserved = old?.status.status === 'PreSubmitted' && report.market === 'futures'
        && (report.opType === 'UpdatePrice' || report.opType === 'UpdateQty');
    const next: AccountedTrade = {
        account,
        contract: { code, security_type: contract.security_type as 'STK' | 'FUT' | 'OPT' | 'WRT',
            exchange: contract.exchange as 'TSE' | 'OTC' | 'OES' | 'TAIFEX', target_code: null },
        order: { ...old?.order, id: report.id, seqno: old && isSharedOrder(old) ? old.order.seqno : report.seqno,
            // 回報沒有書號（空白、00）不會抹掉已知的書號
            ordno: bookNo(report) || (old && bookNo(old.order)) || report.ordno,
            action: report.action as 'Buy' | 'Sell', price: report.price, quantity,
            order_lot: report.orderLot, octype: report.ocType, account,
            // 股票委託回報帶 order_cond（不帶 daytrade_short）：SSE 比 HTTP 回應早到時也有信用條件
            ...(report.market === 'stock' && report.orderCond ? { order_cond: report.orderCond } : {}),
            ...(['LMT', 'MKT', 'MKP'].includes(report.priceType) ? { price_type: report.priceType } : {}),
            ...(['ROD', 'IOC', 'FOK'].includes(report.orderType) ? { order_type: report.orderType as 'ROD' | 'IOC' | 'FOK' } : {}),
            ...(typeof order.custom_field === 'string' ? { custom_field: order.custom_field } : {}) },
        status: { ...old?.status, id: report.id, order_ts: old?.status.order_ts ?? report.ts,
            status: isRefusalReport(report) ? 'Failed' : report.failed ? 'Inactive' : status === 'Submitted' && (reserved || stillReserved) ? 'PreSubmitted' : status,
            status_code: report.opCode, msg: report.opMsg, order_quantity: quantity,
            deal_quantity: deals, cancel_quantity: cancelled, modified_price: report.modifiedPrice,
            deals: old?.status.deals ?? [] },
    };
    return old ? rows.map(t => t === old ? next : t) : [...rows, next];
}

/** `floor`: the row's deal_quantity came from a read (order response, cache,
 * update_status) that may already count this deal while `deals` omits its
 * detail, or may not count it yet. A read counts whole fills, so its
 * deal_quantity is a lower bound and so is the sum of the distinct details we
 * hold: the row becomes max(deal_quantity, details + this deal). It never
 * counts one fill twice, whatever the order the response and the reports
 * arrive in; a fill the read counted but we have not seen yet raises it later.
 * Used for parked deals replayed onto a read-back row and for live deals on a
 * row an order response created with an unexplained quantity (trading-state).
 * Without `floor` (report-built rows, live deals) a deal always adds. */
export function projectTradeDeal(rows: AccountedTrade[], report: OrderEventReport, floor = false): AccountedTrade[] | null {
    if (report.kind !== 'deal' || report.market === 'us' || !report.ts || report.quantity <= 0 || report.price <= 0) return null;
    const body = reportBody(report);
    if (body?.subaccount) return null;
    const seq = body?.exchange_seq;
    if (typeof seq !== 'string' || !seq) return null;
    const old = rows.find(t => isDealOf(t, report)
        && t.account?.account_id === body?.account_id
        && t.account?.broker_id === body?.broker_id && t.account?.account_type === (report.market === 'stock' ? 'S' : 'F'));
    if (!old) return null;
    if (old.order.action !== report.action) return null;
    const code = report.market === 'futures' ? (body?.full_code || body?.code) : body?.code;
    if (code !== (old.contract.target_code || old.contract.code)) return null;
    const held = old.status.deals ?? [];
    if (held.some(d => d.seq === seq)) return rows;
    const quantity = floor
        ? Math.max(old.status.deal_quantity, held.reduce((sum, d) => sum + d.quantity, 0) + report.quantity)
        : old.status.deal_quantity + report.quantity;
    // Trade.order.quantity is the original quantity (cancels accumulate in
    // cancel_quantity). HTTP status.order_quantity is not: 1.7.6 simulation
    // returns 0 for filled and reduced rows from both refresh modes.
    if (quantity + old.status.cancel_quantity > old.order.quantity) return null;
    const detail = { seq, ts: report.ts, quantity: report.quantity, price: report.price };
    // 股票成交回報也帶 order_cond：委託列還沒有時補上
    const cond = report.market === 'stock' && typeof body?.order_cond === 'string' && body.order_cond && !old.order.order_cond ? body.order_cond : undefined;
    // Counted by the read already: add only the detail, quantity and status stay as read.
    if (quantity === old.status.deal_quantity) {
        return rows.map(t => t !== old ? t : { ...t, ...(cond ? { order: { ...t.order, order_cond: cond } } : {}), status: { ...t.status, deals: [...held, detail] } });
    }
    const status = statusOf(old.order.quantity, quantity, old.status.cancel_quantity);
    return rows.map(t => t !== old ? t : { ...t, ...(cond ? { order: { ...t.order, order_cond: cond } } : {}), status: { ...t.status, deal_quantity: quantity,
        // 退單後補到的部分成交不會讓委託變回有效
        status: report.market === 'futures' && t.status.status === 'Cancelled' && status === 'PartFilled' ? 'Cancelled' : status,
        deals: [...held, detail] } });
}

import { canTrade } from './account-tradable';
import { isSharedSeqno, realOrdno, RELEASE_FAILED, rejectText, sameOrderNumber, type OrderEventReport, type OrderReport } from './order-report';
import { reportBody } from './portfolio-projection';
import type { Account } from './types/portfolio';
import type { AccountedTrade, OrderStatusName, Trade } from './types/order';

const rec = (v: unknown) => v && typeof v === 'object' ? v as Record<string, unknown> : undefined;
// Statuses a reserved order can have before its release is known.
const AWAITING_RELEASE: readonly OrderStatusName[] = ['PreSubmitted', 'PendingSubmit', 'Inactive'];
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
function statusOf(quantity: number, deals: number, cancelled: number): OrderStatusName {
    if (deals >= quantity && quantity > 0) return 'Filled';
    if (cancelled + deals >= quantity && cancelled > 0) return 'Cancelled';
    return deals > 0 ? 'PartFilled' : 'Submitted';
}

/** The day an order id belongs to, from 06:40 Taipei (before any reserved
 * order is released): ids repeat on later days. `ts` in epoch seconds. */
export const orderDay = (ts: number) => Math.floor((ts + 4800) / 86400);

/** The row's last evidence is from an earlier day than `at` (a receive time).
 * That is when a report about it arrived; a row only a read gave has no such
 * time, so its order and fill times date it (never one still to come, which a
 * reservation can have). A read dated too early by them makes a same-day New
 * a new row with the same terms, never hides it. A row without any time
 * cannot be dated and stays the same order. */
export function fromEarlierDay(row: AccountedTrade, at: number): boolean {
    const last = lastSeen(row, at);
    return last > 0 && orderDay(last) < orderDay(at);
}
function lastSeen(row: AccountedTrade, at: number): number {
    const { order_ts = 0, deals } = row.status;
    const stated = [order_ts > 1e11 ? order_ts / 1000 : order_ts, ...(deals ?? []).map(d => d.ts || 0)];
    return Math.max(row.seenAt ?? 0, ...stated.filter(ts => ts <= at));
}

/** A New states the terms of `row`, in the original or the reduced quantity. */
function sameTerms({ order, status, contract }: AccountedTrade, r: OrderReport): boolean {
    const wire = rec(reportBody(r)?.contract);
    const code = r.market === 'futures' ? wire?.full_code : wire?.code;
    return order.action === r.action && [order.price, status.modified_price].includes(r.price)
        && [order.quantity, order.quantity - status.cancel_quantity].includes(r.quantity)
        && (!code || code === (contract.target_code || contract.code));
}

/** Reserved as far as known: also one a read left out or whose release was refused. */
export const isReserved = (t: Trade) => t.status.status === 'PreSubmitted'
    || (t.status.status === 'PendingSubmit' && t.status.status_code === '53');
/** A reserved order whose release was refused: not final, see `ReleaseFailed`. */
export const releaseFailed = (t: Trade) => isReserved(t) && !!t.status.msg?.startsWith(RELEASE_FAILED);
const releaseFailedText = (r: OrderReport) => `${RELEASE_FAILED}：${r.opMsg}（代碼 ${r.opCode}）`;
/** The refused New of an order `rows` hold as reserved (on a later day the
 * same id on other terms is another order). */
export function refusesReserved(rows: AccountedTrade[], r: OrderReport): boolean {
    if (r.market === 'us' || r.opType !== 'New' || !(r.failed || r.outcome === 'ReleaseFailed')) return false;
    const ref = rec(rec(reportBody(r)?.order)?.account);
    const row = rowOf(rows.filter(t => t.order.id === r.id && t.account?.account_type === (r.market === 'stock' ? 'S' : 'F')
        && t.account?.account_id === ref?.account_id && t.account?.broker_id === ref?.broker_id), r);
    return !!row && isReserved(row) && (!fromEarlierDay(row, r.receivedAt) || sameTerms(row, r));
}

/** A row the broker calls Filled although lots are left over: the exchange
 * cancelled the rest (New 120/141). It is over, and its fills are what it says. */
export const filledShort = (t: Trade) => t.status.status === 'Filled' && t.status.deal_quantity + t.status.cancel_quantity < t.order.quantity;

/** The row a report is about, of those with its id and account; undefined for
 * none. Where the id names several orders (`isSharedSeqno`) it must be the one
 * with the report's order number, or the one reservation still without a
 * number on the same terms; null when that cannot be told. */
function rowOf(rows: AccountedTrade[], report: OrderEventReport): AccountedTrade | null | undefined {
    const fits = rows.filter(t => sameOrderNumber(t.order, report));
    if (!isSharedSeqno(report.seqno)) return fits[0];
    const numbered = fits.filter(t => realOrdno(t.order.id, t.order.ordno));
    if (report.ordno && numbered.length) return numbered[0];
    if (fits.length > 1 || numbered.length) return null;
    const row = fits[0];
    const same = !row || !report.ordno || (row.order.action === report.action
        && (report.kind === 'deal' || report.opType !== 'New' || (row.order.quantity === report.quantity
            && [row.order.price, row.status.modified_price].includes(report.price))));
    return same ? row : undefined;
}

// Display projection from documented raw reports; native trading continues to
// validate against broker state. Null means insufficient/ambiguous evidence.
/** `codeHint`: the full code of an order this window did not send (the
 * background engine's), used only for a New report without full_code. */
export function projectOrderReport(rows: AccountedTrade[], report: OrderEventReport, accounts: Account[], codeHint?: string | null): AccountedTrade[] | null {
    const next = projectReport(rows, report, accounts, codeHint);
    // what this report touched is known at the time it arrived
    return !next || next === rows ? next : next.map((t, i) => t === rows[i] ? t : { ...t, seenAt: Math.max(t.seenAt ?? 0, report.receivedAt) });
}

function projectReport(rows: AccountedTrade[], report: OrderEventReport, accounts: Account[], codeHint?: string | null): AccountedTrade[] | null {
    // 美股委託另由 us-trading-state 投影；台股委託列不收
    if (report.kind !== 'order' || report.market === 'us') return null;
    // A refused mutation can omit all order fields. It says nothing about
    // the order, even when replayed over an authoritative read.
    if ((report.failed && report.opType !== 'New') || (report.opType === 'Reject' && report.outcome !== 'Ended')) return rows;
    // a change still queued says nothing yet
    if (report.outcome === 'InProgress' && report.opType !== 'New') return rows;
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
    const found = rowOf(rows.filter(t => t.order.id === report.id && t.account?.account_type === account.account_type
        && t.account?.account_id === account.account_id && t.account?.broker_id === account.broker_id), report);
    if (found === null) return null;
    // A New on a later day than the row: the release of a reserved order only
    // when it is the same order (a read may have shown it working already);
    // otherwise the id names a new one (#561).
    // An ended row without any time is another order when the terms differ.
    const same = !!found && report.opType === 'New' && sameTerms(found, report);
    const later = !!found && report.opType === 'New' && (fromEarlierDay(found, report.receivedAt)
        || (!same && !lastSeen(found, report.receivedAt) && ['Cancelled', 'Filled', 'Failed'].includes(found.status.status)));
    const released = same
        && (AWAITING_RELEASE.includes(found!.status.status) || (found!.status.status === 'Submitted' && !found!.status.cancel_quantity));
    const refused = !!found && refusesReserved([found], report);
    if (refused) {
        return rows.map(t => t !== found ? t : { ...t, status: { ...t.status, status: 'PendingSubmit', status_code: '53',
            msg: releaseFailedText(report) } });
    }
    const old = later && !released ? undefined : found;
    if (old?.status.status === 'Failed' && report.stale) return rows;
    const code = report.market === 'futures'
        ? (typeof contract.full_code === 'string' && contract.full_code ? contract.full_code
            : old?.contract.target_code || old?.contract.code || (report.opType === 'New' ? codeHint ?? undefined : undefined))
        : contract.code;
    if (!code || (old && (old.contract.target_code || old.contract.code) !== code)) return null;
    if (old && ['Unknown', 'Reserved', 'ReleaseFailed', 'InProgress'].includes(report.outcome)
        && !['PendingSubmit', 'Inactive'].includes(old.status.status)) return rows;
    if (!old && report.opType !== 'New') return null;
    // The Cancel that states what an already ended order lost: counted once, and
    // only when it accounts for the rest (a Reject says nothing about it, #561).
    if (old && ['Cancelled', 'Filled'].includes(old.status.status) && report.opType === 'Cancel' && report.outcome === 'Ok' && report.cancelQuantity > 0
        && old.status.deal_quantity + old.status.cancel_quantity + report.cancelQuantity === old.order.quantity) {
        return rows.map(t => t !== old ? t : { ...t, status: { ...t.status, cancel_quantity: t.status.cancel_quantity + report.cancelQuantity } });
    }
    // The exchange rejected it, or cancelled it on a price change: its terms stay as
    // they were. Counts only when they add up on an order never reduced (the
    // report may count a reduction in or not); else update_status has them.
    if (old && report.outcome === 'Ended' && report.opType !== 'New') {
        if (['Cancelled', 'Filled', 'Failed'].includes(old.status.status)) return rows;
        const { deal_quantity: filled, cancel_quantity: reduced } = old.status;
        const exact = !reduced && report.quantity === old.order.quantity && report.cancelQuantity + filled === old.order.quantity;
        return rows.map(t => t !== old ? t : { ...t, status: { ...t.status, status: 'Cancelled', status_code: report.opCode,
            msg: report.opType === 'Reject' ? rejectText(report) : report.opMsg, cancel_quantity: exact ? report.cancelQuantity : reduced } });
    }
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
    if (old && report.quantity !== quantity && !futuresOperationQuantity && !released) return null;
    const deals = old?.status.deal_quantity ?? 0;
    if (old && ['Cancelled', 'Filled'].includes(old.status.status)) return rows;
    let cancelled = old?.status.cancel_quantity ?? 0;
    if (report.outcome === 'Ended') {
        // Only adopt an exact remainder. Never infer missing fills or
        // cancellation counts from a terminal code. update_status settles it.
        if (report.cancelQuantity + deals === quantity) cancelled = report.cancelQuantity;
    } else if (report.opType === 'UpdateQty') {
        // Native 1.7.5 and 1.7.6 report cancel_quantity as this operation's
        // reduction (1.7.6 simulation: quantity 2 → UpdateQty cancel 1, order 1).
        // With no fills, its post-reduction order_quantity gives an idempotent
        // absolute total. Its meaning after fills is not yet wire-verified.
        if (deals > 0 || !num(rec(body?.status)?.order_quantity) || report.orderQuantity > quantity) return null;
        const absoluteCancelled = quantity - report.orderQuantity;
        // an older reduction than the one known: its lots are in there
        if (old && report.stale && absoluteCancelled <= cancelled) return rows;
        if (absoluteCancelled < cancelled || report.cancelQuantity > absoluteCancelled) return null;
        cancelled = absoluteCancelled;
    } else if (report.opType === 'Cancel') {
        // Only confirm when known fills and this cancellation account for the
        // whole original order; missing reports require manual reconciliation.
        cancelled += report.cancelQuantity;
        if (cancelled + deals !== quantity) return null;
    }
    if (!quantity || deals + cancelled > quantity) return null;
    const status = statusOf(quantity, deals, cancelled);
    // Changing an order that is still reserved does not release it.
    const unreleased = old?.status.status === 'PreSubmitted' && status === 'Submitted'
        && (!report.ordno || report.ordno === old.order.ordno)
        && ['UpdatePrice', 'UpdateQty'].includes(report.opType);
    const next: AccountedTrade = {
        account,
        contract: { code, security_type: contract.security_type as 'STK' | 'FUT' | 'OPT' | 'WRT',
            exchange: contract.exchange as 'TSE' | 'OTC' | 'OES' | 'TAIFEX', target_code: null },
        order: { ...old?.order, id: report.id, seqno: report.seqno, ordno: report.ordno || old?.order.ordno || '',
            action: report.action as 'Buy' | 'Sell', price: old && report.stale ? old.order.price : report.price, quantity,
            order_lot: report.orderLot, octype: report.ocType, account,
            // 股票委託回報帶 order_cond（不帶 daytrade_short）：SSE 比 HTTP 回應早到時也有信用條件
            ...(report.market === 'stock' && report.orderCond ? { order_cond: report.orderCond } : {}),
            ...(['LMT', 'MKT', 'MKP'].includes(report.priceType) ? { price_type: report.priceType } : {}),
            ...(['ROD', 'IOC', 'FOK'].includes(report.orderType) ? { order_type: report.orderType as 'ROD' | 'IOC' | 'FOK' } : {}),
            ...(typeof order.custom_field === 'string' ? { custom_field: order.custom_field } : {}) },
        status: { ...old?.status, id: report.id, order_ts: (later ? undefined : old?.status.order_ts) ?? report.ts,
            status: report.failed ? 'Failed'
                : report.outcome === 'Reserved' || unreleased ? 'PreSubmitted'
                : ['Unknown', 'ReleaseFailed', 'InProgress'].includes(report.outcome) ? 'PendingSubmit'
                : report.outcome === 'Ended' ? 'Cancelled' : status,
            status_code: unreleased ? old.status.status_code : report.outcome === 'ReleaseFailed' ? '53' : report.opCode, order_quantity: quantity,
            msg: unreleased ? old.status.msg : report.outcome === 'Ended' ? (report.opMsg || '委託已取消')
                : report.outcome === 'ReleaseFailed' ? releaseFailedText(report) : report.outcome === 'Unknown' ? `${report.opMsg}（代碼 ${report.opCode}），請核對委託` : report.opMsg,
            deal_quantity: deals, cancel_quantity: cancelled, modified_price: old && report.stale ? old.status.modified_price : report.modifiedPrice,
            deals: old?.status.deals ?? [] },
    };
    return found ? rows.map(t => t === found ? next : t) : [...rows, next];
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
    const old = rowOf(rows.filter(t => t.order.id === report.tradeId && t.account?.account_id === body?.account_id
        && t.account?.broker_id === body?.broker_id && t.account?.account_type === (report.market === 'stock' ? 'S' : 'F')), report);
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
    return rows.map(t => t !== old ? t : { ...t, ...(cond ? { order: { ...t.order, order_cond: cond } } : {}), status: { ...t.status, deal_quantity: quantity,
        ...(AWAITING_RELEASE.includes(t.status.status) ? { status_code: '', msg: '' } : {}),
        status: ['Cancelled', 'Filled'].includes(t.status.status) && quantity < t.order.quantity
            ? t.status.status : statusOf(t.order.quantity, quantity, t.status.cancel_quantity),
        deals: [...held, detail] } });
}

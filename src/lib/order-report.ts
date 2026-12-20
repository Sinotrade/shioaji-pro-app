// src/lib/order-report.ts — normalize SSE order_event payloads and format
// them into readable report messages（委託/成交回報）shared by the toasts,
// 通知中心 and bracket matching.
//
// The server (rshioaji) serializes `OrderEvent { state, data }` with serde's
// externally-tagged enum, so the event body sits one level under its variant
// name — NOT flat:
//   {"state":"FuturesOrder","data":{"FuturesOrder":{operation,order,status,contract}}}
//   {"state":"StockDeal","data":{"StockDeal":{trade_id,code,price,quantity,...}}}
// normalizeOrderEvent unwraps that (and tolerates legacy flat payloads) into
// a discriminated union every consumer can rely on.

import type { Action } from './types/order';
import { fmtInt, fmtPrice } from './utils/format';

// 'us'：美股（複委託 H 帳戶）的 IntlOrder／IntlDeal 回報
export type OrderMarket = 'stock' | 'futures' | 'us';

// Only domestic New uses this table. IntlOrder and all mutation reports
// retain the operation's own 00/non-00 convention. Missing is not evidence.
// Ended: the exchange cancelled what was left of an accepted order.
// ReleaseFailed: a New refused for a reserved order; a later New/00 can still
// release it, so it is no end (read from the order, not from the report).
export type OperationOutcome = 'Ok' | 'Reserved' | 'ReleaseFailed' | 'InProgress' | 'Alive' | 'Filled' | 'Ended' | 'Failed' | 'Unknown' | 'Missing';

function classifyOperation(market: OrderMarket, op: string, code: string, msg: string): OperationOutcome {
    if (!code) return 'Missing';
    if (code === '00') {
        // the exchange rejects an order it had accepted (usually after its 00)
        if (market !== 'us' && op === 'Reject') return 'Ended';
        // a reserved futures order off VPN: the only outcome read from op_msg
        if (market === 'futures' && op === 'New' && msg.trim() === '預約完成') return 'Reserved';
        return 'Ok';
    }
    // seen on IOC/FOK left unfilled and on the dynamic price band: the
    // exchange cancelled the order, not just the price change
    if (market !== 'us' && op === 'UpdatePrice' && code === '120') return 'Ended';
    if (market === 'us') return 'Failed';
    // queued, the order itself or its change: a 00 follows; '0' is not '00'
    if (op !== 'Reject' && ['0', '5', '6', '7', '25'].includes(code)) return 'InProgress';
    if (op !== 'New') return 'Failed';
    if (market === 'futures' && code.startsWith('99')) return 'Failed'; // 99Q9, 9910, …
    switch (code) {
        case '53': return 'Reserved';
        case '110': return 'Alive';
        case '111': return 'Filled'; // the deals alone supply quantities
        case '120': case '141': return 'Ended';
        case '88': case '99': case '122': return 'Failed'; // 122: the dynamic price band refused it
        default: return 'Unknown';
    }
}

/** A failed change whose code can also mean the order is over, or a Reject
 * without its 00: no evidence either way, so the listing is read. */
export const mayHaveEnded = (r: OrderReport) => r.market !== 'us' && (r.opType === 'Reject' ? r.outcome !== 'Ended'
    : r.outcome === 'Failed' && r.opType !== 'New' && ['120', '141', '9910'].includes(r.opCode));

/** Why the exchange rejected an accepted order, for its row and protection. */
export const rejectText = (r: OrderReport) => `交易所退單${r.opMsg ? `：${r.opMsg}` : ''}`;

export interface OrderReport {
    kind: 'order';
    market: OrderMarket;
    opType: string; // New | Cancel | UpdatePrice | UpdateQty | Reject
    opCode: string; // '00' = success
    opMsg: string;
    outcome: OperationOutcome;
    /** Failure of this operation only. False includes unknown and missing. */
    failed: boolean;
    code: string;
    name: string; // contract name（股票才有，期貨為空）
    action?: Action;
    price: number;
    quantity: number;
    orderType: string; // ROD/IOC/FOK
    priceType: string; // LMT/MKT/MKP
    ocType: string; // futures: Auto/New/Cover/DayTrade
    orderCond: string; // stocks: Cash/MarginTrading/ShortSelling/...
    orderLot: string; // stocks: Common/Odd/IntradayOdd/...
    id: string;
    seqno: string;
    ordno: string;
    orderQuantity: number; // status.order_quantity
    cancelQuantity: number; // status.cancel_quantity
    modifiedPrice: number; // status.modified_price（改價後的新價）
    /** Exchange time, epoch seconds. Domestic: the receive time where the
     * exchange gave none or one still to come (#561). */
    ts?: number;
    /** When this window received it, epoch seconds: the day its id belongs to. */
    receivedAt: number;
    /** Older than what is known of its order (trading-state): it adds what is
     * missing, its price is not the order's any more. */
    stale?: boolean;
    /** Shioaji 1.7.6+ opaque receipt identity (`""` when absent, e.g. history
     *  records or pre-1.7.6 servers). Not Trade.order.id nor exchange_seq. */
    eventId: string;
    /** 美股：時效（DAY／OPG／ATC…）；台股為空 */
    timeInForce?: string;
    /** 美股：原始 decimal 字串（顯示用，不經過浮點） */
    priceText?: string;
    quantityText?: string;
    /** 美股：本次操作後的委託數量（刪單後為 0） */
    orderQuantityText?: string;
    /** 美股：本次刪減的數量 */
    cancelQuantityText?: string;
    raw: unknown;
}

export interface DealReport {
    kind: 'deal';
    market: OrderMarket;
    code: string;
    action?: Action;
    price: number;
    quantity: number;
    seqno: string;
    ordno: string;
    tradeId: string;
    orderLot: string;
    ts?: number;
    /** See OrderReport. */
    receivedAt: number;
    /** See OrderReport.eventId. */
    eventId: string;
    /** 美股：原始 decimal 字串 */
    priceText?: string;
    quantityText?: string;
    raw: unknown;
}

export type OrderEventReport = OrderReport | DealReport;

type Rec = Record<string, unknown>;

function asRec(v: unknown): Rec | null {
    return v !== null && typeof v === 'object' ? (v as Rec) : null;
}

function num(v: unknown): number {
    const n = typeof v === 'string' ? Number(v) : (v as number);
    return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : '';
}

// 美股數值是 decimal 字串；舊格式可能是數字
function decText(v: unknown): string {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    return '';
}

// timestamps arrive as epoch seconds (f64), but guard against ms/ns feeds
function epochSeconds(v: unknown): number | undefined {
    const n = num(v);
    if (n <= 0) return undefined;
    if (n > 1e14) return n / 1e9; // nanoseconds
    if (n > 1e11) return n / 1e3; // milliseconds
    return n;
}

/** This computer's clock can be behind the exchange's. */
const CLOCK_SLACK = 300;
/** A report can carry no time, or the session a reservation waits for: it is
 * then known since it arrived (#561). */
const knownSince = (ts: number | undefined, receivedAt: number) =>
    ts === undefined || ts > receivedAt + CLOCK_SLACK ? receivedAt : ts;

/** Whether the order a domestic New report names is reserved as far as this
 * window knows; set by trading-state, which holds the orders. */
let reservedOrder: ((report: OrderReport) => boolean) | undefined;
export function setReservedOrderLookup(lookup: typeof reservedOrder) { reservedOrder = lookup; }
/** A refused New of a reserved order is not final: the same order can be
 * released the next trading day (seen over a weekend on VPN, #561). */
export function withReservation(r: OrderEventReport): OrderEventReport {
    return r.kind === 'order' && r.market !== 'us' && r.opType === 'New' && r.failed && reservedOrder?.(r)
        ? { ...r, outcome: 'ReleaseFailed', failed: false } : r;
}

/** The order number（委託書號）of an order: until a reserved order is released
 * the sidecar repeats the order id there, which is no order number yet (#561). */
export function realOrdno(id: string, ordno: string | undefined): string {
    return ordno && ordno !== id ? ordno : '';
}

/** Futures orders of some other channels all carry seqno 000000, so their ids
 * repeat within one account and day: only the order number tells them apart (#561). */
export const isSharedSeqno = (seqno: string | undefined) => !!seqno && /^0+$/.test(seqno);

interface NumberedReport { kind?: string; market?: string; ordno: string }
/** The order number a report names. A production futures / options deal adds
 * three characters to the five of its order (v01qs -> v01qsX1O, the SDK's
 * futures_deal_base); every other report has its order's own number. */
export const orderNumberOf = (report: NumberedReport) =>
    report.kind === 'deal' && report.market === 'futures' && report.ordno.length === 8 ? report.ordno.slice(0, 5) : report.ordno;
/** Whether a report names the order number `ordno`: whole (a paper deal
 * repeats the number, which may itself have 8 characters) or by its base. */
export const namesOrderNumber = (report: NumberedReport, ordno: string) => report.ordno === ordno || orderNumberOf(report) === ordno;

/** Whether `seen` (a report or another row) can be about `order`, which has the
 * same id and account. A number still unknown (a reservation before its
 * release) matches by the id alone. */
export function sameOrderNumber(order: { id: string; seqno: string; ordno: string }, seen: NumberedReport & { seqno: string }): boolean {
    if (!isSharedSeqno(order.seqno) && !isSharedSeqno(seen.seqno)) return true;
    if (order.seqno && seen.seqno && isSharedSeqno(order.seqno) !== isSharedSeqno(seen.seqno)) return false;
    const known = realOrdno(order.id, order.ordno);
    const named = realOrdno(order.id, seen.ordno);
    return !known || !named || namesOrderNumber({ ...seen, ordno: named }, known);
}

/** The order's id, with the order number where the id alone names several. */
export function orderRowId(order: { id: string; seqno: string; ordno: string }): string {
    const ordno = isSharedSeqno(order.seqno) ? realOrdno(order.id, order.ordno) : '';
    return ordno ? `${order.id}#${ordno}` : order.id;
}

function buildOrderReport(market: OrderMarket, body: Rec, raw: unknown): OrderReport {
    const op = asRec(body.operation) ?? {};
    const order = asRec(body.order) ?? {};
    const status = asRec(body.status) ?? {};
    const contract = asRec(body.contract) ?? {};
    const opCode = str(op.op_code);
    const opType = str(op.op_type);
    const outcome = classifyOperation(market, opType, opCode, str(op.op_msg));
    const ordno = market === 'us' ? str(order.ordno) : realOrdno(str(order.id), str(order.ordno));
    const ts = epochSeconds(status.exchange_ts), receivedAt = Date.now() / 1000;
    return {
        kind: 'order',
        market,
        opType,
        outcome,
        opCode,
        opMsg: str(op.op_msg),
        failed: outcome === 'Failed',
        code: str(contract.code) || ordno,
        name: str(contract.name),
        action: (str(order.action) || undefined) as Action | undefined,
        price: num(order.price),
        quantity: num(order.quantity),
        orderType: str(order.order_type),
        priceType: str(order.price_type),
        ocType: str(order.oc_type),
        orderCond: str(order.order_cond),
        orderLot: str(order.order_lot),
        id: str(order.id),
        seqno: str(order.seqno),
        ordno,
        orderQuantity: num(status.order_quantity),
        cancelQuantity: num(status.cancel_quantity),
        modifiedPrice: num(status.modified_price),
        ts: market === 'us' ? ts : knownSince(ts, receivedAt),
        receivedAt,
        eventId: str(body.event_id),
        ...(market === 'us' ? {
            timeInForce: str(order.time_in_force),
            priceText: decText(order.price),
            quantityText: decText(order.quantity),
            orderQuantityText: decText(status.order_quantity),
            cancelQuantityText: decText(status.cancel_quantity),
        } : {}),
        raw,
    };
}

function buildDealReport(market: OrderMarket, body: Rec, raw: unknown): DealReport {
    const ts = epochSeconds(body.ts), receivedAt = Date.now() / 1000;
    return {
        kind: 'deal',
        market,
        code: str(body.code),
        action: (str(body.action) || undefined) as Action | undefined,
        price: num(body.price),
        quantity: num(body.quantity),
        seqno: str(body.seqno),
        ordno: market === 'us' ? str(body.ordno) : realOrdno(str(body.trade_id), str(body.ordno)),
        tradeId: str(body.trade_id),
        orderLot: str(body.order_lot),
        ts: market === 'us' ? ts : ts ?? receivedAt,
        receivedAt,
        eventId: str(body.event_id),
        ...(market === 'us' ? { priceText: decText(body.price), quantityText: decText(body.quantity) } : {}),
        raw,
    };
}

const VARIANTS: [string, OrderMarket, 'order' | 'deal'][] = [
    ['StockOrder', 'stock', 'order'],
    ['StockDeal', 'stock', 'deal'],
    ['FuturesOrder', 'futures', 'order'],
    ['FuturesDeal', 'futures', 'deal'],
    // 美股：OrderState wire IORDER／IDEAL，JSON 為 IntlOrder／IntlDeal
    ['IntlOrder', 'us', 'order'],
    ['IntlDeal', 'us', 'deal'],
];

export function normalizeOrderEvent(payload: unknown): OrderEventReport | null {
    const rec = asRec(payload);
    if (!rec) return null;

    // wrapped form {state, data: {<Variant>: {...}}}
    const data = asRec(rec.data);
    if (data) {
        for (const [key, market, shape] of VARIANTS) {
            const body = asRec(data[key]);
            if (!body) continue;
            return shape === 'order'
                ? buildOrderReport(market, body, payload)
                : buildDealReport(market, body, payload);
        }
    }

    // legacy flat forms (older server builds / python-style relays)
    if (asRec(rec.operation)) {
        const order = asRec(rec.order);
        const market: OrderMarket = order && 'oc_type' in order ? 'futures' : 'stock';
        return buildOrderReport(market, rec, payload);
    }
    if (rec.code !== undefined && rec.price !== undefined) {
        const market: OrderMarket = 'security_type' in rec ? 'futures' : 'stock';
        return buildDealReport(market, rec, payload);
    }
    return null;
}

// ---- formatting（給 toast / 通知中心共用）----

export interface ReportMessage {
    kind: 'deal' | 'ok' | 'err' | 'info';
    title: string;
    lines: { text: string; dir?: 'up' | 'down' }[];
}

const OP_TITLE: Record<string, string> = {
    New: '委託成功',
    Cancel: '委託已取消',
    UpdatePrice: '改價成功',
    UpdateQty: '減量成功',
    Reject: '委託被拒',
};

const COND_LABEL: Record<string, string> = {
    Cash: '現股',
    Netting: '現股當沖',
    MarginTrading: '融資',
    ShortSelling: '融券',
    Emerging: '興櫃',
};

const OC_LABEL: Record<string, string> = {
    New: '新倉',
    Cover: '平倉',
    DayTrade: '當沖',
    // Auto 是預設，不值得佔版面
};

const LOT_LABEL: Record<string, string> = {
    Odd: '盤後零股',
    IntradayOdd: '盤中零股',
    Fixing: '定盤',
    BlockTrade: '鉅額',
};

function actionText(action?: Action): string {
    return action === 'Buy' ? '買進' : action === 'Sell' ? '賣出' : '';
}

function actionDir(action?: Action): 'up' | 'down' | undefined {
    return action === 'Buy' ? 'up' : action === 'Sell' ? 'down' : undefined;
}

function unitText(r: { market: OrderMarket; orderLot?: string }): string {
    if (r.market === 'futures') return '口';
    if (r.market === 'us') return '股';
    return r.orderLot === 'Odd' || r.orderLot === 'IntradayOdd' ? '股' : '張';
}

function symbolText(code: string, name: string): string {
    return name ? `${code} ${name}` : code;
}

function priceText(priceType: string, price: number, raw?: string): string {
    if (priceType === 'MKT') return '市價';
    if (raw && price > 0) return `@ ${raw}`;
    if (priceType === 'MKP') return '範圍市價';
    return price > 0 ? `@ ${fmtPrice(price)}` : '市價';
}

function timeText(ts?: number): string {
    if (!ts) return '';
    return new Date(ts * 1000).toLocaleTimeString('en-GB');
}

// e.g. 「ROD 融資 ｜ 委託書號 A1234 ｜ 13:45:02」
// （價格型態不重複列 — 主行已寫「@ 價格」或「市價」）
function orderMeta(r: OrderReport): string {
    const cond =
        r.market === 'futures'
            ? OC_LABEL[r.ocType] ?? ''
            : [COND_LABEL[r.orderCond] ?? '', LOT_LABEL[r.orderLot] ?? '']
                  .filter(Boolean)
                  .join(' ');
    const spec = r.market === 'us'
        ? ['美股', r.timeInForce, r.priceType && !['LMT', 'MKT'].includes(r.priceType) ? r.priceType : ''].filter(Boolean).join(' ')
        : [r.orderType, cond].filter(Boolean).join(' ');
    return [spec, r.ordno ? `委託書號 ${r.ordno}` : '', timeText(r.ts)]
        .filter(Boolean)
        .join(' ｜ ');
}

export function failureTitle(r: OrderReport): string {
    switch (r.opType) {
        case 'Cancel': return '刪單失敗';
        case 'UpdatePrice': return '改價失敗';
        case 'UpdateQty': return '改量失敗';
        case 'Reject': return r.market === 'us' ? '委託失敗' : '交易所退單';
        default: return '委託失敗';
    }
}

/** A reserved order whose release was refused, for its row and reports. */
export const RELEASE_FAILED = '預約異常，待確認';

const IN_PROGRESS_TITLE: Record<string, string> = { Cancel: '刪單處理中', UpdatePrice: '改價處理中', UpdateQty: '改量處理中' };

export function reportInfoTitle(r: OrderReport): string | undefined {
    switch (r.outcome) {
        case 'Reserved': return '委託預約中';
        case 'ReleaseFailed': return RELEASE_FAILED;
        case 'InProgress': return IN_PROGRESS_TITLE[r.opType] ?? '委託處理中';
        case 'Filled': return '委託已成交';
        case 'Ended': return '委託已取消';
        case 'Unknown': return '委託待確認';
    }
}

export function describeOrderReport(r: OrderEventReport): ReportMessage {
    if (r.kind === 'deal') {
        const line = [
            actionText(r.action),
            r.code,
            `${r.quantityText || fmtInt(r.quantity)} ${unitText(r)}`,
            `@ ${r.priceText || fmtPrice(r.price)}`,
        ]
            .filter(Boolean)
            .join(' ');
        const meta = [r.ordno ? `委託書號 ${r.ordno}` : '', timeText(r.ts)]
            .filter(Boolean)
            .join(' ｜ ');
        return {
            kind: 'deal',
            title: `成交回報 ${r.code}`,
            lines: [
                { text: line, dir: actionDir(r.action) },
                ...(meta ? [{ text: meta }] : []),
            ],
        };
    }

    const symbol = symbolText(r.code, r.name);
    const unit = unitText(r);
    const qtyText = (n: number, raw?: string) => raw || fmtInt(n);
    const act = actionText(r.action);
    const dir = actionDir(r.action);

    if (r.failed || r.opType === 'Reject') {
        return {
            kind: 'err',
            title: `${failureTitle(r)} ${r.code}`,
            lines: [
                {
                    text: [act, symbol, `${qtyText(r.quantity, r.quantityText)} ${unit}`, priceText(r.priceType, r.price, r.priceText)]
                        .filter(Boolean)
                        .join(' '),
                    dir,
                },
                // 美股拒單照 op_msg 原文顯示
                { text: `${r.opMsg || '請檢查委託條件'}（代碼 ${r.opCode}）` },
                ...(r.opType === 'Reject' && mayHaveEnded(r) ? [{ text: '請到「委託」分頁核對，確認前請勿重送' }] : []),
            ],
        };
    }

    let main: string;
    switch (r.outcome === 'Ended' || (r.outcome === 'InProgress' && r.opType !== 'UpdatePrice') ? 'New' : r.opType) {
        case 'Cancel': {
            const qty = r.cancelQuantity > 0 ? qtyText(r.cancelQuantity, r.cancelQuantityText) : qtyText(r.quantity, r.quantityText);
            main = [act, symbol, `已取消 ${qty} ${unit}`]
                .filter(Boolean)
                .join(' ');
            break;
        }
        case 'UpdatePrice': {
            const to = r.modifiedPrice > 0 ? r.modifiedPrice : r.price;
            main = [act, symbol, `${fmtInt(r.quantity)} ${unit}`, `改價 → ${fmtPrice(to)}`]
                .filter(Boolean)
                .join(' ');
            break;
        }
        case 'UpdateQty': {
            const cut = r.cancelQuantity;
            main = [
                act,
                symbol,
                cut > 0 ? `減量 ${qtyText(cut, r.cancelQuantityText)} ${unit}` : '數量已更新',
            ]
                .filter(Boolean)
                .join(' ');
            break;
        }
        default:
            // New（或未知 op — 照委託內容顯示）
            main = [act, symbol, `${qtyText(r.quantity, r.quantityText)} ${unit}`, priceText(r.priceType, r.price, r.priceText)]
                .filter(Boolean)
                .join(' ');
    }

    const info = reportInfoTitle(r);
    const lines: ReportMessage['lines'] = [{ text: main, dir }];
    if (r.outcome === 'Unknown' || r.outcome === 'ReleaseFailed') {
        lines.push({ text: `${r.opMsg}（代碼 ${r.opCode}）` }, { text: '請到「委託」分頁核對，確認前請勿重送' });
    }
    // a cancel by the exchange says why: not the user's own
    if (r.market !== 'us' && r.opType === 'Cancel' && r.outcome !== 'InProgress' && r.opMsg) lines.push({ text: r.opMsg });
    if (r.outcome === 'Ended') lines.push({ text: `未成交的數量已由交易所取消${r.opMsg ? `：${r.opMsg}` : ''}（代碼 ${r.opCode}）` });
    const meta = orderMeta(r);
    if (meta) lines.push({ text: meta });
    return {
        kind: info ? 'info' : 'ok',
        title: info ?? `${OP_TITLE[r.opType] ?? '委託回報'} ${r.code}`,
        lines,
    };
}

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

import { isRefusalReport } from './order-refusal';
import { hasOrderNo } from './order-status-label';
import type { Action } from './types/order';
import { fmtInt, fmtPrice } from './utils/format';

// 'us'：美股（複委託 H 帳戶）的 IntlOrder／IntlDeal 回報
export type OrderMarket = 'stock' | 'futures' | 'us';

export interface OrderReport {
    kind: 'order';
    market: OrderMarket;
    opType: string; // New | Cancel | UpdatePrice | UpdateQty | Reject
    opCode: string; // '00' = success
    opMsg: string;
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
    ts?: number; // exchange timestamp, epoch seconds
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
    /** See OrderReport.eventId. */
    eventId: string;
    /** 美股：原始 decimal 字串 */
    priceText?: string;
    quantityText?: string;
    raw: unknown;
}

export type OrderEventReport = OrderReport | DealReport;

/** 正式期權成交書號多三碼。只供回查委託，成交識別仍用完整書號。 */
export function orderLookupOrdno(r: OrderEventReport): string {
    return r.kind === 'deal' && r.market === 'futures' && r.ordno.length === 8 ? r.ordno.slice(0, 5) : r.ordno;
}

export function isFuturesReservation(r: OrderReport): boolean {
    return r.market === 'futures' && r.opType === 'New' && r.opCode === '00' && r.opMsg?.trim() === '預約完成';
}

export function isExchangeReturn(r: OrderReport): boolean {
    return r.market === 'futures' && r.opType === 'Reject' && r.opCode === '00';
}

export function orderFailureTitle(r: OrderReport): string {
    if (r.market !== 'us') {
        if (isExchangeReturn(r)) return '交易所退單';
        if (r.opType === 'Cancel') return '刪單被拒';
        if (r.opType === 'UpdatePrice') return '改價被拒';
        if (r.opType === 'UpdateQty') return '減量被拒';
    }
    return r.opType === 'New' && r.failed && !isRefusalReport(r) ? '委託結果未確認' : '委託失敗';
}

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

function buildOrderReport(market: OrderMarket, body: Rec, raw: unknown): OrderReport {
    const op = asRec(body.operation) ?? {};
    const order = asRec(body.order) ?? {};
    const status = asRec(body.status) ?? {};
    const contract = asRec(body.contract) ?? {};
    const opCode = str(op.op_code);
    return {
        kind: 'order',
        market,
        opType: str(op.op_type),
        opCode,
        opMsg: str(op.op_msg),
        failed: !!opCode && opCode !== '00',
        code: str(contract.code) || str(order.ordno),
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
        ordno: str(order.ordno),
        orderQuantity: num(status.order_quantity),
        cancelQuantity: num(status.cancel_quantity),
        modifiedPrice: num(status.modified_price),
        ts: epochSeconds(status.exchange_ts),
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
    return {
        kind: 'deal',
        market,
        code: str(body.code),
        action: (str(body.action) || undefined) as Action | undefined,
        price: num(body.price),
        quantity: num(body.quantity),
        seqno: str(body.seqno),
        ordno: str(body.ordno),
        tradeId: str(body.trade_id),
        orderLot: str(body.order_lot),
        ts: epochSeconds(body.ts),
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
    return [spec, hasOrderNo(r.ordno, r.id) ? `委託書號 ${r.ordno}` : '', timeText(r.ts)]
        .filter(Boolean)
        .join(' ｜ ');
}

/** `remaining`：委託列目前的未成交量（trading-state 的 reportedOrderRemaining）。改價回報的
 * 數量在期貨是原委託口數，不扣減量與成交，所以改價只寫委託列的未成交量，不知道就不寫。 */
export function describeOrderReport(r: OrderEventReport, remaining?: number): ReportMessage {
    if (r.kind === 'deal') {
        const line = [
            actionText(r.action),
            r.code,
            `${r.quantityText || fmtInt(r.quantity)} ${unitText(r)}`,
            `@ ${r.priceText || fmtPrice(r.price)}`,
        ]
            .filter(Boolean)
            .join(' ');
        const meta = [hasOrderNo(r.ordno, r.tradeId) ? `委託書號 ${r.ordno}` : '', timeText(r.ts)]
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
            title: `${orderFailureTitle(r)} ${r.code}`,
            // 退單的價格是交易所上下限，數量是 0，兩者都不是原委託內容。
            lines: isExchangeReturn(r) ? [{ text: [act, symbol].join(' ').trim(), dir }, { text: r.opMsg }] : [
                {
                    text: [act, symbol, `${qtyText(r.quantity, r.quantityText)} ${unit}`, priceText(r.priceType, r.price, r.priceText)]
                        .filter(Boolean)
                        .join(' '),
                    dir,
                },
                // 美股拒單照 op_msg 原文顯示
                { text: `${r.opMsg || '請檢查委託條件'}（代碼 ${r.opCode}）` },
            ],
        };
    }

    let main: string;
    switch (r.opType) {
        case 'Cancel': {
            const qty = r.cancelQuantity > 0 ? qtyText(r.cancelQuantity, r.cancelQuantityText) : qtyText(r.quantity, r.quantityText);
            main = [act, symbol, `已取消 ${qty} ${unit}`]
                .filter(Boolean)
                .join(' ');
            break;
        }
        case 'UpdatePrice': {
            const to = r.modifiedPrice > 0 ? r.modifiedPrice : r.price;
            const left = r.market === 'us' ? r.quantity : remaining;
            main = [act, symbol, left ? `${fmtInt(left)} ${unit}` : '', `改價 → ${fmtPrice(to)}`]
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

    const meta = orderMeta(r);
    const reserved = isFuturesReservation(r) && !hasOrderNo(r.ordno, r.id);
    return {
        kind: reserved ? 'info' : 'ok',
        title: `${reserved ? '委託預約中' : OP_TITLE[r.opType] ?? '委託回報'} ${r.code}`,
        lines: [{ text: main, dir }, ...(meta ? [{ text: meta }] : [])],
    };
}

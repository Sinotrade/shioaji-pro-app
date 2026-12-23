// src/lib/types/order.ts — order/trade shapes

import type { ContractBase } from './contract';

export type Action = 'Buy' | 'Sell';
export type OrderType = 'ROD' | 'IOC' | 'FOK';
export type StockPriceType = 'LMT' | 'MKT';
export type FuturesPriceType = 'LMT' | 'MKT' | 'MKP';
export type FuturesOCType = 'Auto' | 'New' | 'Cover' | 'DayTrade';
export type StockOrderLot =
    | 'Common'
    | 'BlockTrade'
    | 'Fixing'
    | 'Odd'
    | 'IntradayOdd';
// 信用/借券條件：SBLShort=一般借券賣出（委託類別5）、
// SBLShortPriceExempt=價格豁免借券賣出（委託類別6，特殊金融商品）
export type StockOrderCond =
    | 'Cash'
    | 'MarginTrading'
    | 'ShortSelling'
    | 'SBLShort'
    | 'SBLShortPriceExempt';
export type OrderStatusName =
    | 'Cancelled'
    | 'Filled'
    | 'PartFilled'
    | 'Inactive'
    | 'Failed'
    | 'PendingSubmit'
    | 'PreSubmitted'
    | 'Submitted';

export interface StockOrderReq {
    action: Action;
    price: number;
    quantity: number;
    price_type: StockPriceType;
    order_type: OrderType;
    order_lot?: StockOrderLot;
    order_cond?: StockOrderCond;
    daytrade_short?: boolean;
    custom_field?: string; // tag for app-managed orders (e.g. grid)
}

export interface FuturesOrderReq {
    action: Action;
    price: number;
    quantity: number;
    price_type: FuturesPriceType;
    order_type: OrderType;
    octype?: FuturesOCType;
    custom_field?: string;
}

export interface Deal {
    seq: string;
    price: number;
    quantity: number;
    ts: number;
}

export interface OrderResult {
    id: string;
    seqno: string;
    ordno: string;
    action: Action;
    price: number;
    quantity: number;
    order_type?: OrderType;
    price_type?: string;
    order_lot?: string;
    octype?: string;
    /** 股票信用條件（Cash／MarginTrading／…）與現股當沖先賣 */
    order_cond?: string;
    daytrade_short?: boolean;
    custom_field?: string;
    account?: { broker_id: string; account_id: string; account_type: string };
    // 美股（H 帳戶）委託才有的欄位；台股委託不帶
    currency?: string;
    region?: string;
    session?: string;
    /** 美東交易日 yyyyMMdd */
    trade_date?: string;
    all_or_none?: boolean;
    time_in_force?: string;
}

export interface OrderStatusInfo {
    id: string;
    status: OrderStatusName;
    status_code: string;
    order_ts?: number;
    order_quantity: number;
    deal_quantity: number;
    cancel_quantity: number;
    modified_price: number;
    msg: string;
    deals: Deal[];
    /** 美股成交均價（decimal 字串，沒成交時省略） */
    avg_price?: string;
}

export interface Trade {
    contract: ContractBase & { name?: string };
    order: OrderResult;
    status: OrderStatusInfo;
}

// POST /api/v1/order/trade_cache_health（Shioaji 1.7.6+）— 只讀 sidecar
// process-local Trade cache，不呼叫券商；只有 refresh:true 的 update_status
// 能對帳 Degraded。欄位與 enum 取自 1.7.6 /openapi.json，並以 1.7.7 確認。
export type TradeCacheHealthState = 'Unknown' | 'Healthy' | 'Degraded';
export type TradeCacheHealthReasonCode =
    | 'NotSubscribed'
    | 'NoBaseline'
    | 'UntrackableEventId'
    | 'SequenceGap'
    | 'PendingReport'
    | 'ProjectionFailed';
export type TradeReportEventType = 'StockOrder' | 'StockDeal' | 'FuturesOrder' | 'FuturesDeal' | 'IntlOrder' | 'IntlDeal';
export interface TradeCacheHealth {
    state: TradeCacheHealthState;
    reasons: { event_type: TradeReportEventType; reason: TradeCacheHealthReasonCode }[];
}

// 委託列附上查詢來源帳戶（tradesPoll 按簽署帳戶 fan-out 後標記）—
// 與 AccountedPosition 同款；帳戶格式與 /auth/accounts 清單一致，
// dock 的帳戶範圍篩選比對不會因 order.account 格式差異落空
export type AccountedTrade = Trade & {
    account?: import('./portfolio').Account;
    /** 只用在結果未確認的委託（order-status-label unbookedKind）。undefined：還沒有完成的
     * 更新看過它；false：更新完仍未確認；true：使用者核對後釋放，不再算在場上 */
    released?: boolean;
};

// statuses where the order is still working (cancellable / modifiable)
export const ACTIVE_ORDER_STATUSES: ReadonlySet<string> = new Set([
    'PendingSubmit',
    'PreSubmitted',
    'Submitted',
    'PartFilled',
]);

// SSE order_event payloads are normalized in lib/order-report.ts — the
// server nests the body under its serde variant name
// ({state, data:{FuturesOrder:{...}}}); consumers get OrderEventReport.

// src/lib/types/market.ts — market data shapes (REST + SSE)

// REST /api/v1/data/snapshots — prices are JSON numbers
export interface Snapshot {
    code: string;
    exchange: string;
    datetime: string;
    open: number;
    high: number;
    low: number;
    close: number;
    average_price: number;
    buy_price: number;
    buy_volume: number;
    sell_price: number;
    sell_volume: number;
    volume: number;
    total_volume: number;
    amount: number;
    total_amount: number;
    change_price: number;
    change_rate: number;
    change_type: string;
    tick_type: string;
    volume_ratio: number;
    yesterday_volume: number;
}

// REST /api/v1/data/kbars — column arrays
export interface KBars {
    datetime: string[];
    Open: number[];
    High: number[];
    Low: number[];
    Close: number[];
    Volume: number[];
    Amount: number[];
}

export interface Candle {
    time: number; // unix seconds
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

export interface CalculatedIndexEvent {
    code: string;
    date: string;
    time: string;
    open: number;
    high: number;
    low: number;
    close: number;
    total_amount: number;
    price_chg: number;
    pct_chg: number;
    simtrade: boolean;
}

export type ContributionRanking =
    'top10' | 'abs10' | 'positive25' | 'negative25';

export interface IndexContributionEntry {
    code: string;
    price: number;
    reference: number;
    price_chg: number;
    pct_chg: number;
    points: number;
}

export interface IndexContributionEvent {
    ranking: ContributionRanking;
    code: string;
    date: string;
    time: string;
    entries: IndexContributionEntry[];
    simtrade: boolean;
}

export interface IndustryContributionEntry {
    category: string;
    points: number;
}

export interface IndustryContributionEvent {
    code: string;
    date: string;
    time: string;
    entries: IndustryContributionEntry[];
    simtrade: boolean;
    index_close: number;
    index_price_chg: number;
}

// ---- index components（shioaji 1.7.4，docs/adr/0001 查詢紀律）----

// 只型別化本 app 實際使用且已對 1.7.4 server 驗證過的組合 —
// published matrix 是固定表，其餘組合 server 端 400
export type IcGroupMetric =
    | 'contribution'
    | 'amount'
    | 'weighted_performance'
    | 'weight';

export type IcProjection =
    | { kind: 'group_metric'; metric: IcGroupMetric }
    | {
          kind: 'ranking';
          target: 'component';
          metric: 'contribution' | 'amount';
          order: 'desc' | 'positive_desc' | 'negative_asc' | 'abs_desc';
          limit: number;
          group?: string;
      };

// 排行事件的成分股列（數值已由 wire 的 decimal 字串轉為 number）
export interface IcRankingEntry {
    code: string;
    category: string;
    value: number;
    price: number;
    reference: number;
    price_chg: number;
    pct_chg: number;
    weight_pct: number; // reference_weight_ppm / 10_000
    price_source: string;
    trading_status: string;
    data_status: string;
}

export interface IcGroupRow {
    category: string;
    name: string;
    item_count: number;
    value: number;
}

// 一條 (指數, 投影) 的目前狀態 — 事件整包替換，calculated_at 新者勝
export interface IcProjectionState {
    kind: 'ranking' | 'group_metric';
    date: string;
    calculatedAt: string;
    marketPhase: string;
    simtrade: boolean;
    entries?: IcRankingEntry[];
    groups?: IcGroupRow[];
}

export type ScannerRule =
    | 'bid_near_limit_up'
    | 'bid_touch_limit_up'
    | 'limit_up_unlocked'
    | 'ask_near_limit_down'
    | 'ask_touch_limit_down'
    | 'limit_down_unlocked'
    | 'trade_price_surge'
    | 'trade_price_drop'
    | 'bid_price_surge'
    | 'ask_price_drop'
    | 'volume_burst'
    | 'simtrade'
    | 'suspend';

export type ScannerExchange = 'TSE' | 'OTC';

export interface ScannerQuote {
    code: string;
    date: string;
    time: string;
    open?: string;
    high?: string;
    low?: string;
    close?: string;
    amount_sum?: string;
    vol_sum?: number;
    diff_price?: string;
    simtrade?: boolean;
}

export type ScannerExtra = Record<string, string | number | null | undefined>;

export interface ScannerSignalEvent {
    scanner: ScannerRule;
    region: 'TW';
    security_type: 'STK';
    exchange: ScannerExchange;
    quote: ScannerQuote;
    extra: ScannerExtra;
    received_at: number;
}

export interface ScannerGapEvent {
    dropped_count: number;
    first_time: string;
    last_time: string;
    subscriptions: unknown[];
    received_at: number;
}

// REST /api/v1/data/scanner
export interface ScannerItem {
    code: string;
    name: string;
    date: string;
    /** 最後成交時間（台北，`YYYY-MM-DDTHH:mm:ss.ffffff`） */
    datetime?: string;
    close: number;
    open: number;
    high: number;
    low: number;
    change_price: number;
    change_type: number;
    average_price: number;
    price_range: number;
    rank_value: number;
    total_volume: number;
    total_amount: number;
    volume_ratio: number;
    yesterday_volume: number;
    tick_type: number;
    buy_price: number;
    sell_price: number;
}

export type ScannerType =
    | 'ChangePercentRank'
    | 'ChangePriceRank'
    | 'DayRangeRank'
    | 'VolumeRank'
    | 'AmountRank'
    | 'TickCountRank';

// SSE tick events (tick_stk / tick_fop) — Decimal fields arrive as strings
export interface SseTick {
    code: string;
    date: string;
    time: string;
    open: string;
    high: string;
    low: string;
    close: string;
    avg_price?: string;
    volume: number;
    total_volume: number;
    amount?: string;
    total_amount?: string;
    tick_type: number; // 1=buy 2=sell 0=unknown
    chg_type?: number;
    price_chg?: string;
    pct_chg?: string;
    bid_side_total_vol?: number;
    ask_side_total_vol?: number;
    underlying_price?: string;
    intraday_odd?: boolean;
    simtrade?: boolean;
    /**
     * 美股（US:CODE）才有：一般盤與延長時段的狀態。close 仍是這一筆的成交價
     * （含零股、盤前盤後，圖表與成交明細用），報價顯示改看這裡。
     */
    us?: UsTickSessionFields;
}

/** 美股 tick 的時段欄位（SDK UsTick；decimal 字串，沒有值是 ''） */
export interface UsTickSessionFields {
    session: 'Unknown' | 'PreMarket' | 'Regular' | 'AfterHours' | 'Overnight';
    /** 交易日（D＝[D−1 20:00, D 20:00) ET；夜盤 20:00 後的成交屬下一個交易日） */
    tradeDate?: string;
    /** 這筆的時間，epoch ms（和快照 ts 比新舊） */
    ts?: number;
    /** 一般盤最新價（SDK close：只有 updates_last 的成交會更新，零股、盤前盤後不動） */
    regular: string;
    /** SDK 的一般盤漲跌與幅度（基準是 reference） */
    regularChg: string;
    regularPct: string;
    /** 目前盤前或盤後時段的最新、最高、最低（只算整股），一般盤時是 '' */
    extClose: string;
    extHigh: string;
    extLow: string;
    /** 這筆有沒有更新一般盤 close（收盤競價的 session 可能是盤後，但算一般盤） */
    updatesLast?: boolean;
}

// SSE bidask events (bidask_stk / bidask_fop)
export interface SseBidAsk {
    code: string;
    date: string;
    time: string;
    bid_price: string[];
    bid_volume: number[];
    ask_price: string[];
    ask_volume: number[];
    diff_bid_vol?: number[];
    diff_ask_vol?: number[];
    intraday_odd?: boolean;
    simtrade?: boolean;
}

// Normalized SSE quote_idx event. Shioaji 1.7 sends QuoteIdxV1 fields in
// PascalCase; stream.ts converts them to this lower-case frontend shape.
// Only standard price fields are guaranteed for every exchange index.
export interface SseIndexQuote {
    code: string;
    exchange: string;
    date: string;
    time: string;
    datetime?: string;
    reference: string;
    open: string;
    high: string;
    low: string;
    close: string;
    amount_sum?: string;
    amount?: string;
    volume?: number;
    vol_sum?: number;
    count?: number;
    count_sum?: number;
    no_trade?: number;
    limit_up_count?: number;
    raise_count?: number;
    flat_count?: number;
    fall_count?: number;
    limit_down_count?: number;
    estimate_amount_sum?: string;
}

export type QuoteTypeName = 'Tick' | 'BidAsk' | 'Quote';

export interface SubscriptionResponse {
    success: boolean;
    message?: string;
    subscription?: unknown;
}

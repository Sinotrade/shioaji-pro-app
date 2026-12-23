// src/lib/types/portfolio.ts — account/position shapes

// H = 複委託（美股）帳戶；broker_id／account_id 可能和 S 相同，一律明確帶 account_type
export type AccountTypeName = 'S' | 'F' | 'H';

export interface Account {
    account_type: string;
    person_id: string;
    broker_id: string;
    account_id: string;
    signed: boolean;
    username: string;
}

export interface StockPosition {
    id: number;
    code: string;
    direction: 'Buy' | 'Sell';
    quantity: number;
    price: number;
    last_price: number;
    pnl: number;
    yd_quantity: number;
    cond?: string;
}

export interface FuturePosition {
    id: number;
    code: string;
    direction: 'Buy' | 'Sell';
    quantity: number;
    price: number;
    last_price: number;
    pnl: number;
    /** App projection only (never from the broker): open lots oldest first
     * when live fills left more than one, so a close consumes them FIFO. */
    lots?: { price: number; quantity: number; aggregate?: boolean; snapshot?: boolean }[];
    /** App projection only: a close partly consumed an aggregate broker row,
     * so the FIFO cost/P&L shown is an estimate until the next snapshot. */
    costUncertain?: boolean;
}

export type Position = StockPosition | FuturePosition;

// position_unit 回應不含帳戶欄位 — 多帳戶合併查詢時由呼叫端標上來源帳戶，
// dock 分帳戶檢視／帳戶範圍篩選都靠這個 tag
// `doubtful`（只由 App 計算）：這列股數中最多可能已經賣掉、但持倉查詢還沒扣掉的部分
export type AccountedPosition = Position & { account?: Account; reconcileReason?: string; doubtful?: number };

export interface AccountBalance {
    acc_balance: number;
    date: string;
    errmsg: string;
}

// 每帳戶保留各自最後成功快照；失敗不把其他帳戶的資料套過來。
export interface AccountFunds {
    account: Account;
    balance?: AccountBalance;
    margin?: Margin;
    updatedAt?: number;
    error?: string;
    /** 券商原始錯誤訊息（tooltip 用） */
    rawError?: string;
    /** 期貨保證金失敗為暫時性／未開放（TKAP01 6044、503、AS400）或金鑰沒有權限（403）；真錯誤時不設 */
    errorKind?: 'temporary' | 'unavailable' | 'permission';
}

export interface Margin {
    yesterday_balance: number;
    today_balance: number;
    deposit_withdrawal: number;
    fee: number;
    tax: number;
    initial_margin: number;
    maintenance_margin: number;
    margin_call: number;
    risk_indicator: number;
    royalty_revenue_expenditure: number;
    equity: number;
    equity_amount: number;
    option_openbuy_market_value: number;
    option_opensell_market_value: number;
    option_open_position: number;
    option_settle_profitloss: number;
    future_open_position: number;
    today_future_open_position: number;
    future_settle_profitloss: number;
    available_margin: number;
    plus_margin: number;
    plus_margin_indicator: number;
    security_collateral_amount: number;
    order_margin_premium: number;
    collateral_amount: number;
}

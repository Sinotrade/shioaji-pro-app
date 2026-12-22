// src/lib/credit-close.ts — 了結信用部位（#263）：融資持倉以「融資賣出」、
// 融券持倉以「融券買進（回補）」平倉，條件一律沿用那本帳，絕不換成現股。
//
// 只有兩個手動入口會用到：持倉面板的「平」（placeStockExitByShares 帶
// orderCond）與下單面板的「融券回補」。其他路徑沒有帶這裡的檢查，
// 「買進＋融券」在 placeStockOrder 照舊擋下（odd-lot 的 stockOrderProblem）。

import { SHARES_PER_LOT, isOddLot } from './odd-lot';
import { knownServerInfo } from './server-info-store';
import type { TradingState } from './trading-state';
import type { Action, StockOrderCond } from './types/order';
import { remainingWorkingOrderQuantity } from './working-order-quantity';

export type CreditCloseCond = 'MarginTrading' | 'ShortSelling';

export interface CreditCloseShape {
    account: { account_type: string; broker_id: string; account_id: string } | null | undefined;
    /** 持倉與委託的代碼 */
    code: string;
    cond: CreditCloseCond;
    /** 張 */
    lots: number;
}

export const CREDIT_NAME: Record<CreditCloseCond, string> = { MarginTrading: '融資', ShortSelling: '融券' };

/** 模擬環境的持倉與委託都不分信用別（後端負責人確認，2026-12-22） */
export const SIM_CREDIT_HINT = '模擬環境不區分現股、融資、融券，結果和正式環境不同';

export const CREDIT_CLOSE_TEXT = {
    simulation: `${SIM_CREDIT_HINT}，不能以融資、融券條件平倉；請先更新持倉，再以現股平倉`,
    shortSimulation: '模擬環境不區分融券，沒有融券持倉可以回補；融券買進會變成一般買進，未送出',
    mode: '伺服器模式（模擬／正式）尚未確認，暫不能了結融資、融券部位，請稍後再試',
    unknown: '持倉尚未確認或待對帳，無法確認融資、融券持倉；請先更新持倉',
} as const;

/** 了結這個信用條件要用的買賣方向 */
export const creditCloseAction = (cond: CreditCloseCond): Action => (cond === 'MarginTrading' ? 'Sell' : 'Buy');

/** 這個方向＋條件是不是了結信用部位；是就回傳條件 */
export function creditCloseCond(action: Action | string | undefined, cond: StockOrderCond | string | undefined): CreditCloseCond | null {
    return (cond === 'MarginTrading' || cond === 'ShortSelling') && creditCloseAction(cond) === action ? cond : null;
}

export interface CreditCloseRoom {
    /** 持倉是確認過的快照，而且這本帳沒有待對帳 */
    known: boolean;
    /** 這本帳的股數（不含其他信用條件、其他帳戶） */
    heldShares: number;
    /** 在場上同方向、同條件（或條件不明）的委託股數 */
    workingShares: number;
}

type AccountKey = { account_type: string; broker_id: string; account_id: string };
const same = (x: Partial<AccountKey> | null | undefined, a: AccountKey) => !!x && x.broker_id === a.broker_id
    && x.account_id === a.account_id && (x.account_type === undefined || x.account_type === a.account_type);

/** `skip`：呼叫端另外扣掉的委託 */
export function creditCloseRoom(o: Omit<CreditCloseShape, 'lots'>, state: TradingState, skip?: ReadonlySet<string>): CreditCloseRoom {
    const a = o.account;
    if (!a || a.account_type !== 'S' || !o.code) return { known: false, heldShares: 0, workingShares: 0 };
    const q = state.queries?.positions;
    const rows = state.positions.filter(p => p.account && same(p.account, a) && p.code === o.code
        && 'cond' in p && p.cond === o.cond);
    const side: Action = creditCloseAction(o.cond) === 'Sell' ? 'Buy' : 'Sell';
    const known = !!q && q.updatedAt !== null && !q.needsReconcile
        && !(state.positionIssues ?? []).some(i => i.code === o.code && (!i.account || same(i.account, a)) && (i.condition === undefined || i.condition === o.cond))
        && rows.every(p => !p.reconcileReason && p.direction === side && Number.isSafeInteger(p.quantity) && p.quantity > 0);
    const action = creditCloseAction(o.cond);
    const workingShares = state.trades.filter(t => (t.account ? same(t.account, a) : same(t.order.account, a))
        && (t.contract.target_code || t.contract.code) === o.code && t.order.action === action && !skip?.has(t.order.id)
        // 條件不明的同方向委託也扣（寧可少算可平量）
        && (!t.order.order_cond || t.order.order_cond === o.cond) && !isOddLot(t.order.order_lot))
        .reduce((s, t) => s + remainingWorkingOrderQuantity(t) * SHARES_PER_LOT, 0);
    return { known, heldShares: known ? rows.reduce((s, p) => s + p.quantity, 0) : 0, workingShares };
}

/** 這本信用帳現在還能了結的整張數（未確認回 null） */
export function creditCloseLots(o: Omit<CreditCloseShape, 'lots'>, state: TradingState): number | null {
    const r = creditCloseRoom(o, state);
    return r.known ? Math.max(0, Math.floor((r.heldShares - r.workingShares) / SHARES_PER_LOT)) : null;
}

/** 不能了結的白話原因；可以送回 null。送出前（確認之後）要再問一次。 */
export function creditCloseProblem(o: CreditCloseShape, state: TradingState,
    simulation: boolean | undefined = knownServerInfo()?.simulation): string | null {
    const name = CREDIT_NAME[o.cond];
    if (simulation === true) return o.cond === 'ShortSelling' ? CREDIT_CLOSE_TEXT.shortSimulation : CREDIT_CLOSE_TEXT.simulation;
    if (simulation !== false) return CREDIT_CLOSE_TEXT.mode;
    if (!Number.isSafeInteger(o.lots) || o.lots <= 0) return `${name}部位只能以整張平倉`;
    const r = creditCloseRoom(o, state);
    if (!r.known) return CREDIT_CLOSE_TEXT.unknown;
    const verb = o.cond === 'ShortSelling' ? '回補' : '平倉';
    if (r.heldShares <= 0) return `這個帳戶沒有 ${o.code} 的${name}持倉，不能以${name}${o.cond === 'ShortSelling' ? '買進' : '賣出'}${verb}`;
    const room = Math.max(0, Math.floor((r.heldShares - r.workingShares) / SHARES_PER_LOT));
    if (o.lots > room) {
        return r.workingShares > 0
            ? `${o.code} ${name}持倉已有在場上的同方向委託，扣掉後數量超過可${verb}的張數；請先刪除或減量那些委託`
            : `${o.code} 的數量超過${name}持倉可${verb}的整張數，請減少數量`;
    }
    return null;
}

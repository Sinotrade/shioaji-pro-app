import { dayEnd } from './conditional/session';
import { mayBeWorking } from './order-refusal';
import { tradeStatusLabel, unbookedKind } from './order-status-label';
import { ACTIVE_ORDER_STATUSES, type AccountedTrade, type Trade } from './types/order';

/** 結果未確認的委託不再算在場上：使用者核對後釋放，或那筆委託的交易日已結束
 * （最晚的盤後零股、定價交易到 14:30；收盤後下的單算下一個平日）。 */
export function unconfirmedOver(trade: AccountedTrade): boolean {
    if (unbookedKind(trade) !== 'unconfirmed') return false;
    const ts = trade.status.order_ts;
    return trade.released === true || (!!ts && Date.now() > dayEnd(ts * 1000, 'stock') + 3600_000);
}

/** 委託顯示用剩餘量；減量累計在 cancel_quantity，不會改寫原始 order.quantity。 */
export function remainingWorkingOrderQuantity(trade: Trade): number {
    if (!mayBeWorking(trade) || unconfirmedOver(trade)) return 0;
    const { quantity } = trade.order;
    const { deal_quantity, cancel_quantity } = trade.status;
    if (![quantity, deal_quantity, cancel_quantity].every(n => Number.isFinite(n) && n >= 0)) return 0;
    return Math.max(0, quantity - deal_quantity - cancel_quantity);
}

/** 委託列的狀態文字：狀態仍有效但已沒有未成交量時寫「無未成交量」。 */
export function orderRowStatusLabel(trade: Trade): string {
    return ACTIVE_ORDER_STATUSES.has(trade.status.status) && !unconfirmedOver(trade) && remainingWorkingOrderQuantity(trade) === 0
        ? '無未成交量' : tradeStatusLabel(trade);
}

import { tradeStatusLabel, unbookedKind } from './order-status-label';
import { ACTIVE_ORDER_STATUSES, type Trade } from './types/order';

/** 委託顯示用剩餘量；減量累計在 cancel_quantity，不會改寫原始 order.quantity。
 * 結果未確認的委託不算在場上，也不佔持股。 */
export function remainingWorkingOrderQuantity(trade: Trade): number {
    if (!ACTIVE_ORDER_STATUSES.has(trade.status.status) || unbookedKind(trade) === 'unconfirmed') return 0;
    const { quantity } = trade.order;
    const { deal_quantity, cancel_quantity } = trade.status;
    if (![quantity, deal_quantity, cancel_quantity].every(n => Number.isFinite(n) && n >= 0)) return 0;
    return Math.max(0, quantity - deal_quantity - cancel_quantity);
}

/** 委託列的狀態文字：狀態仍有效但已沒有未成交量時寫「無未成交量」。 */
export function orderRowStatusLabel(trade: Trade): string {
    return ACTIVE_ORDER_STATUSES.has(trade.status.status) && unbookedKind(trade) !== 'unconfirmed'
        && remainingWorkingOrderQuantity(trade) === 0 ? '無未成交量' : tradeStatusLabel(trade);
}

// src/lib/conditional/exit-intent.ts — #403 whether an order the 條件單
// panel creates (觸價單, a 二擇一 leg, 指定時間送單) only closes a stock
// position the App sees now. Same rule as a flash-ladder trigger
// (flash-trigger `triggerIntent`): such an order is an exit — no opening
// risk checks (當日虧損上限 etc.), like a chart stop / take. Anything else,
// or anything unknown, stays an entry.
//
// The exit is still checked when it fires: the window engine applies the
// entry's risk checks when nothing is left to reduce (trigger-engine
// `stockExitOpens`); the background engine sends a stock exit only against
// the broker position it reads then, and never opens one.

import { positionEffect, triggerIntent } from '../flash-trigger';
import { accountCoverRoom } from '../flash-order-totals';
import { isOddLot, SHARES_PER_LOT } from '../odd-lot';
import { getTradingState, type TradingState } from '../trading-state';
import type { Action, StockOrderCond, StockOrderLot } from '../types/order';

export interface PanelOrderShape {
    account: { account_type: string; broker_id: string; account_id: string } | null | undefined;
    /** tradable code (target_code || code) */
    orderCode: string;
    orderLot?: StockOrderLot;
    action: Action;
    quantity: number;
    orderCond?: StockOrderCond;
    daytradeShort?: boolean;
}

/** 'exit' when the whole quantity closes what is held now:
 * - a 現股 sell within the confirmed 現股 shares held (only plain 現股 rows
 *   of the product; unknown holdings are none);
 * - a 現股 buy within today's 當沖先賣 still to cover (from the order and fill
 *   reports, flash-order-totals `accountCoverRoom`; unknown orders: none).
 * Futures, 融資／融券 and 當沖先賣 orders are entries here. */
export function panelStockIntent(o: PanelOrderShape, state: TradingState = getTradingState(), nowMs = Date.now()): 'entry' | 'exit' {
    const a = o.account;
    if (!a || a.account_type !== 'S' || !o.orderCode || !(o.quantity > 0)) return 'entry';
    const odd = isOddLot(o.orderLot);
    const unit = odd ? 1 : SHARES_PER_LOT;
    const known = (q: TradingState['queries'][keyof TradingState['queries']] | undefined) => !!q && q.updatedAt !== null && !q.needsReconcile;
    let held = 0;
    let exitSafe = false;
    if (o.action === 'Sell' && known(state.queries?.positions)) {
        const rows = state.positions.filter(p => p.account && p.account.account_type === a.account_type
            && p.account.broker_id === a.broker_id && p.account.account_id === a.account_id && p.code === o.orderCode);
        // the flash ladder's rule: one direction, whole positive quantities, all 現股
        exitSafe = rows.length > 0 && rows.every(p => Number.isInteger(p.quantity) && p.quantity > 0)
            && new Set(rows.map(p => p.direction)).size === 1 && rows.every(p => 'cond' in p && p.cond === 'Cash');
        const shares = rows.reduce((s, p) => s + (p.direction === 'Sell' ? -p.quantity : p.quantity), 0);
        held = shares / unit;
    }
    const coverRoom = o.action === 'Buy' && known(state.queries?.orders)
        ? accountCoverRoom(state.trades, a, o.orderCode, odd, nowMs) : 0;
    return triggerIntent({ market: 'S', effect: positionEffect(held, o.action, o.quantity), exitSafe,
        action: o.action, qty: o.quantity, credit: { orderCond: o.orderCond, daytradeShort: o.daytradeShort }, coverRoom }).role;
}

/** The role field of a new panel order: `role: 'entry'` for an entry,
 * nothing for an exit (a protective order, as a flash-ladder exit). */
export function panelRoleFields(o: PanelOrderShape, state?: TradingState, nowMs?: number): { role?: 'entry' } {
    return panelStockIntent(o, state, nowMs) === 'exit' ? {} : { role: 'entry' };
}

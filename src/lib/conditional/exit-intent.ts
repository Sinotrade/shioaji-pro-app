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
import { remainingWorkingOrderQuantity } from '../working-order-quantity';
import { accountCoverRoom } from '../flash-order-totals';
import { creditCloseCond, creditCloseRoom } from '../credit-close';
import { isOddLot, SHARES_PER_LOT } from '../odd-lot';
import { getTradingState, type TradingState } from '../trading-state';
import type { AccountedTrade, Action, FuturesOCType, StockOrderCond, StockOrderLot } from '../types/order';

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

// ---- #478 manual orders under the daily-loss limit ----

/** Why a manual order is not a close the daily-loss limit lets through. */
export type ManualExitReason =
    /** positions or orders are not a confirmed snapshot: whether it closes is unknown */
    | 'unknown'
    /** 融資／融券／當沖先賣 (stocks) — not a close here */
    | 'credit'
    /** a futures 新倉／當沖 position effect */
    | 'octype'
    /** nothing held that this side closes */
    | 'none'
    /** the stock rows mix credit and cash, or long and short */
    | 'mixed'
    /** more than what can be closed now (the whole order is an entry) */
    | 'over';

export interface ManualExitCheck {
    role: 'entry' | 'exit';
    reason?: ManualExitReason;
    /** what can be closed now, in the order's unit (when positions / orders are known) */
    room?: number;
    /** of what is held, the part working orders of the same side already take (order unit) */
    working?: number;
    unit: '口' | '張' | '股';
}

export interface ManualOrderShape extends PanelOrderShape {
    /** futures: the position effect it goes out with (缺省 自動) */
    octype?: FuturesOCType;
    /** #263 了結信用部位（持倉「平」、下單面板「融券回補」）：依那本信用帳的
     * 持倉判斷是不是平倉。沒帶時融資／融券委託照舊算新倉 */
    creditClose?: boolean;
}

type AccountKey = { account_type: string; broker_id: string; account_id: string };
const queryKnown = (q: TradingState['queries'][keyof TradingState['queries']] | undefined) => !!q && q.updatedAt !== null && !q.needsReconcile;
const sameAccount = (x: Partial<AccountKey> | null | undefined, a: AccountKey) => !!x && x.broker_id === a.broker_id
    && x.account_id === a.account_id && (x.account_type === undefined || x.account_type === a.account_type);

/** Remaining quantity of working orders of one side (an `each` per order),
 * except the orders a close hold still counts. */
function workingSide(state: TradingState, a: AccountKey, code: string, action: Action, each: (t: AccountedTrade) => number,
    skip: ReadonlySet<string> = new Set()): number {
    return state.trades.filter(t => (t.account ? sameAccount(t.account, a) : sameAccount(t.order.account, a))
        && (t.contract.target_code || t.contract.code) === code && t.order.action === action && !skip.has(t.order.id))
        .reduce((s, t) => s + remainingWorkingOrderQuantity(t) * each(t), 0);
}

// ---- closes admitted but not yet in the position view ----
//
// A close admitted under the daily-loss limit keeps its quantity until the
// position view shows it: two closes sent at once (neither in the order list
// yet), or one filled whose deal has not reached the positions, must not both
// count the same holding. Released when it was not sent, when the held
// quantity of that product changes (the fill is in), or after a while.

interface ExitHold { id: number; key: string; units: number; held: number; orderId: string | null; sent: boolean; until: number }
let holds: ExitHold[] = [];
let holdSeq = 0;
const HOLD_PENDING_MS = 120_000;
const HOLD_SENT_MS = 60_000;
const holdKey = (a: AccountKey, code: string, action: Action, cond: string) => `${a.account_type}|${a.broker_id}|${a.account_id}|${code}|${action}|${cond}`;
/** the stock book an order closes: 現股, or the credit book of a credit close */
const bookOf = (o: ManualOrderShape): string => (o.creditClose && creditCloseCond(o.action, o.orderCond)) || 'Cash';

/** Signed held quantity (shares of one stock book, contracts for futures). */
function signedHeld(state: TradingState, a: AccountKey, code: string, cond = 'Cash'): number {
    return state.positions.filter(p => p.account && sameAccount(p.account, a) && p.code === code
        && (a.account_type !== 'S' || ('cond' in p && p.cond === cond)))
        .reduce((s, p) => s + (p.direction === 'Sell' ? -p.quantity : p.quantity), 0);
}

function liveHolds(state: TradingState, a: AccountKey, code: string, action: Action, nowMs: number, cond = 'Cash'): ExitHold[] {
    const held = signedHeld(state, a, code, cond);
    const key = holdKey(a, code, action, cond);
    holds = holds.filter(h => h.until > nowMs && !(h.key === key && h.sent && h.held !== held));
    return holds.filter(h => h.key === key);
}

/** #478 Hold a close's quantity from right before it is sent. Call the
 * result with the order id once sent, `null` when it was not sent,
 * `undefined` when the outcome is unknown (kept for a while). */
export function holdManualExit(o: ManualOrderShape, state: TradingState = getTradingState(), nowMs = Date.now()): (orderId: string | null | undefined) => void {
    const a = o.account;
    if (!a || !o.orderCode || !(o.quantity > 0)) return () => undefined;
    const units = a.account_type === 'S' && !isOddLot(o.orderLot) ? o.quantity * SHARES_PER_LOT : o.quantity;
    const h: ExitHold = { id: ++holdSeq, key: holdKey(a, o.orderCode, o.action, bookOf(o)), units, held: signedHeld(state, a, o.orderCode, bookOf(o)),
        orderId: null, sent: false, until: nowMs + HOLD_PENDING_MS };
    holds = [...holds, h];
    return (orderId) => {
        if (orderId === null) { holds = holds.filter(x => x.id !== h.id); return; }
        holds = holds.map(x => x.id !== h.id ? x : { ...x, orderId: orderId ?? null, sent: true, until: Date.now() + HOLD_SENT_MS });
    };
}

/** Test hook: forget every hold. */
export function resetManualExitHolds() { holds = []; }

/**
 * #478 Whether a manual order (下單面板, 閃電下單, 平倉／反手, Agent…) only
 * closes what is held now — the daily-loss limit lets those through. The
 * same classification as a flash-ladder trigger / 條件單 exit (#404, #463,
 * `triggerIntent`), with what is closable taken from confirmed snapshots
 * and less what working orders of the same side already take:
 * - futures: 自動 or 平倉, opposite the net position, within it;
 * - a 現股 sell within the plain 現股 shares held;
 * - a 現股 buy within today's 當沖先賣 still to cover (`accountCoverRoom`);
 * - a credit close (`creditClose`, #263) within that credit book.
 * More than that is an entry as a whole (never reduced to fit); unknown
 * positions or orders are an entry.
 */
export function manualExitCheck(o: ManualOrderShape, state: TradingState = getTradingState(), nowMs = Date.now()): ManualExitCheck {
    const a = o.account;
    const futures = a?.account_type === 'F';
    const odd = !futures && isOddLot(o.orderLot);
    const unit: ManualExitCheck['unit'] = futures ? '口' : odd ? '股' : '張';
    const entry = (reason: ManualExitReason, more: Partial<ManualExitCheck> = {}): ManualExitCheck => ({ role: 'entry', reason, unit, ...more });
    if (!a || (a.account_type !== 'S' && a.account_type !== 'F') || !o.orderCode || !(o.quantity > 0)) return entry('none');
    const code = o.orderCode;
    const issue = (state.positionIssues ?? []).some(i => i.code === code && (!i.account || sameAccount(i.account, a)));
    const rows = state.positions.filter(p => p.account && sameAccount(p.account, a) && p.code === code);
    const positionsKnown = queryKnown(state.queries?.positions) && !issue && !rows.some(p => p.reconcileReason);
    const ordersKnown = queryKnown(state.queries?.orders);
    if (futures) {
        const oc = o.octype ?? 'Auto';
        if (oc !== 'Auto' && oc !== 'Cover') return entry('octype');
        if (!positionsKnown || !ordersKnown) return entry('unknown');
        const net = rows.reduce((s, p) => s + (p.direction === 'Sell' ? -p.quantity : p.quantity), 0);
        if (positionEffect(net, o.action, 1) === 'open') return entry('none', { room: 0 });
        const held = liveHolds(state, a, code, o.action, nowMs);
        const working = workingSide(state, a, code, o.action, () => 1, new Set(held.flatMap(h => h.orderId ? [h.orderId] : [])))
            + held.reduce((s, h) => s + h.units, 0);
        const room = Math.max(0, Math.abs(net) - working);
        const effect = positionEffect(o.action === 'Buy' ? -room : room, o.action, o.quantity);
        if (effect === 'reduce' && triggerIntent({ market: 'F', octype: oc, effect, exitSafe: true }).role === 'exit') {
            return { role: 'exit', room, unit };
        }
        return entry('over', { room, working: Math.min(working, Math.abs(net)) });
    }
    const creditCond = o.creditClose && !odd && !o.daytradeShort ? creditCloseCond(o.action, o.orderCond) : null;
    if (creditCond) {
        // #263 only that credit book counts, less what already closes it
        const pending = liveHolds(state, a, code, o.action, nowMs, creditCond);
        const r = creditCloseRoom({ account: a, code, cond: creditCond }, state, new Set(pending.flatMap(h => h.orderId ? [h.orderId] : [])));
        if (!r.known || !ordersKnown) return entry('unknown');
        if (r.heldShares <= 0) return entry('none', { room: 0 });
        const working = r.workingShares + pending.reduce((s, h) => s + h.units, 0);
        const room = Math.max(0, Math.floor((r.heldShares - working) / SHARES_PER_LOT));
        return o.quantity <= room ? { role: 'exit', room, unit }
            : entry('over', { room, working: Math.ceil(Math.min(working, r.heldShares) / SHARES_PER_LOT) });
    }
    const credit = { orderCond: o.orderCond, daytradeShort: o.daytradeShort };
    if ((o.orderCond && o.orderCond !== 'Cash') || o.daytradeShort) return entry('credit');
    const per = odd ? 1 : SHARES_PER_LOT;
    if (o.action === 'Sell') {
        if (!positionsKnown || !ordersKnown) return entry('unknown');
        if (rows.length === 0) return entry('none', { room: 0 });
        // the flash ladder's rule: one direction, whole positive quantities, all 現股
        const plain = rows.every(p => Number.isInteger(p.quantity) && p.quantity > 0)
            && new Set(rows.map(p => p.direction)).size === 1 && rows.every(p => 'cond' in p && p.cond === 'Cash');
        if (!plain) return entry('mixed');
        const held = rows.reduce((s, p) => s + (p.direction === 'Sell' ? -p.quantity : p.quantity), 0);
        if (held <= 0) return entry('none', { room: 0 });
        // shares: 整股 and 零股 sells draw on the same holding
        const held2 = liveHolds(state, a, code, 'Sell', nowMs);
        const working = workingSide(state, a, code, 'Sell', t => (isOddLot(t.order.order_lot) ? 1 : SHARES_PER_LOT),
            new Set(held2.flatMap(h => h.orderId ? [h.orderId] : []))) + held2.reduce((s, h) => s + h.units, 0);
        const roomShares = Math.max(0, held - working);
        const room = Math.floor(roomShares / per);
        const role = triggerIntent({ market: 'S', effect: positionEffect(roomShares / per, 'Sell', o.quantity), exitSafe: true,
            action: 'Sell', qty: o.quantity, credit, coverRoom: 0 }).role;
        if (role === 'exit') return { role, room, unit };
        return entry('over', { room, working: Math.ceil(Math.min(working, held) / per) });
    }
    if (!positionsKnown || !ordersKnown) return entry('unknown');
    // today's 當沖先賣 still to cover: working and filled cash buys in the
    // order list already taken off; closes sent but not listed yet too
    const listed = new Set(state.trades.map(t => t.order.id));
    const pending = liveHolds(state, a, code, 'Buy', nowMs).filter(h => !(h.orderId && listed.has(h.orderId)))
        .reduce((s, h) => s + h.units, 0);
    const room = Math.max(0, Math.floor((accountCoverRoom(state.trades, a, code, odd, nowMs) * per - pending) / per));
    const role = triggerIntent({ market: 'S', effect: 'open', exitSafe: false, action: 'Buy', qty: o.quantity, credit, coverRoom: room }).role;
    if (role === 'exit') return { role, room, unit };
    return entry(room > 0 ? 'over' : 'none', { room });
}

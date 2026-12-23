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
import { unbookedKind } from '../order-status-label';
import { accountCoverRoom } from '../flash-order-totals';
import { isOddLot, SHARES_PER_LOT } from '../odd-lot';
import { getTradingState, subscribeTradingState, type TradingState } from '../trading-state';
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

// ---- closes sent but not yet in the position view ----
//
// A close keeps its quantity until the position view shows it: two closes
// sent at once (neither in the order list yet), or one filled whose deal has
// not reached the positions, must not both count the same holding. Used by
// every 平倉／反手 (`closesOut`, lib/close-guard) and by closes under the
// daily-loss limit (`manualExitCheck`). It ends when the close was not sent,
// when its order ended without a fill, when the held quantity shows its
// fills, or after a while. Every window tells the others.

interface ExitHold { id: string; key: string; units: number; per: number
    /** the held quantity last seen, and how much of this close it already shows */
    held: number; shown: number
    orderId: string | null; sent: boolean; until: number
    /** its order was still open when last looked at (the odd-lot limit may rest all day) */
    open?: boolean }
let holds: ExitHold[] = [];
const HOLD_PENDING_MS = 120_000;
const HOLD_SENT_MS = 60_000;
const holdKey = (a: AccountKey, code: string, action: Action) => `${a.account_type}|${a.broker_id}|${a.account_id}|${code}|${action}`;

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-close-holds') : null;
channel?.addEventListener('message', ({ data }: MessageEvent<{ id?: unknown; hold?: ExitHold | null; ask?: boolean }>) => {
    // a window just opened: tell it what is out
    if (data?.ask) { for (const h of holds) channel.postMessage({ id: h.id, hold: h }); return; }
    if (typeof data?.id !== 'string') return;
    const known = holds.find(h => h.id === data.id);
    // this window's own count of what the positions already show stays
    putHold(data.id, data.hold && known ? { ...data.hold, held: known.held, shown: known.shown } : data.hold ?? null);
});
channel?.postMessage({ ask: true });
import.meta.hot?.dispose(() => channel?.close());
/** Closes ever sent per account + product, seen in this window. */
const sentCount = new Map<string, number>();
const productOf = (key: string) => key.slice(0, key.lastIndexOf('|'));
export const closesSent = (a: AccountKey, code: string): number => sentCount.get(productOf(holdKey(a, code, 'Buy'))) ?? 0;
function putHold(id: string, hold: ExitHold | null, tell = false) {
    if (hold && !holds.some(h => h.id === id)) sentCount.set(productOf(hold.key), (sentCount.get(productOf(hold.key)) ?? 0) + 1);
    holds = [...holds.filter(h => h.id !== id), ...(hold ? [hold] : [])];
    if (hold) watchPositions();
    if (tell) try { channel?.postMessage({ id, hold }); } catch { /* a closed channel cannot fail an order */ }
}

/** Follow the positions while a close is held: closed, then opened again,
 * must not look like a close whose fill is still missing. */
let watching: (() => void) | null = null;
function watchPositions() {
    watching ??= subscribeTradingState(() => {
        settleShown(getTradingState(), Date.now());
        if (!holds.length) { watching?.(); watching = null; }
    });
}

/** Signed held quantity (shares for 現股 rows, contracts for futures). */
function signedHeld(state: TradingState, key: string): number {
    const [account_type, broker_id, account_id, code] = key.split('|') as [string, string, string, string];
    return state.positions.filter(p => p.account && sameAccount(p.account, { account_type, broker_id, account_id }) && p.code === code
        && (account_type !== 'S' || ('cond' in p && p.cond === 'Cash')))
        .reduce((s, p) => s + (p.direction === 'Sell' ? -p.quantity : p.quantity), 0);
}

/** Books what the positions moved since last seen on the closes sent (the
 * ones with fills first), and drops those expired or fully shown. */
function settleShown(state: TradingState, nowMs: number) {
    const next = holds.map(h => {
        const t = h.orderId ? state.trades.find(x => x.order.id === h.orderId) : undefined;
        const open = !!t && closeRemaining(t, nowMs) > 0;
        // open, or just ended: its fills still have to reach the positions
        return { ...h, open, until: open || h.open ? Math.max(h.until, nowMs + HOLD_SENT_MS) : h.until };
    }).filter(h => h.until > nowMs);
    for (const key of new Set(next.map(h => h.key))) {
        const held = signedHeld(state, key);
        const mine = next.filter(h => h.key === key);
        const filled = (h: ExitHold) => (h.orderId ? state.trades.find(t => t.order.id === h.orderId)?.status.deal_quantity ?? 0 : 0) * h.per - h.shown;
        // seen from the same quantity: the same move, booked only once
        for (const from of new Set(mine.map(h => h.held))) {
            const group = mine.filter(h => h.held === from).sort((x, y) => Number(filled(y) > 0) - Number(filled(x) > 0));
            let moved = key.endsWith('|Sell') ? from - held : held - from;
            for (const h of group) {
                // not answered yet: its fill may be in the positions already, booked once it is sent
                if (!h.sent) continue;
                h.held = held;
                if (moved <= 0) continue;
                const take = Math.min(moved, h.units - h.shown);
                h.shown += take;
                moved -= take;
            }
        }
    }
    holds = next.filter(h => h.open || h.shown < h.units);
}

function liveHolds(state: TradingState, a: AccountKey, code: string, action: Action, nowMs: number): ExitHold[] {
    settleShown(state, nowMs);
    const key = holdKey(a, code, action);
    return holds.filter(h => h.key === key);
}

/** What a held close still takes: all of it until its order is listed, then
 * what is still working plus the fills the positions do not show yet. */
function heldUnits(h: ExitHold, state: TradingState, nowMs: number): number {
    const t = h.orderId ? state.trades.find(x => x.order.id === h.orderId) : undefined;
    if (!t) return h.units - h.shown;
    return closeRemaining(t, nowMs) * h.per + Math.max(0, t.status.deal_quantity * h.per - h.shown);
}

/** An IOC／FOK order never rests: one the exchange ended keeps 部分成交 (or
 * 傳送中) in the list when its cancel report is missing, and must not take
 * the holding for the rest of the day. In simulation a market order may take
 * up to a minute to fill. 結果未確認 stays until it is settled. */
const IOC_FILLED_MS = 10_000;
const IOC_OPEN_MS = 120_000;
function closeRemaining(t: AccountedTrade, nowMs: number): number {
    const left = remainingWorkingOrderQuantity(t);
    if (!left || (t.order.order_type !== 'IOC' && t.order.order_type !== 'FOK')
        || t.status.status === 'Inactive' || unbookedKind(t) === 'unconfirmed') return left;
    const deals = (t.status.deals ?? []).map(d => d.ts).filter(Number.isFinite);
    const at = deals.length ? Math.max(...deals) : t.status.order_ts;
    return at && nowMs - at * 1000 > (deals.length ? IOC_FILLED_MS : IOC_OPEN_MS) ? 0 : left;
}

/** #478 Hold a close's quantity from right before it is sent. Call the
 * result with the order id once sent, `null` when it was not sent,
 * `undefined` when the outcome is unknown (kept for a while). */
export function holdManualExit(o: ManualOrderShape, state: TradingState = getTradingState(), nowMs = Date.now()): (orderId: string | null | undefined) => void {
    const a = o.account;
    if (!a || !o.orderCode || !(o.quantity > 0)) return () => undefined;
    const per = a.account_type === 'S' && !isOddLot(o.orderLot) ? SHARES_PER_LOT : 1;
    const key = holdKey(a, o.orderCode, o.action);
    const id = `${nowMs}-${Math.random()}`; // randomUUID needs a secure page
    putHold(id, { id, key, units: o.quantity * per, per, held: signedHeld(state, key), shown: 0,
        orderId: null, sent: false, until: nowMs + HOLD_PENDING_MS }, true);
    return (orderId) => {
        const h = holds.find(x => x.id === id);
        if (orderId === null || !h) { putHold(id, null, true); return; }
        // without an id nothing in the list can end it: kept longer
        putHold(id, { ...h, orderId: orderId ?? null, sent: true, until: Date.now() + (orderId ? HOLD_SENT_MS : HOLD_PENDING_MS) }, true);
    };
}

/** A stop／take exit a protection sent (window or background engine). */
export interface SentExit { account: AccountKey; orderCode: string; action: Action; units: number; orderId?: string; unknown?: boolean }

export interface ClosesOut {
    /** shares (stocks) or contracts of this side the App itself already sent to close */
    units: number;
    /** of those: a protection's exit */
    protection: number;
    /** any of them has an unknown result */
    unknown: boolean;
    /** an own close that rests as a limit order (the odd-lot part): it can be cancelled */
    order?: AccountedTrade;
    /** other working orders of this side (ladder, ticket…): never held against a close */
    resting: number;
}

/** Closes of this account + product + side the App sent (平／反／批次／閃電／
 * 全平 buttons, stop／take exits) and that are not in the positions yet,
 * working or of unknown result. Other working orders are only counted
 * apart. A missing order row proves nothing: the held close counts.
 * `except`: an order id to leave out. */
export function closesOut(a: AccountKey, code: string, action: Action, exits: readonly SentExit[] = [], except: string | null = null,
    state: TradingState = getTradingState(), nowMs = Date.now()): ClosesOut {
    const mine = liveHolds(state, a, code, action, nowMs).filter(h => !except || h.orderId !== except);
    const own = new Set([...mine.flatMap(h => h.orderId ? [h.orderId] : []), ...(except ? [except] : [])]);
    const rows = state.trades.filter(t => (t.account ? sameAccount(t.account, a) : sameAccount(t.order.account, a))
        && (t.contract.target_code || t.contract.code) === code && t.order.action === action);
    const unitsOf = (t: AccountedTrade) => closeRemaining(t, nowMs)
        * (a.account_type === 'S' && !isOddLot(t.order.order_lot as StockOrderLot | undefined) ? SHARES_PER_LOT : 1);
    const unsettled = (t: AccountedTrade) => t.status.status === 'Inactive' || unbookedKind(t) === 'unconfirmed';
    // a protection's exit: by its order once that is listed
    const fired = exits.filter(e => sameAccount(e.account, a) && e.orderCode === code && e.action === action && !(e.orderId && own.has(e.orderId)))
        .map(e => { const row = e.orderId ? rows.find(t => t.order.id === e.orderId) : undefined; return { ...e, units: row ? unitsOf(row) : e.units }; });
    const ownRows = rows.filter(t => own.has(t.order.id) && t.order.id !== except && closeRemaining(t, nowMs) > 0);
    const counted = new Set([...own, ...fired.flatMap(e => e.orderId ? [e.orderId] : [])]);
    // could still open the other way (or be refused for lack of shares) when filled after the close
    const resting = rows.filter(t => !counted.has(t.order.id)
        && (a.account_type !== 'S' || ((!t.order.order_cond || t.order.order_cond === 'Cash') && !t.order.daytrade_short)))
        .reduce((n, t) => n + unitsOf(t), 0);
    const protection = fired.reduce((n, e) => n + e.units, 0);
    return { units: mine.reduce((n, h) => n + heldUnits(h, state, nowMs), 0) + protection, protection, resting,
        unknown: mine.some(h => h.sent && !h.orderId) || fired.some(e => e.unknown && e.units > 0) || ownRows.some(unsettled),
        order: ownRows.find(t => t.order.order_type !== 'IOC' && t.order.order_type !== 'FOK' && !unsettled(t)) };
}

/** Test hook: forget every hold. */
export function resetManualExitHolds() { holds = []; sentCount.clear(); }

/**
 * #478 Whether a manual order (下單面板, 閃電下單, 平倉／反手, Agent…) only
 * closes what is held now — the daily-loss limit lets those through. The
 * same classification as a flash-ladder trigger / 條件單 exit (#404, #463,
 * `triggerIntent`), with what is closable taken from confirmed snapshots
 * and less what working orders of the same side already take:
 * - futures: 自動 or 平倉, opposite the net position, within it;
 * - a 現股 sell within the plain 現股 shares held;
 * - a 現股 buy within today's 當沖先賣 still to cover (`accountCoverRoom`).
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
            + held.reduce((s, h) => s + heldUnits(h, state, nowMs), 0);
        const room = Math.max(0, Math.abs(net) - working);
        const effect = positionEffect(o.action === 'Buy' ? -room : room, o.action, o.quantity);
        if (effect === 'reduce' && triggerIntent({ market: 'F', octype: oc, effect, exitSafe: true }).role === 'exit') {
            return { role: 'exit', room, unit };
        }
        return entry('over', { room, working: Math.min(working, Math.abs(net)) });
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
            new Set(held2.flatMap(h => h.orderId ? [h.orderId] : []))) + held2.reduce((s, h) => s + heldUnits(h, state, nowMs), 0);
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
        .reduce((s, h) => s + h.units - h.shown, 0);
    const room = Math.max(0, Math.floor((accountCoverRoom(state.trades, a, code, odd, nowMs) * per - pending) / per));
    const role = triggerIntent({ market: 'S', effect: 'open', exitSafe: false, action: 'Buy', qty: o.quantity, credit, coverRoom: room }).role;
    if (role === 'exit') return { role, room, unit };
    return entry(room > 0 ? 'over' : 'none', { room });
}

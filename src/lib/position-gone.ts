// src/lib/position-gone.ts — is nothing left of what an exit would close?
// Only for the text of the 待確認 card: a position read soon after a fill can
// still answer the old rows, so one read that shows nothing proves nothing.

import { isOddLot, SHARES_PER_LOT } from './odd-lot';
import type { Action, StockOrderLot, Trade } from './types/order';
import type { Position } from './types/portfolio';

/** One successful position read of one account (ms). */
export interface PositionRead { start: number; end: number; rows: readonly Position[] }

/** A read this soon after a deal may not show it. */
export const DEAL_SHOWN_WITHIN_MS = 60_000;
/** Two reads closer than this say no more than one. */
export const READS_APART_MS = 5_000;
/** The broker's clock and this one may differ by this. */
const CLOCK_OFF_MS = 5_000;

interface Exit { stock: boolean; code: string; action: Action }

const heldIn = (rows: readonly Position[], x: Exit) => rows
    .filter(p => p.code === x.code && p.direction !== x.action && (!x.stock || !('cond' in p) || !p.cond || p.cond === 'Cash'))
    .reduce((s, p) => s + p.quantity, 0);

/** `trades`: the orders of this account only. */
export function confirmedGone(reads: readonly PositionRead[], trades: readonly Trade[], x: Exit): boolean {
    const last = reads.at(-1);
    if (!last) return false;
    const opened: { at: number; quantity: number }[] = [];
    const closed: { at: number; quantity: number }[] = [];
    for (const t of trades) {
        const { action, octype, order_cond, daytrade_short, order_lot } = t.order;
        const code = t.contract.target_code || t.contract.code;
        // a continuous code (TXFR1) that does not say its month may be this product
        const maybe = !x.stock && !t.contract.target_code && code.slice(0, 3) === x.code.slice(0, 3);
        const deals = (t.status.deals ?? []).map(d => ({ at: d.ts * 1000,
            quantity: d.quantity * (x.stock && !isOddLot(order_lot as StockOrderLot | undefined) ? SHARES_PER_LOT : 1) }));
        if (action !== x.action) {
            if ((code === x.code || maybe) && octype !== 'Cover') opened.push(...deals);
        } else if (code === x.code && (x.stock ? order_cond === 'Cash' && !daytrade_short : octype === 'Cover' || octype === 'Auto')) {
            closed.push(...deals);
        }
    }
    if (opened.some(d => !(d.at > 0))) return false; // when is not known
    const sum = (list: typeof opened) => list.reduce((s, d) => s + d.quantity, 0);

    // it was seen, and all of it and of what was opened since has been closed
    const seen = [...reads].reverse().find(r => heldIn(r.rows, x) > 0);
    if (seen && sum(closed.filter(d => d.at > seen.end + CLOCK_OFF_MS))
        >= heldIn(seen.rows, x) + sum(opened.filter(d => d.at >= seen.start - DEAL_SHOWN_WITHIN_MS))) return true;

    // two reads agree, both late enough to show the last deal that opened it
    const lastOpened = Math.max(0, ...opened.map(d => d.at));
    for (const r of [...reads].reverse()) {
        if (heldIn(r.rows, x) > 0 || r.start - lastOpened <= DEAL_SHOWN_WITHIN_MS) return false;
        if (last.start - r.start >= READS_APART_MS) return true;
    }
    return false;
}

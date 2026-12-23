// src/lib/conditional/position-reads.ts — what a stock 全平 may close: the
// positions this window read (stock-holdings.ts keeps them) and the fills in the
// order listing. The broker states no time for a fill to show in the positions,
// so whether a read has one is told by the numbers only.

import type { Account } from '../types/portfolio';
import type { Trade } from '../types/order';
import { unitsToShares } from '../odd-lot';
import { countHeld, dealShown, stockReads } from '../stock-holdings';

type AccountKey = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;

export const accountKey = (a: AccountKey) => `${a.account_type}:${a.broker_id}:${a.account_id}`;

/** Shares (bought +, sold -) in `lots` of a stock order; a 融資券 order fills
 * the credit position, which is left to the user. */
export const cashShares = ({ order }: Trade, lots: number) => (order.order_cond ?? 'Cash') !== 'Cash' ? 0
    : unitsToShares(lots, order.order_lot) * (order.action === 'Buy' ? 1 : -1);

export const detailedLots = (t: Trade) => (t.status.deals ?? []).reduce((a, d) => a + d.quantity, 0);

export const dealtLots = (t: Trade) => Math.max(t.status.deal_quantity || 0, detailedLots(t));

export const productOf = (t: Trade) => t.contract.target_code || t.contract.code;

/** `held` before the fills; bought (+) and sold (-) since. */
export type Counted = { held: number; buys: number; sells: number };

/** What can be closed for certain (long +, short -) when the positions show
 * `shown`: never more than that, nor than what was held before the fills and
 * every fill since. `counted`: from a read before the fills; null: there is
 * none, `before` was read when it may have missed `doubt`. */
export function closable(shown: number, counted: Counted | null, before: number, doubt: { buys: number; sells: number }): number {
    const { held, buys, sells } = counted ?? { held: before, ...doubt };
    if (shown < 0) return -closable(-shown, counted && { held: -held, buys: -sells, sells: -buys }, -before, { buys: -doubt.sells, sells: -doubt.buys }) || 0;
    if (!counted) return Math.max(0, Math.min(shown, before + doubt.sells));
    return Math.max(0, Math.min(shown, held + buys + sells));
}

export const fillKey = (t: Trade, seq: string) => `${t.order.id}:${seq}`;

/** The lots of a stock order the latest read may miss, but for an earlier read. */
export function lotsInDoubt(account: AccountKey, t: Trade, fresh: ReadonlySet<string>): { lots: number; seqs: string[] } {
    const list = stockReads(account);
    const deals = (t.status.deals ?? []).filter(d => fresh.has(fillKey(t, d.seq)) || !(d.ts > 0) || !dealShown(list, productOf(t), 'Cash', d.ts * 1000));
    return { lots: deals.reduce((a, d) => a + d.quantity, 0) + dealtLots(t) - detailedLots(t), seqs: deals.map(d => d.seq) };
}

/** Shares of a product counted from an earlier read and each fill listed today
 * (`trades`), plus `more` since; `shown`: what the positions show now. The read
 * is one from before every fill, else one that certainly has the older ones
 * (never the `fresh`, whose time is not trusted). One that cannot explain
 * `shown` is not used: something else traded too. null: no such read. */
export function heldByFills(account: AccountKey, code: string, trades: readonly Trade[], shown: number, more = 0, fresh: ReadonlySet<string> = new Set()): Counted | null {
    const mine = trades.filter(t => productOf(t) === code && cashShares(t, 1) !== 0);
    if (mine.some(t => dealtLots(t) !== detailedLots(t) || t.status.deals?.some(d => !(d.ts > 0)))) return null;
    const fills = mine.flatMap(t => (t.status.deals ?? []).map(d => ({ ts: d.ts * 1000, at: Infinity, shares: cashShares(t, d.quantity), fresh: fresh.has(fillKey(t, d.seq)) })));
    if (more) fills.push({ ts: Infinity, at: Infinity, shares: more, fresh: true });
    const counted = countHeld(stockReads(account), () => true, code, 'Cash', fills, shown);
    const sum = (sign: number) => counted!.since.reduce((a, d) => a + (d.shares * sign > 0 ? d.shares : 0), 0);
    return counted && { held: counted.held, buys: sum(1), sells: sum(-1) };
}

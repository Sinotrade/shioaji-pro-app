// src/lib/conditional/position-reads.ts — what a stock 全平 may close: the
// positions this window read (stock-holdings.ts keeps them) and the fills in the
// order listing. The broker states no time for a fill to show in the positions,
// so whether a read has one is told by the numbers only.

import type { Account } from '../types/portfolio';
import type { Trade } from '../types/order';
import { unitsToShares } from '../odd-lot';
import { heldBy, stockReads, type Held, type HeldDeal } from '../stock-holdings';

type AccountKey = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;

export const accountKey = (a: AccountKey) => `${a.account_type}:${a.broker_id}:${a.account_id}`;

/** Shares (bought +, sold -) in `lots` of a stock order; a 融資券 order fills
 * the credit position, which is left to the user. */
export const cashShares = ({ order }: Trade, lots: number) => (order.order_cond ?? 'Cash') !== 'Cash' ? 0
    : unitsToShares(lots, order.order_lot) * (order.action === 'Buy' ? 1 : -1);

export const detailedLots = (t: Trade) => (t.status.deals ?? []).reduce((a, d) => a + d.quantity, 0);

export const dealtLots = (t: Trade) => Math.max(t.status.deal_quantity || 0, detailedLots(t));

export const productOf = (t: Trade) => t.contract.target_code || t.contract.code;

export const fillKey = (t: Trade, seq: string) => `${t.order.id}:${seq}`;

/** Cash shares of a product by the positions read today and the fills listed
 * (`trades`), plus `more` since; `fresh`: fills not in an earlier listing, so
 * their own time does not prove anything. null: held in a way that is unclear. */
export function heldByFills(account: AccountKey, code: string, trades: readonly Trade[], more = 0, fresh: ReadonlySet<string> = new Set()): Held | null {
    const fills: HeldDeal[] = [];
    for (const t of trades) {
        if (productOf(t) !== code || !cashShares(t, 1)) continue;
        for (const d of t.status.deals ?? []) {
            const known = d.ts > 0;
            fills.push({ ts: known ? d.ts * 1000 : 0, at: known ? Infinity : 0, shares: cashShares(t, d.quantity), fresh: !known || fresh.has(fillKey(t, d.seq)) });
        }
        // filled, but not said when: any read may miss it
        const rest = dealtLots(t) - detailedLots(t);
        if (rest > 0) fills.push({ ts: 0, at: 0, shares: cashShares(t, rest), fresh: true });
    }
    if (more) fills.push({ ts: Infinity, at: Infinity, shares: more, fresh: true });
    return heldBy(stockReads(account), code, 'Cash', fills);
}

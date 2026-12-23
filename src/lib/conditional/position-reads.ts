// src/lib/conditional/position-reads.ts — what a stock 全平 may close: the
// positions this window read (stock-holdings.ts keeps them) and the fills in the
// order listing. The broker states no time for a fill to show in the positions,
// so whether a read has one is told by the numbers only.

import type { Account } from '../types/portfolio';
import type { Trade } from '../types/order';
import { unitsToShares } from '../odd-lot';
import { orderConditionsHint } from '../order-code-hints';
import { stockOrderConditions } from '../stock-order-conditions';
import { dealDoneBy, heldBy, stockReads, type Held, type HeldDeal, type StockDeal } from '../stock-holdings';

type AccountKey = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;

export const accountKey = (a: AccountKey) => `${a.account_type}:${a.broker_id}:${a.account_id}`;

/** Shares (bought +, sold -) in `lots` of a stock order; a 融資券 order fills
 * the credit position, which is left to the user. */
export const cashShares = ({ order }: Trade, lots: number) => (order.order_cond ?? 'Cash') !== 'Cash' ? 0
    : unitsToShares(lots, order.order_lot) * (order.action === 'Buy' ? 1 : -1);

export const detailedLots = (t: Trade) => (t.status.deals ?? []).reduce((a, d) => a + d.quantity, 0);

export const dealtLots = (t: Trade) => Math.max(t.status.deal_quantity || 0, detailedLots(t));

export const productOf = (t: Trade) => t.contract.target_code || t.contract.code;

/** When each fill was first listed here (performance.now()). */
const listed = new Map<string, number>();
const dealKey = (account: AccountKey, t: Trade, seq: string) => `${accountKey(account)}:${t.order.id}:${seq}`;

/** An order list just read: how long ago its fills were counts from here. */
export function noteListedDeals(account: AccountKey, trades: readonly Trade[]): void {
    const now = performance.now();
    for (const t of trades) for (const d of t.status.deals ?? []) {
        const key = dealKey(account, t, d.seq);
        if (!listed.has(key)) listed.set(key, now);
    }
}

/** The deals an order list states, keyed as their reports are. `complete`: it
 * states each of them. Only the App that sent a cash sell knows whether it was
 * a 當沖先賣. */
export function listedStockDeals(account: Account, trades: readonly Trade[]): { deals: StockDeal[]; complete: boolean } {
    const deals: StockDeal[] = [];
    let complete = true;
    for (const t of trades) {
        if (!dealtLots(t)) continue;
        const { id, action, order_cond: cond, order_lot: lot } = t.order;
        if (!cond || detailedLots(t) !== dealtLots(t)) complete = false;
        if (!cond) continue;
        const sent = stockOrderConditions(account, t.order) ?? orderConditionsHint(id, account);
        const short = t.order.daytrade_short ?? (sent?.cond === cond ? sent.daytradeShort : undefined);
        for (const d of t.status.deals ?? []) {
            if (!(d.ts > 0) || !d.seq) { complete = false; continue; }
            deals.push({ key: `${accountKey(account)}:${Math.floor(d.ts / 86400)}:${d.seq}:${id}`, seq: d.seq, code: productOf(t), cond, ts: d.ts * 1000,
                shares: unitsToShares(d.quantity, lot) * (action === 'Buy' ? 1 : -1),
                ...(action === 'Sell' && cond === 'Cash' ? short === undefined ? { maybeShort: true } : { opensShort: () => short } : {}) });
        }
    }
    return { deals, complete };
}

/** Cash shares of a product by the positions read today and the fills listed
 * (`trades`), plus `more` since. A fill counts as old by the exchange's time
 * heard of here, else from when it was first listed: never by the computer's
 * clock. null: held in a way that is unclear. */
export function heldByFills(account: AccountKey, code: string, trades: readonly Trade[], more = 0): Held | null {
    const now = performance.now();
    const fills: HeldDeal[] = [];
    for (const t of trades) {
        if (productOf(t) !== code || !cashShares(t, 1)) continue;
        for (const d of t.status.deals ?? []) {
            const key = dealKey(account, t, d.seq);
            const first = listed.get(key) ?? now;
            listed.set(key, first);
            const ts = d.ts > 0 ? d.ts * 1000 : 0;
            fills.push({ ts, at: ts, got: ts ? Math.min(first, dealDoneBy(ts)) : first, shares: cashShares(t, d.quantity) });
        }
        // filled, but not said when: any read may miss it
        const rest = dealtLots(t) - detailedLots(t);
        if (rest > 0) fills.push({ ts: 0, at: 0, got: now, shares: cashShares(t, rest) });
    }
    if (more) fills.push({ ts: Number.MAX_SAFE_INTEGER, at: Number.MAX_SAFE_INTEGER, got: now, shares: more });
    return heldBy(stockReads(account), code, 'Cash', fills);
}

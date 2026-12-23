// src/lib/position-ledger.ts — futures deals the position rows do not count yet.
//
// A position query has no watermark: one that finishes before the broker
// counted a deal still shows the old quantity, also when everything else is
// confirmed. Per account and contract this keeps the quantity of the last
// snapshot and the deals since. A new snapshot must show that quantity plus
// some of those deals, the oldest first when that fits; the others are not
// counted yet and stay here. (Whichever deals fit, the others add up to the
// same.) When none fit, any recent deal may still be missing: all of them are
// doubtful. Only quantities of one contract are followed: no price, no order.

export interface LedgerDeal {
    key: string;
    tradeId: string;
    action: 'Buy' | 'Sell';
    quantity: number;
    /** when it arrived (ms) */
    at: number;
}
/** `doubt`: a snapshot that no deals explain may count it or not. */
interface Entry extends LedgerDeal { inRows: boolean; doubt?: boolean }
interface Book {
    /** net quantity (long − short) of the last snapshot; null: not known */
    base: number | null;
    deals: Entry[];
}
type Owner = { broker_id: string; account_id: string; account_type: string };

/** A snapshot read this long after a deal is right about it. */
export const LEDGER_TRUST_MS = 10_000;
const MAX_DEALS = 1000;
const accounts = new Map<string, Map<string, Book>>();
const ownerKey = (a: Owner) => `${a.account_type}:${a.broker_id}:${a.account_id}`;
const signed = (d: LedgerDeal) => d.action === 'Buy' ? d.quantity : -d.quantity;

/** Deals may have been missed, or another server mode: start from the next snapshot. */
export function resetPositionLedger(): void {
    accounts.clear();
}

export function noteLedgerDeal(account: Owner, code: string, deal: LedgerDeal): void {
    const books = accounts.get(ownerKey(account));
    if (!books || !(deal.quantity > 0)) return; // no snapshot yet
    const book = books.get(code) ?? { base: 0, deals: [] };
    books.set(code, book);
    if (book.deals.some(d => d.key === deal.key)) return;
    book.deals.push({ ...deal, inRows: false });
    if (book.deals.length > MAX_DEALS) {
        const old = book.deals.splice(0, MAX_DEALS / 2);
        if (book.base !== null) book.base += old.reduce((s, d) => s + signed(d), 0);
    }
}

/** The App applied this deal to the rows itself. */
export function ledgerDealInRows(account: Owner, key: string): void {
    for (const book of accounts.get(ownerKey(account))?.values() ?? []) {
        for (const d of book.deals) if (d.key === key) d.inRows = true;
    }
}

/** The deals a snapshot counts that shows `shown`: the fewest oldest ones,
 * else any that fit. Null: none do. */
function countedIn(base: number, deals: readonly Entry[], shown: number): Set<Entry> | null {
    for (let i = 0, sum = base; i <= deals.length; i++) {
        if (sum === shown) return new Set(deals.slice(0, i));
        if (i < deals.length) sum += signed(deals[i]!);
    }
    interface Step { deal: Entry; before: Step | null }
    const reached = new Map<number, Step | null>([[base, null]]);
    for (const deal of deals) {
        for (const [sum, before] of [...reached]) {
            if (!reached.has(sum + signed(deal))) reached.set(sum + signed(deal), { deal, before });
        }
        if (!reached.has(shown)) continue;
        const counted = new Set<Entry>();
        for (let step = reached.get(shown)!; step; step = step.before!) counted.add(step.deal);
        return counted;
    }
    return null;
}

/** A snapshot replaces the rows. `net`: long − short of each contract in it;
 * `readAt`: when its query started. Returns when the last deal it does not
 * count arrived, or null when it counts them all. */
export function adoptLedgerSnapshot(account: Owner, net: ReadonlyMap<string, number>, readAt: number): number | null {
    const owner = ownerKey(account);
    const books = accounts.get(owner) ?? new Map<string, Book>();
    accounts.set(owner, books);
    let latest: number | null = null;
    for (const code of new Set([...books.keys(), ...net.keys()])) {
        const shown = net.get(code) ?? 0;
        const book = books.get(code);
        const counted = book && book.base !== null ? countedIn(book.base, book.deals, shown) : null;
        const doubt = !counted || book!.deals.some(d => d.doubt);
        const left = (book?.deals ?? []).filter(d => !counted?.has(d) && readAt - d.at < LEDGER_TRUST_MS)
            .map(d => ({ ...d, inRows: false, doubt }));
        for (const d of left) latest = Math.max(latest ?? 0, d.at);
        if (shown === 0 && !left.length) books.delete(code);
        else books.set(code, { base: shown, deals: left });
    }
    return latest;
}

/** Deals of the contract the rows do not count (`missing`, oldest first), and
 * deals they may count or not (`maybe`: no deals explained the snapshot, or
 * reported with the product code only). Null: this account has no snapshot to
 * count from. */
export function unshownFuturesDeals(account: Owner, code: string): { missing: LedgerDeal[]; maybe: LedgerDeal[] } | null {
    const books = accounts.get(ownerKey(account));
    if (!books) return null;
    const book = books.get(code);
    const product = [...books].filter(([c]) => c !== code && c !== '' && code.startsWith(c)).flatMap(([, b]) => b.deals);
    const open = book?.deals.filter(d => !d.inRows) ?? [];
    return { missing: open.filter(d => !d.doubt), maybe: [...open.filter(d => d.doubt), ...product] };
}

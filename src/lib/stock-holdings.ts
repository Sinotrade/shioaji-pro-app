// src/lib/stock-holdings.ts — what a stock account holds, by the positions
// read and the deals since.
//
// A position query has no watermark and the broker states no time for a deal to
// show in it: a read right after a full sell may still answer the old quantity.
// Nor is it known whether an old answer can come after a new one. So the numbers
// decide, never a waiting time alone: every read and deal of the day is kept,
// and what is held is a read from before the deals plus each of them. Shares,
// per product and credit condition (cash, margin and short are separate books).
import { taipeiDay } from './credit-eligibility';
import { captureServerMode, type ServerModeGuard } from './server-info-store';

type Owner = { broker_id: string; account_id: string; account_type: string };
type Row = { code?: string; direction?: string; quantity?: number; cond?: string | null };

/** A deal: `shares` bought (+) or sold (-), when the exchange matched it (ms).
 * `opensShort`: a cash sell that is, or may still turn out to be, a 當沖先賣:
 * a position of its own beside the shares held. */
export interface StockDeal { key: string; code: string; cond: string; shares: number; ts: number; opensShort?: () => boolean }
/** `at`: when it arrived here (ms). */
interface Reported extends StockDeal { at: number }
interface Read { rows: readonly Row[]; asked: number; at: number; same: ServerModeGuard }

/** With no read from before a deal, or none that explains what is shown, it counts as shown once it is this old and
 * two answered reads after that, this far apart, show the same quantity. */
export const DEAL_SHOWN_MS = 5 * 60_000;
const SAME_READS_MS = 5_000;
/** The computer's clock and the exchange's may differ by this. */
const CLOCK_SLACK_MS = 2_000;
/** Equal reads closer together than this replace each other; at most this many. */
const SPACING_MS = 15_000;
const MAX_READS = 200;
const MAX_DEALS = 1000;
/** While a read lacks a deal: read again this long after the deal arrived. */
const READ_AGAIN_MS = [10_000, 30_000, 60_000, 120_000, DEAL_SHOWN_MS + 2_000, DEAL_SHOWN_MS + 2_000 + SAME_READS_MS + 1_000];

const reads = new Map<string, Read[]>();
const deals = new Map<string, Reported[]>();
/** Every deal since then was reported here. */
let completeFrom = 0;

const ownerKey = (a: Owner) => `${a.account_type}:${a.broker_id}:${a.account_id}`;
const condOf = (r: Row) => r.cond || 'Cash';

/** Deals may have been missed: only later reads can be counted from. */
export function stockDealsMissed(): void {
    completeFrom = Date.now();
}

export function resetStockHoldings(): void {
    reads.clear();
    deals.clear();
    completeFrom = 0;
}

/** Positions of a stock account, asked for at `asked` and just answered. */
export function noteStockRead(account: Owner, rows: readonly object[], asked: number): void {
    const list = reads.get(ownerKey(account)) ?? [];
    const read: Read = { rows: rows as readonly Row[], asked, at: Date.now(), same: captureServerMode() };
    const [previous, last] = [list.at(-2), list.at(-1)];
    if (previous && last && read.at - previous.at < SPACING_MS && JSON.stringify(previous.rows) === JSON.stringify(last.rows)) list.pop();
    list.push(read);
    // the first of the day stays: it is the one from before every deal
    if (list.length > MAX_READS) list.splice(taipeiDay(list[0]!.at) === taipeiDay(read.at) ? 1 : 0, 1);
    reads.set(ownerKey(account), list);
}

export function noteStockDeal(account: Owner, deal: StockDeal): void {
    const list = deals.get(ownerKey(account)) ?? [];
    if (list.some(d => d.key === deal.key)) return;
    list.push({ ...deal, at: Date.now() });
    if (list.length > MAX_DEALS) {
        list.shift();
        stockDealsMissed();
    }
    deals.set(ownerKey(account), list);
}

/** Shares of a book: long +, short -. null: on both sides, or unclear. */
function stockHeld(rows: readonly Row[], code: string, cond: string): number | null {
    let buy = 0, sell = 0;
    for (const r of rows) {
        if (r.code !== code || condOf(r) !== cond) continue;
        if (!Number.isSafeInteger(r.quantity) || r.quantity! < 0) return null;
        if (r.direction === 'Buy') buy += r.quantity!;
        else if (r.direction === 'Sell') sell += r.quantity!;
        else return null;
    }
    return buy && sell ? null : buy - sell;
}

/** The usable reads of an account today, oldest first. */
export const stockReads = (account: Owner, now = Date.now()) =>
    (reads.get(ownerKey(account)) ?? []).filter(r => r.same() && r.at <= now && taipeiDay(r.at) === taipeiDay(now));

/** The last of `list` shows a deal of `ts`, though none is from before it. */
export function dealShown(list: readonly Read[], code: string, cond: string, ts: number): boolean {
    const last = list.at(-1), held = last && stockHeld(last.rows, code, cond);
    if (!last || held === null) return false;
    for (let i = list.length - 1; i >= 0; i--) {
        const r = list[i]!;
        if (r.asked < ts + DEAL_SHOWN_MS || stockHeld(r.rows, code, cond) !== held) return false;
        if (last.at - r.at >= SAME_READS_MS) return true;
    }
    return false;
}

/** `fresh`: only just heard of, so its own time does not prove it was shown. */
export interface HeldDeal { shares: number; ts: number; at: number; fresh?: boolean }
interface Counted { held: number; since: readonly HeldDeal[]; total: number }

/** What is held: the last read from before every one of `mine` (the book's
 * deals today), and each of them; `older`: or one that certainly has the deals
 * before it. A read that cannot explain `shown`, what the positions show now,
 * is not used: something else traded too. null: none. */
function countedFrom(all: readonly Read[], usable: (r: Read) => boolean, code: string, cond: string, mine: readonly HeldDeal[], shown: number, older: boolean): Counted | null {
    for (let i = all.length - 1; i >= 0; i--) {
        const r = all[i]!;
        const held = usable(r) ? stockHeld(r.rows, code, cond) : null;
        if (held === null) continue;
        const since = mine.filter(d => d.ts > r.at + CLOCK_SLACK_MS && d.at >= r.at);
        if (since.length < mine.length && !(older && mine.every(d => since.includes(d) || (!d.fresh && dealShown(all.slice(0, i + 1), code, cond, d.ts))))) continue;
        const sum = (sign: number) => since.reduce((a, d) => a + (d.shares * sign > 0 ? d.shares : 0), 0);
        if (shown > 0 ? shown < held + sum(-1) : shown < 0 && shown > held + sum(1)) continue;
        return { held, since, total: held + sum(1) + sum(-1) };
    }
    return null;
}

/** What is shown is the count with only some of its deals. */
function someMissing({ held, since }: Counted, shown: number): boolean {
    const sums = new Set([held]);
    for (const d of since) {
        for (const n of [...sums]) sums.add(n + d.shares);
        if (sums.has(shown) || sums.size > 20_000) return true;
    }
    return sums.has(shown);
}

/** The count that holds for what is shown. When its deals do not explain that,
 * held as read is the new start once that is certain. */
export function countHeld(all: readonly Read[], usable: (r: Read) => boolean, code: string, cond: string, mine: readonly HeldDeal[], shown: number): Counted | null {
    const first = countedFrom(all, usable, code, cond, mine, shown, false);
    return first && someMissing(first, shown) ? first : countedFrom(all, usable, code, cond, mine, shown, true) ?? first;
}

/** Takes off the rows just read (noted already) what they still show although
 * it is gone: never more than was read, nor than what was held before the deals
 * and each deal since. A row gets `doubtful` when no earlier read can tell: that
 * many of its shares may be gone. `again`: when to read again (ms), if ever. */
export function settleStockRows<T extends object>(account: Owner, rows: readonly T[]): { rows: (T & { doubtful?: number })[]; again: number | null } {
    const now = Date.now();
    const all = stockReads(account, now);
    const complete = (r: Read) => r.asked >= completeFrom;
    const list = (deals.get(ownerKey(account)) ?? []).filter(d => taipeiDay(d.ts) === taipeiDay(now));
    deals.set(ownerKey(account), list);
    let out: (T & { doubtful?: number })[] = rows.slice();
    let again: number | null = null;
    for (const { code, cond } of new Map(list.map(d => [JSON.stringify([d.code, d.cond]), d])).values()) {
        const shown = stockHeld(rows as readonly Row[], code, cond);
        const mine = list.filter(d => d.code === code && d.cond === cond);
        // with a 當沖先賣 today a sell need not be of the shares held: as read
        if (shown === null || mine.some(d => d.opensShort?.())) continue;
        if (countedFrom(all, () => true, code, cond, mine, shown, false)?.total === shown) continue;
        const counted = countHeld(all, complete, code, cond, mine, shown);
        if (counted?.total === shown) continue;
        const side = Math.sign(shown), size = Math.abs(shown);
        if (counted) out = lessShares(out, code, cond, Math.max(0, Math.min(size, counted.total * side)));
        else {
            const gone = Math.min(size, mine.reduce((a, d) => a + Math.max(0, dealShown(all, code, cond, d.ts) ? 0 : -d.shares * side), 0));
            if (gone) out = out.map(p => (p as Row).code === code && condOf(p as Row) === cond ? { ...p, doubtful: gone } : p);
        }
        const last = Math.max(...mine.map(d => d.at));
        const next = READ_AGAIN_MS.map(ms => last + ms).find(at => at > now)
            // only the second of two equal reads is missing
            ?? (all.filter(r => r.asked >= last + DEAL_SHOWN_MS).length < 3 ? now + SAME_READS_MS + 1_000 : undefined);
        if (next !== undefined) again = Math.min(again ?? next, next);
    }
    return { rows: out, again };
}

/** The book's rows with `left` shares in all; the average cost stays. */
function lessShares<T extends object>(rows: readonly T[], code: string, cond: string, left: number): T[] {
    return rows.flatMap(p => {
        const r = p as Row & { pnl?: number; yd_quantity?: number };
        if (r.code !== code || condOf(r) !== cond) return [p];
        const quantity = Math.min(left, r.quantity!);
        left -= quantity;
        if (!quantity) return [];
        if (quantity === r.quantity) return [p];
        return [{ ...p, quantity,
            ...(typeof r.pnl === 'number' ? { pnl: r.pnl * quantity / r.quantity! } : {}),
            ...(typeof r.yd_quantity === 'number' ? { yd_quantity: Math.min(r.yd_quantity, quantity) } : {}) }];
    });
}

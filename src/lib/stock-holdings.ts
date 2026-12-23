// src/lib/stock-holdings.ts — what a stock account holds, by the positions
// read and the deals since.
//
// A position query has no watermark and the broker states no time for a deal to
// show in it: a read right after a full sell may still answer the old quantity,
// and it is not known whether that can come again after a new one. So the
// numbers decide: from a read before the deals and each deal since, a read has
// all of them, or only some. One that this does not explain is in doubt. Shares,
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

/** Without numbers that match, a read is taken as it is only when two started
 * this long after the last deal, this far apart, and show the same quantity. */
export const DEAL_SHOWN_MS = 60_000;
const SAME_READS_MS = 5_000;
/** An old answer this long after the first new one still lacks the same deals. */
const REMEMBER_MS = 60_000;
/** The computer's clock and the exchange's may differ by this. */
const CLOCK_SLACK_MS = 2_000;
/** Equal reads closer together than those two replace each other; at most: */
const MAX_READS = 200;
const MAX_DEALS = 1000;
/** While a read lacks a deal: read again this long after the deal arrived. */
const READ_AGAIN_MS = [10_000, 30_000, DEAL_SHOWN_MS + 2_000, DEAL_SHOWN_MS + 2_000 + SAME_READS_MS + 1_000];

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
    if (previous && last && read.at - previous.at < SAME_READS_MS && JSON.stringify(previous.rows) === JSON.stringify(last.rows)) list.pop();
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
function heldOf(rows: readonly Row[], code: string, cond: string): number | null {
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

/** `fresh`: only just heard of, so its own time does not prove anything. */
export interface HeldDeal { shares: number; ts: number; at: number; fresh?: boolean }

/** What the last read shows (long +, short -) and what is held by the deals
 * (`total`; null: no read to count from). `sure`: of what it shows, the part
 * that is held for certain; `certain`: the numbers explain what it shows. */
export interface Held { shown: number; total: number | null; sure: number; certain: boolean }

/** Some of the deals after `held` give `shown`. */
function explains(held: number, open: readonly HeldDeal[], shown: number): boolean {
    const sums = new Set([held]);
    for (const d of open) {
        for (const n of [...sums]) sums.add(n + d.shares);
        if (sums.has(shown) || sums.size > 20_000) return true;
    }
    return sums.has(shown);
}

/** Goes through the reads of the day in order. `gap`: deals before a read asked
 * from then on may be missing in `deals`. null: the last read is unclear. */
export function heldBy(list: readonly Read[], code: string, cond: string, deals: readonly HeldDeal[], gap = 0): Held | null {
    /** one clean starting point: held then, and the deals not known to be in it */
    let base: number | null = null;
    /** from before the gap: only a read with all of `open` proves it */
    let weak = false;
    let from = 0;
    let open: HeldDeal[] = [];
    /** the first read that had all of `open`, and those deals */
    let match: { at: number; open: readonly HeldDeal[] } | null = null;
    /** no starting point: the least held by any read so far, whether or not it
     * had the deals (long +, short -) */
    let least = 0;
    /** equal reads in doubt since */
    let same: { held: number; asked: number; at: number } | null = null;
    let result: Held | null = null;
    const taken = new Set<HeldDeal>();
    const sum = (ds: readonly HeldDeal[]) => ds.reduce((a, d) => a + d.shares, 0);
    list.forEach((r, i) => {
        const last = i === list.length - 1;
        const held = heldOf(r.rows, code, cond);
        result = null;
        if (held === null) { base = null; match = null; same = null; least = 0; return; }
        if (match && r.at - match.at > REMEMBER_MS) {
            const done = match.open;
            base! += sum(done);
            open = open.filter(d => !done.includes(d));
            match = null;
        }
        // a deal after this read cannot be in it; the last is compared with all
        for (const d of deals) if (!taken.has(d) && (last || d.ts <= r.at + CLOCK_SLACK_MS || d.at <= r.at)) {
            taken.add(d);
            open.push(d);
            match = null;
            if (d.shares * least < 0) least = atMost(least, least + d.shares);
        }
        if (from < gap && r.asked >= gap) { weak = true; least = 0; }
        from = r.asked;
        if ((base === null || weak) && !open.length) { base = held; weak = false; }
        const all = base === null ? null : base + sum(open);
        if (all !== null && (weak ? held === all : explains(base!, open, held))) {
            weak = false;
            same = null;
            least = 0;
            if (held === all) match ??= { at: r.at, open: [...open] };
            result = { shown: held, total: all, sure: atMost(held, all), certain: true };
            return;
        }
        match = null;
        if (same?.held !== held) same = null;
        const old = open.every(d => d.fresh || r.asked > d.ts + DEAL_SHOWN_MS);
        // buying back more than a 當沖先賣 would go through: only by the numbers
        if (old && !(cond === 'Cash' && held < 0)) {
            if (same && r.asked - same.at >= SAME_READS_MS) {
                open = open.filter(d => d.fresh);
                base = open.length ? null : held;
                weak = false;
                same = null;
                if (base !== null) { result = { shown: held, total: held, sure: held, certain: true }; return; }
            } else same ??= { held, asked: r.asked, at: r.at };
        }
        const side = Math.sign(held);
        const gone = open.reduce((a, d) => a + (d.shares * side < 0 ? d.shares : 0), 0);
        const now = atMost(held, held + gone);
        const total = base === null || weak ? null : base + sum(open);
        // with a starting point no other read counts
        least = total !== null ? 0 : least * side > now * side ? least : now;
        result = { shown: held, total, sure: total === null ? atMost(held, least) : atMost(now, total), certain: false };
    });
    return result;
}

/** `n` shares, no more than `most`, on the side of `n`. */
function atMost(n: number, most: number): number {
    return n > 0 ? Math.max(0, Math.min(n, most)) : Math.min(0, Math.max(n, most));
}

/** Takes off the rows just read (noted already) what they still show although
 * it is gone. A row gets `doubtful` when the numbers do not tell: that many of
 * its shares may be gone. `again`: when to read again (ms), if ever. */
export function settleStockRows<T extends object>(account: Owner, rows: readonly T[]): { rows: (T & { doubtful?: number })[]; again: number | null } {
    const now = Date.now();
    const all = stockReads(account, now);
    const list = (deals.get(ownerKey(account)) ?? []).filter(d => taipeiDay(d.ts) === taipeiDay(now));
    deals.set(ownerKey(account), list);
    let out: (T & { doubtful?: number })[] = rows.slice();
    let again: number | null = null;
    for (const { code, cond } of new Map(list.map(d => [JSON.stringify([d.code, d.cond]), d])).values()) {
        const mine = list.filter(d => d.code === code && d.cond === cond);
        // with a 當沖先賣 today a sell need not be of the shares held: as read
        if (mine.some(d => d.opensShort?.())) continue;
        const held = heldBy(all, code, cond, mine, completeFrom);
        if (!held || (held.certain && held.total === held.shown)) continue;
        const doubtful = Math.abs(held.shown - held.sure);
        if (held.certain) out = lessShares(out, code, cond, Math.abs(held.sure));
        else if (doubtful) out = out.map(p => (p as Row).code === code && condOf(p as Row) === cond ? { ...p, doubtful } : p);
        const last = Math.max(...mine.map(d => d.at));
        const next = READ_AGAIN_MS.map(ms => last + ms).find(at => at > now)
            // only the second of two equal reads is missing
            ?? (!held.certain && all.filter(r => r.at > now - DEAL_SHOWN_MS).length < 6 ? now + SAME_READS_MS + 1_000 : undefined);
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

// src/lib/stock-holdings.ts — what a stock account holds, by the positions
// read and the deals since.
//
// A position query has no watermark and the broker states no time for a deal to
// show in it: a read right after a full sell may still answer the old quantity,
// and it is not known whether that can come again after a new one. So the
// numbers decide: from a read before the deals and each deal since, a read has
// all of them, or only some. One that this does not explain, or that stays
// behind, is in doubt: shown as read and marked. Shares, per product and credit
// condition (cash, margin and short are separate books).
//
// Waits are counted from when a deal's report arrived, on a clock that setting
// the computer's time does not move; the exchange's time only makes them longer.
import { taipeiDay } from './credit-eligibility';
import { captureServerMode, type ServerModeGuard } from './server-info-store';

type Owner = { broker_id: string; account_id: string; account_type: string };
type Row = { code?: string; direction?: string; quantity?: number; cond?: string | null };

/** A deal: `shares` bought (+) or sold (-), when the exchange matched it (ms).
 * `opensShort`: a cash sell that is, or may still turn out to be, a 當沖先賣:
 * a position of its own beside the shares held. `seq`: the exchange's number.
 * `maybeShort`: listed only, by an order sent elsewhere, which does not say
 * whether it was one: it may explain a read, but takes nothing off. */
export interface StockDeal { key: string; code: string; cond: string; shares: number; ts: number; opensShort?: () => boolean; seq?: string; maybeShort?: boolean }
/** `at`: when it arrived here, by the computer's time (ms); `got`: by performance.now(). */
export interface HeldDeal { shares: number; ts: number; at: number; got: number; maybeShort?: boolean; listed?: boolean }
type Reported = StockDeal & HeldDeal;
/** `asked`, `got`: by performance.now(); `at`: answered, by the computer's time. */
interface Read { rows: readonly Row[]; text: string; asked: number; got: number; at: number; same: ServerModeGuard }

/** With no read from before a deal, one is taken as it is when two asked for
 * this long after the last deal, this far apart, show the same quantity. */
export const DEAL_SHOWN_MS = 60_000;
const SAME_READS_MS = 5_000;
/** With one, numbers that do not match need this long without a deal, a change
 * or an interruption, and then two such reads. */
export const DOUBT_MS = 5 * 60_000;
/** An old answer this long after the first new one still lacks the same deals. */
const REMEMBER_MS = 60_000;
/** The computer's clock and the exchange's may differ by this. */
const CLOCK_SLACK_MS = 2_000;
/** Equal reads closer together than SAME_READS_MS replace each other; at most: */
const MAX_READS = 200;
const MAX_DEALS = 1000;
/** While a read lacks a deal: read again this long after the deal arrived. */
const READ_AGAIN_MS = [10_000, 30_000];
/** An order list asked for this long after deals may have been missed has them. */
export const LIST_SHOWS_MS = 5_000;
/** Just past a limit. */
const MARGIN_MS = 1_000;
/** A quantity that keeps changing is not read again for ever. */
const MAX_CHANGES = 6;
/** Combinations of deals tried to explain a read. */
const MAX_SUMS = 5_000;

const reads = new Map<string, Read[]>();
const deals = new Map<string, Map<string, Reported>>();
/** Every deal since then (performance.now()) was reported here. */
let completeFrom = 0;
/** When (performance.now()) an order list that states every deal was asked for. */
const listedAt = new Map<string, number>();
/** For an account: deals before then may be missing; 0: none. */
const gapOf = (owner: string) => completeFrom && (listedAt.get(owner) ?? 0) >= completeFrom + LIST_SHOWS_MS ? 0 : completeFrom;
/** The latest time of the exchange heard of (ms), and when (performance.now()). */
let exchange = { time: 0, got: 0 };

/** A tick or a stock deal states the exchange's time: it is at least that now.
 * Only of the day session: one wrong time ahead would stay the latest. */
export function noteExchangeTime(time: number): void {
    const got = performance.now(), minute = Math.floor(time / 60_000 + 8 * 60) % 1440;
    if (!(minute >= 8 * 60 + 45 && minute < 14 * 60 + 30)) return;
    if (!exchange.time ? time > 0 : time > exchange.time + got - exchange.got) exchange = { time, got };
}

/** By then (performance.now()) a deal of `ts` was done for certain, whatever
 * the computer's clock says; Infinity: no exchange time was heard of. */
export const dealDoneBy = (ts: number): number => exchange.time ? exchange.got + ts - exchange.time : Infinity;

const ownerKey = (a: Owner) => `${a.account_type}:${a.broker_id}:${a.account_id}`;
const condOf = (r: Row) => r.cond || 'Cash';

/** Deals may have been missed: only later reads can be counted from. */
export function stockDealsMissed(): void {
    completeFrom = performance.now();
}

export function resetStockHoldings(): void {
    reads.clear();
    deals.clear();
    listedAt.clear();
    completeFrom = 0;
    exchange = { time: 0, got: 0 };
}

/** Positions of a stock account, asked for at `asked` (performance.now()) and just answered. */
export function noteStockRead(account: Owner, rows: readonly object[], asked: number): void {
    const list = reads.get(ownerKey(account)) ?? [];
    const kept = (rows as readonly Row[]).map(({ code, direction, quantity, cond }) => ({ code, direction, quantity, cond }));
    const read: Read = { rows: kept, text: JSON.stringify(kept), asked, got: performance.now(), at: Date.now(), same: captureServerMode() };
    const [previous, last] = [list.at(-2), list.at(-1)];
    if (previous && last && read.got - previous.got < SAME_READS_MS && previous.text === last.text) list.pop();
    list.push(read);
    // the first of the day stays: it is the one from before every deal
    if (list.length > MAX_READS) list.splice(taipeiDay(list[0]!.at) === taipeiDay(read.at) ? 1 : 0, 1);
    reads.set(ownerKey(account), list);
}

/** The same deal, reported and listed. The order's id may differ; two orders
 * may share an exchange number, so all of it has to agree. */
const isSame = (a: StockDeal, b: StockDeal) => a.key === b.key || !!a.seq && a.seq === b.seq && a.code === b.code && a.cond === b.cond
    && a.shares === b.shares && Math.abs(a.ts - b.ts) < 1000;

export function noteStockDeal(account: Owner, deal: StockDeal): void {
    const list = deals.get(ownerKey(account)) ?? new Map<string, Reported>();
    deals.set(ownerKey(account), list);
    if (list.has(deal.key) || [...list.values()].some(d => d.listed && isSame(d, deal))) return;
    list.set(deal.key, { ...deal, at: Date.now(), got: performance.now() });
    if (list.size > MAX_DEALS) {
        list.delete(list.keys().next().value!);
        stockDealsMissed();
    }
}

/** The deals of an order list asked for at `asked` (performance.now()): those
 * no report came for are taken in, except the ones the first read of the day
 * must have. `complete`: the list states each deal. true: some were new. */
export function noteListedStockDeals(account: Owner, listed: readonly StockDeal[], asked: number, complete: boolean): boolean {
    const owner = ownerKey(account), today = taipeiDay(Date.now()), now = performance.now();
    const first = stockReads(account)[0];
    const list = deals.get(owner) ?? new Map<string, Reported>();
    deals.set(owner, list);
    let added = false;
    for (const deal of listed) {
        if (!first || deal.ts < first.at - DOUBT_MS || taipeiDay(deal.ts) !== today) continue;
        if (list.has(deal.key) || [...list.values()].some(d => isSame(d, deal))) continue;
        list.set(deal.key, { ...deal, at: Date.now(), got: Math.min(now, dealDoneBy(deal.ts)), listed: true });
        added = true;
    }
    if (complete) listedAt.set(owner, asked);
    return added;
}

/** What is known of an account's deals: changes with each deal or gap. */
export const stockDealsKnown = (account: Owner): string => `${deals.get(ownerKey(account))?.size ?? 0}:${completeFrom}`;
/** ms until an order list is sure to have the deals that may have been missed. */
export const stockListWait = (): number => completeFrom ? Math.max(0, completeFrom + LIST_SHOWS_MS - performance.now()) : 0;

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
export const stockReads = (account: Owner) => {
    const today = taipeiDay(Date.now());
    return (reads.get(ownerKey(account)) ?? []).filter(r => r.same() && taipeiDay(r.at) === today);
};

/** What the last read shows (long +, short -) and what is held by the deals
 * (`total`; null: no read to count from). `sure`: of what it shows, the part
 * that is held for certain; `certain`: the numbers explain what it shows.
 * `again`: read again this long (ms) after the last read; null: no need.
 * `settling`: one more equal read then settles it. */
export interface Held { shown: number; total: number | null; sure: number; certain: boolean; again: number | null; settling?: boolean }

/** Some of the deals after `held` give `shown`. Too many ways to tell: no. */
function explains(held: number, open: readonly HeldDeal[], shown: number): boolean {
    let sum = held;
    if (sum === shown) return true;
    for (const d of open) if ((sum += d.shares) === shown) return true; // the first ones, as usual
    const sums = new Set([held]);
    let tried = 0;
    for (const d of open) {
        for (const n of [...sums]) {
            if (n + d.shares === shown) return true;
            if (++tried > MAX_SUMS) return false;
            sums.add(n + d.shares);
        }
    }
    return false;
}

/** Goes through the reads of the day in order. `gap`: deals before a read asked
 * from then on may be missing in `deals`. `unsettled`: an order of it may still
 * have dealt, so no time makes the read right. null: the last read is unclear. */
export function heldBy(list: readonly Read[], code: string, cond: string, deals: readonly HeldDeal[], gap = 0, unsettled = false): Held | null {
    /** one clean starting point: held then, and the deals not known to be in it */
    let base: number | null = null;
    let open: HeldDeal[] = [];
    /** from before the gap: only a read with all of `open` proves it */
    let weak = false;
    let from = 0;
    /** the first read that had all of `open`, and those deals */
    let match: { got: number; open: readonly HeldDeal[] } | null = null;
    /** the last deal taken: waits count from here */
    let dealt = -Infinity;
    /** equal reads that do not match, since `got`; the first of them late enough */
    let same: { held: number; got: number; shown: number | null; settled: number | null } | null = null;
    let changes = 0;
    let result: Held | null = null;
    let left = deals;
    const sum = (ds: readonly HeldDeal[]) => ds.reduce((a, d) => a + d.shares, 0);
    list.forEach((r, i) => {
        const last = i === list.length - 1;
        const held = heldOf(r.rows, code, cond);
        if (held === null) { base = null; match = null; same = null; return; }
        if (match && r.got - match.got > REMEMBER_MS) {
            const done = match.open;
            base! += sum(done);
            open = open.filter(d => !done.includes(d));
            match = null;
        }
        // a deal after this read cannot be in it; the last is compared with all
        const taken = left.filter(d => last || d.ts <= r.at + CLOCK_SLACK_MS || d.got <= r.got);
        if (taken.length) {
            left = left.filter(d => !taken.includes(d));
            open = [...open, ...taken];
            dealt = taken.reduce((a, d) => Math.max(a, d.got + Math.max(0, d.ts - d.at)), dealt);
            match = null;
            same = null;
            changes = 0;
        }
        if (from < gap && r.asked >= gap) { weak = true; if (same) same = { ...same, shown: null, settled: null }; }
        from = r.asked;
        if ((base === null || weak) && !open.length) { base = held; weak = false; }
        const all = base === null ? null : base + sum(open);
        if (held === all) {
            weak = false;
            same = null;
            match ??= { got: r.got, open: [...open] };
            result = { shown: held, total: all, sure: held, certain: true, again: null };
            return;
        }
        // before any deal two equal reads are enough
        const shownFrom = dealt === -Infinity ? gap : Math.max(dealt, gap) + DEAL_SHOWN_MS;
        if (same?.held !== held) {
            same = { held, got: r.got, shown: null, settled: null };
            if (r.asked > shownFrom) changes += 1;
        }
        const settledFrom = Math.max(dealt, gap, same.got) + DOUBT_MS;
        /** the second of two equal reads, both asked for late enough */
        const second = (key: 'shown' | 'settled', since: number) => {
            if (r.asked <= since) return false;
            if (same![key] !== null) return r.asked - same![key]! >= SAME_READS_MS;
            same![key] = r.got;
            return false;
        };
        const stays = second('shown', shownFrom), settled = second('settled', settledFrom);
        // buying back more than a 當沖先賣 would go through: only by the numbers
        const byTime = !(cond === 'Cash' && held < 0) && !(unsettled && open.length);
        // found in a list only, with no read from before: the full wait
        const soon = dealt === -Infinity || (all === null && !open.some(d => d.listed));
        if (byTime && (soon ? stays : settled)) {
            base = held;
            open = [];
            weak = false;
            match = null;
            same = null;
            result = { shown: held, total: held, sure: held, certain: true, again: null };
            return;
        }
        if (!last) return;
        const now = r.got;
        const next = [...READ_AGAIN_MS.map(ms => dealt + ms), shownFrom + MARGIN_MS,
            ...(same.shown !== null && !stays ? [same.shown + SAME_READS_MS + MARGIN_MS] : []),
            ...(unsettled && open.length ? [now + DOUBT_MS] : []),
            ...(byTime && !soon ? [same.settled !== null ? same.settled + SAME_READS_MS + MARGIN_MS : settledFrom + MARGIN_MS] : [])]
            .filter(t => t > now);
        const again = next.length && changes <= MAX_CHANGES ? Math.min(...next) - now : null;
        if (all !== null && !weak && !stays && explains(base!, open, held)) {
            const sure = atMost(held, all);
            // a 當沖先賣 leaves the shares held as they are: not taken off, in doubt
            result = { shown: held, total: all, sure, certain: sure === held || !open.some(d => d.maybeShort), again };
            return;
        }
        const gone = open.reduce((a, d) => a + (d.shares * held < 0 ? d.shares : 0), 0);
        const known = all !== null && !weak;
        const settling = byTime && (soon ? same.shown : same.settled) !== null;
        result = { shown: held, total: known ? all : null, sure: atMost(held, known ? all : held + gone), certain: false, again, settling };
    });
    return result;
}

/** `n` shares, no more than `most`, on the side of `n`. */
function atMost(n: number, most: number): number {
    return n > 0 ? Math.max(0, Math.min(n, most)) : Math.min(0, Math.max(n, most));
}

/** Takes off the rows just read (noted already) what they still show although
 * it is gone. A row gets `doubtful` when the numbers do not tell: that many of
 * its shares may be gone. `again`: when to read again (ms from now), if ever.
 * `unexplained`: a deal may be missing here. `unsettled`: products with an
 * order whose result is unknown. */
export function settleStockRows<T extends object>(account: Owner, rows: readonly T[], unsettled?: (code: string) => boolean): { rows: (T & { doubtful?: number })[]; again: number | null; unexplained: boolean } {
    const today = taipeiDay(Date.now());
    const all = stockReads(account);
    const reported = deals.get(ownerKey(account));
    const books = new Map<string, Reported[]>();
    for (const [key, d] of reported ?? []) {
        if (taipeiDay(d.ts) !== today) { reported!.delete(key); continue; }
        const book = JSON.stringify([d.code, d.cond]);
        const list = books.get(book);
        if (list) list.push(d); else books.set(book, [d]);
    }
    let out: (T & { doubtful?: number })[] = rows.slice();
    let again: number | null = null, unexplained = false;
    for (const mine of books.values()) {
        const { code, cond } = mine[0]!;
        // with a 當沖先賣 today a sell need not be of the shares held: as read
        if (mine.some(d => d.opensShort?.())) continue;
        const held = heldBy(all, code, cond, mine, gapOf(ownerKey(account)), unsettled?.(code));
        if (!held) continue;
        unexplained ||= !held.certain;
        const doubtful = Math.abs(held.shown - held.sure);
        if (held.certain) out = lessShares(out, code, cond, Math.abs(held.sure));
        else if (doubtful) out = out.map(p => (p as Row).code === code && condOf(p as Row) === cond ? { ...p, doubtful } : p);
        if (held.again !== null) again = Math.min(again ?? held.again, held.again);
    }
    return { rows: out, again, unexplained };
}

/** Shares of a book in the last read (long +, short -), when it was asked for
 * after every deal of it was reported; 0: none, unclear, or from before one. */
export function sharesAsRead(account: Owner, code: string, cond = 'Cash'): number {
    const read = stockReads(account).at(-1);
    if (!read) return 0;
    for (const d of deals.get(ownerKey(account))?.values() ?? []) if (d.code === code && d.cond === cond && d.got > read.asked) return 0;
    return heldOf(read.rows, code, cond) ?? 0;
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

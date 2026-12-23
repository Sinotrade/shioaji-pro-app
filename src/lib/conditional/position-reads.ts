// src/lib/conditional/position-reads.ts — every stock position read of this
// window, with its time. The broker states no time for a fill to show in the
// positions, so whether a read has a fill is told by the numbers only: what was
// held before the fill, and every fill listed since.

import type { Account } from '../types/portfolio';
import type { Trade } from '../types/order';
import { taipeiDay } from '../credit-eligibility';
import { unitsToShares } from '../odd-lot';
import { captureServerMode, type ServerModeGuard } from '../server-info-store';

type AccountKey = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;
type Row = { code: string; direction: string; quantity: number; cond?: string | null };

/** With no read from before a fill, it counts as shown once it is this old and
 * two answered reads after that, this far apart, show the same quantity. */
export const FILL_SHOWN_MS = 5 * 60_000;
const SAME_READS_MS = 5_000;
/** The computer's clock and the exchange's may differ by this. */
const CLOCK_SLACK_MS = 2_000;
/** Equal reads closer together than this replace each other; at most this many. */
const SPACING_MS = 15_000;
const MAX_READS = 200;

interface PositionRead { rows: readonly Row[]; asked: number; at: number; same: ServerModeGuard }
const reads = new Map<string, PositionRead[]>();

export const accountKey = (a: AccountKey) => `${a.account_type}:${a.broker_id}:${a.account_id}`;

/** Shares (bought +, sold -) in `lots` of a stock order; a 融資券 order fills
 * the credit position, which is left to the user. */
export const cashShares = ({ order }: Trade, lots: number) => (order.order_cond ?? 'Cash') !== 'Cash' ? 0
    : unitsToShares(lots, order.order_lot) * (order.action === 'Buy' ? 1 : -1);

export const detailedLots = (t: Trade) => (t.status.deals ?? []).reduce((a, d) => a + d.quantity, 0);

export const dealtLots = (t: Trade) => Math.max(t.status.deal_quantity || 0, detailedLots(t));

export const productOf = (t: Trade) => t.contract.target_code || t.contract.code;

/** Positions of a stock account, asked for at `asked` and just answered. */
export function notePositions(account: AccountKey, rows: readonly object[], asked: number): void {
    if (account.account_type !== 'S') return;
    const list = reads.get(accountKey(account)) ?? [];
    const read = { rows: rows as readonly Row[], asked, at: Date.now(), same: captureServerMode() };
    const [previous, last] = [list.at(-2), list.at(-1)];
    if (previous && last && read.at - previous.at < SPACING_MS && JSON.stringify(previous.rows) === JSON.stringify(last.rows)) list.pop();
    list.push(read);
    // the first of the day stays: it is the one from before every fill
    if (list.length > MAX_READS) list.splice(taipeiDay(list[0]!.at) === taipeiDay(read.at) ? 1 : 0, 1);
    reads.set(accountKey(account), list);
}

/** Cash shares of a product: long +, short -. null: also held on credit, on
 * both sides, or unclear. */
function heldOf(rows: readonly Row[], code: string): number | null {
    let buy = 0, sell = 0;
    for (const r of rows) {
        if (r.code !== code) continue;
        if ((r.cond && r.cond !== 'Cash') || !Number.isSafeInteger(r.quantity) || r.quantity < 0) return null;
        if (r.direction === 'Buy') buy += r.quantity;
        else if (r.direction === 'Sell') sell += r.quantity;
        else return null;
    }
    return buy && sell ? null : buy - sell;
}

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

/** The usable reads of an account today, oldest first. */
const readsOf = (account: AccountKey, now = Date.now()) =>
    (reads.get(accountKey(account)) ?? []).filter(r => r.same() && r.at <= now && taipeiDay(r.at) === taipeiDay(now));

/** The last read of `list` shows a fill of `ts` (s), though none is from before it. */
function shownBy(list: readonly PositionRead[], code: string, ts: number): boolean {
    const last = list.at(-1), held = last && heldOf(last.rows, code);
    if (!last || held === null) return false;
    for (let i = list.length - 1; i >= 0; i--) {
        const r = list[i]!;
        if (r.asked < ts * 1000 + FILL_SHOWN_MS || heldOf(r.rows, code) !== held) return false;
        if (last.at - r.at >= SAME_READS_MS) return true;
    }
    return false;
}

export const fillKey = (t: Trade, seq: string) => `${t.order.id}:${seq}`;

/** The lots of a stock order the latest read may miss, but for an earlier read. */
export function lotsInDoubt(account: AccountKey, t: Trade, fresh: ReadonlySet<string>): { lots: number; seqs: string[] } {
    const list = readsOf(account);
    const deals = (t.status.deals ?? []).filter(d => fresh.has(fillKey(t, d.seq)) || !(d.ts > 0) || !shownBy(list, productOf(t), d.ts));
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
    const fills = mine.flatMap(t => (t.status.deals ?? []).map(d => ({ ts: d.ts, shares: cashShares(t, d.quantity), fresh: fresh.has(fillKey(t, d.seq)) })));
    const list = readsOf(account);
    for (const older of [false, true]) for (let i = list.length - 1; i >= 0; i--) {
        const r = list[i]!, held = heldOf(r.rows, code);
        if (held === null) continue;
        const since = fills.filter(f => f.ts * 1000 > r.at + CLOCK_SLACK_MS);
        if (since.length < fills.length && !(older && fills.every(f => since.includes(f) || (!f.fresh && shownBy(list.slice(0, i + 1), code, f.ts))))) continue;
        const sum = (sign: number) => [...since.map(f => f.shares), more].reduce((a, n) => a + (n * sign > 0 ? n : 0), 0);
        const c = { held, buys: sum(1), sells: sum(-1) };
        if (shown > 0 ? shown < held + c.sells : shown < 0 && shown > held + c.buys) continue;
        return c;
    }
    return null;
}

export function __resetPositionReadsForTest(): void {
    reads.clear();
}

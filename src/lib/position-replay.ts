import { applyPositionFill, type PositionFill } from './portfolio-projection';
import type { AccountedPosition } from './types/portfolio';

/** A fill kept in a book's journal since the last positions snapshot. */
export type JournalFill = PositionFill & { reportKey: string };

/** What one replay of a book depends on besides its fills. */
export interface ReplayContext {
    /** This book's rows of the last positions snapshot. */
    baseline: readonly AccountedPosition[];
    /** Identity of the account's snapshot the baseline came from (cache key). */
    baselineSource: unknown;
    multiplier: number;
    mark: number | undefined;
    futures: boolean;
}

const sameBook = (a: AccountedPosition[], b: AccountedPosition[]) => a.length === b.length && !a.some((p, i) => {
    const q = b[i]!;
    return p.direction !== q.direction || p.quantity !== q.quantity || Math.abs(p.price - q.price) > 1e-8 || Math.abs(p.pnl - q.pnl) > 1e-6;
});

/**
 * Replay every journal fill of one book onto its snapshot rows. Opening
 * same-side fills commute. Only a subsequent partial FIFO offset can expose
 * the price order within one exchange second: replay the two extreme price
 * orders to detect that ambiguity when it matters (null = not safe).
 */
export function replayBook(fills: readonly JournalFill[], ctx: Omit<ReplayContext, 'baselineSource'>): AccountedPosition[] | null {
    return replayBoth(fills, ctx)?.book ?? null;
}

function replayBoth(fills: readonly JournalFill[], ctx: Omit<ReplayContext, 'baselineSource'>) {
    const replay = (priceOrder: number) => {
        const ordered = fills.slice().sort((a, b) => a.ts - b.ts || (a.action === b.action
            ? priceOrder * (a.price - b.price) || a.key.localeCompare(b.key) : a.action === 'Buy' ? -1 : 1));
        let book: AccountedPosition[] | null = ctx.baseline.slice();
        for (let i = 0; i < ordered.length && book; i++) {
            const f = ordered[i]!;
            const previous = ordered[i - 1];
            if (previous?.ts === f.ts && previous.action !== f.action
                && !(ctx.futures && previous.openClose === f.openClose && ['New', 'Cover'].includes(f.openClose))) return null;
            book = applyPositionFill(book, f, ctx.multiplier, ctx.mark);
        }
        return book;
    };
    const book = replay(1);
    if (!book) return null;
    // Without a tied timestamp both replays are identical, so skip the second.
    if (new Set(fills.map(f => f.ts)).size === fills.length) return { book, other: null };
    const other = replay(-1);
    return other && sameBook(book, other) ? { book, other } : null;
}

interface ReplayCache {
    baselineSource: unknown;
    multiplier: number;
    mark: number | undefined;
    futures: boolean;
    lastTs: number;
    /** Result of the ascending price order (the one shown). */
    book: AccountedPosition[];
    /** Result of the descending price order, kept only while some timestamp is tied. */
    other: AccountedPosition[] | null;
}

/**
 * One book's journal with an incremental replay (#508). A fill later than
 * every journal fill sorts last in both price orders, so the full replay
 * equals the previous result plus that one fill: apply it to the cached
 * books instead of replaying the whole journal (O(n²) over a session).
 * Anything else (an earlier or tied fill, a replaced fill, a new mark,
 * multiplier or baseline) replays the whole book exactly as before.
 */
export class BookJournal {
    private readonly fills = new Map<string, JournalFill>();
    /** Report keys of the fills now in the journal, counted (a report key may repeat). */
    private readonly reports = new Map<string, number>();
    private cache: ReplayCache | null = null;

    get size() { return this.fills.size; }
    has(key: string) { return this.fills.has(key); }
    values() { return this.fills.values(); }
    /** Whether a report's fill is currently part of this book's replay. */
    hasReport(reportKey: string) { return this.reports.has(reportKey); }

    /** Add (or replace) a fill and return the replayed book, or null when it
     *  cannot be projected safely; a rejected fill is dropped from the journal. */
    add(fill: JournalFill, ctx: ReplayContext): AccountedPosition[] | null {
        const cache = this.cache;
        if (cache && !this.fills.has(fill.key) && fill.ts > cache.lastTs && cache.baselineSource === ctx.baselineSource
            && cache.multiplier === ctx.multiplier && cache.mark === ctx.mark && cache.futures === ctx.futures) {
            const book = applyPositionFill(cache.book, fill, ctx.multiplier, ctx.mark);
            const other = book && cache.other ? applyPositionFill(cache.other, fill, ctx.multiplier, ctx.mark) : null;
            // Rejected: the journal and its cache stay as they were.
            if (!book || (cache.other && !(other && sameBook(book, other)))) return null;
            this.remember(fill);
            this.cache = { ...cache, lastTs: fill.ts, book, other: cache.other ? other : null };
            return book;
        }
        this.remember(fill);
        const fills = [...this.fills.values()];
        const replayed = replayBoth(fills, ctx);
        if (!replayed) {
            this.forget(fill.key); // an unsafe report cannot poison later valid fills
            this.cache = null;
            return null;
        }
        this.cache = {
            baselineSource: ctx.baselineSource, multiplier: ctx.multiplier, mark: ctx.mark, futures: ctx.futures,
            lastTs: fills.reduce((max, f) => Math.max(max, f.ts), -Infinity), ...replayed,
        };
        return replayed.book;
    }

    remove(key: string) {
        if (this.forget(key)) this.cache = null;
    }

    private remember(fill: JournalFill) {
        this.forget(fill.key);
        this.fills.set(fill.key, fill);
        this.reports.set(fill.reportKey, (this.reports.get(fill.reportKey) ?? 0) + 1);
    }

    private forget(key: string): boolean {
        const old = this.fills.get(key);
        if (!old) return false;
        this.fills.delete(key);
        const left = (this.reports.get(old.reportKey) ?? 1) - 1;
        if (left > 0) this.reports.set(old.reportKey, left);
        else this.reports.delete(old.reportKey);
        return true;
    }
}

/** One account's fills since its last positions snapshot, one journal per
 *  book (code and credit condition). */
export class PositionJournal {
    private readonly books = new Map<string, BookJournal>();
    private readonly owners = new Map<string, string>();

    /** Fills across every book of the account. */
    get size() { return this.owners.size; }
    has(key: string) { return this.owners.has(key); }
    book(bookKey: string): BookJournal | undefined { return this.books.get(bookKey); }

    add(bookKey: string, fill: JournalFill, ctx: ReplayContext): AccountedPosition[] | null {
        // A report re-classified into another book leaves its old one.
        const owner = this.owners.get(fill.key);
        if (owner !== undefined && owner !== bookKey) this.books.get(owner)?.remove(fill.key);
        let book = this.books.get(bookKey);
        if (!book) this.books.set(bookKey, book = new BookJournal());
        const result = book.add(fill, ctx);
        if (book.has(fill.key)) this.owners.set(fill.key, bookKey);
        else this.owners.delete(fill.key);
        return result;
    }
}

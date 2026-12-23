import { describe, expect, it, vi } from 'vitest';
import { applyPositionFill } from './portfolio-projection';

// Counts replay steps so the incremental path is asserted, not timed.
const steps = vi.hoisted(() => ({ count: 0 }));
vi.mock('./portfolio-projection', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./portfolio-projection')>();
    return { ...actual, applyPositionFill: (...args: Parameters<typeof actual.applyPositionFill>) => { steps.count++; return actual.applyPositionFill(...args); } };
});
import { PositionJournal, type JournalFill, type ReplayContext } from './position-replay';
import type { Account, AccountedPosition } from './types/portfolio';

// The full replay trading-state ran for every fill before #508, kept verbatim
// as the reference the incremental journal must match.
function referenceReplay(journal: Map<string, JournalFill>, fill: JournalFill, ctx: ReplayContext): AccountedPosition[] | null {
    journal.set(fill.key, fill);
    const fills = [...journal.values()].filter(f => f.code === fill.code && f.condition === fill.condition);
    const replay = (priceOrder: number) => {
        const ordered = fills.slice().sort((a, b) => a.ts - b.ts || (a.action === b.action
            ? priceOrder * (a.price - b.price) || a.key.localeCompare(b.key) : a.action === 'Buy' ? -1 : 1));
        let book: AccountedPosition[] | null = ctx.baseline.slice();
        for (let i = 0; i < ordered.length && book; i++) {
            const f = ordered[i]!;
            const previous = ordered[i - 1];
            if (previous?.ts === f.ts && previous.action !== f.action
                && !(fill.account.account_type === 'F' && previous.openClose === f.openClose && ['New', 'Cover'].includes(f.openClose))) return null;
            book = applyPositionFill(book, f, ctx.multiplier, ctx.mark);
        }
        return book;
    };
    let book = replay(1);
    if (book && new Set(fills.map(f => f.ts)).size < fills.length) {
        const other = replay(-1);
        if (!other || book.length !== other.length || book.some((p, i) => {
            const q = other[i]!;
            return p.direction !== q.direction || p.quantity !== q.quantity || Math.abs(p.price - q.price) > 1e-8 || Math.abs(p.pnl - q.pnl) > 1e-6;
        })) book = null;
    }
    if (!book) journal.delete(fill.key);
    return book;
}

// Deterministic PRNG so a failure reproduces from its seed.
function rng(seed: number) {
    let s = seed >>> 0;
    return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const stock: Account = { account_type: 'S', broker_id: 'test', account_id: 'a', person_id: '', signed: true, username: '' };
const futures: Account = { ...stock, account_type: 'F', account_id: 'f' };

function scenario(seed: number) {
    const r = rng(seed);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
    const isFutures = r() < 0.5;
    const account = isFutures ? futures : stock;
    const codes = ['A', 'B'];
    const conditions = isFutures ? [''] : ['Cash', 'MarginTrading'];
    const baselineRows: AccountedPosition[] = r() < 0.7 ? [isFutures
        ? { id: 1, code: 'A', direction: 'Buy', quantity: 3, price: 100, last_price: 101, pnl: 3 * 200, account }
        : { id: 1, code: 'A', direction: 'Buy', quantity: 3000, price: 100, last_price: 101, pnl: 3000, yd_quantity: 3000, cond: 'Cash', account }] : [];
    const baselines = [baselineRows, baselineRows.map(p => ({ ...p, quantity: p.quantity * 2 }))];
    let baseline = baselines[0]!;
    let mark: number | undefined = 101;
    const multiplier = isFutures ? 200 : 1;
    const journal = new PositionJournal();
    const reference = new Map<string, JournalFill>();
    let ts = 1789000000;
    const used: JournalFill[] = [];
    const steps: { key: string; actual: AccountedPosition[] | null; expected: AccountedPosition[] | null }[] = [];
    for (let i = 0; i < 120; i++) {
        // Mostly later fills (the incremental path), with ties, late arrivals,
        // repeated reports, mark/baseline changes and re-classified books.
        const roll = r();
        if (roll < 0.03) mark = pick([undefined, 99, 101, 103]);
        if (roll > 0.995) baseline = pick(baselines);
        let fill: JournalFill;
        if (used.length && r() < 0.05) {
            const prior = pick(used);
            fill = { ...prior, reportKey: r() < 0.5 ? prior.reportKey : `${prior.reportKey}-again`, ...(r() < 0.3 ? { code: pick(codes) } : {}) };
        } else {
            const step = r();
            const at = step < 0.7 ? ++ts : step < 0.85 ? ts : ts - 1 - Math.floor(r() * 5);
            const action = r() < 0.6 ? 'Buy' as const : 'Sell' as const;
            const condition = pick(conditions);
            fill = {
                key: `k${i}`, reportKey: `r${i}`, tradeId: `t${i}`, account, code: r() < 0.8 ? 'A' : 'B', action,
                quantity: (1 + Math.floor(r() * 3)) * (isFutures ? 1 : 1000), price: 98 + Math.floor(r() * 6), ts: at,
                condition, openClose: isFutures ? pick(['New', 'Cover', 'Auto']) : '',
                ...(isFutures ? {} : { daytradeShort: condition === 'Cash' && action === 'Sell' ? r() < 0.2 : false }),
            };
            used.push(fill);
        }
        const bookBaseline = baseline.filter(p => p.code === fill.code && (isFutures || (p as { cond?: string }).cond === fill.condition));
        const ctx: ReplayContext = { baseline: bookBaseline, baselineSource: baseline, multiplier, mark, futures: isFutures };
        const expected = referenceReplay(reference, fill, ctx);
        const actual = journal.add(JSON.stringify([fill.code, fill.condition]), fill, ctx);
        steps.push({ key: fill.key, actual, expected });
        expect(journal.size).toBe(reference.size);
        // The report keys clearPositionProblems sees as replayed, per book.
        for (const code of codes) for (const condition of conditions) {
            const book = JSON.stringify([code, condition]);
            const want = [...reference.values()].some(f => f.reportKey === fill.reportKey && f.code === code && f.condition === condition);
            expect(!!journal.book(book)?.hasReport(fill.reportKey), `seed ${seed} step ${i} ${book}`).toBe(want);
        }
    }
    return { steps, journal, reference };
}

describe('#508 incremental position replay', () => {
    it('matches the full replay on randomized fills (ties, late fills, repeats, mark and baseline changes)', () => {
        let accepted = 0, rejected = 0;
        for (let seed = 1; seed <= 30; seed++) {
            const { steps, journal, reference } = scenario(seed);
            for (const [i, s] of steps.entries()) {
                expect(s.actual, `seed ${seed} step ${i} (${s.key})`).toEqual(s.expected);
                if (s.expected) accepted++; else rejected++;
            }
            for (const f of reference.values()) {
                expect(journal.has(f.key)).toBe(true);
                expect(journal.book(JSON.stringify([f.code, f.condition]))?.hasReport(f.reportKey)).toBe(true);
            }
        }
        // Both outcomes are exercised, not just one trivial path.
        expect(accepted).toBeGreaterThan(1000);
        expect(rejected).toBeGreaterThan(100);
    }, 60_000);

    it('a later fill costs one replay step; an earlier one replays the book', () => {
        const journal = new PositionJournal();
        const ctx: ReplayContext = { baseline: [], baselineSource: undefined, multiplier: 200, mark: 100, futures: true };
        const fill = (i: number, ts: number): JournalFill => ({ key: `k${i}`, reportKey: `r${i}`, tradeId: 't', account: futures, code: 'A',
            action: 'Buy', quantity: 1, price: 100 + (i % 3), ts, condition: '', openClose: 'New' });
        const before = steps.count;
        let book: AccountedPosition[] | null = null;
        for (let i = 0; i < 999; i++) book = journal.add('A', fill(i, 1789000000 + i), ctx);
        expect(book?.[0]?.quantity).toBe(999);
        // The old full replay per fill took 999 * 1000 / 2 = 499500 steps.
        expect(steps.count - before).toBe(999);
        // A late (earlier-timestamp) fill cannot extend the cache: full replay.
        const late = steps.count;
        expect(journal.add('A', fill(999, 1789000000 - 1), ctx)?.[0]?.quantity).toBe(1000);
        expect(steps.count - late).toBe(1000);
        // A new mark cannot either.
        const marked = steps.count;
        expect(journal.add('A', fill(1000, 1789000000 + 5000), { ...ctx, mark: 101 })?.[0]?.quantity).toBe(1001);
        expect(steps.count - marked).toBe(1001);
    });
});

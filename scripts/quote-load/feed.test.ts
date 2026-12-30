import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS, no types
import { createFeed, dueAt, loadCodes, sseFrame } from './feed.mjs';

describe('quote load', () => {
    const take = (n: number, seed: number) => { const next = createFeed({ codes: loadCodes(40), hot: 9, seed }); return Array.from({ length: n }, () => next()); };
    it('the same seed plays the same quotes', () => {
        expect(take(500, 1)).toEqual(take(500, 1));
        expect(take(500, 1)).not.toEqual(take(500, 2));
    });
    it('covers every code, mostly the ladder ones, books before trades, prices inside the limits', () => {
        const quotes = take(20_000, 1);
        const codes = loadCodes(40);
        expect(new Set(codes).size).toBe(40);
        expect(new Set(quotes.map(q => q.data.code))).toEqual(new Set(codes));
        const share = (f: (q: (typeof quotes)[number]) => boolean) => quotes.filter(f).length / quotes.length;
        expect(share(q => codes.slice(0, 9).includes(q.data.code))).toBeCloseTo(0.61, 1);
        expect(share(q => q.event === 'bidask_stk')).toBeCloseTo(0.8, 1);
        for (const q of quotes) for (const p of q.data.close ? [q.data.close] : [...q.data.bid_price, ...q.data.ask_price]) {
            expect(Number(p)).toBeGreaterThanOrEqual(180);
            expect(Number(p)).toBeLessThanOrEqual(220);
        }
    });
    it.each([200, 1000, 5000])('%i a second: the right number in total, whatever the timer does', rate => {
        expect(dueAt({ rate }, 10_000)).toBe(rate * 10);
        expect(dueAt({ rate, burst: 300, burstEvery: 5000 }, 10_000)).toBe(rate * 10 + 600);
    });
    it('a frame is one SSE event in the App\'s shape, stamped with its send time', () => {
        const [event, data] = sseFrame({ event: 'tick_stk', data: { code: '2330' } }, Date.UTC(2026, 11, 22, 1, 0, 0, 5)).split('\n');
        expect(event).toBe('event: tick_stk');
        expect(JSON.parse(data!.slice(6))).toMatchObject({ code: '2330', date: '2026-12-22', time: '09:00:00.005000', load_sent_at: Date.UTC(2026, 11, 22, 1, 0, 0, 5) });
    });
});

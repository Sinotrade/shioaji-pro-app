import { beforeEach, expect, it, vi } from 'vitest';

let clock: typeof import('./exchange-clock');
const T = Date.UTC(2026, 11, 22, 5, 0); // 13:00 Taipei
/** A quote made at `ms` */
const quote = (ms: number) => {
    const t = new Date(ms + 8 * 3600_000).toISOString();
    return { date: t.slice(0, 10).replaceAll('-', '/'), time: `${t.slice(11, 23)}000` };
};
/** What the App takes as the exchange time while the PC clock shows `pc`, less `pc` */
const measured = (pc: number) => {
    vi.spyOn(Date, 'now').mockReturnValue(pc);
    const off = clock.exchangeNow() - pc;
    vi.restoreAllMocks();
    return off;
};
/** Live quotes for `s` seconds, 50 ms on the way, on a clock `skew` ahead */
const live = (from: number, s: number, skew: number) => {
    for (let ms = from; ms < from + s * 1000; ms += 500) clock.noteQuoteTime(quote(ms - 50), ms + skew);
};

beforeEach(async () => { vi.resetModules(); clock = await import('./exchange-clock'); });

it('reads the time of a quote in Taipei time, both date forms; none without a full time', () => {
    expect(clock.quoteTimeMs({ date: '2026/12/22', time: '13:44:59.123456' })).toBe(Date.UTC(2026, 11, 22, 5, 44, 59, 123));
    expect(clock.quoteTimeMs({ date: '2026-12-22', time: '05:00:00' })).toBe(Date.UTC(2026, 11, 21, 21));
    for (const q of [undefined, {}, { time: '13:00:00' }, { date: '2026-12-22' }]) expect(clock.quoteTimeMs(q)).toBeNull();
});

it('a slow clock is known from the first quote, a fast one after three seconds', () => {
    expect(measured(T)).toBe(0);
    clock.noteQuoteTime(quote(T - 50), T - 120_000);
    expect(measured(T)).toBe(119_950);
});

it('a fast clock is known after three seconds of quotes', () => {
    live(T, 2, 120_000);
    expect(measured(T)).toBe(0);
    live(T + 2000, 2, 120_000);
    expect(measured(T)).toBe(-120_050);
});

it('one old quote, or old quotes that arrive at once, are not a fast clock', () => {
    clock.noteQuoteTime(quote(T - 1_800_000), T);
    for (let i = 0; i < 10; i++) clock.noteQuoteTime(quote(T - 60_000 + i * 6000), T + i * 210);
    expect(measured(T)).toBe(0);
    live(T + 3000, 5, 0);
    expect(measured(T)).toBe(-50);
});

it('follows a clock that is set right while the App runs, and keeps the offset when quotes stop', () => {
    live(T, 5, 120_000);
    live(T + 5000, 1, 0);
    expect(measured(T + 6000)).toBe(-50);
    live(T + 6000, 70, 120_000);
    expect(measured(T + 80_000)).toBe(-120_050);
    expect(measured(T + 3_600_000)).toBe(-120_050);
});

it('one quote with a time far ahead does not move the clock; quotes that keep saying so do', () => {
    live(T, 5, 0);
    clock.noteQuoteTime(quote(T + 5000 + 3_600_000), T + 5000);
    expect(measured(T + 5000)).toBe(-50);
    live(T + 6000, 2, 120_000); // the wrong one does not get in the way of the rest
    live(T + 70_000, 5, -3_600_000);
    expect(measured(T + 75_000)).toBe(3_599_950);
});

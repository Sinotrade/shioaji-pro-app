import { describe, expect, it } from 'vitest';
import { codeFirst, measureWatchlist, priorities, watchlistLayout, type LayoutOptions, type SizingRow } from './watchlist-layout';

const options: LayoutOptions = { mode: 'list', logo: true, spark: true, columns: priorities, primary: 'auto' };
const row: SizingRow = {
    name: '台積電', code: '2330', us: false,
    cells: { price: '1,085', chg: '-15', pct: '-1.36%', vol: '31,245', bid: '1,080', ask: '1,085', time: '09:30:01', qty: '21' },
};
const long = { ...row, name: '台指選 12W4 23400 買權', code: 'TX423400C' };
const metrics = measureWatchlist([row, long], options);
const layout = (width: number, patch: Partial<LayoutOptions> = {}) => watchlistLayout(width, metrics, { ...options, ...patch });

describe('watchlist sizing', () => {
    it('bounds symbol widths and caps US company names at 12 characters', () => {
        expect(measureWatchlist([row], options).ideal).toBe(64);
        expect(metrics.ideal).toBe(132);
        const us = { ...row, us: true, code: 'BRK.B', name: 'Berkshire Hathaway Class B' };
        expect(measureWatchlist([us], options)).toEqual(measureWatchlist([{ ...us, name: us.name.slice(0, 12) }], options));
        expect(measureWatchlist([long], { ...options, mode: 'compact' }).ideal).toBe(190);
        expect(codeFirst('auto', true)).toBe(true);
        expect(codeFirst('auto', false)).toBe(false);
        expect(codeFirst('code', false)).toBe(true);
        expect(codeFirst('name', true)).toBe(false);
    });
    it('takes the longest formatted number, including grouping and the extended session icon', () => {
        const index = { ...row, cells: { ...row.cells, price: '23,456.78' } };
        const measured = measureWatchlist([row, index], options);
        expect(measured.widths.price).toBe(Math.ceil(9 * 13 * 0.61) + 14);
        expect(measureWatchlist([index, row], options)).toEqual(measured);
        expect(measureWatchlist([{ ...row, ext: { price: '12345.67' } }], options).widths.price).toBeGreaterThan(measured.widths.price);
    });
    it('retains three columns below 340, hides logos below 300, and uses fixed 60/84 sparklines plus 4 gap', () => {
        for (const width of [260, 299, 300, 339]) {
            expect(layout(width).cols).toEqual(['price', 'pct']);
            expect(layout(width).line).toBe(0);
            expect(layout(width).lead).toBe(width < 300 ? 0 : 28);
        }
        expect(layout(340).line).toBe(64);
        expect(layout(599).line).toBe(64);
        expect(layout(600).line).toBe(88);
        expect(layout(720, { spark: false, logo: false })).toMatchObject({ lead: 0, line: 0 });
    });
    it('adds bid and ask together, stops at the first group that does not fit and respects user priority', () => {
        const fit = 22 + 28 + 64 + metrics.widths.price + metrics.widths.pct + 104 + metrics.widths.bid + metrics.widths.ask;
        const columns = ['bidAsk', 'qty'] as const;
        expect(layout(fit - 1, { columns }).cols).toEqual(['price', 'pct']);
        expect(layout(fit, { columns }).cols).toEqual(['price', 'pct', 'bid', 'ask']);
        expect(layout(fit, { columns: ['qty', 'bidAsk'] }).cols).toEqual(['price', 'pct', 'qty']);
        expect(layout(1500).cols).toEqual(['price', 'chg', 'pct', 'vol', 'bid', 'ask', 'qty', 'time']);
    });
    it('big only has three columns, expanded only adds change, edit reserves checks and handles', () => {
        expect(layout(900, { mode: 'big' })).toMatchObject({ cols: ['price', 'pct'], line: 0, lead: 0 });
        expect(layout(900, { mode: 'expanded' })).toMatchObject({ cols: ['price', 'chg', 'pct'], line: 0, lead: 0 });
        expect(layout(260, { edit: true })).toMatchObject({ lead: 24, end: 24 });
    });
    it('accounts for every pixel, never stretches the price gap and preserves codes on overflow', () => {
        for (const mode of ['list', 'expanded', 'compact', 'big'] as const) {
            for (let width = 130; width <= 1250; width += 3) {
                const l = layout(width, { mode });
                expect(l.symbol).toBeGreaterThanOrEqual(metrics.minCode);
                expect(l.sizes.price).toBe(metrics.widths.price);
                const total = l.cols.reduce((sum, col) => sum + l.sizes[col], l.symbol + l.line + l.lead + l.end + 22);
                expect(total).toBe(width + l.overflow);
                if (width >= 260) expect(l.overflow).toBe(0);
            }
        }
    });
});

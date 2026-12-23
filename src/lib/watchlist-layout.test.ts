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
            expect(layout(width).lead).toBe(width < 300 ? 0 : 36);
        }
        expect(layout(340).line).toBe(64);
        expect(layout(599).line).toBe(64);
        expect(layout(600).line).toBe(88);
        expect(layout(720, { spark: false, logo: false })).toMatchObject({ lead: 0, line: 0 });
    });
    it('sizes the logo column by choice; only the large logo makes list rows taller, also while editing', () => {
        for (const [logoSize, lead, tall] of [['small', 28, false], ['standard', 36, false], ['large', 44, true]] as const) {
            expect(layout(420, { logoSize })).toMatchObject({ lead, tall });
            expect(layout(420, { logoSize, edit: true })).toMatchObject({ lead: 24, tall });
            expect(layout(420, { logoSize, mode: 'compact' })).toMatchObject({ lead: 28, tall: false });
        }
        expect(layout(299, { logoSize: 'large' }).tall).toBe(false);
        expect(layout(420, { logoSize: 'large', logo: false }).tall).toBe(false);
    });
    it('adds bid and ask together, stops at the first group that does not fit and respects user priority', () => {
        const fit = 22 + 36 + 64 + metrics.widths.price + metrics.widths.pct + 104 + metrics.widths.bid + metrics.widths.ask;
        const columns = ['bidAsk', 'qty'] as const;
        expect(layout(fit - 1, { columns }).cols).toEqual(['price', 'pct']);
        expect(layout(fit, { columns }).cols).toEqual(['price', 'pct', 'bid', 'ask']);
        expect(layout(fit, { columns: ['qty', 'bidAsk'] }).cols).toEqual(['price', 'pct', 'qty']);
        expect(layout(1500).cols).toEqual(['price', 'chg', 'pct', 'vol', 'bid', 'ask', 'qty', 'time']);
    });
    it('big only has three columns, expanded only adds change, edit reserves checks and handles', () => {
        expect(layout(900, { mode: 'big' })).toMatchObject({ cols: ['price', 'pct'], line: 0, lead: 48 });
        expect(layout(299, { mode: 'big' }).lead).toBe(0);
        expect(layout(900, { mode: 'big', logo: false }).lead).toBe(0);
        expect(layout(900, { mode: 'expanded' })).toMatchObject({ cols: ['price', 'chg', 'pct'], line: 0, lead: 0 });
        expect(layout(260, { edit: true })).toMatchObject({ lead: 24, end: 24 });
    });
    it('accounts for every pixel, never stretches the price gap and preserves codes on overflow', () => {
        for (const mode of ['list', 'expanded', 'compact', 'big'] as const) {
            const m = measureWatchlist([row, long], { ...options, mode });
            for (let width = 130; width <= 1250; width += 3) {
                const l = watchlistLayout(width, m, { ...options, mode });
                if (!l.fit) expect(l.symbol).toBeGreaterThanOrEqual(m.minCode);
                if (!l.fit) expect(l.sizes.price).toBe(m.widths.price);
                const total = l.cols.reduce((sum, col) => sum + l.sizes[col], l.symbol + l.line + l.lead + l.end + l.inset);
                expect(total).toBe(width + l.overflow);
                if (width >= 260) expect(l.overflow).toBe(0);
            }
        }
    });
});

describe('窄面板', () => {
    // 真實清單：一檔很長的指數價格、一般台股、美股（有盤前盤後價）
    const cells = (price: string, chg: string, pct: string) => ({ ...row.cells, price, chg, pct, bid: price, ask: price });
    const rows: SizingRow[] = [
        { name: '發行量加權股價指數', code: 'IX0001', us: false, cells: cells('38,437.38', '+170.15', '+0.44%') },
        { name: '元大台灣50', code: '0050', us: false, cells: cells('90.00', '+0.05', '+0.06%') },
        { name: '台積電', code: '2330', us: false, cells: cells('2,125', '+35.00', '+1.67%') },
        { name: 'Apple', code: 'AAPL', us: true, cells: cells('337.76', '+9.03', '+2.75%'), ext: { price: '338.63', chg: '+0.87', pct: '+0.26%' } },
    ];
    const at = (mode: LayoutOptions['mode'], width: number) => watchlistLayout(width, measureWatchlist(rows, { mode, primary: 'auto' }), { ...options, mode });

    // 預設寬 268；直向捲軸再吃掉 8px
    it.each([[202, 194], [229, 221], [268, 260], [308, 300], [620, 612]])('面板 %dpx 時每種條列都不用左右捲', (panel, scrolled) => {
        for (const mode of ['list', 'compact', 'expanded', 'big'] as const) for (const width of [panel, scrolled]) {
            expect(at(mode, width).overflow, `${mode} ${width}`).toBe(0);
        }
    });
    it('大字條列在預設寬度把漲跌疊到成交下面，名稱至少看得到四個字；再窄先縮字級、最後不放漲跌', () => {
        expect(at('big', 260)).toMatchObject({ fit: 'stack', stack: true, change: true, sizes: { pct: 0 } });
        expect(at('big', 260).symbol).toBeGreaterThanOrEqual(4 * 20);
        expect(at('big', 221)).toMatchObject({ fit: 'small', change: true });
        expect(at('big', 221).symbol).toBeGreaterThanOrEqual(4 * 16);
        expect(at('big', 194)).toMatchObject({ fit: 'small', change: false });
        expect(at('big', 194).symbol).toBeGreaterThanOrEqual(4 * 16);
        expect(at('big', 612)).toMatchObject({ fit: undefined, stack: false });
    });
    it('代碼很長又代碼優先時截短代碼，不把漲跌幅推出畫面；漲跌幅留到漲跌停的位數', () => {
        const long = [...rows, { name: '臺指選擇權', code: 'TX423400C', us: false, cells: cells('120', '+2.00', '+1.69%') }];
        for (const mode of ['list', 'compact', 'expanded', 'big'] as const) {
            expect(watchlistLayout(194, measureWatchlist(long, { mode, primary: 'code' }), { ...options, mode }).overflow, mode).toBe(0);
        }
        expect(at('compact', 194).sizes.pct).toBeGreaterThanOrEqual(7 * 0.6 * 12 + 8);
    });
    it('其他條列在預設寬度維持原本的字級，更窄才縮；緊湊先收代碼', () => {
        for (const mode of ['list', 'compact', 'expanded'] as const) expect(at(mode, 260).fit).toBeUndefined();
        expect(at('list', 221)).toMatchObject({ fit: 'dense', stack: false });
        expect(at('list', 194)).toMatchObject({ fit: 'stack', stack: true });
        expect(at('compact', 221)).toMatchObject({ fit: 'dense', code: false });
        expect(at('compact', 194)).toMatchObject({ fit: 'tight', code: false });
        expect(at('expanded', 194).fit).toBe('tight');
    });
});

it('keeps all selected table columns even at 260 and leaves room for the sticky identity', () => {
    const table = layout(260, { mode: 'table', tableColumns: ['time', 'open', 'pct', 'high', 'low', 'prev', 'amp'], symbolWidth: 'wide' });
    expect(table.cols).toEqual(['time', 'open', 'pct', 'high', 'low', 'prev', 'amp']);
    expect(table.overflow).toBeGreaterThan(0);
    expect(table.symbol).toBeGreaterThan(layout(260, { mode: 'table', symbolWidth: 'narrow' }).symbol);
    expect(table.line).toBe(0);
});

it('respects chart breakpoints and caps manual card counts by usable space', () => {
    expect([260, 420, 599, 600, 720, 979, 980].map(w => layout(w, { mode: 'chart' }).count)).toEqual([1, 1, 1, 2, 2, 2, 3]);
    expect([260, 420, 720].map(w => layout(w, { mode: 'grid' }).count)).toEqual([2, 3, 5]);
    expect(layout(260, { mode: 'grid', gridColumns: 5 }).count).toBe(2);
    expect(layout(720, { mode: 'grid', gridColumns: 2 }).count).toBe(2);
    expect(layout(980, { mode: 'chart', chartColumns: 1 }).count).toBe(1);
});

it('keeps grid cells at least 118 CSS pixels at smaller font sizes and reserves late table values', () => {
    expect(layout(300, { mode: 'grid', panelWidth: 250 }).count).toBe(1);
    const table = layout(260, { mode: 'table', tableColumns: ['amount', 'expiry'] });
    expect(table.sizes.amount).toBeGreaterThanOrEqual(140);
    expect(table.sizes.expiry).toBeGreaterThanOrEqual(94);
});

describe('欄位表與報價方格的名稱', () => {
    const names = (...rows: [string, string, boolean?][]) => rows.map(([name, code, us = false]): SizingRow => ({ ...row, name, code, us }));
    const usual = names(['台積電', '2330'], ['元大台灣50', '0050'], ['臺股期貨 近月', 'TXFR1'], ['Apple', 'AAPL', true]);
    const at = (rows: SizingRow[], width: number, patch: Partial<LayoutOptions> & Pick<LayoutOptions, 'mode'>) =>
        watchlistLayout(width, measureWatchlist(rows, { mode: patch.mode, primary: 'auto' }), { ...options, ...patch });
    // 臺股期貨 近月（6 個中文字加空白，13px）＋間距 6＋TXFR1（12px）
    const text = 6 * 13 + 0.64 * 13 + 6 + 5 * 0.61 * 12;

    it('面板夠寬時，商品欄放得下名稱加代碼；窄面板維持原本的寬度', () => {
        expect(at(usual, 827, { mode: 'table' }).symbol).toBeGreaterThanOrEqual(text + 16);
        for (const width of [260, 420, 520]) expect(at(usual, width, { mode: 'table' }).symbol, `${width}`).toBe(132);
        // 短名稱不多佔；很長的名稱有上限；使用者自己選的窄、寬不變
        expect(at(names(['台積電', '2330']), 827, { mode: 'table' }).symbol).toBe(132);
        expect(at([long], 1600, { mode: 'table' }).symbol).toBe(190);
        expect(at(usual, 827, { mode: 'table', symbolWidth: 'narrow' }).symbol).toBe(104);
        expect(at(usual, 827, { mode: 'table', symbolWidth: 'wide' }).symbol).toBe(168);
    });
    it('面板夠寬時，自動欄數讓卡片放得下名稱加代碼；窄面板與手動欄數不變', () => {
        const card = (width: number, count: number) => (width - 8) / count - 8;
        const wide = at(usual, 827, { mode: 'grid' });
        expect(card(827, wide.count)).toBeGreaterThanOrEqual(text + 18);
        expect(wide.count).toBe(5);
        expect(at(names(['台積電', '2330']), 827, { mode: 'grid' }).count).toBe(6);
        expect(at([long], 827, { mode: 'grid' }).count).toBe(5);
        expect([260, 420, 599].map(width => at(usual, width, { mode: 'grid' }).count)).toEqual([2, 3, 4]);
        expect(at(usual, 980, { mode: 'grid', gridColumns: 5 }).count).toBe(5);
    });
    it('columnsFirst tightens the gaps before it drops a column, and only then', () => {
        const items: SizingRow[] = ([['發行量加權股價指數', 'IX0001', '23,271.18', '-109.32'], ['小型臺指期貨 近月', 'MXFR1', '23,288', '-112.00'], ['台積電', '2330', '1,095', '+10.00']] as const)
            .map(([name, code, price, chg]) => ({ name, code, us: false, cells: { price, chg, pct: '-0.47%' } }));
        const m = measureWatchlist(items, options);
        const at = (width: number, patch: Partial<LayoutOptions> = {}) => watchlistLayout(width, m, { ...options, spark: false, columns: ['chg'], columnsFirst: true, ...patch });
        // 標準看盤在預設字級的寬度：1440 寬 293px、1920 寬 353px
        for (const width of [286, 293, 346, 353]) {
            expect(at(width), String(width)).toMatchObject({ cols: ['price', 'chg', 'pct'], fit: 'dense', overflow: 0 });
            expect(at(width).symbol).toBeGreaterThanOrEqual(52);
            expect(at(width, { columnsFirst: false }).cols, String(width)).toEqual(['price', 'pct']);
        }
        // 正常間距放得下就用正常間距
        expect(at(420)).toEqual(at(420, { columnsFirst: false }));
        expect(at(420).fit).toBeUndefined();
        // 連縮間距也放不下：照原本的規則
        expect(at(230)).toEqual(at(230, { columnsFirst: false }));
        // 其他呈現方式不受影響
        for (const mode of ['compact', 'expanded', 'big', 'table'] as const) {
            const other = measureWatchlist(items, { ...options, mode });
            for (const width of [293, 353, 600]) {
                expect(watchlistLayout(width, other, { ...options, mode, columnsFirst: true })).toEqual(watchlistLayout(width, other, { ...options, mode }));
            }
        }
    });
});

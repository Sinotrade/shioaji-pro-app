// Layout units are pixels at the default root size. Measure once per list/config,
// never during a quote update. The caller converts tracks to rem.
export const labels = {
    price: '成交', chg: '漲跌', pct: '漲跌幅', vol: '總量', bid: '買進', ask: '賣出', qty: '單量', time: '時間',
};
export type Column = keyof typeof labels;
export const priorities = ['chg', 'vol', 'bidAsk', 'time', 'qty'] as const;
export type Priority = typeof priorities[number];
export type RowMode = 'list' | 'compact' | 'expanded' | 'big';
export type Primary = 'auto' | 'name' | 'code';
export type LayoutOptions = {
    mode: RowMode;
    primary: Primary;
    spark: boolean;
    logo: boolean;
    columns: readonly Priority[];
    edit?: boolean;
};
export type SizingRow = {
    name: string;
    code: string;
    us: boolean;
    cells: Record<Column, string>;
    ext?: Partial<Record<Column, string>>;
};
export function codeFirst(primary: Primary, us: boolean) {
    return primary === 'code' || (primary === 'auto' && us);
}

// JetBrains Mono advances by 0.6em. Chinese glyphs are full-width.
function textWidth(value: string, size: number, mono = false) {
    let em = 0;
    for (const c of value) em += c.charCodeAt(0) > 255 ? 1 : mono ? 0.61 : 0.64;
    return em * size;
}
const numbers = Object.keys(labels) as Column[];
export function measureWatchlist(rows: SizingRow[], { mode, primary }: Pick<LayoutOptions, 'mode' | 'primary'>) {
    const big = mode === 'big';
    const widths = {} as Record<Column, number>;
    for (const col of numbers) {
        const size = big ? (col === 'price' ? 20 : 18) : ['vol', 'time', 'qty'].includes(col) ? 12 : 13;
        let max = textWidth(labels[col], 12);
        for (const row of rows) {
            max = Math.max(max, textWidth(row.cells[col], size, true));
            if (big && col === 'pct') max = Math.max(max, textWidth(row.cells.chg, 13, true));
            const second = row.ext?.[col];
            if (second && mode === 'list') max = Math.max(max, textWidth(second, 12, true) + (col === 'price' ? 16 : 0));
        }
        widths[col] = Math.ceil(max) + (big ? 16 : 14);
    }
    let ideal = 64;
    let minCode = 0;
    for (const { name, code, us } of rows) {
        const first = codeFirst(primary, us);
        const large = big ? 20 : 13;
        const small = big ? 13 : 12;
        const a = textWidth(us ? name.slice(0, 12) : name, first ? small : large);
        const b = textWidth(code, first ? large : small, true);
        // 單行要在代碼旁留出間距與一個字，不能讓名稱把代碼擠出欄外。
        minCode = Math.max(minCode, Math.ceil(b) + (mode === 'compact' ? 20 : 0));
        const width = mode === 'compact' || mode === 'expanded'
            ? b + 6 + (first ? Math.min(a, 80) : a)
            : Math.max(a, b);
        ideal = Math.max(ideal, Math.ceil(width) + 4);
    }
    return { widths, minCode, ideal: Math.min(ideal, mode === 'list' ? 132 : 190) };
}

export function watchlistLayout(width: number, metrics: ReturnType<typeof measureWatchlist>, options: LayoutOptions) {
    const { widths, minCode, ideal } = metrics;
    const { mode, logo, spark, columns, edit } = options;
    const auto = mode === 'list' || mode === 'compact';
    const lead = edit ? 24 : auto && logo && width >= 300 ? 28 : 0;
    const end = edit ? 24 : 0;
    const room = Math.floor(width) - 22 - lead - end;
    const free = room - widths.price - widths.pct;
    const sparkWidth = auto && spark && width >= 340 ? (width >= 600 ? 84 : 60) : 0;
    const line = sparkWidth && free - sparkWidth - 4 >= Math.max(48, minCode) ? sparkWidth + 4 : 0;
    let available = free - line;
    const fitMin = Math.max(minCode, Math.min(ideal, mode === 'list' ? 104 : 140));
    const on = new Set<Column>(['price', 'pct']);
    const order: readonly Priority[] = mode === 'expanded' ? ['chg'] : columns;
    if (width >= 340 && mode !== 'big') {
        for (const group of order) {
            const cols: Column[] = group === 'bidAsk' ? ['bid', 'ask'] : [group];
            const need = cols.reduce((sum, col) => sum + widths[col], 0);
            if (available - need < fitMin) break;
            cols.forEach(col => on.add(col));
            available -= need;
        }
    }
    const cols = numbers.filter(col => on.has(col));
    const symbol = Math.max(minCode, 48, mode === 'big' ? available : Math.min(available, ideal));
    const slack = Math.max(0, available - symbol);
    const extra = Math.floor(slack / (cols.length - 1));
    const sizes = { ...widths };
    for (const col of cols) if (col !== 'price') sizes[col] += extra;
    sizes[cols[cols.length - 1]!] += slack % (cols.length - 1);
    return { cols, sizes, symbol, lead, end, line, overflow: Math.max(0, symbol - available) };
}
export type WatchLayout = ReturnType<typeof watchlistLayout>;

// Layout units are pixels at the default root size. Measure once per list/config,
// never during a quote update. The caller converts tracks to rem.
export const labels = {
    price: '成交', chg: '漲跌', pct: '漲跌幅', vol: '總量', bid: '買進', ask: '賣出', qty: '單量', time: '時間',
    open: '開盤', high: '最高', low: '最低', prev: '昨收', amp: '振幅',
    yesterday: '昨量', ratio: '量比', amount: '成交金額', avg: '均價', basis: '基差', expiry: '到期日',
    pre: '盤前', post: '盤後', extChg: '時段漲跌',
};
export type Column = keyof typeof labels;
export const quoteColumns: Column[] = ['price', 'chg', 'pct', 'qty', 'vol', 'bid', 'ask', 'open', 'high', 'low', 'prev', 'amp', 'time'];
export const priorities = ['chg', 'vol', 'bidAsk', 'time', 'qty'] as const;
export const optionalColumns = [...priorities, 'amp'] as const;
export type Priority = typeof optionalColumns[number];
export type RowMode = 'list' | 'compact' | 'expanded' | 'big' | 'table' | 'chart' | 'grid';
export type Primary = 'auto' | 'name' | 'code';
/** 公司標誌的直徑；big 是大字條列 */
export const LOGO_PX = { small: 20, standard: 28, large: 36, big: 40 };
export type LogoChoice = 'small' | 'standard' | 'large';
export type LayoutOptions = {
    mode: RowMode;
    primary: Primary;
    spark: boolean;
    logo: boolean;
    logoSize?: LogoChoice;
    columns: readonly Priority[];
    /** 面板有自己的預設（watchDefaults）：標準條列放不下加欄時先縮間距，不先拿掉欄位 */
    columnsFirst?: boolean;
    edit?: boolean;
    tableColumns?: Column[];
    symbolWidth?: 'narrow' | 'standard' | 'wide';
    chartColumns?: number;
    gridColumns?: number;
    panelWidth?: number;
};
export type SizingRow = {
    name: string;
    code: string;
    us: boolean;
    cells: Partial<Record<Column, string>>;
    ext?: Partial<Record<Column, string>>;
    /** 查不到商品資料：不管名稱代碼的設定，一律代碼在前 */
    codeOnly?: boolean;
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

// 面板窄到放不下時依序改用的排法：先縮字級與間距，再把漲跌幅疊到成交下面。整份清單用同一種，
// 只在清單內容、呈現設定或寬度變動時重選，不跟著報價變（UX-PERF-1）；各呈現方式的列高不變。
export type Fit = 'dense' | 'tight' | 'stack' | 'small';
type Step = {
    /** 寫在列上的 data-fit，對應 watchlist.css.ts 的字級與內距 */
    fit?: Fit;
    /** 名稱與成交、漲跌幅、代碼的字級 */
    size: number; pct: number; small: number;
    gap: number;
    /** 左右內距加選取條與面板外框 */
    inset: number;
    stack?: boolean;
    /** 緊湊條列不放代碼（滑過名稱看得到）、大字條列不放漲跌 */
    code?: false; change?: false;
};
const normal: Step = { size: 13, pct: 13, small: 12, gap: 14, inset: 22 };
const dense: Step = { ...normal, fit: 'dense', size: 12, pct: 12, gap: 8 };
// 表格本來就左右捲，卡片不分欄，都不用換
const steps: Partial<Record<RowMode, Step[]>> = {
    list: [normal, dense, { ...normal, fit: 'stack', pct: 12, stack: true }],
    compact: [normal, dense, { ...dense, code: false }, { ...dense, fit: 'tight', inset: 12, code: false }],
    expanded: [normal, dense, { ...dense, fit: 'tight', inset: 12 }],
    big: [
        { ...normal, size: 20, pct: 18, small: 13, gap: 16 },
        { ...normal, fit: 'stack', size: 20, gap: 12, stack: true },
        { ...normal, fit: 'small', size: 16, pct: 12, gap: 12, stack: true },
        { ...normal, fit: 'small', size: 16, pct: 12, gap: 12, stack: true, change: false },
    ],
};

function measureStep(rows: SizingRow[], mode: RowMode, primary: Primary, step: Step) {
    const big = mode === 'big';
    const { size, small, gap, stack } = step;
    const widths = {} as Record<Column, number>;
    for (const col of numbers) {
        const font = col === 'pct' ? step.pct : ['vol', 'time', 'qty'].includes(col) ? 12 : size;
        let max = textWidth(labels[col], 12);
        // 縮過間距後多一位數就會壓到成交，先留漲跌停那麼寬
        if (col === 'pct' && step.fit) max = Math.max(max, textWidth('+10.00%', font, true));
        for (const row of rows) {
            max = Math.max(max, textWidth(row.cells[col] ?? '', font, true));
            if (col === 'pct' && big) {
                const chg = textWidth(row.cells.chg ?? '', small, true);
                if (!stack) max = Math.max(max, chg);
                else if (step.change !== false) max = Math.max(max, textWidth(`${row.cells.pct ?? ''}${row.cells.chg ?? ''}`, font, true) + 6);
            }
            const second = row.ext?.[col];
            if (second && mode === 'list' && !stack) max = Math.max(max, textWidth(second, 12, true) + (col === 'price' ? 16 : 0));
        }
        widths[col] = Math.ceil(max) + gap;
    }
    // 疊成兩行時只剩一欄，寬度取兩行較寬的；表頭的兩個欄名並排，也要放得下
    if (stack) widths.price = Math.max(widths.price, widths.pct, Math.ceil(textWidth(labels.price + labels.pct, 12)) + 8);
    let ideal = 64;
    let minCode = 0;
    let need = 0;
    for (const { name, code, us, codeOnly } of rows) {
        const first = codeOnly || codeFirst(primary, us);
        const a = textWidth(us ? name.slice(0, 12) : name, first ? small : size);
        const b = textWidth(code, first ? size : small, true);
        const oneLine = mode === 'compact' && step.code !== false;
        // 單行要在代碼旁留出間距與一個字，不能讓名稱把代碼擠出欄外。
        if (first || step.code !== false && mode !== 'expanded') minCode = Math.max(minCode, Math.ceil(b) + (oneLine || mode === 'table' ? 20 : 0));
        // 選排法的門檻：名稱至少看得到前四個字，和代碼同一行時兩個多字
        if (!first) need = Math.max(need, Math.ceil(oneLine ? b + 6 + Math.min(a, size * 2.5) : Math.min(a, size * 4) + 4));
        const width = mode === 'compact' || mode === 'expanded'
            ? b + 6 + (first ? Math.min(a, 80) : a)
            // 表格與方格的名稱、代碼同一行；加上儲存格／卡片的左右內距與框線
            : mode === 'table' || mode === 'grid' ? a + 6 + b + 18
            : Math.max(a, b);
        ideal = Math.max(ideal, Math.ceil(width) + 4);
    }
    return { step, widths, minCode, need: Math.max(48, need, minCode), ideal: Math.min(ideal, mode === 'list' ? 132 : 190) };
}
export function measureWatchlist(rows: SizingRow[], { mode, primary }: Pick<LayoutOptions, 'mode' | 'primary'>) {
    const [first, ...narrow] = (steps[mode] ?? [normal]).map(step => measureStep(rows, mode, primary, step));
    return { ...first!, narrow };
}

export function watchlistLayout(width: number, metrics: ReturnType<typeof measureWatchlist>, options: LayoutOptions) {
    const { mode, logo, spark, columns, edit } = options;
    const panel = options.panelWidth ?? width;
    const plain = { logoSize: 'standard' as keyof typeof LOGO_PX, tall: false, fit: undefined, inset: normal.inset, stack: false, code: true, change: true };
    if (mode === 'chart' || mode === 'grid') {
        const fits = (card: number) => Math.max(1, Math.floor((Math.min(width, panel) - 8) / (card + 8)));
        const maxGrid = fits(118);
        // 面板夠寬時，自動欄數讓卡片放得下「臺股期貨 近月 TXFR1」這種名稱；更長的照樣截短
        const autoGrid = panel >= 600 ? fits(Math.max(118, Math.min(metrics.ideal, 150))) : maxGrid;
        const autoChart = panel >= 980 ? 3 : panel >= 600 ? 2 : 1;
        const count = mode === 'grid' ? Math.min(options.gridColumns || autoGrid, maxGrid)
            : options.chartColumns ? Math.min(options.chartColumns, Math.max(1, Math.floor(panel / 250))) : autoChart;
        return { count, cols: [] as Column[], sizes: metrics.widths, symbol: 0, lead: 0, end: 0, line: 0, overflow: 0, ...plain };
    }
    if (mode === 'table') {
        const cols = options.tableColumns ?? quoteColumns;
        const lead = edit ? 24 : 0;
        const { widths, minCode } = metrics;
        const choice = options.symbolWidth ?? 'standard';
        // 標準：面板夠寬時跟著名稱加寬，最多佔四分之一；使用者自己選的窄、寬不動
        const base = choice === 'standard' ? Math.max(132, Math.min(metrics.ideal, width / 4)) : { narrow: 104, wide: 168 }[choice];
        const symbol = Math.max(minCode, Math.min(width * 0.55, base));
        const sizes = { ...widths };
        let total = symbol + lead;
        // 快照尚未帶回成交金額和到期日時也先留空間，不隨報價重算欄寬。
        const minimum: Partial<Record<Column, number>> = { qty: 58, amount: 150, expiry: 96, yesterday: 104 };
        for (const col of cols) {
            sizes[col] = Math.max(widths[col], labels[col].length * 12 + 32, minimum[col] ?? 72);
            total += sizes[col];
        }
        return { count: 1, cols, sizes, symbol, lead, end: 0, line: 0, overflow: Math.max(0, total - width), ...plain };
    }
    const auto = mode === 'list' || mode === 'compact';
    // 緊湊條列一行 28px，只放得下小的
    const logoSize: keyof typeof LOGO_PX = mode === 'big' ? 'big' : mode === 'compact' ? 'small' : options.logoSize ?? 'standard';
    const showLogo = (auto || mode === 'big') && logo && width >= 300;
    const lead = edit ? 24 : showLogo ? LOGO_PX[logoSize] + 8 : 0;
    const end = edit ? 24 : 0;
    const freeOf = ({ step, widths }: typeof metrics.narrow[number]) =>
        Math.floor(width) - step.inset - lead - end - widths.price - (step.stack ? 0 : widths.pct);
    const choices = [metrics, ...metrics.narrow];
    const order: readonly Priority[] = mode === 'expanded' ? ['chg'] : columns;
    /** 用這種排法時的走勢線、加欄與名稱寬。`tight`：名稱看得到前四個字就先放加欄 */
    const plan = (m: typeof metrics.narrow[number], tight = false) => {
        const free = freeOf(m);
        // 最窄的排法還是放不下：寧可截短代碼（滑過看得到），也不讓漲跌幅跑出畫面
        const minCode = free < m.need ? Math.min(m.minCode, Math.max(48, free)) : m.minCode;
        const sparkWidth = auto && spark && width >= 340 ? (width >= 600 ? 84 : 60) : 0;
        const line = sparkWidth && free - sparkWidth - 4 >= Math.max(48, minCode) ? sparkWidth + 4 : 0;
        let available = free - line;
        const fitMin = tight ? m.need : Math.max(minCode, Math.min(m.ideal, mode === 'list' ? 104 : 140));
        const added: Column[] = [];
        if ((tight || width >= 340) && mode !== 'big') {
            for (const group of order) {
                const cols: Column[] = group === 'bidAsk' ? ['bid', 'ask'] : [group];
                const need = cols.reduce((sum, col) => sum + m.widths[col], 0);
                if (available - need < fitMin) break;
                added.push(...cols);
                available -= need;
            }
        }
        return { ...m, minCode, line, available, added };
    };
    let chosen = plan(choices.find(m => freeOf(m) >= m.need) ?? choices[choices.length - 1]!);
    if (options.columnsFirst && mode === 'list') {
        const dense = plan(metrics.narrow[0]!, true);
        if (dense.added.length > chosen.added.length) chosen = dense;
    }
    const { step, widths, ideal, minCode, line, available } = chosen;
    const on = new Set<Column>(['price', 'pct', ...chosen.added]);
    const cols = numbers.filter(col => on.has(col));
    const symbol = Math.max(minCode, 48, mode === 'big' ? available : Math.min(available, ideal));
    const slack = Math.max(0, available - symbol);
    const sizes = { ...widths };
    if (step.stack) {
        sizes.price += slack;
        sizes.pct = 0;
    } else {
        const extra = Math.floor(slack / (cols.length - 1));
        for (const col of cols) if (col !== 'price') sizes[col] += extra;
        sizes[cols[cols.length - 1]!] += slack % (cols.length - 1);
    }
    // 編輯時勾選框換掉標誌，列高不跟著變
    const tall = mode === 'list' && showLogo && logoSize === 'large';
    return { count: 1, cols, sizes, symbol, lead, end, line, logoSize, tall, overflow: Math.max(0, symbol - available),
        fit: step.fit, inset: step.inset, stack: !!step.stack, code: step.code !== false, change: step.change !== false };
}
export type WatchLayout = ReturnType<typeof watchlistLayout>;

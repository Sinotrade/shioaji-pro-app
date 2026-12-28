import {
    ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Bell, ChartCandlestick,
    CircleAlert, Copy, FolderPlus, GripVertical, Trash2, Undo2,
} from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type HTMLAttributes, type KeyboardEvent, type Ref } from 'react';
import { useQuote } from '../hooks/use-stream';
import { useUsMarketClock } from '../hooks/use-us-market-clock';
import { watchlistKey } from '../hooks/use-hotkeys';
import type { WatchItem } from '../hooks/use-watchlist';
import type { SseBidAsk } from '../lib/types/market';
import { contractLinkKey } from '../lib/contract-key';
import { useLimitStyle } from '../lib/limit-style-prefs';
import { useNumberGrouping } from '../lib/number-format-prefs';
import { notify } from '../lib/trade';
import { usHaltLabel, useUsHalt } from '../lib/us/us-halts';
import { fmtUsPrice } from '../lib/us/decimal';
import { usExtTitle } from '../lib/us/us-session-view';
import { isExpiredMember } from '../lib/watchlist-expired';
import { codeFirst, labels, measureWatchlist, watchlistLayout, type WatchLayout } from '../lib/watchlist-layout';
import { nextSort, writeWatchPrefs, type SortColumn, type WatchPrefs } from '../lib/watchlist-prefs';
import { ROOT_PX } from '../theme.css';
import { ContextMenu, Tooltip } from '../ui';
import { button, checkbox, icon, tag } from './controls.css';
import * as panel from './panel.css';
import { Sparkline } from './sparkline';
import { SymbolLogo } from './symbol-logo';
import { UsSessionIcon } from './us-session-icon';
import { currentQuote, extValues, formatted, watchQuote } from './watchlist-quotes';
import * as controls from './controls.css';
import { WatchChart } from './watchlist-chart';
import { Tool } from './watchlist-view';
import * as css from './watchlist.css';

const keyOf = (item: WatchItem) => contractLinkKey(item.contract);
/** 列的身分：同代碼的股票與指數連動 key 相同，所以加上型別（同 use-watchlist 的 membershipKey） */
export const memberOf = (item: WatchItem) => `${item.contract.security_type}:${keyOf(item)}`;
export function category({ contract: c }: WatchItem) {
    if (c.security_type === 'IND') return '指數';
    if (c.region === 'US') return '美股';
    return c.security_type === 'FUT' ? '期貨' : c.security_type === 'OPT' ? '選擇權' : c.security_type === 'WRT' ? '權證' : '台股';
}

export function useWatchRows(items: WatchItem[], id: string, prefs: WatchPrefs, edit: boolean) {
    const list = useRef<HTMLDivElement>(null);
    // 初次量到寬度前不掛載小線圖，避免窄面板也先抓一次分 K。
    const [width, setWidth] = useState(typeof ResizeObserver === 'undefined' ? 420 : 0);
    const [panelWidth, setPanelWidth] = useState<number>();
    const [tick, setTick] = useState(0);
    const lastActive = useRef(0);
    const markActive = () => { lastActive.current = Date.now(); };
    const clock = useUsMarketClock();
    const grouping = useNumberGrouping();
    const openedRef = useRef({ id, books: new Map<string, SseBidAsk | undefined>() });
    const opened = useMemo(() => {
        const { id: last, books } = openedRef.current;
        openedRef.current = { id, books: new Map(items.map(item => {
            const key = memberOf(item);
            return [key, last === id && books.has(key) ? books.get(key) : currentQuote(item)?.bidask];
        })) };
        return openedRef.current.books;
    }, [items, id]);
    const { mode, primary, sort, config, grouped } = prefs;
    useLayoutEffect(() => {
        const node = list.current;
        if (!node || typeof ResizeObserver === 'undefined') return;
        const measure = () => {
            const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || ROOT_PX;
            if (node.clientWidth) {
                setWidth((node.clientWidth + 2) * ROOT_PX / root);
                setPanelWidth(node.offsetWidth + 2);
            }
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        const scale = new MutationObserver(measure);
        scale.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
        return () => { observer.disconnect(); scale.disconnect(); };
    }, []);

    useEffect(() => {
        if (sort === 'custom' || edit) return;
        let timer: ReturnType<typeof setInterval> | undefined;
        const schedule = () => {
            clearInterval(timer);
            if (typeof document !== 'undefined' && document.hidden) return;
            timer = setInterval(() => {
                if (list.current?.matches(':hover, :focus-within') && Date.now() - lastActive.current < 10000) return;
                setTick(t => t + 1);
            }, 10000);
        };
        schedule();
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', schedule);
        return () => {
            clearInterval(timer);
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', schedule);
        };
    }, [sort, edit]);

    // 保留上一輪排序的值，快照補到時只替原本沒有價格的列排位置。
    const frozen = useMemo(() => new Map<string, number | string>(), [id, sort, tick, primary, clock]);
    const rows = useMemo(() => {
        let result = items;
        if (sort !== 'custom') {
            const asc = sort.endsWith('Asc');
            const col = sort.slice(0, asc ? -3 : -4) as SortColumn;
            const current = new Set(items.map(memberOf));
            for (const key of frozen.keys()) if (!current.has(key)) frozen.delete(key);
            for (const item of items) {
                const key = memberOf(item);
                if (frozen.has(key)) continue;
                const c = item.contract;
                const value = col === 'symbol' ? (isExpiredMember(c) || codeFirst(primary, c.region === 'US') ? c.code : c.name)
                    : watchQuote(item, currentQuote(item), clock, opened.get(key)).values[col];
                if (typeof value === 'string' || (value !== undefined && Number.isFinite(value))) frozen.set(key, value);
            }
            result = [...items].sort((a, b) => {
                const x = frozen.get(memberOf(a)), y = frozen.get(memberOf(b));
                if (x === undefined) return y === undefined ? 0 : 1;
                if (y === undefined) return -1;
                return (asc ? 1 : -1) * (typeof x === 'number' ? x - Number(y) : x.localeCompare(String(y), 'zh-TW'));
            });
        }
        if (!grouped) return result;
        const groups = new Map<string, WatchItem[]>();
        for (const item of result) {
            const name = category(item);
            if (!groups.has(name)) groups.set(name, []);
            groups.get(name)!.push(item);
        }
        return [...groups.values()].flat();
    }, [items, sort, frozen, primary, grouped, clock]);

    const metrics = useMemo(() => measureWatchlist(mode === 'chart' ? [] : items.map(item => {
        const codeOnly = isExpiredMember(item.contract);
        // 方格只用名稱決定欄數
        if (mode === 'grid') return { ...item.contract, us: item.contract.region === 'US', codeOnly, cells: {} };
        const q = watchQuote(item, currentQuote(item), clock);
        const cells = formatted(item, q, mode === 'table');
        // 尚未收到第一筆快照時也替價格及正負號留空間。
        if (cells.price === '—') cells.price = formatted(item, { ...q, values: { ...q.values, price: item.contract.reference } }).price;
        if (cells.bid === '—') cells.bid = cells.price;
        if (cells.ask === '—') cells.ask = cells.price;
        if (cells.vol === '—') cells.vol = '000,000';
        if (cells.qty === '—') cells.qty = '000';
        if (cells.pct.length < 6) cells.pct = '+0.00%';
        if (cells.chg.length < 5) cells.chg = '+0.00';
        if (cells.time === '—') cells.time = '00:00:00';
        return { ...item.contract, us: item.contract.region === 'US', codeOnly, cells, ext: q.ext ? extValues(q.ext) : undefined };
    }), { mode, primary }), [items, mode, primary, grouping, clock]);
    const layout = useMemo(() => watchlistLayout(width, metrics, {
        mode, primary, edit, panelWidth, symbolWidth: config.symbolWidth,
        chartColumns: config.chartColumns, gridColumns: config.gridColumns,
        logo: mode === 'compact' ? config.compactLogo : config.logo, logoSize: config.logoSize,
        spark: mode === 'compact' ? config.compactSpark : config.spark,
        columns: mode === 'compact' ? config.compactColumns : config.columns,
        columnsFirst: !!prefs.defaults,
        tableColumns: config.tableGroups[config.tableGroup]!.columns,
    }), [width, panelWidth, metrics, mode, primary, config, edit]);
    return { list, markActive, layout, rows, opened };
}

const rem = (px: number) => `${px / ROOT_PX}rem`;
function tracks(layout: WatchLayout) {
    const { symbol, lead, line, cols, sizes, end } = layout;
    const main = cols.filter(mainQuote);
    const other = cols.slice(main.length);
    // 漲跌幅疊在成交下面時兩者共用一欄（sizes.pct 是 0）
    const tracks = [lead, symbol, line, ...cols.map(c => sizes[c]), end].filter(Boolean);
    return { main, other, gridTemplateColumns: tracks.map(rem).join(' ') };
}

export function WatchHead({ layout, sort, readOnly, table }: { table?: boolean; readOnly?: boolean; layout: WatchLayout; sort: WatchPrefs['sort'] }) {
    const { gridTemplateColumns } = tracks(layout);
    const heading = (col: SortColumn) => {
        const name = col === 'symbol' ? '商品' : labels[col];
        if (readOnly) return <span key={col} className={css.heading}>{name}</span>;
        const desc = sort === col + 'Desc';
        const active = desc || sort === col + 'Asc';
        const Arrow = desc ? ArrowDown : ArrowUp;
        const label = active ? `${name}，${desc ? '高到低' : '低到高'}` : `依${name}排序`;
        return <button key={col} className={`${button({ tone: 'ghost', size: 'sm' })} ${css.heading}`}
            aria-label={label} aria-pressed={active} onClick={() => writeWatchPrefs({ sort: nextSort(sort, col) })}>
            {active && <Arrow className={icon.sm} aria-hidden />}{name}
        </button>;
    };
    const symbol = <span className={css.symbolHead} style={{ gridColumn: layout.lead ? 'span 2' : undefined }}>
        {heading('symbol')}
        {sort !== 'custom' && <Tool label={readOnly ? '回到部位查詢順序' : '回到自訂順序'} glyph={Undo2} onClick={() => writeWatchPrefs({ sort: 'custom' })} />}
    </span>;
    if (table) return <thead><tr>
        <th scope="col" className={`${controls.th} ${css.pinned}`} style={{ width: rem(layout.symbol + layout.lead) }}>{symbol}</th>
        {layout.cols.map(col => <th scope="col" className={controls.th} key={col} style={{ width: rem(layout.sizes[col]) }}>
            {heading(col)}
        </th>)}
    </tr></thead>;
    return <div className={css.header} data-fit={layout.fit} style={{ gridTemplateColumns }}>
        {symbol}
        {!!layout.line && <span />}
        {layout.stack ? <span className={css.stackHead}>{layout.cols.map(heading)}</span> : layout.cols.map(heading)}
    </div>;
}

export type RowAction = 'remove' | 'chart' | 'alert' | 'top' | 'bottom' | 'up' | 'down' | 'add' | 'check' | 'select';
type RowProps = {
    item: WatchItem; opened: SseBidAsk | undefined; layout: WatchLayout; prefs: WatchPrefs; selected: boolean; checked: boolean; edit: boolean;
    readOnly: boolean; locked: boolean; canRemove: boolean; canTransfer: boolean; drop: 'before' | 'after' | null;
    /** 剛加入的時間：有值時標示這一列；同一列再加一次時換值，標示重新開始 */
    added?: number;
    onAction: (item: WatchItem, action: RowAction) => void;
    drag: (type: 'start' | 'over' | 'drop' | 'end', item: WatchItem, event: DragEvent) => void;
};

/** place：閃動畫在哪裡（null＝不閃）。位置一換，舊的閃動就作廢；否則重新掛上時動畫會重播舊成交 */
function useFlash(seq: number | undefined, direction: number, price: number | undefined, us: boolean, place: string | null) {
    const prev = useRef({ seq, price, place, at: -Infinity });
    const [flash, setFlash] = useState<{ at: number; dir: 'up' | 'down'; place: string }>();
    useEffect(() => {
        const old = prev.current;
        const delta = us ? (price ?? 0) - (old.price ?? 0) : direction;
        const changed = us ? price !== undefined && old.price !== undefined && !!delta : seq && seq !== old.seq;
        const moved = place !== old.place;
        prev.current = { seq, price, place, at: old.at };
        const now = Date.now();
        if (!changed || !place || !delta || now - old.at < 500) {
            if (moved || (changed && !delta)) setFlash(undefined);
            return;
        }
        prev.current.at = now;
        setFlash({ at: now, dir: delta > 0 ? 'up' : 'down', place });
    }, [seq, direction, price, us, place]);
    return flash?.place === place ? flash : undefined;
}
const mainQuote = (col?: string) => col === 'price' || col === 'chg' || col === 'pct';
const direction = (chg?: number) => !chg ? 'flat' : chg > 0 ? 'up' : 'down';

// 右鍵選單只跟著列的屬性重畫；逐筆報價只重畫 RowBody（UX-PERF-1：ContextMenu 跟著每筆報價重畫，列的更新時間多約六成）。
export const WatchRow = memo(function WatchRow(props: RowProps) {
    const { item, locked, readOnly, canRemove, canTransfer, prefs, onAction } = props;
    const c = item.contract;
    const expired = isExpiredMember(c);
    const canDrag = !readOnly && !locked && prefs.sort === 'custom';
    const groups = useMemo(() => {
        const sortHint = prefs.sort === 'custom' ? undefined : '回到自訂順序後即可拖曳';
        const act = (action: RowAction) => () => onAction(item, action);
        return [
            { items: [
                { key: 'chart', label: '開啟 K 線', icon: <ChartCandlestick className={icon.sm} />, disabled: expired, onSelect: act('chart') },
                { key: 'alert', label: '新增到價通知', icon: <Bell className={icon.sm} />, disabled: expired || c.region === 'US',
                    description: c.region === 'US' ? '美股暫不支援' : '在 K 線圖點選警示價位', onSelect: act('alert') },
            ] },
            { items: [
                ...(readOnly ? [] : [{ key: 'top', label: '移到最上', icon: <ArrowUpToLine className={icon.sm} />, disabled: !canDrag, description: sortHint, onSelect: act('top') },
                { key: 'bottom', label: '移到最下', icon: <ArrowDownToLine className={icon.sm} />, disabled: !canDrag, description: sortHint, onSelect: act('bottom') }]),
                { key: 'add', label: '加到其他清單…', icon: <FolderPlus className={icon.sm} />, disabled: locked || !canTransfer || expired, onSelect: act('add') },
                { key: 'copy', label: '複製代碼', icon: <Copy className={icon.sm} />, onSelect: async () => {
                    try { await navigator.clipboard.writeText(c.code); }
                    catch { notify({ kind: 'err', title: '複製代碼失敗', body: c.code }); }
                } },
            ] },
            ...(readOnly ? [] : [{ items: [{ key: 'remove', label: '從清單移除', shortcut: 'Delete', icon: <Trash2 className={icon.sm} />,
                tone: 'danger' as const, disabled: !canRemove, onSelect: act('remove') }] }]),
        ];
    }, [item, c, expired, canDrag, prefs.sort, locked, readOnly, canRemove, canTransfer, onAction]);
    return <ContextMenu label={`${c.code} 商品操作`} groups={groups}>
        <RowBody {...props} />
    </ContextMenu>;
});

// ContextMenu 的 Trigger 把自己的屬性（ref、右鍵與觸控長按的事件）接到這裡；同名事件兩邊都要跑。
type TriggerProps = Omit<HTMLAttributes<HTMLElement>, keyof RowProps> & { ref?: Ref<HTMLElement> };
function chain<E>(own: (event: E) => void, other: unknown) {
    return (event: E) => {
        own(event);
        if (typeof other === 'function') other(event);
    };
}

function RowBody({
    item, opened, layout, prefs, selected, edit, checked, locked, readOnly, canRemove, drop, added, onAction, drag, canTransfer: _canTransfer, ...trigger
}: RowProps & TriggerProps) {
    useNumberGrouping();
    const c = item.contract;
    const key = keyOf(item);
    const expired = isExpiredMember(c);
    const quote = useQuote(expired ? null : key);
    const q = watchQuote(item, quote, useUsMarketClock(), opened);
    const { us, ref, atLimit, values, ext } = q;
    const halt = useUsHalt(us ? c : null);
    const { mode, primary, sort } = prefs;
    const card = mode === 'chart' || mode === 'grid';
    const cells = formatted(item, q, mode === 'table' || mode === 'expanded');
    // 查不到商品資料的列沒有名稱（name 是原因）：代碼一定要看得到
    const first = expired || codeFirst(primary, c.region === 'US');
    const limit = useLimitStyle();
    const lit = limit === 'none' ? null : atLimit;
    const limitLabel = lit === 'up' ? '漲停' : '跌停';
    const solid = lit && (limit === 'solid' || (card && limit === 'block'));
    const block = lit && limit === 'block';
    const flash = useFlash(quote?.flashSeq, quote?.lastDir ?? 0, values.price, us,
        prefs.flash === 'none' || solid ? null : `${prefs.flash}:${lit ?? ''}`);
    const overlay = flash && <span key={flash.at} className={css.flashOverlay[flash.dir]} />;
    // 剛加入的標示，畫在和整列閃動一樣的位置。用 div：表格漲跌停色塊那幾格會把直屬的 span 改成 relative
    const mark = added !== undefined && <div key={`added${added}`} className={css.addedOverlay} />;
    const canDrag = !readOnly && !locked && sort === 'custom';
    const act = (action: RowAction) => onAction(item, action);
    // 編輯中的表格列還要放勾選框與把手：讓出位置給商品名稱
    const status = !(edit && mode === 'table');
    const trial = status && !halt && c.security_type !== 'IND' && !!quote?.tick?.simtrade;
    const code = <span className={`${panel.mono} ${first ? css.primary : css.secondary} ${css.code}`}>
        {(first || layout.code) && <span className={css.name}>{c.code}</span>}
        {halt && status ? <Tooltip label={usHaltLabel(halt)}><span className={tag({ tone: 'warning' })}>停牌</span></Tooltip>
            : trial && <span className={tag({ tone: 'warning' })}>試撮</span>}
    </span>;
    const name = <span className={`${first ? css.secondary : css.primary} ${css.name}`}>{c.name}</span>;
    const color = block || solid ? '' : panel.dirText[direction(values.chg)];
    const extCells = ext && extValues(ext);
    // 美股條列有盤前盤後價時，成交、漲跌、漲跌幅多一行；沒有就單行置中（列高都是 46，見 watchlist.css.ts）
    // 漲跌幅已經疊成第二行時放不下，改放滑過的提示
    const twoLine = mode === 'list' && !layout.stack && ext;
    const extended = ext && <UsSessionIcon session={ext.session} title={usExtTitle(ext, fmtUsPrice)} />;
    // 沒有報價可放：報價的位置標「無法載入」，原因在商品旁（放不下時滑過看得到）
    const unavailable = expired && <Tooltip label={c.name}>
        <span className={tag({ tone: 'warning' })}><CircleAlert className={icon.inline} aria-hidden />無法載入</span>
    </Tooltip>;
    const grip = <GripVertical className={icon.sm} aria-hidden />;
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget || edit) return;
        if (event.altKey && canDrag && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault();
            act(event.key === 'ArrowUp' ? 'up' : 'down');
        } else if ((watchlistKey(event) === 'Delete' || watchlistKey(event) === 'Backspace') && !readOnly && canRemove) {
            // Mac 鍵盤的刪除鍵送的是 Backspace（同 K 線圖刪畫圖物件）；兩個都只啟動移除確認
            event.preventDefault();
            act('remove');
        } else if (!expired && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            act('select');
        }
    };
    const limitClass = solid ? css.limitSolid[lit] : lit && limit === 'tint' ? css.limitTint[lit] : '';
    const events = {
        ...trigger, 'data-code': c.code, 'data-key': key, 'data-region': c.region === 'US' ? 'US' : undefined,
        'data-limit': atLimit ?? undefined, 'data-mode': mode, 'data-tall': layout.tall || undefined, 'data-fit': layout.fit, 'data-ext': twoLine ? '' : undefined, 'data-drop': drop ?? undefined, 'data-unavailable': expired && !edit ? '' : undefined,
        draggable: canDrag, tabIndex: edit ? undefined : 0, 'aria-current': selected || undefined,
        'aria-keyshortcuts': readOnly ? 'Shift+F10' : 'Delete Backspace Shift+F10 Alt+ArrowUp Alt+ArrowDown',
        onClick: chain(() => { if (edit) act('check'); else if (!expired) act('select'); }, trigger.onClick),
        onKeyDown: chain(onKeyDown, trigger.onKeyDown),
        onDragStart: (e: DragEvent) => { if (canDrag) drag('start', item, e); },
        onDragOver: (e: DragEvent) => { if (canDrag) drag('over', item, e); },
        onDrop: (e: DragEvent) => { if (canDrag) drag('drop', item, e); },
        onDragEnd: (e: DragEvent) => drag('end', item, e),
    };
    const check = edit && <label className={css.checkLabel} onClick={e => e.stopPropagation()}>
        <input className={checkbox} type="checkbox" aria-label={`選取 ${c.name} ${c.code}`}
            disabled={locked} checked={checked} onChange={() => act('check')} />
    </label>;
    const identity = <span className={css.symbol} data-status={(status && halt) || trial ? '' : undefined} title={`${c.name} ${c.code}`}>
        {first ? code : name}
        {/* 窄面板收掉代碼時，停牌與試撮照樣標示 */}
        {mode !== 'expanded' && (first ? layout.code && name : (layout.code || halt || trial) && code)}
    </span>;
    if (mode === 'table') {
        return <tr {...events} ref={trigger.ref as Ref<HTMLTableRowElement>} aria-selected={selected || checked}
            className={`${controls.tr} ${css.tableRow} ${limitClass}`}>
            <td className={`${controls.td} ${css.pinned}`}>
                <div className={css.identity}>{check}{identity}{edit && canDrag && grip}</div>
                {lit && <span className={css.srOnly}>{limitLabel}</span>}
                {prefs.flash === 'row' && overlay}{mark}
            </td>
            {unavailable ? <td className={controls.td} colSpan={layout.cols.length}>{unavailable}</td> : layout.cols.map((col, i) => {
                const lockedCell = block && mainQuote(col);
                const edge = lockedCell ? [!mainQuote(layout.cols[i - 1]) && 'start', !mainQuote(layout.cols[i + 1]) && 'end'].filter(Boolean).join(' ') : undefined;
                const compare = col === 'open' || col === 'high' || col === 'low';
                const delta = compare ? values[col] && ref ? values[col] - ref : undefined
                    : mainQuote(col) ? values.chg
                    : col === 'extChg' || col === 'basis' ? values[col] : undefined;
                const tone = lockedCell ? css.tableBlock[lit] : solid || delta == null ? '' : panel.dirText[direction(delta)];
                const value = <span>{cells[col]}</span>;
                return <td key={col} data-col={col} data-edge={edge} className={`${controls.td} ${controls.numCell} ${tone}`}>
                    {col === 'price' && lit ? <Tooltip label={`${limitLabel} ${cells.price}`}>{value}</Tooltip> : value}
                    {(prefs.flash === 'row' || col === 'price') && overlay}{mark}
                </td>;
            })}
        </tr>;
    }
    if (card) {
        const chart = mode === 'chart';
        const { chartVolume, gridVolume, session, chartType } = prefs.config;
        const trade = c.security_type === 'IND' ? quote?.index : quote?.tick;
        return <div {...events} ref={trigger.ref as Ref<HTMLDivElement>} data-checked={checked || undefined}
            className={`${css.card} ${limitClass}`}>
            {prefs.flash === 'row' && overlay}{mark}
            <div className={css.cardQuote}>
                {edit && <div className={css.editCard}>{check}{canDrag && grip}</div>}
                {expired ? <span className={`${panel.mono} ${css.primary} ${css.name}`} title={c.code}>{c.code}</span> : identity}
                {unavailable ? <><span>{unavailable}</span><span className={css.secondary}>{c.name}</span></> : <>
                <span className={`${css.cardPrice} ${color}`} data-long={cells.price.length >= 9 || undefined}
                    data-extra={cells.price.length >= 10 || undefined}>
                    {prefs.flash === 'price' && overlay}{cells.price}
                </span>
                <div className={`${css.cardChange} ${color}`} data-lit={lit ?? undefined}>
                    {lit && <span className={`${tag({ tone: 'outline' })} ${css.limitWord}`}>{limitLabel}</span>}
                    {(chart || !lit) && <span>{cells.chg}</span>}<span>{cells.pct}</span>
                </div>
                {(chart ? chartVolume : gridVolume) && <div className={css.cardVolume}>
                    {chart && <span><span className={css.volumeLabel}>單量 </span>{cells.qty}</span>}
                    <span><span className={css.volumeLabel}>總量 </span>{cells.vol}</span>
                </div>}
                </>}
            </div>
            {chart && !expired && <WatchChart key={memberOf(item)} contract={c} trade={trade} reference={ref} trend={direction(values.chg)}
                session={session} daily={chartType === 'daily'} solid={!!solid} />}
        </div>;
    }
    const { gridTemplateColumns, main, other } = tracks(layout);
    const numbers = <span className={`${css.numCell} ${css.quoteCell} ${block ? css.limitBlock[lit] : ''}`}
        title={ext && layout.stack ? usExtTitle(ext, fmtUsPrice) : undefined}
        style={{ gridColumn: `span ${layout.stack ? 1 : main.length}`, gridTemplateColumns: main.map(col => layout.sizes[col]).filter(Boolean).map(rem).join(' ') }}>
        {main.map(col => <span key={col} className={`${col === 'price' ? css.price : css.change} ${color}`}>
            {col === 'price' && prefs.flash === 'price' && overlay}
            {col === 'price' && lit && <span className={css.srOnly}>{limitLabel} </span>}
            <span>{cells[col]}</span>
            {mode === 'big' && prefs.config.bigChange && layout.change && col === 'pct' && <span className={css.small}>{cells.chg}</span>}
            {twoLine && <span className={`${css.small} ${twoLine.closed ? css.closed : panel.dirText[direction(twoLine.chg)]}`}
                data-us-ext={col === 'price' ? twoLine.closed ? 'closed' : twoLine.session : undefined}>
                {col === 'price' && extended}{extCells?.[col as keyof typeof extCells]}
            </span>}
        </span>)}
    </span>;
    return <div {...events} ref={trigger.ref as Ref<HTMLDivElement>}
        className={`${css.row[selected || checked ? 'selected' : 'normal']} ${limitClass}`}>
        {prefs.flash === 'row' && overlay}{mark}
        <div className={css.grid} style={{ gridTemplateColumns }}>
            {edit ? check : !!layout.lead && <span className={css.logo}>
                <SymbolLogo code={c.code} name={expired ? c.code : c.name} region={c.region} exchange={c.exchange}
                    type={c.security_type} root={c.root} size={layout.logoSize} />{canDrag && grip}
            </span>}
            {identity}
            {!!layout.line && <span className={css.sparkCell}>
                {/* 沒有走勢可畫的列一律留空：已到期和查不到資料的看起來一樣 */}
                {!expired &&
                    <Sparkline contract={c} inheritColor={!!solid} last={quote?.tick?.simtrade ? undefined : values.price}
                        reference={q.lineRef || undefined} height={mode === 'compact' ? 18 : 24} stretch />}
            </span>}
            {unavailable ? <span className={css.unavailable} style={{ gridColumn: `span ${layout.stack ? 1 : layout.cols.length}` }}>{unavailable}</span>
                : lit ? <Tooltip label={`${limitLabel} ${cells.price}`}>{numbers}</Tooltip> : numbers}
            {!unavailable && other.map(col => <span className={`${col === 'bid' || col === 'ask' ? css.change : css.small} ${css.quoteCell}`} key={col}>{cells[col]}</span>)}
            {edit && canDrag && <span className={css.handle}>{grip}</span>}
        </div>
        {mode === 'expanded' && <div className={css.details}>
            {first ? name : code}
            {!expired && <>
            {!main.includes('chg') && <span>漲跌 <b className={color}>{cells.chg}</b></span>}
            {ext && <span>{extended}{extCells?.price} {extCells?.pct}</span>}
            {prefs.config.details.map(col => <span key={col}>
                {({ bid: '買', ask: '賣', high: '高', low: '低', vol: '量' } as Record<string, string>)[col] ?? labels[col]} <b>{cells[col]}</b>
            </span>)}
            </>}
        </div>}
    </div>;
}

export function sectionTitle(rows: WatchItem[], index: number) {
    const name = category(rows[index]!);
    return index === 0 || category(rows[index - 1]!) !== name ? name : null;
}

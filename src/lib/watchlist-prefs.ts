import { useSyncExternalStore, useMemo } from 'react';
import { labels, optionalColumns, priorities, quoteColumns, type Column, type Primary, type Priority, type RowMode } from './watchlist-layout';

const keys = {
    view: 'sj-pro-watchlist-view',
    lists: 'sj-pro-watchlist-view-by-list',
    primary: 'sj-pro-watchlist-primary',
    sort: 'sj-pro-watchlist-sort',
    group: 'sj-pro-watchlist-group',
    logo: 'sj-pro-symbol-logo',
    spark: 'sj-pro-watchlist-spark',
    columns: 'sj-pro-watchlist-columns',
    flash: 'sj-pro-watchlist-flash',
};
type Key = keyof typeof keys;
export type ViewMode = RowMode | 'heat';
export type SortColumn = Column | 'symbol';
export type Sort = 'custom' | `${SortColumn}${'Desc' | 'Asc'}`;
export type Flash = 'row' | 'price' | 'none';
type TableGroup = { name: string; columns: Column[] };
const groups: TableGroup[] = [
    { name: '行情', columns: quoteColumns },
    { name: '成交', columns: ['vol', 'yesterday', 'ratio', 'amount', 'avg'] },
    { name: '期權', columns: ['price', 'basis', 'expiry'] },
    { name: '延長時段', columns: ['pre', 'post', 'extChg'] },
];
export const defaultConfig = {
    spark: true, columns: [...priorities] as Priority[], primary: 'auto' as Primary, logo: true,
    compactLogo: false, compactSpark: false, compactColumns: [...priorities] as Priority[],
    tableGroups: groups, tableGroup: 0, symbolWidth: 'standard' as const,
    session: 'all' as const, chartType: 'intraday' as const, chartColumns: 0, gridColumns: 0,
    chartVolume: true, gridVolume: true, bigChange: true,
    details: ['bid', 'ask', 'high', 'low', 'vol'] as Column[],
};
type Config = Partial<Omit<typeof defaultConfig, 'symbolWidth' | 'session' | 'chartType'> & {
    symbolWidth: 'narrow' | 'standard' | 'wide';
    session: 'all' | 'day';
    chartType: 'intraday' | 'daily';
}>;

function validColumns(input: unknown): Column[] {
    if (!Array.isArray(input)) return [];
    return [...new Set(input.filter((key): key is Column => typeof key === 'string' && Object.prototype.hasOwnProperty.call(labels, key)))];
}

function normalize(config: Config): Required<Config> {
    const choices = Array.isArray(config.tableGroups) ? config.tableGroups.flatMap(g => {
        const columns = validColumns(g?.columns);
        return columns.length && typeof g?.name === 'string' ? [{ name: g.name, columns }] : [];
    }) : [];
    const tableGroups = choices.length ? choices : groups;
    const flag = (value?: boolean) => value !== false;
    const count = (n: number | undefined, allowed: number[]) => n && allowed.includes(n) ? n : 0;
    return {
        columns: columnsOf(config.columns), spark: flag(config.spark), logo: flag(config.logo),
        compactLogo: config.compactLogo === true, compactSpark: config.compactSpark === true,
        compactColumns: columnsOf(config.compactColumns),
        primary: config.primary === 'name' || config.primary === 'code' ? config.primary : 'auto',
        tableGroups, tableGroup: Number.isInteger(config.tableGroup) && tableGroups[config.tableGroup!] ? config.tableGroup! : 0,
        symbolWidth: config.symbolWidth === 'narrow' || config.symbolWidth === 'wide' ? config.symbolWidth : 'standard',
        session: config.session === 'day' ? 'day' : 'all',
        chartType: config.chartType === 'daily' ? 'daily' : 'intraday',
        chartColumns: count(config.chartColumns, [1, 2, 3]), gridColumns: count(config.gridColumns, [2, 3, 4, 5]),
        chartVolume: flag(config.chartVolume), gridVolume: flag(config.gridVolume), bigChange: flag(config.bigChange),
        details: Array.isArray(config.details) ? validColumns(config.details) : defaultConfig.details,
    };
}

type Views = Record<string, { mode: ViewMode; config: Config }>;
/** by-list 裡「套用到所有清單」的那一筆；清單 id 由伺服器產生，不會是這個字 */
const ALL = '*';
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
    listeners.add(fn);
    const storage = (event: StorageEvent) => { if (!event.key || Object.values(keys).includes(event.key)) fn(); };
    if (typeof window !== 'undefined') window.addEventListener?.('storage', storage);
    return () => {
        listeners.delete(fn);
        if (typeof window !== 'undefined') window.removeEventListener?.('storage', storage);
    };
}
function read(key: Key) {
    try { return localStorage.getItem(keys[key]); } catch { return null; }
}
export function writeWatchPrefs(changes: Partial<Record<Key, string>>) {
    try {
        for (const [key, value] of Object.entries(changes)) localStorage.setItem(keys[key as Key], value);
    } catch {
        // 本機設定儲存失敗不能讓已提交的伺服器操作被當成失敗。
    } finally {
        listeners.forEach(fn => fn());
    }
}
function parse(raw: string | null) {
    try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function byList(): Views {
    const obj = parse(read('lists'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
}
export function rowMode(value: unknown): RowMode {
    if (value === 'pager') return 'big';
    return value === 'compact' || value === 'expanded' || value === 'big' || value === 'table' || value === 'chart' || value === 'grid' ? value : 'list';
}
export function saveView(id: string, mode: RowMode, config: Config, all = false) {
    if (all) {
        // 原有的全域 key 照原本的格式寫，讀這些 key 的較早版本不受影響；各模式的細項放在保留的 '*'，清掉各清單自己的設定。
        const full = normalize(config);
        writeWatchPrefs({ view: mode, spark: full.spark ? '1' : '0', primary: full.primary, columns: JSON.stringify(full.columns),
            lists: JSON.stringify({ [ALL]: { mode, config: full } }) });
    } else if (id) {
        writeWatchPrefs({ lists: JSON.stringify({ ...byList(), [id]: { mode, config } }) });
    }
}
export function relocateView(id: string, next?: string, keep = false) {
    const views = byList();
    if (!Object.prototype.hasOwnProperty.call(views, id)) return;
    if (next) views[next] = views[id]!;
    if (!keep) delete views[id];
    writeWatchPrefs({ lists: JSON.stringify(views) });
}
export function nextSort(current: Sort, col: SortColumn): Sort {
    return current === col + 'Desc' ? `${col}Asc` : current === col + 'Asc' ? 'custom' : `${col}Desc`;
}
function parseSort(value: string | null): Sort {
    return value && [...Object.keys(labels), 'symbol'].some(col => value === col + 'Desc' || value === col + 'Asc')
        ? value as Sort : 'custom';
}
function columnsOf(value: unknown) {
    return Array.isArray(value) && value.every(v => optionalColumns.includes(v)) ? [...new Set<Priority>(value)] : [...priorities];
}
export function getWatchPrefs(id: string) {
    const { [ALL]: shared, [id]: view } = byList();
    const config = normalize({
        primary: read('primary') as Primary, logo: read('logo') !== 'off', spark: read('spark') !== '0', columns: parse(read('columns')),
        ...shared?.config, ...view?.config,
    });
    const flash = read('flash');
    return {
        mode: rowMode(view?.mode ?? read('view')), config, primary: config.primary, logo: config.logo,
        sort: parseSort(read('sort')), grouped: read('group') === 'type',
        flash: (flash === 'none' || flash === 'price' ? flash : 'row') as Flash,
    };
}
export type WatchPrefs = ReturnType<typeof getWatchPrefs>;
const snapshot = () => JSON.stringify((Object.keys(keys) as Key[]).map(read));
export function useWatchPrefs(id: string) {
    const version = useSyncExternalStore(subscribe, snapshot);
    return useMemo(() => getWatchPrefs(id), [id, version]);
}

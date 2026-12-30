import { useSyncExternalStore, useMemo } from 'react';
import { labels, optionalColumns, priorities, quoteColumns, type Column, type LogoChoice, type Primary, type Priority, type RowMode } from './watchlist-layout';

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
    spark: true, columns: [...priorities] as Priority[], primary: 'auto' as Primary, logo: true, logoSize: 'standard' as LogoChoice,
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

/** 面板自己的預設（存在版面的 watchDefaults）：使用者沒存過的設定才採用 */
export type WatchDefaults = { spark?: boolean; columns?: Priority[] };
const panelKeys = ['spark', 'columns'] as const;
type PanelKey = typeof panelKeys[number];

/** 版面檔可能是任意內容：不認得的值略過，沒有一項可用就當作沒有 */
export function watchDefaultsOf(value: unknown): WatchDefaults | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const { spark, columns } = value as Record<string, unknown>;
    const known = Array.isArray(columns) ? [...new Set(columns.filter((c): c is Priority => optionalColumns.includes(c)))] : [];
    const out: WatchDefaults = {
        ...(typeof spark === 'boolean' ? { spark } : {}),
        ...(Array.isArray(columns) && (known.length || !columns.length) ? { columns: known } : {}),
    };
    return Object.keys(out).length ? out : undefined;
}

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
        logoSize: config.logoSize === 'small' || config.logoSize === 'large' ? config.logoSize : 'standard',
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
/** null = 拿掉這個設定 */
export function writeWatchPrefs(changes: Partial<Record<Key, string | null>>) {
    try {
        for (const [key, value] of Object.entries(changes)) {
            if (value === null) localStorage.removeItem(keys[key as Key]);
            else localStorage.setItem(keys[key as Key], value);
        }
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
/** 只存 config 裡有的欄位；沒存的照上一層（所有清單、面板預設、一般預設） */
export function saveView(id: string, mode: RowMode, config: Config, all = false) {
    if (all) {
        // 原有的全域 key 照原本的格式寫，較早的版本讀得懂，改了也算數；各模式的細項放在保留的 '*'，清掉各清單自己的設定。
        const { spark, primary, ...full } = normalize(config);
        const rest = Object.fromEntries(Object.entries(full).filter(([key]) => config[key as keyof Config] !== undefined));
        writeWatchPrefs({ view: mode, primary,
            spark: config.spark === undefined ? null : spark ? '1' : '0',
            columns: config.columns === undefined ? null : JSON.stringify(baseColumns(full.columns)),
            lists: JSON.stringify({ [ALL]: { mode, config: rest } }) });
    } else if (id) {
        writeWatchPrefs({ lists: JSON.stringify({ ...byList(), [id]: { mode, config } }) });
    }
}
const configOf = (view?: { config: Config }): Config => view?.config && typeof view.config === 'object' ? view.config : {};
/** 使用者存過的欄位：這份清單自己的；`all` 時連同所有清單的。改一項時以此為底，沒選過的不跟著存 */
export function savedConfig(id: string, all = false): Config {
    const { [ALL]: shared, [id]: view } = byList();
    if (!all) return { ...configOf(view) };
    const { spark, columns, primary } = getWatchPrefs('').config;
    const keys = savedKeys(configOf(shared));
    return {
        ...configOf(shared), ...(keys.includes('spark') ? { spark } : {}), ...(keys.includes('columns') ? { columns } : {}),
        ...(read('primary') === null ? {} : { primary }), ...configOf(view),
    };
}
/** 恢復預設：拿掉存過的走勢線與加欄，不寫進面板自己的預設，其他面板才不會跟著變。 */
export function resetView(id: string, all = false, defaults?: WatchDefaults) {
    const { spark, columns, ...rest } = defaultConfig;
    if (all) { saveView(id, 'list', rest, true); return; }
    // 「所有清單」存過的值還在：一般面板寫明預設值才回得去；有自己預設的面板不寫
    const shared = savedKeys(configOf(byList()[ALL]));
    const needs = (key: PanelKey) => shared.includes(key) && defaults?.[key] === undefined;
    saveView(id, 'list', { ...rest, ...(needs('spark') ? { spark } : {}), ...(needs('columns') ? { columns } : {}) });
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
/** 較早的版本認得的欄位；多一個不認得的，它整組都不採用 */
const baseColumns = (value: unknown) => columnsOf(value).filter(col => (priorities as readonly Priority[]).includes(col));
/** 走勢線與加欄中使用者存過的：全域 key，或傳入的清單設定裡有的 */
function savedKeys(...configs: Config[]): PanelKey[] {
    return panelKeys.filter(key => read(key) !== null || configs.some(config => config[key] !== undefined));
}
export function getWatchPrefs(id: string, defaults?: WatchDefaults) {
    const { [ALL]: shared, [id]: view } = byList();
    const columns = parse(read('columns'));
    // 原有的 key 被較早的版本改過，就照它的，不用 '*' 裡的舊值
    const all = JSON.stringify(baseColumns(shared?.config?.columns)) === JSON.stringify(columns);
    const saved = savedKeys(configOf(shared), configOf(view));
    const panel = panelKeys.filter(key => defaults?.[key] !== undefined && !saved.includes(key));
    const config = normalize({
        logo: read('logo') !== 'off', ...shared?.config, ...(all ? {} : { columns }),
        primary: read('primary') as Primary, spark: read('spark') !== '0', ...view?.config,
        ...Object.fromEntries(panel.map(key => [key, defaults![key]])),
    });
    const flash = read('flash');
    return {
        mode: rowMode(view?.mode ?? read('view')), config, primary: config.primary, logo: config.logo,
        sort: parseSort(read('sort')), grouped: read('group') === 'type',
        defaults,
        flash: (flash === 'none' || flash === 'price' ? flash : 'row') as Flash,
    };
}
export type WatchPrefs = ReturnType<typeof getWatchPrefs>;
const snapshot = () => JSON.stringify((Object.keys(keys) as Key[]).map(read));
export function useWatchPrefs(id: string, defaults?: unknown) {
    const version = useSyncExternalStore(subscribe, snapshot);
    return useMemo(() => getWatchPrefs(id, watchDefaultsOf(defaults)), [id, defaults, version]);
}

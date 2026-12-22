import { useSyncExternalStore, useMemo } from 'react';
import { labels, priorities, type Column, type Primary, type Priority, type RowMode } from './watchlist-layout';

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
export type ViewMode = RowMode | 'table' | 'chart' | 'grid' | 'heat';
export type SortColumn = Column | 'symbol';
export type Sort = 'custom' | `${SortColumn}${'Desc' | 'Asc'}`;
export type Flash = 'row' | 'price' | 'none';
type Config = { spark?: boolean; columns?: Priority[] };
type Views = Record<string, { mode: ViewMode; config: Config }>;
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
    return value === 'compact' || value === 'expanded' || value === 'big' ? value : 'list';
}
export function saveView(id: string, mode: RowMode, config: Config, all = false) {
    if (all) {
        writeWatchPrefs({ view: mode, lists: '{}', spark: config.spark === false ? '0' : '1',
            columns: JSON.stringify(config.columns ?? priorities) });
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
    return Array.isArray(value) && value.every(v => priorities.includes(v)) ? [...new Set<Priority>(value)] : [...priorities];
}
export function getWatchPrefs(id: string) {
    const view = byList()[id];
    const primary = read('primary');
    const flash = read('flash');
    return {
        mode: rowMode(view?.mode ?? read('view')),
        config: {
            ...view?.config,
            columns: columnsOf(view?.config?.columns ?? parse(read('columns'))),
            spark: typeof view?.config?.spark === 'boolean' ? view.config.spark : read('spark') !== '0',
        },
        primary: (primary === 'code' || primary === 'name' ? primary : 'auto') as Primary,
        sort: parseSort(read('sort')), logo: read('logo') !== 'off', grouped: read('group') === 'type',
        flash: (flash === 'none' || flash === 'price' ? flash : 'row') as Flash,
    };
}
export type WatchPrefs = ReturnType<typeof getWatchPrefs>;
const snapshot = () => JSON.stringify((Object.keys(keys) as Key[]).map(read));
export function useWatchPrefs(id: string) {
    const version = useSyncExternalStore(subscribe, snapshot);
    return useMemo(() => getWatchPrefs(id), [id, version]);
}

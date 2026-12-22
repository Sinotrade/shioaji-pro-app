import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getWatchPrefs, nextSort, relocateView, rowMode, saveView, writeWatchPrefs } from './watchlist-prefs';

const storage = new Map<string, string>();
beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('normalizes mobile and deferred modes without changing their stored values', () => {
    for (const value of ['spark', 'klines', 'chips', 'heat', 'unknown', undefined]) expect(rowMode(value)).toBe('list');
    expect(rowMode('pager')).toBe('big');
    writeWatchPrefs({ view: 'compact', lists: '{"a":{"mode":"pager","config":{"spark":false}}}' });
    expect(getWatchPrefs('a')).toMatchObject({ mode: 'big', config: { spark: false } });
    expect(getWatchPrefs('b').mode).toBe('compact');
    expect(storage.get('sj-pro-watchlist-view-by-list')).toContain('pager');
});

it('keeps overrides on rename/copy, removes deleted IDs and clears overrides when applying globally', () => {
    saveView('a', 'expanded', { spark: false });
    saveView('b', 'big', {});
    relocateView('a', 'c');
    relocateView('b', 'd', true);
    expect(['a', 'b', 'c', 'd'].map(id => getWatchPrefs(id).mode)).toEqual(['list', 'big', 'expanded', 'big']);
    relocateView('d');
    expect(getWatchPrefs('d').mode).toBe('list');
    saveView('c', 'compact', { spark: false, columns: ['qty', 'chg'] }, true);
    expect(Object.keys(JSON.parse(storage.get('sj-pro-watchlist-view-by-list')!))).toEqual(['*']);
    expect(getWatchPrefs('b')).toMatchObject({ mode: 'compact', config: { spark: false, columns: ['qty', 'chg'] } });
});

it('recovers malformed preferences and cycles a shared sort across lists', () => {
    writeWatchPrefs({ lists: '{', sort: 'hahaDesc', primary: 'bad', columns: '["missing"]' });
    expect(getWatchPrefs('a')).toMatchObject({ mode: 'list', sort: 'custom', primary: 'auto' });
    writeWatchPrefs({ sort: nextSort('custom', 'pct') });
    expect(getWatchPrefs('b').sort).toBe('pctDesc');
    expect(nextSort('pctDesc', 'pct')).toBe('pctAsc');
    expect(nextSort('pctAsc', 'pct')).toBe('custom');
    expect(nextSort('pctAsc', 'price')).toBe('priceDesc');
});

it('keeps mode details across switches, relocations and global defaults without changing other panels', () => {
    writeWatchPrefs({ columns: '["vol"]', logo: 'on' });
    saveView('a', 'chart', { session: 'day', chartColumns: 2, primary: 'code', logo: false });
    const a = getWatchPrefs('a');
    expect(a).toMatchObject({ mode: 'chart', primary: 'code', logo: false, config: { columns: ['vol'], session: 'day' } });
    expect(getWatchPrefs('b')).toMatchObject({ mode: 'list', primary: 'auto', logo: true, config: { session: 'all' } });
    saveView('a', 'grid', { ...a.config, gridColumns: 5, gridVolume: false });
    relocateView('a', 'c');
    saveView('c', 'grid', getWatchPrefs('c').config, true);
    expect(getWatchPrefs('new')).toMatchObject({
        mode: 'grid', primary: 'code', config: { session: 'day', gridVolume: false, gridColumns: 5, chartColumns: 2 },
    });
    expect(storage.get('sj-pro-symbol-logo')).toBe('on');
    // 原有的全域 key 格式不變，其他讀取程式（較早的版本）照樣讀得懂；新細項只放在 '*'
    expect(storage.get('sj-pro-watchlist-view')).toBe('grid');
    expect(storage.get('sj-pro-watchlist-columns')).toBe('["vol"]');
    expect(storage.get('sj-pro-watchlist-primary')).toBe('code');
    expect(storage.get('sj-pro-watchlist-spark')).toBe('1');
    // 之後單改一份清單，所有清單的預設留著
    saveView('x', 'table', { symbolWidth: 'wide' });
    expect(getWatchPrefs('y')).toMatchObject({ mode: 'grid', config: { gridColumns: 5 } });
});

it('keeps values an earlier version reads, and takes what it wrote since', () => {
    saveView('a', 'list', { columns: ['amp', 'vol'], spark: false, primary: 'code' }, true);
    // 較早的版本不認得 amp，整組會退回預設；只寫它認得的
    expect(storage.get('sj-pro-watchlist-columns')).toBe('["vol"]');
    expect(getWatchPrefs('b').config).toMatchObject({ columns: ['amp', 'vol'], spark: false, primary: 'code' });
    writeWatchPrefs({ spark: '1', primary: 'name', columns: '["time"]' });
    expect(getWatchPrefs('b').config).toMatchObject({ columns: ['time'], spark: true, primary: 'name' });
});

it('ignores a columns or view value of the wrong shape', () => {
    writeWatchPrefs({ columns: '{"order":["vol"],"session":"day"}', lists: '{"*":5,"a":null,"b":{"mode":"grid","config":"x"}}' });
    expect(getWatchPrefs('a')).toMatchObject({ mode: 'list', config: { session: 'all', columns: ['chg', 'vol', 'bidAsk', 'time', 'qty'] } });
    expect(getWatchPrefs('b')).toMatchObject({ mode: 'grid', config: { session: 'all' } });
});

it('rejects invalid dimensions, stale columns and empty groups', () => {
    writeWatchPrefs({ lists: '{"a":{"mode":"table","config":{"gridColumns":99,"chartColumns":-1,"tableGroups":[null,{"name":"X","columns":["__proto__"]}],"tableGroup":100,"session":"ext"}}}' });
    expect(getWatchPrefs('a').config).toMatchObject({ gridColumns: 0, chartColumns: 0, session: 'all', tableGroup: 0 });
    expect(getWatchPrefs('a').config.tableGroups[0]?.columns).toHaveLength(13);
});

it('keeps the logo size per list and falls back to standard', () => {
    expect(getWatchPrefs('s').config.logoSize).toBe('standard');
    saveView('s', 'list', { logoSize: 'large' });
    expect(getWatchPrefs('s').config.logoSize).toBe('large');
    expect(getWatchPrefs('t').config.logoSize).toBe('standard');
    writeWatchPrefs({ lists: '{"s":{"mode":"list","config":{"logoSize":"huge"}}}' });
    expect(getWatchPrefs('s').config.logoSize).toBe('standard');
});

it('starts compact without logos or sparklines and keeps its priorities separate from list', () => {
    const initial = getWatchPrefs('w').config;
    expect(initial).toMatchObject({ logo: true, spark: true, compactLogo: false, compactSpark: false });
    saveView('w', 'compact', { ...initial, compactSpark: true, compactColumns: ['time'] });
    const changed = getWatchPrefs('w').config;
    expect(changed.compactColumns).toEqual(['time']);
    expect(changed.columns).toEqual(initial.columns);
    expect(changed.compactSpark).toBe(true);
});

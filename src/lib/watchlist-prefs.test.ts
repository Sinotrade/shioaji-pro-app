import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getWatchPrefs, nextSort, relocateView, rowMode, saveView, writeWatchPrefs } from './watchlist-prefs';

const storage = new Map<string, string>();
beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('normalizes mobile and deferred modes without changing their stored values', () => {
    for (const value of ['spark', 'klines', 'chips', 'table', 'chart', 'grid', 'heat', 'unknown', undefined]) expect(rowMode(value)).toBe('list');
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
    expect(storage.get('sj-pro-watchlist-view-by-list')).toBe('{}');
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

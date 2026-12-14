import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadPrefs(saved?: string | null) {
    vi.resetModules();
    const store = new Map<string, string>();
    if (typeof saved === 'string') {
        store.set('sj-pro-chart-grid-style', saved);
    }
    const listeners = new Map<string, Set<(e: StorageEvent) => void>>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
            store.set(k, v);
        },
        removeItem: (k: string) => {
            store.delete(k);
        },
    });
    vi.stubGlobal('window', {
        addEventListener: (type: string, fn: (e: StorageEvent) => void) => {
            const set = listeners.get(type) ?? new Set();
            set.add(fn);
            listeners.set(type, set);
        },
        removeEventListener: (type: string, fn: (e: StorageEvent) => void) => {
            listeners.get(type)?.delete(fn);
        },
    });
    const mod = await import('./chart-grid-prefs');
    return { mod, store, listeners };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('chart-grid-prefs', () => {
    it('defaults to horz, persists changes, and ignores invalid stored values', async () => {
        const { mod, store } = await loadPrefs();
        expect(mod.getChartGridStyle()).toBe('horz');

        mod.setChartGridStyle('both');
        expect(mod.getChartGridStyle()).toBe('both');
        expect(store.get(mod.CHART_GRID_KEY)).toBe('both');

        mod.setChartGridStyle('none');
        expect(mod.getChartGridStyle()).toBe('none');
        expect(store.get(mod.CHART_GRID_KEY)).toBe('none');

        const { mod: fallbackMod } = await loadPrefs('diagonal');
        expect(fallbackMod.getChartGridStyle()).toBe('horz');
    });

    it('synchronizes across windows via storage event and cycles through horz -> both -> none -> horz', async () => {
        const { mod, store, listeners } = await loadPrefs('horz');
        const seen: string[] = [];
        const unsub = mod.subscribeChartGridStyle(() => seen.push(mod.getChartGridStyle()));

        store.set(mod.CHART_GRID_KEY, 'none');
        for (const fn of listeners.get('storage') ?? []) {
            fn({ key: mod.CHART_GRID_KEY } as StorageEvent);
        }
        expect(mod.getChartGridStyle()).toBe('none');
        expect(seen).toEqual(['none']);

        // Unrelated storage key does not emit
        for (const fn of listeners.get('storage') ?? []) {
            fn({ key: 'other-key' } as StorageEvent);
        }
        expect(seen).toEqual(['none']);
        unsub();

        expect(mod.nextChartGridStyle('horz')).toBe('both');
        expect(mod.nextChartGridStyle('both')).toBe('none');
        expect(mod.nextChartGridStyle('none')).toBe('horz');
    });

    it('maps styles to lightweight-charts grid options cleanly', async () => {
        const { mod } = await loadPrefs();
        expect(mod.chartGridOptions('none', 'rgba(80, 80, 77, 0.3)')).toEqual({
            vertLines: { visible: false, color: 'rgba(80, 80, 77, 0.3)' },
            horzLines: { visible: false, color: 'rgba(80, 80, 77, 0.3)' },
        });
        expect(mod.chartGridOptions('horz', 'rgba(80, 80, 77, 0.3)')).toEqual({
            vertLines: { visible: false, color: 'rgba(80, 80, 77, 0.3)' },
            horzLines: { visible: true, color: 'rgba(80, 80, 77, 0.3)', style: 0 },
        });
        expect(mod.chartGridOptions('both', 'rgba(80, 80, 77, 0.3)')).toEqual({
            vertLines: { visible: true, color: 'rgba(80, 80, 77, 0.3)', style: 4 },
            horzLines: { visible: true, color: 'rgba(80, 80, 77, 0.3)', style: 4 },
        });
    });
});

// 排行列的即時價：只訂閱看得到的列、只訂 Tick；比排行查詢舊的 Tick 不採用，試撮時停在最後一筆成交
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    quotes: {} as Record<string, unknown>,
    listeners: new Set<() => void>(),
    retained: [] as string[],
    release: vi.fn(),
    onScreen: false,
}));
vi.mock('../lib/stream', () => ({
    ensureStream: () => undefined,
    getQuote: (code: string) => h.quotes[code],
    subscribeQuoteStore: (_code: string, fn: () => void) => { h.listeners.add(fn); return () => h.listeners.delete(fn); },
}));
vi.mock('../lib/quote-ownership', () => ({
    retainQuote: (c: { code: string }, type: string) => { h.retained.push(`${c.code}:${type}`); return h.release; },
}));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: async (code: string) => ({ code }) }));
vi.mock('../lib/stock-index', () => ({ loadStockDetails: async () => [], categoryOf: () => null, sectorLabel: () => '', focusSector: () => undefined }));
vi.mock('../hooks/use-visible-load', () => ({ useOnScreen: () => h.onScreen }));
vi.mock('../hooks/use-auto-refresh', () => ({ useAutoRefresh: () => undefined, RANKING_REFRESH_MS: 60_000 }));
vi.mock('../hooks/use-query', () => ({
    useQuery: () => ({ data: ROWS, error: null, loading: false, updatedAt: 1, refresh: async () => undefined }),
}));
import { ScannerPanel } from './scanner-panel';

const ROWS = [{ code: '2330', name: '台積電', close: 100, change_price: 0, total_volume: 1000, total_amount: 1e8, datetime: '2026-12-22T10:00:00.500000' }];
const tick = (time: string, close: string, over = {}) => ({ tick: { date: '2026-12-22', time, close, price_chg: String(Number(close) - 100), total_volume: 1234, ...over } });
const panel = () => createElement(ScannerPanel, { onPick: () => undefined });
let root: ReactTestRenderer;

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    await act(async () => { root = create(panel()); });
});
afterEach(async () => {
    await act(async () => root.unmount());
    h.quotes = {};
    h.listeners.clear(); h.retained.length = 0; h.onScreen = false; h.release.mockClear();
    vi.unstubAllGlobals();
});
const show = (onScreen: boolean) => act(async () => { h.onScreen = onScreen; root.update(panel()); });
const text = () => JSON.stringify(root.toJSON());
const push = (quote: unknown) => act(async () => { h.quotes['2330'] = quote; h.listeners.forEach((fn) => fn()); });

it('subscribes Tick only while the row is on screen', async () => {
    expect(h.retained).toEqual([]);
    await show(true);
    expect(h.retained).toEqual(['2330:Tick']);
    await show(false);
    expect(h.release).toHaveBeenCalledTimes(1);
});

it('shows the live price, change and volume from a newer tick', async () => {
    await push(tick('10:00:01.000000', '105'));
    expect(text()).toContain('105.00');
    expect(text()).toContain('+5.00%');
    expect(text()).toContain('1,234');
});

it('keeps the ranking price when the tick is older', async () => {
    await push(tick('09:59:59.000000', '95'));
    expect(text()).toContain('100.00');
    expect(text()).not.toContain('95.00');
});

it('stays on the last real trade during a simulated match', async () => {
    const trial = tick('10:00:02.000000', '110', { simtrade: true });
    await push(trial);
    expect(text()).toContain('100.00');
    await push({ ...trial, lastTrade: tick('10:00:01.000000', '105').tick });
    expect(text()).toContain('105.00');
    expect(text()).not.toContain('110.00');
});

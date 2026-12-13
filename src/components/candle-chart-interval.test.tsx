// candle-chart K 線週期跟版面一起存（#331）元件層測試
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { created, kbars, logicalRangeHandlers } from './chart-session.test-harness';

vi.hoisted(() => {
    const store = new Map<string, string>();
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), key: () => null, length: 0 };
    (globalThis as any).localStorage = ls;
    (globalThis as any).window = Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { search: '', href: 'http://x/' } });
    (globalThis as any).document = { addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, getContext: () => null }), body: {} };
});
vi.mock('../lib/trade', () => ({ notify: () => {}, placeQuickOrder: async () => {} }));
const { historyBackend } = vi.hoisted(() => ({ historyBackend: vi.fn() }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: async () => {}, updateOrderPrice: async () => {}, fetchKbars: (...args: unknown[]) => historyBackend(...args) }));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());

let quote: any = undefined;
const listeners = new Set<() => void>();
vi.mock('../hooks/use-stream', async () => {
    const React = await import('react');
    return {
        useQuote: () =>
            React.useSyncExternalStore(
                (l: () => void) => {
                    listeners.add(l);
                    return () => listeners.delete(l);
                },
                () => quote,
            ),
    };
});
const fetchMock = vi.fn();
vi.mock('../lib/chart-history', () => ({
    fetchChartHistory: (...a: unknown[]) => fetchMock(...a),
    nextChartHistoryRevision: () => Math.random(),
}));

import { CandleChart } from './candle-chart';
import { newInstance, saveInstances } from '../lib/indicator-defs';
import { dateStrOffset, wallClockToUtc } from '../lib/utils/kbars';

const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } as any;

const flush = async () => {
    for (let i = 0; i < 6; i++) await act(async () => {});
};
const mounted: ReactTestRenderer[] = [];
function mount(props: any) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(CandleChart, props), {
            createNodeMock: () => ({ clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {}, style: {} }),
        });
    });
    mounted.push(r);
    return r;
}
const setNow = (s: string) => vi.setSystemTime(new Date(`${s}+08:00`));
const btn = (r: ReactTestRenderer, label: string) =>
    r.root.findAll((n) => n.type === 'button' && n.children.join('') === label);


beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
        key: () => null,
        length: 0,
    });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    created.length = 0;
    logicalRangeHandlers.length = 0;
    quote = undefined;
    fetchMock.mockReset();
    historyBackend.mockReset();
    const sma = newInstance('sma');
    sma.params = { ...sma.params, period: 20 };
    saveInstances([sma, newInstance('vwap')]);
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    listeners.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const BARS = kbars([['2026-09-25T09:00:00', '2026-09-25T13:30:00', () => 1000]]);
// MA warmup can append older pages. Interval persistence owns the initial
// request ending today, independently of subsequent history pagination.
const fromDays = () => fetchMock.mock.calls.filter(c => c[2] === dateStrOffset(0)).map(c => c[1]);

describe('CandleChart interval persistence (#331)', () => {
    it('switches directly to 4h and keeps the first night tick separate from the day close', async () => {
        setNow('2026-09-25T15:00:00');
        saveInstances([]);
        fetchMock.mockResolvedValue(kbars([['2026-09-25T08:45:00', '2026-09-25T13:45:00', () => 1000]]));
        const r = mount({ contract: { code: 'TMFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: null } });
        await flush();
        act(() => btn(r, '4h')[0]!.props.onClick());
        await flush();
        expect(btn(r, '4h')[0]!.props['aria-pressed']).toBe(true);
        const series = created.find(s => s.kind === 'Candlestick')!;
        expect(series.last).toEqual(['12:45', '13:45'].map(time => ({
            time: wallClockToUtc(`2026-09-25T${time}:00`), open: 1000, high: 1000, low: 1000, close: 1000,
        })));
        act(() => {
            quote = { tick: { code: 'TMFR1', date: '2026-09-25', time: '15:00:00', close: 1010, volume: 1 } };
            listeners.forEach(l => l());
        });
        await flush();
        expect(series.update).toHaveBeenLastCalledWith({ time: wallClockToUtc('2026-09-25T19:00:00'), open: 1010, high: 1010, low: 1010, close: 1010 });
    });

    it.each([2, 10, 20, 30, 45, 90, 120])('aggregates history and starts a new live bar at the %im boundary', async minutes => {
        setNow('2026-09-25T12:00:00');
        saveInstances([]);
        // Noon is a shared boundary for all of the additional intervals.
        const noon = wallClockToUtc('2026-09-25T12:00:00');
        fetchMock.mockResolvedValue(kbars([['2026-09-25T10:00:00', '2026-09-25T12:00:00', t => 1000 + (t - noon) / 60]]));
        const r = mount({ contract: { ...stk }, interval: `${minutes}m` });
        await flush();
        expect(r.root.findByProps({ 'aria-label': `更多 K 線週期，目前為 ${minutes}m` })).toBeDefined();
        const series = created.find(s => s.kind === 'Candlestick')!;
        expect(series.last.at(-1)).toEqual({ time: noon, open: 1001 - minutes, high: 1000, low: 1001 - minutes, close: 1000 });
        act(() => {
            quote = { tick: { code: '2330', date: '2026-09-25', time: '12:00:00', close: 1002, volume: 1 } };
            listeners.forEach(l => l());
        });
        await flush();
        expect(series.update).toHaveBeenLastCalledWith({ time: noon + minutes * 60, open: 1002, high: 1002, low: 1002, close: 1002 });
    });

    it.each(['1W', '1M'] as const)('loads and switches to the stored %s interval', async interval => {
        setNow('2026-09-25T20:00:00');
        saveInstances([]);
        fetchMock.mockResolvedValue(BARS);
        const onChange = vi.fn();
        const r = mount({ contract: { ...stk }, interval, onIntervalChange: onChange });
        await flush();
        expect(btn(r, interval)[0]!.props['aria-pressed']).toBe(true);
        const series = created.find(s => s.kind === 'Candlestick')!;
        expect(series.last).toEqual([{ time: wallClockToUtc(interval === '1W' ? '2026-09-21' : '2026-09-01'), open: 1000, high: 1000, low: 1000, close: 1000 }]);
        act(() => btn(r, interval === '1W' ? '1M' : '1W')[0]!.props.onClick());
        expect(onChange).toHaveBeenCalledWith(interval === '1W' ? '1M' : '1W');
    });

    it.each([
        ['1W', '2026-09-21', '2026-09-28'],
        ['1M', '2026-09-01', '2026-10-01'],
    ] as const)('updates the current %s bar and opens the next calendar bar', async (interval, current, next) => {
        setNow('2026-09-25T20:00:00');
        saveInstances([]);
        fetchMock.mockResolvedValue(BARS);
        mount({ contract: { ...stk }, interval });
        await flush();
        const series = created.find(s => s.kind === 'Candlestick')!;
        const tick = async (date: string, price: number) => {
            act(() => {
                quote = { tick: { code: '2330', date, time: '13:31:00', close: price, volume: 1 } };
                listeners.forEach(l => l());
            });
            await flush();
        };
        await tick('2026-09-25', 1001);
        expect(series.update).toHaveBeenLastCalledWith({ time: wallClockToUtc(current), open: 1000, high: 1001, low: 1000, close: 1001 });
        await tick(next, 1002);
        expect(series.update).toHaveBeenLastCalledWith({ time: wallClockToUtc(next), open: 1002, high: 1002, low: 1002, close: 1002 });
    });

    it('defaults to 5m when the panel has no stored interval', async () => {
        setNow('2026-09-25T20:00:00');
        fetchMock.mockResolvedValue(BARS);
        mount({ contract: { ...stk }, onIntervalChange: () => {} });
        await flush();
        expect(fromDays()[0]).toBe(dateStrOffset(10));
    });

    it('loads the stored interval and reports clicks without keeping private state', async () => {
        setNow('2026-09-25T20:00:00');
        fetchMock.mockResolvedValue(BARS);
        const onChange = vi.fn();
        const r = mount({ contract: { ...stk }, interval: '1D', onIntervalChange: onChange });
        await flush();
        expect(fromDays().at(-1)).toBe(dateStrOffset(240));
        act(() => btn(r, '60m')[0]!.props.onClick());
        expect(onChange).toHaveBeenCalledWith('60m');
        await flush();
        // controlled: until the workspace stores the new value the chart stays on 1D
        expect(fromDays().at(-1)).toBe(dateStrOffset(240));
        act(() => r.update(createElement(CandleChart, { contract: { ...stk }, interval: '60m', onIntervalChange: onChange } as any)));
        await flush();
        expect(fromDays().at(-1)).toBe(dateStrOffset(60));
    });

    it('ignores an unknown stored interval and falls back to 5m', async () => {
        setNow('2026-09-25T20:00:00');
        fetchMock.mockResolvedValue(BARS);
        mount({ contract: { ...stk }, interval: '3h', onIntervalChange: () => {} });
        await flush();
        expect(fromDays()[0]).toBe(dateStrOffset(10));
    });

    it('popouts use the interval only as the initial value', async () => {
        setNow('2026-09-25T20:00:00');
        fetchMock.mockResolvedValue(BARS);
        const r = mount({ contract: { ...stk }, interval: '15m' });
        await flush();
        expect(fromDays().at(-1)).toBe(dateStrOffset(20));
        act(() => btn(r, '1m')[0]!.props.onClick());
        await flush();
        expect(fromDays().at(-1)).toBe(dateStrOffset(3));
    });
});


it('retries the same older-history page after a transient scroll failure', async () => {
    setNow('2026-09-25T20:00:00');
    saveInstances([]);
    const history = await vi.importActual<typeof import('../lib/chart-history')>('../lib/chart-history');
    fetchMock.mockImplementation(history.fetchChartHistory);
    historyBackend.mockResolvedValueOnce(BARS).mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(BARS);
    mount({ contract: { ...stk }, onIntervalChange: () => {} });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => logicalRangeHandlers[0]!({ from: 0, to: 30 }));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const failedRange = fetchMock.mock.calls[1]!.slice(1, 3);
    act(() => logicalRangeHandlers[0]!({ from: 0, to: 30 }));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]!.slice(1, 3)).toEqual(failedRange);
    expect(historyBackend).toHaveBeenCalledTimes(3);
});

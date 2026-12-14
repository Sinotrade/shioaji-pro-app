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
const scale = vi.hoisted(() => ({
    getVisibleLogicalRange: vi.fn((): { from: number; to: number } | null => null),
    setVisibleLogicalRange: vi.fn(),
    scrollToRealTime: vi.fn(),
}));
vi.mock('lightweight-charts', async () => {
    const { lwMock } = await import('./chart-session.test-harness');
    const base = lwMock();
    return { ...base, createChart: () => {
        const chart = base.createChart();
        const timeScale = new Proxy(chart.timeScale(), {
            get: (target, key) => key in scale ? Reflect.get(scale, key) : target[key],
        });
        return new Proxy(chart, { get: (target, key) => key === 'timeScale' ? () => timeScale : target[key] });
    } };
});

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
    scale.getVisibleLogicalRange.mockReset();
    scale.setVisibleLogicalRange.mockClear();
    scale.scrollToRealTime.mockClear();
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
        expect(btn(r, '60m')[0]!.props['aria-pressed']).toBe(true);
        expect(created.find(s => s.kind === 'Candlestick')!.last).toHaveLength(5);
        expect(fromDays()).toEqual([dateStrOffset(240)]);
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
        expect(btn(r, '1m')[0]!.props['aria-pressed']).toBe(true);
        expect(created.find(s => s.kind === 'Candlestick')!.last).toHaveLength(270);
        expect(fromDays()).toEqual([dateStrOffset(20)]);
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

it.each(['1m', '15m'] as const)('paints %s from loaded minutes before a slow history response', async interval => {
    setNow('2026-09-25T20:00:00');
    saveInstances([]);
    const history = await vi.importActual<typeof import('../lib/chart-history')>('../lib/chart-history');
    fetchMock.mockImplementation(history.fetchChartHistory);
    historyBackend.mockResolvedValueOnce(BARS).mockImplementation(() => new Promise(() => {}));
    const r = mount({ contract: { ...stk, code: 'switch-' + interval }, interval: '5m' });
    await flush();
    const latest = () => created.filter(s => s.kind === 'Candlestick').at(-1)!.last;
    expect(latest()).toHaveLength(54);
    act(() => btn(r, interval)[0]!.props.onClick());
    await flush();
    expect(latest()).toHaveLength(interval === '1m' ? 270 : 18);
    expect(historyBackend).toHaveBeenCalledTimes(interval === '1m' ? 1 : 2);
    if (interval === '15m') expect(historyBackend.mock.calls[1]!.slice(1, 3)).toEqual([dateStrOffset(20), dateStrOffset(11)]);
});

it('keeps live OHLC and volume through background backfill and repeated switches', async () => {
    setNow('2026-09-25T13:31:00');
    saveInstances([newInstance('volume')]);
    let resolve!: (data: typeof BARS) => void;
    fetchMock.mockResolvedValueOnce(BARS).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const r = mount({ contract: stk, interval: '5m' });
    await flush();
    const series = created.find(s => s.kind === 'Candlestick')!;
    const select = async (label: string) => {
        act(() => btn(r, label)[0]!.props.onClick());
        await flush();
    };
    const tick = async (time: string, close: number) => {
        act(() => {
            quote = { tick: { code: '2330', date: '2026-09-25', time, close, volume: 3 } };
            listeners.forEach(l => l());
        });
        await flush();
    };
    await tick('13:30:01', 1010);
    await select('15m');
    await tick('13:30:30', 1005);
    await tick('13:31:01', 1020);
    resolve(kbars([['2026-09-10T09:00:00', '2026-09-10T09:15:00', () => 900]]));
    await flush();
    expect(series.last[0]).toMatchObject({ open: 900 });
    expect(series.last.at(-1)).toMatchObject({ open: 1010, low: 1005, high: 1020, close: 1020 });
    await select('1m');
    expect(series.last).toHaveLength(272);
    expect(series.last.at(-2)).toMatchObject({ open: 1010, low: 1005, high: 1010, close: 1005 });
    await tick('13:31:30', 1030);
    await select('15m');
    expect(series.last.at(-1)).toMatchObject({ open: 1010, low: 1005, high: 1030, close: 1030 });
    expect(created.filter(s => s.kind === 'Histogram').at(-1)!.last.at(-1)).toMatchObject({ value: 12 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('ignores late background pages after switching again and invalidates the cache on refresh', async () => {
    setNow('2026-09-25T13:31:00');
    saveInstances([]);
    let resolve!: (data: typeof BARS) => void;
    fetchMock.mockResolvedValueOnce(BARS).mockReturnValueOnce(new Promise(r => { resolve = r; }))
        .mockResolvedValueOnce(kbars([['2026-09-25T09:00:00', '2026-09-25T09:03:00', () => 1200]]));
    const r = mount({ contract: stk, interval: '5m' });
    await flush();
    const series = created.find(s => s.kind === 'Candlestick')!;
    act(() => btn(r, '60m')[0]!.props.onClick());
    await flush();
    act(() => btn(r, '3m')[0]!.props.onClick());
    await flush();
    const calls = series.setData.mock.calls.length;
    resolve(kbars([['2026-09-10T09:00:00', '2026-09-10T09:15:00', () => 900]]));
    await flush();
    expect(series.setData).toHaveBeenCalledTimes(calls);
    expect(series.last).toHaveLength(90);
    act(() => r.root.find(n => n.type === 'button' && n.props['aria-label'] === '更新歷史').props.onClick());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(series.last).toHaveLength(1);
    expect(series.last[0]).toMatchObject({ close: 1200 });
});

it.each([
    ['1W', '2026-09-21'],
    ['1M', '2026-09-01'],
] as const)('shows only aligned %s bars until older minutes arrive', async (interval, first) => {
    setNow('2026-09-26T13:31:00');
    saveInstances([]);
    const recent = kbars([
        ['2026-07-29T09:00:00', '2026-07-29T09:01:00', () => 800],
        ['2026-09-25T09:00:00', '2026-09-25T09:01:00', () => 1000],
    ]);
    let resolve!: (data: typeof recent) => void;
    fetchMock.mockResolvedValueOnce(recent).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const r = mount({ contract: stk, interval: '60m' });
    await flush();
    act(() => btn(r, interval)[0]!.props.onClick());
    await flush();
    const series = created.find(s => s.kind === 'Candlestick')!;
    expect(series.last).toHaveLength(1);
    expect(series.last.at(-1)).toMatchObject({ time: wallClockToUtc(first), close: 1000 });
    expect(fetchMock.mock.calls[1]![2]).toBe(dateStrOffset(61));
    resolve(kbars([['2026-07-24T09:00:00', '2026-07-24T09:01:00', () => 700]]));
    await flush();
    expect(series.last[0]).toMatchObject({ open: 700, close: interval === '1M' ? 800 : 700 });
    expect(series.last).toHaveLength(interval === '1M' ? 2 : 3);
});

it('uses cached older minutes for scrolling before requesting another page', async () => {
    setNow('2026-09-25T13:31:00');
    saveInstances([]);
    fetchMock.mockResolvedValue(kbars([
        ['2026-09-20T09:00:00', '2026-09-20T09:01:00', () => 900],
        ['2026-09-21T23:59:00', '2026-09-22T00:01:00', () => 950],
        ['2026-09-25T09:00:00', '2026-09-25T09:01:00', () => 1000],
    ]));
    const r = mount({ contract: stk, interval: '5m' });
    await flush();
    act(() => btn(r, '1m')[0]!.props.onClick());
    await flush();
    const series = created.find(s => s.kind === 'Candlestick')!;
    expect(series.last).toHaveLength(2);
    expect(series.last[0]).toMatchObject({ time: wallClockToUtc('2026-09-22T00:01:00') });
    act(() => logicalRangeHandlers[0]!({ from: 0, to: 30 }));
    await flush();
    expect(series.last).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledOnce();
});

it('does not count a quote already in the initial snapshot again when switching', async () => {
    setNow('2026-09-25T13:30:00');
    saveInstances([newInstance('volume')]);
    quote = { tick: { code: '2330', date: '2026-09-25', time: '13:29:58', close: 1000, volume: 3 } };
    fetchMock.mockResolvedValue(BARS);
    const r = mount({ contract: stk, interval: '5m' });
    await flush();
    act(() => btn(r, '1m')[0]!.props.onClick());
    await flush();
    act(() => btn(r, '3m')[0]!.props.onClick());
    await flush();
    expect(created.filter(s => s.kind === 'Histogram').at(-1)!.last.at(-1)).toMatchObject({ value: 30 });
});

it('only reuses native bars for compatible intervals and preserves cached live tails', async () => {
    setNow('2026-09-25T13:31:00');
    saveInstances([]);
    const five = nativeBars(BARS, 5);
    fetchMock.mockResolvedValueOnce(five).mockResolvedValueOnce(BARS)
        .mockResolvedValueOnce({ ...kbars([]), timeframe: 15 });
    const r = mount({ contract: stk, interval: '5m' });
    await flush();
    const series = created.find(s => s.kind === 'Candlestick')!;
    expect(fetchMock.mock.calls[0]![3].timeframe).toBe(5);
    expect(series.last).toHaveLength(54);
    const select = async (label: string) => {
        act(() => btn(r, label)[0]!.props.onClick());
        await flush();
    };
    await select('1m');
    expect(fetchMock.mock.calls[1]![3].timeframe).toBe(1);
    expect(series.last).toHaveLength(270);
    act(() => {
        quote = { tick: { code: '2330', date: '2026-09-25', time: '13:30:01', close: 1020, volume: 2 } };
        listeners.forEach(l => l());
    });
    await flush();
    await select('5m');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(series.last).toHaveLength(55);
    expect(series.last.at(-1)).toMatchObject({ close: 1020 });
    await select('15m');
    expect(fetchMock.mock.calls[2]!.slice(1, 3)).toEqual([dateStrOffset(20), dateStrOffset(11)]);
    expect(fetchMock.mock.calls[2]![3].timeframe).toBe(15);
    expect(series.last).toHaveLength(19);
    await select('1m');
    expect(series.last).toHaveLength(271);
    expect(fetchMock).toHaveBeenCalledTimes(3);
});


function nativeBars(source: typeof BARS, timeframe: number) {
    return {
        ...Object.fromEntries(Object.entries(source).map(([key, values]) =>
            [key, values.filter((_, i) => (i + 1) % timeframe === 0)])),
        timeframe,
    };
}

it('warms only the settled visible chart and switches to one minute without another request', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('document', { ...document, visibilityState: 'visible' });
    setNow('2026-09-25T13:31:00');
    saveInstances([]);
    fetchMock.mockResolvedValueOnce(nativeBars(BARS, 5)).mockResolvedValueOnce(nativeBars(BARS, 5))
        .mockResolvedValueOnce(BARS);
    const r = mount({ contract: stk, interval: '5m' });
    await flush();
    const other = { ...stk, code: '2317' };
    act(() => r.update(createElement(CandleChart, { contract: other, interval: '5m' })));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenLastCalledWith(other, dateStrOffset(3), dateStrOffset(0),
        expect.objectContaining({ timeframe: 1, preload: true }));
    const series = created.filter(s => s.kind === 'Candlestick').at(-1)!;
    expect(series.last).toHaveLength(54);
    act(() => btn(r, '1m')[0]!.props.onClick());
    await flush();
    expect(series.last).toHaveLength(270);
    expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('keeps futures session boundaries on a native 4h source and falls back to minutes for 3m', async () => {
    setNow('2026-09-25T16:00:00');
    saveInstances([]);
    const minutes = kbars([
        ['2026-09-25T08:45:00', '2026-09-25T13:45:00', () => 1000],
        ['2026-09-25T15:00:00', '2026-09-25T16:00:00', () => 1020],
    ]);
    fetchMock.mockResolvedValueOnce(nativeBars(minutes, 15)).mockResolvedValueOnce(minutes);
    const r = mount({ contract: { ...stk, security_type: 'FUT', code: 'TMFR1' }, interval: '4h' });
    await flush();
    expect(fetchMock.mock.calls[0]![3].timeframe).toBe(15);
    const series = created.find(s => s.kind === 'Candlestick')!;
    expect(series.last).toMatchObject(['12:45', '13:45', '19:00'].map(time => ({
        time: wallClockToUtc('2026-09-25T' + time + ':00'),
    })));
    act(() => btn(r, '3m')[0]!.props.onClick());
    await flush();
    expect(fetchMock.mock.calls[1]![3].timeframe).toBe(1);
    expect(series.last).toHaveLength(120);
});


describe('interval viewport', () => {
    it.each([
        // 54 five-minute bars become 18 fifteen-minute bars.
        [{ from: 32.5, to: 58.5 }, { from: -3.5, to: 22.5 }], // 5.5 bars of right padding
        [{ from: 17, to: 29 }, { from: -3, to: 9 }], // right edge at 11:30
    ])('preserves the view %o without scrolling when a page arrives', async (before, after) => {
        setNow('2026-09-25T13:31:00');
        saveInstances([]);
        let finish!: (bars: typeof BARS) => void;
        fetchMock.mockResolvedValueOnce(BARS).mockReturnValueOnce(new Promise(r => { finish = r; }));
        const r = mount({ contract: stk, interval: '5m' });
        await flush();
        scale.getVisibleLogicalRange.mockReturnValue(before);
        scale.scrollToRealTime.mockClear();
        act(() => btn(r, '15m')[0]!.props.onClick());
        await flush();
        expect(scale.scrollToRealTime).not.toHaveBeenCalled();
        expect(scale.setVisibleLogicalRange).toHaveBeenCalledWith(after);
        // A pan while waiting for older data must take priority.
        scale.getVisibleLogicalRange.mockReturnValue({ from: 2, to: 14 });
        finish(kbars([['2026-09-10T09:00:00', '2026-09-10T09:30:00', () => 990]]));
        await flush();
        expect(scale.setVisibleLogicalRange).toHaveBeenCalledTimes(1);
    });

    it('keeps the original viewport through two cold switches and drops it on a symbol change', async () => {
        setNow('2026-09-25T13:31:00');
        saveInstances([]);
        fetchMock.mockResolvedValueOnce(nativeBars(BARS, 5)).mockReturnValueOnce(new Promise(() => {}))
            .mockResolvedValue(BARS);
        const r = mount({ contract: stk, interval: '5m' });
        await flush();
        scale.getVisibleLogicalRange.mockReturnValue({ from: 32, to: 58 });
        act(() => btn(r, '3m')[0]!.props.onClick());
        await flush();
        scale.getVisibleLogicalRange.mockReturnValue(null);
        act(() => btn(r, '1m')[0]!.props.onClick());
        await flush();
        expect(scale.setVisibleLogicalRange).toHaveBeenCalledWith({ from: 248, to: 274 });
        act(() => r.update(createElement(CandleChart, { contract: { ...stk, code: '2317' } })));
        await flush();
        expect(scale.setVisibleLogicalRange).toHaveBeenCalledTimes(1);
    });
});

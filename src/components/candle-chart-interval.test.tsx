// candle-chart K 線週期跟版面一起存（#331）元件層測試
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ui', () => import('../ui/test-double'));
import { created, emitTick, kbars } from './chart-session.test-harness';

vi.hoisted(() => {
    const store = new Map<string, string>();
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), key: () => null, length: 0 };
    (globalThis as any).localStorage = ls;
    (globalThis as any).window = Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { search: '', href: 'http://x/' } });
    (globalThis as any).document = { addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, getContext: () => null }), body: {} };
});
vi.mock('../lib/trade', () => ({ notify: () => {}, placeQuickOrder: async () => {} }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: async () => {}, updateOrderPrice: async () => {} }));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));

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
import { CustomIntervalDialog } from './chart-interval-picker';
import { Menu } from '../ui';
import { getChartFavorites, reloadChartIntervalPrefsForTest, setChartBucketAnchor, setChartIntervalChips } from '../lib/chart-interval';
import { newInstance, saveInstances } from '../lib/indicator-defs';
import { dateStrOffset } from '../lib/utils/kbars';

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
// 週期選單（kit Menu）：直接呼叫選項的 onChange，等同點選單裡那一項
const intervalMenu = (r: ReactTestRenderer) => r.root.findAll((n) => n.type === Menu && n.props.label === 'K 線週期')[0]!;
const menuRadios = (r: ReactTestRenderer) =>
    Object.fromEntries((intervalMenu(r).props.groups as any[]).filter((g) => 'radios' in g).map((g) => [g.label, g.radios.map((x: any) => x.value)]));
const pickFromMenu = (r: ReactTestRenderer, id: string) => {
    const g = (intervalMenu(r).props.groups as any[]).find((x) => 'radios' in x && x.radios.some((y: any) => y.value === id));
    act(() => g.onChange(id));
};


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
    reloadChartIntervalPrefsForTest();
    created.length = 0;
    quote = undefined;
    fetchMock.mockReset();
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
const fromDays = () => fetchMock.mock.calls.map((c) => c[1]);

describe('CandleChart interval persistence (#331)', () => {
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
        pickFromMenu(r, '60m');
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
        pickFromMenu(r, '1m');
        await flush();
        expect(fromDays().at(-1)).toBe(dateStrOffset(3));
    });
});

describe('CandleChart interval menu (#444)', () => {
    it('shows one compact menu by default: favorites, other presets, current label', async () => {
        setNow('2026-09-25T20:00:00');
        fetchMock.mockResolvedValue(BARS);
        const r = mount({ contract: { ...stk }, interval: '5m', onIntervalChange: () => {} });
        await flush();
        // 舊的一排週期鈕不見了
        for (const l of ['1m', '5m', '15m', '60m', '1D']) expect(btn(r, l)).toHaveLength(0);
        expect(intervalMenu(r).props.triggerLabel).toBe('K 線週期：5分');
        expect(menuRadios(r)).toEqual({ 常用: ['1m', '5m', '15m', '60m', '1D'], 其他: ['30m'] });
    });

    it('loads a stored custom interval (3m) with the 5m fetch range', async () => {
        setNow('2026-09-25T20:00:00');
        fetchMock.mockResolvedValue(BARS);
        const r = mount({ contract: { ...stk }, interval: '3m', onIntervalChange: () => {} });
        await flush();
        expect(fromDays()[0]).toBe(dateStrOffset(10));
        // 不在常用的自訂週期列在「目前」
        expect(menuRadios(r).目前).toEqual(['3m']);
    });

    it('puts the first N favorites on the toolbar when the chips setting is on', async () => {
        setNow('2026-09-25T20:00:00');
        fetchMock.mockResolvedValue(BARS);
        setChartIntervalChips(3);
        const onChange = vi.fn();
        const r = mount({ contract: { ...stk }, interval: '5m', onIntervalChange: onChange });
        await flush();
        expect(btn(r, '1分')).toHaveLength(1);
        act(() => btn(r, '15分')[0]!.props.onClick());
        expect(onChange).toHaveBeenCalledWith('15m');
        expect(menuRadios(r).常用).toEqual(['60m', '1D']);
        setChartIntervalChips(0);
    });
});

describe('CustomIntervalDialog (#444)', () => {
    const open = () => {
        const onApply = vi.fn();
        let r!: ReactTestRenderer;
        act(() => {
            r = create(createElement(CustomIntervalDialog, { favorites: getChartFavorites(), onApply, onClose: () => {} }), { createNodeMock: () => ({}) });
        });
        mounted.push(r);
        const field = () => r.root.find((n) => n.type === 'input' && n.props.inputMode === 'numeric');
        const apply = () => r.root.find((n) => n.type === 'button' && String(n.children.join('')).startsWith('套用'));
        return { r, onApply, field, apply };
    };
    it('applies a valid N and adds it to favorites by default', () => {
        const d = open();
        act(() => d.field().props.onChange({ target: { value: '3' } }));
        expect(d.apply().props.disabled).toBe(false);
        act(() => d.apply().props.onClick());
        expect(d.onApply).toHaveBeenCalledWith('3m', true);
    });
    it('blocks values outside 1–240', () => {
        const d = open();
        for (const v of ['0', '241', '1.5', 'abc']) {
            act(() => d.field().props.onChange({ target: { value: v } }));
            expect(d.apply().props.disabled).toBe(true);
            expect(d.field().props['aria-invalid']).toBe(true);
        }
    });
});

describe('N 分 K 從開盤起算 (#421)', () => {
    const fut = { code: 'TXFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'TXFL6', category: 'TXF' } as any;
    const DAY = kbars([['2026-09-25T08:45:00', '2026-09-25T10:45:00', () => 100]]);
    const times = () => {
        const s = created.filter((c) => c.kind === 'Candlestick').at(-1)!;
        return (s.last as any[]).map((b) => new Date(b.time * 1000).toISOString().slice(11, 16));
    };
    const pushTick = (time: string) => {
        quote = { tick: { code: 'TXFR1', date: '2026-09-25', time, close: 101, volume: 1 }, seq: Math.random(), lastDir: 0, flashSeq: 0 };
        act(() => { emitTick(quote.tick); listeners.forEach((l) => l()); });
    };

    it('clock (default): TXF 60m first bar is 08:45–09:00', async () => {
        setNow('2026-09-25T10:50:00');
        fetchMock.mockResolvedValue(DAY);
        mount({ contract: { ...fut }, interval: '60m', onIntervalChange: () => {} });
        await flush();
        expect(times()).toEqual(['09:00', '10:00', '11:00']);
    });

    it('session: bars start at 08:45, live ticks join the same bars, and switching back rebuilds the clock bars', async () => {
        setNow('2026-09-25T10:50:00');
        fetchMock.mockResolvedValue(DAY);
        setChartBucketAnchor('session');
        mount({ contract: { ...fut }, interval: '60m', onIntervalChange: () => {} });
        await flush();
        expect(times()).toEqual(['09:45', '10:45']);
        // 10:45:30 的成交 → 10:45–11:45 那根（標籤 11:45）
        pushTick('10:45:30');
        const s = created.filter((c) => c.kind === 'Candlestick').at(-1)!;
        expect(new Date((s.update.mock.calls.at(-1)![0] as any).time * 1000).toISOString().slice(11, 16)).toBe('11:45');
        act(() => setChartBucketAnchor('clock'));
        await flush();
        expect(times()).toEqual(['09:00', '10:00', '11:00']);
        // 08:45–09:00 那根只有 15 根 1 分 K（量 10×15）；重建時 store 目前那一筆（10:45:30，量 1，
        // 歷史還沒有）補進 10:00–11:00 那根（#555）
        const vol = created.filter((c) => c.kind === 'Histogram' && (c.last as any[]).length > 0).at(-1)!;
        expect((vol.last as any[]).map((v) => v.value)).toEqual([150, 600, 451]);
    });

    it('1m and 1D charts do not rebuild when the setting changes', async () => {
        setNow('2026-09-25T10:50:00');
        fetchMock.mockResolvedValue(DAY);
        mount({ contract: { ...fut }, interval: '1m', onIntervalChange: () => {} });
        await flush();
        const calls = fetchMock.mock.calls.length;
        act(() => setChartBucketAnchor('session'));
        await flush();
        expect(fetchMock.mock.calls.length).toBe(calls);
    });

    it('long-day futures (FX) stay on the clock and do not rebuild', async () => {
        setNow('2026-09-25T10:50:00');
        fetchMock.mockResolvedValue(DAY);
        mount({ contract: { code: 'RHFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'RHFL6', category: 'RHF', root: 'RHF' }, interval: '60m', onIntervalChange: () => {} });
        await flush();
        const calls = fetchMock.mock.calls.length;
        act(() => setChartBucketAnchor('session'));
        await flush();
        expect(fetchMock.mock.calls.length).toBe(calls);
        expect(times()).toEqual(['09:00', '10:00', '11:00']);
    });

    it('an empty history that later drew live bars is refetched after switching (#545 marker is shared by both modes)', async () => {
        setNow('2026-09-25T10:50:00');
        fetchMock.mockResolvedValue(kbars([]));
        mount({ contract: { ...fut }, interval: '60m', onIntervalChange: () => {} });
        await flush();
        pushTick('10:46:00');
        const before = fetchMock.mock.calls.at(-1)![3].revision;
        act(() => setChartBucketAnchor('session'));
        await flush();
        expect(fetchMock.mock.calls.at(-1)![3].revision).not.toBe(before);
    });
});

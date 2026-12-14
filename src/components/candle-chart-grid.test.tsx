import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chartOptions } from './chart-session.test-harness';

const createChartCalls: Record<string, any>[] = [];

vi.hoisted(() => {
    const store = new Map<string, string>();
    const ls = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
        key: () => null,
        length: 0,
    };
    (globalThis as any).localStorage = ls;
    (globalThis as any).window = Object.assign(globalThis, {
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {},
        location: { search: '', href: 'http://x/' },
    });
    (globalThis as any).document = {
        addEventListener() {},
        removeEventListener() {},
        createElement: () => ({ style: {}, getContext: () => null }),
        body: {},
    };
});
vi.mock('../lib/trade', () => ({ notify: () => {}, placeQuickOrder: async () => {} }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: async () => {}, updateOrderPrice: async () => {} }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));
vi.mock('../lib/chart-history', () => ({
    fetchChartHistory: vi.fn().mockResolvedValue({ datetime: [], open: [], high: [], low: [], close: [], volume: [] }),
    nextChartHistoryRevision: () => 1,
}));
vi.mock('lightweight-charts', async () => {
    const { lwMock } = await import('./chart-session.test-harness');
    const base = lwMock();
    return {
        ...base,
        createChart: (_host: unknown, opts: Record<string, any>) => {
            createChartCalls.push(opts);
            return base.createChart();
        },
    };
});

import { CandleChart } from './candle-chart';
import { setChartGridStyle } from '../lib/chart-grid-prefs';

const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } as any;
const mounted: ReactTestRenderer[] = [];

const flush = async () => {
    for (let i = 0; i < 6; i++) await act(async () => {});
};

function mount() {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(CandleChart, { contract: stk }), {
            createNodeMock: () => ({
                clientWidth: 800,
                clientHeight: 400,
                getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }),
                addEventListener() {},
                removeEventListener() {},
                style: {},
            }),
        });
    });
    mounted.push(r);
    return r;
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    createChartCalls.length = 0;
    chartOptions.mockClear();
    setChartGridStyle('horz');
});

afterEach(() => {
    while (mounted.length > 0) {
        const r = mounted.pop()!;
        act(() => r.unmount());
    }
    setChartGridStyle('horz');
    vi.unstubAllGlobals();
});

describe('CandleChart 背景格線切換', () => {
    it('creates chart with default horz-only grid and cycles horz -> both -> none -> horz via toolbar button without rebuilding', async () => {
        const r = mount();
        await flush();
        expect(createChartCalls).toHaveLength(1);
        expect(createChartCalls[0]!.grid).toMatchObject({
            vertLines: { visible: false },
            horzLines: { visible: true, style: 0 },
        });

        const gridBtn = () =>
            r.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === '背景格線')[0]!;

        expect(gridBtn().props['aria-pressed']).toBe(true);

        // horz -> both
        act(() => gridBtn().props.onClick());
        expect(createChartCalls).toHaveLength(1);
        expect(chartOptions).toHaveBeenLastCalledWith(
            expect.objectContaining({
                grid: expect.objectContaining({
                    vertLines: expect.objectContaining({ visible: true, style: 4 }),
                    horzLines: expect.objectContaining({ visible: true, style: 4 }),
                }),
            }),
        );
        expect(gridBtn().props['aria-pressed']).toBe(true);

        // both -> none
        act(() => gridBtn().props.onClick());
        expect(createChartCalls).toHaveLength(1);
        expect(chartOptions).toHaveBeenLastCalledWith(
            expect.objectContaining({
                grid: expect.objectContaining({
                    vertLines: expect.objectContaining({ visible: false }),
                    horzLines: expect.objectContaining({ visible: false }),
                }),
            }),
        );
        expect(gridBtn().props['aria-pressed']).toBe(false);

        // none -> horz
        act(() => gridBtn().props.onClick());
        expect(createChartCalls).toHaveLength(1);
        expect(chartOptions).toHaveBeenLastCalledWith(
            expect.objectContaining({
                grid: expect.objectContaining({
                    vertLines: expect.objectContaining({ visible: false }),
                    horzLines: expect.objectContaining({ visible: true, style: 0 }),
                }),
            }),
        );
        expect(gridBtn().props['aria-pressed']).toBe(true);
    });
});

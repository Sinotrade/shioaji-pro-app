// 走勢圖同一個時段的空框架連開兩次（歷史載入失敗、還沒有成交）或有圖時更新失敗，之後歷史載入成功
// 圖卻是空白的：lightweight-charts 5.2.0 的時間軸被清空（套件的 issue #2154，5.3.0 修正）。
// 問題在套件裡，假的 lightweight-charts 測不到：這裡用真的套件，只給它用得到的瀏覽器物件，不讓它畫。
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';

// 套件一載入就看有沒有 window，要在所有 import 之前準備好
const dom = vi.hoisted(() => {
    const noop = () => {};
    // 畫布：套件建立圖表時只量文字寬度，其他呼叫都不做事
    const context = new Proxy({}, { get: (_t, p) => (p === 'measureText' ? () => ({ width: 30 }) : noop), set: () => true });
    const document: Record<string, unknown> = { addEventListener: noop, removeEventListener: noop };
    const element = () => ({
        style: {},
        ownerDocument: document,
        parentElement: null,
        clientWidth: 500,
        clientHeight: 300,
        appendChild: (child: unknown) => child,
        insertBefore: (child: unknown) => child,
        removeChild: (child: unknown) => child,
        setAttribute: noop,
        addEventListener: noop,
        removeEventListener: noop,
        classList: { add: noop, remove: noop },
        getBoundingClientRect: () => ({ width: 500, height: 300, left: 0, top: 0 }),
        getClientRects: () => [],
        getContext: () => context,
    });
    const window = Object.assign(globalThis, {
        addEventListener: noop,
        removeEventListener: noop,
        dispatchEvent: noop,
        devicePixelRatio: 1,
        getComputedStyle: () => ({ color: 'rgb(0, 0, 0)' }),
    });
    Object.assign(document, { createElement: element, body: element(), defaultView: window });
    Object.assign(globalThis, { window, document });
    return { element };
});

const charts = vi.hoisted(() => [] as { chart: IChartApi; series: ISeriesApi<SeriesType>[] }[]);
vi.mock('lightweight-charts', async (orig) => {
    const real = await orig<typeof import('lightweight-charts')>();
    return {
        ...real,
        createChart: (...args: Parameters<typeof real.createChart>) => {
            const chart = real.createChart(...args);
            const series: ISeriesApi<SeriesType>[] = [];
            const addSeries: (...a: any[]) => any = chart.addSeries.bind(chart);
            (chart as any).addSeries = (...a: any[]) => {
                const s = addSeries(...a);
                series.push(s);
                return s;
            };
            charts.push({ chart, series });
            return chart;
        },
    };
});
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
const twFetch = vi.fn();
vi.mock('../lib/shioaji', () => ({ fetchKbars: (...a: unknown[]) => twFetch(...a) }));
// 空的結果當成真的沒有資料（流量還有），不去查流量
vi.mock('../lib/quote-quota', async (orig) => ({
    ...(await orig<typeof import('../lib/quote-quota')>()),
    confirmEmpty: (answer: Promise<unknown>) => answer,
}));
vi.mock('../hooks/use-us-snapshot', () => ({ useUsSnapshot: () => undefined }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));

import { IntradayChart } from './intraday-chart';
import { resetChartHistoryCacheForTest } from '../lib/chart-history';

const flush = async () => {
    for (let i = 0; i < 8; i++) await act(async () => {});
};
const mounted: ReactTestRenderer[] = [];
async function mount() {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(IntradayChart, { contract: fut } as any), { createNodeMock: () => dom.element() });
    });
    mounted.push(r);
    await flush();
    return r;
}
async function refresh(r: ReactTestRenderer) {
    act(() => r.root.findAllByProps({ 'aria-label': '更新歷史' })[0]!.props.onClick());
    await flush();
}
// 走勢線的最後一點在時間軸上有位置才畫得出來；時間軸被清空時查不到位置（圖是空白的）
const drawn = () => {
    const { chart, series } = charts.at(-1)!;
    const rows = series.find((s) => s.seriesType() === 'Baseline')!.data();
    const last = rows.at(-1);
    return { rows: rows.length, onAxis: !!last && chart.timeScale().timeToCoordinate(last.time) !== null };
};

const fut = { exchange: 'TAIFEX', code: 'TXFR1', security_type: 'FUT', target_code: 'TXFJ6', limit_up: 25000, limit_down: 18000, reference: 20000, day_trade: 'Yes' };
const kbars = (rows: [string, number, number][]) => ({
    datetime: rows.map((x) => x[0]),
    Open: rows.map((x) => x[1]),
    High: rows.map((x) => x[1]),
    Low: rows.map((x) => x[1]),
    Close: rows.map((x) => x[1]),
    Volume: rows.map((x) => x[2]),
    Amount: rows.map((x) => x[1] * x[2]),
});
const HISTORY = kbars([['2026-10-08 10:06:00', 20080, 30], ['2026-10-08 10:07:00', 20100, 2]]);
const fail = () => twFetch.mockRejectedValue(Object.assign(new Error('403'), { status: 403 }));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    // 套件只在 requestAnimationFrame 裡畫：不讓它畫，資料和時間軸照常同步更新
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    // 不連網路：沒有換掉的查詢一律失敗
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-08T10:06:10+08:00'));
    charts.length = 0;
    twFetch.mockReset();
    resetChartHistoryCacheForTest();
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('IntradayChart: 空框架之後歷史載入成功，圖不是空白的', () => {
    it('歷史載入連續失敗兩次，之後成功', async () => {
        fail();
        const r = await mount();
        await refresh(r);
        twFetch.mockResolvedValue(HISTORY);
        await refresh(r);
        expect(twFetch).toHaveBeenCalledTimes(3);
        expect(drawn()).toEqual({ rows: 2, onAxis: true });
    });

    it('圖上已有完整走勢時更新失敗，之後成功', async () => {
        twFetch.mockResolvedValue(HISTORY);
        const r = await mount();
        expect(drawn()).toEqual({ rows: 2, onAxis: true });
        fail();
        await refresh(r);
        expect(drawn()).toEqual({ rows: 0, onAxis: false });
        twFetch.mockResolvedValue(HISTORY);
        await refresh(r);
        expect(drawn()).toEqual({ rows: 2, onAxis: true });
    });

    it('還沒有成交時查了兩次都沒有資料，之後有資料', async () => {
        twFetch.mockResolvedValue(kbars([]));
        const r = await mount();
        await refresh(r);
        twFetch.mockResolvedValue(HISTORY);
        await refresh(r);
        expect(drawn()).toEqual({ rows: 2, onAxis: true });
    });
});

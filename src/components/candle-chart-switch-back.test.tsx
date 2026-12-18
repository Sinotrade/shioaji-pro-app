// #552 K 線切週期再切回來（60 秒內，快取還沒過期）：當下 K 棒要含切走期間的成交。
// 快取的歷史停在第一次查的時間點，切走期間這組沒收成交、重建又丟掉切走前即時畫的 K 棒，
// 沿用快取就會少掉這段成交（開盤價、量都不對）。用真的 chart-history 快取（只換掉最底層的
// 台股 fetchKbars／美股 kbars 查詢）。
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ui', () => import('../ui/test-double'));
import { created, emitTick } from './chart-session.test-harness';
import type { Candle } from '../lib/types/market';

vi.hoisted(() => {
    const store = new Map<string, string>();
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), key: () => null, length: 0 };
    (globalThis as any).localStorage = ls;
    (globalThis as any).window = Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { search: '', href: 'http://x/' } });
    (globalThis as any).document = { addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, getContext: () => null }), body: {} };
});
vi.mock('../lib/trade', () => ({ notify: () => {}, placeQuickOrder: async () => {} }));
const twFetch = vi.fn();
vi.mock('../lib/shioaji', () => ({ cancelOrder: async () => {}, updateOrderPrice: async () => {}, fetchKbars: (...a: unknown[]) => twFetch(...a) }));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
let quote: any = undefined;
const quoteListeners = new Set<() => void>();
vi.mock('../hooks/use-stream', async () => {
    const React = await import('react');
    return {
        useQuote: () => React.useSyncExternalStore(
            (l: () => void) => {
                quoteListeners.add(l);
                return () => quoteListeners.delete(l);
            },
            () => quote,
        ),
    };
});
const usFetch = vi.fn<(contract: unknown, start: string, end: string, opts?: { sessions?: readonly string[] }) => Promise<Candle[]>>();
vi.mock('../lib/us/us-history', async (orig) => ({
    ...(await orig<typeof import('../lib/us/us-history')>()),
    fetchUsKbars: (...a: Parameters<typeof usFetch>) => usFetch(...a),
}));

import { CandleChart } from './candle-chart';
import { resetChartHistoryCacheForTest } from '../lib/chart-history';
import { fetchDaysFor } from '../lib/chart-interval';
import { dateStrOffset } from '../lib/utils/kbars';
import { nyDateStr } from '../lib/us/us-history';
import { recordUsTick, resetUsQuotesForTest } from '../lib/us/us-quotes';

// K 棒時間：牆鐘當 UTC、K 棒結束時間
const T = (s: string) => Date.parse(`${s}Z`) / 1000;
const flush = async () => {
    for (let i = 0; i < 8; i++) await act(async () => {});
};
const nodeMock = () => ({ clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {}, style: {} });
const mounted: ReactTestRenderer[] = [];
function mount(props: any) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(CandleChart, props), { createNodeMock: nodeMock });
    });
    mounted.push(r);
    return r;
}
const candles = () => created.filter((c) => c.kind === 'Candlestick').at(-1)!;
const lastData = () => candles().setData.mock.calls.at(-1)![0] as any[];
const volumes = () => created.filter((c) => c.kind === 'Histogram').at(0)!;
const lastVolData = () => volumes().setData.mock.calls.at(-1)![0] as any[];
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), key: () => null, length: 0 });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    created.length = 0;
    usFetch.mockReset();
    twFetch.mockReset();
    quote = undefined;
    resetChartHistoryCacheForTest();
    resetUsQuotesForTest();
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    quoteListeners.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('CandleChart: switch interval and back within the cache TTL (#552)', () => {
    const aapl = { code: 'AAPL', region: 'US', security_type: 'STK', exchange: 'NASDAQ', target_code: null } as any;
    const usProps = (interval: string) => ({ contract: aapl, interval, onIntervalChange: () => {} });
    const usBar = (wall: string, o: number, h: number, l: number, c: number, volume: number): Candle => ({ time: T(wall), open: o, high: h, low: l, close: c, volume });
    // 1 分 K 的歷史範圍（4 天）和 5 分 K（10 天）不同，用起日分辨
    const usMinuteFetches = () => usFetch.mock.calls.filter((c) => c[1] === nyDateStr(Date.now(), fetchDaysFor(1, true))).length;
    const usTick = (isoUtc: string, price: string, volume: number) => {
        const ms = Date.parse(`${isoUtc}Z`);
        act(() => recordUsTick({ key: 'US:AAPL', price, session: 'Regular', ts: ms, tsUs: ms * 1000, volume }));
    };

    it('US 1m → 5m → 1m: re-asks the history so the current bar has the trades made while away', async () => {
        // 11/19 10:30:10 ET 一般盤：伺服器有 10:30 那根與當分鐘（10:31）剛開始的一筆
        at('2026-11-19T15:30:10Z');
        usFetch.mockResolvedValue([usBar('2026-11-19T10:30:00', 327, 327, 327, 327, 50), usBar('2026-11-19T10:31:00', 327.15, 327.15, 327.15, 327.15, 10)]);
        const r = mount(usProps('1m'));
        await flush();
        expect(usMinuteFetches()).toBe(1);
        usTick('2026-11-19T15:30:15', '327.2', 5);
        expect(candles().update.mock.calls.at(-1)![0]).toMatchObject({ time: T('2026-11-19T10:31:00'), open: 327.15, close: 327.2 });
        // 切到 5 分，期間有成交
        at('2026-11-19T15:30:20Z');
        act(() => r.update(createElement(CandleChart, usProps('5m') as any)));
        await flush();
        usTick('2026-11-19T15:30:30', '327.1', 5);
        // 40 秒內切回 1 分：伺服器這時的當分鐘 K 棒含切走期間的成交
        at('2026-11-19T15:30:40Z');
        usFetch.mockResolvedValue([usBar('2026-11-19T10:30:00', 327, 327, 327, 327, 50), usBar('2026-11-19T10:31:00', 327.15, 327.2, 327.1, 327.1, 20)]);
        act(() => r.update(createElement(CandleChart, usProps('1m') as any)));
        await flush();
        expect(usMinuteFetches()).toBe(2);
        expect(lastData().at(-1)).toMatchObject({ time: T('2026-11-19T10:31:00'), open: 327.15, high: 327.2, low: 327.1, close: 327.1 });
        expect(lastVolData().at(-1)).toMatchObject({ time: T('2026-11-19T10:31:00'), value: 20 });
    });

    it('US: no trades since the history was asked → switching back reuses the cache (ADR 0002)', async () => {
        at('2026-11-19T15:30:10Z');
        usFetch.mockResolvedValue([usBar('2026-11-19T10:30:00', 327, 327, 327, 327, 50)]);
        const r = mount(usProps('1m'));
        await flush();
        for (const iv of ['5m', '1m', '5m', '1m']) {
            act(() => r.update(createElement(CandleChart, usProps(iv) as any)));
            await flush();
        }
        expect(usMinuteFetches()).toBe(1);
        expect(usFetch).toHaveBeenCalledTimes(2);
    });

    it('US: trades of another session (盤前) do not re-ask the regular-session history', async () => {
        at('2026-11-19T13:05:00Z');
        usFetch.mockResolvedValue([usBar('2026-11-18T16:00:00', 350, 350, 350, 350, 10)]);
        const r = mount(usProps('1m'));
        await flush();
        act(() => r.update(createElement(CandleChart, usProps('5m') as any)));
        await flush();
        // 一般盤的圖收不到盤前成交（不入圖、也不算這組的成交）
        const ms = Date.parse('2026-11-19T13:05:10Z');
        act(() => recordUsTick({ key: 'US:AAPL', price: '351', session: 'PreMarket', ts: ms, tsUs: ms * 1000, volume: 5 }));
        act(() => r.update(createElement(CandleChart, usProps('1m') as any)));
        await flush();
        expect(usMinuteFetches()).toBe(1);
    });

    it('US: the only trade happens while away, and the first 1m request is still on its way when switching back', async () => {
        at('2026-11-19T15:30:10Z');
        let release!: () => void;
        const gate = new Promise<void>((res) => { release = res; });
        // 1 分 K 的第一次查詢卡住；5 分 K 馬上回
        usFetch.mockImplementation(async (_c, start) => {
            if (start === nyDateStr(Date.now(), fetchDaysFor(1, true))) await gate;
            return [usBar('2026-11-19T10:30:00', 327, 327, 327, 327, 50)];
        });
        const r = mount(usProps('1m'));
        await flush();
        act(() => r.update(createElement(CandleChart, usProps('5m') as any)));
        await flush();
        usTick('2026-11-19T15:30:30', '327.15', 5);
        at('2026-11-19T15:30:40Z');
        // 切回來時第一次查詢還沒回：它是送出時的狀態，少了剛才那筆
        usFetch.mockImplementation(async () => [usBar('2026-11-19T10:30:00', 327, 327, 327, 327, 50), usBar('2026-11-19T10:31:00', 327.15, 327.15, 327.15, 327.15, 5)]);
        act(() => r.update(createElement(CandleChart, usProps('1m') as any)));
        await flush();
        // 舊的查詢之後才回來也不蓋掉
        release();
        await flush();
        expect(usMinuteFetches()).toBe(2);
        expect(lastData().at(-1)).toMatchObject({ time: T('2026-11-19T10:31:00'), open: 327.15 });
        expect(lastVolData().at(-1)).toMatchObject({ time: T('2026-11-19T10:31:00'), value: 5 });
    });

    it('US: a 1m request still on its way is not sent again on another switch back without new trades', async () => {
        at('2026-11-19T15:30:10Z');
        usFetch.mockResolvedValue([usBar('2026-11-19T10:30:00', 327, 327, 327, 327, 50)]);
        const r = mount(usProps('1m'));
        await flush();
        usTick('2026-11-19T15:30:15', '327.2', 5);
        let release!: () => void;
        const gate = new Promise<void>((res) => { release = res; });
        usFetch.mockImplementation(async () => {
            await gate;
            return [usBar('2026-11-19T10:30:00', 327, 327, 327, 327, 50)];
        });
        for (const iv of ['5m', '1m', '5m', '1m']) {
            act(() => r.update(createElement(CandleChart, usProps(iv) as any)));
            await flush();
        }
        release();
        await flush();
        // 1 分 K：第一次＋切回來重抓一次（還在路上時再切回來不再送）
        expect(usMinuteFetches()).toBe(2);
    });

    it('US: a regular-session trade seen while on 全時段 re-asks the regular-session history', async () => {
        at('2026-11-19T15:30:10Z');
        usFetch.mockResolvedValue([usBar('2026-11-19T10:30:00', 327, 327, 327, 327, 50)]);
        const sess = (sessionMode: string) => ({ contract: aapl, interval: '1m', sessionMode, onSessionModeChange: () => {} });
        const regularFetches = () => usFetch.mock.calls.filter((c) => c[3]?.sessions === undefined).length;
        const r = mount(sess('all'));
        await flush();
        act(() => r.update(createElement(CandleChart, sess('ext') as any)));
        await flush();
        usTick('2026-11-19T15:30:30', '327.15', 5);
        act(() => r.update(createElement(CandleChart, sess('all') as any)));
        await flush();
        expect(regularFetches()).toBe(2);
    });

    const fut = { code: 'TXFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'TXFL6' } as any;
    const twProps = (interval: string) => ({ contract: fut, interval, onIntervalChange: () => {} });
    const twMinuteFetches = () => twFetch.mock.calls.filter((c) => c[1] === dateStrOffset(fetchDaysFor(1, false))).length;
    const twKbars = (rows: [string, number, number, number, number, number][]) => ({
        datetime: rows.map((x) => x[0]),
        Open: rows.map((x) => x[1]),
        High: rows.map((x) => x[2]),
        Low: rows.map((x) => x[3]),
        Close: rows.map((x) => x[4]),
        Volume: rows.map((x) => x[5]),
        Amount: rows.map((x) => x[4] * x[5]),
    });
    let twSeq = 0;
    const twTick = (time: string, close: number, volume: number) => {
        quote = { tick: { code: 'TXFR1', date: '2026-10-08', time, close, volume }, seq: ++twSeq, lastDir: 0, flashSeq: 0 };
        act(() => { emitTick(quote.tick); quoteListeners.forEach((l) => l()); });
    };

    it('TW futures 1m → 5m → 1m: the same — re-asks and the current bar has the trades made while away', async () => {
        at('2026-10-08T10:06:10+08:00');
        twFetch.mockResolvedValue(twKbars([['2026-10-08 10:06:00', 20080, 20080, 20080, 20080, 30], ['2026-10-08 10:07:00', 20100, 20100, 20100, 20100, 2]]));
        const r = mount(twProps('1m'));
        await flush();
        expect(twMinuteFetches()).toBe(1);
        twTick('10:06:20', 20110, 3);
        expect(candles().update.mock.calls.at(-1)![0]).toMatchObject({ time: T('2026-10-08T10:07:00'), open: 20100, close: 20110 });
        at('2026-10-08T10:06:25+08:00');
        act(() => r.update(createElement(CandleChart, twProps('5m') as any)));
        await flush();
        twTick('10:06:40', 20090, 4);
        at('2026-10-08T10:06:50+08:00');
        twFetch.mockResolvedValue(twKbars([['2026-10-08 10:06:00', 20080, 20080, 20080, 20080, 30], ['2026-10-08 10:07:00', 20100, 20110, 20090, 20090, 9]]));
        act(() => r.update(createElement(CandleChart, twProps('1m') as any)));
        await flush();
        expect(twMinuteFetches()).toBe(2);
        expect(lastData().at(-1)).toMatchObject({ time: T('2026-10-08T10:07:00'), open: 20100, high: 20110, low: 20090, close: 20090 });
        expect(lastVolData().at(-1)).toMatchObject({ time: T('2026-10-08T10:07:00'), value: 9 });
    });

    it('TW: one quote replayed by the store on each switch counts once', async () => {
        at('2026-10-08T10:06:10+08:00');
        twFetch.mockResolvedValue(twKbars([['2026-10-08 10:06:00', 20080, 20080, 20080, 20080, 30]]));
        const r = mount(twProps('1m'));
        await flush();
        twTick('10:06:20', 20110, 3);
        for (const iv of ['5m', '1m', '5m', '1m']) {
            act(() => r.update(createElement(CandleChart, twProps(iv) as any)));
            await flush();
        }
        // 1 分 K 兩次（第一次＋收到成交後切回來一次）、5 分 K 一次（成交在 5 分 K 查詢之前）
        expect(twMinuteFetches()).toBe(2);
        expect(twFetch).toHaveBeenCalledTimes(3);
    });

    it('TW: a quote already in the store when the chart mounts does not count', async () => {
        at('2026-10-08T10:06:10+08:00');
        quote = { tick: { code: 'TXFR1', date: '2026-10-08', time: '10:06:05', close: 20100, volume: 2 }, seq: 0, lastDir: 0, flashSeq: 0 };
        twFetch.mockResolvedValue(twKbars([['2026-10-08 10:06:00', 20080, 20080, 20080, 20080, 30]]));
        const r = mount(twProps('1m'));
        await flush();
        for (const iv of ['5m', '1m']) {
            act(() => r.update(createElement(CandleChart, twProps(iv) as any)));
            await flush();
        }
        expect(twMinuteFetches()).toBe(1);
    });

    it('TW: intervals sharing one history range (5m and 3m) share the staleness too', async () => {
        at('2026-10-08T10:06:10+08:00');
        twFetch.mockResolvedValue(twKbars([['2026-10-08 10:06:00', 20080, 20080, 20080, 20080, 30]]));
        const tenDay = () => twFetch.mock.calls.filter((c) => c[1] === dateStrOffset(fetchDaysFor(5, false))).length;
        expect(fetchDaysFor(3, false)).toBe(fetchDaysFor(5, false));
        const r = mount(twProps('5m'));
        await flush();
        act(() => r.update(createElement(CandleChart, twProps('1m') as any)));
        await flush();
        twTick('10:06:20', 20110, 3);
        act(() => r.update(createElement(CandleChart, twProps('3m') as any)));
        await flush();
        expect(tenDay()).toBe(2);
    });

    it('TW: 僅日盤 → 全盤 (trade) → 僅日盤 re-asks the shared history', async () => {
        at('2026-10-08T10:06:10+08:00');
        twFetch.mockResolvedValue(twKbars([['2026-10-08 10:06:00', 20080, 20080, 20080, 20080, 30]]));
        const sess = (sessionMode: string) => ({ contract: fut, interval: '1m', onIntervalChange: () => {}, sessionMode, onSessionModeChange: () => {} });
        const r = mount(sess('day'));
        await flush();
        act(() => r.update(createElement(CandleChart, sess('all') as any)));
        await flush();
        expect(twMinuteFetches()).toBe(1);
        twTick('10:06:20', 20110, 3);
        act(() => r.update(createElement(CandleChart, sess('day') as any)));
        await flush();
        expect(twMinuteFetches()).toBe(2);
    });

    it('TW: a failure before midnight does not stick to the next day\'s history', async () => {
        at('2026-10-08T23:59:30+08:00');
        twFetch.mockRejectedValue(Object.assign(new Error('403'), { status: 403 }));
        const r = mount(twProps('1m'));
        await flush();
        // 隔天：日期範圍不同，是另一份歷史，查詢成功
        at('2026-10-09T08:46:00+08:00');
        twFetch.mockResolvedValue(twKbars([['2026-10-09 08:46:00', 20080, 20080, 20080, 20080, 30]]));
        for (const iv of ['5m', '1m']) {
            act(() => r.update(createElement(CandleChart, twProps(iv) as any)));
            await flush();
        }
        expect(twMinuteFetches()).toBe(1);
        quote = { tick: { code: 'TXFR1', date: '2026-10-09', time: '08:46:10', close: 20110, volume: 3 }, seq: 99, lastDir: 0, flashSeq: 0 };
        act(() => { emitTick(quote.tick); quoteListeners.forEach((l) => l()); });
        for (const iv of ['5m', '1m']) {
            act(() => r.update(createElement(CandleChart, twProps(iv) as any)));
            await flush();
        }
        expect(twMinuteFetches()).toBe(2);
    });

    it('TW: a failed history is still reused on switching back, even with trades (ADR 0002)', async () => {
        at('2026-10-08T10:06:10+08:00');
        twFetch.mockRejectedValue(Object.assign(new Error('403'), { status: 403 }));
        const r = mount(twProps('1m'));
        await flush();
        twTick('10:06:20', 20110, 3);
        act(() => r.update(createElement(CandleChart, twProps('5m') as any)));
        await flush();
        twTick('10:06:40', 20090, 4);
        act(() => r.update(createElement(CandleChart, twProps('1m') as any)));
        await flush();
        expect(twMinuteFetches()).toBe(1);
    });
});

// #589 走勢圖切到別的商品、60 秒內再切回來（快取還沒過期）：當下那一分鐘的量要含切走期間的成交。
// 同 K 線的 candle-chart-switch-back.test.tsx（#552）；用真的 chart-history 快取，只換掉
// 最底層的台股 fetchKbars／美股 kbars 查詢。
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { created, emitTick } from './chart-session.test-harness';
import type { Candle } from '../lib/types/market';

vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
const twFetch = vi.fn();
vi.mock('../lib/shioaji', () => ({ fetchKbars: (...a: unknown[]) => twFetch(...a) }));
const usFetch = vi.fn<(contract: unknown, start: string, end: string, opts?: { sessions?: readonly string[] }) => Promise<Candle[]>>();
vi.mock('../lib/us/us-history', async (orig) => ({
    ...(await orig<typeof import('../lib/us/us-history')>()),
    fetchUsKbars: (...a: Parameters<typeof usFetch>) => usFetch(...a),
}));
vi.mock('../hooks/use-us-snapshot', () => ({ useUsSnapshot: () => undefined }));
const quotes = new Map<string, any>();
const listeners = new Set<() => void>();
vi.mock('../hooks/use-stream', async () => {
    const React = await import('react');
    return {
        useQuote: (key: string) => React.useSyncExternalStore(
            (l: () => void) => {
                listeners.add(l);
                return () => listeners.delete(l);
            },
            () => quotes.get(key),
        ),
    };
});

import { IntradayChart } from './intraday-chart';
import { resetChartHistoryCacheForTest } from '../lib/chart-history';
import { recordUsTick, resetUsQuotesForTest } from '../lib/us/us-quotes';

const T = (s: string) => Date.parse(`${s}Z`) / 1000;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const flush = async () => {
    for (let i = 0; i < 8; i++) await act(async () => {});
};
const mounted: ReactTestRenderer[] = [];
const node = (contract: any, props: object = {}) => createElement(IntradayChart, { contract, ...props } as any);
async function mount(contract: any, props?: object) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(node(contract, props), {
            createNodeMock: () => ({ clientWidth: 500, clientHeight: 300, getBoundingClientRect: () => ({ width: 500, height: 300, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {} }),
        });
    });
    mounted.push(r);
    await flush();
    return r;
}
async function show(r: ReactTestRenderer, contract: any, props?: object) {
    act(() => r.update(node(contract, props)));
    await flush();
}
const lastVolume = () => (created.filter((c) => c.kind === 'Histogram').at(-1)!.setData.mock.calls.at(-1)![0] as any[]).at(-1);
const countOf = (fetch: typeof twFetch | typeof usFetch, code: string) => fetch.mock.calls.filter((c) => (c[0] as any).code === code).length;

const base = { exchange: 'TAIFEX', target_code: '', limit_up: 25000, limit_down: 18000, reference: 20000, day_trade: 'Yes' };
const fut = { ...base, code: 'TXFR1', security_type: 'FUT', target_code: 'TXFJ6' };
const other = { ...base, code: 'MXFR1', security_type: 'FUT', target_code: 'MXFJ6' };
const kbars = (rows: [string, number, number][]) => ({
    datetime: rows.map((x) => x[0]),
    Open: rows.map((x) => x[1]),
    High: rows.map((x) => x[1]),
    Low: rows.map((x) => x[1]),
    Close: rows.map((x) => x[1]),
    Volume: rows.map((x) => x[2]),
    Amount: rows.map((x) => x[1] * x[2]),
});
const BEFORE = kbars([['2026-10-08 10:06:00', 20080, 30], ['2026-10-08 10:07:00', 20100, 2]]);
const AFTER = kbars([['2026-10-08 10:06:00', 20080, 30], ['2026-10-08 10:07:00', 20090, 9]]);
const trade = (time: string, volume: number, code = 'TXFR1') => {
    const tick = { code, date: '2026-10-08', time, close: 20100, volume, total_volume: 0, price_chg: 0 };
    quotes.set(code, { tick, seq: 1, lastDir: 0, flashSeq: 0 });
    act(() => { emitTick(tick); listeners.forEach((l) => l()); });
};

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    created.length = 0;
    quotes.clear();
    twFetch.mockReset();
    usFetch.mockReset();
    resetChartHistoryCacheForTest();
    resetUsQuotesForTest();
    at('2026-10-08T10:06:10+08:00');
    twFetch.mockResolvedValue(BEFORE);
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    listeners.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('IntradayChart: switch product and back within the cache TTL', () => {
    it('TW: the current minute has the volume traded while away', async () => {
        const r = await mount(fut);
        trade('10:06:20', 3);
        await show(r, other);
        at('2026-10-08T10:06:50+08:00');
        twFetch.mockResolvedValue(AFTER);
        await show(r, fut);
        expect(countOf(twFetch, 'TXFR1')).toBe(2);
        expect(lastVolume()).toMatchObject({ time: T('2026-10-08T10:07:00'), value: 9 });
    });

    it('TW: the only trades came while away (the product is still streamed for another panel)', async () => {
        const r = await mount(fut);
        await show(r, other);
        trade('10:06:30', 7);
        twFetch.mockResolvedValue(AFTER);
        await show(r, fut);
        expect(lastVolume()).toMatchObject({ time: T('2026-10-08T10:07:00'), value: 9 });
    });

    it('TW: no trades → switching back and forth reuses the cache; one trade → one more query', async () => {
        const r = await mount(fut);
        for (const c of [other, fut, other, fut]) await show(r, c);
        expect(twFetch).toHaveBeenCalledTimes(2);
        trade('10:06:20', 3);
        for (const c of [other, fut, other, fut, other, fut]) await show(r, c);
        expect(countOf(twFetch, 'TXFR1')).toBe(2);
        expect(countOf(twFetch, 'MXFR1')).toBe(1);
    });

    it('TW: a query still on its way is not sent again', async () => {
        const r = await mount(fut);
        trade('10:06:20', 3);
        let release!: () => void;
        const gate = new Promise<void>((res) => { release = res; });
        twFetch.mockImplementation(async () => { await gate; return AFTER; });
        for (const c of [other, fut, other, fut]) await show(r, c);
        release();
        await flush();
        expect(countOf(twFetch, 'TXFR1')).toBe(2);
        expect(lastVolume()).toMatchObject({ value: 9 });
    });

    it('TW: a failed query is not repeated by switching back (ADR 0002)', async () => {
        twFetch.mockRejectedValue(Object.assign(new Error('403'), { status: 403 }));
        const r = await mount(fut);
        trade('10:06:20', 3);
        for (const c of [other, fut]) await show(r, c);
        expect(countOf(twFetch, 'TXFR1')).toBe(1);
    });

    it('TW: reviewing the past night is not queried again for day trades', async () => {
        const night = { sessionMode: 'night', onSessionModeChange: () => {} };
        twFetch.mockResolvedValue(kbars([['2026-10-07 15:01:00', 20000, 5], ['2026-10-08 05:00:00', 20010, 5], ['2026-10-08 10:07:00', 20100, 2]]));
        const r = await mount(fut, night);
        const first = countOf(twFetch, 'TXFR1');
        trade('10:06:20', 3);
        await show(r, other, night);
        await show(r, fut, night);
        expect(countOf(twFetch, 'TXFR1')).toBe(first);
    });

    it('after a session switch re-asked the history, a product switch does not go back to the older copy', async () => {
        const mode = (sessionMode: string) => ({ sessionMode, onSessionModeChange: () => {} });
        const r = await mount(fut, mode('night'));
        twFetch.mockResolvedValue(AFTER);
        await show(r, fut, mode('day'));
        expect(lastVolume()).toMatchObject({ value: 9 });
        await show(r, other, mode('day'));
        await show(r, fut, mode('day'));
        expect(lastVolume()).toMatchObject({ value: 9 });
    });

    it('index: quotes received on the chart make the cached history out of date', async () => {
        const index = { ...base, code: '001', security_type: 'IND', exchange: 'TSE' };
        const r = await mount(index);
        const quote = { code: '001', date: '2026-10-08', time: '10:06:20', close: 20100, reference: 20000, amount: 5, amount_sum: 100 };
        quotes.set('001', { index: quote, seq: 1, lastDir: 0, flashSeq: 0 });
        act(() => listeners.forEach((l) => l()));
        await show(r, other);
        await show(r, index);
        expect(countOf(twFetch, '001')).toBe(2);
    });

    it('US: the same; trades of another session do not count', async () => {
        const us = (code: string) => ({ code, region: 'US', security_type: 'STK', exchange: 'NASDAQ', target_code: null });
        const bar = (wall: string, volume: number): Candle => ({ time: T(wall), open: 327, high: 327, low: 327, close: 327, volume });
        const tick = (isoUtc: string, session: 'PreMarket' | 'Regular') => {
            const ms = Date.parse(`${isoUtc}Z`);
            act(() => recordUsTick({ key: 'US:AAPL', price: '327', session, ts: ms, tsUs: ms * 1000, volume: 5 }));
        };
        at('2026-11-19T15:30:10Z');
        usFetch.mockResolvedValue([bar('2026-11-19T10:30:00', 50), bar('2026-11-19T10:31:00', 10)]);
        const r = await mount(us('AAPL'));
        tick('2026-11-19T15:30:12', 'PreMarket');
        for (const c of ['MSFT', 'AAPL']) await show(r, us(c));
        expect(countOf(usFetch, 'AAPL')).toBe(1);
        tick('2026-11-19T15:30:15', 'Regular');
        usFetch.mockResolvedValue([bar('2026-11-19T10:30:00', 50), bar('2026-11-19T10:31:00', 20)]);
        for (const c of ['MSFT', 'AAPL']) await show(r, us(c));
        expect(countOf(usFetch, 'AAPL')).toBe(2);
        expect(lastVolume()).toMatchObject({ time: T('2026-11-19T10:31:00'), value: 20 });
    });
});

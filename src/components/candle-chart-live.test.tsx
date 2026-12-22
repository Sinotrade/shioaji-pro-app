// candle-chart 即時成交：載入中暫存補畫、亂序成交不改最新一根、價格位數跟著商品
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ui', () => import('../ui/test-double'));
import { created, emitTick, kbars, rangeHandlers, tickTap } from './chart-session.test-harness';
import { usChartSessionTitle } from '../lib/us/us-chart-session';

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
import { recordUsTick, resetUsQuotesForTest } from '../lib/us/us-quotes';

const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } as any;
const aapl = { code: 'AAPL', region: 'US', security_type: 'STK', exchange: 'NASDAQ', target_code: null } as any;

// 行情 store 逐筆寫入、逐筆通知 onAnyTick；React 每 50ms 才收到一次（只看得到那一批的最後一筆）
function pushTick(date: string, time: string, close: number, volume = 3, code = '2330', totalVolume?: number, notifyStore = true) {
    const tick = { code, date, time, close, volume, ...(totalVolume !== undefined ? { total_volume: totalVolume } : {}) };
    quote = { tick, seq: Math.random(), lastDir: 0, flashSeq: 0 };
    act(() => {
        emitTick(tick);
        if (notifyStore) listeners.forEach((l) => l());
    });
}
function pushUs(isoUtc: string, price: string, volume = 5, session: 'Regular' | 'AfterHours' | 'PreMarket' | 'Overnight' = 'Regular', totalVolume?: number) {
    const ms = Date.parse(`${isoUtc}Z`);
    act(() => recordUsTick({ key: 'US:AAPL', price, session, ts: ms, tsUs: ms * 1000, volume, ...(totalVolume !== undefined ? { totalVolume } : {}) }));
}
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
const candles = () => created.filter((c) => c.kind === 'Candlestick').at(-1)!;
const T = (s: string) => Date.parse(`${s}Z`) / 1000;
const lastData = () => (candles().setData.mock.calls.at(-1)![0] as any[]);
const updates = () => candles().update.mock.calls.map((c) => ({ ...(c[0] as any), historical: c[1] === true }));
const volUpdates = () => created.filter((c) => c.kind === 'Histogram').at(0)!.update.mock.calls.map((c) => c[0] as any);
const lastVolData = () => created.filter((c) => c.kind === 'Histogram').at(0)!.setData.mock.calls.at(-1)![0] as any[];

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), key: () => null, length: 0 });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-25T10:10:00+08:00'));
    created.length = 0;
    quote = undefined;
    fetchMock.mockReset();
    resetUsQuotesForTest();
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    listeners.clear();
    tickTap.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
}

describe('CandleChart live trades', () => {
    it('replays trades received while history loads in one setData, skipping what history already covers', async () => {
        const d = deferred<any>();
        fetchMock.mockReturnValue(d.promise);
        const r = mount({ contract: stk, interval: '1m' });
        expect(r).toBeTruthy();
        await flush();
        pushTick('2026-09-25', '10:04:30', 999, 7); // 歷史 10:05 那根已含 → 不補
        pushTick('2026-09-25', '10:05:10', 101, 4); // 歷史之後 → 補成 10:06 那根
        pushTick('2026-09-25', '10:05:40', 103, 1);
        pushTick('2026-09-25', '10:06:10', 102, 2); // 10:07
        const setDataBefore = candles().setData.mock.calls.length;
        d.resolve(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        await flush();
        // 暫存的成交先在記憶體併好，一次 setData 畫出，不逐筆 update
        expect(updates()).toHaveLength(0);
        expect(candles().setData.mock.calls.length).toBe(setDataBefore + 1);
        const data = lastData();
        expect(data.some((x) => x.close === 999)).toBe(false);
        expect(data.find((x) => x.time === T('2026-09-25T10:05:00'))).toMatchObject({ close: 100 });
        expect(data.slice(-2)).toMatchObject([
            { time: T('2026-09-25T10:06:00'), open: 101, high: 103, close: 103 },
            { time: T('2026-09-25T10:07:00'), close: 102 },
        ]);
    });

    it('replays every buffered trade when history comes back empty or fails', async () => {
        const d = deferred<any>();
        fetchMock.mockReturnValue(d.promise);
        mount({ contract: stk, interval: '1m' });
        await flush();
        pushTick('2026-09-25', '10:04:30', 100, 2);
        pushTick('2026-09-25', '10:05:10', 101, 4);
        d.reject(new Error('offline'));
        await flush();
        expect(lastData().map((x) => x.time)).toEqual([T('2026-09-25T10:05:00'), T('2026-09-25T10:06:00')]);
        // 之後的成交接著畫
        pushTick('2026-09-25', '10:05:20', 105, 1);
        expect(updates().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), close: 105 });
    });

    it('marks the chart for a history reload when the pending buffer overflows', async () => {
        const d = deferred<any>();
        fetchMock.mockReturnValue(d.promise);
        vi.setSystemTime(new Date('2026-11-19T15:30:00Z'));
        mount({ contract: aapl, interval: '1m' });
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const base = Date.parse('2026-11-19T15:00:00Z');
        act(() => {
            for (let i = 0; i < 50_001; i++) {
                const ms = base + i;
                recordUsTick({ key: 'US:AAPL', price: '350', session: 'Regular', ts: ms, tsUs: ms * 1000, volume: 1 });
            }
        });
        fetchMock.mockResolvedValue(kbars([]));
        d.resolve(kbars([['2026-11-19T14:31:00', '2026-11-19T14:59:00', () => 349]]));
        await flush();
        // 漏了的成交靠重抓歷史補回，不能就這樣消失
        expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    });

    it('drops a late trade for an older bucket and leaves the history and tail untouched', async () => {
        fetchMock.mockResolvedValue(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        mount({ contract: stk, interval: '1m' });
        await flush();
        pushTick('2026-09-25', '10:05:10', 101, 4); // 新的一根 10:06
        const n = updates().length;
        const setDataN = candles().setData.mock.calls.length;
        pushTick('2026-09-25', '10:03:20', 90, 1); // 晚到：屬於 10:04 那根（歷史已含）
        expect(updates().length).toBe(n);
        expect(candles().setData.mock.calls.length).toBe(setDataN);
        pushTick('2026-09-25', '10:05:30', 102, 1);
        expect(updates().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), open: 101, low: 101, close: 102 });
    });

    it.each([
        ['1m', '2026-11-19T16:00:00'],
        ['5m', '2026-11-19T16:00:00'],
        ['60m', '2026-11-19T16:00:00'],
    ])('US closing cross lands in the 16:00 (NY) bar on %s', async (interval, expected) => {
        vi.setSystemTime(new Date('2026-11-19T21:10:00Z'));
        fetchMock.mockResolvedValue(kbars([['2026-11-19T15:50:00', '2026-11-19T15:58:00', () => 352]]));
        mount({ contract: aapl, interval });
        await flush();
        pushUs('2026-11-19T20:59:59.500', '352.40', 100); // 15:59:59.5 → 16:00
        pushUs('2026-11-19T21:00:01.445', '352.45', 5_000_000, 'AfterHours'); // 收盤競價
        expect(updates().at(-1)).toMatchObject({ time: T(expected), close: 352.45 });
        expect(updates().every((u) => u.time <= T(expected))).toBe(true);
    });

    it('drops a late trade that falls into a gap instead of touching the tail', async () => {
        fetchMock.mockResolvedValue(kbars([['2026-09-25T10:00:00', '2026-09-25T10:02:00', () => 100]]));
        mount({ contract: stk, interval: '1m' });
        await flush();
        pushTick('2026-09-25', '10:05:10', 101, 4);
        const n = updates().length;
        pushTick('2026-09-25', '10:03:20', 90, 1); // 10:04 那根不存在
        expect(updates().length).toBe(n);
    });
});

describe('CandleChart live volume (#555)', () => {
    it('TW: every trade counts, not only the last one of a store batch (open and volume)', async () => {
        fetchMock.mockResolvedValue(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        mount({ contract: stk, interval: '1m' });
        await flush();
        // 同一個 50ms 批次裡的三筆：React 只被通知一次
        pushTick('2026-09-25', '10:05:01', 101, 4, '2330', undefined, false);
        pushTick('2026-09-25', '10:05:02', 99, 2, '2330', undefined, false);
        pushTick('2026-09-25', '10:05:03', 103, 1);
        expect(updates().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), open: 101, high: 103, low: 99, close: 103 });
        expect(volUpdates().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), value: 7 });
    });

    it('TW: trades are merged per tick but drawn with the store notification (UX-PERF-1)', async () => {
        fetchMock.mockResolvedValue(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        mount({ contract: stk, interval: '1m' });
        await flush();
        const n = updates().length;
        pushTick('2026-09-25', '10:05:01', 101, 4, '2330', undefined, false);
        pushTick('2026-09-25', '10:05:59', 102, 1, '2330', undefined, false);
        pushTick('2026-09-25', '10:06:01', 98, 2, '2330', undefined, false);
        expect(updates().length).toBe(n); // 逐筆通知不直接畫
        act(() => listeners.forEach((l) => l()));
        // 一批跨了分鐘：兩根都畫，依時間
        expect(updates().slice(n)).toMatchObject([
            { time: T('2026-09-25T10:06:00'), open: 101, close: 102 },
            { time: T('2026-09-25T10:07:00'), open: 98, close: 98 },
        ]);
        expect(volUpdates().slice(-2).map((v) => v.value)).toEqual([5, 2]);
    });

    it('TW: switching interval before the store notification still carries the latest trade over', async () => {
        const d = deferred<any>();
        fetchMock.mockResolvedValueOnce(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        const props = (interval: string) => ({ contract: stk, interval, onIntervalChange: () => {} });
        const r = mount(props('1m'));
        await flush();
        fetchMock.mockReturnValueOnce(d.promise);
        pushTick('2026-09-25', '10:05:10', 101, 4, '2330', undefined, false); // 還沒通知 React 就切週期
        act(() => r.update(createElement(CandleChart, props('5m') as any)));
        await flush();
        d.resolve(kbars([['2026-09-25T09:00:00', '2026-09-25T10:05:00', () => 100]]));
        await flush();
        expect(lastData().at(-1)).toMatchObject({ time: T('2026-09-25T10:10:00'), close: 101 });
    });

    it('TW: volume follows total_volume deltas, so trades the stream never delivered still count', async () => {
        fetchMock.mockResolvedValue(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        mount({ contract: stk, interval: '1m' });
        await flush();
        pushTick('2026-09-25', '10:05:01', 101, 4, '2330', 1000); // 掛上後第一筆：只算自己的量（不把累計整包算進來）
        pushTick('2026-09-25', '10:05:02', 102, 2, '2330', 1010); // 中間漏了 8 → 算 10
        pushTick('2026-09-25', '10:05:03', 102, 1, '2330', 1011);
        expect(volUpdates().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), value: 15 });
        // 亂序晚到（累計比較小、時間比較早）：量已含在後一筆的差裡，不重複算，也不蓋掉收盤
        pushTick('2026-09-25', '10:05:02.500000', 99, 3, '2330', 1008);
        expect(volUpdates().at(-1)).toMatchObject({ value: 15 });
        expect(updates().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), close: 102 });
        pushTick('2026-09-25', '10:06:01', 103, 2, '2330', 1020);
        expect(volUpdates().at(-1)).toMatchObject({ time: T('2026-09-25T10:07:00'), value: 9 });
    });

    it('US: volume follows total_volume deltas (Tick omits odd lots and special-condition trades)', async () => {
        vi.setSystemTime(new Date('2026-11-19T15:30:00Z'));
        fetchMock.mockResolvedValue(kbars([['2026-11-19T10:00:00', '2026-11-19T10:29:00', () => 350]]));
        mount({ contract: aapl, interval: '1m' });
        await flush();
        pushUs('2026-11-19T15:29:10', '350.10', 100, 'Regular', 5_000_000); // 第一筆：自己的量
        pushUs('2026-11-19T15:29:20', '350.20', 100, 'Regular', 5_000_600); // 中間的零股等 500 也算
        pushUs('2026-11-19T15:29:30', '350.30', 50, 'Regular', 5_000_700);
        expect(updates().at(-1)).toMatchObject({ time: T('2026-11-19T10:30:00'), open: 350.1, close: 350.3 });
        expect(volUpdates().at(-1)).toMatchObject({ time: T('2026-11-19T10:30:00'), value: 800 });
    });

    it('US: after a history reload the next delta does not reach back into the reloaded history', async () => {
        vi.setSystemTime(new Date('2026-11-19T15:30:00Z'));
        fetchMock.mockResolvedValue(kbars([['2026-11-19T10:00:00', '2026-11-19T10:29:00', () => 350]]));
        const r = mount({ contract: aapl, interval: '1m' });
        await flush();
        pushUs('2026-11-19T15:29:10', '350.10', 100, 'Regular', 1_000);
        // 更新歷史：伺服器已含到這一刻的量（包括沒收到的零股）
        fetchMock.mockResolvedValue(kbars([['2026-11-19T10:00:00', '2026-11-19T10:30:00', () => 350]]));
        await act(async () => r.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === '更新歷史')[0]!.props.onClick());
        await flush();
        expect(lastData().at(-1)).toMatchObject({ time: T('2026-11-19T10:30:00') });
        pushUs('2026-11-19T15:29:50', '350.20', 100, 'Regular', 1_300);
        // 歷史那根是 10，加上這一筆自己的 100；不是加上跨過歷史的 300
        expect(volUpdates().at(-1)).toMatchObject({ time: T('2026-11-19T10:30:00'), value: 110 });
    });

    it('US: a trade buffered past the history keeps its baseline when history arrives', async () => {
        vi.setSystemTime(new Date('2026-11-19T15:30:00Z'));
        const d = deferred<any>();
        fetchMock.mockReturnValue(d.promise);
        mount({ contract: aapl, interval: '1m' });
        await flush();
        pushUs('2026-11-19T15:29:10', '350.10', 100, 'Regular', 1_000);
        d.resolve(kbars([['2026-11-19T10:00:00', '2026-11-19T10:29:00', () => 350]]));
        await flush();
        pushUs('2026-11-19T15:29:20', '350.20', 100, 'Regular', 1_600);
        expect(volUpdates().at(-1)).toMatchObject({ time: T('2026-11-19T10:30:00'), value: 700 });
    });

    it('TW: the store trade replayed on mount is the baseline for the next delta', async () => {
        const d = deferred<any>();
        fetchMock.mockReturnValue(d.promise);
        quote = { tick: { code: '2330', date: '2026-09-25', time: '10:05:01', close: 101, volume: 2, total_volume: 1_000 }, seq: 1, lastDir: 0, flashSeq: 0 };
        mount({ contract: stk, interval: '1m' });
        await flush();
        pushTick('2026-09-25', '10:05:02', 102, 1, '2330', 1_100);
        d.resolve(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        await flush();
        expect(lastData().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), open: 101, close: 102 });
        expect(lastVolData().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), value: 102 });
    });

    it('US: the delta across a session change is not put on the first bar of the new session', async () => {
        vi.setSystemTime(new Date('2026-11-19T14:31:00Z'));
        fetchMock.mockResolvedValue(kbars([['2026-11-19T09:00:00', '2026-11-19T09:29:00', () => 350]]));
        mount({ contract: aapl, interval: '1m' });
        await flush();
        pushUs('2026-11-19T14:29:50', '349', 10, 'PreMarket', 2_000_000); // 盤前：一般盤圖不畫，只記累計
        pushUs('2026-11-19T14:30:01', '350', 100, 'Regular', 2_090_000); // 換盤別：只算自己的量
        pushUs('2026-11-19T14:30:02', '350.5', 100, 'Regular', 2_090_300);
        expect(volUpdates().at(-1)).toMatchObject({ time: T('2026-11-19T09:31:00'), value: 400 });
    });
});

describe('CandleChart price precision', () => {
    it('US live-only sub-dollar symbol gets 4 decimals, crossing $1 goes back to 2, and TW stays 2 after switching', async () => {
        vi.setSystemTime(new Date('2026-11-19T15:00:00Z'));
        fetchMock.mockResolvedValue(kbars([]));
        const r = mount({ contract: aapl, interval: '1m' });
        await flush();
        expect(candles().options.priceFormat).toMatchObject({ precision: 2 });
        pushUs('2026-11-19T15:00:01', '0.5123');
        expect(candles().options.priceFormat).toMatchObject({ precision: 4, minMove: 0.0001 });
        pushUs('2026-11-19T15:00:02', '1.02');
        expect(candles().options.priceFormat).toMatchObject({ precision: 2, minMove: 0.01 });
        pushUs('2026-11-19T15:00:03', '0.9');
        expect(candles().options.priceFormat).toMatchObject({ precision: 4 });
        // 切到台股：改依跳動點顯示（#422；1000 元跳 5）
        fetchMock.mockResolvedValue(kbars([['2026-11-19T10:00:00', '2026-11-19T10:05:00', () => 1000]]));
        act(() => r.update(createElement(CandleChart, { contract: stk, interval: '1m' } as any)));
        await flush();
        const tw = candles().options.priceFormat;
        expect(tw).toMatchObject({ type: 'custom', minMove: 5 });
        expect(tw.formatter(1002.6)).toBe('1005');
        expect(tw.tickmarksFormatter([1001, 1002])).toEqual(['1001', '1002']);
    });

    it('US after-hours trades past the closing cross never touch the regular bars', async () => {
        vi.setSystemTime(new Date('2026-11-19T21:10:00Z'));
        fetchMock.mockResolvedValue(kbars([['2026-11-19T15:50:00', '2026-11-19T15:55:00', () => 352]]));
        mount({ contract: aapl, interval: '1m' });
        await flush();
        const n = updates().length;
        pushUs('2026-11-19T21:00:01', '352.45', 5_000_000, 'AfterHours'); // 收盤競價 16:00:01 → 畫
        expect(updates().length).toBe(n + 1);
        pushUs('2026-11-19T21:02:00', '360', 10, 'AfterHours'); // 16:02 盤後 → 不畫
        pushUs('2026-11-19T13:00:00', '340', 10, 'PreMarket');
        expect(updates().length).toBe(n + 1);
    });
});

describe('CandleChart TW buckets stay as main', () => {
    it('a trade at exactly 10:05:00.000000 goes to the 10:06 bar', async () => {
        fetchMock.mockResolvedValue(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        mount({ contract: stk, interval: '1m' });
        await flush();
        pushTick('2026-09-25', '10:05:00.000000', 101, 4);
        expect(updates().at(-1)).toMatchObject({ time: T('2026-09-25T10:06:00'), close: 101 });
    });

    it('a long-day future trading at 13:46:10 goes to 13:47, not the 13:45 bar', async () => {
        vi.setSystemTime(new Date('2026-09-25T13:47:00+08:00'));
        const tgf = { code: 'TGFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'TGFJ6', root: 'TGF', underlying_kind: 'C' } as any;
        fetchMock.mockResolvedValue(kbars([['2026-09-25T13:40:00', '2026-09-25T13:46:00', () => 70]]));
        mount({ contract: tgf, interval: '1m' });
        await flush();
        pushTick('2026-09-25', '13:46:10.000000', 71, 2, 'TGFR1');
        expect(updates().at(-1)).toMatchObject({ time: T('2026-09-25T13:47:00'), close: 71 });
    });
});

describe('CandleChart US session (全時段／一般盤／盤前／盤後／夜盤)', () => {
    const extTick = (isoUtc: string, price: string, volume: number, session: 'PreMarket' | 'AfterHours' | 'Overnight' | 'Regular') => {
        const ms = Date.parse(`${isoUtc}Z`);
        act(() => recordUsTick({ key: 'US:AAPL', price, session, ts: ms, tsUs: ms * 1000, volume }));
    };
    const toggle = (r: ReactTestRenderer) => r.root.find((n) => n.type === 'button' && n.props['data-testid'] === 'us-session-toggle');
    const menuItems = (r: ReactTestRenderer) => r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitemradio' && !/^(\d+分|日K)$/.test(n.children.join('')));

    it('defaults to regular hours; the session button opens a five-way menu', async () => {
        vi.setSystemTime(new Date('2026-11-19T21:40:00Z'));
        fetchMock.mockResolvedValue(kbars([['2026-11-19T15:50:00', '2026-11-19T16:00:00', () => 352]]));
        const onSessionModeChange = vi.fn();
        const r = mount({ contract: aapl, interval: '1m', onSessionModeChange });
        await flush();
        expect(toggle(r).props.children).toBe('一般盤');
        expect(fetchMock.mock.calls[0]![3]).toMatchObject({ usSessions: undefined });
        const n = updates().length;
        extTick('2026-11-19T21:30:10', '355', 7, 'AfterHours'); // 16:30 盤後 → 一般盤不畫
        expect(updates().length).toBe(n);
        act(() => toggle(r).props.onClick());
        expect(menuItems(r).map((b) => [b.props.children, b.props['aria-checked']])).toEqual([
            ['全時段', false], ['一般盤', true], ['盤前', false], ['盤後', false], ['夜盤', false],
        ]);
        act(() => menuItems(r)[4]!.props.onClick());
        expect(onSessionModeChange).toHaveBeenLastCalledWith('overnight');
        expect(menuItems(r)).toHaveLength(0); // 選完收起
    });

    it('overnight: asks history for Overnight only and draws only overnight trades', async () => {
        vi.setSystemTime(new Date('2026-12-07T08:00:00Z')); // 12-07 03:00 ET
        fetchMock.mockResolvedValue(kbars([['2026-12-07T02:00:00', '2026-12-07T02:10:00', () => 600]]));
        const r = mount({ contract: aapl, interval: '1m', sessionMode: 'overnight', onSessionModeChange: () => {} });
        await flush();
        expect(toggle(r).props.children).toBe('夜盤');
        expect(fetchMock.mock.calls[0]![3]).toMatchObject({ usSessions: ['Overnight'] });
        const n = updates().length;
        extTick('2026-12-07T08:30:00', '700', 3, 'PreMarket'); // 03:30 標盤前 → 不畫（看 session，不看時間）
        expect(updates().length).toBe(n);
        extTick('2026-12-07T07:10:30', '601', 3, 'Overnight'); // 02:10:30 ET → 02:11
        expect(updates().at(-1)).toMatchObject({ time: T('2026-12-07T02:11:00'), close: 601 });
    });

    it('extended hours: draws the SDK history for all sessions, then live after-hours trades', async () => {
        vi.setSystemTime(new Date('2026-11-19T21:40:00Z'));
        // 全時段的歷史本身含盤前（kbars 帶 sessions）
        fetchMock.mockResolvedValue(kbars([
            ['2026-11-19T08:00:00', '2026-11-19T08:01:00', () => 341],
            ['2026-11-19T15:50:00', '2026-11-19T16:00:00', () => 352],
        ]));
        const onSessionModeChange = vi.fn();
        const r = mount({ contract: aapl, interval: '1m', sessionMode: 'ext', onSessionModeChange });
        await flush();
        expect(toggle(r).props.children).toBe('全時段'); // 舊版的含盤前盤後（ext）＝全時段
        expect(fetchMock.mock.calls[0]![3]).toMatchObject({ usSessions: ['Overnight', 'PreMarket', 'Regular', 'AfterHours'] });
        expect(toggle(r).props.title).toBe(`時段：${usChartSessionTitle('all')} — 點選切換`);
        const data = lastData();
        expect(data[0]).toMatchObject({ time: T('2026-11-19T08:01:00'), close: 341 });
        expect(data.at(-1)).toMatchObject({ time: T('2026-11-19T16:00:00') });
        const fetches = fetchMock.mock.calls.length;
        extTick('2026-11-19T21:30:10', '355', 7, 'AfterHours'); // 16:30:10 → 16:31
        expect(updates().at(-1)).toMatchObject({ time: T('2026-11-19T16:31:00'), close: 355 });
        // 盤後成交稀疏是常態：不當成缺口重抓歷史
        await flush();
        expect(fetchMock.mock.calls.length).toBe(fetches);
        act(() => toggle(r).props.onClick());
        act(() => menuItems(r).find((b) => b.props.children === '一般盤')!.props.onClick());
        expect(onSessionModeChange).toHaveBeenCalledWith('all'); // all 是預設，spec 省略後仍是一般盤
    });

    it('extended hours: no history yet is just empty (no live-only fallback)', async () => {
        vi.setSystemTime(new Date('2026-11-19T21:40:00Z'));
        // App 開著時收到的盤前成交不再拿來當歷史
        extTick('2026-11-19T13:00:30', '340', 50, 'PreMarket');
        fetchMock.mockResolvedValue(kbars([]));
        const r = mount({ contract: aapl, interval: '1m', sessionMode: 'pre', onSessionModeChange: () => {} });
        await flush();
        expect(toggle(r).props.children).toBe('盤前');
        expect(candles().setData.mock.calls.flatMap((c) => c[0] as any[])).toEqual([]);
    });

    it('paging older extended history prepends the older page', async () => {
        vi.setSystemTime(new Date('2026-11-19T21:40:00Z'));
        fetchMock
            .mockResolvedValueOnce(kbars([['2026-11-19T15:50:00', '2026-11-19T16:00:00', () => 352]]))
            // 舊一頁與已載入的第一根重疊（11/19 15:51）：重疊的那根不能重複，也不能蓋掉
            .mockResolvedValueOnce(kbars([
                ['2026-11-18T15:50:00', '2026-11-18T16:00:00', () => 350],
                ['2026-11-19T15:50:00', '2026-11-19T15:51:00', () => 999],
            ]))
            .mockResolvedValue(kbars([]));
        rangeHandlers.length = 0;
        mount({ contract: aapl, interval: '1m', sessionMode: 'ext' });
        await flush();
        expect(lastData()[0]).toMatchObject({ time: T('2026-11-19T15:51:00'), close: 352 });
        extTick('2026-11-19T21:30:10', '355', 7, 'AfterHours'); // 即時尾巴 16:31
        act(() => rangeHandlers.at(-1)!({ from: 0, to: 50 })); // 捲到最左 → 往前翻一頁
        await flush();
        const data = lastData();
        expect(data).toHaveLength(21);
        expect(data.find((b) => b.time === T('2026-11-19T15:51:00'))).toMatchObject({ close: 352 });
        expect(data.at(-1)).toMatchObject({ time: T('2026-11-19T16:31:00'), close: 355 });
        expect(data.map((b) => b.time)).toEqual([...data.map((b) => b.time)].sort((a, b) => a - b));
        expect(data[0]).toMatchObject({ time: T('2026-11-18T15:51:00'), close: 350 });
    });
});

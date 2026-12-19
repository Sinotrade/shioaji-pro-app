// #545 美股 K 線：盤別一開始沒有歷史（空結果）、之後畫了即時 K 棒，切到別的盤別再切回來
// 要重抓歷史，不能沿用第一次的空結果把剛畫的 K 棒清掉。用真的 chart-history 快取
// （只換掉最底層的美股 kbars 查詢）。
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ui', () => import('../ui/test-double'));
import { created, kbars, emitTick } from './chart-session.test-harness';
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
import { recordUsTick, resetUsQuotesForTest } from '../lib/us/us-quotes';

const aapl = { code: 'AAPL', region: 'US', security_type: 'STK', exchange: 'NASDAQ', target_code: null } as any;
// 美股 K 棒時間：紐約牆鐘當 UTC、K 棒結束時間
const T = (s: string) => Date.parse(`${s}Z`) / 1000;
const bar = (wall: string, close: number): Candle => ({ time: T(wall), open: close, high: close, low: close, close, volume: 10 });

const flush = async () => {
    for (let i = 0; i < 8; i++) await act(async () => {});
};
const mounted: ReactTestRenderer[] = [];
const props = (sessionMode: 'pre' | 'all') => ({ contract: aapl, interval: '1m', sessionMode, onSessionModeChange: () => {} });
function mount(sessionMode: 'pre' | 'all') {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(CandleChart, props(sessionMode) as any), {
            createNodeMock: () => ({ clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {}, style: {} }),
        });
    });
    mounted.push(r);
    return r;
}
const switchTo = async (r: ReactTestRenderer, sessionMode: 'pre' | 'all') => {
    act(() => r.update(createElement(CandleChart, props(sessionMode) as any)));
    await flush();
};
const candles = () => created.filter((c) => c.kind === 'Candlestick').at(-1)!;
const lastData = () => candles().setData.mock.calls.at(-1)![0] as any[];
const updates = () => candles().update.mock.calls.map((c) => c[0] as any);
const preTick = (isoUtc: string, price: string, volume = 5) => {
    const ms = Date.parse(`${isoUtc}Z`);
    act(() => recordUsTick({ key: 'US:AAPL', price, session: 'PreMarket', ts: ms, tsUs: ms * 1000, volume }));
};
const regularFetches = () => usFetch.mock.calls.filter((c) => c[3]?.sessions === undefined).length;
const preFetches = () => usFetch.mock.calls.filter((c) => c[3]?.sessions?.length === 1 && c[3].sessions[0] === 'PreMarket').length;

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), key: () => null, length: 0 });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    // 11/19 08:05 ET：盤前
    vi.setSystemTime(new Date('2026-11-19T13:05:00Z'));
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

describe('CandleChart: empty history, then live bars, then switching sessions (#545)', () => {
    it('switching back to 盤前 re-asks the history instead of reusing the empty result, and draws the bars', async () => {
        // 盤前一開始沒有歷史；一般盤有
        usFetch.mockImplementation(async (_c, _s, _e, o) => (o?.sessions?.[0] === 'PreMarket' ? [] : [bar('2026-11-18T16:00:00', 350)]));
        const r = mount('pre');
        await flush();
        expect(preFetches()).toBe(1);
        // 收到盤前成交：畫出 08:01、08:02 兩根
        preTick('2026-11-19T13:00:30', '351.5');
        preTick('2026-11-19T13:01:10', '352');
        expect(updates().map((u) => u.time)).toEqual([T('2026-11-19T08:01:00'), T('2026-11-19T08:02:00')]);
        // 切到一般盤、再切回盤前（隔不到 60 秒也一樣）
        await switchTo(r, 'all');
        // 伺服器這時已有剛才的盤前 K 棒
        usFetch.mockImplementation(async (_c, _s, _e, o) => (o?.sessions?.[0] === 'PreMarket'
            ? [bar('2026-11-19T08:01:00', 351.5), bar('2026-11-19T08:02:00', 352)]
            : [bar('2026-11-18T16:00:00', 350)]));
        await switchTo(r, 'pre');
        expect(preFetches()).toBe(2);
        // 只有盤前這一組重抓：一般盤照舊用快取
        expect(regularFetches()).toBe(1);
        expect(lastData().map((b) => [b.time, b.close])).toEqual([
            [T('2026-11-19T08:01:00'), 351.5],
            [T('2026-11-19T08:02:00'), 352],
        ]);
        // 之後的成交接著畫
        preTick('2026-11-19T13:02:20', '353');
        expect(updates().at(-1)).toMatchObject({ time: T('2026-11-19T08:03:00'), close: 353 });
        // 重抓之後又收到成交：再切走切回來，快取少了這筆，再重抓一次（#552）
        await switchTo(r, 'all');
        await switchTo(r, 'pre');
        expect(preFetches()).toBe(3);
        // 之後沒有新成交：照快取（60 秒內）
        await switchTo(r, 'all');
        await switchTo(r, 'pre');
        expect(preFetches()).toBe(3);
        // 一般盤的歷史不跟著重抓（revision 只換盤前這一組）
        expect(regularFetches()).toBe(1);
    });

    it('trades buffered while the empty history loads count too', async () => {
        let release!: () => void;
        const gate = new Promise<void>((res) => { release = res; });
        usFetch.mockImplementation(async (_c, _s, _e, o) => {
            if (o?.sessions?.[0] !== 'PreMarket') return [bar('2026-11-18T16:00:00', 350)];
            await gate;
            return [];
        });
        const r = mount('pre');
        await flush();
        preTick('2026-11-19T13:00:30', '351.5'); // 載入期間：先暫存
        release();
        await flush();
        expect(lastData().map((b) => b.time)).toEqual([T('2026-11-19T08:01:00')]);
        await switchTo(r, 'all');
        usFetch.mockImplementation(async (_c, _s, _e, o) => (o?.sessions?.[0] === 'PreMarket' ? [bar('2026-11-19T08:01:00', 351.5)] : [bar('2026-11-18T16:00:00', 350)]));
        await switchTo(r, 'pre');
        expect(preFetches()).toBe(2);
        expect(lastData().map((b) => [b.time, b.close])).toEqual([[T('2026-11-19T08:01:00'), 351.5]]);
    });

    it('an empty result with no trades since is still reused (no repeated fetches)', async () => {
        usFetch.mockImplementation(async (_c, _s, _e, o) => (o?.sessions?.[0] === 'PreMarket' ? [] : [bar('2026-11-18T16:00:00', 350)]));
        const r = mount('pre');
        await flush();
        await switchTo(r, 'all');
        await switchTo(r, 'pre');
        await switchTo(r, 'all');
        await switchTo(r, 'pre');
        expect(preFetches()).toBe(1);
        // 收到成交後切走切回：重抓一次；重抓還是空的、之後沒有新成交：照舊沿用
        preTick('2026-11-19T13:00:30', '351.5');
        await switchTo(r, 'all');
        await switchTo(r, 'pre');
        expect(preFetches()).toBe(2);
        await switchTo(r, 'all');
        await switchTo(r, 'pre');
        expect(preFetches()).toBe(2);
    });

    it('TW: the refetch keeps the current quote buffered while it loads (no extra effect run)', async () => {
        vi.setSystemTime(new Date('2026-09-25T10:06:00+08:00'));
        const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } as any;
        const empty = { datetime: [], Open: [], High: [], Low: [], Close: [], Volume: [], Amount: [] };
        twFetch.mockResolvedValue(empty);
        const tw = (interval: string) => ({ contract: stk, interval, onIntervalChange: () => {} });
        let r!: ReactTestRenderer;
        act(() => {
            r = create(createElement(CandleChart, tw('1m') as any), {
                createNodeMock: () => ({ clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {}, style: {} }),
            });
        });
        mounted.push(r);
        await flush();
        quote = { tick: { code: '2330', date: '2026-09-25', time: '10:05:10', close: 101, volume: 4 }, seq: 1, lastDir: 0, flashSeq: 0 };
        act(() => { emitTick(quote.tick); quoteListeners.forEach((l) => l()); });
        expect(updates().at(-1)).toMatchObject({ time: Date.parse('2026-09-25T10:06:00Z') / 1000, close: 101 });
        act(() => r.update(createElement(CandleChart, tw('5m') as any)));
        await flush();
        const n = twFetch.mock.calls.length;
        // 伺服器這時有 10:05 以前的 K 棒；10:05:10 的成交（10:06 那根）靠載入期間暫存補上
        twFetch.mockResolvedValue(kbars([['2026-09-25T10:00:00', '2026-09-25T10:05:00', () => 100]]));
        act(() => r.update(createElement(CandleChart, tw('1m') as any)));
        await flush();
        expect(twFetch.mock.calls.length).toBe(n + 1);
        expect(lastData().at(-1)).toMatchObject({ time: Date.parse('2026-09-25T10:06:00Z') / 1000, close: 101 });
    });
});

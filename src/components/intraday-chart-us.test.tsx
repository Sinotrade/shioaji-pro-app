// intraday-chart 美股：時段框架、盤後成交、毫秒分桶、漏收補抓、空框架接手、價格位數
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { created, kbars, T } from './chart-session.test-harness';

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
const snap = vi.hoisted(() => ({ value: null as unknown, listeners: new Set<() => void>() }));
vi.mock('../hooks/use-us-snapshot', async () => {
    const React = await import('react');
    return {
        useUsSnapshot: (_contract: unknown, enabled: boolean) => {
            const row = React.useSyncExternalStore(
                (l: () => void) => {
                    snap.listeners.add(l);
                    return () => snap.listeners.delete(l);
                },
                () => snap.value,
            );
            return enabled ? row : null;
        },
    };
});
const fetchMock = vi.fn();
let historyRevision = 0;
vi.mock('../lib/chart-history', () => ({
    fetchChartHistory: (...a: unknown[]) => fetchMock(...a),
    nextChartHistoryRevision: () => ++historyRevision,
}));

import { IntradayChart } from './intraday-chart';
import { recordUsTick, resetUsQuotesForTest } from '../lib/us/us-quotes';

const aapl = { code: 'AAPL', region: 'US', security_type: 'STK', exchange: 'NASDAQ', target_code: null, name: 'Apple', currency: 'USD', reference: 0, limit_up: 0, limit_down: 0 } as any;
const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null, name: '台積電', currency: 'TWD', reference: 1000, limit_up: 1100, limit_down: 900 } as any;

/** isoUtc：UTC 時間（紐約 = UTC−5，11 月） */
function pushUs(isoUtc: string, price: string, opts: { volume?: number; total?: number; session?: 'Regular' | 'AfterHours' | 'PreMarket' | 'Overnight' } = {}) {
    const ms = Date.parse(`${isoUtc}Z`);
    act(() => recordUsTick({ key: 'US:AAPL', price, session: opts.session ?? 'Regular', ts: Math.floor(ms), tsUs: Math.round(ms * 1000), volume: opts.volume ?? 5, totalVolume: opts.total }));
}
function setSnapshot(v: unknown) {
    snap.value = v;
    act(() => snap.listeners.forEach((l) => l()));
}
const flush = async () => {
    for (let i = 0; i < 6; i++) await act(async () => {});
};
const mounted: ReactTestRenderer[] = [];
function mount(props: any) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(IntradayChart, props), {
            createNodeMock: () => ({ clientWidth: 500, clientHeight: 300, getBoundingClientRect: () => ({ width: 500, height: 300, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {} }),
        });
    });
    mounted.push(r);
    return r;
}
const price = () => created.filter((c) => c.kind === 'Baseline').at(-1)!;
const lastUpdate = () => price().update.mock.calls.at(-1)?.[0] as { time: number; value: number } | undefined;

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-19T15:30:00Z')); // 紐約 10:30
    created.length = 0;
    quote = undefined;
    historyRevision = 0;
    snap.value = null;
    fetchMock.mockReset();
    resetUsQuotesForTest();
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    listeners.clear();
    snap.listeners.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// 紐約 11-19 09:30–10:00 的一般盤 1 分 K
const MORNING = kbars([['2026-11-19T09:30:00', '2026-11-19T10:00:00', () => 100]]);

describe('IntradayChart (US)', () => {
    it('keeps fractional seconds: the 09:30:00.026 opening print lands on 09:31, 10:01:00.5 on 10:02', async () => {
        fetchMock.mockResolvedValue(kbars([]));
        snap.value = { tradeDate: '2026-11-19', reference: 99 };
        mount({ contract: aapl });
        await flush();
        pushUs('2026-11-19T14:30:00.026', '101');
        expect(lastUpdate()).toMatchObject({ time: T('2026-11-19T09:31:00'), value: 101 });
        pushUs('2026-11-19T15:01:00.500', '102');
        expect(lastUpdate()).toMatchObject({ time: T('2026-11-19T10:02:00'), value: 102 });
    });

    it('draws the closing cross but no after-hours trade past it', async () => {
        vi.setSystemTime(new Date('2026-11-19T21:10:00Z'));
        fetchMock.mockResolvedValue(kbars([['2026-11-19T09:30:00', '2026-11-19T15:59:00', () => 352]]));
        snap.value = { tradeDate: '2026-11-19', reference: 350 };
        mount({ contract: aapl });
        await flush();
        const n = price().update.mock.calls.length;
        pushUs('2026-11-19T21:00:01.445', '352.45', { session: 'AfterHours', volume: 5_000_000 });
        expect(price().update.mock.calls.length).toBe(n + 1);
        expect(lastUpdate()).toMatchObject({ time: T('2026-11-19T16:00:00'), value: 352.45 });
        pushUs('2026-11-19T21:01:30', '360', { session: 'AfterHours' });
        pushUs('2026-11-19T21:03:59', '361', { session: 'AfterHours' });
        expect(price().update.mock.calls.length).toBe(n + 1);
        expect(lastUpdate()?.value).toBe(352.45);
    });

    it('reloads history when the cumulative volume shows trades were missed during a gap', async () => {
        fetchMock.mockResolvedValue(MORNING);
        snap.value = { tradeDate: '2026-11-19', reference: 99 };
        mount({ contract: aapl });
        await flush();
        const calls = fetchMock.mock.calls.length;
        pushUs('2026-11-19T15:00:30', '100', { volume: 5, total: 1_000 });
        vi.setSystemTime(new Date('2026-11-19T15:20:00Z'));
        // 睡醒：累計量跳了 50 萬，這筆只有 10 股 → 中間漏收，重抓歷史
        pushUs('2026-11-19T15:19:00', '101', { volume: 10, total: 501_010 });
        await flush();
        expect(fetchMock.mock.calls.length).toBeGreaterThan(calls);
    });

    it('a quiet symbol with no missed volume is not reloaded on every gap', async () => {
        fetchMock.mockResolvedValue(MORNING);
        snap.value = { tradeDate: '2026-11-19', reference: 99 };
        mount({ contract: aapl });
        await flush();
        const calls = fetchMock.mock.calls.length;
        pushUs('2026-11-19T15:00:30', '100', { volume: 5, total: 1_000 });
        pushUs('2026-11-19T15:19:00', '101', { volume: 10, total: 1_010 });
        await flush();
        expect(fetchMock.mock.calls.length).toBe(calls);
        expect(lastUpdate()).toMatchObject({ time: T('2026-11-19T10:19:00'), value: 101 }); // 整分照台股慣例歸自己的標籤
    });

    it('empty history with no reference still opens the frame; trades and a late snapshot take over', async () => {
        fetchMock.mockResolvedValue(kbars([]));
        mount({ contract: aapl });
        await flush();
        pushUs('2026-11-19T15:05:10', '0.5123');
        expect(lastUpdate()).toMatchObject({ time: T('2026-11-19T10:06:00'), value: 0.5123 });
        // 第一筆成交暫當基準；快照參考價到了換成正式的
        setSnapshot({ tradeDate: '2026-11-19', reference: 0.45 });
        expect(price().options.baseValue).toMatchObject({ price: 0.45 });
        // 未滿 1 美元：4 位
        expect(price().options.priceFormat).toMatchObject({ precision: 4, minMove: 0.0001 });
    });

    it('switching a sub-dollar US symbol to TW restores 2 decimals', async () => {
        fetchMock.mockResolvedValue(kbars([]));
        const r = mount({ contract: aapl });
        await flush();
        pushUs('2026-11-19T15:05:10', '0.5123');
        expect(price().options.priceFormat).toMatchObject({ precision: 4 });
        vi.setSystemTime(new Date('2026-11-19T10:30:00+08:00'));
        fetchMock.mockResolvedValue(kbars([['2026-11-19T09:00:00', '2026-11-19T10:30:00', () => 1005]]));
        act(() => r.update(createElement(IntradayChart, { contract: stk } as any)));
        await flush();
        expect(price().options.priceFormat).toMatchObject({ precision: 2, minMove: 0.01 });
    });

    it('replays trades that arrive while history loads (once per minute), skipping what history covers', async () => {
        let resolve!: (v: unknown) => void;
        fetchMock.mockReturnValue(new Promise((r) => { resolve = r; }));
        snap.value = { tradeDate: '2026-11-19', reference: 99 };
        mount({ contract: aapl });
        await flush();
        pushUs('2026-11-19T14:59:30', '777', { total: 1_000 }); // 10:00 那根：歷史已含
        pushUs('2026-11-19T15:00:10', '101', { total: 1_005 }); // 10:01
        pushUs('2026-11-19T15:00:40', '102', { total: 1_010 });
        pushUs('2026-11-19T15:01:10', '103', { total: 1_015 }); // 10:02
        const before = price().update.mock.calls.length;
        resolve(MORNING);
        await flush();
        const replayed = price().update.mock.calls.slice(before).map((c) => c[0]);
        expect(replayed).toEqual([
            { time: T('2026-11-19T10:01:00'), value: 102 },
            { time: T('2026-11-19T10:02:00'), value: 103 },
        ]);
        // 補完之後的漏收判斷照常：累計量跳很多 → 重抓
        const calls = fetchMock.mock.calls.length;
        fetchMock.mockResolvedValue(MORNING);
        vi.setSystemTime(new Date('2026-11-19T15:20:00Z'));
        pushUs('2026-11-19T15:19:00', '101', { volume: 10, total: 501_010 });
        await flush();
        expect(fetchMock.mock.calls.length).toBeGreaterThan(calls);
    });

    it('derives precision from the current price, not the reference', async () => {
        fetchMock.mockResolvedValue(kbars([['2026-11-19T09:30:00', '2026-11-19T10:00:00', () => 0.85]]));
        snap.value = { tradeDate: '2026-11-19', reference: 1.5 };
        mount({ contract: aapl });
        await flush();
        // 歷史最後一筆 0.85 < 1，參考價 1.5 ≥ 1 → 4 位
        expect(price().options.priceFormat).toMatchObject({ precision: 4 });
        pushUs('2026-11-19T15:05:10', '0.5123');
        // 快照晚到（參考價 ≥ 1）不能蓋掉成交價定的 4 位
        setSnapshot({ tradeDate: '2026-11-19', reference: 2 });
        expect(price().options.baseValue).toMatchObject({ price: 2 });
        expect(price().options.priceFormat).toMatchObject({ precision: 4 });
    });

    it('draws a US trade stamped exactly 09:30:00.000 into the 09:31 minute', async () => {
        vi.setSystemTime(new Date('2026-11-19T14:31:00Z'));
        fetchMock.mockResolvedValue(kbars([]));
        snap.value = { tradeDate: '2026-11-19', reference: 99 };
        mount({ contract: aapl });
        await flush();
        pushUs('2026-11-19T14:30:00.000', '100.5');
        expect(lastUpdate()).toEqual({ time: T('2026-11-19T09:31:00'), value: 100.5 });
    });

    it('a minute opened by an odd lot takes its OHLC from the first TICL trade', async () => {
        fetchMock.mockResolvedValue(MORNING);
        snap.value = { tradeDate: '2026-11-19', reference: 99 };
        mount({ contract: aapl });
        await flush();
        const rec = (iso: string, p: string, volume: number, odd: boolean) => {
            const ms = Date.parse(`${iso}Z`);
            act(() => recordUsTick({ key: 'US:AAPL', price: p, session: 'Regular', ts: ms, tsUs: ms * 1000, volume, updatesLast: !odd, oddLot: odd }));
        };
        rec('2026-11-19T15:10:10', '120', 3, true); // 零股：只加量，借前一筆的價開這一分
        rec('2026-11-19T15:10:20', '110', 5, false);
        rec('2026-11-19T15:10:30', '108', 1, false);
        const bar = created.filter((c) => c.kind === 'Bar').at(-1)!;
        expect(bar.update.mock.calls.at(-1)![0]).toMatchObject({ time: T('2026-11-19T10:11:00'), open: 110, high: 110, low: 108, close: 108 });
    });

    describe('session: 全時段／一般盤／盤前／盤後／夜盤', () => {
        const filler = () => created.filter((c) => c.kind === 'Line').at(-1)!;
        const vol = () => created.filter((c) => c.kind === 'Histogram').at(-1)!;
        const chip = (r: ReactTestRenderer) => r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');

        it('offers the same session menu with 一般盤 as the default', async () => {
            fetchMock.mockResolvedValue(MORNING);
            snap.value = { tradeDate: '2026-11-19', reference: 99 };
            const r = mount({ contract: aapl });
            await flush();
            expect(chip(r).children.join('')).toBe('一般盤');
            act(() => chip(r).props.onClick());
            const items = r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitemradio').map((n) => n.children.join(''));
            expect(items).toEqual(['全時段', '一般盤', '盤前', '盤後', '夜盤']);
            expect(fetchMock.mock.calls[0]![3]).toMatchObject({ usSessions: undefined });
            expect(filler().last.at(0)).toMatchObject({ time: T('2026-11-19T09:31:00') });
        });

        it('all sessions (old ext): x-axis covers the previous 21:00 to 20:00, extended bars and live after-hours trades are drawn with their volume', async () => {
            vi.setSystemTime(new Date('2026-11-19T21:40:00Z')); // 紐約 16:40
            // 全時段的歷史本身含盤前（kbars 帶 sessions）
            fetchMock.mockResolvedValue(kbars([
                ['2026-11-19T08:00:00', '2026-11-19T08:01:00', () => 98],
                ['2026-11-19T09:30:00', '2026-11-19T16:00:00', () => 100],
            ]));
            snap.value = { tradeDate: '2026-11-19', reference: 99 };
            const r = mount({ contract: aapl, sessionMode: 'ext' });
            await flush();
            expect(chip(r).children.join('')).toBe('全時段');
            expect(fetchMock.mock.calls[0]![3]).toMatchObject({ usSessions: ['Overnight', 'PreMarket', 'Regular', 'AfterHours'] });
            const f = filler().last as any[];
            expect(f[0].time).toBe(T('2026-11-18T21:01:00'));
            expect(f.at(-1).time).toBe(T('2026-11-19T20:00:00'));
            const p = price().last as any[];
            expect(p[0]).toEqual({ time: T('2026-11-19T08:01:00'), value: 98 });
            expect((vol().last as any[])[0]).toMatchObject({ time: T('2026-11-19T08:01:00'), value: 10 });
            pushUs('2026-11-19T21:30:10', '101', { session: 'AfterHours', volume: 7 });
            expect(lastUpdate()).toEqual({ time: T('2026-11-19T16:31:00'), value: 101 });
            expect(vol().update.mock.calls.at(-1)![0]).toMatchObject({ time: T('2026-11-19T16:31:00'), value: 7 });
        });

        it('overnight: 21:00–04:00 across midnight, reference of the next trading day, only overnight trades', async () => {
            vi.setSystemTime(new Date('2026-12-07T07:30:00Z')); // 紐約 12/07 02:30
            fetchMock.mockResolvedValue(kbars([['2026-12-06T21:00:00', '2026-12-07T02:30:00', () => 101]]));
            const r = mount({ contract: aapl, sessionMode: 'overnight' });
            await flush();
            // 框架從 12/06 21:00 開始，但屬於 12/07 交易日：那天的快照參考價要套上
            setSnapshot({ tradeDate: '2026-12-07', reference: 100 });
            expect(chip(r).children.join('')).toBe('夜盤');
            expect(fetchMock.mock.calls[0]![3]).toMatchObject({ usSessions: ['Overnight'] });
            const f = filler().last as any[];
            expect(f[0].time).toBe(T('2026-12-06T21:01:00'));
            expect(f.at(-1).time).toBe(T('2026-12-07T04:00:00'));
            expect(price().options.baseValue).toMatchObject({ price: 100 }); // 12/07 交易日的參考價
            const p = price().last as any[];
            expect(p[0].time).toBe(T('2026-12-06T21:01:00'));
            expect(p.at(-1).time).toBe(T('2026-12-07T02:30:00'));
            const n = price().update.mock.calls.length;
            pushUs('2026-12-07T07:31:10', '103', { session: 'PreMarket', volume: 3 }); // 標盤前：夜盤不畫
            expect(price().update.mock.calls.length).toBe(n);
            pushUs('2026-12-07T07:31:10', '102', { session: 'Overnight', volume: 3 }); // 02:31:10 → 02:32
            expect(lastUpdate()).toEqual({ time: T('2026-12-07T02:32:00'), value: 102 });
        });

        it('single session without snapshot or contract reference: the baseline is still the prior regular close', async () => {
            vi.setSystemTime(new Date('2026-12-07T07:30:00Z')); // 紐約 12/07 02:30
            const night = kbars([['2026-12-06T21:00:00', '2026-12-07T02:30:00', () => 101]]);
            const regular = kbars([['2026-12-04T09:30:00', '2026-12-04T16:00:00', () => 95]]);
            fetchMock.mockImplementation((_c, _s, _e, opts) => Promise.resolve(opts?.usSessions ? night : regular));
            mount({ contract: aapl, sessionMode: 'overnight' });
            await flush();
            expect(fetchMock.mock.calls.map((c) => c[3]?.usSessions)).toContainEqual(['Overnight']);
            expect(fetchMock.mock.calls.map((c) => c[3]?.usSessions)).toContainEqual(undefined);
            expect(price().options.baseValue).toMatchObject({ price: 95 });
            expect((price().last as any[])[0].time).toBe(T('2026-12-06T21:01:00')); // 畫的仍只有夜盤
        });

        it('extended: the fallback baseline is the prior regular close, never the prior after-hours close', async () => {
            vi.setSystemTime(new Date('2026-11-20T12:00:00Z')); // 紐約 11/20 07:00 盤前
            // 沒有快照、合約也沒有參考價 → 只能從歷史推：要用 11/19 一般盤收盤 100，
            // 不是 11/19 盤後 18:01 的 105
            fetchMock.mockResolvedValue(kbars([
                ['2026-11-19T09:30:00', '2026-11-19T16:00:00', () => 100],
                ['2026-11-19T18:00:00', '2026-11-19T18:01:00', () => 105],
                ['2026-11-20T06:00:00', '2026-11-20T06:01:00', () => 104],
            ]));
            mount({ contract: aapl, sessionMode: 'ext' });
            await flush();
            expect(price().options.baseValue).toMatchObject({ price: 100 });
            expect((price().last as any[])[0]).toEqual({ time: T('2026-11-20T06:01:00'), value: 104 });
        });
    });
});

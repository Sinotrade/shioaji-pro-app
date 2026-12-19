// candle-chart 台股逐筆的效能（#555，UX-PERF-1）：一大段連續成交（5,000 筆／秒）灌進 3 張圖、
// 中間換週期 1→5→1。逐筆只併進記憶體，畫面跟著行情 store 每 50ms 的通知一批畫：
// React commit 次數、series.update 次數跟著通知次數走，不跟著成交筆數變多；逐筆的成本要小
import { createElement, Profiler } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ui', () => import('../ui/test-double'));
import { created, emitTick, kbars, tickTap } from './chart-session.test-harness';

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

const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } as any;
const HISTORY = () => kbars([['2026-09-25T09:00:00', '2026-09-25T10:05:00', () => 100]]);
const flush = async () => {
    for (let i = 0; i < 6; i++) await act(async () => {});
};

// 3 張 2330 的圖（1 分、5 分、1 分），每張包一個 Profiler 數 commit
const commits = [0, 0, 0];
const intervals = ['1m', '5m', '1m'];
const chart = (i: number) =>
    createElement(Profiler, { id: `c${i}`, onRender: () => { commits[i]! += 1; } }, createElement(CandleChart, { contract: stk, interval: intervals[i], onIntervalChange: () => {} } as any));
const mounted: ReactTestRenderer[] = [];
function mountAll() {
    for (let i = 0; i < 3; i++) {
        act(() => {
            mounted.push(create(chart(i), {
                createNodeMock: () => ({ clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {}, style: {} }),
            }));
        });
    }
}
const candleUpdates = () => created.filter((c) => c.kind === 'Candlestick').reduce((n, c) => n + c.update.mock.calls.length, 0);
const cpuMs = (since: NodeJS.CpuUsage) => {
    const { user, system } = process.cpuUsage(since);
    return (user + system) / 1000;
};

interface BurstResult {
    ticks: number;
    batches: number;
    commits: number;
    updates: number;
    /** 逐筆通知（onAnyTick）花的 CPU */
    tickCpuMs: number;
    /** 行情 store 通知（React 重繪＋畫 K 棒）花的 CPU */
    notifyCpuMs: number;
}

// 從 10:05:58 起每秒 ticksPerSec 筆，每 50ms 一批（行情 store 通知一次）；switchAt：第幾批之後換週期
let clockUs = 0;
let total = 1_000_000;
// 每一分鐘（台股 [m, m+60) 歸 m+60 那根）收到的成交量
const volByBar = new Map<number, number>();
async function burst(ticksPerSec: number, seconds: number, switchAt: Record<number, string> = {}): Promise<BurstResult> {
    const perBatch = Math.round(ticksPerSec / 20);
    const batches = seconds * 20;
    const stepUs = Math.round(1e6 / ticksPerSec);
    const startCommits = commits.reduce((a, b) => a + b, 0);
    const startUpdates = candleUpdates();
    let tickCpuMs = 0;
    let notifyCpuMs = 0;
    for (let b = 0; b < batches; b++) {
        let cpu = process.cpuUsage();
        for (let i = 0; i < perBatch; i++) {
            clockUs += stepUs;
            const sec = 5 * 60 + 58 + Math.floor(clockUs / 1e6);
            const time = `10:${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}.${String(clockUs % 1e6).padStart(6, '0')}`;
            const volume = 1 + (i % 5);
            total += volume;
            const bar = Date.parse('2026-09-25T10:00:00Z') / 1000 + (Math.floor(sec / 60) + 1) * 60;
            volByBar.set(bar, (volByBar.get(bar) ?? 0) + volume);
            const tick = { code: '2330', date: '2026-09-25', time, close: 100 + (i % 7), volume, total_volume: total };
            quote = { tick, seq: clockUs, lastDir: 0, flashSeq: 0 };
            emitTick(tick);
        }
        tickCpuMs += cpuMs(cpu);
        cpu = process.cpuUsage();
        act(() => listeners.forEach((l) => l()));
        notifyCpuMs += cpuMs(cpu);
        const next = switchAt[b];
        if (next) {
            intervals[2] = next;
            act(() => mounted[2]!.update(chart(2)));
            await flush();
        }
    }
    return {
        ticks: perBatch * batches,
        batches,
        commits: commits.reduce((a, b) => a + b, 0) - startCommits,
        updates: candleUpdates() - startUpdates,
        tickCpuMs,
        notifyCpuMs,
    };
}

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), key: () => null, length: 0 });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-25T10:10:00+08:00'));
    await remount();
}, 60_000);
// 3 張圖從頭掛上（同一段時間、同樣的歷史）
async function remount() {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    listeners.clear();
    tickTap.clear();
    created.length = 0;
    quote = undefined;
    commits.fill(0);
    intervals.splice(0, 3, '1m', '5m', '1m');
    clockUs = 0;
    total = 1_000_000;
    volByBar.clear();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => HISTORY());
    mountAll();
    await flush();
}
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    listeners.clear();
    tickTap.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// 開發版 React 重繪 3 張圖數百次：Windows CI 上超過預設的 5 秒（測的是 CPU time 與次數，不看牆鐘）
describe('CandleChart TW tick burst (#555, UX-PERF-1)', { timeout: 60_000 }, () => {
    it('React commits and series updates follow the 50ms store batches, not the number of trades', async () => {
        const slow = await burst(500, 2); // 每批 25 筆
        await remount();
        const fast = await burst(5_000, 2); // 每批 250 筆：成交多 10 倍
        expect(fast.batches).toBe(slow.batches);
        expect(fast.ticks).toBe(slow.ticks * 10);
        // 每批每張圖最多 2 次 commit（行情通知的重繪＋K 棒讀值，和改動前相同；開新的一根另外多一次）；
        // 成交多 10 倍，commit 次數不變
        expect(fast.commits).toBeLessThanOrEqual(fast.batches * 3 * 2 + 15);
        expect(fast.commits).toBe(slow.commits);
        // 每批每張圖畫一次（跨分鐘的那一批兩根），和成交筆數無關
        expect(fast.updates).toBeLessThanOrEqual(fast.batches * 3 + 3);
        expect(fast.updates).toBe(slow.updates);
    });

    it('5,000 trades/s for 4 s across 3 charts with a 1→5→1 switch stays cheap per trade', async () => {
        const r = await burst(5_000, 4, { 20: '5m', 50: '1m' });
        expect(r.ticks).toBe(20_000);
        // 每筆成交在 3 張圖的逐筆處理（只併記憶體）合計：CPU time，不是牆鐘（CI 負載高也不誤判）；
        // 本機約 2–3µs（含測試本身組成交的時間），門檻放寬到 25µs
        expect((r.tickCpuMs * 1000) / r.ticks).toBeLessThan(25);
        // 每批每張圖最多 2 次 commit，換週期重新載入的那幾次另外算
        expect(r.commits).toBeLessThanOrEqual(r.batches * 3 * 2 + 40);
        // 每一筆都算到：第一張 1 分 K 最後一根（10:07）的量＝10:06 那一分收到的所有成交
        const vol = created.filter((c) => c.kind === 'Histogram').at(0)!.update.mock.calls.at(-1)![0] as any;
        const last = Math.max(...volByBar.keys());
        expect(vol).toMatchObject({ time: last, value: volByBar.get(last) });
    });
});

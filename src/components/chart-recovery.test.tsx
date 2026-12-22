// #398 連線恢復中查歷史失敗的 K 線圖、當日走勢圖，恢復後自己重抓一次。
// 用真的 chart-history 與 chart-history-recovery，只換掉最底層的 HTTP 函式。
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ui', () => import('../ui/test-double'));
import { created, emitTick, kbars } from './chart-session.test-harness';

vi.hoisted(() => {
    const ls = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
    (globalThis as any).localStorage = ls;
    (globalThis as any).window = Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { search: '', href: 'http://x/' } });
    (globalThis as any).document = { addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, getContext: () => null }), body: {} };
});
vi.mock('../lib/trade', () => ({ notify: () => {}, placeQuickOrder: async () => {} }));
const fetchKbars = vi.fn();
const fetchHealth = vi.fn();
vi.mock('../lib/shioaji', () => ({ cancelOrder: async () => {}, updateOrderPrice: async () => {}, fetchKbars: (...a: unknown[]) => fetchKbars(...a), fetchHealth: () => fetchHealth() }));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));

import { CandleChart } from './candle-chart';
import { IntradayChart } from './intraday-chart';
import { resetChartHistoryCacheForTest } from '../lib/chart-history';

const stk = (code: string) => ({ code, security_type: 'STK', exchange: 'TSE', target_code: null, name: code, currency: 'TWD', reference: 1000, limit_up: 1100, limit_down: 900 }) as any;
const lost = () => Promise.reject(new Error('500 NotReady, SessionNotEstablished'));
const up = { status: 'healthy', session_recovering: false };
const DATA = kbars([['2026-09-24T09:01:00', '2026-09-24T13:30:00', () => 1010], ['2026-09-25T09:01:00', '2026-09-25T10:00:00', () => 1020]]);
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const mounted: ReactTestRenderer[] = [];
function mount(el: any) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(el, { createNodeMock: () => ({ clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {}, style: {} }) });
    });
    mounted.push(r);
    return r;
}
const asked = (code: string) => fetchKbars.mock.calls.filter(([c]) => c.code === code).length;

// 恢復狀態是模組層的：每個測試用不同商品
let n = 0;
let a = '', b = '';
beforeEach(() => {
    [a, b] = [`A${++n}`, `B${n}`];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.useFakeTimers({ now: new Date('2026-09-25T02:00:30Z') });
    created.length = 0;
    fetchKbars.mockReset().mockImplementation(lost);
    fetchHealth.mockReset().mockResolvedValue({ status: 'unhealthy', session_recovering: true });
    resetChartHistoryCacheForTest();
});
afterEach(async () => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe.each([
    ['CandleChart', 'Candlestick', (code: string) => createElement(CandleChart, { contract: stk(code), interval: '1m', onIntervalChange: () => {} } as any)],
    ['IntradayChart', 'Baseline', (code: string) => createElement(IntradayChart, { contract: stk(code) } as any)],
])('%s after a session recovery (#398)', (_name, kind, el) => {
    const drawn = () => (created.filter((c) => c.kind === kind).at(-1)!.last as any[]).filter(p => p.close !== undefined || p.value !== undefined).length;
    it('loads the failed history once when the session is back', async () => {
        mount(el(a));
        await wait(60_000);
        expect(asked(a)).toBe(1);
        expect(drawn()).toBe(0);
        fetchKbars.mockResolvedValue(DATA);
        fetchHealth.mockResolvedValue(up);
        await wait(6000);
        expect(asked(a)).toBe(2);
        expect(drawn()).toBeGreaterThan(0);
        await wait(600_000);
        expect(asked(a)).toBe(2);
    });
    it('only for the product still shown; the one left behind loads when it is shown again', async () => {
        const r = mount(el(a));
        await wait(1000);
        act(() => r.update(el(b)));
        await wait(1000);
        fetchKbars.mockResolvedValue(DATA);
        fetchHealth.mockResolvedValue(up);
        await wait(10_000);
        expect([asked(a), asked(b)]).toEqual([1, 2]);
        act(() => r.update(el(a)));
        await wait(10_000);
        expect(asked(a)).toBe(2);
        expect(drawn()).toBeGreaterThan(0);
    });
    it('does not repeat while the server says healthy but the query keeps failing', async () => {
        fetchHealth.mockResolvedValue(up);
        mount(el(a));
        await wait(600_000);
        expect(asked(a)).toBe(2);
    });
    it('recovers again when switching back during a second outage too short for /health to show', async () => {
        const r = mount(el(a));
        await wait(1000);
        fetchKbars.mockResolvedValue(DATA);
        fetchHealth.mockResolvedValue(up);
        await wait(10_000);
        expect(asked(a)).toBe(2);
        // 恢復之後收過成交，切走再切回來會換新的 revision 重抓；這次剛好又斷線
        act(() => emitTick({ code: a, date: '2026-09-25', time: '10:00:45', close: 1021, volume: 1, total_volume: 5000, price_chg: 0 } as any));
        act(() => r.update(el(b)));
        await wait(1000);
        fetchKbars.mockImplementationOnce(lost);
        act(() => r.update(el(a)));
        await wait(10_000);
        expect(asked(a)).toBe(4);
        expect(drawn()).toBeGreaterThan(0);
        await wait(600_000);
        expect(asked(a)).toBe(4);
    });
    it('a closed panel asks nothing more', async () => {
        const r = mount(el(a));
        await wait(1000);
        act(() => r.unmount());
        mounted.length = 0;
        fetchHealth.mockResolvedValue(up);
        await wait(60_000);
        expect(asked(a)).toBe(1);
    });
});

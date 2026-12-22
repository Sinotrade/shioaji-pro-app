// #650 每日行情流量用完時，查詢回空的結果、沒有錯誤：畫面不能說「沒有成交」，
// 也不能用空的結果蓋掉已經畫好的資料；08:00 重置後要自己再查一次。
// 假的伺服器：歷史查詢回空，流量端點分別回「用完」「還有」「查不到」。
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
const m = vi.hoisted(() => ({ usage: vi.fn(), kbars: vi.fn(), ticks: vi.fn(), scanner: vi.fn(), notify: vi.fn(), base: 'http://fixture' }));
vi.mock('../lib/runtime', async (orig) => ({ ...(await orig<object>()), getApiBase: () => m.base }));
vi.mock('../lib/trade', () => ({ notify: m.notify, placeQuickOrder: async () => {} }));
vi.mock('../lib/api', async (orig) => ({
    ...(await orig<object>()),
    apiGet: (path: string) => path === '/api/v1/auth/usage' ? m.usage() : Promise.reject(new Error(`unexpected ${path}`)),
}));
vi.mock('../lib/shioaji', () => ({
    cancelOrder: async () => {}, updateOrderPrice: async () => {}, fetchHealth: async () => ({ status: 'healthy', session_recovering: false }),
    fetchKbars: (...a: unknown[]) => m.kbars(...a), fetchHistoryTicks: () => m.ticks(), fetchLastTicks: () => m.ticks(), fetchScanner: () => m.scanner(),
}));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => () => {} }));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));

import { CandleChart } from './candle-chart';
import { IntradayChart } from './intraday-chart';
import { ScannerPanel } from './scanner-panel';
import { TickTape } from './tick-tape';
import { VolProfile } from './vol-profile';
import { resetChartHistoryCacheForTest } from '../lib/chart-history';

const USED = '今日行情流量已用完，08:00 恢復；即時行情不受影響';
const UNKNOWN = '無法確認';
const usage = (remaining: number) => ({ connections: 1, bytes: 2_147_483_648 - remaining, limit_bytes: 2_147_483_648, remaining_bytes: remaining });
const used = () => Promise.resolve(usage(0));
const left = () => Promise.resolve(usage(1_000_000_000));
const unavailable = () => Promise.reject(new Error('503'));
const DATA = kbars([['2026-09-24T09:01:00', '2026-09-24T13:30:00', () => 1010], ['2026-09-25T09:01:00', '2026-09-25T10:00:00', () => 1020]]);
const EMPTY = kbars([]);
const NO_TICKS = { datetime: [], close: [], volume: [], tick_type: [], bid_price: [], ask_price: [], bid_volume: [], ask_volume: [] };
const stk = (code: string) => ({ code, security_type: 'STK', exchange: 'TSE', target_code: null, name: code, currency: 'TWD', reference: 1000, limit_up: 1100, limit_down: 900 }) as any;
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const mounted: ReactTestRenderer[] = [];
async function mount(el: any) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(el, { createNodeMock: () => ({ clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {}, style: {} }) });
    });
    mounted.push(r);
    await wait(1000);
    return r;
}
const text = (r: ReactTestRenderer) => JSON.stringify(r.toJSON());

let n = 0;
let code = '';
beforeEach(() => {
    code = `Q${++n}`;
    m.base = `http://fixture-${n}`;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.useFakeTimers({ now: new Date('2026-09-25T02:00:30Z') }); // 台北 10:00:30
    created.length = 0;
    m.usage.mockReset().mockImplementation(used);
    m.kbars.mockReset().mockResolvedValue(EMPTY);
    m.ticks.mockReset().mockResolvedValue(NO_TICKS);
    m.scanner.mockReset().mockResolvedValue([]);
    m.notify.mockReset();
    resetChartHistoryCacheForTest();
});
afterEach(async () => {
    for (const r of mounted.splice(0)) act(() => r.unmount());
    await vi.advanceTimersByTimeAsync(120_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const candle = () => createElement(CandleChart, { contract: stk(code), interval: '1m', onIntervalChange: () => {} } as any);
const intraday = () => createElement(IntradayChart, { contract: stk(code) } as any);

describe.each([
    ['K 線', candle, '無 K 線資料'],
    ['走勢', intraday, '本時段尚無成交資料'],
    ['成交明細', () => createElement(TickTape, { contract: stk(code) }), '今日尚無成交'],
    ['分價量', () => createElement(VolProfile, { contract: stk(code) }), '今日尚無成交資料'],
    ['排行', () => createElement(ScannerPanel, { onPick: () => {} }), '目前沒有符合條件的排行資料'],
])('%s 查到空的結果 (#650)', (_name, el, none) => {
    it('流量用完：說明流量用完，不說沒有資料', async () => {
        const t = text(await mount(el()));
        expect(t).toContain(USED);
        expect(t).not.toContain(none);
    });
    it('流量還有：照舊說沒有資料', async () => {
        m.usage.mockImplementation(left);
        const t = text(await mount(el()));
        expect(t).toContain(none);
        expect(t).not.toContain(USED);
    });
    it('流量查不到：說無法確認，不說沒有資料', async () => {
        m.usage.mockImplementation(unavailable);
        const t = text(await mount(el()));
        expect(t).toContain(UNKNOWN);
        expect(t).not.toContain(none);
    });
});

describe.each([
    ['K 線', candle, 'Candlestick'],
    ['走勢', intraday, 'Baseline'],
])('%s 已有資料時 (#650)', (_name, el, kind) => {
    const drawn = () => (created.filter((c) => c.kind === kind).at(-1)!.last as any[]).filter(p => p.close !== undefined || p.value !== undefined).length;
    const refresh = async (r: ReactTestRenderer) => {
        act(() => r.root.findAll(x => x.props.label === '更新歷史' && typeof x.props.onClick === 'function')[0]!.props.onClick());
        await wait(1000);
    };
    it('手動更新拿到空的結果，不蓋掉已畫的資料並告知', async () => {
        m.kbars.mockResolvedValue(DATA);
        const r = await mount(el());
        const before = drawn();
        expect(before).toBeGreaterThan(50);
        m.kbars.mockResolvedValue(EMPTY);
        await refresh(r);
        expect(drawn()).toBeGreaterThanOrEqual(before);
        expect(text(r)).not.toContain(USED);
        await vi.waitFor(() => expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining(USED) })));
    });
    it('更新前的即時成交也留著', async () => {
        m.kbars.mockResolvedValue(DATA);
        const r = await mount(el());
        act(() => emitTick({ code, date: '2026-09-25', time: '10:01:10', close: 1033, volume: 2, total_volume: 5000, price_chg: 0 } as any));
        await wait(1000);
        m.kbars.mockResolvedValue(EMPTY);
        await refresh(r);
        act(() => emitTick({ code, date: '2026-09-25', time: '10:03:10', close: 1034, volume: 1, total_volume: 5001, price_chg: 0 } as any));
        await refresh(r);
        const values = (created.filter((c) => c.kind === kind).at(-1)!.last as any[]).map(p => p.close ?? p.value);
        expect(values).toContain(1033);
    });
    it('空的圖在 08:00 重置後自己查一次，之前不重查', async () => {
        await mount(el());
        const asked = m.kbars.mock.calls.length;
        await wait(3600_000);
        expect(m.kbars.mock.calls.length).toBe(asked);
        m.kbars.mockResolvedValue(DATA);
        m.usage.mockImplementation(left);
        await wait(Date.parse('2026-09-26T00:03:00Z') - Date.now());
        expect(drawn()).toBeGreaterThan(0);
        const after = m.kbars.mock.calls.length;
        await wait(600_000);
        expect(m.kbars.mock.calls.length).toBe(after);
    });
});

it('排行手動更新拿到空的結果，保留原本的排行 (#650)', async () => {
    m.scanner.mockResolvedValue([{ code: '2330', name: '台積電', close: 1000, change_price: 10, total_volume: 1, total_amount: 1 }]);
    m.usage.mockImplementation(left);
    const r = await mount(createElement(ScannerPanel, { onPick: () => {} }));
    expect(text(r)).toContain('2330');
    m.scanner.mockResolvedValue([]);
    m.usage.mockImplementation(used);
    await wait(61_000);
    act(() => r.root.findAll(x => x.props.label === '更新排行' && typeof x.props.onClick === 'function')[0]!.props.onClick());
    await wait(1000);
    expect(text(r)).toContain('2330');
});

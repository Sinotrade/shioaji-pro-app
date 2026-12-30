// 更新歷史時逾時、連不上或伺服器 5xx：這次沒查到不代表沒有資料，已經畫好的圖要留著並告知。
// 4xx（權限、參數）照舊清掉；換商品、換週期後失敗，不能留著上一組的圖。
// 假的伺服器：歷史查詢照指定的方式失敗（替身和 quota-empty.test.tsx 相同）。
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
const m = vi.hoisted(() => ({ kbars: vi.fn(), notify: vi.fn(), base: 'http://fixture' }));
vi.mock('../lib/runtime', async (orig) => ({ ...(await orig<object>()), getApiBase: () => m.base }));
vi.mock('../lib/trade', () => ({ notify: m.notify, placeQuickOrder: async () => {} }));
// 流量還有：查詢失敗和流量無關
vi.mock('../lib/api', async (orig) => ({
    ...(await orig<object>()),
    apiGet: (path: string) => path === '/api/v1/auth/usage'
        ? Promise.resolve({ connections: 1, bytes: 1_147_483_648, limit_bytes: 2_147_483_648, remaining_bytes: 1_000_000_000 })
        : Promise.reject(new Error(`unexpected ${path}`)),
}));
vi.mock('../lib/shioaji', () => ({
    cancelOrder: async () => {}, updateOrderPrice: async () => {}, fetchHealth: async () => ({ status: 'healthy', session_recovering: false }),
    fetchKbars: (...a: unknown[]) => m.kbars(...a),
}));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => () => {} }));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));

import { CandleChart } from './candle-chart';
import { IntradayChart } from './intraday-chart';
import { resetChartHistoryCacheForTest } from '../lib/chart-history';

const DATA = kbars([['2026-09-24T09:01:00', '2026-09-24T13:30:00', () => 1010], ['2026-09-25T09:01:00', '2026-09-25T10:00:00', () => 1020]]);
const stk = (code: string) => ({ code, security_type: 'STK', exchange: 'TSE', target_code: null, name: code, currency: 'TWD', reference: 1000, limit_up: 1100, limit_down: 900 }) as any;
const http = (status: number, text: string) => Object.assign(new Error(`${status} ${text}`), { status });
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
const refresh = async (r: ReactTestRenderer) => {
    act(() => r.root.findAll(x => x.props.label === '更新歷史' && typeof x.props.onClick === 'function')[0]!.props.onClick());
    await wait(1000);
};

let n = 0;
let code = '';
beforeEach(() => {
    code = `F${++n}`;
    m.base = `http://fixture-${n}`;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.useFakeTimers({ now: new Date('2026-09-25T02:00:30Z') }); // 台北 10:00:30
    created.length = 0;
    m.kbars.mockReset().mockResolvedValue(DATA);
    m.notify.mockReset();
    resetChartHistoryCacheForTest();
});
afterEach(async () => {
    for (const r of mounted.splice(0)) act(() => r.unmount());
    await vi.advanceTimersByTimeAsync(120_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const candle = (c = code, interval = '1m') => createElement(CandleChart, { contract: stk(c), interval, onIntervalChange: () => {} } as any);
const intraday = (c = code) => createElement(IntradayChart, { contract: stk(c) } as any);

describe.each([
    ['K 線', candle, 'Candlestick', 'K 線歷史沒有更新，保留原本的資料'],
    ['走勢', intraday, 'Baseline', '走勢歷史沒有更新，保留原本的資料'],
])('%s 已有資料時更新歷史失敗', (_name, el, kind, title) => {
    const points = () => (created.filter((c) => c.kind === kind).at(-1)!.last as any[]).filter(p => p.close !== undefined || p.value !== undefined);
    const drawn = () => points().length;

    it.each([
        ['伺服器 500', () => http(500, 'Internal Server Error')],
        ['伺服器 503', () => http(503, 'Service Unavailable')],
        ['逾時', () => new DOMException('aborted', 'AbortError')],
        ['連不上', () => new TypeError('Failed to fetch')],
    ])('%s：保留已畫的資料並告知', async (_why, error) => {
        const r = await mount(el());
        const before = drawn();
        expect(before).toBeGreaterThan(50);
        m.kbars.mockRejectedValue(error());
        await refresh(r);
        expect(drawn()).toBeGreaterThanOrEqual(before);
        await vi.waitFor(() => expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'err', title, body: expect.stringContaining('更新歷史') })));
    });

    it('失敗前的即時成交也留著', async () => {
        const r = await mount(el());
        act(() => emitTick({ code, date: '2026-09-25', time: '10:01:10', close: 1033, volume: 2, total_volume: 5000, price_chg: 0 } as any));
        await wait(1000);
        m.kbars.mockRejectedValue(http(500, 'Internal Server Error'));
        await refresh(r);
        expect(points().map(p => p.close ?? p.value)).toContain(1033);
    });

    it('歷史從沒查到、圖上只有即時成交：更新又失敗時也留著', async () => {
        m.kbars.mockRejectedValue(http(500, 'Internal Server Error'));
        const r = await mount(el());
        expect(drawn()).toBe(0);
        act(() => emitTick({ code, date: '2026-09-25', time: '10:01:10', close: 1033, volume: 2, total_volume: 5000, price_chg: 0 } as any));
        await wait(1000);
        await refresh(r);
        expect(points().map(p => p.close ?? p.value)).toContain(1033);
        await vi.waitFor(() => expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'err', title })));
    });

    it.each([
        ['403', () => http(403, 'Forbidden')],
        ['400', () => http(400, 'Bad Request')],
    ])('%s：照舊清掉，不說保留', async (_why, error) => {
        const r = await mount(el());
        expect(drawn()).toBeGreaterThan(50);
        m.kbars.mockRejectedValue(error());
        await refresh(r);
        expect(drawn()).toBe(0);
        await wait(1000);
        expect(m.notify).not.toHaveBeenCalled();
    });

    it('換商品後查詢失敗：不留上一檔的圖', async () => {
        const r = await mount(el());
        expect(drawn()).toBeGreaterThan(50);
        m.kbars.mockRejectedValue(http(500, 'Internal Server Error'));
        act(() => r.update(el(`${code}B`)));
        await wait(1000);
        expect(drawn()).toBe(0);
        expect(m.notify).not.toHaveBeenCalled();
        expect(text(r)).toContain('無法取得');
    });
});

it('K 線換週期後查詢失敗：不留上一個週期的 K 棒', async () => {
    const points = () => (created.filter((c) => c.kind === 'Candlestick').at(-1)!.last as any[]).filter(p => p.close !== undefined);
    const r = await mount(candle());
    expect(points().length).toBeGreaterThan(50);
    m.kbars.mockRejectedValue(http(500, 'Internal Server Error'));
    act(() => r.update(candle(code, '5m')));
    await wait(1000);
    expect(points().length).toBe(0);
    expect(m.notify).not.toHaveBeenCalled();
});

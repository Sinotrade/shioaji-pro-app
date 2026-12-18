// 週／月線分段載入與收藏選單
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { created, kbars, rangeHandlers } from './chart-session.test-harness';

vi.hoisted(() => {
    const ls = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
    (globalThis as any).localStorage = ls;
    (globalThis as any).window = Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { search: '', href: 'http://x/' } });
    (globalThis as any).document = { addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, getContext: () => null }), body: {} };
});
vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/trade', () => ({ notify: () => {}, placeQuickOrder: async () => {} }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: async () => {}, updateOrderPrice: async () => {} }));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));
const fetchMock = vi.fn();
vi.mock('../lib/chart-history', () => ({
    fetchChartHistory: (...a: unknown[]) => fetchMock(...a),
    nextChartHistoryRevision: () => Math.random(),
}));

import { AsyncStatus } from './async-status';
import { CandleChart } from './candle-chart';
import { dateStrOffset } from '../lib/utils/kbars';

const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } as any;
const flush = async () => {
    for (let i = 0; i < 40; i++) await act(async () => {});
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
const status = (r: ReactTestRenderer) => r.root.findAll((n) => n.props['data-testid'] === 'kbar-backfill').map((n) => n.findByType(AsyncStatus).props.text);
const buttons = (r: ReactTestRenderer) => r.root.findAll((n) => n.type === 'button');
const candles = () => JSON.stringify(created);
const DATA = (close: number) => kbars([['2026-09-25T09:00:00', '2026-09-25T09:05:00', () => close]]);

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-25T20:00:00+08:00'));
    created.length = 0;
    rangeHandlers.length = 0;
    fetchMock.mockReset();
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// 模擬往左拖到最舊的 K 棒附近
const dragLeft = async () => {
    act(() => rangeHandlers.at(-1)!({ from: 0, to: 10 }));
    await flush();
};
const ranges = () => fetchMock.mock.calls.map((c) => [c[1], c[2]]);
const days = (...pairs: [number, number][]) => pairs.map(([from, to]) => [dateStrOffset(from), dateStrOffset(to)]);
// 每段回一根落在該段起始日的 K 棒
const perRange = () => fetchMock.mockImplementation((_c: unknown, start: string) => Promise.resolve(kbars([[`${start}T09:00:00`, `${start}T09:05:00`, () => 100]])));
const fut = { code: 'TXFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: null } as any;
const capped = (r: ReactTestRenderer) => r.root.findAll((n) => n.type === 'span' && n.children.join('') === '僅載入近一年').length;

describe('週／月線分段載入', () => {
    const YEAR: [number, number][] = [[90, 3], [2, 0], [180, 91], [270, 181], [360, 271], [365, 361]];

    it('週線：往左拖才抓下一段，超過一年仍繼續抓', async () => {
        perRange();
        const r = mount({ contract: { ...stk }, interval: '1W', onIntervalChange: () => {} });
        await flush();
        expect(ranges()).toEqual(days([90, 3], [2, 0]));
        // 拖一次補兩段（約 180 天）
        await dragLeft();
        expect(ranges()).toEqual(days(...YEAR.slice(0, 4)));
        for (let i = 0; i < 8; i++) await dragLeft();
        expect(ranges().slice(0, 6)).toEqual(days(...YEAR));
        expect(ranges().length).toBeGreaterThan(YEAR.length);
        expect(status(r)).toEqual([]);
        expect(capped(r)).toBe(0);
    });

    it('台股股票月線抓到伺服器沒有資料為止；一年內的分段和週線相同', async () => {
        // 伺服器只有最近 8 年
        const oldest = dateStrOffset(2920);
        fetchMock.mockImplementation((_c: unknown, start: string, end: string) =>
            Promise.resolve(end < oldest ? kbars([]) : kbars([[`${start}T09:00:00`, `${start}T09:05:00`, () => 100]])));
        const r = mount({ contract: { ...stk }, interval: '1M', onIntervalChange: () => {} });
        await flush();
        for (let i = 0; i < 60; i++) await dragLeft();
        expect(ranges().slice(0, 6)).toEqual(days(...YEAR));
        expect(ranges()[6]).toEqual(days([455, 366])[0]);
        // 早於 1825 天仍繼續抓，連續 3 段空的就停
        const empty = ranges().filter(([, end]) => end! < oldest);
        expect(empty).toHaveLength(3);
        expect(fetchMock.mock.calls.at(-1)![2] < oldest).toBe(true);
        expect(r.root.findAll((x) => x.type === 'span' && x.children.join('').startsWith('資料起自'))).toHaveLength(1);
    });

    it.each([
        ['指數', { code: '001', security_type: 'IND', exchange: 'TSE', target_code: null }],
        ['權證', { code: '030001', security_type: 'STK', exchange: 'TSE', target_code: null }],
        ['美股', { code: 'AAPL', security_type: 'STK', exchange: 'US', region: 'US', target_code: null }],
    ])('%s月線不限三年', async (_name, contract) => {
        perRange();
        mount({ contract, interval: '1M', onIntervalChange: () => {} });
        await flush();
        for (let i = 0; i < 20; i++) await dragLeft();
        expect(ranges().at(-1)![0] < dateStrOffset(1095)).toBe(true);
    });

    it('連續三段空資料就停止，標出資料起始日', async () => {
        let n = 0;
        // 最近兩段的兩個請求有資料，之後都是空的
        fetchMock.mockImplementation(() => Promise.resolve(++n <= 2 ? DATA(100) : kbars([])));
        const r = mount({ contract: { ...stk }, interval: '1M', onIntervalChange: () => {} });
        await flush();
        await dragLeft();
        await dragLeft();
        expect(fetchMock.mock.calls.length).toBe(5);
        expect(r.root.findAll((x) => x.type === 'span' && x.children.join('').startsWith('資料起自')).map((x) => x.children.join(''))).toEqual(['資料起自 2026-09-25']);
    });

    it('upstream returned no 之後不再送更早的段落', async () => {
        perRange();
        mount({ contract: { ...stk }, interval: '1M', onIntervalChange: () => {} });
        await flush();
        const before = fetchMock.mock.calls.length;
        fetchMock.mockImplementation(() => Promise.reject(new Error('500 upstream returned no data')));
        for (let i = 0; i < 5; i++) await dragLeft();
        expect(fetchMock.mock.calls.length).toBe(before + 1);
    });

    it('期貨月線超過一年仍繼續抓，不標示上限', async () => {
        perRange();
        const r = mount({ contract: fut, interval: '1M', onIntervalChange: () => {} });
        await flush();
        for (let i = 0; i < 8; i++) await dragLeft();
        expect(ranges().slice(0, 6)).toEqual(days(...YEAR));
        expect(ranges().length).toBeGreaterThan(YEAR.length);
        expect(capped(r)).toBe(0);
    });

    it('載入中顯示狀態；切換週期後舊請求不再蓋圖', async () => {
        let release!: (k: unknown) => void;
        fetchMock.mockResolvedValueOnce(DATA(100)).mockResolvedValueOnce(DATA(100))
            .mockImplementationOnce(() => new Promise((done) => { release = done; }))
            .mockResolvedValue(DATA(200));
        const r = mount({ contract: { ...stk }, interval: '1W', onIntervalChange: () => {} });
        await flush();
        await dragLeft();
        expect(status(r)).toEqual(['載入較早資料中…']);
        act(() => r.update(createElement(CandleChart, { contract: { ...stk }, interval: '5m', onIntervalChange: () => {} } as any)));
        await flush();
        const drawn = candles();
        await act(async () => release(kbars([['2026-05-04T09:00:00', '2026-05-04T09:05:00', () => 999]])));
        await flush();
        expect(candles()).toBe(drawn);
        expect(status(r)).toEqual([]);
    });

    it('較早段落失敗時提示', async () => {
        fetchMock.mockResolvedValueOnce(DATA(100)).mockResolvedValueOnce(DATA(100)).mockRejectedValue(new Error('timeout'));
        const r = mount({ contract: { ...stk }, interval: '1W', onIntervalChange: () => {} });
        await flush();
        await dragLeft();
        expect(status(r)).toEqual(['較早資料未載入完整，請按更新歷史']);
    });
});

describe('週期選單', () => {
    it('星號只改收藏，不切換週期；點週期才切換', async () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem() {}, key: () => null, length: 0 });
        fetchMock.mockResolvedValue(DATA(100));
        const onChange = vi.fn();
        const r = mount({ contract: { ...stk }, onIntervalChange: onChange });
        await flush();
        const row = () => buttons(r).map((b) => b.children.join('')).filter((s) => /^(\d+分|\dh|D|W|M)$/.test(s));
        expect(row()).toEqual(['1分', '5分', '15分', '1h', 'D']);
        act(() => buttons(r).find((b) => b.props['aria-label'] === 'K 線週期')!.props.onClick());
        act(() => buttons(r).find((b) => b.props['aria-label'] === '收藏 20 分鐘')!.props.onClick());
        expect(row()).toEqual(['1分', '5分', '15分', '20分', '1h', 'D']);
        expect(onChange).not.toHaveBeenCalled();
        act(() => buttons(r).find((b) => b.children.join('') === '2 小時')!.props.onClick());
        expect(onChange).toHaveBeenCalledWith('120m');
    });

    it('目前週期沒收藏時，下拉按鈕的名稱帶出週期', async () => {
        fetchMock.mockResolvedValue(DATA(100));
        const r = mount({ contract: { ...stk }, interval: '3m', onIntervalChange: () => {} });
        await flush();
        expect(buttons(r).some((b) => b.props['aria-label'] === 'K 線週期：3分')).toBe(true);
    });
});

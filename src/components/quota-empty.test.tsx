// #650 每日行情流量用完時，查詢回空的結果、沒有錯誤：畫面不能說「沒有成交」，
// 也不能用空的結果蓋掉已經畫好的資料；流量恢復後要自己再查一次。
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
const m = vi.hoisted(() => ({ usage: vi.fn(), kbars: vi.fn(), ticks: vi.fn(), scanner: vi.fn(), notify: vi.fn(), info: vi.fn(async (code: string) => ({ code, name: code, category: '24', exchange: 'TSE' })), base: 'http://fixture' }));
vi.mock('../lib/runtime', async (orig) => ({ ...(await orig<object>()), getApiBase: () => m.base }));
vi.mock('../lib/trade', () => ({ notify: m.notify, placeQuickOrder: async () => {} }));
vi.mock('../lib/api', async (orig) => ({
    ...(await orig<object>()),
    apiGet: (path: string) => path === '/api/v1/auth/usage' ? m.usage() : Promise.reject(new Error(`unexpected ${path}`)),
}));
vi.mock('../lib/shioaji', () => ({
    cancelOrder: async () => {}, updateOrderPrice: async () => {}, fetchHealth: async () => ({ status: 'healthy', session_recovering: false }),
    fetchKbars: (...a: unknown[]) => m.kbars(...a), fetchHistoryTicks: () => m.ticks(), fetchLastTicks: () => m.ticks(), fetchScanner: (...a: unknown[]) => m.scanner(...a), fetchContractInfo: (code: string) => m.info(code),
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

const USED = '今日 API 查詢流量已用完（含委託、帳務查詢），9/26 08:00 恢復；即時推送不受影響';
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
    it('空的圖在流量恢復後自己查一次，之前不重查', async () => {
        await mount(el());
        const asked = m.kbars.mock.calls.length;
        await wait(3600_000);
        expect(m.kbars.mock.calls.length).toBe(asked);
        m.kbars.mockResolvedValue(DATA);
        m.usage.mockImplementation(left);
        await wait(15 * 60_000);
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

it('複選的三張榜有一張因流量用完回空：說明原因，不拿缺一張的結果當完整的 (#650)', async () => {
    vi.stubGlobal('localStorage', { getItem: (k: string) => k === 'sj-pro-scanner-mode' ? 'multi' : null, setItem() {} });
    const row = (code: string) => ({ code, name: code, close: 110, change_price: 10, total_volume: 9_000_000, total_amount: 9e8 });
    const boards: Record<string, unknown[]> = { ChangePercentRank: [row('1111')], VolumeRank: [row('2222')], AmountRank: [row('3333')] };
    m.scanner.mockImplementation(async (type: string) => boards[type]);
    m.usage.mockImplementation(left);
    const r = await mount(createElement(ScannerPanel, { onPick: () => {} }));
    expect(text(r)).toContain('2222');
    boards.VolumeRank = [];
    m.usage.mockImplementation(used);
    await wait(61_000);
    act(() => r.root.findAll(x => x.props.label === '更新排行' && typeof x.props.onClick === 'function')[0]!.props.onClick());
    await wait(1000);
    expect(text(r)).toContain(USED);
    expect(text(r)).toContain('2222');
});

/** 面板看不看得到由測試控制（捲出畫面） */
function stubOnScreen(visible: boolean) {
    const observers = new Set<{ seen: (entries: unknown[]) => void; targets: Set<unknown> }>();
    const report = (o: { seen: (entries: unknown[]) => void }, target: unknown) => o.seen([{ target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]);
    vi.stubGlobal('IntersectionObserver', class {
        targets = new Set<unknown>();
        constructor(public seen: (entries: unknown[]) => void) { observers.add(this); }
        observe(target: unknown) { this.targets.add(target); report(this, target); }
        unobserve(target: unknown) { this.targets.delete(target); }
        disconnect() { observers.delete(this); }
    });
    return (next: boolean) => act(() => { visible = next; observers.forEach(o => o.targets.forEach(t => report(o, t))); });
}
const rank = (code: string) => ({ code, name: code, close: 110, change_price: 10, total_volume: 1, total_amount: 1 });

it('排行面板捲出畫面就不定時重查，回到畫面立刻補查', async () => {
    m.usage.mockImplementation(left);
    m.scanner.mockResolvedValue([rank('2330')]);
    const setVisible = stubOnScreen(false);
    await mount(createElement(ScannerPanel, { onPick: () => {} }));
    const asked = m.scanner.mock.calls.length;
    await wait(5 * 60_000);
    expect(m.scanner.mock.calls.length).toBe(asked);
    setVisible(true);
    await wait(1000);
    expect(m.scanner.mock.calls.length).toBe(asked + 1);
});

it('排行每次更新名次，只查新進榜股票的產業', async () => {
    m.usage.mockImplementation(left);
    m.scanner.mockResolvedValue([rank('1111'), rank('2222')]);
    m.info.mockClear();
    stubOnScreen(true);
    await mount(createElement(ScannerPanel, { onPick: () => {} }));
    expect(m.info.mock.calls.flat()).toEqual(['1111', '2222']);
    m.scanner.mockResolvedValue([rank('2222'), rank('3333')]);
    await wait(5 * 60_000);
    expect(m.info.mock.calls.flat()).toEqual(['1111', '2222', '3333']);
});

it('排行持續查詢失敗時，重查期間錯誤說明留在原位，列不會上下跳', async () => {
    m.usage.mockImplementation(left);
    m.scanner.mockResolvedValue([rank('2330')]);
    stubOnScreen(true);
    const r = await mount(createElement(ScannerPanel, { onPick: () => {} }));
    m.scanner.mockRejectedValue(new Error('offline'));
    await wait(61_000);
    expect(text(r)).toContain('排行資料無法取得');
    let answer!: () => void;
    const asked = m.scanner.mock.calls.length;
    m.scanner.mockImplementation(() => new Promise((_, reject) => { answer = () => reject(new Error('offline')); }));
    await wait(60_000);
    expect(m.scanner.mock.calls.length).toBe(asked + 1); // 正在重查，還沒回來
    expect(text(r)).toContain('排行資料無法取得');
    expect(text(r)).toContain('2330');
    await act(async () => { answer(); });
    // 換到還沒查過的榜：不能帶著上一張榜的錯誤
    m.scanner.mockImplementation(() => new Promise(() => {}));
    act(() => r.root.findAll(x => x.type === 'button' && x.children[0] === '額')[0]!.props.onClick());
    expect(text(r)).not.toContain('排行資料無法取得');
});

it('排行在流量用完後不再定時重查，恢復後自己查並繼續定時更新 (#650)', async () => {
    // 面板看得到才會定時重查
    vi.stubGlobal('IntersectionObserver', class {
        constructor(private seen: (entries: unknown[]) => void) {}
        observe(target: unknown) { this.seen([{ target, isIntersecting: true, intersectionRatio: 1 }]); }
        unobserve() {}
        disconnect() {}
    });
    const r = await mount(createElement(ScannerPanel, { onPick: () => {} }));
    expect(text(r)).toContain(USED);
    const asked = m.scanner.mock.calls.length;
    await wait(30 * 60_000);
    expect(m.scanner.mock.calls.length).toBe(asked);
    m.scanner.mockResolvedValue([{ code: '2330', name: '台積電', close: 1000, change_price: 10, total_volume: 1, total_amount: 1 }]);
    m.usage.mockImplementation(left);
    await wait(10 * 60_000 + 1000);
    expect(text(r)).toContain('2330');
    const after = m.scanner.mock.calls.length;
    await wait(61_000);
    expect(m.scanner.mock.calls.length).toBe(after + 1);
});

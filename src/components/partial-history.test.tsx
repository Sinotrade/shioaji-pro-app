// #650 查詢被限流或流量用完時，本機伺服器只回得到存過的那幾天，沒有錯誤：
// K 線停在上週六、只多一根即時的，畫面沒有說明，也不會自己再查。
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
const m = vi.hoisted(() => ({ usage: vi.fn(), kbars: vi.fn(), notify: vi.fn(), base: '', quote: undefined as any, listeners: new Set<() => void>() }));
vi.mock('../lib/runtime', async (orig) => ({ ...(await orig<object>()), getApiBase: () => m.base }));
vi.mock('../lib/trade', () => ({ notify: m.notify, placeQuickOrder: async () => {} }));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<object>()), apiGet: () => m.usage() }));
vi.mock('../lib/shioaji', () => ({
    cancelOrder: async () => {}, updateOrderPrice: async () => {}, fetchHealth: async () => ({ status: 'healthy' }), fetchKbars: (...a: unknown[]) => m.kbars(...a),
}));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
vi.mock('../hooks/use-stream', async () => {
    const React = await import('react');
    return { useQuote: () => React.useSyncExternalStore((l: () => void) => { m.listeners.add(l); return () => { m.listeners.delete(l); }; }, () => m.quote) };
});

import { CandleChart } from './candle-chart';
import { resetChartHistoryCacheForTest } from '../lib/chart-history';

const PARTIAL = '部分歷史沒有查到，請更新歷史';
const USED = '今日 API 查詢流量已用完（含委託、帳務查詢），12/23 08:00 恢復；即時推送不受影響';
const usage = (remaining: number) => async () => ({ connections: 1, bytes: 1000 - remaining, limit_bytes: 1000, remaining_bytes: remaining });
const future = (code = 'MXFR1') => ({ code, security_type: 'FUT', exchange: 'TAIFEX', target_code: 'MXFA7' }) as any;
const stock = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } as any;
const OLD = ['2026-12-18T15:00:00', '2026-12-19T05:00:00', () => 39000] as [string, string, () => number];
const old = kbars([OLD]);
const full = kbars([OLD, ['2026-12-21T08:45:00', '2026-12-21T13:45:00', () => 38900], ['2026-12-22T15:00:00', '2026-12-22T20:43:00', () => 38400]]);
// act 結束時 React 才更新畫面：長的等待分段走，和真的時間一樣
const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= 10_000) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(left, 10_000)); });
};
const mounted: ReactTestRenderer[] = [];
const element = (contract: any, interval = '5m') => createElement(CandleChart, { contract, interval, onIntervalChange: () => {} } as any);
async function mount(...contracts: any[]) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement('div', null, contracts.map((c, key) => createElement('div', { key }, element(c)))), { createNodeMock: () => ({ clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {}, style: {} }) });
    });
    mounted.push(r);
    await wait(1000);
    return r;
}
let seq = 0;
async function trade(code: string, date: string, time: string, close: number, volume: number, total: number) {
    m.quote = { tick: { code, date, time, close, volume, total_volume: total }, seq: ++seq, lastDir: 0, flashSeq: 0 };
    act(() => { emitTick(m.quote.tick); m.listeners.forEach(l => l()); });
    await wait(200);
}
const text = (r: ReactTestRenderer) => JSON.stringify(r.toJSON());
const days = () => {
    const series = created.filter(c => c.kind === 'Candlestick').at(-1)!;
    const times = [...(series.setData.mock.calls.at(-1)![0] as any[]), ...series.update.mock.calls.map(c => c[0] as any)].map(b => new Date(b.time * 1000).toISOString().slice(5, 10));
    return [...new Set(times)];
};
let n = 0;
beforeEach(() => {
    m.base = `http://partial-${++n}`;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.useFakeTimers({ now: new Date('2026-12-22T20:43:50+08:00') });
    created.length = 0;
    m.quote = undefined;
    m.usage.mockReset().mockImplementation(usage(500));
    m.kbars.mockReset().mockResolvedValue(old);
    m.notify.mockReset();
    resetChartHistoryCacheForTest();
});
afterEach(async () => {
    for (const r of mounted.splice(0)) act(() => r.unmount());
    await vi.advanceTimersByTimeAsync(120_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('K 線只有前幾天的歷史 (#650)', () => {
    const live = () => trade('MXFR1', '2026-12-22', '20:43:55', 38358, 4, 41502);

    it('客戶的畫面：有即時成交、21 日與 22 日沒有查到 → 過一下自己再查，補上缺的', async () => {
        const r = await mount(future());
        await live();
        expect(days()).toEqual(['12-18', '12-19', '12-22']);
        expect(text(r)).not.toContain(PARTIAL);
        m.kbars.mockResolvedValue(full);
        await wait(80_000);
        expect(days()).toEqual(['12-18', '12-19', '12-21', '12-22']);
        expect(text(r)).not.toContain(PARTIAL);
        const asked = m.kbars.mock.calls.length;
        await wait(900_000);
        expect(m.kbars).toHaveBeenCalledTimes(asked);
    });
    it('一直沒有查到：再查一次就停下來說明；即時畫的 K 棒留著', async () => {
        const r = await mount(future());
        await live();
        const before = m.kbars.mock.calls.length;
        await wait(3600_000);
        expect(m.kbars.mock.calls.length - before).toBe(1);
        expect(text(r)).toContain(PARTIAL);
        expect(days()).toEqual(['12-18', '12-19', '12-22']);
        expect(m.notify).not.toHaveBeenCalled();
        // 使用者更新成功：說明消失
        m.kbars.mockResolvedValue(full);
        const button = r.root.findAll(x => x.props.label === '更新歷史')[0]!;
        act(() => button.props.onClick());
        await wait(1000);
        expect(text(r)).not.toContain(PARTIAL);
    });
    it('重查時出錯：原本的圖留著，說明沒有查到', async () => {
        const r = await mount(future());
        await live();
        m.kbars.mockRejectedValue(new Error('500'));
        await wait(80_000);
        expect(days()).toEqual(['12-18', '12-19', '12-22']);
        expect(text(r)).toContain(PARTIAL);
        const asked = m.kbars.mock.calls.length;
        await wait(900_000);
        expect(m.kbars).toHaveBeenCalledTimes(asked);
    });
    it('流量用完：說明流量用完，不重查；流量恢復後查一次', async () => {
        m.usage.mockImplementation(usage(0));
        const r = await mount(future());
        await live();
        expect(text(r)).toContain(USED);
        const before = m.kbars.mock.calls.length;
        await trade('MXFR1', '2026-12-22', '20:59:55', 38360, 1, 41600);
        await wait(3600_000);
        expect(m.kbars).toHaveBeenCalledTimes(before);
        m.usage.mockImplementation(usage(1000));
        m.kbars.mockResolvedValue(full);
        await wait(15 * 60_000);
        expect(m.kbars.mock.calls.length).toBeGreaterThan(before);
        expect(text(r)).not.toContain(USED);
    });
    it('收盤後的股票沒有即時成交：流量用完也要說明', async () => {
        m.usage.mockImplementation(usage(0));
        m.kbars.mockResolvedValue(kbars([['2026-12-18T09:00:00', '2026-12-18T13:30:00', () => 1500]]));
        expect(text(await mount(stock))).toContain(USED);
    });
    it('流量恢復後重查成功，今天本來就沒有新的：流量用完的說明消失', async () => {
        const friday = kbars([['2026-12-18T09:00:00', '2026-12-18T13:30:00', () => 1500]]);
        m.usage.mockImplementation(usage(0));
        m.kbars.mockResolvedValue(friday);
        const r = await mount(stock);
        expect(text(r)).toContain(USED);
        m.usage.mockImplementation(usage(1000));
        await wait(12 * 60_000);
        expect(text(r)).not.toContain('流量已用完');
    });
    it('換商品或關閉面板就不再查', async () => {
        const r = await mount(future());
        await live();
        m.quote = undefined;
        act(() => r.update(createElement('div', null, [createElement('div', { key: 0 }, element(stock))])));
        await wait(1000);
        const futures = () => m.kbars.mock.calls.filter(c => (c[0] as any).code === 'MXFR1').length;
        const before = futures();
        await wait(900_000);
        expect(futures()).toBe(before);
        act(() => r.unmount());
        mounted.length = 0;
        const all = m.kbars.mock.calls.length;
        await wait(900_000);
        expect(m.kbars).toHaveBeenCalledTimes(all);
    });
    it('同一商品的多張圖共用一次重查', async () => {
        await mount(future(), future(), future());
        await live();
        const before = m.kbars.mock.calls.length;
        await wait(80_000);
        expect(m.kbars.mock.calls.length - before).toBe(1);
    });
});

describe('歷史真的到那裡為止：不重查、不說沒有查到 (#650)', () => {
    const quiet = async (contract: any, answer: any, tick: () => Promise<void>) => {
        m.kbars.mockResolvedValue(answer);
        const r = await mount(contract);
        await tick();
        const before = m.kbars.mock.calls.length;
        await wait(3600_000);
        expect(m.kbars).toHaveBeenCalledTimes(before);
        expect(text(r)).not.toContain(PARTIAL);
        expect(text(r)).not.toContain(USED);
    };
    it('冷門商品：這是這一盤的第一筆成交', () =>
        quiet(future('QFFA7'), old, () => trade('QFFA7', '2026-12-22', '20:43:55', 100, 2, 2)));
    it('連假後開盤的第一筆', async () => {
        vi.setSystemTime(new Date('2027-01-04T09:00:05+08:00'));
        await quiet(stock, kbars([['2026-12-31T09:00:00', '2026-12-31T13:30:00', () => 1500]]), () => trade('2330', '2027-01-04', '09:00:03', 1500, 900, 900));
    });
    it('休市的平日：沒有成交', async () => {
        vi.setSystemTime(new Date('2027-01-01T10:00:00+08:00'));
        await quiet(stock, kbars([['2026-12-31T09:00:00', '2026-12-31T13:30:00', () => 1500]]), async () => {});
    });
    it('當天上市：只有今天的歷史', async () => {
        vi.setSystemTime(new Date('2026-12-22T10:00:05+08:00'));
        await quiet(stock, kbars([['2026-12-22T09:00:00', '2026-12-22T09:59:00', () => 50]]), () => trade('2330', '2026-12-22', '10:00:03', 50, 3, 5000));
    });
    it('當天上市的第一筆成交、還沒有歷史', async () => {
        vi.setSystemTime(new Date('2026-12-22T09:00:05+08:00'));
        await quiet(stock, kbars([]), () => trade('2330', '2026-12-22', '09:00:03', 50, 3, 3));
    });
    const before = kbars([['2026-12-21T09:00:00', '2026-12-21T13:30:00', () => 1500]]);
    it.each([['開盤前就開著', '08:50:00'], ['剛開盤時打開', '09:00:40']])('%s的圖：過了寬限也不多查一次', async (_n, time) => {
        vi.setSystemTime(new Date(`2026-12-22T${time}+08:00`));
        await quiet(stock, before, async () => {
            for (const [at, total] of [['09:00:45', 5000], ['09:04:00', 9000], ['09:06:00', 12000], ['09:20:00', 20000]] as const) {
                vi.setSystemTime(new Date(`2026-12-22T${at}+08:00`));
                await trade('2330', '2026-12-22', at, 1500, 3, total);
            }
        });
    });
    it('開盤前打開、整段都空、流量也查不到：過了寬限再查一次', async () => {
        vi.setSystemTime(new Date('2026-12-22T08:50:00+08:00'));
        m.kbars.mockResolvedValue(kbars([]));
        m.usage.mockRejectedValue(new Error('503'));
        await mount(stock);
        m.usage.mockImplementation(usage(500));
        const asked = m.kbars.mock.calls.length;
        vi.setSystemTime(new Date('2026-12-22T09:06:00+08:00'));
        await trade('2330', '2026-12-22', '09:06:00', 1500, 3, 12000);
        await wait(3600_000);
        expect(m.kbars.mock.calls.length - asked).toBe(1);
    });
    it('剛開盤時打開、之後流量用完：過了寬限說明', async () => {
        vi.setSystemTime(new Date('2026-12-22T09:00:40+08:00'));
        m.kbars.mockResolvedValue(before);
        const r = await mount(stock);
        m.usage.mockImplementation(usage(-5));
        await trade('2330', '2026-12-22', '09:00:45', 1500, 3, 5000);
        expect(text(r)).not.toContain(USED);
        vi.setSystemTime(new Date('2026-12-22T09:06:00+08:00'));
        await trade('2330', '2026-12-22', '09:06:00', 1500, 3, 12000);
        expect(text(r)).toContain(USED);
    });
});

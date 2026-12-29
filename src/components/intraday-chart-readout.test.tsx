// 當日走勢標題列的讀值：放不下時整項收起（樣式見 intraday-chart.css.test.ts）。
// 這裡看元件這一側：漲跌幅自成一項、滑過時把收起的項目交給 title。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { created, kbars } from './chart-session.test-harness';

vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));
const fetchMock = vi.fn();
vi.mock('../lib/chart-history', () => ({
    fetchChartHistory: (...a: unknown[]) => fetchMock(...a),
    nextChartHistoryRevision: () => 1,
}));
vi.mock('../lib/shioaji', async (orig) => ({ ...(await orig<object>()), fetchSnapshots: async () => [] }));
const syncTitle = vi.fn();
vi.mock('../lib/collapsed-readout', () => ({ syncCollapsedTitle: (el: unknown) => syncTitle(el) }));

import { IntradayChart } from './intraday-chart';
import * as styles from './intraday-chart.css';

const stk = {
    code: '2330',
    security_type: 'STK',
    exchange: 'TSE',
    target_code: '',
    name: '台積電',
    currency: 'TWD',
    limit_up: 1100,
    limit_down: 900,
    reference: 1000,
    day_trade: 'Yes',
    update_date: '',
    category: '24',
    margin_trading_balance: 0,
    short_selling_balance: 0,
} as any;
// 個股期：回顧已收盤的日盤時，漲跌是近似值（≈）並附說明
const stkFut = { ...stk, code: 'CDFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'CDFJ6', underlying_kind: 'S', reference: 22500, limit_up: 22300, limit_down: 20000 };

const mounted: ReactTestRenderer[] = [];
async function mount(props: object) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(IntradayChart, props as any), {
            createNodeMock: () => ({ clientWidth: 500, clientHeight: 300, getBoundingClientRect: () => ({ width: 500, height: 300, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {} }),
        });
    });
    mounted.push(r);
    for (let i = 0; i < 5; i++) await act(async () => {});
    // 讀值在下一個 frame 才更新
    await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    return r;
}
const textOf = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(textOf).join(''));
const readout = (r: ReactTestRenderer) => r.root.find((n) => n.props.className === styles.stats);
const items = (r: ReactTestRenderer) => readout(r).children.filter((c): c is ReactTestInstance => typeof c !== 'string');

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    created.length = 0;
    fetchMock.mockReset();
    syncTitle.mockReset();
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('IntradayChart 標題列讀值', () => {
    it('漲跌幅自成一項接在漲跌後面，放不下時可以只收它、留住漲跌', async () => {
        vi.setSystemTime(new Date('2026-09-25T10:00:30+08:00'));
        fetchMock.mockResolvedValue(kbars([['2026-09-25T09:00:00', '2026-09-25T10:00:00', () => 1010]]));
        const r = await mount({ contract: stk });
        const texts = items(r).map(textOf);
        expect(texts.slice(0, 3)).toEqual(['1,010', '+10.00', ' (+1.00%)']);
        const pct = items(r)[2]!;
        expect(String(pct.props.className).split(' ')).toContain(styles.chgPct);
        // 其餘讀值的順序不變：由右到左收起時是量、高低、均
        expect(texts.slice(3).map((t) => t.slice(0, 1))).toEqual(['均', '高', '量']);
    });

    it('滑過讀值列時，把收起的項目交給 title', async () => {
        vi.setSystemTime(new Date('2026-09-25T10:00:30+08:00'));
        fetchMock.mockResolvedValue(kbars([['2026-09-25T09:00:00', '2026-09-25T10:00:00', () => 1010]]));
        const r = await mount({ contract: stk });
        const row = { nodeName: 'SPAN' };
        act(() => readout(r).props.onMouseMove({ currentTarget: row }));
        expect(syncTitle).toHaveBeenCalledTimes(1);
        expect(syncTitle).toHaveBeenCalledWith(row);
    });

    it('回顧已收盤的時段：漲跌與漲跌幅都帶「近似」的說明', async () => {
        // 週五 20:00 夜盤進行中，鎖在已收盤的日盤
        vi.setSystemTime(new Date('2026-09-25T20:00:30+08:00'));
        fetchMock.mockResolvedValue(kbars([
            ['2026-09-24T08:45:00', '2026-09-24T13:45:00', () => 22400],
            ['2026-09-25T08:45:00', '2026-09-25T13:45:00', () => 22500],
            ['2026-09-25T15:00:00', '2026-09-25T20:00:00', () => 22800],
        ]));
        const r = await mount({ contract: stkFut, sessionMode: 'day', onSessionModeChange: () => {} });
        const explained = items(r).filter((n) => String(n.props.title ?? '').startsWith('回顧已結束的時段'));
        expect(explained.map(textOf)).toEqual(['≈+100.00', ' (+0.45%)']);
    });
});

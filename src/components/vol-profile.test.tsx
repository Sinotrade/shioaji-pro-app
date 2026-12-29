// src/components/vol-profile.test.tsx — 分價量表：歷史還沒回來就收到的即時逐筆只算一次、畫面最多 250ms 重畫一次、
// 少了一段時寫出來、期貨白天只查一次歷史逐筆
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ui', () => import('../ui/test-double'));
import { emitTick } from './chart-session.test-harness';

vi.hoisted(() => {
    (globalThis as any).document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
});
const m = vi.hoisted(() => ({ ticks: vi.fn() }));
vi.mock('../lib/shioaji', () => ({ fetchHistoryTicks: (...a: unknown[]) => m.ticks(...a) }));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => () => {} }));
vi.mock('../lib/quote-quota', () => ({
    checkQuoteQuota: async () => 'left',
    quotaMessage: () => '',
    EmptyAnswerError: class extends Error {},
    useReloadAfterQuotaReset: () => {},
}));
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));

import { VolProfile } from './vol-profile';
import * as styles from './vol-profile.css';

const contract = (code: string, security_type: 'STK' | 'FUT') => ({ code, security_type, exchange: 'TSE', target_code: null, name: code, currency: 'TWD', reference: 1000, limit_up: 1100, limit_down: 900 }) as any;
const hist = (rows: [string, number, number, number][]) => ({
    datetime: rows.map((r) => r[0]), close: rows.map((r) => r[1]), volume: rows.map((r) => r[2]), tick_type: rows.map((r) => r[3]),
    bid_price: [], bid_volume: [], ask_price: [], ask_volume: [],
});
const tick = (code: string, time: string, close: number, volume: number, tick_type: number, total_volume: number) => ({
    code, date: '2026/12/29', time, open: '0', high: '0', low: '0', close: String(close), volume, total_volume, tick_type,
});
const wait = async (ms: number) => {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
};
const textOf = (node: any): string => (typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join(''));
const text = (r: ReactTestRenderer) => textOf(r.toJSON());
/** 每一列的價格與量 */
const rows = (r: ReactTestRenderer) =>
    r.root.findAll((x) => x.type === 'div' && x.props.className === styles.row).map((x) => x.findAll((y) => y.type === 'span').map((y) => y.children.join('')).join(' '));

let view: ReactTestRenderer | null = null;
let n = 0;
let code = '';
async function mount(security: 'STK' | 'FUT' = 'STK') {
    act(() => {
        view = create(createElement(VolProfile, { contract: contract(code, security) }));
    });
    await wait(0);
    return view!;
}

beforeEach(() => {
    code = `V${++n}`;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ now: new Date('2026-12-29T02:00:00Z') }); // 台北 10:00
    m.ticks.mockReset();
});
afterEach(async () => {
    if (view) act(() => view!.unmount());
    view = null;
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('分價量表', () => {
    it('歷史還沒回來時收到的即時逐筆，歷史裡也有的只算一次', async () => {
        let answer!: (v: unknown) => void;
        m.ticks.mockReturnValue(new Promise((ok) => { answer = ok; }));
        const r = await mount();
        // 這兩筆歷史裡也有；第三筆是查詢之後才成交的
        emitTick(tick(code, '09:59:58.000000', 1005, 10, 2, 60));
        emitTick(tick(code, '09:59:59.000000', 1005, 4, 1, 64));
        emitTick(tick(code, '10:00:00.100000', 1010, 6, 1, 70));
        await act(async () => answer(hist([
            ['2026-12-29 09:00:00.000000', 1000, 50, 1],
            ['2026-12-29 09:59:58.000000', 1005, 10, 2],
            ['2026-12-29 09:59:59.000000', 1005, 4, 1],
        ])));
        await wait(300);
        expect(rows(r)).toEqual(['1,010 6', '1,005 14', '1,000 50']);
        expect(text(r)).not.toContain('成交沒收到');
    });

    it('逐筆進來先記著，最多 250ms 重畫一次', async () => {
        m.ticks.mockResolvedValue(hist([['2026-12-29 09:00:00.000000', 1000, 50, 1]]));
        const r = await mount();
        await wait(0);
        emitTick(tick(code, '10:00:01.000000', 1000, 5, 1, 55));
        emitTick(tick(code, '10:00:01.200000', 1000, 5, 1, 60));
        await wait(100);
        expect(rows(r)).toEqual(['1,000 50']);
        await wait(200);
        expect(rows(r)).toEqual(['1,000 60']);
    });

    it('累計量跳得比收到的多：寫出少了多少，按「重新統計」再查一次', async () => {
        m.ticks.mockResolvedValue(hist([['2026-12-29 09:00:00.000000', 1000, 50, 1]]));
        const r = await mount();
        await wait(0);
        emitTick(tick(code, '10:05:00.000000', 1000, 1, 1, 251));
        await wait(300);
        expect(text(r)).toContain('有 200 張成交沒收到');
        const again = r.root.findAll((x) => x.type === 'button' && x.children.join('') === '重新統計');
        expect(again).toHaveLength(1);
        await act(async () => again[0]!.props.onClick());
        await wait(300);
        expect(m.ticks).toHaveBeenCalledTimes(2);
    });

    it('期貨白天只查今天一次（夜盤 15:00 以後才先查下一個交易日）', async () => {
        m.ticks.mockResolvedValue(hist([['2026-12-29 08:45:00.000000', 23000, 3, 1]]));
        await mount('FUT');
        await wait(300);
        expect(m.ticks.mock.calls.map((c) => c[1])).toEqual(['2026-12-29']);
    });
});

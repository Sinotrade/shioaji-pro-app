// Sparkline data: the closes load once, the live price extends the curve one point a
// minute (no kbars polling), and a flat price is not drawn in the up color.
import { createElement, type ComponentProps } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractBase } from '../lib/types/contract';
import { Sparkline } from './sparkline';

const mocks = vi.hoisted(() => ({ kbars: vi.fn(), retry: vi.fn((..._a: unknown[]) => () => {}), usage: vi.fn() }));
vi.mock('../lib/history-retry', () => ({ scheduleRetry: mocks.retry }));
vi.mock('../lib/api', () => ({ apiGet: mocks.usage }));
vi.mock('../lib/shioaji', () => ({ fetchKbars: mocks.kbars }));
vi.mock('../lib/theme-store', () => ({ useThemeSettings: () => ({}), themeKey: () => 'dark' }));
vi.mock('../theme.css', () => ({
    vars: { color: { up: 'var(--up)', down: 'var(--down)', flat: 'var(--flat)', mutedForeground: 'var(--muted)' } },
}));

// the last stroke of the current frame is the price line (the baseline is stroked first)
let line: { points: number; color: string } | null = null;
let points = 0;
const ctx = {
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineJoin: '',
    setTransform() {},
    setLineDash() {},
    clearRect() {
        line = null;
    },
    beginPath() {
        points = 0;
    },
    moveTo() {
        points = 1;
    },
    lineTo() {
        points++;
    },
    stroke() {
        line = { points, color: ctx.strokeStyle };
    },
};

const kbars = (closes: number[], at = '2026-12-04 09:00:00') => ({ datetime: closes.map(() => at), Close: closes });
const contract = (code: string, security_type = 'STK') => ({ code, security_type }) as ContractBase;

// 畫面上看不看得到由測試決定；沒有指定就一律看得到
let onScreen: (code: number, visible: boolean) => void;
let startVisible = true;
const dwell = () => act(async () => { await new Promise((r) => setTimeout(r, 170)); });

describe('Sparkline', () => {
    let renderer: ReactTestRenderer | null = null;
    const createNodeMock = () => ({ clientWidth: 64, width: 0, height: 0, getContext: () => ctx });
    const mount = async (...rows: ComponentProps<typeof Sparkline>[]) => {
        await act(async () => {
            renderer = create(createElement('div', null, rows.map((row, key) => createElement(Sparkline, { key, ...row }))), { createNodeMock });
        });
        await dwell();
    };
    const el = (props: ComponentProps<typeof Sparkline>) => createElement('div', null, [createElement(Sparkline, { key: 0, ...props })]);

    beforeEach(() => {
        line = null;
        mocks.kbars.mockReset();
        mocks.retry.mockClear();
        mocks.usage.mockReset().mockRejectedValue(new Error('503'));
        startVisible = true;
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: new Date('2026-12-04T09:01:00+08:00') });
        vi.stubGlobal('window', { devicePixelRatio: 1 });
        vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} });
        const nodes: unknown[] = [];
        vi.stubGlobal('IntersectionObserver', class {
            constructor(notify: (entries: object[]) => void) {
                onScreen = (i, visible) => notify([{ target: nodes[i], isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]);
            }
            observe(node: unknown) { nodes.push(node); onScreen(nodes.length - 1, startVisible); }
            unobserve() {}
            disconnect() {}
        });
        vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => name }));
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            cb(0);
            return 1;
        });
        vi.stubGlobal('cancelAnimationFrame', () => undefined);
    });
    afterEach(() => {
        act(() => renderer?.unmount());
        renderer = null;
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('loads the closes once and extends the curve from the live price, one point a minute', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        const c = contract('GROW');
        await mount({ contract: c });
        expect(line?.points).toBe(2);

        // a moving price over a full cache TTL: no refetch, the curve grows one close a minute
        for (const v of [12, 13, 14, 15, 16]) {
            act(() => renderer!.update(el({ contract: c, last: v })));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
        }
        expect(mocks.kbars).toHaveBeenCalledTimes(1);
        expect(line?.points).toBe(8);
    });

    it('does not grow while the price stays put (closed market)', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        const c = contract('CLOSED');
        await mount({ contract: c, last: 11 });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
        });
        expect(mocks.kbars).toHaveBeenCalledTimes(1);
        expect(line?.points).toBe(3);

        act(() => renderer!.update(el({ contract: c, last: 12 })));
        expect(line?.points).toBe(2); // 換天的第一筆不畫在昨天的曲線後面
        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
        });
        // 隔天的成交是新的交易日：不接在昨天的曲線後面
        expect(line?.points).toBe(2);

        // traded, then the market closed with the app open: no repeat closes all night
        await act(async () => {
            await vi.advanceTimersByTimeAsync(30 * 60_000);
        });
        expect(line?.points).toBe(2);
    });

    it.each([
        ['2026-12-05 週六', '2026-12-05T10:00:00+08:00', '2026-12-04', '2026-12-06'],
        ['2026-12-06 週日', '2026-12-06T10:00:00+08:00', '2026-12-04', '2026-12-07'],
        ['2026-12-07 週一開盤前', '2026-12-07T08:00:00+08:00', '2026-12-04', '2026-12-08'],
        ['2026-12-08 週二', '2026-12-08T08:00:00+08:00', '2026-12-07', '2026-12-09'],
    ])('%s：從前一個平日查起，一次就有上一個交易日的走勢', async (name, now, start, end) => {
        vi.setSystemTime(new Date(now));
        mocks.kbars.mockResolvedValue(kbars([10, 11, 12], '2026-12-04 13:30:00'));
        await mount({ contract: contract(name) });
        expect(mocks.kbars).toHaveBeenCalledExactlyOnceWith(expect.anything(), start, end);
        expect(line?.points).toBe(3);
    });

    // 重查排進共用的節流（history-retry），這裡直接呼叫它的 run
    const later = async () => { act(() => (mocks.retry.mock.calls.at(-1)![1] as () => void)()); await dwell(); };
    it('查不到時不馬上再查（#650）；過一下只往回多查一次，仍然沒有就留空', async () => {
        mocks.kbars.mockResolvedValueOnce(kbars([])).mockResolvedValueOnce(kbars([10, 11], '2026-11-25 13:30:00'));
        await mount({ contract: contract('HOLIDAY') });
        expect(mocks.kbars).toHaveBeenCalledTimes(1);
        await later();
        expect(mocks.kbars.mock.calls[1]!.slice(1)).toEqual(['2026-11-19', '2026-12-05']);
        expect(line?.points).toBe(2);

        act(() => renderer!.unmount());
        mocks.kbars.mockReset().mockResolvedValue(kbars([]));
        mocks.retry.mockClear();
        await mount({ contract: contract('NODATA') });
        await later();
        expect(mocks.kbars).toHaveBeenCalledTimes(2);
        expect(mocks.retry).toHaveBeenCalledTimes(1);
        expect(line).toBeNull();
    });

    it('流量還有就是連假：直接往回查，不排進 K 線也在用的重查節流（#650）', async () => {
        vi.setSystemTime(new Date('2026-12-04T09:05:00+08:00')); // 過了前一次流量查詢的共用時間
        mocks.usage.mockResolvedValue({ connections: 1, bytes: 10, limit_bytes: 100, remaining_bytes: 90 });
        mocks.kbars.mockResolvedValue(kbars([]));
        await mount({ contract: contract('LONGWEEKEND') });
        await dwell();
        expect(mocks.kbars).toHaveBeenCalledTimes(2);
        expect(mocks.retry).not.toHaveBeenCalled();
    });

    it('查詢出錯不是連假：流量還有也排進節流，不馬上再查（#650）', async () => {
        vi.setSystemTime(new Date('2026-12-04T09:07:00+08:00'));
        mocks.usage.mockResolvedValue({ connections: 1, bytes: 10, limit_bytes: 100, remaining_bytes: 90 });
        mocks.kbars.mockRejectedValue(new Error('timeout'));
        await mount({ contract: contract('FAILED') });
        await dwell();
        expect(mocks.kbars).toHaveBeenCalledTimes(1);
        expect(mocks.retry).toHaveBeenCalledTimes(1);
    });

    it('流量用完就不排重查（#650）', async () => {
        vi.setSystemTime(new Date('2026-12-04T09:10:00+08:00')); // 過了前一次流量查詢的共用時間
        mocks.usage.mockResolvedValue({ connections: 1, bytes: 100, limit_bytes: 100, remaining_bytes: 0 });
        mocks.kbars.mockResolvedValue(kbars([]));
        await mount({ contract: contract('USED') });
        expect(mocks.kbars).toHaveBeenCalledTimes(1);
        expect(mocks.retry).not.toHaveBeenCalled();
    });

    it('週末晚到的快照不會把上一個交易日的走勢洗掉', async () => {
        vi.setSystemTime(new Date('2026-12-06T10:00:00+08:00'));
        mocks.kbars.mockResolvedValue(kbars([10, 11, 12], '2026-12-04 13:30:00'));
        const c = contract('LATE');
        await mount({ contract: c });
        act(() => renderer!.update(el({ contract: c, last: 12 })));
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(line!.points).toBe(3);
    });

    it('開盤前還沒有價格，週一第一筆成交也不接在週五後面', async () => {
        vi.setSystemTime(new Date('2026-12-07T08:59:00+08:00'));
        mocks.kbars.mockResolvedValue(kbars([10, 11, 12], '2026-12-04 13:30:00'));
        const c = contract('MONDAY');
        await mount({ contract: c });
        act(() => renderer!.update(el({ contract: c, last: 20 })));
        expect(line!.points).toBe(3);
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(line!.points).toBe(3);
        act(() => renderer!.update(el({ contract: c, last: 21 })));
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(line!.points).toBe(2);
    });

    it('期貨夜盤跨過午夜仍是同一段', async () => {
        vi.setSystemTime(new Date('2026-12-06T10:00:00+08:00'));
        mocks.kbars.mockResolvedValue({ Close: [9, 10, 11, 12, 13],
            datetime: ['2026-12-04 13:45:00', '2026-12-04 15:01:00', '2026-12-04 23:59:00', '2026-12-05 00:01:00', '2026-12-05 05:00:00'] });
        await mount({ contract: contract('NIGHT', 'FUT') });
        expect(line!.points).toBe(4);
    });

    it('連續月換月後，前一個月份留下的價格不畫在新的走勢上', async () => {
        mocks.kbars.mockResolvedValue(kbars([100, 101, 102]));
        const month = (target_code: string) => ({ code: 'TXFR1', security_type: 'FUT', target_code }) as ContractBase;
        const next = month('B');
        await mount({ contract: month('A'), last: 11 });
        expect(line!.points).toBe(4);
        act(() => renderer!.update(el({ contract: next, last: 11 })));
        await dwell();
        expect(line!.points).toBe(3);
        act(() => renderer!.update(el({ contract: next, last: 103 })));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(line!.points).toBe(4);
    });

    it('只查看得到的列：快速捲過不查，同時最多 4 筆，捲走再捲回不重查', async () => {
        startVisible = false;
        let finish!: (k: object) => void;
        mocks.kbars.mockImplementation(() => new Promise((r) => { finish = r; }));
        await mount(...Array.from({ length: 30 }, (_, i) => ({ contract: contract(`ROW${i}`) })));
        expect(mocks.kbars).not.toHaveBeenCalled();

        await act(async () => { onScreen(20, true); });
        await act(async () => { onScreen(20, false); });
        await dwell();
        expect(mocks.kbars).not.toHaveBeenCalled();

        await act(async () => { for (let i = 0; i < 6; i++) onScreen(i, true); });
        await dwell();
        expect(mocks.kbars.mock.calls.map(([c]) => c.code)).toEqual(['ROW0', 'ROW1', 'ROW2', 'ROW3']);
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        await act(async () => { finish(kbars([10, 11])); });
        expect(mocks.kbars).toHaveBeenCalledTimes(6);

        await act(async () => { onScreen(4, false); });
        await act(async () => { onScreen(4, true); });
        await dwell();
        expect(mocks.kbars).toHaveBeenCalledTimes(6);
    });

    it('同代碼的股票與指數各查各的', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        await mount({ contract: contract('SAME') }, { contract: contract('SAME', 'IND') }, { contract: contract('SAME') });
        expect(mocks.kbars.mock.calls.map(([c]) => c.security_type)).toEqual(['STK', 'IND']);
    });

    it('draws at most 90 evenly spaced points plus the live price, loaded and appended alike', async () => {
        mocks.kbars.mockResolvedValue(kbars(Array.from({ length: 300 }, (_, i) => 100 + i)));
        const c = contract('LONG');
        await mount({ contract: c, last: 500 });
        expect(line?.points).toBe(91);

        for (let v = 501; v < 601; v++) {
            act(() => renderer!.update(el({ contract: c, last: v })));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
        }
        expect(line?.points).toBe(91);
    });

    it('stops its minute timer on unmount, even after a price move the last tick has not seen', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        const c = contract('UNMOUNT');
        await mount({ contract: c, last: 11 });
        act(() => renderer!.update(el({ contract: c, last: 12 })));
        act(() => renderer!.unmount());
        renderer = null;
        expect(vi.getTimerCount()).toBe(0);
    });

    it('skips a minute with no live price (試撮) instead of breaking the curve', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        const c = contract('SIM');
        await mount({ contract: c, last: 11 });
        for (const v of [12, undefined, 13]) {
            act(() => renderer!.update(el({ contract: c, last: v })));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
        }
        // 10, 11, 12, 13 plus the live 13
        expect(line?.points).toBe(5);
    });

    it('draws a flat price in the flat color, not the up color', async () => {
        mocks.kbars.mockResolvedValue(kbars([9, 10]));
        const c = contract('FLAT');
        await mount({ contract: c, last: 10, reference: 10 });
        expect(line?.color).toBe('--flat');

        act(() => renderer!.update(el({ contract: c, last: 11, reference: 10 })));
        expect(line?.color).toBe('--up');
        act(() => renderer!.update(el({ contract: c, last: 9, reference: 10 })));
        expect(line?.color).toBe('--down');
        // no reference: compared with the first close
        act(() => renderer!.update(el({ contract: c, last: 9 })));
        expect(line?.color).toBe('--flat');
    });
});

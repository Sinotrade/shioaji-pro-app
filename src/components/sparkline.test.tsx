// Sparkline data: the closes load once, the live price extends the curve one point a
// minute (no kbars polling), and a flat price is not drawn in the up color.
import { createElement, type ComponentProps } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUOTA_RECHECK_MS } from '../lib/quote-quota';
import type { ContractBase } from '../lib/types/contract';
import { Sparkline } from './sparkline';

const mocks = vi.hoisted(() => ({ kbars: vi.fn(), usKbars: vi.fn(), retry: vi.fn((..._a: unknown[]) => () => {}), usage: vi.fn(), snapshot: vi.fn(), quote: vi.fn() }));
const apiBase = vi.hoisted(() => vi.fn<() => string>());
vi.mock('../lib/runtime', () => ({ getApiBase: apiBase }));
vi.mock('../lib/stream', () => ({ getQuote: mocks.quote }));
vi.mock('../lib/market-snapshot-store', () => ({ getMarketSnapshot: mocks.snapshot }));
vi.mock('../lib/history-retry', () => ({ OPEN_GRACE_S: 300, scheduleRetry: mocks.retry }));
vi.mock('../lib/api', () => ({ apiGet: mocks.usage }));
vi.mock('../lib/shioaji', () => ({ fetchKbars: mocks.kbars }));
vi.mock('../lib/us/us-history', () => ({ fetchUsKbars: mocks.usKbars, isUsHistoryUnavailable: (e: Error) => e.name === 'UsHistoryUnavailable' }));
vi.mock('../lib/theme-store', () => ({ useThemeSettings: () => ({}), themeKey: () => 'dark' }));
vi.mock('../theme.css', () => ({
    vars: { color: { up: 'var(--up)', down: 'var(--down)', flat: 'var(--flat)', mutedForeground: 'var(--muted)' } },
}));

// the last stroke of the current frame is the price line (the baseline is stroked first)
let line: { points: number; color: string } | null = null;
let points = 0;
let strokes = 0;
const ctx = {
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineJoin: '',
    setTransform() {},
    setLineDash() {},
    clearRect() {
        strokes = 0;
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
        strokes++;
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

    beforeEach(({ task }) => {
        line = null;
        // 假時鐘會往回跳，各案例用不同的伺服器，避免沿用別案的流量快取。
        apiBase.mockReturnValue(task.id);
        mocks.kbars.mockReset();
        mocks.usKbars.mockReset();
        mocks.retry.mockClear();
        mocks.snapshot.mockReset();
        mocks.quote.mockReset();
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

    describe('期貨只畫最近一個時段', () => {
        const bars = (...rows: [string, number][]) => ({ datetime: rows.map(([at]) => at), Close: rows.map(([, close]) => close) });
        // 12/03 週四夜盤 → 12/04 週五日盤 → 週五夜盤
        const night: [string, number][] = [['2026-12-03 23:59:00', 1], ['2026-12-04 00:01:00', 2], ['2026-12-04 05:00:00', 3]];
        const day: [string, number][] = [['2026-12-04 08:46:00', 4], ['2026-12-04 13:45:00', 5]];
        const drawn = async (code: string, now: string, rows: [string, number][], extra = {}) => {
            vi.setSystemTime(new Date(`${now}+08:00`));
            mocks.kbars.mockResolvedValue(bars(...rows));
            await mount({ contract: { ...contract(code, 'FUT'), ...extra } });
            return line?.points;
        };

        it.each([
            ['TXFHOL', 'FUT', '15:01'],
            ['TGFHOL', 'FUT', '17:26'],
            ['TXOHOL', 'OPT', '15:01'],
        ])('%s：週五休市，週六只補週四一天，不混入日盤或重複午夜的 K 棒', async (code, type, first) => {
            vi.setSystemTime(new Date('2026-12-26T07:00:00+08:00'));
            const c = contract(code, type);
            mocks.kbars.mockResolvedValueOnce(bars(['2026-12-25 00:01:00', 11], ['2026-12-25 05:00:00', 12]))
                .mockResolvedValueOnce(bars(['2026-12-24 13:45:00', 99], [`2026-12-24 ${first}:00`, 10],
                    ['2026-12-24 23:59:00', 9], ['2026-12-25 00:01:00', 11]));
            await mount({ contract: c }, { contract: c });
            expect(line).toEqual({ points: 4, color: '--up' });
            expect(mocks.kbars.mock.calls.map(call => call.slice(1, 3))).toEqual([
                ['2026-12-25', '2026-12-27'], ['2026-12-24', '2026-12-24'],
            ]);
        });
        const dawn = bars(['2026-12-25 00:01:00', 11], ['2026-12-25 05:00:00', 12]);
        const evening = bars(['2026-12-24 23:59:00', 10]);
        const pendingNight = async (code: string) => {
            vi.setSystemTime(new Date('2026-12-26T07:00:00+08:00'));
            let finish!: (k: typeof evening) => void;
            mocks.kbars.mockResolvedValueOnce(dawn).mockReturnValueOnce(new Promise(r => { finish = r; }));
            const c = contract(code, 'FUT');
            await mount({ contract: c });
            return { c, complete: (k = evening) => act(async () => { finish(k); }) };
        };
        it('先畫凌晨段，前一晚補查回來才接到前面', async () => {
            const { complete } = await pendingNight('TXFSLOW');
            const partial = line;
            await complete();
            expect(partial).toEqual({ points: 2, color: '--up' });
            expect(line).toEqual({ points: 3, color: '--up' });
            expect(mocks.kbars.mock.calls[1]![3]?.timeoutMs).toBeLessThan(10_000);
        });
        it('卸載後補查才遇到流量用完，不再登記重查', async () => {
            const { complete } = await pendingNight('TXFUNMOUNT');
            mocks.usage.mockResolvedValue({ connections: 1, bytes: 100, limit_bytes: 100, remaining_bytes: 0 });
            act(() => renderer!.unmount());
            await complete(bars());
            expect(vi.getTimerCount()).toBe(0);
        });
        it.each(['換商品', '換伺服器'])('%s後，晚到的前一晚資料不改寫走勢', async change => {
            const { c, complete } = await pendingNight('TXFLATE' + change);
            if (change === '換伺服器') apiBase.mockReturnValue('server-b');
            mocks.kbars.mockResolvedValue(kbars([9, 8, 7, 6], '2026-12-25 13:45:00'));
            act(() => renderer!.update(el({ contract: change === '換商品' ? contract('TXFOTHER', 'FUT') : c })));
            await dwell();
            await complete();
            expect(line).toEqual({ points: 4, color: '--down' });
        });
        it('補查期間切走又切回同一商品，只接一次前一晚', async () => {
            const { c, complete } = await pendingNight('TXFBACK');
            act(() => renderer!.update(el({ contract: contract('TXFAWAY', 'FUT') })));
            act(() => renderer!.update(el({ contract: c })));
            await dwell();
            await complete();
            expect(line?.points).toBe(3);
        });
        it('補查空白且流量用完：保留凌晨段，恢復後重查', async () => {
            vi.setSystemTime(new Date('2026-12-26T11:00:00+08:00'));
            mocks.usage.mockResolvedValueOnce({ connections: 1, bytes: 100, limit_bytes: 100, remaining_bytes: 0 })
                .mockResolvedValue({ connections: 1, bytes: 10, limit_bytes: 100, remaining_bytes: 90 });
            mocks.kbars.mockResolvedValueOnce(dawn).mockResolvedValueOnce(bars())
                .mockResolvedValueOnce(dawn).mockResolvedValueOnce(evening);
            await mount({ contract: contract('TXFQUOTA', 'FUT') });
            expect(line?.points).toBe(2);
            expect(mocks.kbars).toHaveBeenCalledTimes(2);
            await act(async () => { await vi.advanceTimersByTimeAsync(QUOTA_RECHECK_MS); });
            await dwell();
            expect(line?.points).toBe(3);
        });
        it('流量用完時不把不完整夜盤當成五分鐘內可沿用的結果', async () => {
            vi.setSystemTime(new Date('2026-12-26T12:00:00+08:00'));
            mocks.usage.mockResolvedValue({ connections: 1, bytes: 100, limit_bytes: 100, remaining_bytes: 0 });
            mocks.kbars.mockResolvedValueOnce(dawn).mockResolvedValueOnce(bars())
                .mockResolvedValueOnce(dawn).mockResolvedValueOnce(evening);
            const c = contract('TXFCACHE', 'FUT');
            await mount({ contract: c });
            act(() => renderer!.unmount());
            await mount({ contract: c });
            expect(line?.points).toBe(3);
        });
        it('補前一晚失敗仍畫凌晨的走勢，不繼續重查', async () => {
            vi.setSystemTime(new Date('2026-12-26T10:00:00+08:00'));
            mocks.kbars.mockResolvedValueOnce(bars(['2026-12-25 00:01:00', 11], ['2026-12-25 05:00:00', 12]))
                .mockRejectedValueOnce(new Error('timeout'));
            await mount({ contract: contract('TXFPART', 'FUT') });
            expect(mocks.kbars).toHaveBeenCalledTimes(2);
            expect(line?.points).toBe(2);
            expect(mocks.retry).not.toHaveBeenCalled();
        });
        it('起日有凌晨的 K 棒，最新時段已是日盤就不補查', async () => {
            expect(await drawn('TXFONCE', '2026-12-05T10:00:00', [...night.slice(1), ...day])).toBe(2);
            expect(mocks.kbars).toHaveBeenCalledTimes(1);
        });
        it('日盤不含凌晨的夜盤', async () => {
            expect(await drawn('TXFDAY', '2026-12-04T13:50:00', [...night, ...day])).toBe(2);
        });
        it('晚上只畫今晚的夜盤，不含凌晨與日盤', async () => {
            const tonight: [string, number][] = [['2026-12-04 15:01:00', 6], ['2026-12-04 15:02:00', 7], ['2026-12-04 15:03:00', 8]];
            expect(await drawn('TXFNIGHT', '2026-12-04T15:03:30', [...night, ...day, ...tonight])).toBe(3);
        });
        it('凌晨的夜盤從前一晚開始', async () => {
            expect(await drawn('TXFLATE', '2026-12-04T05:00:30', [['2026-12-03 13:45:00', 9], ...night])).toBe(3);
            expect(mocks.kbars).toHaveBeenCalledTimes(1);
        });
        it('日盤到 16:15 的商品，15:00 後仍是同一段', async () => {
            expect(await drawn('TGFDAY', '2026-12-04T15:30:00', [...night, ...day, ['2026-12-04 15:30:00', 6]], { underlying_kind: 'C' })).toBe(3);
        });
        it('這個時段只有一筆：收盤後畫成平線', async () => {
            expect(await drawn('TXO1', '2026-12-04T14:45:00', [...night, ['2026-12-04 10:00:00', 4]], { security_type: 'OPT' })).toBe(2);
        });
        it('還沒有歷史、只有現價時不畫線', async () => {
            mocks.kbars.mockResolvedValue(bars());
            await mount({ contract: contract('TXO0', 'OPT'), last: 5 });
            expect(line).toBeNull();
        });
        describe('線照自己那個時段的參考價上色', () => {
            // 日盤收 90：對日盤的參考價 100 是跌，對夜盤的 80 是漲
            const down: [string, number][] = [['2026-12-04 08:46:00', 95], ['2026-12-04 13:45:00', 90]];
            const snap = (datetime: string, close: number, change_price: number) => ({ datetime, close, change_price });
            const open = async (now: string, rows: [string, number][], props: ComponentProps<typeof Sparkline>) => {
                vi.setSystemTime(new Date(`${now}+08:00`));
                mocks.kbars.mockResolvedValue(bars(...rows));
                await mount(props);
            };

            it.each([
                ['TXFLAG', '13:44', '14:35'],
                ['TGFLAG', '16:14', '17:00'],
            ])('%s：收盤後才補到價格，夜盤開盤前不能清掉日盤', async (code, minute, now) => {
                const c = contract(code, 'FUT');
                await open(`2026-12-04T${now}:00`, [['2026-12-04 09:00:00', 97], ['2026-12-04 12:00:00', 90],
                    [`2026-12-04 ${minute}:00`, 95]], { contract: c, last: 95 });
                mocks.snapshot.mockReturnValue(snap(`2026-12-04T${minute}:59`, 110, 10));
                act(() => renderer!.update(el({ contract: c, last: 110, reference: 100 })));
                await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
                expect(line).toEqual({ points: 4, color: '--up' });
            });
            it('本機慢幾秒，14:59:58 已收到夜盤第一筆，之後同價仍換段', async () => {
                const c = contract('TXFCLOCK', 'FUT');
                await open('2026-12-04T14:58:58', down, { contract: c, last: 90 });
                mocks.quote.mockReturnValue({ tick: { date: '2026-12-04', time: '15:00:01', close: '110' } });
                act(() => renderer!.update(el({ contract: c, last: 110, reference: 100 })));
                await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
                expect(line?.color).toBe('--down');
                await act(async () => { await vi.advanceTimersByTimeAsync(30 * 60_000); });
                expect(line).toEqual({ points: 2, color: '--up' });
            });
            it('14:30 補到日盤最後價，夜盤開盤後直到同價成交才換段', async () => {
                const c = contract('TXFSAME', 'FUT');
                await open('2026-12-04T14:29:00', down, { contract: c, last: 90 });
                mocks.snapshot.mockReturnValue(snap('2026-12-04T13:45:00', 110, 10));
                act(() => renderer!.update(el({ contract: c, last: 110, reference: 100 })));
                await act(async () => { await vi.advanceTimersByTimeAsync(31 * 60_000); });
                expect(line?.color).toBe('--down');
                mocks.quote.mockReturnValue({ tick: { date: '2026-12-04', time: '15:00:01', close: '110' } });
                await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
                expect(line).toEqual({ points: 2, color: '--up' });
            });
            it('連續月換月後，新月份第一筆前不拿別名留下的舊成交補線尾', async () => {
                const c = { ...contract('TXFR1', 'FUT'), target_code: 'TXFL6' };
                const tick = { code: c.code, date: '2026-12-04', time: '13:44:59', close: '110', price_chg: '10' };
                mocks.quote.mockImplementation(code => code === c.code ? { tick } : undefined);
                mocks.snapshot.mockReturnValue(snap('2026-12-04T13:44:10', 90, -10));
                await open('2026-12-04T14:56:00', [down[0]!, ['2026-12-04 13:44:00', 90]], { contract: c });
                expect(line).toEqual({ points: 2, color: '--down' });
            });
            it('結算日提早收盤，夜盤時間才補到日盤快照仍畫日盤', async () => {
                const c = { ...contract('TXOEND', 'OPT'), last_trading_date: '2026-12-16' };
                await open('2026-12-16T15:10:00', [['2026-12-16 09:00:00', 95], ['2026-12-16 13:29:00', 90]], { contract: c, last: 90 });
                mocks.snapshot.mockReturnValue(snap('2026-12-16T13:30:00', 110, 10));
                act(() => renderer!.update(el({ contract: c, last: 110, reference: 100 })));
                await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
                expect(line).toEqual({ points: 3, color: '--up' });
            });
            it('剛收盤少最後一根，夜盤試撮仍保留日盤的現價與漲跌方向', async () => {
                const c = contract('TXFTAIL', 'FUT');
                await open('2026-12-04T13:46:00', [['2026-12-04 09:00:00', 95], ['2026-12-04 13:44:00', 90]],
                    { contract: c, last: 110, reference: 100 });
                expect(line).toEqual({ points: 3, color: '--up' });
                vi.setSystemTime(new Date('2026-12-04T14:56:00+08:00'));
                act(() => renderer!.update(el({ contract: c, reference: 120 })));
                expect(line).toEqual({ points: 3, color: '--up' });
            });
            it('同一分鐘較早的快照不能蓋掉最後成交，試撮也不算成交', async () => {
                const c = contract('TXFTICK', 'FUT');
                const trade = { date: '2026-12-04', time: '13:44:59', close: '110', price_chg: '10' };
                mocks.snapshot.mockReturnValue(snap('2026-12-04T13:44:10', 90, -10));
                mocks.quote.mockReturnValue({ tick: trade });
                await open('2026-12-04T13:46:00', [['2026-12-04 09:00:00', 95], ['2026-12-04 13:44:00', 90]],
                    { contract: c, last: 110, reference: 100 });
                vi.setSystemTime(new Date('2026-12-04T14:56:00+08:00'));
                mocks.quote.mockReturnValue({ tick: { ...trade, time: '14:56:00', close: '80', simtrade: true }, lastTrade: trade });
                act(() => renderer!.update(el({ contract: c, reference: 120 })));
                expect(line).toEqual({ points: 3, color: '--up' });
            });
            it('夜盤成交不能補到日盤，滿一分鐘後另起新線', async () => {
                const c = contract('TXFNEXT', 'FUT');
                await open('2026-12-04T13:46:00', down, { contract: c, last: 90, reference: 100 });
                vi.setSystemTime(new Date('2026-12-04T15:01:00+08:00'));
                mocks.snapshot.mockReturnValue(snap('2026-12-04T15:00:59', 110, 10));
                act(() => renderer!.update(el({ contract: c, last: 110, reference: 100 })));
                expect(line).toEqual({ points: 2, color: '--down' });
                await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
                expect(line).toEqual({ points: 2, color: '--up' });
            });
            it('夜盤試撮時才打開：用日盤的快照推', async () => {
                mocks.snapshot.mockReturnValue(snap('2026-12-04T13:44:59', 90, -10));
                await open('2026-12-04T14:56:00', down, { contract: contract('TXFTRIAL', 'FUT'), reference: 80 });
                expect(line?.color).toBe('--down');
                expect(strokes).toBe(2);
            });
            it('一直開著：快照是別的時段時，沿用日盤當時的參考價', async () => {
                mocks.snapshot.mockReturnValue(snap('2026-12-03T10:00:00', 70, 1));
                const c = contract('TXFKEEP', 'FUT');
                await open('2026-12-04T13:46:00', down, { contract: c, last: 90, reference: 100 });
                expect(line?.color).toBe('--down');
                vi.setSystemTime(new Date('2026-12-04T14:56:00+08:00'));
                act(() => renderer!.update(el({ contract: c, reference: 80 })));
                expect(line?.color).toBe('--down');
                expect(strokes).toBe(2);
            });
            it('不知道那個時段的參考價：不畫參考線，也不用新的參考價', async () => {
                await open('2026-12-04T14:56:00', down, { contract: contract('TXFNONE', 'FUT'), reference: 80 });
                expect(line?.color).toBe('--down');
                expect(strokes).toBe(1);
            });
            it('股票開盤前試撮：昨天的線用昨天的參考價', async () => {
                mocks.snapshot.mockReturnValue(snap('2026-12-03T14:30:00', 90, -10));
                await open('2026-12-04T08:31:00', [['2026-12-03 09:01:00', 95], ['2026-12-03 13:30:00', 90]], { contract: contract('STKPRE'), reference: 80 });
                expect(line?.color).toBe('--down');
            });
        });
        it('開著 App 從夜盤到日盤：日盤第一筆重新畫', async () => {
            expect(await drawn('TXFOPEN', '2026-12-04T05:00:30', night)).toBe(3);
            const c = contract('TXFOPEN', 'FUT');
            act(() => renderer!.update(el({ contract: c, last: 3 })));
            await dwell();
            vi.setSystemTime(new Date('2026-12-04T08:45:10+08:00'));
            act(() => renderer!.update(el({ contract: c, last: 4 })));
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            act(() => renderer!.update(el({ contract: c, last: 5 })));
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(line?.points).toBe(3); // 4、5 與現價，沒有凌晨的三點
        });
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

    describe('美股', () => {
        const us = (code: string, security_type = 'STK') => ({ code, security_type, region: 'US', exchange: 'NASDAQ' }) as ContractBase;
        /** 紐約牆鐘的 1 分 K，從 at 起每分鐘一根 */
        const bars = (closes: number[], at: string) => closes.map((close, i) => ({ time: Date.parse(`${at}Z`) / 1000 + i * 60, close }));
        const asked = () => mocks.usKbars.mock.calls.map((c) => c.slice(1));
        const minute = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

        it.each([
            ['夏令 盤中', '2026-07-01T09:35:00-04:00', '2026-07-01'],
            ['冬令 開盤前', '2026-12-04T09:25:00-05:00', '2026-12-03'],
            ['冬令 盤中', '2026-12-04T09:35:00-05:00', '2026-12-04'],
            ['台北已跨日', '2026-12-05T01:30:00+08:00', '2026-12-04'],
            ['盤後', '2026-12-04T17:00:00-05:00', '2026-12-04'],
            ['夜盤', '2026-12-07T22:00:00-05:00', '2026-12-07'],
            ['週日', '2026-12-06T10:00:00-05:00', '2026-12-04'],
            ['週一開盤前', '2026-12-07T08:00:00-05:00', '2026-12-04'],
        ])('%s：只查最近一個已開盤的交易日，不查台股 K 線', async (name, now, day) => {
            vi.setSystemTime(new Date(now));
            mocks.usKbars.mockResolvedValue(bars([10, 11, 12], `${day}T09:31:00`));
            await mount({ contract: us(name) });
            expect(asked()).toEqual([[day, day]]);
            expect(mocks.kbars).not.toHaveBeenCalled();
            expect(line?.points).toBe(3);
        });

        it('假日當天沒有資料：往回查一次，只畫最近一個交易日（含提早收盤）', async () => {
            vi.setSystemTime(new Date('2026-12-25T10:00:00-05:00'));
            mocks.usage.mockResolvedValue({ connections: 1, bytes: 10, limit_bytes: 100, remaining_bytes: 90 });
            mocks.usKbars.mockResolvedValueOnce([]).mockResolvedValueOnce([
                ...bars([1, 2, 3], '2026-12-23T15:58:00'), ...bars([10, 11], '2026-12-24T12:59:00')]);
            await mount({ contract: us('XMAS') });
            await dwell();
            expect(asked()).toEqual([['2026-12-25', '2026-12-25'], ['2026-12-22', '2026-12-25']]);
            expect(line?.points).toBe(2);
        });

        it('沒有分鐘資料的商品：最多查兩次就留空', async () => {
            vi.setSystemTime(new Date('2026-12-28T10:00:00-05:00'));
            mocks.usage.mockResolvedValue({ connections: 1, bytes: 10, limit_bytes: 100, remaining_bytes: 90 });
            mocks.usKbars.mockResolvedValue([]);
            await mount({ contract: us('NOBARS', 'IND') });
            await dwell();
            await dwell();
            expect(mocks.usKbars).toHaveBeenCalledTimes(2);
            expect(mocks.retry).not.toHaveBeenCalled();
            expect(line).toBeNull();
        });

        it('已收盤的交易日不再重查；下一個交易日開盤後才查新的', async () => {
            vi.setSystemTime(new Date('2026-12-04T17:00:00-05:00'));
            mocks.usKbars.mockResolvedValue(bars([10, 11], '2026-12-04T15:59:00'));
            const c = us('KEPT');
            const remount = async (now: string) => {
                act(() => renderer!.unmount());
                vi.setSystemTime(new Date(now));
                await mount({ contract: c });
            };
            await mount({ contract: c });
            await remount('2026-12-06T12:00:00-05:00');
            await remount('2026-12-07T09:00:00-05:00');
            expect(mocks.usKbars).toHaveBeenCalledTimes(1);
            await remount('2026-12-07T09:40:00-05:00');
            expect(asked()[1]).toEqual(['2026-12-07', '2026-12-07']);
        });

        const remount = async (c: ContractBase, now: string) => {
            act(() => renderer?.unmount());
            vi.setSystemTime(new Date(now));
            await mount({ contract: c });
            await dwell();
        };

        it('收盤後查到卻少了收盤那根：晚點再查一次，提早收盤的日子也只多這一次', async () => {
            const c = us('SHORT');
            mocks.usKbars.mockResolvedValue(bars([10, 11], '2026-12-09T15:57:00'));
            await remount(c, '2026-12-09T16:04:30-05:00');
            await remount(c, '2026-12-09T16:06:00-05:00');
            expect(mocks.usKbars).toHaveBeenCalledTimes(1);
            mocks.usKbars.mockResolvedValue(bars([10, 11, 12], '2026-12-09T15:58:00'));
            await remount(c, '2026-12-09T16:20:00-05:00');
            expect(mocks.usKbars).toHaveBeenCalledTimes(2);
            expect(line?.points).toBe(3);

            mocks.usKbars.mockClear().mockResolvedValue(bars([10, 11], '2026-12-24T12:59:00'));
            const half = us('HALFDAY');
            for (const at of ['16:10', '16:20', '16:30', '18:00', '19:00']) await remount(half, `2026-12-24T${at}:00-05:00`);
            expect(mocks.usKbars).toHaveBeenCalledTimes(2);
        });

        it('休市當天記住結果：切換清單不重查；同一天別檔有成交就不算休市', async () => {
            mocks.usage.mockResolvedValue({ connections: 1, bytes: 10, limit_bytes: 100, remaining_bytes: 90 });
            const holiday = async (_c: unknown, start: string, end: string) => start === end ? [] : bars([10, 11], '2027-01-15T15:59:00');
            mocks.usKbars.mockImplementation(holiday);
            const c = us('MLK');
            for (const at of ['18T10:00', '18T10:20', '18T15:00', '18T20:30', '19T08:00']) {
                await remount(c, `2027-01-${at}:00-05:00`);
                expect(line?.points).toBe(2);
            }
            expect(mocks.usKbars).toHaveBeenCalledTimes(2);

            mocks.usKbars.mockClear().mockImplementation(async (of: ContractBase, start: string, end: string) =>
                of.code === 'BUSY' ? bars([1, 2], '2027-01-20T09:31:00') : holiday(of, start, end));
            const thin = us('THIN');
            await remount(thin, '2027-01-20T10:00:00-05:00');
            await remount(us('BUSY'), '2027-01-20T10:01:00-05:00');
            mocks.usKbars.mockClear();
            await remount(thin, '2027-01-20T10:10:00-05:00');
            expect(asked()[0]).toEqual(['2027-01-20', '2027-01-20']);
        });

        it('休市當天掛上後才到的快照價不是成交，仍記得休市', async () => {
            mocks.usage.mockResolvedValue({ connections: 1, bytes: 10, limit_bytes: 100, remaining_bytes: 90 });
            mocks.usKbars.mockImplementation(async (_c: unknown, start: string, end: string) => start === end ? [] : bars([10, 11], '2027-02-12T15:59:00'));
            const c = us('LATESNAP');
            await remount(c, '2027-02-15T10:00:00-05:00');
            act(() => renderer!.update(el({ contract: c, last: 11 })));
            await minute();
            await remount(c, '2027-02-15T10:20:00-05:00');
            expect(mocks.usKbars).toHaveBeenCalledTimes(2);
        });

        it('剛開盤還沒有 K 棒不當成休市', async () => {
            mocks.usage.mockResolvedValue({ connections: 1, bytes: 10, limit_bytes: 100, remaining_bytes: 90 });
            mocks.usKbars.mockImplementation(async (_c: unknown, start: string, end: string) => start === end ? [] : bars([10, 11], '2027-01-20T15:59:00'));
            const c = us('EARLY');
            await remount(c, '2027-01-21T09:31:00-05:00');
            mocks.usKbars.mockClear().mockResolvedValue(bars([20, 21, 22], '2027-01-21T09:31:00'));
            await remount(c, '2027-01-21T09:40:00-05:00');
            expect(asked()).toEqual([['2027-01-21', '2027-01-21']]);
            expect(line?.points).toBe(3);
        });

        it('美股查詢卡住時台股照樣查：各有名額（台股 4、美股 2）', async () => {
            vi.setSystemTime(new Date('2027-01-22T10:00:00-05:00'));
            let finish: ((v: never[]) => void)[] = [];
            mocks.usKbars.mockImplementation(() => new Promise((r) => { finish.push(r); }));
            mocks.kbars.mockResolvedValue(kbars([10, 11]));
            await mount(...Array.from({ length: 6 }, (_, i) => ({ contract: us(`SLOW${i}`) })), { contract: contract('TWFREE') });
            expect(mocks.usKbars).toHaveBeenCalledTimes(2);
            expect(mocks.kbars).toHaveBeenCalledTimes(1);
            // 放掉名額，不影響後面的測試
            act(() => renderer!.unmount());
            await act(async () => { while (finish.length) { const f = finish; finish = []; f.forEach((r) => r([])); await new Promise((r) => setTimeout(r, 0)); } });
        });

        it('伺服器沒有美股歷史：不查流量也不重查；其他失敗自己錯開再查一次，不佔共用的重查節流', async () => {
            vi.setSystemTime(new Date('2027-01-25T10:00:00-05:00'));
            mocks.usKbars.mockRejectedValue(Object.assign(new Error('old'), { name: 'UsHistoryUnavailable' }));
            await mount({ contract: us('OLDSDK') });
            expect(mocks.usage).not.toHaveBeenCalled();

            act(() => renderer!.unmount());
            vi.useRealTimers();
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: new Date('2027-01-25T10:10:00-05:00') });
            mocks.usKbars.mockReset().mockRejectedValue(new Error('timeout'));
            await act(async () => { renderer = create(createElement('div', null, [createElement(Sparkline, { key: 0, contract: us('DOWN') })]), { createNodeMock }); });
            await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
            expect(mocks.usKbars).toHaveBeenCalledTimes(1);
            for (let i = 0; i < 10; i++) await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(mocks.usKbars).toHaveBeenCalledTimes(2);
            expect(mocks.retry).not.toHaveBeenCalled();
        });

        it('盤中每分鐘接一點；收盤後價格再變也不接', async () => {
            vi.setSystemTime(new Date('2026-12-04T15:58:00-05:00'));
            mocks.usKbars.mockResolvedValue(bars([10, 11], '2026-12-04T15:57:00'));
            const c = us('LIVE');
            await mount({ contract: c, last: 11 });
            act(() => renderer!.update(el({ contract: c, last: 12 })));
            await minute();
            expect(line?.points).toBe(4); // 10、11、12＋即時的 12
            vi.setSystemTime(new Date('2026-12-04T16:10:00-05:00'));
            act(() => renderer!.update(el({ contract: c, last: 13 })));
            await minute();
            expect(line?.points).toBe(4);
        });

        it('開盤前開著 App：盤前的變動不接，開盤後從新的交易日重新畫', async () => {
            vi.setSystemTime(new Date('2026-12-04T09:20:00-05:00'));
            mocks.usKbars.mockResolvedValue(bars([10, 11, 12], '2026-12-03T15:58:00'));
            const c = us('OPEN');
            await mount({ contract: c, last: 12 });
            act(() => renderer!.update(el({ contract: c, last: 12.5 })));
            await minute();
            expect(line?.points).toBe(3);
            vi.setSystemTime(new Date('2026-12-04T09:30:30-05:00'));
            act(() => renderer!.update(el({ contract: c, last: 20 })));
            await minute();
            act(() => renderer!.update(el({ contract: c, last: 21 })));
            await minute();
            expect(line?.points).toBe(3); // 20、21＋即時的 21
            expect(mocks.usKbars).toHaveBeenCalledTimes(1);
        });

        it('標昨收的列是平盤色，不因最後一根 K 棒和收盤價差幾分而變色', async () => {
            vi.setSystemTime(new Date('2026-12-04T08:00:00-05:00'));
            mocks.usKbars.mockResolvedValue(bars([10, 11, 12.02], '2026-12-03T15:58:00'));
            await mount({ contract: us('PREV'), last: 12, reference: 12 });
            expect(line).toEqual({ points: 3, color: '--flat' });
        });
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

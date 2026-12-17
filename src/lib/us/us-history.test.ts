import { afterEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ post: vi.fn(), info: vi.fn(), base: vi.fn(() => 'http://127.0.0.1:21391') }));
vi.mock('../api', () => ({ apiPost: m.post }));
vi.mock('../server-info-store', () => ({ knownServerInfo: m.info }));
vi.mock('../runtime', () => ({ getApiBase: m.base }));

import {
    fetchUsKbars,
    fetchUsSnapshots,
    fetchUsSnapshotShared,
    fetchUsTicks,
    isUsHistoryUnavailable,
    nyWallClockSec,
    parseUsKbars,
    parseUsSnapshots,
    parseUsTicks,
    resetUsHistoryForTest,
    sdkHasUsHistory,
    splitDateRange,
    US_TAPE_SESSIONS,
    usHistoryAvailable,
    usKbarsBody,
    usTicksBody,
    usTimeToMs,
} from './us-history';

const AAPL = { code: 'AAPL', exchange: 'NASDAQ' } as const;
const wall = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +s.slice(11, 13), +s.slice(14, 16), +(s.slice(17, 19) || 0)) / 1000;

afterEach(() => { resetUsHistoryForTest(); vi.clearAllMocks(); m.info.mockReset(); });

describe('US time conversion', () => {
    it('reads ns/µs/ms numbers and zone-less strings as UTC', () => {
        const ms = Date.UTC(2026, 10, 18, 14, 31);
        expect(usTimeToMs(ms * 1e6)).toBe(ms);
        expect(usTimeToMs(ms * 1e3)).toBe(ms);
        expect(usTimeToMs(ms)).toBe(ms);
        expect(usTimeToMs('2026-11-18T14:31:00')).toBe(ms);
        expect(usTimeToMs('2026-11-18T14:31:00.026450')).toBe(ms + 26);
        expect(usTimeToMs('2026-11-18T09:31:00-05:00')).toBe(ms);
        expect(usTimeToMs('2026-11-18T14:31:00Z')).toBe(ms);
        expect(usTimeToMs('bad')).toBeNull();
    });
    it('maps UTC to the New York wall clock across DST', () => {
        // 11 月 EST（UTC−5）、7 月 EDT（UTC−4）
        expect(nyWallClockSec(Date.UTC(2026, 10, 18, 14, 31))).toBe(wall('2026-11-18T09:31:00'));
        expect(nyWallClockSec(Date.UTC(2026, 6, 15, 13, 31))).toBe(wall('2026-07-15T09:31:00'));
    });
});

describe('parseUsKbars', () => {
    it('turns UTC bar-end strings into NY wall-clock candles (bar end, sorted)', () => {
        const c = parseUsKbars({
            datetime: ['2026-11-18T21:00:00', '2026-11-18T14:31:00'],
            Open: [352.88, 351.87], High: [352.9, 353.9], Low: [352.1, 351.87], Close: [352.45, 353.84], Volume: [6112884, 883957], Amount: [0, 0],
        })!;
        expect(c.map(b => b.time)).toEqual([wall('2026-11-18T09:31:00'), wall('2026-11-18T16:00:00')]);
        expect(c[0]).toMatchObject({ open: 351.87, close: 353.84, volume: 883957 });
    });
    it('accepts a ts (ns) column', () => {
        const c = parseUsKbars({ ts: [Date.UTC(2026, 10, 18, 14, 31) * 1e6], Open: [1], High: [2], Low: [0.5], Close: [1.5], Volume: [10] })!;
        expect(c[0]!.time).toBe(wall('2026-11-18T09:31:00'));
    });
    it('returns empty for an empty reply and null for a wrong shape', () => {
        expect(parseUsKbars({ datetime: [], Open: [], High: [], Low: [], Close: [], Volume: [] })).toEqual([]);
        expect(parseUsKbars({ code: 500 })).toBeNull();
        expect(parseUsKbars([])).toBeNull();
    });
});

describe('parseUsTicks', () => {
    it('reads UsTicks with null bid/ask, session and odd lot', () => {
        const t0 = Date.UTC(2026, 10, 18, 20, 59, 59);
        const rows = parseUsTicks({
            ts: [(t0 + 500) * 1e6 + 123, t0 * 1e6],
            close: [352.45, 352.4], volume: [6112884, 3],
            bid_price: [null, 352.39], bid_volume: [null, 100], ask_price: [null, 352.41], ask_volume: [null, 200],
            tick_type: [0, 1], session: ['AfterHours', 'Regular'], updates_last: [true, true], odd_lot: [false, true],
        })!;
        expect(rows.map(r => r.price)).toEqual([352.4, 352.45]);
        expect(rows[0]).toMatchObject({ bid: 352.39, ask: 352.41, tickType: 1, session: 'Regular', oddLot: true, time: '15:59:59.000000', tsUs: t0 * 1000 });
        expect(rows[1]!.tsUs).toBe((t0 + 500) * 1000);
        expect(rows[1]).toMatchObject({ bid: null, ask: null, session: 'AfterHours', oddLot: false, time: '15:59:59.500000' });
    });
    it('reads the Taiwan-shaped reply (datetime strings in UTC) and numeric sessions', () => {
        const rows = parseUsTicks({
            datetime: ['2026-11-18T14:30:00.026450'], close: [352.05], volume: [8], bid_price: [351.84], bid_volume: [20], ask_price: [352.17], ask_volume: [1], tick_type: [0], session: [2],
        })!;
        expect(rows[0]).toMatchObject({ time: '09:30:00.026450', price: 352.05, session: 'Regular', tsUs: Date.UTC(2026, 10, 18, 14, 30) * 1000 + 26450 });
        expect(parseUsTicks({ datetime: ['2026-11-18T14:30:00'], close: [1], volume: [1] })![0]!.session).toBeNull();
    });
    it('rejects a wrong shape', () => {
        expect(parseUsTicks(null)).toBeNull();
        expect(parseUsTicks({ ts: [1] })).toBeNull();
    });
});

describe('parseUsSnapshots', () => {
    const us = { region: 'US', ts: Date.UTC(2026, 10, 18, 21) * 1e6, trade_date: '2026-11-18', code: 'AAPL', exchange: 'NASDAQ', open: 351, high: 355, low: 350, close: 352.45, reference: 350, change_price: 2.45, change_rate: 0.7, total_volume: 5e7, buy_price: null, sell_price: 352.5, session: 'Regular' };
    it('keeps input order and maps US rows', () => {
        const rows = parseUsSnapshots([us, { ...us, code: 'MSFT' }], 2)!;
        expect(rows.map(r => r?.code)).toEqual(['AAPL', 'MSFT']);
        expect(rows[0]).toMatchObject({ tradeDate: '2026-11-18', close: 352.45, reference: 350, buyPrice: null, sellPrice: 352.5, session: 'Regular' });
    });
    it('reads a real pre-market row from the 1.8.0b1 sidecar (regular open/high/low still 0)', () => {
        // POST /api/v1/data/snapshots，2026-11-19 美東盤前（ed7f77df build）
        const row = { region: 'US', ts: 1795092423642980000, trade_date: '2026-11-19', code: 'AAPL', exchange: 'NASDAQ', open: 0.0, high: 0.0, low: 0.0, close: 352.45, reference: 352.45, tick_type: 'None', change_price: 0.0, change_rate: 0.0, change_type: 'Unchanged', average_price: 354.35, volume: 20, total_volume: 252160, amount: 7081.2, total_amount: 46853795.0, yesterday_volume: 34209928, volume_ratio: 0.0074, buy_price: 354.06, sell_price: 354.26, buy_volume: 120, sell_volume: 100, session: 'PreMarket', tradable_status: 1, last_price: 354.06, ext_close: 353.98, ext_high: 356.0, ext_low: 353.58 };
        const tw = { region: 'TW', code: '2330', close: 2100 };
        const rows = parseUsSnapshots([tw, row], 2)!;
        expect(rows[0]).toBeNull();
        expect(rows[1]).toMatchObject({ open: 0, close: 352.45, session: 'PreMarket', lastPrice: 354.06, tradeDate: '2026-11-19', buyPrice: 354.06, buyVolume: 120, sellPrice: 354.26, sellVolume: 100 });
        expect(rows[1]).toMatchObject({ extClose: 353.98, extHigh: 356, extLow: 353.58 });
    });
    it('treats an all-Taiwan-shaped reply (old SDK) and a count mismatch as unsupported', () => {
        expect(parseUsSnapshots([{ code: 'AAPL', close: 1 }], 1)).toBeNull();
        expect(parseUsSnapshots([us], 2)).toBeNull();
    });
});

describe('availability and fetch', () => {
    it('gates on the SDK version', () => {
        expect(sdkHasUsHistory('1.8.0-beta.1')).toBe(true);
        expect(sdkHasUsHistory('1.8.0b1')).toBe(true);
        expect(sdkHasUsHistory('1.7.11')).toBe(false);
        expect(sdkHasUsHistory(undefined)).toBeNull();
        m.info.mockReturnValue({ version: '1.7.11' });
        expect(usHistoryAvailable()).toBe(false);
        m.info.mockReturnValue(undefined);
        expect(usHistoryAvailable()).toBe(true);
    });
    it('sends a region US contract and parses kbars', async () => {
        m.post.mockResolvedValueOnce({ datetime: ['2026-11-18T14:31:00'], Open: [1], High: [1], Low: [1], Close: [1], Volume: [1] });
        const bars = await fetchUsKbars({ code: 'brk.b', exchange: 'NYSE' }, '2026-11-18', '2026-11-18');
        expect(bars).toHaveLength(1);
        expect(m.post).toHaveBeenCalledWith('/api/v1/data/kbars', {
            contract: { security_type: 'STK', region: 'US', exchange: 'NYSE', code: 'BRK.B' }, start: '2026-11-18', end: '2026-11-18',
        }, expect.anything());
    });
    it('shares one snapshot request per contract and retries after a failure', async () => {
        const row = { region: 'US', code: 'AAPL', exchange: 'NASDAQ', close: 352.45, buy_price: 354.06, buy_volume: 120 };
        m.post.mockResolvedValueOnce([row]);
        const [a, b] = await Promise.all([fetchUsSnapshotShared(AAPL, 1000), fetchUsSnapshotShared(AAPL, 1001)]);
        expect(a).toBe(b);
        expect(a).toMatchObject({ buyPrice: 354.06, buyVolume: 120 });
        expect(m.post).toHaveBeenCalledTimes(1);
        m.post.mockResolvedValueOnce([row]);
        await fetchUsSnapshotShared(AAPL, 1000 + 15_000);
        expect(m.post).toHaveBeenCalledTimes(2);
        m.post.mockRejectedValueOnce(new Error('500'));
        await expect(fetchUsSnapshotShared(AAPL, 100_000)).rejects.toThrow('500');
        m.post.mockResolvedValueOnce([row]);
        await expect(fetchUsSnapshotShared(AAPL, 100_001)).resolves.toMatchObject({ code: 'AAPL' });
    });
    it('sends LastCount for ticks', async () => {
        m.post.mockResolvedValueOnce({ datetime: [], close: [], volume: [] });
        await fetchUsTicks(AAPL, '2026-11-18', { lastCnt: 120 });
        expect(m.post.mock.calls[0]![1]).toMatchObject({ date: '2026-11-18', query_type: 'LastCount', last_cnt: 120 });
    });
    it('splits kbars ranges into 30-day requests and merges them', async () => {
        expect(splitDateRange('2026-11-01', '2026-11-19')).toEqual([['2026-11-01', '2026-11-19']]);
        expect(splitDateRange('2026-07-23', '2026-11-19')).toEqual([
            ['2026-07-23', '2026-08-21'], ['2026-08-22', '2026-09-20'], ['2026-09-21', '2026-10-20'], ['2026-10-21', '2026-11-19'],
        ]);
        const k = (dt: string) => ({ datetime: [dt], Open: [1], High: [1], Low: [1], Close: [1], Volume: [1] });
        m.post.mockResolvedValueOnce(k('2026-09-01T14:31:00')).mockResolvedValueOnce(k('2026-10-01T14:31:00'));
        const bars = await fetchUsKbars(AAPL, '2026-09-01', '2026-10-15');
        expect(m.post).toHaveBeenCalledTimes(2);
        expect(bars).toHaveLength(2);
    });
    it('keeps history available after a 400 parameter error', async () => {
        m.post.mockRejectedValueOnce(Object.assign(new Error('400 Kbars date range must not exceed 30 days.'), { status: 400 }));
        await expect(fetchUsKbars(AAPL, '2026-11-01', '2026-11-02')).rejects.toThrow('400');
        expect(usHistoryAvailable()).toBe(true);
    });
    it('latches unavailable after a 404 or a wrong shape, without retrying', async () => {
        m.post.mockRejectedValueOnce(Object.assign(new Error('404 Not Found'), { status: 404 }));
        await expect(fetchUsKbars(AAPL, '2026-11-18', '2026-11-18')).rejects.toSatisfy(isUsHistoryUnavailable);
        await expect(fetchUsTicks(AAPL, 'a')).rejects.toSatisfy(isUsHistoryUnavailable);
        expect(m.post).toHaveBeenCalledTimes(1);
        resetUsHistoryForTest();
        m.post.mockResolvedValueOnce([{ code: 'AAPL', close: 1 }]);
        await expect(fetchUsSnapshots([AAPL])).rejects.toSatisfy(isUsHistoryUnavailable);
        expect(usHistoryAvailable()).toBe(false);
    });
    it('marks the sidecar that answered, not the one current when a late 404 arrives', async () => {
        let release!: (e: unknown) => void;
        m.post.mockReturnValueOnce(new Promise((_, rej) => { release = rej; }));
        m.base.mockReturnValue('http://old');
        const p = fetchUsKbars(AAPL, '2026-11-18', '2026-11-18');
        m.base.mockReturnValue('http://new');
        release(Object.assign(new Error('404 Not Found'), { status: 404 }));
        await expect(p).rejects.toSatisfy(isUsHistoryUnavailable);
        expect(usHistoryAvailable()).toBe(true);
        m.base.mockReturnValue('http://old');
        expect(usHistoryAvailable()).toBe(false);
        m.base.mockReturnValue('http://127.0.0.1:21391');
    });
    it('marks the sidecar the request was actually dispatched to (boot gate rebase)', async () => {
        m.base.mockReturnValue('http://127.0.0.1:1111');
        m.post.mockImplementationOnce(async (_p: string, _b: unknown, opts: { beforeDispatch?: (url?: string) => void }) => {
            m.base.mockReturnValue('http://127.0.0.1:2222'); // 啟動閘門改派到 B
            opts.beforeDispatch?.('http://127.0.0.1:2222/api/v1/data/snapshots');
            throw Object.assign(new Error('404 Not Found'), { status: 404 });
        });
        await expect(fetchUsSnapshots([AAPL])).rejects.toSatisfy(isUsHistoryUnavailable);
        expect(usHistoryAvailable()).toBe(false); // B
        m.base.mockReturnValue('http://127.0.0.1:1111');
        expect(usHistoryAvailable()).toBe(true);
        m.base.mockReturnValue('http://127.0.0.1:21391');
    });
    it('uses the dispatched URL even when the current base moved again before dispatch (native transport wait)', async () => {
        m.base.mockReturnValue('http://127.0.0.1:1111');
        m.post.mockImplementationOnce(async (_p: string, _b: unknown, opts: { beforeDispatch?: (url?: string) => void }) => {
            m.base.mockReturnValue('http://127.0.0.1:2222'); // URL 已對 A 建好，等待期間目前 base 變成 B
            opts.beforeDispatch?.('http://127.0.0.1:1111/api/v1/data/snapshots');
            throw Object.assign(new Error('404 Not Found'), { status: 404 });
        });
        await expect(fetchUsSnapshots([AAPL])).rejects.toSatisfy(isUsHistoryUnavailable);
        expect(usHistoryAvailable()).toBe(true); // B 不受影響
        m.base.mockReturnValue('http://127.0.0.1:1111');
        expect(usHistoryAvailable()).toBe(false); // A 才是回應者
        m.base.mockReturnValue('http://127.0.0.1:21391');
    });
    it('normalizes the sidecar base the same way when marking and looking up', async () => {
        m.base.mockReturnValue('https://sidecar.test:443');
        m.post.mockImplementationOnce(async (_p: string, _b: unknown, opts: { beforeDispatch?: (url?: string) => void }) => {
            opts.beforeDispatch?.('https://sidecar.test/api/v1/data/snapshots');
            throw Object.assign(new Error('404 Not Found'), { status: 404 });
        });
        await expect(fetchUsSnapshots([AAPL])).rejects.toSatisfy(isUsHistoryUnavailable);
        expect(usHistoryAvailable()).toBe(false);
        m.base.mockReturnValue('https://sidecar.test');
        expect(usHistoryAvailable()).toBe(false);
        m.base.mockReturnValue('http://127.0.0.1:21391');
    });
    it('does not latch on 5xx', async () => {
        m.post.mockRejectedValueOnce(Object.assign(new Error('500 decode error'), { status: 500 }));
        await expect(fetchUsSnapshots([AAPL])).rejects.toThrow('500');
        expect(usHistoryAvailable()).toBe(true);
    });
    it('does not call the server on an old SDK', async () => {
        m.info.mockReturnValue({ version: '1.7.11' });
        await expect(fetchUsKbars(AAPL, 'a', 'b')).rejects.toSatisfy(isUsHistoryUnavailable);
        expect(m.post).not.toHaveBeenCalled();
    });
});


describe('SDK 1.8.0 query params (full / sessions / offset)', () => {
    const contract = { security_type: 'STK', region: 'US', exchange: 'NASDAQ', code: 'AAPL' };
    it('builds ticks bodies: US-only params only when given', () => {
        expect(usTicksBody(AAPL, '2026-11-25')).toEqual({ contract, date: '2026-11-25' });
        expect(usTicksBody(AAPL, '2026-11-25', { lastCnt: 120, full: false, sessions: US_TAPE_SESSIONS })).toEqual({
            contract, date: '2026-11-25', query_type: 'LastCount', last_cnt: 120, full: false,
            sessions: ['PreMarket', 'Regular', 'AfterHours', 'Overnight'],
        });
        expect(usTicksBody(AAPL, '2026-11-25', { full: true, offset: 100_000 })).toMatchObject({ full: true, offset: 100_000 });
        // offset 0 不送
        expect(usTicksBody(AAPL, '2026-11-25', { offset: 0 })).not.toHaveProperty('offset');
    });
    it('builds kbars bodies: regular only by default, the given sessions otherwise', () => {
        expect(usKbarsBody(AAPL, '2026-11-24', '2026-11-25')).toEqual({ contract, start: '2026-11-24', end: '2026-11-25' });
        expect(usKbarsBody(AAPL, '2026-11-24', '2026-11-25', ['PreMarket', 'Regular', 'AfterHours'])).toEqual({
            contract, start: '2026-11-24', end: '2026-11-25', sessions: ['PreMarket', 'Regular', 'AfterHours'],
        });
    });
    it('sends full and sessions on fetchUsTicks', async () => {
        m.post.mockResolvedValueOnce({ ts: [], close: [], volume: [] });
        await fetchUsTicks(AAPL, '2026-11-25', { lastCnt: 120, full: true, sessions: US_TAPE_SESSIONS });
        expect(m.post.mock.calls[0]![1]).toMatchObject({ full: true, sessions: [...US_TAPE_SESSIONS] });
    });
    it('marks extended kbars as real history only when the sidecar returns a Session column', async () => {
        const k = { datetime: ['2026-11-24T09:01:00'], Open: [1], High: [1], Low: [1], Close: [1], Volume: [1], Amount: [0] };
        // 1.8.0 dev：帶 sessions → 回 Session 欄
        m.post.mockResolvedValueOnce({ ...k, Session: ['PreMarket'] });
        const ext = await fetchUsKbars(AAPL, '2026-11-24', '2026-11-24', { sessions: ['PreMarket', 'Regular', 'AfterHours'] });
        expect(m.post.mock.calls[0]![1]).toMatchObject({ sessions: ['PreMarket', 'Regular', 'AfterHours'] });
        expect(ext.extendedHistory).toBe(true);
        expect(ext[0]!.time).toBe(wall('2026-11-24T04:01:00'));
        // ≤1.8.0b3：忽略 sessions、只回一般盤（沒有 Session 欄）
        m.post.mockResolvedValueOnce(k);
        expect((await fetchUsKbars(AAPL, '2026-11-24', '2026-11-24', { sessions: ['PreMarket'] })).extendedHistory).toBe(false);
        // 一般盤：不送 sessions，也不標
        m.post.mockResolvedValueOnce({ ...k, Session: ['Regular'] });
        const reg = await fetchUsKbars(AAPL, '2026-11-24', '2026-11-24');
        expect(m.post.mock.calls[2]![1]).not.toHaveProperty('sessions');
        expect(reg.extendedHistory).toBeUndefined();
    });
    it('needs every chunk of a long range to honor sessions', async () => {
        const k = (dt: string, session: boolean) => ({ datetime: [dt], Open: [1], High: [1], Low: [1], Close: [1], Volume: [1], ...(session ? { Session: ['Regular'] } : {}) });
        m.post.mockResolvedValueOnce(k('2026-09-01T14:31:00', true)).mockResolvedValueOnce(k('2026-10-01T14:31:00', false));
        expect((await fetchUsKbars(AAPL, '2026-09-01', '2026-10-15', { sessions: ['Regular'] })).extendedHistory).toBe(false);
    });
    it('ignores empty chunks (before listing) when deciding extendedHistory', async () => {
        // SDK 1.8.1 的 Session 欄空的時候不序列化：上市前的區段回空欄位、沒有 Session 欄
        const empty = { datetime: [], Open: [], High: [], Low: [], Close: [], Volume: [], Amount: [] };
        const bar = { datetime: ['2026-12-01T14:31:00'], Open: [1], High: [1], Low: [1], Close: [1], Volume: [1], Amount: [0], Session: ['Regular'] };
        m.post.mockResolvedValueOnce(empty).mockResolvedValueOnce(bar);
        const k = await fetchUsKbars(AAPL, '2026-10-20', '2026-12-17', { sessions: ['PreMarket', 'Regular', 'AfterHours', 'Overnight'] });
        expect(m.post).toHaveBeenCalledTimes(2);
        expect(k).toHaveLength(1);
        expect(k.extendedHistory).toBe(true);
        // 每段都空：沒有證據 sidecar 照 sessions 給，維持 false（圖表接記憶體裡的延長時段 K 棒）
        m.post.mockResolvedValueOnce(empty);
        expect((await fetchUsKbars(AAPL, '2026-10-01', '2026-10-01', { sessions: ['PreMarket'] })).extendedHistory).toBe(false);
        // 非空但沒有 Session 欄的區段仍代表舊 sidecar
        m.post.mockResolvedValueOnce(empty).mockResolvedValueOnce({ ...bar, Session: undefined });
        expect((await fetchUsKbars(AAPL, '2026-10-20', '2026-12-17', { sessions: ['PreMarket'] })).extendedHistory).toBe(false);
        // 有資料、但這段的列都不是要的盤別：仍是照 sessions 給的證據
        m.post.mockResolvedValueOnce(empty).mockResolvedValueOnce(bar);
        const none = await fetchUsKbars(AAPL, '2026-10-20', '2026-12-17', { sessions: ['PreMarket'] });
        expect(none).toHaveLength(0);
        expect(none.extendedHistory).toBe(true);
        // Session 欄長度對不上時間欄：不能逐列篩，不當作照 sessions 給
        const two = { datetime: ['2026-12-01T14:31:00', '2026-12-01T14:32:00'], Open: [1, 2], High: [1, 2], Low: [1, 2], Close: [1, 2], Volume: [1, 2], Session: ['Regular'] };
        m.post.mockResolvedValueOnce(empty).mockResolvedValueOnce(two);
        expect((await fetchUsKbars(AAPL, '2026-10-20', '2026-12-17', { sessions: ['PreMarket'] })).extendedHistory).toBe(false);
    });
    it('drops rows of other sessions when the sidecar returns a Session column', async () => {
        // 夜盤 2026-12-06 21:01 ET、盤前 12-07 04:01 ET（EST，UTC−5）
        m.post.mockResolvedValueOnce({
            datetime: ['2026-12-07T02:01:00', '2026-12-07T09:01:00'],
            Open: [1, 2], High: [1, 2], Low: [1, 2], Close: [1, 2], Volume: [1, 2],
            Session: ['Overnight', 'PreMarket'],
        });
        const k = await fetchUsKbars(AAPL, '2026-12-07', '2026-12-07', { sessions: ['Overnight'] });
        expect(k.map((b) => [b.time, b.close])).toEqual([[wall('2026-12-06T21:01:00'), 1]]);
        expect(k.extendedHistory).toBe(true);
        // 數字 session（4＝夜盤）也認
        m.post.mockResolvedValueOnce({ datetime: ['2026-12-07T02:01:00'], Open: [1], High: [1], Low: [1], Close: [1], Volume: [1], Session: [4] });
        expect(await fetchUsKbars(AAPL, '2026-12-07', '2026-12-07', { sessions: ['Overnight'] })).toHaveLength(1);
    });
});

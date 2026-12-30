// ETF 折溢價排行：MIS 解析（含日期）、共用快取與讀取間隔、讀不到時的處理、分類、3% 門檻、停更標示、資料日期、篩選排序
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fetchPublicJson: vi.fn(), missing: new Set<string>() }));
vi.mock('./public-metadata', () => ({
    fetchPublicJson: mocks.fetchPublicJson,
    isPublicMetadataUnavailable: (...routes: string[]) => routes.some((route) => mocks.missing.has(route)),
}));

import {
    buildViews,
    dataAsOf,
    ETF_PREM_REFRESH_MS,
    etfKinds,
    etfTag,
    filterSort,
    isAlert,
    loadEtfPremium,
    parseMis,
    resetEtfPremiumCache,
    type EtfPremRow,
    type EtfQuote,
} from './etf-premium';
import { ETF_PREMIUM_ROUTE } from './public-metadata-routes';

/** 台北時間 → epoch ms */
const tw = (at: string) => Date.parse(`${at}+08:00`);
const row = (code: string, prem: number | null, over: Partial<EtfPremRow> = {}): EtfPremRow => ({
    code, name: `${code}基金`, price: 10, nav: 10, prem, date: '2026-12-24', time: '10:00:00', ...over,
});
const quote = (over: Partial<EtfQuote> = {}): EtfQuote => ({
    day: '2026-12-24', close: 10, changeRate: 0, amount: 0, ...over,
});

const MIS = {
    a1: [
        { msgArray: [
            { a: '0050', b: '元大台灣50', e: 72.5, f: '72.40', g: 0.14, h: 72.1, i: '20261223', j: '10:12:15' },
            { a: '00631L', b: '\uFFFD\uFFFD', e: '-', f: 20, g: '', h: 19.9, i: '2026/12/23', j: '10:12:00' },
            { a: '0050', b: '重複', e: 1, f: 1, g: 9, h: 1, i: '20261223', j: '10:00:00' },
            { a: 'bad code', b: 'x' },
        ] },
        { refURL: 'https://example.invalid' },
        { msgArray: [{ a: '00679B', b: '元大美債20年', e: '28.10', f: '28.30', g: '-0.71', h: 28.2, i: 20261223, j: '13:30:45' }] },
    ],
};

afterEach(() => {
    resetEtfPremiumCache();
    mocks.fetchPublicJson.mockReset();
    mocks.missing.clear();
    vi.useRealTimers();
});

describe('ETF 折溢價排行', () => {
    it('MIS 解析：字串與數字都收、空值給 null、亂碼名稱給 null、日期欄 i 轉成 YYYY-MM-DD、同代號只留第一筆、沒有 msgArray 的區塊略過', () => {
        expect(parseMis(MIS)).toEqual([
            { code: '0050', name: '元大台灣50', price: 72.5, nav: 72.4, prem: 0.14, date: '2026-12-23', time: '10:12:15' },
            { code: '00631L', name: null, price: null, nav: 20, prem: null, date: '', time: '10:12:00' },
            { code: '00679B', name: '元大美債20年', price: 28.1, nav: 28.3, prem: -0.71, date: '2026-12-23', time: '13:30:45' },
        ]);
        expect(parseMis(null)).toEqual([]);
        expect(parseMis({ a1: 'x' })).toEqual([]);
    });

    it('讀取：15 秒內共用同一份；讀不到時留上一次的資料並標明；從沒讀到過就丟錯', async () => {
        let now = 1_000_000;
        const clock = () => now;
        mocks.fetchPublicJson.mockRejectedValueOnce(new Error('offline'));
        await expect(loadEtfPremium(clock)).rejects.toThrow('暫時讀不到');
        // 15 秒內再問：不再打一次，回同樣的原因
        await expect(loadEtfPremium(clock)).rejects.toThrow('暫時讀不到');
        expect(mocks.fetchPublicJson).toHaveBeenCalledTimes(1);

        now += 15_000;
        mocks.fetchPublicJson.mockResolvedValue(MIS);
        const [a, b] = await Promise.all([loadEtfPremium(clock), loadEtfPremium(clock)]);
        expect(mocks.fetchPublicJson).toHaveBeenCalledTimes(2);
        expect(mocks.fetchPublicJson).toHaveBeenLastCalledWith(ETF_PREMIUM_ROUTE);
        expect(a.rows).toHaveLength(3);
        expect(b).toEqual(a);

        now += 10_000;
        await loadEtfPremium(clock);
        expect(mocks.fetchPublicJson).toHaveBeenCalledTimes(2);

        now += 5_000;
        mocks.fetchPublicJson.mockRejectedValueOnce(new Error('offline'));
        const stale = await loadEtfPremium(clock);
        expect(stale).toMatchObject({ stale: true, fetchedAt: 1_015_000 });
        expect(stale.rows).toHaveLength(3);
        expect(stale.error).toContain('暫時讀不到');
    });

    it('每 15 秒問一次就讀一次：回應要 200ms 時，假時鐘走 60 秒讀 5 次（0、15、30、45、60 秒）', async () => {
        vi.useFakeTimers();
        mocks.fetchPublicJson.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(MIS), 200)));
        // 跟面板一樣：馬上問一次，之後每 ETF_PREM_REFRESH_MS 問一次
        const ask = () => void loadEtfPremium().catch(() => undefined);
        ask();
        const timer = setInterval(ask, ETF_PREM_REFRESH_MS);
        await vi.advanceTimersByTimeAsync(60_000);
        clearInterval(timer);
        expect(mocks.fetchPublicJson).toHaveBeenCalledTimes(5);
    });

    it('環境沒有這條路徑（回過 404）：不再打，寫明原因', async () => {
        mocks.missing.add(ETF_PREMIUM_ROUTE);
        await expect(loadEtfPremium()).rejects.toThrow('這個環境沒有證交所資料的轉送路徑');
        expect(mocks.fetchPublicJson).not.toHaveBeenCalled();
    });

    it('類型照代號字尾：D 主動式債券兩邊都列、T 平衡、C 外幣計價債券；K 外幣計價的股票型算股票', () => {
        const codes = ['0050', '00679B', '00687C', '00981D', '00999T', '00631L', '00632R', '00635U', '00981A', '00643K'];
        expect(codes.map((code) => [etfKinds(code), etfTag(code)])).toEqual([
            [['stock'], ''],
            [['bond'], '債'],
            [['bond'], '債'],
            [['bond', 'active'], '主動債'],
            [['balanced'], '平衡'],
            [['lev'], '槓反'],
            [['lev'], '槓反'],
            [['futures'], '期'],
            [['active'], '主動'],
            [['stock'], ''],
        ]);
    });

    it('折溢價高於 3% 才標（看絕對值），剛好 3.00% 不算', () => {
        expect([3.43, 3.01, -3.01, 3, -3, 1.5, null].map(isAlert)).toEqual([true, true, true, false, false, false, false]);
    });

    it('名稱先用股票目錄；漲跌、成交值只用同一天的快照', () => {
        const v = buildViews(
            [row('0050', 0.5, { name: null }), row('00909', 3.2), row('00713', 0.1)],
            new Map([['0050', '元大台灣50']]),
            new Map([
                ['0050', quote({ close: 102, changeRate: 0.99, amount: 5e8 })],
                // 今天還沒成交：快照是前一天的，不拿來當今天的漲跌、成交值
                ['00713', quote({ day: '2026-12-23', close: 50, changeRate: 1, amount: 3e8 })],
            ]),
            tw('2026-12-24T10:00:30'),
        );
        expect(v[0]).toMatchObject({ displayName: '元大台灣50', amount: 5e8, changeRate: 0.99 });
        expect(v[1]).toMatchObject({ displayName: '00909基金', amount: null, changeRate: null });
        expect(v[2]).toMatchObject({ amount: null, changeRate: null });
    });

    it('停更：盤中比讀取時間早 3 分鐘以上；收盤後以 13:30 為準，不會整片變灰；前幾天的寫日期', () => {
        const inSession = buildViews(
            [
                row('A', 1, { time: '10:12:15' }),
                row('B', 1, { time: '10:09:00' }),
                row('C', 1, { time: '10:09:30' }),
                row('D', 1, { date: '2026-12-23', time: '17:09:54' }),
            ],
            new Map(), new Map(), tw('2026-12-24T10:12:30'),
        );
        expect(inSession.map((v) => v.since)).toEqual(['', '10:09', '', '12/23']);
        // 收盤後讀到（17:10）：13:27 後還有更新的都不算停更，13:27 前就停的才算
        const afterClose = buildViews(
            ['17:09:54', '14:02:10', '13:30:45', '13:28:00', '13:20:00'].map((time, i) => row(`E${i}`, 1, { time })),
            new Map(), new Map(), tw('2026-12-24T17:10:00'),
        );
        expect(afterClose.map((v) => v.since)).toEqual(['', '', '', '', '13:20']);
        // 開盤前讀到前一天的資料：一樣以那天的 13:30 為準
        const beforeOpen = buildViews(
            [row('A', 1, { date: '2026-12-23', time: '13:31:00' }), row('B', 1, { date: '2026-12-23', time: '11:00:00' })],
            new Map(), new Map(), tw('2026-12-24T08:30:00'),
        );
        expect(beforeOpen.map((v) => v.since)).toEqual(['', '11:00']);
    });

    it('資料日期與所有投信同時停更（dataAsOf）：前一天的資料標日期；盤中最新一筆也早 3 分鐘以上才提示，收盤後不提示', () => {
        expect(dataAsOf([row('A', 1, { date: '2026-12-23', time: '17:09:54' })], tw('2026-12-24T08:30:00'))).toEqual({
            day: '2026-12-23', fetchDay: '2026-12-24', newest: '17:09', allLate: false,
        });
        expect(dataAsOf([row('A', 1, { time: '10:02:10' }), row('B', 1, { time: '09:58:00' })], tw('2026-12-24T10:06:00'))).toEqual({
            day: '2026-12-24', fetchDay: '2026-12-24', newest: '10:02', allLate: true,
        });
        expect(dataAsOf([row('A', 1, { time: '10:05:50' }), row('B', 1, { time: '09:58:00' })], tw('2026-12-24T10:06:00')).allLate).toBe(false);
        expect(dataAsOf([row('A', 1, { time: '13:31:00' })], tw('2026-12-24T17:10:00')).allLate).toBe(false);
    });

    it('排序：溢價、折價、差距；篩選類型（主動式債券兩邊都有）、成交值、搜尋；沒有折溢價的排最後', () => {
        const v = buildViews(
            [row('A1', 1), row('A2', -4), row('A3', 2.5), row('00679B', 0.2), row('00981D', 0.3), row('A4', null)],
            new Map(),
            new Map([['A3', quote({ amount: 2e7 })]]),
            tw('2026-12-24T10:00:30'),
        );
        const all = { kind: 'all' as const, minAmount: 0, query: '' };
        expect(filterSort(v, all, 'prem').map((x) => x.code)).toEqual(['A3', 'A1', '00981D', '00679B', 'A2', 'A4']);
        expect(filterSort(v, all, 'disc').map((x) => x.code)).toEqual(['A2', '00679B', '00981D', 'A1', 'A3', 'A4']);
        expect(filterSort(v, all, 'abs').map((x) => x.code)).toEqual(['A2', 'A3', 'A1', '00981D', '00679B', 'A4']);
        expect(filterSort(v, { ...all, kind: 'bond' }, 'prem').map((x) => x.code)).toEqual(['00981D', '00679B']);
        expect(filterSort(v, { ...all, kind: 'active' }, 'prem').map((x) => x.code)).toEqual(['00981D']);
        expect(filterSort(v, { ...all, minAmount: 1e7 }, 'prem').map((x) => x.code)).toEqual(['A3']);
        expect(filterSort(v, { ...all, query: 'a2' }, 'prem').map((x) => x.code)).toEqual(['A2']);
    });
});

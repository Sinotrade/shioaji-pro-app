// ETF 溢價排行：MIS 解析、共用快取與讀不到時的處理、分類、程度、昨日溢價、停更標示、篩選排序
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fetchPublicJson: vi.fn() }));
vi.mock('./public-metadata', () => ({ fetchPublicJson: mocks.fetchPublicJson, isPublicMetadataUnavailable: () => false }));

import {
    buildViews,
    etfKind,
    filterSort,
    loadEtfPremium,
    parseMis,
    premLevel,
    resetEtfPremiumCache,
    type EtfPremRow,
} from './etf-premium';
import { ETF_PREMIUM_ROUTE } from './public-metadata-routes';

const row = (code: string, prem: number | null, over: Partial<EtfPremRow> = {}): EtfPremRow => ({
    code, name: `${code}基金`, price: 10, nav: 10, prem, prevNav: 10, time: '10:00:00', ...over,
});

const MIS = {
    a1: [
        { msgArray: [
            { a: '0050', b: '元大台灣50', e: 72.5, f: '72.40', g: 0.14, h: 72.1, j: '10:12:15' },
            { a: '00631L', b: '\uFFFD\uFFFD', e: '-', f: 20, g: '', h: 19.9, j: '10:12:00' },
            { a: '0050', b: '重複', e: 1, f: 1, g: 9, h: 1, j: '10:00:00' },
            { a: 'bad code', b: 'x' },
        ] },
        { refURL: 'https://example.invalid' },
        { msgArray: [{ a: '00679B', b: '元大美債20年', e: '28.10', f: '28.30', g: '-0.71', h: 28.2, j: '13:30:45' }] },
    ],
};

afterEach(() => {
    resetEtfPremiumCache();
    mocks.fetchPublicJson.mockReset();
});

describe('ETF 溢價排行', () => {
    it('MIS 解析：字串與數字都收、空值給 null、亂碼名稱給 null、同代號只留第一筆、沒有 msgArray 的區塊略過', () => {
        expect(parseMis(MIS)).toEqual([
            { code: '0050', name: '元大台灣50', price: 72.5, nav: 72.4, prem: 0.14, prevNav: 72.1, time: '10:12:15' },
            { code: '00631L', name: null, price: null, nav: 20, prem: null, prevNav: 19.9, time: '10:12:00' },
            { code: '00679B', name: '元大美債20年', price: 28.1, nav: 28.3, prem: -0.71, prevNav: 28.2, time: '13:30:45' },
        ]);
        expect(parseMis(null)).toEqual([]);
        expect(parseMis({ a1: 'x' })).toEqual([]);
    });

    it('讀取：15 秒內共用同一份；讀不到時留上一次的資料並標明；從沒讀到過就丟錯', async () => {
        let now = 1_000_000;
        const clock = () => now;
        mocks.fetchPublicJson.mockRejectedValueOnce(new Error('offline'));
        await expect(loadEtfPremium(clock)).rejects.toThrow('暫時讀不到');

        mocks.fetchPublicJson.mockResolvedValue(MIS);
        const [a, b] = await Promise.all([loadEtfPremium(clock), loadEtfPremium(clock)]);
        expect(mocks.fetchPublicJson).toHaveBeenCalledTimes(2);
        expect(mocks.fetchPublicJson).toHaveBeenLastCalledWith(ETF_PREMIUM_ROUTE);
        expect(a.rows).toHaveLength(3);
        expect(b).toEqual(a);

        now += 10_000;
        await loadEtfPremium(clock);
        expect(mocks.fetchPublicJson).toHaveBeenCalledTimes(2);

        now += 6_000;
        mocks.fetchPublicJson.mockRejectedValueOnce(new Error('offline'));
        const stale = await loadEtfPremium(clock);
        expect(stale).toMatchObject({ stale: true, fetchedAt: 1_000_000 });
        expect(stale.rows).toHaveLength(3);
        expect(stale.error).toContain('暫時讀不到');
    });

    it('類型照代號字尾；程度 3%／1%（看絕對值）', () => {
        expect(['0050', '00679B', '00631L', '00632R', '00635U', '00981A'].map(etfKind)).toEqual(['stock', 'bond', 'lev', 'lev', 'futures', 'active']);
        expect([3.41, -3, 2.99, -1, 0.99, null].map(premLevel)).toEqual(['alert', 'alert', 'watch', 'watch', null, null]);
    });

    it('名稱先用股票目錄；昨日溢價＝昨收 ÷ 昨天淨值 − 1；晚 3 分鐘以上標停更', () => {
        const v = buildViews(
            [row('0050', 0.5, { name: null, prevNav: 100 }), row('00909', 3.2, { time: '09:56:30' })],
            new Map([['0050', '元大台灣50']]),
            new Map([['0050', { close: 102, changePrice: 1, changeRate: 0.99, amount: 5e8 }]]),
        );
        expect(v[0]).toMatchObject({ displayName: '元大台灣50', amount: 5e8, changeRate: 0.99, late: false });
        expect(v[0]!.yPrem).toBeCloseTo(1, 6); // 昨收 101 ÷ 100 − 1
        expect(v[1]).toMatchObject({ displayName: '00909基金', yPrem: null, amount: null, late: true });
    });

    it('排序：溢價、折價、偏離；篩選類型、成交值、搜尋；沒有折溢價的排最後', () => {
        const v = buildViews(
            [row('A1', 1), row('A2', -4), row('A3', 2.5), row('00679B', 0.2), row('A4', null)],
            new Map(),
            new Map([['A3', { close: 10, changePrice: 0, changeRate: 0, amount: 2e7 }]]),
        );
        const all = { kind: 'all' as const, minAmount: 0, query: '' };
        expect(filterSort(v, all, 'prem').map((x) => x.code)).toEqual(['A3', 'A1', '00679B', 'A2', 'A4']);
        expect(filterSort(v, all, 'disc').map((x) => x.code)).toEqual(['A2', '00679B', 'A1', 'A3', 'A4']);
        expect(filterSort(v, all, 'abs').map((x) => x.code)).toEqual(['A2', 'A3', 'A1', '00679B', 'A4']);
        expect(filterSort(v, { ...all, kind: 'bond' }, 'prem').map((x) => x.code)).toEqual(['00679B']);
        expect(filterSort(v, { ...all, minAmount: 1e7 }, 'prem').map((x) => x.code)).toEqual(['A3']);
        expect(filterSort(v, { ...all, query: 'a2' }, 'prem').map((x) => x.code)).toEqual(['A2']);
    });
});

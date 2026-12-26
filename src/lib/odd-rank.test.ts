import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    FEED_STALL_MS,
    FRESH_MS,
    FUT_FRESH_MS,
    HOT_CODES_KEY,
    HOT_ODD_CODES,
    ODD_FRESH_MS,
    buildPool,
    feedStaleAt,
    futClock,
    loadHotCodes,
    netCheapPct,
    parseHotCodes,
    saveHotCodes,
    scopeOf,
    capOf,
    capPasses,
    normCapMin,
    normRefresh,
    refreshLabel,
    isForeignCurrencyEtf,
    lastTradeFromTick,
    noLaterThan,
    normTop,
    oddAskFromBidAsk,
    oddBudgetFor,
    phaseAt,
    rankCheap,
    rankFutures,
    stockFutMap,
    stocksFor,
    subCapFor,
    tickTimeMs,
    twClock,
    type CatalogRow,
    type LastTrade,
    type OddAsk,
} from './odd-rank';
import type { SseBidAsk, SseTick } from './types/market';

const tw = (date: string, hms: string) => tickTimeMs(date, hms);
const D = '2026-12-16';

function tick(p: Partial<SseTick>): SseTick {
    return {
        code: '2330', date: D, time: '11:00:00.000000', open: '0', high: '0', low: '0', close: '0',
        volume: 1, total_volume: 1, tick_type: 0, ...p,
    } as SseTick;
}

function book(p: Partial<SseBidAsk>): SseBidAsk {
    return { code: '2330', date: D, time: '11:00:00.000000', bid_price: ['2115'], bid_volume: [100], ask_price: ['2120'], ask_volume: [420], intraday_odd: true, ...p };
}

describe('時間、零股委賣與成交解析', () => {
    it('台北時間字串換成 epoch ms', () => {
        expect(tickTimeMs('2026-12-04', '11:32:05.123456')).toBe(Date.UTC(2026, 11, 4, 3, 32, 5, 123));
        expect(tickTimeMs('2026/12/04', '09:00:00')).toBe(Date.UTC(2026, 11, 4, 1, 0, 0, 0));
        expect(tickTimeMs('壞掉', '09:00:00')).toBeNaN();
    });

    it('零股五檔 → 委賣一與量；試算、沒有賣單、價格 0 都不算', () => {
        expect(oddAskFromBidAsk(book({}))).toEqual({ price: 2120, volume: 420, at: tw(D, '11:00:00'), date: D });
        expect(oddAskFromBidAsk(book({ simtrade: true }))).toBeNull();
        expect(oddAskFromBidAsk(book({ ask_price: [], ask_volume: [] }))).toBeNull();
        expect(oddAskFromBidAsk(book({ ask_price: ['0'], ask_volume: [0] }))).toBeNull();
        expect(oddAskFromBidAsk(undefined)).toBeNull();
    });

    it('整股、期貨的最新成交；試撮、量 0 不算', () => {
        expect(lastTradeFromTick(tick({ close: '2130', volume: 3 }))).toEqual({ close: 2130, at: tw(D, '11:00:00'), date: D });
        expect(lastTradeFromTick(tick({ close: '2130', simtrade: true }))).toBeNull();
        expect(lastTradeFromTick(tick({ close: '2130', volume: 0 }))).toBeNull();
        expect(lastTradeFromTick(null)).toBeNull();
    });
});

describe('訂閱額度', () => {
    it('全部訂閱壓在 180 以內，最少 20、最多 160', () => {
        expect(oddBudgetFor(45, 0)).toBe(135);
        expect(oddBudgetFor(100, 60)).toBe(140);
        expect(oddBudgetFor(250, 0)).toBe(20);
        expect(oddBudgetFor(0, 0)).toBe(160);
    });

    it('前幾名：檔數 × 4 是訂閱上限（最少 20、最多 160）；一檔訂兩個；存著的值不是選項就用預設 20', () => {
        expect([5, 10, 15, 20, 30, 50].map(subCapFor)).toEqual([20, 40, 60, 80, 120, 160]);
        expect([20, 40, 80, 81].map(stocksFor)).toEqual([10, 20, 40, 40]);
        expect(normTop('10')).toBe(10);
        expect(normTop(50)).toBe(50);
        expect(normTop('7')).toBe(20);
        expect(normTop(null)).toBe(20);
        expect(normTop('')).toBe(20);
        expect(subCapFor(7)).toBe(80);
    });
});

describe('候選名單與個股期貨', () => {
    const rows: CatalogRow[] = [
        { code: '2330', name: '台積電', exchange: 'TSE' },
        { code: '0050', name: '元大台灣50', exchange: 'TSE', kind: 'ETF' },
        { code: '6488', name: '環球晶', exchange: 'OTC' },
        { code: '7777', name: '興櫃股', exchange: 'OES' },
        { code: '00625K', name: '外幣ETF', exchange: 'TSE', kind: 'ETF' },
        { code: '030001', name: '權證', exchange: 'TSE' },
        { code: '2454', name: '聯發科', exchange: 'TSE' },
    ];
    const cat = new Map(rows.map((r) => [r.code, r]));

    it('自選 → 熱門 → 排行，去重；只收上市櫃的股票與 ETF', () => {
        const pool = buildPool({ watch: ['6488', '7777'], hot: ['0050', '2330', '00625K'], scan: ['2330', '030001', '2454', '9999'] }, cat);
        expect(pool.map((p) => p.code)).toEqual(['6488', '0050', '2330', '2454']);
        expect(pool.map((p) => p.from)).toEqual(['watch', 'hot', 'hot', 'scan']);
        expect(pool.find((p) => p.code === '0050')?.etf).toBe(true);
        expect(pool.find((p) => p.code === '6488')?.exchange).toBe('OTC');
    });

    it('外幣 ETF 認得出來', () => {
        expect(isForeignCurrencyEtf('00625K')).toBe(true);
        expect(isForeignCurrencyEtf('00631L')).toBe(false);
    });

    it('個股期貨近月：只收 R1、有現貨代號的，用實際月份的代號；同一檔有大小兩種時用一般的（每口 2000 股）', () => {
        const m = stockFutMap([
            { code: 'CDFR1', target_code: 'CDFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000, name: '台積電期近月' },
            { code: 'QFFR1', target_code: 'QFFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 100, name: '小型台積電期' },
            { code: 'CDFR2', target_code: 'CDFA7', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000 },
            { code: 'TXFR1', target_code: 'TXFL6', spec_kind: 'index_fut', underlying_code: '' },
            { code: 'DHFR1', target_code: 'DHFL6', spec_kind: 'stock_fut', underlying_code: '2890', multiplier: 100, name: '小型永豐金期' },
        ]);
        expect([...m.keys()]).toEqual(['2330', '2890']);
        expect(m.get('2330')?.contract).toEqual({ region: 'TW', exchange: 'TAIFEX', code: 'CDFL6', security_type: 'FUT', target_code: null });
        expect(m.get('2890')?.multiplier).toBe(100);
    });

    it('除權息後的調整契約（代號第 3 碼是數字）不收，用標準的近月：股數一樣或更多、排在前面都一樣', () => {
        const near = (list: [string, string, number][]) =>
            stockFutMap(list.map(([code, target_code, multiplier]) => ({ code, target_code, spec_kind: 'stock_fut', underlying_code: '2345', multiplier }))).get('2345')?.contract.code;
        expect(near([['OP1R1', 'OP1A7', 2000], ['OPFR1', 'OPFA7', 2000]])).toBe('OPFA7'); // 智邦
        expect(near([['CMFR1', 'CMFA7', 2000], ['CM1R1', 'CM1C7', 2020]])).toBe('CMFA7'); // 台新新光金：調整契約是 3 月的
    });

    it('近月的最後交易日看實際月份那一列（近月代號那一列不一定有）；清單沒寫就是空的', () => {
        const m = stockFutMap([
            { code: 'CDFR1', target_code: 'CDFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000 },
            { code: 'CDFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000, last_trading_date: '2026/12/16' },
            { code: 'DHFR1', target_code: 'DHFL6', spec_kind: 'stock_fut', underlying_code: '2890', multiplier: 2000 },
        ]);
        expect(m.get('2330')?.lastDay).toBe('2026-12-16');
        expect(m.get('2890')?.lastDay).toBe('');
    });
});

describe('兩個排行', () => {
    const T = tw(D, '11:00:00');
    const stocks = [
        { code: '2330', name: '台積電', exchange: 'TSE' as const, etf: false },
        { code: '0050', name: '元大台灣50', exchange: 'TSE' as const, etf: true },
        { code: '2890', name: '永豐金', exchange: 'TSE' as const, etf: false },
        { code: '2317', name: '鴻海', exchange: 'TSE' as const, etf: false },
        { code: '2454', name: '聯發科', exchange: 'TSE' as const, etf: false },
    ];
    const ask = new Map<string, OddAsk>([
        ['2330', { price: 2120, volume: 420, at: T, date: D }],
        ['0050', { price: 203.8, volume: 1850, at: T, date: D }],
        ['2890', { price: 36.7, volume: 3200, at: T, date: D }],
        ['2317', { price: 227, volume: 680, at: T, date: D }],
        ['2454', { price: 1505, volume: 50, at: T, date: D }],
    ]);
    const reg = new Map<string, LastTrade>([
        ['2330', { close: 2130, at: T - 5_000, date: D }],
        ['0050', { close: 204.5, at: T, date: D }],
        ['2890', { close: 36.85, at: T, date: D }],
        ['2317', { close: 228, at: T - FRESH_MS - 1, date: D }], // 整股太久沒成交：不比
        ['2454', { close: 1500, at: T, date: D }], // 零股比較貴：不列
    ]);

    it('零股比整股便宜：只列折價的、便宜越多越前面；整股要 60 秒內有成交；取前幾名', () => {
        const rows = rankCheap(stocks, ask, reg, T, 10);
        expect(rows.map((r) => r.code)).toEqual(['2330', '2890', '0050']);
        expect(rows[0]!.pct).toBeCloseTo(-0.4695, 3);
        expect(rows[0]!.ref.close).toBe(2130);
        expect(rows[0]!.ask.volume).toBe(420);
        expect(rankCheap(stocks, ask, reg, T, 2).map((r) => r.code)).toEqual(['2330', '2890']);
        // 不同交易日的整股不拿來比
        expect(rankCheap(stocks, ask, new Map([['2330', { close: 2130, at: T, date: '2026-12-15' }]]), T, 10)).toEqual([]);
    });

    it('股期與零股正價差：只列股期比零股委賣高的、差越多越前面；股期要 5 分鐘內有成交；沒有個股期貨的不列', () => {
        const futs = stockFutMap([
            { code: 'CDFR1', target_code: 'CDFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000, name: '台積電期' },
            { code: 'DHFR1', target_code: 'DHFL6', spec_kind: 'stock_fut', underlying_code: '2890', multiplier: 2000, name: '永豐金期' },
            { code: 'DXFR1', target_code: 'DXFL6', spec_kind: 'stock_fut', underlying_code: '2317', multiplier: 2000, name: '鴻海期' },
        ]);
        const fut = new Map<string, LastTrade>([
            ['2330', { close: 2135, at: T - 60_000, date: D }],
            ['2890', { close: 36.95, at: T - 4 * 60_000, date: D }],
            ['2317', { close: 226, at: T, date: D }], // 股期比零股便宜：不列
            ['0050', { close: 210, at: T, date: D }], // 沒有個股期貨：不列
        ]);
        const rows = rankFutures(stocks, ask, fut, futs, T, 10);
        expect(rows.map((r) => r.code)).toEqual(['2330', '2890']); // +0.71% 比 +0.68% 前面
        expect(rows[0]!.pct).toBeCloseTo(0.7075, 3);
        expect(rows[1]!.pct).toBeCloseTo(0.6812, 3);
        expect(rows[1]!.futName).toBe('永豐金期');
        // 股期超過 5 分鐘沒成交：不比
        const stale = new Map(fut);
        stale.set('2890', { close: 36.95, at: T - FUT_FRESH_MS - 1, date: D });
        expect(rankFutures(stocks, ask, stale, futs, T, 10).map((r) => r.code)).toEqual(['2330']);
    });

    it('舊的零股委賣不列：整股、股期還在成交，零股委賣超過 60 秒沒更新的（同一個交易日也一樣）兩個排行都不比', () => {
        expect(ODD_FRESH_MS).toBe(60_000);
        const old = new Map(ask);
        old.set('2330', { price: 2120, volume: 420, at: T - ODD_FRESH_MS - 1, date: D }); // 一分鐘多以前的委賣
        old.set('2890', { price: 36.7, volume: 3200, at: T - ODD_FRESH_MS, date: D }); // 剛好 60 秒：還算
        expect(rankCheap(stocks, old, reg, T, 10).map((r) => r.code)).toEqual(['2890', '0050']);
        // 一小時前的委賣也是同一個交易日：以前會排上去
        old.set('2890', { price: 36.7, volume: 3200, at: T - 3_600_000, date: D });
        expect(rankCheap(stocks, old, reg, T, 10).map((r) => r.code)).toEqual(['0050']);
        const futs = stockFutMap([
            { code: 'CDFR1', target_code: 'CDFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000, name: '台積電期' },
            { code: 'DHFR1', target_code: 'DHFL6', spec_kind: 'stock_fut', underlying_code: '2890', multiplier: 2000, name: '永豐金期' },
        ]);
        const fut = new Map<string, LastTrade>([
            ['2330', { close: 2135, at: T, date: D }],
            ['2890', { close: 36.95, at: T, date: D }],
        ]);
        expect(rankFutures(stocks, ask, fut, futs, T, 10).map((r) => r.code)).toEqual(['2330', '2890']);
        expect(rankFutures(stocks, old, fut, futs, T, 10)).toEqual([]);
    });

    it('整股 13:25 起收盤集合競價：之前 1 分鐘內的成交，競價時和收盤後都照樣拿來比；14:30 的盤後定價成交也算', () => {
        const cheap = (trade: string, clock: string) => {
            const ask1 = new Map<string, OddAsk>([['2330', { price: 2120, volume: 420, at: tw(D, clock), date: D }]]);
            const reg1 = new Map<string, LastTrade>([['2330', { close: 2130, at: tw(D, trade), date: D }]]);
            return rankCheap(stocks, ask1, reg1, tw(D, clock), 10).map((r) => r.code);
        };
        expect(cheap('13:24:00', '13:28:00')).toEqual(['2330']);
        expect(cheap('13:23:59', '13:28:00')).toEqual([]);
        expect(cheap('14:30:00', '13:30:00')).toEqual(['2330']);
    });

    it('股期交易到 13:45，最後交易日只到 13:30：零股 13:30 收盤時的委賣照樣拿來比；夜盤成交（台積電 17:25～隔天 5:00）沒有零股可以比', () => {
        const near = (askAt: string, futAt: string, clock: string, last_trading_date?: string) => {
            const futs = stockFutMap([
                { code: 'CDFR1', target_code: 'CDFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000, name: '台積電期' },
                { code: 'CDFL6', last_trading_date },
            ]);
            const ask1 = new Map<string, OddAsk>([['2330', { price: 2120, volume: 420, at: tw(D, askAt), date: D }]]);
            const fut1 = new Map<string, LastTrade>([['2330', { close: 2135, at: tw(D, futAt), date: D }]]);
            return rankFutures(stocks, ask1, fut1, futs, tw(D, clock), 10).map((r) => r.code);
        };
        expect(near('13:30:00', '13:44:00', '13:44:00')).toEqual(['2330']);
        expect(near('13:28:59', '13:44:00', '13:44:00')).toEqual([]);
        expect(near('13:30:00', '13:45:00.500000', '13:45:00')).toEqual(['2330']); // 日盤最後一筆會晚一點點
        expect(near('13:30:00', '20:00:00', '13:45:00')).toEqual([]);
        expect(near('13:30:00', '13:28:00', '13:45:00')).toEqual([]);
        expect(near('13:30:00', '13:28:00', '13:45:00', D)).toEqual(['2330']);
        expect(near('13:30:00', '13:24:59', '13:45:00', D)).toEqual([]);
        expect(near('13:30:00', '13:28:00', '13:45:00', '2027-01-20')).toEqual([]);
    });
});

describe('行情是舊的（用電腦時間判斷）', () => {
    const at = (hms: string, date = D) => tw(date, hms);

    it('盤中最新一筆不是今天的：old（隔夜開著 App，開盤前的行情還留著）', () => {
        expect(feedStaleAt(at('09:00:01'), '2026-12-15', at('08:50:00'))).toBe('old');
        expect(feedStaleAt(at('11:00:00'), '2026-12-15', at('10:59:59'))).toBe('old');
    });

    it('盤中電腦時間超過 1 分鐘沒看到新行情：quiet；1 分鐘內不算（行情自己的時間停住時也看得出來）', () => {
        expect(FEED_STALL_MS).toBe(60_000);
        expect(feedStaleAt(at('11:01:00'), D, at('11:00:00'))).toBeNull();
        expect(feedStaleAt(at('11:01:01'), D, at('11:00:00'))).toBe('quiet');
        expect(feedStaleAt(at('12:00:00'), D, at('11:00:00'))).toBe('quiet');
    });

    it('開盤前看到的行情從 9:00 算起：9:00 剛開盤不會馬上算停住', () => {
        expect(feedStaleAt(at('09:00:30'), D, at('08:40:00'))).toBeNull();
        expect(feedStaleAt(at('09:01:01'), D, at('08:40:00'))).toBe('quiet');
    });

    it('開盤前、收盤後停在最後一筆不算停住，週末也是；還沒有行情不判斷', () => {
        expect(feedStaleAt(at('08:59:59'), '2026-12-15', at('13:30:00', '2026-12-15'))).toBeNull();
        expect(feedStaleAt(at('13:26:00'), D, at('13:24:59'))).toBeNull();
        expect(feedStaleAt(at('14:00:00'), D, at('13:30:00'))).toBeNull();
        expect(feedStaleAt(at('11:00:00', '2026-12-19'), '2026-12-18', at('13:30:00', '2026-12-18'))).toBeNull();
        expect(feedStaleAt(at('11:00:00'), '', 0)).toBeNull();
    });

    it('盤中就停住的，收盤集合競價、收盤後、隔天開盤前都還是 quiet：那不是收盤的排行', () => {
        expect(feedStaleAt(at('13:26:00'), D, at('13:00:00'))).toBe('quiet');
        expect(feedStaleAt(at('20:00:00'), D, at('11:00:00'))).toBe('quiet');
        expect(feedStaleAt(at('08:00:00', '2026-12-17'), D, at('11:00:00'))).toBe('quiet');
    });

    it('國定假日 13:25～13:30 一樣是 old；13:30 後跟平常收盤後一樣，列得出前一個交易日的（畫面寫日期）', () => {
        expect(feedStaleAt(at('13:26:00'), '2026-12-15', at('13:30:00', '2026-12-15'))).toBe('old');
        expect(feedStaleAt(at('13:30:00'), '2026-12-15', at('13:30:00', '2026-12-15'))).toBeNull();
    });
});

describe('時段與格式', () => {
    it('台北時間的時段', () => {
        expect(phaseAt(tw(D, '08:59:59'))).toBe('pre');
        expect(phaseAt(tw(D, '09:00:00'))).toBe('live');
        expect(phaseAt(tw(D, '13:24:59'))).toBe('live');
        expect(phaseAt(tw(D, '13:25:00'))).toBe('auction');
        expect(phaseAt(tw(D, '13:30:00'))).toBe('closed');
        // 股期交易到 13:45，沒有收盤集合競價
        expect(phaseAt(tw(D, '08:50:00'), 'futures')).toBe('pre');
        expect(phaseAt(tw(D, '13:25:00'), 'futures')).toBe('live');
        expect(phaseAt(tw(D, '13:44:59'), 'futures')).toBe('live');
        expect(phaseAt(tw(D, '13:45:00'), 'futures')).toBe('closed');
        // 週六、週日整天都算收盤後
        expect(phaseAt(tw('2026-12-19', '10:00:00'))).toBe('closed');
        expect(phaseAt(tw('2026-12-20', '08:00:00'))).toBe('closed');
        expect(phaseAt(tw('2026-12-21', '10:00:00'))).toBe('live');
    });

    it('時間最晚算到收盤：盤後定價、股期夜盤都停在收盤，過了午夜還是前一天的', () => {
        expect(noLaterThan(tw(D, '08:45:00'), '13:45:00')).toBe(tw(D, '08:45:00'));
        expect(noLaterThan(tw(D, '14:30:00'), '13:30:00')).toBe(tw(D, '13:30:00'));
        expect(noLaterThan(tw('2026-12-17', '04:59:59'), '13:45:00')).toBe(tw(D, '13:45:00'));
    });

    it('股期排行現在算幾點：行情停住也照樣往前走，最晚到最新一筆那天的 13:45', () => {
        const min = 60_000;
        expect(futClock(tw(D, '13:26:00'), 5 * min)).toBe(tw(D, '13:31:00'));
        expect(futClock(tw(D, '13:32:00'), 60 * min)).toBe(tw(D, '13:45:00'));
        expect(futClock(tw(D, '13:32:00'), 24 * 60 * min)).toBe(tw(D, '13:45:00')); // 隔天才回來
        expect(futClock(tw(D, '13:32:00'), -min)).toBe(tw(D, '13:32:00')); // 電腦時鐘往回調
    });

    it('台北時間 HH:MM:SS；沒有時間給空字串', () => {
        expect(twClock(tw(D, '11:02:03'))).toBe('11:02:03');
        expect(twClock(NaN)).toBe('');
    });
});

describe('更新頻率、市值篩選、下單股數', () => {
    it('更新頻率：只收選項裡的秒數，其他用每秒', () => {
        expect(normRefresh('5')).toBe(5);
        expect(normRefresh(4)).toBe(1);
        expect(normRefresh(null)).toBe(1);
        expect(refreshLabel(1)).toBe('一有就更新');
        expect(refreshLabel(10)).toBe('每 10 秒');
    });

    it('市值門檻：逗號、空白、「億」都認；0、空白、亂打＝不篩；有上限', () => {
        expect(normCapMin('1,000 億')).toBe(1000);
        expect(normCapMin('50.5')).toBe(50.5);
        expect(normCapMin('')).toBe(0);
        expect(normCapMin('abc')).toBe(0);
        expect(normCapMin(-5)).toBe(0);
        expect(normCapMin('999999')).toBe(100_000);
    });

    it('收盤市值：有現成的用現成的，沒有就收盤 × 股數；ETF 不篩、查不到的股票不列', () => {
        expect(capOf({ close: 100, market_cap_twd: 5e11, shares: 1 })).toBe(5e11);
        expect(capOf({ close: 100, market_cap_twd: null, shares: 2e9 })).toBe(2e11);
        expect(capOf({ close: null, market_cap_twd: null, shares: 2e9 })).toBeNull();
        expect(capOf(undefined)).toBeNull();
        expect(capPasses({ etf: false }, 1e11, 1000)).toBe(true);
        expect(capPasses({ etf: false }, 9.99e10, 1000)).toBe(false);
        expect(capPasses({ etf: false }, null, 1000)).toBe(false);
        expect(capPasses({ etf: true }, null, 1000)).toBe(true);
        expect(capPasses({ etf: false }, null, 0)).toBe(true);
    });
});

describe('熱門名單（使用者可以改）', () => {
    afterEach(() => vi.unstubAllGlobals());
    const memStore = () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, String(v)),
            removeItem: (k: string) => void store.delete(k),
        });
        return store;
    };

    it('拆代號：空白、逗號、頓號、換行都能分；大小寫統一；不像代號的、重複的不要', () => {
        expect(parseHotCodes('0050, 2330、2890\n00631l 2330 abc 12 1234567')).toEqual(['0050', '2330', '2890', '00631L']);
        expect(parseHotCodes('')).toEqual([]);
    });

    it('沒改過＝預設那份；存了就用存的；跟預設一樣時拿掉設定', () => {
        const store = memStore();
        expect(loadHotCodes()).toEqual([...HOT_ODD_CODES]);
        saveHotCodes(['2330', '1101']);
        expect(store.get(HOT_CODES_KEY)).toBe('["2330","1101"]');
        expect(loadHotCodes()).toEqual(['2330', '1101']);
        saveHotCodes([]);
        expect(loadHotCodes()).toEqual([]);
        saveHotCodes([...HOT_ODD_CODES]);
        expect(store.has(HOT_CODES_KEY)).toBe(false);
        store.set(HOT_CODES_KEY, '壞掉的');
        expect(loadHotCodes()).toEqual([...HOT_ODD_CODES]);
    });

    it('排行範圍：訂到的各來自自選、熱門、成交值幾檔', () => {
        expect(scopeOf([{ from: 'watch' }, { from: 'hot' }, { from: 'hot' }, { from: 'scan' }])).toEqual({ watch: 1, hot: 2, scan: 1 });
    });
});

describe('扣費後折價（同整零價差的費用算法）', () => {
    const prefs = { discount: 1, taxRate: null, minFeeRound: 20, minFeeOdd: 1, maxSlipTicks: 2 };
    const row = (code: string, ask: number, ref: number) => ({ code, ask: { price: ask, volume: 100, at: 0, date: '' }, ref: { close: ref, at: 0, date: '' } });

    it('股票：零股買 1,000 股、整股賣 1 張，扣兩邊手續費與 0.3% 證交稅；折價不夠時是正的', () => {
        // 零股 2120 × 1,000（999＋1 兩筆）手續費 3,018＋3；整股 2130 賣手續費 3,035、稅 6,390 → 每股 −2.446 元
        expect(netCheapPct(row('2330', 2120, 2130), prefs)).toBe(0.11);
    });

    it('ETF 證交稅 0.1%；手續費打折後扣完還便宜就是負的', () => {
        // 0050：200 買、204 賣，6 折：零股手續費 0.6×(199.8k×0.1425%＝284.7→171、200×…→0.17→1 元)… 只看正負與大小
        const v = netCheapPct(row('0050', 200, 204), { ...prefs, discount: 0.6 })!;
        expect(v).toBeLessThan(0);
        expect(v).toBeGreaterThan(-1.96);
    });

    it('沒有價格就不算', () => {
        expect(netCheapPct(row('2330', 0, 2130), prefs)).toBeNull();
    });
});

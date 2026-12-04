import { describe, expect, it } from 'vitest';
import { displayBook, marketTime } from './display-book';
import type { Snapshot, SseBidAsk } from './types/market';
const snap = (patch = {}) => ({ code: 'TXFI6', datetime: '2026-09-12 09:00:00', buy_price: 100, buy_volume: 2, sell_price: 101, sell_volume: 3, ...patch }) as Snapshot;
const stream = (patch = {}) => ({ code: 'TXFI6', date: '2026-09-12', time: '09:00:01', bid_price: ['102'], bid_volume: [4], ask_price: ['103'], ask_volume: [5], ...patch }) as SseBidAsk;
describe('display-only L1 fallback', () => {
    it('provides only one level and accepts an explicit alias without mutating inputs', () => {
        const s = snap(); const before = structuredClone(s);
        expect(displayBook('TXFR1', s, undefined, 'TXFI6')).toMatchObject({ source: 'snapshot', bids: [{ price: 100, vol: 2 }], asks: [{ price: 101, vol: 3 }] });
        expect(displayBook('OTHER', s)).toBeUndefined(); expect(s).toEqual(before);
    });
    it('prefers newer stream including authoritative empty sides, never mixing old snapshot levels', () => {
        const b = stream({ ask_price: [], ask_volume: [] }); const before = structuredClone(b);
        expect(displayBook('TXFI6', snap(), b)).toMatchObject({ source: 'stream', asks: [], bids: [{ price: 102, vol: 4 }] });
        expect(b).toEqual(before);
        expect(displayBook('TXFI6', snap(), stream({ time: '08:59:59' }))!.source).toBe('snapshot');
        expect(displayBook('TXFI6', snap(), stream({ code: 'OTHER' }))!.source).toBe('snapshot');
    });
    it('allows signed combo prices only with real positive volume', () => {
        const s = snap({ buy_price: -1, sell_price: 0 });
        expect(displayBook('TXFI6', s)!.bids).toEqual([]);
        expect(displayBook('TXFI6', s, undefined, undefined, true)).toMatchObject({ bids: [{ price: -1, vol: 2 }], asks: [{ price: 0, vol: 3 }] });
        expect(displayBook('TXFI6', snap({ buy_volume: 0, sell_price: NaN }), undefined, undefined, true)).toMatchObject({ bids: [], asks: [] });
    });
    it('price-0 levels are market orders (市價委託): reported as bidMarket/askMarket, priced levels unchanged', () => {
        // 實際收到的五檔：2316 漲停（2026-12-03 11:30，sidecar SSE）
        const up = stream({ code: '2316', bid_price: ['0', '134.5', '134', '133.5', '133'], bid_volume: [1172, 1369, 4, 4, 9],
            ask_price: ['0', '0', '0', '0', '0'], ask_volume: [0, 0, 0, 0, 0] });
        const d = displayBook('2316', undefined, up, undefined, false, true)!;
        expect(d.bids).toEqual([{ price: 134.5, vol: 1369 }, { price: 134, vol: 4 }, { price: 133.5, vol: 4 }, { price: 133, vol: 9 }]);
        expect(d.bidMarket).toBe(1172);
        expect(d.asks).toEqual([]);
        expect(d.askMarket).toBeUndefined();
        const down = stream({ code: '2316', bid_price: [], bid_volume: [], ask_price: ['0', '110.5'], ask_volume: [500, 30] });
        expect(displayBook('2316', undefined, down, undefined, false, true)).toMatchObject({ askMarket: 500, asks: [{ price: 110.5, vol: 30 }] });
        // 價差單的 0 元是真價格：不當市價
        expect(displayBook('2316', undefined, up, undefined, true)!.bidMarket).toBeUndefined();
        expect(displayBook('2316', undefined, up, undefined, true, true)!.bidMarket).toBeUndefined();
        // 整排 0、量 0：沒有市價
        expect(displayBook('TXFI6', undefined, stream({ bid_price: ['0', '0'], bid_volume: [0, 0] }), undefined, false, true)!.bidMarket).toBeUndefined();
        // 快照沒有市價
        expect(displayBook('TXFI6', snap({ buy_price: 0, buy_volume: 9 }), undefined, undefined, false, true)!.bidMarket).toBeUndefined();
    });
    it('without marketLevels (預設；權證、興櫃、期貨、美股、零股) the price-0 level is dropped and never counted', () => {
        const up = stream({ code: '030392', bid_price: ['0', '1.35'], bid_volume: [1172, 20], ask_price: ['0'], ask_volume: [500] });
        const d = displayBook('030392', undefined, up)!;
        expect(d.bids).toEqual([{ price: 1.35, vol: 20 }]);
        expect(d.asks).toEqual([]);
        expect(d.bidMarket).toBeUndefined();
        expect(d.askMarket).toBeUndefined();
    });
    it('carries the trial (試撮) flag from the stream book only', () => {
        expect(displayBook('TXFI6', snap(), stream({ simtrade: true }))).toMatchObject({ source: 'stream', simtrade: true });
        expect(displayBook('TXFI6', snap(), stream({ simtrade: false }))!.simtrade).toBeUndefined();
        expect(displayBook('TXFI6', snap(), stream())!.simtrade).toBeUndefined();
        // 比快照舊的試撮五檔：顯示快照，不帶試撮
        expect(displayBook('TXFI6', snap(), stream({ time: '08:59:59', simtrade: true }))).toMatchObject({ source: 'snapshot' });
        expect(displayBook('TXFI6', snap(), stream({ time: '08:59:59', simtrade: true }))!.simtrade).toBeUndefined();
    });
    // 同一毫秒內仍要分出先後：較早的五檔不能蓋掉較新的快照（也不能留下舊的市價量）
    it.each([
        ['09:13:31.640001', '2026-09-12 09:13:31.640999', 'snapshot'],
        ['09:13:31.640999', '2026-09-12 09:13:31.640001', 'stream'],
        ['09:13:31.640001000', '2026-09-12T01:13:31.640001Z', 'stream'],
        ['09:13:31.640', '2026-09-12T09:13:31.640000001+08:00', 'snapshot'],
    ])('compares stream %s to snapshot %s below the millisecond and selects %s', (time, datetime, source) => {
        const code = '2316';
        const book = displayBook(code, snap({ code, datetime }), stream({ code, time, bid_price: ['0'], bid_volume: [21] }), undefined, false, true);
        expect(book?.source).toBe(source);
        expect(book?.bidMarket).toBe(source === 'stream' ? 21 : undefined);
    });
    it('normalizes Taiwan wall time and nanosecond fractions; unknown stream time cannot replace dated snapshot', () => {
        expect(marketTime('2026/09/12', '09:00:00.123456789')).toBe(Date.parse('2026-09-12T01:00:00.123Z'));
        expect(displayBook('TXFI6', snap(), stream({ date: '', time: '' }))!.source).toBe('snapshot');
    });
});

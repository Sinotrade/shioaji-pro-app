import { expect, it } from 'vitest';
import { tradedThisDay, tradingDayStart } from './trading-day-price';
import type { Snapshot } from './types/market';

const at = (s: string) => Date.parse(`${s}+08:00`);
const snap = (close: number, change_price: number, total_volume: number, datetime: string) => ({ close, change_price, total_volume, datetime }) as Snapshot;
const TXO = { security_type: 'OPT', root: 'TXO', reference: 72, update_date: '2026-12-23' } as const;
const TXF = { security_type: 'FUT', root: 'TXF', reference: 39214, update_date: '2026-12-23' } as const;
const CDF = { security_type: 'FUT', root: 'CDF', spec_kind: 'stock_fut', underlying_kind: 'S', underlying_code: '2330', reference: 2155, update_date: '2026-12-23' } as const;
const STK = { security_type: 'STK', reference: 2145, update_date: '2026-12-23' } as const;

// 2026-12-23 08:55 從模擬環境讀到的快照
it.each([
    ['選擇權：只有夜盤成交', TXO, snap(42.5, -29.5, 1, '2026-12-23T01:34:25.501000'), true],
    ['期貨遠月：只有夜盤成交', TXF, snap(38888, -326, 2, '2026-12-23T04:57:14.625000'), true],
    ['沒有成交：時間是清盤的時間', TXO, snap(0, 0, 0, '2026-12-23T08:30:00'), false],
    ['股票開盤前：價與量還是前一天的', STK, snap(2145, -50, 21948, '2026-12-22T14:30:00'), false],
    ['前一天日盤的成交', TXO, snap(72, 1, 5, '2026-12-22T13:40:00'), false],
])('%s', (_name, contract, s, expected) => {
    expect(tradedThisDay(contract, s, at('2026-12-23T08:55:00'))).toBe(expected);
});

it('the trading day starts with the night session before it; Monday starts on Friday', () => {
    expect(tradingDayStart(TXF, at('2026-12-23T08:24:00'))).toBe(at('2026-12-22T15:00:00'));
    expect(tradingDayStart(TXF, at('2026-12-23T14:59:00'))).toBe(at('2026-12-22T15:00:00'));
    expect(tradingDayStart(TXF, at('2026-12-23T15:00:00'))).toBe(at('2026-12-23T15:00:00'));
    expect(tradingDayStart(TXF, at('2026-12-28T08:24:00'))).toBe(at('2026-12-25T15:00:00')); // 週一
    expect(tradingDayStart(TXF, at('2026-12-26T02:00:00'))).toBe(at('2026-12-25T15:00:00')); // 週六凌晨
});

it('products whose night opens at 17:25 keep the day until then', () => {
    expect(tradingDayStart(CDF, at('2026-12-23T16:00:00'))).toBe(at('2026-12-22T17:25:00'));
    expect(tradingDayStart(CDF, at('2026-12-23T17:30:00'))).toBe(at('2026-12-23T17:25:00'));
});

it('stocks: on the evening and the weekend the last day is still the current one', () => {
    const s = snap(2145, -50, 21948, '2026-12-25T13:30:00');
    expect(tradedThisDay({ ...STK, update_date: '2026-12-25' }, s, at('2026-12-26T10:00:00'))).toBe(true);
    expect(tradedThisDay({ ...STK, update_date: '2026-12-28' }, s, at('2026-12-28T08:40:00'))).toBe(false);
});

it('after a holiday the night before it still counts: its change is from today\'s reference', () => {
    const c = { ...TXO, update_date: '2027-01-04' };
    const now = at('2027-01-04T08:24:00');
    expect(tradedThisDay(c, snap(60, -12, 3, '2026-12-31T21:00:00'), now)).toBe(true);
    expect(tradedThisDay(c, snap(60, -5, 3, '2026-12-31T21:00:00'), now)).toBe(false); // 對別天的參考價算的
    expect(tradedThisDay(c, snap(60, -12, 3, '2026-12-31T13:00:00'), now)).toBe(false); // 日盤
});

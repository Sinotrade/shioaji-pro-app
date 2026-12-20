import { expect, it } from 'vitest';
import type { WatchItem } from '../hooks/use-watchlist';
import type { QuoteState } from '../lib/stream';
import { watchQuote } from './watchlist-quotes';

const clock = { date: '2026-12-18', phase: 'Regular' } as never;

it('美股昨收與振幅用成交那天的參考價，不用前一個交易日快照的', () => {
    const item = { contract: { code: 'AAPL', region: 'US', exchange: 'NASDAQ', security_type: 'STK', us_reference: '100', reference_date: '2026-12-17' },
        usSnapshot: { tradeDate: '2026-12-17', reference: '95', close: 100, changePrice: 5, changeRate: 5.26, session: 'Regular' } } as unknown as WatchItem;
    const tick = { date: '2026-12-18', time: '10:00:00', close: '102', open: '100', high: '103', low: '99', price_chg: '2', pct_chg: '2',
        us: { session: 'Regular', tradeDate: '2026-12-18', regular: '102', regularChg: '2', regularPct: '2', extClose: '', extHigh: '', extLow: '' } };
    const { values, ref } = watchQuote(item, { tick } as unknown as QuoteState, clock);
    expect(values).toMatchObject({ price: 102, chg: 2, prev: 100, amp: 4 });
    expect(ref).toBe(100);
});

it('指數換日後，量比不拿前一天快照的昨量當分母', () => {
    const item = { contract: { code: 'TSE001', security_type: 'IND', exchange: 'TSE', reference: 100 },
        snapshot: { close: 100, datetime: '2026-12-17T13:30:00', yesterday_volume: 10, total_volume: 5 } } as unknown as WatchItem;
    const quote = (date: string) => ({ index: { date, time: '09:01:00', close: '101', reference: '100', vol_sum: 20 } }) as unknown as QuoteState;
    expect(watchQuote(item, quote('2026/12/18'), clock).values.ratio).toBeUndefined();
    expect(watchQuote(item, quote('2026/12/17'), clock).values.ratio).toBe(2);
});

it('美股快照已換日時用新一天的參考價；沒有參考價就不顯示昨收與振幅，不從成交價倒推', () => {
    const contract = { code: 'AAPL', region: 'US', exchange: 'NASDAQ', security_type: 'STK' };
    const snapshot = { tradeDate: '2026-12-18', reference: '100', close: 102, changePrice: 2, changeRate: 2, high: 103, low: 99, session: 'Regular' };
    const old = { date: '2026-12-17', time: '15:59:00', close: '100', open: '95', high: '101', low: '94',
        us: { session: 'Regular', tradeDate: '2026-12-17', regular: '100', regularChg: '5', regularPct: '5', extClose: '', extHigh: '', extLow: '' } };
    const of = (usSnapshot: object, tick?: object) => watchQuote({ contract, usSnapshot } as unknown as WatchItem,
        tick && { tick } as unknown as QuoteState, clock).values;
    expect(of(snapshot, old).prev).toBe(100);
    expect(of({ ...snapshot, code: 'ZZZZ', reference: null, changePrice: 0 })).toMatchObject({ price: 102, prev: undefined, amp: undefined });
});

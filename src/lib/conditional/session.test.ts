// src/lib/conditional/session.test.ts — trading-session clock (#226).
import { describe, expect, it } from 'vitest';
import { dateEnd, dayEnd, flattenClose, flattenLastDay, fmtUntil, inSession, lastDayTo1330, marketOrderBlock, sessionEnd, taipeiInstant, tradingDayKey } from './session';

const tpe = (y: number, mo: number, d: number, h: number, mi = 0) => taipeiInstant(y, mo, d, h, mi);

describe('session clock', () => {
    // 2026-10-09 is a Friday
    it('trading day: from 15:00 on it is the next weekday', () => {
        expect(tradingDayKey(tpe(2026, 10, 8, 10))).toBe('2026-10-08');
        expect(tradingDayKey(tpe(2026, 10, 8, 15))).toBe('2026-10-09');
        expect(tradingDayKey(tpe(2026, 10, 9, 2))).toBe('2026-10-09');
        expect(tradingDayKey(tpe(2026, 10, 9, 20))).toBe('2026-10-12'); // Friday night → Monday
        expect(tradingDayKey(tpe(2026, 10, 10, 3))).toBe('2026-10-12'); // Saturday early → Monday
    });

    it('本盤 (futures): day session 13:45, night session 05:00 next day', () => {
        expect(sessionEnd(tpe(2026, 10, 8, 10), 'futures')).toBe(tpe(2026, 10, 8, 13, 45));
        expect(sessionEnd(tpe(2026, 10, 8, 16), 'futures')).toBe(tpe(2026, 10, 9, 5));
        expect(sessionEnd(tpe(2026, 10, 9, 2), 'futures')).toBe(tpe(2026, 10, 9, 5));
        expect(sessionEnd(tpe(2026, 10, 8, 14), 'futures')).toBe(tpe(2026, 10, 9, 5)); // between sessions
        expect(sessionEnd(tpe(2026, 10, 9, 21), 'futures')).toBe(tpe(2026, 10, 10, 5)); // Friday night
        expect(sessionEnd(tpe(2026, 10, 10, 12), 'futures')).toBe(tpe(2026, 10, 12, 13, 45)); // weekend → Monday
    });

    it('本盤 (stocks): 13:30, after the close the next weekday', () => {
        expect(sessionEnd(tpe(2026, 10, 8, 10), 'stock')).toBe(tpe(2026, 10, 8, 13, 30));
        expect(sessionEnd(tpe(2026, 10, 9, 14), 'stock')).toBe(tpe(2026, 10, 12, 13, 30));
    });

    it('今日: the trading day close (a night-session order lasts through the next day session)', () => {
        expect(dayEnd(tpe(2026, 10, 8, 10), 'futures')).toBe(tpe(2026, 10, 8, 13, 45));
        expect(dayEnd(tpe(2026, 10, 8, 20), 'futures')).toBe(tpe(2026, 10, 9, 13, 45));
        expect(dayEnd(tpe(2026, 10, 9, 20), 'futures')).toBe(tpe(2026, 10, 12, 13, 45));
        expect(dayEnd(tpe(2026, 10, 8, 14), 'futures')).toBe(tpe(2026, 10, 9, 13, 45));
        expect(dayEnd(tpe(2026, 10, 8, 9), 'stock')).toBe(tpe(2026, 10, 8, 13, 30));
    });

    it('指定日 and in-session', () => {
        expect(dateEnd('2026-10-15', 'futures')).toBe(tpe(2026, 10, 15, 13, 45));
        expect(dateEnd('bad', 'stock')).toBeNull();
        expect(inSession(tpe(2026, 10, 8, 10), 'futures')).toBe(true);
        expect(inSession(tpe(2026, 10, 8, 14), 'futures')).toBe(false);
        expect(inSession(tpe(2026, 10, 10, 3), 'futures')).toBe(true); // Friday night session
        expect(inSession(tpe(2026, 10, 12, 3), 'futures')).toBe(false); // no Sunday night session
        expect(inSession(tpe(2026, 10, 8, 13, 30), 'stock')).toBe(false);
    });

    it('flattenClose: the close a 收盤前平倉 is meant for (#571)', () => {
        const night = tpe(2026, 10, 9, 5);
        expect(flattenClose(tpe(2026, 10, 8, 13, 40), 'futures')).toBe(tpe(2026, 10, 8, 13, 45));
        expect(flattenClose(tpe(2026, 10, 8, 13, 45), 'futures')).toBe(night);
        expect(flattenClose(tpe(2026, 10, 9, 4, 55), 'futures')).toBe(night);
        expect(flattenClose(tpe(2026, 10, 8, 13, 20), 'stock')).toBe(tpe(2026, 10, 8, 13, 30));
        expect(flattenClose(tpe(2026, 10, 8, 13, 20), 'futures', '2026/10/08')).toBe(tpe(2026, 10, 8, 13, 30));
        expect(flattenClose(tpe(2026, 10, 8, 13, 20), 'futures', '2026-10-21')).toBe(tpe(2026, 10, 8, 13, 45));
    });

    it('lastDayTo1330: only what TAIFEX closes at 13:30 on its last day', () => {
        const last = (code: string, underlying_kind?: string) => lastDayTo1330({ code, underlying_kind, last_trading_date: '2026/10/21' });
        for (const code of ['TXFJ6', 'MX4J6', 'TMFJ6', 'SOFJ6', 'TXO30600J6', 'TX430600J6', 'TEO02000J6']) expect(last(code, 'I')).toBe('2026-10-21');
        expect(last('CDFJ6', 'S')).toBe('2026-10-21');
        for (const [code, kind] of [['UDFJ6', 'I'], ['SPFJ6', 'I'], ['F1FJ6', 'I'], ['TJFJ6', 'I'], ['XEFJ6', 'E'], ['GDFJ6', 'C'], ['TGFJ6', 'C'], ['BRFJ6', 'C'], ['CDFJ6', undefined]] as const) {
            expect(last(code, kind)).toBeUndefined();
        }
        expect(lastDayTo1330({ code: 'TXFJ6' })).toBeUndefined();
        expect(lastDayTo1330(null)).toBeUndefined();
    });

    it('flattenLastDay: a product without underlying_kind counts as closing at 13:30, unless it is known not to', () => {
        const last = (code: string, underlying_kind?: string) => flattenLastDay({ code, underlying_kind, last_trading_date: '2026/10/21' });
        for (const [code, kind] of [['CDFJ6', undefined], ['QQQJ6', ''], ['CDFJ6', 'S'], ['TXFJ6', 'I']] as const) expect(last(code, kind)).toBe('2026-10-21');
        for (const [code, kind] of [['UDFJ6', undefined], ['F1FJ6', undefined], ['TGO02000J6', undefined], ['QQFJ6', 'I']] as const) expect(last(code, kind)).toBeUndefined();
        expect(flattenLastDay({ code: 'CDFJ6' })).toBeUndefined();
    });

    it('fmtUntil: time today, date otherwise', () => {
        const now = tpe(2026, 10, 8, 10);
        expect(fmtUntil(tpe(2026, 10, 8, 13, 45), now)).toBe('13:45');
        expect(fmtUntil(tpe(2026, 10, 9, 5), now)).toBe('10/09 05:00');
    });

    it('when a market order can go out: stocks until 13:25 (closing call auction), futures while in session, the last trading day until 13:30', () => {
        expect(marketOrderBlock(tpe(2026, 10, 8, 13, 24), 'stock')).toBeNull();
        expect(marketOrderBlock(tpe(2026, 10, 8, 13, 25), 'stock')).toContain('集合競價');
        expect(marketOrderBlock(tpe(2026, 10, 8, 13, 30), 'stock')).toBe('不在交易時段');
        expect(marketOrderBlock(tpe(2026, 10, 8, 8, 59), 'stock')).toBe('不在交易時段');
        expect(marketOrderBlock(tpe(2026, 10, 8, 13, 44), 'futures')).toBeNull();
        expect(marketOrderBlock(tpe(2026, 10, 8, 13, 45), 'futures')).toBe('不在交易時段');
        expect(marketOrderBlock(tpe(2026, 10, 8, 15), 'futures')).toBeNull();
        expect(marketOrderBlock(tpe(2026, 10, 9, 5), 'futures')).toBe('不在交易時段');
        expect(marketOrderBlock(tpe(2026, 10, 10, 10), 'futures')).toBe('不在交易時段'); // Saturday
        for (const last of ['2026-10-08', '2026/10/08', '20261008']) {
            expect(marketOrderBlock(tpe(2026, 10, 8, 13, 29), 'futures', last)).toBeNull();
            expect(marketOrderBlock(tpe(2026, 10, 8, 13, 30), 'futures', last)).toContain('最後交易日');
            expect(marketOrderBlock(tpe(2026, 10, 8, 15, 30), 'futures', last)).toContain('最後交易日'); // no night session
        }
    });
});
